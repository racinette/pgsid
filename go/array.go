package pgsid

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/racinette/pgsid/go/checkruntime"
)

// A PostgreSQL array has a type for each number of dimensions a value may be declared to have, Array1 to
// Array6: a value has that many, or none where it is empty. One the server sent is kept as it came, and
// its elements are read when first needed: a method that needs them panics where the server sent a
// malformed array. An array with a NULL element, a lower bound that is not 1, or both, is read and sent
// as it is.

// ArrayDimension is one dimension of an array: the subscript of its first element and its length.
type ArrayDimension struct{ lower, length int32 }

func NewArrayDimension(lower, length int32) ArrayDimension { return ArrayDimension{lower, length} }
func (d ArrayDimension) Lower() int32                      { return d.lower }
func (d ArrayDimension) Length() int32                     { return d.length }

// arrayParts are an array's dimensions, none where it is empty, and its elements with the last dimension
// varying fastest.
type arrayParts[T any] struct {
	dimensions []ArrayDimension
	elements   []Null[T]
}

// arrayText is what an array of text carries once for all its elements: which of the text types they are,
// the server's encoding, and the collation where it is known.
type arrayText struct {
	kind      textKind
	encoding  ServerEncoding
	collation Null[Collation]
}

// keptForm is the evaluator's form of a container, what made it, and the settings it was made under.
type keptForm[V any] struct {
	maker    string
	settings Settings
	value    V
}

// formedOnce is the form kept, where the same maker made it under the same settings, or the one `form` gives
// with whether it is to be kept.
func formedOnce[V any](form *atomic.Pointer[keptForm[V]], maker string, settings Settings, make func() (V, bool)) V {
	if kept := form.Load(); kept != nil && kept.maker == maker && reflect.DeepEqual(kept.settings, settings) {
		return kept.value
	}
	value, keep := make()
	if keep {
		form.Store(&keptForm[V]{maker, settings, value})
	}
	return value
}

// heldArray is what the copies of an array share.
type heldArray[T any] struct {
	received *receivedArray
	count    int
	once     sync.Once
	parts    arrayParts[T]
	failure  error
	text     *arrayText
	form     atomic.Pointer[keptForm[checkruntime.ArrayValue]]
}

func (h *heldArray[T]) read() (arrayParts[T], error) {
	h.once.Do(func() {
		if h.received != nil {
			// What a reader of an element that panics leaves, so that no later call finds an empty array.
			h.failure = errors.New("its elements were not read to the end")
			h.parts, h.failure = readParts[T](h.received)
		}
	})
	return h.parts, h.failure
}

func (h *heldArray[T]) whole() arrayParts[T] {
	parts, err := h.read()
	if err != nil {
		panic(fmt.Sprintf("pgsid: the server sent a malformed %s[]: %v", h.received.element.Name, err))
	}
	return parts
}

// array is an array of any number of dimensions. The zero value is the empty array.
type array[T any] struct {
	// Arrays are compared by Equal.
	_    [0]func()
	held *heldArray[T]
}

func (a array[T]) state() *heldArray[T] {
	if a.held == nil {
		return &heldArray[T]{}
	}
	return a.held
}

// anyArray is an array of any number of dimensions, of any element type.
type anyArray interface {
	fmt.Stringer
	appendArray(encoder *arrayEncoder, to []byte) ([]byte, error)
	cells() ([]ArrayDimension, []any)
	formed(maker string, settings Settings, form func() (checkruntime.ArrayValue, bool)) checkruntime.ArrayValue
}

func refusedArray(refused checkruntime.BoolValue) error {
	if refused.Kind == checkruntime.BoolValueError {
		return refusal(refused.Error)
	}
	return nil
}

func evaluatedDimensions(dimensions []ArrayDimension) []checkruntime.ArrayDimension {
	converted := make([]checkruntime.ArrayDimension, len(dimensions))
	for index, dimension := range dimensions {
		converted[index] = checkruntime.ArrayDimension{Lower: int(dimension.lower), Length: int(dimension.length)}
	}
	return converted
}

func declaredDimensions(count, declared int) error {
	if count == 0 || count == declared {
		return nil
	}
	return NewSQLError("22023", fmt.Sprintf("an array declared to have %d dimensions cannot have %d", declared, count))
}

