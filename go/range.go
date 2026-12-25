package pgsid

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// Bound is one end of a range: a value the range does or does not include, or no end at all. Its
// zero value is unbounded.
type Bound[T any] struct {
	value     T
	present   bool
	inclusive bool
}

func Inclusive[T any](value T) Bound[T] {
	return Bound[T]{value: value, present: true, inclusive: true}
}
func Exclusive[T any](value T) Bound[T] { return Bound[T]{value: value, present: true} }
func Unbounded[T any]() Bound[T]        { return Bound[T]{} }

// Value returns the bound's value, or false for an unbounded end.
func (b Bound[T]) Value() (T, bool) { return b.value, b.present }

// Inclusive reports whether the range includes the bound's value; an unbounded end includes none.
func (b Bound[T]) Inclusive() bool { return b.inclusive }

// Each range type of PostgreSQL is a type of its own, over the same subtype too: Range and Multirange of
// the value of a bound and of a marker, a type with no values, such as Int4Range_type. A type whose bounds
// only the server can order or bring to the form it stores is UncheckedRange and UncheckedMultirange.

// CheckedRangeType is the marker of a range type whose bounds are ordered here as the server orders them. It
// is for generated code, as are UncheckedRangeType and RangeParts.
type CheckedRangeType[B any] interface{ Checked_range() RangeParts[B] }

// UncheckedRangeType is the marker of a range type whose bounds only the server orders.
type UncheckedRangeType[B any] interface{ Unchecked_range() RangeParts[B] }

// RangeParts is what a range type is told of itself.
type RangeParts[B any] struct {
	// The names of the range type and of its multirange type, each with its schema but for one of pg_catalog.
	Name, Multirange string
	// The text type the bounds are or are arrays of, and the collation that orders them; absent for any other.
	Text      string
	Collation func() Collation
	// The value after a bound's, for a type whose canonical function writes a range by [ and ); not valid where
	// the function leaves the bound as it is.
	next func(bound B) (Null[B], error)
}

func (p RangeParts[B]) kind() *rangeKind {
	kind := &rangeKind{name: p.Name, multirange: p.Multirange, collation: p.Collation}
	for _, text := range []textKind{plainText, varcharText, bpcharText, nameText} {
		if text.String() == p.Text {
			kind.text = text
		}
	}
	return kind
}

// rangeKind is what the ranges of one type share.
type rangeKind struct {
	name, multirange string
	text             textKind
	collation        func() Collation
}

// carries is what a range of text keeps of the settings it is made under, which have the server's encoding.
func (k *rangeKind) carries(settings Settings) carriedSettings {
	if k.text == noText {
		return carriedSettings{}
	}
	if encoding := knownSetting(settings.ServerEncoding); !encoding.Valid() {
		panic(undecidedEncoding(k.name, encoding))
	}
	return carriedOf(settings)
}

// under is how the bounds of ranges are compared that carry these settings.
func (k *rangeKind) under(function string, carried carriedSettings) comparison {
	if k.text == noText {
		return comparison{}
	}
	collation := k.collation()
	if collation.IsDefault() {
		collation = carried.defaultCollation()
	}
	return comparison{text: true, padded: k.text == bpcharText, collation: collation, function: function}
}

// heldRange is what the copies of a range that is not empty share.
type heldRange[B any] struct {
	kind         *rangeKind
	carried      carriedSettings
	received     *receivedRange
	once         sync.Once
	lower, upper Bound[B]
	failure      error
	form         atomic.Pointer[keptForm[checkruntime.RangeValue]]
}

func (h *heldRange[B]) bounds() (lower, upper Bound[B]) {
	h.once.Do(func() {
		if h.received != nil {
			// What a reader of a bound that panics leaves, so that no later call finds an unbounded range.
			h.failure = errors.New("its bounds were not read to the end")
			h.received.exchange.reading(func(m *pgtype.Map) { h.lower, h.upper, h.failure = readRange[B](h.received, m) })
		}
	})
	if h.failure != nil {
		panic(fmt.Sprintf("pgsid: the server sent a malformed %s: %v", h.kind.name, h.failure))
	}
	return h.lower, h.upper
}

// rangeOf is a range of any type. The zero value is the empty range.
type rangeOf[B any] struct {
	// Ranges are compared by Equal.
	_    [0]func()
	held *heldRange[B]
}