// newArray is the array of dimensions and as many elements, whose element type refuses none of them.
func newArray[T any](declared int, dimensions []ArrayDimension, elements []Null[T], given arrayGiven) (array[T], error) {
	if err := declaredDimensions(len(dimensions), declared); err != nil {
		return array[T]{}, err
	}
	element := elementOf[T]()
	settings := given.settings
	elements = ownedElements(elements)
	var carried *arrayText
	switch {
	case element.kind != noText:
		carried = given.text(element)
		for index, item := range elements {
			if !item.Valid {
				continue
			}
			value := element.unwrap(item.V)
			if _, err := settledEncoding(carried.kind.String()+"[]", settings, value); err != nil {
				return array[T]{}, err
			}
			if carried.kind == nameText && !element.domain {
				if cut := identifier(settings, textValue{value: value, encoding: carried.encoding}); cut != value {
					elements[index].V = element.wrap(cut).(T)
				}
			}
		}
	case given.kind != noText:
		panic("pgsid: an array of " + element.name + " is not made as an array of text")
	}
	if err := refusedArray(checkruntime.ArrayPartsRefusal(evaluatedDimensions(dimensions), len(elements))); err != nil {
		return array[T]{}, err
	}
	for _, item := range elements {
		var err error
		if !item.Valid && element.refuseNull != nil {
			err = element.refuseNull(settings)
		} else if item.Valid && element.refuse != nil {
			err = element.refuse(settings, item.V)
		}
		if err != nil {
			return array[T]{}, err
		}
	}
	return madeArray(dimensions, elements, carried), nil
}

func madeArray[T any](dimensions []ArrayDimension, elements []Null[T], text *arrayText) array[T] {
	if len(elements) == 0 {
		dimensions, elements = nil, nil
	}
	return array[T]{held: &heldArray[T]{count: len(dimensions), parts: arrayParts[T]{append([]ArrayDimension(nil), dimensions...), elements}, text: text}}
}

// arrayGiven is what an array is made of beside its elements: the settings, and for one of text which of
// the text types they are of and their collation.
type arrayGiven struct {
	settings  Settings
	kind      textKind
	collation Null[Collation]
}

func ofText(settings Settings, kind textKind) arrayGiven {
	return arrayGiven{settings: settings, kind: kind}
}
func ofTextUnder(settings Settings, kind textKind, collation Collation) arrayGiven {
	return arrayGiven{settings, kind, Null[Collation]{V: collation, Valid: true}}
}

// text is what an array of the element type carries. A domain over a text type says itself which it is
// over, and may have a collation.
func (g arrayGiven) text(element elementType) *arrayText {
	kind := element.kind
	if !element.domain && g.kind != noText {
		kind = g.kind
	}
	collation := kind.defaultCollation()
	switch {
	case g.collation.Valid:
		collation = g.collation.V
	case element.collation.Valid:
		collation = element.collation.V
	}
	encoding := knownSetting(g.settings.ServerEncoding)
	if !encoding.Valid() {
		panic(UnansweredError{Function: kind.String() + "[]", Reason: "The server's encoding is not known.", Settings: []string{"serverEncoding"}})
	}
	return &arrayText{kind, encoding, Null[Collation]{V: collation.within(g.settings), Valid: true}}
}

// flatArray is what a list nested as deep as an array has dimensions comes to: each dimension's length,
// and the elements. Lists of one depth whose lengths differ are ragged.
type flatArray[T any] struct {
	lengths  []int
	elements []Null[T]
	ragged   bool
}

func (f *flatArray[T]) level(level, length int) {
	if len(f.lengths) == level {
		f.lengths = append(f.lengths, length)
	} else if f.lengths[level] != length {
		f.ragged = true
	}
}

func (f *flatArray[T]) array(given arrayGiven) (array[T], error) {
	if f.ragged {
		return array[T]{}, refusedArray(checkruntime.ArrayNestingRefusal())
	}
	var dimensions []ArrayDimension
	if len(f.elements) > 0 {
		for _, length := range f.lengths {
			// A length past the bound is past the limit on an array's size too, which refuses it.
			dimensions = append(dimensions, ArrayDimension{1, int32(min(length, 1<<31-1))})
		}
	}
	return newArray(len(f.lengths), dimensions, f.elements, given)
}

// parseArray reads PostgreSQL's array syntax as the server reads a parameter, for elements of the text type
// given where they are of one.
func parseArray[T any](declared int, settings Settings, kind textKind, text string) (array[T], error) {
	element := elementOf[T]()
	if element.parse == nil {
		panic(UnansweredError{Function: "array_in", Reason: "The text of an element of the type " + element.name + " is not read here."})
	}
	nulls := ArrayNullsArgument(settings)
	plan := checkruntime.PrepareDelimitedArrayText(WrapText(text), rune(element.separator()), nulls)
	undecided := func() {
		waits := []string(nil)
		if nulls < 0 {
			waits = []string{"arrayNulls"}
		}
		panic(UnansweredError{Function: "array_in", Reason: "Whether NULL without quotes is a NULL element is not known.", Settings: waits})
	}
	var carried *arrayText
	if element.kind != noText {
		carried = ofText(settings, kind).text(element)
	}
	var elements []Null[T]
	for index := 0; checkruntime.ArrayTextHasEvent(&plan, checkruntime.MakeInt4Value(index)); index++ {
		switch item := checkruntime.ArrayTextEventAt(&plan, checkruntime.MakeInt4Value(index)); item.Kind {
		case checkruntime.TextValueNull:
			if element.refuseNull != nil {
				if err := element.refuseNull(settings); err != nil {
					return array[T]{}, err
				}
			}
			elements = append(elements, Null[T]{})
		case checkruntime.TextValueValue:
			text := item.Value
			if carried != nil && carried.kind == nameText {
				text = identifier(settings, textValue{value: text, encoding: carried.encoding})
			}
			value, err := element.parse(settings, text)
			if err != nil {
				return array[T]{}, err
			}
			elements = append(elements, Null[T]{V: value.(T), Valid: true})
		case checkruntime.TextValueError:
			return array[T]{}, refusal(item.Error)
		default:
			undecided()
		}
	}
	if plan.State != 1 {
		undecided()
	}
	var dimensions []ArrayDimension
	if len(elements) > 0 {
		for _, dimension := range plan.Dimensions {
			dimensions = append(dimensions, ArrayDimension{int32(dimension.Lower), int32(dimension.Length)})
		}
	}
	if err := declaredDimensions(len(dimensions), declared); err != nil {
		return array[T]{}, err
	}
	return madeArray(dimensions, elements, carried), nil
}

// parsedArray is an array of one number of dimensions, by a value of which another is read from its text.
type parsedArray interface {
	parsedAs(settings Settings, kind textKind, text string) (any, error)
}

func mustArray[A any](value A, err error) A {
	if err != nil {
		panic(err)
	}
	return value
}

// Dimensions are each dimension's lower bound and length; none for the empty array.
func (a array[T]) Dimensions() []ArrayDimension {
	return append([]ArrayDimension(nil), a.state().whole().dimensions...)
}

// DimensionCount is the number of dimensions: that of the type, or 0 for the empty array.
func (a array[T]) DimensionCount() int { return a.state().count }

func (a array[T]) at(subscripts ...int32) Null[T] {
	parts := a.state().whole()
	if len(parts.dimensions) == 0 {
		return Null[T]{}
	}
	place := 0
	for index, dimension := range parts.dimensions {
		offset := int64(subscripts[index]) - int64(dimension.lower)
		if offset < 0 || offset >= int64(dimension.length) {
			return Null[T]{}
		}
		place = place*int(dimension.length) + int(offset)
	}
	return ownedElements(parts.elements[place : place+1])[0]
}

// nested gives the lists of a level, of which there are as many elements as `count`, each made of the
// elements beneath it.
func nested[T, L any](dimensions []ArrayDimension, elements []Null[T], make_ func(dimensions []ArrayDimension, elements []Null[T]) L) []L {
	if len(dimensions) == 0 {
		return []L{}
	}
	lists := make([]L, dimensions[0].length)
	size := len(elements) / len(lists)
	for index := range lists {
		lists[index] = make_(dimensions[1:], elements[index*size:(index+1)*size:(index+1)*size])
	}
	return lists
}
func nested1[T any](_ []ArrayDimension, elements []Null[T]) []Null[T] {
	return ownedElements(elements)
}

// ownedElements is a copy of elements that shares nothing with them their holder can change, so what is
// done to a list an array was made of or has given changes no array.
func ownedElements[T any](elements []Null[T]) []Null[T] {
	copied := append([]Null[T]{}, elements...)
	if own := elementOf[T]().owned; own != nil {
		for index, element := range copied {
			if element.Valid {
				copied[index].V = own(element.V).(T)
			}
		}
	}
	return copied
}