func madeRange[B any](kind *rangeKind, carried carriedSettings, lower, upper Bound[B]) rangeOf[B] {
	return rangeOf[B]{held: &heldRange[B]{kind: kind, carried: carried, lower: lower, upper: upper}}
}

// IsEmpty is whether this is the empty range.
func (r rangeOf[B]) IsEmpty() bool { return r.held == nil }

func (r rangeOf[B]) bounds() (lower, upper Bound[B]) {
	if r.held == nil {
		return lower, upper
	}
	return r.held.bounds()
}

// Lower is the lower bound; unbounded where the range is empty too.
func (r rangeOf[B]) Lower() Bound[B] {
	lower, _ := r.bounds()
	return ownedBound(elementOf[B](), lower)
}

// Upper is the upper bound; unbounded where the range is empty too.
func (r rangeOf[B]) Upper() Bound[B] {
	_, upper := r.bounds()
	return ownedBound(elementOf[B](), upper)
}

// ownedBound is a bound that shares nothing with the one given that its holder can change.
func ownedBound[B any](element ElementType, bound Bound[B]) Bound[B] {
	if bound.present && element.owned != nil {
		bound.value = element.owned(bound.value).(B)
	}
	return bound
}

// String is PostgreSQL's range syntax over each bound's own text: [1,5), (,5] or empty. No setting of a
// session changes it.
func (r rangeOf[B]) String() string {
	element := elementOf[B]()
	return r.text(func(value B) string { return quotedPart(element.text(value), "[]") })
}

// MarshalText is the text, so that encoding/json writes a range as a string.
func (r rangeOf[B]) MarshalText() ([]byte, error) { return []byte(r.String()), nil }

// text is the range syntax over what `bound` gives of each present bound.
func (r rangeOf[B]) text(bound func(value B) string) string {
	if r.held == nil {
		return "empty"
	}
	lower, upper := r.held.bounds()
	return writtenRange(lower, upper, bound)
}

func writtenRange[B any](lower, upper Bound[B], text func(value B) string) string {
	end := func(bound Bound[B]) string {
		if !bound.present {
			return ""
		}
		return text(bound.value)
	}
	return "(["[boolIndex(lower.inclusive):][:1] + end(lower) + "," + end(upper) + ")]"[boolIndex(upper.inclusive):][:1]
}

// alike is whether two ranges are both empty, or have bounds inclusive alike with values that are the same.
func (r rangeOf[B]) alike(other rangeOf[B], same func(left, right any) bool) bool {
	if r.held == nil || other.held == nil {
		return r.held == other.held
	}
	bounds := func(left, right Bound[B]) bool {
		return left.present == right.present && left.inclusive == right.inclusive && (!left.present || same(left.value, right.value))
	}
	lower, upper := r.held.bounds()
	otherLower, otherUpper := other.held.bounds()
	return bounds(lower, otherLower) && bounds(upper, otherUpper)
}

func (r rangeOf[B]) identicalTo(other rangeOf[B]) bool {
	return r.alike(other, elementOf[B]().identical)
}

// comparedRanges is how the bounds of ranges of one type are compared, with what any of them knows of the
// type's collation. Ranges of two encodings are not compared.
func comparedRanges[B any](function string, lists ...[]rangeOf[B]) comparison {
	var kind *rangeKind
	var known carriedSettings
	for _, list := range lists {
		for _, item := range list {
			if item.held == nil {
				continue
			}
			if kind == nil {
				if kind = item.held.kind; kind.text == noText {
					return comparison{}
				}
			}
			carried := item.held.carried
			sameEncoding(function, known.encoding, carried.encoding)
			if !known.encoding.Valid() {
				known.encoding = carried.encoding
			}
			if _, ordered := known.collation.Order(); !ordered {
				known.collation = carried.collation
			}
		}
	}
	if kind == nil {
		return comparison{}
	}
	return kind.under(function, known)
}

func (r rangeOf[B]) equalTo(other rangeOf[B], under comparison) bool {
	element := elementOf[B]()
	if element.equal == nil {
		panic(missingEquality("range_eq", element))
	}
	return r.alike(other, func(left, right any) bool { return element.equal(left, right, under) })
}

func (r rangeOf[B]) key() string {
	element := elementOf[B]()
	if element.equal == nil {
		panic(missingEquality("range_eq", element))
	}
	under := comparedRanges("range_eq", []rangeOf[B]{r})
	return r.text(func(value B) string { return string(quotedItem(nil, element.key(value, under))) })
}