// written is PostgreSQL's array syntax over the text of each present element.
func (p arrayParts[T]) written(to []byte, separator byte, item func(to []byte, value T) ([]byte, error)) ([]byte, error) {
	if len(p.dimensions) == 0 {
		return append(to, "{}"...), nil
	}
	for _, dimension := range p.dimensions {
		if dimension.lower != 1 {
			for _, dimension := range p.dimensions {
				to = fmt.Appendf(to, "[%d:%d]", dimension.lower, dimension.lower+dimension.length-1)
			}
			to = append(to, '=')
			break
		}
	}
	// The braces that open before an element, and close after it, are those of the dimensions it is the
	// first of, and the last.
	braces := func(place int, brace byte) {
		size := 1
		for index := len(p.dimensions) - 1; index >= 0; index-- {
			size *= int(p.dimensions[index].length)
			if place%size != 0 {
				return
			}
			to = append(to, brace)
		}
	}
	for index, element := range p.elements {
		if index > 0 {
			to = append(to, separator)
		}
		braces(index, '{')
		if element.Valid {
			var err error
			if to, err = item(to, element.V); err != nil {
				return nil, err
			}
		} else {
			to = append(to, "NULL"...)
		}
		braces(index+1, '}')
	}
	return to, nil
}

func (e elementType) separator() byte {
	if e.delimiter == 0 {
		return ','
	}
	return e.delimiter
}

func quotedItem(to []byte, text string) []byte {
	to = append(to, '"')
	for index := 0; index < len(text); index++ {
		if text[index] == '"' || text[index] == '\\' {
			to = append(to, '\\')
		}
		to = append(to, text[index])
	}
	return append(to, '"')
}

// String is PostgreSQL's array syntax over each element's own text: {1,NULL,3}, or [0:1]={1,2} where a
// lower bound is not 1. No setting of a session changes it.
func (a array[T]) String() string {
	element := elementOf[T]()
	special := "\"\\{} \t\n\r\v\f" + string(element.separator())
	text, _ := a.state().whole().written(nil, element.separator(), func(to []byte, value T) ([]byte, error) {
		text := element.text(value)
		if text == "" || strings.EqualFold(text, "null") || strings.ContainsAny(text, special) {
			return quotedItem(to, text), nil
		}
		return append(to, text...), nil
	})
	return string(text)
}

// MarshalText is the text, so that encoding/json writes an array as a string.
func (a array[T]) MarshalText() ([]byte, error) { return []byte(a.String()), nil }

func (a array[T]) identicalTo(other array[T]) bool {
	left, right := a.state().whole(), other.state().whole()
	if len(left.elements) != len(right.elements) || len(left.dimensions) != len(right.dimensions) {
		return false
	}
	for index := range left.dimensions {
		if left.dimensions[index] != right.dimensions[index] {
			return false
		}
	}
	element := elementOf[T]()
	for index, first := range left.elements {
		second := right.elements[index]
		if first.Valid != second.Valid || first.Valid && !element.identical(first.V, second.V) {
			return false
		}
	}
	return true
}

// comparedUnder is what two arrays of text are compared under: what they carry, or what a container of them,
// such as a range, has of its own. A zero value, which has no element, is compared under what the other
// carries.
func (a array[T]) comparedUnder(other array[T], function string, container comparison) comparison {
	if a.held == nil || other.held == nil || a.held.text == nil || other.held.text == nil {
		return comparison{}
	}
	left, right := a.held.text, other.held.text
	sameEncoding(function, left.encoding, right.encoding)
	if container.text {
		return container
	}
	if !left.collation.Valid || !right.collation.Valid {
		panic(UnansweredError{Function: function, Reason: "The collation of an array the server sent is not known."})
	}
	if left.kind == unknownText || right.kind == unknownText {
		panic(UnansweredError{Function: function, Reason: "The elements are strings that hold values of another type, which strings do not compare as."})
	}
	collation := derivedCollation("string comparison", left.collation.V, right.collation.V)
	if !collation.Deterministic() {
		panic(UnansweredError{Function: function, Reason: `The collation "` + collation.Name() + `" is not deterministic, so its equality is not that of the characters.`})
	}
	if (left.kind == bpcharText) != (right.kind == bpcharText) {
		panic(UnansweredError{Function: function, Reason: "One array is of bpchar and the other is not, which the server compares under a type a query gives them."})
	}
	return comparison{text: true, padded: left.kind == bpcharText, collation: collation, function: function}
}

// outline is the array as its comparison walks it: which elements are NULL. The elements compare
// themselves.
func (a array[T]) outline() checkruntime.ArrayValue {
	parts := a.state().whole()
	kind := ""
	if text := a.state().text; text != nil {
		kind = "text"
		if text.kind == bpcharText {
			kind = "bpchar"
		}
	}
	elements := make([]checkruntime.ArrayElement, len(parts.elements))
	for index, element := range parts.elements {
		elements[index].Kind = checkruntime.ArrayElementNull
		if element.Valid {
			elements[index].Kind = checkruntime.ArrayElementInt4
		}
	}
	return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueValue, Value: checkruntime.ArrayPayload{
		ElementType: kind,
		Dimensions:  evaluatedDimensions(parts.dimensions),
		Elements:    elements,
	}}
}

// compared is two arrays compared by the evaluator, which asks for the order of the elements as it needs
// it: the order, or 0 for equality.
func (a array[T]) compared(other array[T], function string, container comparison, equality bool, element func(left, right any, under comparison) int) int {
	under := a.comparedUnder(other, function, container)
	left, right := a.state().whole().elements, other.state().whole().elements
	first, second := a.outline(), other.outline()
	first.Value.ElementType = second.Value.ElementType
	plan := checkruntime.PrepareArrayComparison(first, second, equality, true)
	order := checkruntime.ArrayComparisonInitial(&plan)
	for index := 0; checkruntime.ArrayComparisonContinues(&plan, checkruntime.MakeInt4Value(index), order); index++ {
		at := func(right bool) checkruntime.ArrayElement {
			return checkruntime.ArrayComparisonElementAt(&plan, checkruntime.MakeInt4Value(index), right)
		}
		order = checkruntime.ArrayComparisonPair(at(false), at(true), equality)
		if checkruntime.ArrayPairRequiresScalar(order) && left[index].Valid && right[index].Valid {
			order = checkruntime.MakeInt4Value(element(left[index].V, right[index].V, under))
		}
	}
	switch order = checkruntime.FinishArrayComparison(&plan, order); order.Kind {
	case checkruntime.Int4ValueValue:
		return order.Value
	case checkruntime.Int4ValueError:
		panic(refusal(order.Error))
	}
	panic(UnansweredError{Function: function, Reason: "The evaluator leaves the comparison undecided."})
}

func (a array[T]) equalTo(other array[T]) (bool, error) { return a.equalUnder(other, comparison{}) }
func (a array[T]) equalUnder(other array[T], container comparison) (bool, error) {
	element := elementOf[T]()
	if element.equal == nil {
		return false, missingEquality("array_eq", element)
	}
	return a.compared(other, "array_eq", container, true, func(left, right any, under comparison) int {
		return boolIndex(!element.equal(left, right, under))
	}) == 0, nil
}

func (a array[T]) comparedTo(other array[T]) (int, error) { return a.orderUnder(other, comparison{}) }
func (a array[T]) orderUnder(other array[T], container comparison) (int, error) {
	element := elementOf[T]()
	if element.compare == nil {
		element.panicUncompared("btarraycmp")
		return 0, NewSQLError("42883", "could not identify a comparison function for type "+element.name)
	}
	order := a.compared(other, "btarraycmp", container, false, element.compare)
	return boolIndex(order > 0) - boolIndex(order < 0), nil
}

// missingEquality is the server's error for elements without the operator. It panics where the server may
// have it.
func missingEquality(function string, element elementType) error {
	element.panicUncompared(function)
	return NewSQLError("42883", "could not identify an equality operator for type "+element.name)
}

func (e elementType) panicUncompared(function string) {
	if e.uncompared != "" {
		panic(UnansweredError{Function: function, Reason: e.uncompared})
	}
}

// Key is a string two arrays share exactly when they are equal, the same in each language pgsid has
// values for. The error is the server's where the element type has no equality. It panics where Equal
// does.
func (a array[T]) Key() (string, error) { return a.keyUnder(comparison{}) }
func (a array[T]) keyUnder(container comparison) (string, error) {
	element := elementOf[T]()
	if element.equal == nil {
		return "", missingEquality("hash_array", element)
	}
	under := a.comparedUnder(a, "array_eq", container)
	text, _ := a.state().whole().written(nil, element.separator(), func(to []byte, value T) ([]byte, error) {
		return quotedItem(to, element.key(value, under)), nil
	})
	return string(text), nil
}

// inner is the array beneath the type of its number of dimensions.
func (a array[T]) inner() array[T] { return a }

func innerArray[T any](value any) array[T] { return value.(interface{ inner() array[T] }).inner() }