// orderOf is the order of the values of a bound.
func (e ElementType) orderOf(function string) func(left, right any, under comparison) int {
	if e.compare == nil {
		e.panicUncompared(function)
		panic(NewSQLError("42883", "could not identify a comparison function for type "+e.name))
	}
	return e.compare
}

// ranked is the ranks of the ends of each list's ranges, by the places of their bounds' values among all of
// them.
func ranked[B any](function string, under comparison, lists ...[]rangeOf[B]) []pg_catalog.RangeEndsList {
	compare := elementOf[B]().orderOf(function)
	var values []*B
	var order []int
	for _, list := range lists {
		for _, item := range list {
			lower, upper := item.bounds()
			for _, bound := range []Bound[B]{lower, upper} {
				if bound.present {
					order = append(order, len(values))
					values = append(values, &bound.value)
				}
			}
		}
	}
	places := make([]int, len(values))
	slices.SortStableFunc(order, func(left, right int) int { return compare(*values[left], *values[right], under) })
	for index := 1; index < len(order); index++ {
		places[order[index]] = places[order[index-1]] + boolIndex(compare(*values[order[index-1]], *values[order[index]], under) != 0)
	}
	// The values were taken in the order the ends are asked for.
	next := 0
	place := func() int {
		next++
		return places[next-1]
	}
	ends := make([]pg_catalog.RangeEndsList, len(lists))
	for index, list := range lists {
		for _, item := range list {
			end := pg_catalog.RangeEnds{Lower: pg_catalog.RangeEmptyRank(), Upper: pg_catalog.RangeEmptyRank()}
			if !item.IsEmpty() {
				lower, upper := item.bounds()
				end = pg_catalog.RangeEnds{Lower: pg_catalog.RangeUnboundedLowerRank(), Upper: pg_catalog.RangeUnboundedUpperRank()}
				if lower.present {
					end.Lower = pg_catalog.RangeLowerRank(place(), lower.inclusive)
				}
				if upper.present {
					end.Upper = pg_catalog.RangeUpperRank(place(), upper.inclusive)
				}
			}
			ends[index].Ranges = append(ends[index].Ranges, end)
		}
	}
	return ends
}

func comparedLists[B any](function string, left, right []rangeOf[B]) int {
	ends := ranked(function, comparedRanges(function, left, right), left, right)
	order := pg_catalog.MultirangeRanksOrder(&ends[0], &ends[1])
	return boolIndex(order > 0) - boolIndex(order < 0)
}

// settledBounds are the bounds a constructor is given, as its own: a name cut to what the server keeps of it.
// The error, of a checked type alone, is the server's for a value its type does not have.
func settledBounds[B any](kind *rangeKind, settings Settings, checked bool, bounds ...*Bound[B]) error {
	element := elementOf[B]()
	for _, bound := range bounds {
		if !bound.present {
			continue
		}
		if kind.text != noText && element.kind != noText {
			text := element.unwrap(bound.value)
			if checked {
				if _, err := settledEncoding(kind.name, settings, text); err != nil {
					return err
				}
			}
			if kind.text == nameText {
				if cut := identifier(settings, textValue{value: text, encoding: knownSetting(settings.ServerEncoding)}); cut != text {
					bound.value = element.wrap(cut).(B)
				}
			}
		}
		if checked && element.refuse != nil {
			if err := element.refuse(bound.value); err != nil {
				return err
			}
		}
		*bound = ownedBound(element, *bound)
	}
	return nil
}