// An array is an element where its type is a domain's over an array type, and a bound of a range over arrays.
func (a array[T]) arrayElement() elementType {
	item := elementOf[T]()
	element := elementType{
		name:       item.name + "[]",
		session:    item.session,
		partial:    item.partial,
		uncompared: item.uncompared,
		text:       func(value any) string { return innerArray[T](value).String() },
		identical:  func(left, right any) bool { return innerArray[T](left).identicalTo(innerArray[T](right)) },
	}
	if item.equal != nil {
		element.equal = func(left, right any, under comparison) bool {
			return mustArray(innerArray[T](left).equalUnder(innerArray[T](right), under))
		}
		element.key = func(value any, under comparison) string { return mustArray(innerArray[T](value).keyUnder(under)) }
	}
	if item.compare != nil {
		element.compare = func(left, right any, under comparison) int {
			return mustArray(innerArray[T](left).orderUnder(innerArray[T](right), under))
		}
	}
	return element
}

func (a array[T]) cells() ([]ArrayDimension, []any) {
	parts := a.state().whole()
	cells := make([]any, len(parts.elements))
	for index, element := range parts.elements {
		cells[index] = element
	}
	return parts.dimensions, cells
}

func (a array[T]) formed(maker string, settings Settings, form func() (checkruntime.ArrayValue, bool)) checkruntime.ArrayValue {
	return formedOnce(&a.state().form, maker, settings, form)
}

// ArrayCells are the dimensions of an array of any number of them and its elements, each a Null of its
// value, or false where the value is no array. It is for generated code, as is ArrayForm.
func ArrayCells(value any) (dimensions []ArrayDimension, cells []any, ok bool) {
	source, ok := value.(anyArray)
	if !ok {
		return nil, nil, false
	}
	dimensions, cells = source.cells()
	return dimensions, cells, true
}

// ArrayForm is the evaluator's form of an array, which `form` gives with whether it is kept. A kept one is
// given again to the same maker under the same settings.
func ArrayForm(value any, maker string, settings Settings, form func() (checkruntime.ArrayValue, bool)) checkruntime.ArrayValue {
	return value.(anyArray).formed(maker, settings, form)
}

// The types of the numbers of dimensions a value may be declared to have.

// Array1 is an array of one dimension, or the empty array, which the zero value is.
type Array1[T any] struct{ array[T] }

// Array2 is an array of two dimensions, or the empty array, which the zero value is.
type Array2[T any] struct{ array[T] }

// Array3 is an array of three dimensions, or the empty array, which the zero value is.
type Array3[T any] struct{ array[T] }

// Array4 is an array of four dimensions, or the empty array, which the zero value is.
type Array4[T any] struct{ array[T] }

// Array5 is an array of five dimensions, or the empty array, which the zero value is.
type Array5[T any] struct{ array[T] }

// Array6 is an array of six dimensions, or the empty array, which the zero value is.
type Array6[T any] struct{ array[T] }

// Array1FromSlice is the array of a list that holds no NULL. It fails as NewArray1 does.
func Array1FromSlice[T any](list []T) (Array1[T], error) {
	elements := make([]Null[T], len(list))
	for index, value := range list {
		elements[index] = Null[T]{V: value, Valid: true}
	}
	return NewArray1(elements)
}

// MustArray1FromSlice is Array1FromSlice for what is known to make an array; it panics with the error on
// any other.
func MustArray1FromSlice[T any](list []T) Array1[T] { return mustArray(Array1FromSlice(list)) }

// Each reads the lists of a level of a nested list into one.

func flat1[T any](flat *flatArray[T], level int, list []Null[T]) {
	flat.level(level, len(list))
	flat.elements = append(flat.elements, list...)
}
func flatLevel[T, L any](flat *flatArray[T], level int, lists []L, next func(*flatArray[T], int, L)) {
	flat.level(level, len(lists))
	for _, list := range lists {
		next(flat, level+1, list)
	}
}
func flat2[T any](flat *flatArray[T], level int, list [][]Null[T]) {
	flatLevel(flat, level, list, flat1[T])
}
func flat3[T any](flat *flatArray[T], level int, list [][][]Null[T]) {
	flatLevel(flat, level, list, flat2[T])
}
func flat4[T any](flat *flatArray[T], level int, list [][][][]Null[T]) {
	flatLevel(flat, level, list, flat3[T])
}
func flat5[T any](flat *flatArray[T], level int, list [][][][][]Null[T]) {
	flatLevel(flat, level, list, flat4[T])
}
func flat6[T any](flat *flatArray[T], level int, list [][][][][][]Null[T]) {
	flatLevel(flat, level, list, flat5[T])
}