// checkedRange is the range of two bounds in the form the server stores it, or the server's error refusing
// them.
func checkedRange[B any](parts RangeParts[B], settings Settings, lower, upper Bound[B]) (rangeOf[B], error) {
	kind := parts.kind()
	carried := kind.carries(settings)
	if err := settledBounds(kind, settings, true, &lower, &upper); err != nil {
		return rangeOf[B]{}, err
	}
	holdsNothing := func() (bool, error) {
		if !lower.present || !upper.present {
			return false, nil
		}
		order := elementOf[B]().orderOf(kind.name)(lower.value, upper.value, kind.under(kind.name, carried))
		empty := pg_catalog.RangeBoundsEmpty(order, lower.inclusive, upper.inclusive)
		if empty.Kind == checkruntime.BoolValueError {
			return false, refusal(empty.Error)
		}
		return empty.Value, nil
	}
	if empty, err := holdsNothing(); empty || err != nil {
		return rangeOf[B]{}, err
	}
	if parts.next != nil {
		for _, end := range []struct {
			bound     *Bound[B]
			inclusive bool
		}{{&lower, true}, {&upper, false}} {
			if !end.bound.present || end.bound.inclusive == end.inclusive {
				continue
			}
			next, err := parts.next(end.bound.value)
			if err != nil {
				return rangeOf[B]{}, err
			}
			if next.Valid {
				*end.bound = Bound[B]{value: next.V, present: true, inclusive: end.inclusive}
			}
		}
		if empty, err := holdsNothing(); empty || err != nil {
			return rangeOf[B]{}, err
		}
	}
	return madeRange(kind, carried, lower, upper), nil
}

func uncheckedRange[B any](parts RangeParts[B], settings Settings, lower, upper Bound[B]) rangeOf[B] {
	kind := parts.kind()
	carried := kind.carries(settings)
	// Nothing of an unchecked type is refused here.
	_ = settledBounds(kind, settings, false, &lower, &upper)
	return madeRange(kind, carried, lower, upper)
}

// nextBound is the value after a bound's of the types PostgreSQL has a canonical function for.
func nextBound[B any](bound checkruntime.ArrayElement, of func(checkruntime.ArrayElement) B) (Null[B], error) {
	switch next := pg_catalog.RangeNextBound(bound); next.Kind {
	case checkruntime.ArrayElementError:
		return Null[B]{}, refusal(next.Error)
	case checkruntime.ArrayElementNull:
		return Null[B]{}, nil
	default:
		return Null[B]{V: of(next), Valid: true}, nil
	}
}
func nextInt4(bound int32) (Null[int32], error) {
	return nextBound(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementInt4, Int4: int(bound)}, func(next checkruntime.ArrayElement) int32 { return int32(next.Int4) })
}
func nextInt8(bound int64) (Null[int64], error) {
	return nextBound(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementInt8, Int8: bound}, func(next checkruntime.ArrayElement) int64 { return next.Int8 })
}
func nextDate(bound Date) (Null[Date], error) {
	return nextBound(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementDate, Date: int(bound.days)}, func(next checkruntime.ArrayElement) Date { return UnwrapDate(next.Date) })
}

// rangeTextBounds are the texts of the bounds of a range's text; `empty` where it is that of the empty range.
func rangeTextBounds(text checkruntime.TextValue) (empty bool, lower, upper Bound[string], err error) {
	plan := pg_catalog.PrepareRangeText(text)
	state := pg_catalog.RangeTextState(plan)
	if state.Kind == checkruntime.BoolValueError {
		return false, lower, upper, refusal(state.Error)
	}
	if state.Value {
		return true, lower, upper, nil
	}
	flags := pg_catalog.RangeBoundFlags(pg_catalog.RangeTextFlags(plan).Value).Value
	bound := func(upper bool) Bound[string] {
		text := pg_catalog.RangeTextBound(plan, upper)
		return Bound[string]{text.Value, text.Kind == checkruntime.TextValueValue, text.Kind == checkruntime.TextValueValue && flags&(1+boolIndex(upper)) != 0}
	}
	return false, bound(false), bound(true), nil
}

// parsedBounds are what a text of PostgreSQL's range syntax has, each bound read by its type's own reader.
func parsedBounds[B any](kind *rangeKind, settings Settings, text string) (empty bool, lower, upper Bound[B], err error) {
	element := elementOf[B]()
	parse := func(text string) (any, error) { return element.parse(settings, text, false) }
	var zero B
	if array, ok := any(zero).(parsedArray); ok {
		parse = func(text string) (any, error) { return array.parsedAs(settings, kind.text, text) }
	} else if element.parse == nil {
		panic(UnansweredError{Function: kind.name, Reason: "The text of a bound of the type " + element.name + " is not read here."})
	}
	empty, first, second, err := rangeTextBounds(WrapText(text))
	if empty || err != nil {
		return empty, lower, upper, err
	}
	for _, end := range []struct {
		text  Bound[string]
		bound *Bound[B]
	}{{first, &lower}, {second, &upper}} {
		if !end.text.present {
			continue
		}
		text := end.text.value
		if kind.text == nameText && element.kind != noText {
			// A name is cut before a domain over it checks it.
			text = identifier(settings, textValue{value: text, encoding: knownSetting(settings.ServerEncoding)})
		}
		value, err := parse(text)
		if err != nil {
			return false, lower, upper, err
		}
		*end.bound = Bound[B]{value.(B), true, end.text.inclusive}
	}
	return false, lower, upper, nil
}

// heldMultirange is what the copies of a multirange that has ranges share.
type heldMultirange[B any] struct {
	kind     *rangeKind
	carried  carriedSettings
	received *receivedRange
	once     sync.Once
	ranges   []rangeOf[B]
	failure  error
	form     atomic.Pointer[keptForm[checkruntime.MultirangeValue]]
}

// multirangeOf is a multirange of any type. The zero value has no ranges.
type multirangeOf[B any] struct {
	// Multiranges are compared by Equal.
	_    [0]func()
	held *heldMultirange[B]
}

func madeMultirange[B any](kind *rangeKind, ranges []rangeOf[B]) multirangeOf[B] {
	if len(ranges) == 0 {
		return multirangeOf[B]{}
	}
	return multirangeOf[B]{held: &heldMultirange[B]{kind: kind, ranges: ranges}}
}

// IsEmpty is whether there are no ranges.
func (m multirangeOf[B]) IsEmpty() bool { return m.held == nil }

func (m multirangeOf[B]) list() []rangeOf[B] {
	held := m.held
	if held == nil {
		return nil
	}
	held.once.Do(func() {
		if held.received != nil {
			held.failure = errors.New("its ranges were not read to the end")
			held.ranges, held.failure = readMultirange[B](held.kind, held.carried, held.received, nil)
		}
	})
	if held.failure != nil {
		panic(fmt.Sprintf("pgsid: the server sent a malformed %s: %v", held.kind.multirange, held.failure))
	}
	return held.ranges
}

// String is PostgreSQL's multirange syntax, {[1,3),[5,7)}, which no setting of a session changes.
func (m multirangeOf[B]) String() string { return m.text(rangeOf[B].String) }

// MarshalText is the text, so that encoding/json writes a multirange as a string.
func (m multirangeOf[B]) MarshalText() ([]byte, error) { return []byte(m.String()), nil }

func (m multirangeOf[B]) text(item func(rangeOf[B]) string) string {
	parts := make([]string, len(m.list()))
	for index, held := range m.list() {
		parts[index] = item(held)
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func (m multirangeOf[B]) alike(other multirangeOf[B], same func(left, right rangeOf[B]) bool) bool {
	return slices.EqualFunc(m.list(), other.list(), same)
}

func (m multirangeOf[B]) equalTo(other multirangeOf[B]) bool {
	under := comparedRanges("multirange_eq", m.list(), other.list())
	return m.alike(other, func(left, right rangeOf[B]) bool { return left.equalTo(right, under) })
}

// joinedRanges are the ranges a multirange of those given has: sorted, without the empty ones, and with each
// that overlaps or touches another joined to it.
func joinedRanges[B any](kind *rangeKind, given []rangeOf[B]) []rangeOf[B] {
	present := slices.DeleteFunc(given, rangeOf[B].IsEmpty)
	if len(present) < 2 {
		return present
	}
	ends := ranked(kind.multirange, comparedRanges(kind.multirange, present), present)
	members := pg_catalog.MultirangeRankMembers(&ends[0]).Ranges
	joined := make([]rangeOf[B], len(members))
	for index, member := range members {
		joined[index] = present[member.Lower]
		if member.Lower != member.Upper {
			lower, _ := present[member.Lower].bounds()
			_, upper := present[member.Upper].bounds()
			held := present[member.Lower].held
			joined[index] = madeRange(held.kind, held.carried, lower, upper)
		}
	}
	return joined
}

// parsedRanges are the ranges a multirange's text has, each read by its type's own reader.
func parsedRanges[R any](text checkruntime.TextValue, read func(text string) (R, error)) ([]R, error) {
	plan := pg_catalog.PrepareMultirangeText(text)
	// The reader is told that a range was read, and asks nothing of it.
	present := checkruntime.RangeFromProfiledBounds("pg_catalog.int4range", "pg_catalog.int4", 2, true, false, false,
		checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, checkruntime.MakeRangeSupport(0, 0))
	var ranges []R
	for pg_catalog.MultirangeTextHasMember(&plan) {
		item, err := read(pg_catalog.MultirangeTextMember(&plan).Value)
		if err != nil {
			return nil, err
		}
		ranges = append(ranges, item)
		plan = pg_catalog.AppendMultirangeText(plan, present)
	}
	if plan.Error.Kind == checkruntime.OptionalSqlErrorError {
		return nil, refusal(plan.Error.Error)
	}
	return ranges, nil
}

// Range is a PostgreSQL range of the type a marker M tells, whose bounds are values of B, in the form the
// server stores it: an int4range made to include 1 and 5 is [1,6). Each type is used by its alias, such as
// Int4Range. The zero value is the empty range. One the server sent is kept as it came, and its bounds are
// read when first needed: every method but IsEmpty panics where the server sent a malformed one.
type Range[B any, M CheckedRangeType[B]] struct{ rangeOf[B] }

// Multirange is a PostgreSQL multirange: ranges of one type, sorted, of which none is empty or touches
// another. The zero value has none. One the server sent is kept as it came, as a range is.
type Multirange[B any, M CheckedRangeType[B]] struct{ multirangeOf[B] }

// UncheckedRange is a range whose bounds only the server can order or bring to the form it stores. One made
// here holds its bounds as they were given, and the server checks it when it is sent: (a,a) is not IsEmpty
// although the server stores the empty range for it. It has no order and no equality.
type UncheckedRange[B any, M UncheckedRangeType[B]] struct{ rangeOf[B] }

// UncheckedMultirange is a multirange of such ranges. One made here holds them as they were given, in the
// order given.
type UncheckedMultirange[B any, M UncheckedRangeType[B]] struct{ multirangeOf[B] }

func checkedParts[B any, M CheckedRangeType[B]]() RangeParts[B] {
	var marker M
	return marker.Checked_range()
}
func uncheckedParts[B any, M UncheckedRangeType[B]]() RangeParts[B] {
	var marker M
	return marker.Unchecked_range()
}

// NewRange is the range of its bounds, for the constructor a range type has of its own. The settings are read
// for bounds of text and arrays of it. It is for generated code, as are the functions of a range type M below.
func NewRange[M CheckedRangeType[B], B any](settings Settings, lower, upper Bound[B]) (Range[B, M], error) {
	made, err := checkedRange(checkedParts[B, M](), settings, lower, upper)
	return Range[B, M]{made}, err
}

// NewUncheckedRange is the range of its bounds as they are given.
func NewUncheckedRange[M UncheckedRangeType[B], B any](settings Settings, lower, upper Bound[B]) UncheckedRange[B, M] {
	return UncheckedRange[B, M]{uncheckedRange(uncheckedParts[B, M](), settings, lower, upper)}
}

// ParseRange reads PostgreSQL's range syntax, as the server reads a parameter.
func ParseRange[M CheckedRangeType[B], B any](settings Settings, text string) (Range[B, M], error) {
	parts := checkedParts[B, M]()
	empty, lower, upper, err := parsedBounds[B](parts.kind(), settings, text)
	if empty || err != nil {
		return Range[B, M]{}, err
	}
	made, err := checkedRange(parts, settings, lower, upper)
	return Range[B, M]{made}, err
}

// ParseUncheckedRange is ParseRange for a type whose bounds only the server orders.
func ParseUncheckedRange[M UncheckedRangeType[B], B any](settings Settings, text string) (UncheckedRange[B, M], error) {
	parts := uncheckedParts[B, M]()
	empty, lower, upper, err := parsedBounds[B](parts.kind(), settings, text)
	if empty || err != nil {
		return UncheckedRange[B, M]{}, err
	}
	return UncheckedRange[B, M]{uncheckedRange(parts, settings, lower, upper)}, nil
}

// NewMultirange is the multirange of ranges in any order.
func NewMultirange[B any, M CheckedRangeType[B]](ranges []Range[B, M]) Multirange[B, M] {
	kind := checkedParts[B, M]().kind()
	given := make([]rangeOf[B], len(ranges))
	for index, item := range ranges {
		given[index] = item.rangeOf
	}
	return Multirange[B, M]{madeMultirange(kind, joinedRanges(kind, given))}
}

// NewUncheckedMultirange is the multirange of ranges as they are given.
func NewUncheckedMultirange[B any, M UncheckedRangeType[B]](ranges []UncheckedRange[B, M]) UncheckedMultirange[B, M] {
	given := make([]rangeOf[B], len(ranges))
	for index, item := range ranges {
		given[index] = item.rangeOf
	}
	return UncheckedMultirange[B, M]{madeMultirange(uncheckedParts[B, M]().kind(), given)}
}

// ParseMultirange reads PostgreSQL's multirange syntax, each range as its own type is read.
func ParseMultirange[M CheckedRangeType[B], B any](settings Settings, text string) (Multirange[B, M], error) {
	ranges, err := parsedRanges(WrapText(text), func(text string) (Range[B, M], error) { return ParseRange[M](settings, text) })
	if err != nil {
		return Multirange[B, M]{}, err
	}
	return NewMultirange(ranges), nil
}

// ParseUncheckedMultirange is ParseMultirange for a type whose bounds only the server orders.
func ParseUncheckedMultirange[M UncheckedRangeType[B], B any](settings Settings, text string) (UncheckedMultirange[B, M], error) {
	ranges, err := parsedRanges(WrapText(text), func(text string) (UncheckedRange[B, M], error) { return ParseUncheckedRange[M](settings, text) })
	if err != nil {
		return UncheckedMultirange[B, M]{}, err
	}
	return NewUncheckedMultirange(ranges), nil
}

// Equal is PostgreSQL's equality: both empty, or with equal bounds, inclusive alike. It panics for ranges of
// text of two server encodings.
func (r Range[B, M]) Equal(other Range[B, M]) bool {
	return r.equalTo(other.rangeOf, comparedRanges("range_eq", []rangeOf[B]{r.rangeOf, other.rangeOf}))
}

// Compare is PostgreSQL's order, -1, 0 or 1: the empty range first, then by the lower and the upper bounds. It
// panics for ranges of text whose collation's order is not known.
func (r Range[B, M]) Compare(other Range[B, M]) int {
	return comparedLists("range_cmp", []rangeOf[B]{r.rangeOf}, []rangeOf[B]{other.rangeOf})
}

// Key is a string two ranges share exactly when they are equal, the same in each language pgsid has values
// for.
func (r Range[B, M]) Key() string { return r.key() }

// IsIdentical is whether the bounds are inclusive alike and each is the other range's, not merely equal to
// it: [1.0,2) and [1.00,2) are equal and not identical.
func (r Range[B, M]) IsIdentical(other Range[B, M]) bool { return r.identicalTo(other.rangeOf) }

// IsIdentical is whether the bounds are inclusive alike and each is the other range's.
func (r UncheckedRange[B, M]) IsIdentical(other UncheckedRange[B, M]) bool {
	return r.identicalTo(other.rangeOf)
}

// Ranges are the ranges, in their order.
func (m Multirange[B, M]) Ranges() []Range[B, M] {
	ranges := make([]Range[B, M], len(m.list()))
	for index, item := range m.list() {
		ranges[index] = Range[B, M]{item}
	}
	return ranges
}

// Equal is PostgreSQL's equality: as many ranges, each equal to the other's.
func (m Multirange[B, M]) Equal(other Multirange[B, M]) bool { return m.equalTo(other.multirangeOf) }

// Compare is PostgreSQL's order, -1, 0 or 1: range by range, then by how many there are.
func (m Multirange[B, M]) Compare(other Multirange[B, M]) int {
	return comparedLists("multirange_cmp", m.list(), other.list())
}

// Key is a string two multiranges share exactly when they are equal.
func (m Multirange[B, M]) Key() string { return m.text(rangeOf[B].key) }

// IsIdentical is whether each range is identical to the other multirange's.
func (m Multirange[B, M]) IsIdentical(other Multirange[B, M]) bool {
	return m.alike(other.multirangeOf, rangeOf[B].identicalTo)
}

// Ranges are the ranges, in their order.
func (m UncheckedMultirange[B, M]) Ranges() []UncheckedRange[B, M] {
	ranges := make([]UncheckedRange[B, M], len(m.list()))
	for index, item := range m.list() {
		ranges[index] = UncheckedRange[B, M]{item}
	}
	return ranges
}

// IsIdentical is whether each range is identical to the other multirange's.
func (m UncheckedMultirange[B, M]) IsIdentical(other UncheckedMultirange[B, M]) bool {
	return m.alike(other.multirangeOf, rangeOf[B].identicalTo)
}

func (Range[B, M]) arrayElement() ElementType {
	return rangeElement[B](distinct(checkedParts[B, M]().Name, ParseRange[M]))
}
func (Multirange[B, M]) arrayElement() ElementType {
	return rangeElement[B](distinct(checkedParts[B, M]().Multirange, ParseMultirange[M]))
}
func (UncheckedRange[B, M]) arrayElement() ElementType {
	return uncheckedElement[B](unequal(uncheckedParts[B, M]().Name, ParseUncheckedRange[M]))
}
func (UncheckedMultirange[B, M]) arrayElement() ElementType {
	return uncheckedElement[B](unequal(uncheckedParts[B, M]().Multirange, ParseUncheckedMultirange[M]))
}

// rangeElement is an element whose text turns on what that of its bounds does.
func rangeElement[B any](element ElementType) ElementType {
	element.session = elementOf[B]().session
	return element
}

// The server has the operators of every range type.
func uncheckedElement[B any](element ElementType) ElementType {
	element.uncompared = "Only the server orders the bounds of " + element.name + "."
	return rangeElement[B](element)
}

func boolIndex(value bool) int {
	if value {
		return 1
	}
	return 0
}

// anyRange and anyMultirange are a range and a multirange of any type.
type anyRange interface {
	sentRange
	cells() (lower, upper Bound[any])
	formed(maker string, settings Settings, form func() (checkruntime.RangeValue, bool)) checkruntime.RangeValue
	IsEmpty() bool
}
type anyMultirange interface {
	sentRange
	members() []any
	formed(maker string, settings Settings, form func() (checkruntime.MultirangeValue, bool)) checkruntime.MultirangeValue
}

func (r rangeOf[B]) cells() (lower, upper Bound[any]) {
	of := func(bound Bound[B]) Bound[any] { return Bound[any]{bound.value, bound.present, bound.inclusive} }
	low, high := r.bounds()
	return of(low), of(high)
}
func (r rangeOf[B]) formed(maker string, settings Settings, form func() (checkruntime.RangeValue, bool)) checkruntime.RangeValue {
	if r.held == nil {
		value, _ := form()
		return value
	}
	return formedOnce(&r.held.form, maker, settings, form)
}

func (m Multirange[B, M]) members() []any {
	ranges := make([]any, len(m.list()))
	for index, item := range m.list() {
		ranges[index] = Range[B, M]{item}
	}
	return ranges
}
func (m UncheckedMultirange[B, M]) members() []any {
	ranges := make([]any, len(m.list()))
	for index, item := range m.list() {
		ranges[index] = UncheckedRange[B, M]{item}
	}
	return ranges
}
func (m multirangeOf[B]) formed(maker string, settings Settings, form func() (checkruntime.MultirangeValue, bool)) checkruntime.MultirangeValue {
	if m.held == nil {
		value, _ := form()
		return value
	}
	return formedOnce(&m.held.form, maker, settings, form)
}

// RangeCells are the bounds of a range of any type, both unbounded where it is empty, or false where the value
// is no range. It is for generated code, as are RangeForm, MultirangeCells and MultirangeForm.
func RangeCells(value any) (empty bool, lower, upper Bound[any], ok bool) {
	source, ok := value.(anyRange)
	if !ok {
		return false, lower, upper, false
	}
	lower, upper = source.cells()
	return source.IsEmpty(), lower, upper, true
}

// RangeForm is the evaluator's form of a range, which `form` gives with whether it is kept. A kept one is given
// again to the same maker under the same settings.
func RangeForm(value any, maker string, settings Settings, form func() (checkruntime.RangeValue, bool)) checkruntime.RangeValue {
	return value.(anyRange).formed(maker, settings, form)
}

// MultirangeCells are the ranges of a multirange of any type, or false where the value is none.
func MultirangeCells(value any) (ranges []any, ok bool) {
	source, ok := value.(anyMultirange)
	if !ok {
		return nil, false
	}
	return source.members(), true
}

// MultirangeForm is RangeForm for a multirange.
func MultirangeForm(value any, maker string, settings Settings, form func() (checkruntime.MultirangeValue, bool)) checkruntime.MultirangeValue {
	return value.(anyMultirange).formed(maker, settings, form)
}
