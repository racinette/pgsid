package pgsid

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// The composite types and row types of a project are types of its generated code, each a struct that
// embeds the Composite of itself. The type tells its fields by a method of its own, and what is done with
// a value is done here.

// CompositeType is a composite type as generated code declares it: its names and its fields.
type CompositeType struct {
	schema, name string
	fields       []compositeField
	// Whether a value carries the server's encoding, as one with a field of text does.
	carries bool
}

// compositeField is a field with what is done with its values.
type compositeField struct {
	CompositeFieldType
	element elementType
}

// CompositeTypeOf is the composite type of a schema with these fields, in the type's order. It is for
// generated code, as is the rest that takes or gives a CompositeType or a FieldType.
func CompositeTypeOf(schema, name string, fields ...CompositeFieldType) CompositeType {
	made := CompositeType{schema: schema, name: name, fields: make([]compositeField, len(fields))}
	for index, field := range fields {
		made.fields[index] = compositeField{field, field.valueType()}
		made.carries = made.carries || field.strings()
	}
	return made
}

func (t CompositeType) printed() string { return printedTypeName(t.schema, t.name) }

// CompositeFieldType is a FieldType of any type of value.
type CompositeFieldType interface {
	fieldName() string
	// Whether the field's values are of a text type.
	strings() bool
	valueType() elementType
	null() any
	parsed(element elementType, settings Settings, text string) (any, error)
	held(element elementType, settings Settings, value any) (any, error)
	// The present value of a cell, and whether the cell has one.
	present(cell any) (any, bool)
	under(function string, left, right carriedSettings) comparison
	reader(m *pgtype.Map, held *pgtype.Type, format int16) func(raw []byte) (any, error)
}

// FieldType is a field of a composite type, whose values are of the Go type T.
type FieldType[T any] struct {
	name       string
	kind       textKind
	collation  Collation
	modifier   Null[int32]
	constraint func(settings Settings, value Null[T]) error
	// Where T is a choice of arrays, an empty one of each number of dimensions, that of the fewest first.
	arrays []T
}

// FieldOf is a field of a name.
func FieldOf[T any](name string) FieldType[T] { return FieldType[T]{name: name} }

// Text is the field with the text type its values are of, or its arrays' elements, and their collation.
func (f FieldType[T]) Text(kind string, collation Collation) FieldType[T] {
	f.kind, f.collation = textKindOf(kind), collation
	return f
}

// Modified is the field under a type modifier.
func (f FieldType[T]) Modified(modifier int32) FieldType[T] {
	f.modifier = Null[int32]{V: modifier, Valid: true}
	return f
}

// Constrained is the field with the constraints of a domain whose values have no Go type of their own: the
// error of the first that refuses a value or a NULL.
func (f FieldType[T]) Constrained(refuse func(settings Settings, value Null[T]) error) FieldType[T] {
	f.constraint = refuse
	return f
}

func (f FieldType[T]) fieldName() string { return f.name }
func (f FieldType[T]) null() any         { return Null[T]{} }
func (f FieldType[T]) valueType() elementType {
	if len(f.arrays) > 0 {
		return choiceElement(f.arrays)
	}
	return elementOf[T]()
}
func (f FieldType[T]) strings() bool {
	if f.kind == noText || len(f.arrays) > 0 {
		return false
	}
	var zero T
	if domain, ok := any(zero).(declaredDomain); ok {
		return domain.Domain_type().kind != noText
	}
	_, array := any(&zero).(fieldArray)
	return !array
}
func (f FieldType[T]) present(cell any) (any, bool) {
	value := cell.(Null[T])
	return value.V, value.Valid
}

// parsed reads the text of a value as its type's reader does.
func (f FieldType[T]) parsed(element elementType, settings Settings, text string) (any, error) {
	if len(f.arrays) > 0 {
		value, err := parsedChoice(f.arrays, settings, f.kind, text)
		if err != nil {
			return nil, err
		}
		return Null[T]{V: value.(T), Valid: true}, nil
	}
	var zero T
	if array, ok := any(zero).(parsedArray); ok {
		value, err := array.parsedAs(settings, f.kind, text)
		if err != nil {
			return nil, err
		}
		return Null[T]{V: value.(T), Valid: true}, nil
	}
	if element.parse == nil {
		panic(UnansweredError{Function: "record_in", Reason: "The text of a field of the type " + element.name + " is not read here."})
	}
	value, err := element.parse(settings, text)
	if err != nil {
		return nil, err
	}
	return Null[T]{V: value.(T), Valid: true}, nil
}

// held is what the server makes of a value it reads for the field, or its error refusing it.
func (f FieldType[T]) held(element elementType, settings Settings, value any) (any, error) {
	cell := value.(Null[T])
	if cell.Valid {
		if err := f.settle(element, settings, &cell.V); err != nil {
			return nil, err
		}
	} else if element.refuseNull != nil {
		if err := element.refuseNull(settings); err != nil {
			return nil, err
		}
	}
	if f.constraint != nil {
		if err := f.constraint(settings, cell); err != nil {
			return nil, err
		}
	}
	return cell, nil
}

func (f FieldType[T]) settle(element elementType, settings Settings, value *T) error {
	if len(f.arrays) > 0 {
		return heldChoice(value, func(array fieldArray) error {
			return array.holdAs(settings, f.kind, f.collation, f.modifier)
		})
	}
	if array, ok := any(value).(fieldArray); ok {
		return array.holdAs(settings, f.kind, f.collation, f.modifier)
	}
	if element.domain {
		return heldDomain(element, settings, f.kind, *value)
	}
	if element.kind != noText && f.kind != noText {
		text, err := settledText(f.kind, f.modifier, settings, element.unwrap(*value))
		if err != nil {
			return err
		}
		*value = element.wrap(text).(T)
	} else if f.modifier.Valid {
		made, err := modified(any(*value), f.modifier.V)
		if err != nil {
			return err
		}
		*value = made.(T)
	}
	if element.refuse != nil {
		if err := element.refuse(settings, *value); err != nil {
			return err
		}
	}
	if element.owned != nil {
		*value = element.owned(*value).(T)
	}
	return nil
}

// under is how two values of the field are compared, given what the composites that have them carry.
func (f FieldType[T]) under(function string, left, right carriedSettings) comparison {
	if !f.strings() {
		return comparison{}
	}
	collation := f.collation
	if collation.IsDefault() {
		if collation = left.defaultCollation(); !collation.ordered() {
			collation = right.defaultCollation()
		}
	}
	if !collation.Deterministic() {
		panic(UnansweredError{Function: function, Reason: `The collation "` + collation.Name() + `" is not deterministic, so its equality is not that of the characters.`})
	}
	return comparison{text: true, padded: f.kind == bpcharText, collation: collation, function: function}
}

func (f FieldType[T]) reader(m *pgtype.Map, held *pgtype.Type, format int16) func(raw []byte) (any, error) {
	read := elementReader[T](m, held, format)
	return func(raw []byte) (any, error) {
		if raw == nil {
			return Null[T]{}, nil
		}
		value, err := read(raw)
		if err == nil && f.kind != noText {
			CarryCollation(&value.V, f.collation)
		}
		return value, err
	}
}

// settledText is the text the server holds of one it reads for a text type under a type modifier.
func settledText(kind textKind, modifier Null[int32], settings Settings, text string) (string, error) {
	encoding, err := settledEncoding(kind.String(), settings, text)
	if err != nil {
		return "", err
	}
	if kind == nameText {
		return identifier(settings, textValue{value: text, encoding: encoding}), nil
	}
	if !modifier.Valid || kind == plainText {
		return text, nil
	}
	// A server of SQL_ASCII counts bytes, each of which is given to the evaluator as a character.
	inBytes := encoding == ServerEncodingSQLASCII && beyondASCII(text)
	given := text
	if inBytes {
		characters := make([]rune, len(text))
		for index := range len(text) {
			characters[index] = rune(text[index])
		}
		given = string(characters)
	}
	coerce := pg_catalog.Varchar2rhn
	if kind == bpcharText {
		coerce = pg_catalog.Bpchar2uas
	}
	made := coerce(WrapText(given), checkruntime.MakeInt4Value(int(modifier.V)), checkruntime.MakeBoolValue(false))
	switch made.Kind {
	case checkruntime.TextValueError:
		return "", refusal(made.Error)
	case checkruntime.TextValueValue:
		if !inBytes {
			return made.Value, nil
		}
		// Only spaces are cut or added, so the bytes left are whole characters.
		var held []byte
		for _, character := range made.Value {
			held = append(held, byte(character))
		}
		return string(held), nil
	}
	panic(undecidedModifier(kind.String()))
}

func undecidedModifier(name string) UnansweredError {
	return UnansweredError{Function: name, Reason: "What the type modifier makes of the value is not known."}
}

// modified is a value of a type that is not one of text under a type modifier, or the server's error refusing
// it; a value of a type that has none, as one a mapping gives a Go type of its own, is as it was.
func modified(value any, modifier int32) (any, error) {
	under := checkruntime.MakeInt4Value(int(modifier))
	implicit := checkruntime.MakeBoolValue(false)
	settled := func(name string, value, refused bool, failure checkruntime.SqlError, of func() any) (any, error) {
		switch {
		case value:
			return of(), nil
		case refused:
			return nil, refusal(failure)
		}
		panic(undecidedModifier(name))
	}
	switch value := value.(type) {
	case Numeric:
		made := pg_catalog.Numeric879l(WrapNumeric(value), under)
		return settled("numeric", made.Kind == checkruntime.NumericValueValue, made.Kind == checkruntime.NumericValueError, made.Error, func() any { return UnwrapNumeric(made.Value) })
	case Bit:
		made := pg_catalog.BitEqck(WrapBit(value), under, implicit)
		return settled("bit", made.Kind == checkruntime.BitValueValue, made.Kind == checkruntime.BitValueError, made.Error, func() any { return UnwrapBit(made.Value) })
	case Varbit:
		made := pg_catalog.Varbit7ap7(WrapVarbit(value), under, implicit)
		return settled("varbit", made.Kind == checkruntime.BitValueValue, made.Kind == checkruntime.BitValueError, made.Error, func() any { return UnwrapVarbit(made.Value) })
	case Time:
		made := pg_catalog.TimeBg2r(WrapTime(value), under)
		return settled("time", made.Kind == checkruntime.TimeValueValue, made.Kind == checkruntime.TimeValueError, made.Error, func() any { return UnwrapTime(made.Value) })
	case Timetz:
		made := pg_catalog.Timetz7slr(WrapTimetz(value), under)
		return settled("timetz", made.Kind == checkruntime.TimetzValueValue, made.Kind == checkruntime.TimetzValueError, made.Error, func() any { return UnwrapTimetz(made.Value) })
	case Timestamp:
		made := pg_catalog.TimestampAkly(WrapTimestamp(value), under)
		return settled("timestamp", made.Kind == checkruntime.TimestampValueValue, made.Kind == checkruntime.TimestampValueError, made.Error, func() any { return UnwrapTimestamp(made.Value) })
	case Timestamptz:
		made := pg_catalog.TimestamptzUwsx(WrapTimestamptz(value), under)
		return settled("timestamptz", made.Kind == checkruntime.TimestamptzValueValue, made.Kind == checkruntime.TimestamptzValueError, made.Error, func() any { return UnwrapTimestamptz(made.Value) })
	case Interval:
		made := pg_catalog.IntervalDrcl(WrapInterval(value), under)
		return settled("interval", made.Kind == checkruntime.IntervalValueValue, made.Kind == checkruntime.IntervalValueError, made.Error, func() any { return UnwrapInterval(made.Value) })
	}
	return value, nil
}

// fieldArray is an array that a field of a composite holds, by its address.
type fieldArray interface {
	holdAs(settings Settings, kind textKind, collation Collation, modifier Null[int32]) error
}

// holdAs makes of the array what the server makes of one it reads for a field: elements of text are of the
// field's type and collation, and each is under its type modifier.
func (a *array[T]) holdAs(settings Settings, kind textKind, collation Collation, modifier Null[int32]) error {
	element := elementOf[T]()
	textual := element.kind != noText
	// The values of a domain are held under its own type modifier.
	cut := textual && kind == nameText && !element.domain
	if !textual && !modifier.Valid || a.held == nil {
		return nil
	}
	held := &heldArray[T]{received: a.held.received, count: a.held.count, text: a.held.text}
	if textual && kind != noText && held.text != nil {
		sameEncoding(kind.String()+"[]", held.text.encoding, knownSetting(settings.ServerEncoding))
		text := *held.text
		collation = collation.within(settings)
		if own := text.collation; own.Valid && own.V.IsDefault() && collation.IsDefault() {
			// The array may know more of the default collation than these settings tell.
			collation = own.V.within(settings)
		}
		text.kind, text.collation = kind, Null[Collation]{V: collation, Valid: true}
		held.text = &text
	}
	if !cut && !modifier.Valid {
		if held.received == nil {
			held.parts = a.held.whole()
		}
		a.held = held
		return nil
	}
	parts := a.held.whole()
	elements := append([]Null[T]{}, parts.elements...)
	for index, item := range elements {
		if !item.Valid {
			continue
		}
		if textual {
			text, err := settledText(kind, modifier, settings, element.unwrap(item.V))
			if err != nil {
				return err
			}
			elements[index].V = element.wrap(text).(T)
			continue
		}
		made, err := modified(any(item.V), modifier.V)
		if err != nil {
			return err
		}
		elements[index].V = made.(T)
	}
	held.received, held.parts = nil, arrayParts[T]{parts.dimensions, elements}
	a.held = held
	return nil
}

// heldComposite is what the copies of a composite share.
type heldComposite struct {
	kind    CompositeType
	carried carriedSettings
	// The fields in the type's order, each a Null of its value.
	values []any
	form   atomic.Pointer[keptForm[checkruntime.CompositeValue]]
}

// Composite is what a composite type C of the generated code is beside its constructor and the accessors
// of its fields. The zero value has NULL for every field.
type Composite[C any] struct {
	// Composites are compared by the functions of their type.
	_    [0]func()
	held *heldComposite
}

// declaredComposite is a composite type of the generated code.
type declaredComposite interface{ Composite_type() CompositeType }

func compositeTypeOf[C any]() CompositeType {
	var zero C
	return any(zero).(declaredComposite).Composite_type()
}

// anyComposite is a composite of any type.
type anyComposite interface {
	compositeType() CompositeType
	// What the value holds, nil in the zero value.
	share() *heldComposite
}

// compositeTarget is where a composite is made or read into.
type compositeTarget interface {
	compositeType() CompositeType
	hold(held *heldComposite)
}

func (c Composite[C]) compositeType() CompositeType {
	if c.held != nil {
		return c.held.kind
	}
	return compositeTypeOf[C]()
}
func (c Composite[C]) share() *heldComposite     { return c.held }
func (c *Composite[C]) hold(held *heldComposite) { c.held = held }

func compositeCells(value anyComposite) []any {
	if held := value.share(); held != nil {
		return held.values
	}
	kind := value.compositeType()
	cells := make([]any, len(kind.fields))
	for index, field := range kind.fields {
		cells[index] = field.null()
	}
	return cells
}

func compositeCarries(value anyComposite) carriedSettings {
	if held := value.share(); held != nil {
		return held.carried
	}
	return carriedSettings{}
}

// String is PostgreSQL's record syntax over each field's own text, nothing for NULL: (1,"a b",). No setting of
// a session changes it.
func (c Composite[C]) String() string { return compositeText(c) }

// MarshalText is the text, so that encoding/json writes a composite as a string.
func (c Composite[C]) MarshalText() ([]byte, error) { return []byte(c.String()), nil }

func compositeText(value anyComposite) string {
	return compositeWritten(value, func(field compositeField, value any) string {
		return quotedPart(field.element.text(value), "")
	})
}

func compositeWritten(value anyComposite, item func(field compositeField, value any) string) string {
	kind := value.compositeType()
	texts := make([]string, len(kind.fields))
	for index, cell := range compositeCells(value) {
		if value, present := kind.fields[index].present(cell); present {
			texts[index] = item(kind.fields[index], value)
		}
	}
	return "(" + strings.Join(texts, ",") + ")"
}

// carriedBy is what a value of the type carries of the settings it is made under.
func (t CompositeType) carriedBy(settings Settings) carriedSettings {
	if !t.carries {
		return carriedSettings{}
	}
	if encoding := knownSetting(settings.ServerEncoding); !encoding.Valid() {
		panic(undecidedEncoding(t.printed(), encoding))
	}
	return carriedOf(settings)
}

// NewComposite is the composite of its fields, each a Null of its type and as the server holds it. The error
// is the server's for the first field it refuses.
func NewComposite[C any](settings Settings, fields ...any) (C, error) {
	return holding[C](madeComposite(compositeTypeOf[C](), settings, fields))
}

func holding[C any](held *heldComposite, err error) (made C, _ error) {
	if err == nil {
		any(&made).(compositeTarget).hold(held)
	}
	return made, err
}

func madeComposite(kind CompositeType, settings Settings, fields []any) (*heldComposite, error) {
	held := &heldComposite{kind: kind, carried: kind.carriedBy(settings), values: make([]any, len(fields))}
	for index, field := range kind.fields {
		var err error
		if held.values[index], err = field.held(field.element, settings, fields[index]); err != nil {
			return nil, err
		}
	}
	return held, nil
}

// MustComposite is the composite a constructor gave; it panics with the error of one that gave none.
func MustComposite[C any](made C, err error) C {
	if err != nil {
		panic(err)
	}
	return made
}

// ParseComposite reads PostgreSQL's record syntax as the server reads a parameter, each field by its type's
// own reader.
func ParseComposite[C any](settings Settings, text string) (C, error) {
	return holding[C](parsedComposite(compositeTypeOf[C](), settings, text))
}

func parsedComposite(kind CompositeType, settings Settings, text string) (*heldComposite, error) {
	held := &heldComposite{kind: kind, carried: kind.carriedBy(settings), values: make([]any, len(kind.fields))}
	plan := pg_catalog.PrepareCompositeText(WrapText(text), len(kind.fields))
	for index, field := range kind.fields {
		if !pg_catalog.CompositeTextHasField(plan) {
			break
		}
		cell, err := field.null(), error(nil)
		if item := pg_catalog.CompositeTextField(plan); item.Kind == checkruntime.TextValueValue {
			if cell, err = field.parsed(field.element, settings, item.Value); err != nil {
				return nil, err
			}
		}
		if held.values[index], err = field.held(field.element, settings, cell); err != nil {
			return nil, err
		}
		// The reader is told that a field was read, and asks nothing of it.
		plan = pg_catalog.AppendCompositeText(plan, checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, true)
	}
	switch read := pg_catalog.FinishCompositeText(plan, kind.name); read.Kind {
	case checkruntime.CompositeValueValue:
		return held, nil
	case checkruntime.CompositeValueError:
		return nil, refusal(read.Error)
	}
	panic(UnansweredError{Function: "record_in", Reason: "The evaluator leaves the text of a composite undecided."})
}

// CompositeField is the field of a composite at its place in the type.
func CompositeField[T, C any](value Composite[C], place int) Null[T] {
	return heldField[T](value.held, place)
}

func heldField[T any](held *heldComposite, place int) Null[T] {
	if held == nil {
		return Null[T]{}
	}
	field := held.values[place].(Null[T])
	if field.Valid && reflect.TypeFor[T]().Kind() == reflect.Slice {
		if own := elementOf[T]().owned; own != nil {
			field.V = own(field.V).(T)
		}
	}
	return field
}

// CompositeString is the text of a composite, which its String is but where a field has that name.
func CompositeString[C any](value Composite[C]) string { return value.String() }

// CompositeIsIdentical is whether each field is the other's, told apart where values that are equal differ.
func CompositeIsIdentical[C any](left, right Composite[C]) bool {
	return identicalComposites(left, right)
}

func identicalComposites(left, right anyComposite) bool {
	kind, others := left.compositeType(), compositeCells(right)
	for index, cell := range compositeCells(left) {
		field := kind.fields[index]
		value, present := field.present(cell)
		other, otherPresent := field.present(others[index])
		if present != otherPresent || present && !field.element.identical(value, other) {
			return false
		}
	}
	return true
}

// CompositeEqual is PostgreSQL's equality: of each field, two NULLs being equal.
func CompositeEqual[C any](left, right Composite[C]) bool {
	return equalComposites(left, right)
}

func equalComposites(left, right anyComposite) bool {
	return comparedComposites(left, right, "record_eq", true, func(element elementType, one, other any, under comparison) int {
		if element.equal == nil {
			panic(missingEquality("record_eq", element))
		}
		return boolIndex(!element.equal(one, other, under))
	}) == 0
}

// CompositeCompare is PostgreSQL's order, -1, 0 or 1: of the first field that differs, a NULL after every value.
func CompositeCompare[C any](left, right Composite[C]) int {
	return orderedComposites(left, right)
}

func orderedComposites(left, right anyComposite) int {
	order := comparedComposites(left, right, "btrecordcmp", false, func(element elementType, one, other any, under comparison) int {
		return element.orderOf("btrecordcmp")(one, other, under)
	})
	return boolIndex(order > 0) - boolIndex(order < 0)
}

// comparedComposites is the order of the first two fields that differ, 0 where none do. The evaluator has the
// rules of a NULL.
func comparedComposites(left, right anyComposite, function string, equality bool, compare func(element elementType, one, other any, under comparison) int) int {
	carried, others := compositeCarries(left), compositeCarries(right)
	sameEncoding(function, carried.encoding, others.encoding)
	outline := func(present bool) checkruntime.ArrayElement {
		if present {
			return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementInt4}
		}
		return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}
	}
	kind, cells := left.compositeType(), compositeCells(right)
	for index, cell := range compositeCells(left) {
		field := kind.fields[index]
		value, present := field.present(cell)
		other, otherPresent := field.present(cells[index])
		order := checkruntime.ArrayComparisonPair(outline(present), outline(otherPresent), equality)
		if checkruntime.ArrayPairRequiresScalar(order) {
			order = checkruntime.MakeInt4Value(compare(field.element, value, other, field.under(function, carried, others)))
		}
		if order.Kind != checkruntime.Int4ValueValue {
			panic(UnansweredError{Function: function, Reason: "The evaluator leaves the order of NULL undecided."})
		}
		if order.Value != 0 {
			return order.Value
		}
	}
	return 0
}

// CompositeKey is a string two composites of a type share exactly when they are equal, the same in each
// language pgsid has values for.
func CompositeKey[C any](value Composite[C]) string {
	return compositeKey(value)
}

func compositeKey(value anyComposite) string {
	carried := compositeCarries(value)
	return compositeWritten(value, func(field compositeField, value any) string {
		element := field.element
		if element.equal == nil {
			panic(missingEquality("record_eq", element))
		}
		return string(quotedItem(nil, element.key(value, field.under("record_eq", carried, carried))))
	})
}

// elementType is a composite type as the type of an array's elements and of a range's bounds.
func (Composite[C]) elementType() elementType {
	return compositeElement(compositeTypeOf[C](), func(held *heldComposite, err error) (any, error) { return holding[C](held, err) })
}

func compositeElement(kind CompositeType, holding func(held *heldComposite, err error) (any, error)) elementType {
	element := elementType{
		name: quotedTypeName(kind.name),
		text: func(value any) string { return compositeText(value.(anyComposite)) },
		identical: func(left, right any) bool {
			return identicalComposites(left.(anyComposite), right.(anyComposite))
		},
		parse: func(settings Settings, text string) (any, error) {
			return holding(parsedComposite(kind, settings, text))
		},
		// The zero value alone was not checked as it was made.
		refuse: func(settings Settings, value any) error {
			if value.(anyComposite).share() != nil {
				return nil
			}
			for _, field := range kind.fields {
				if _, err := field.held(field.element, settings, field.null()); err != nil {
					return err
				}
			}
			return nil
		},
	}
	equality, order := true, true
	for _, field := range kind.fields {
		item := field.element
		element.session = element.session || item.session
		element.partial = element.partial || item.partial
		equality = equality && item.equal != nil
		order = order && item.compare != nil
		if element.uncompared == "" {
			element.uncompared = item.uncompared
		}
	}
	if equality {
		element.equal = func(left, right any, _ comparison) bool {
			return equalComposites(left.(anyComposite), right.(anyComposite))
		}
		element.key = func(value any, _ comparison) string { return compositeKey(value.(anyComposite)) }
	}
	if order {
		element.compare = func(left, right any, _ comparison) int {
			return orderedComposites(left.(anyComposite), right.(anyComposite))
		}
	}
	return element
}

// CompositeCells are the fields of a composite in the type's order, each a Null of its value, or false where
// the value is no composite. It is for generated code, as is CompositeForm.
func CompositeCells(value any) (cells []any, ok bool) {
	source, ok := value.(anyComposite)
	if !ok {
		return nil, false
	}
	return compositeCells(source), true
}

// CompositeForm is the evaluator's form of a composite, which `form` gives with whether it is kept. A kept one
// is given again to the same maker under the same settings.
func CompositeForm(value any, maker string, settings Settings, form func() (checkruntime.CompositeValue, bool)) checkruntime.CompositeValue {
	held := value.(anyComposite).share()
	if held == nil {
		made, _ := form()
		return made
	}
	return formedOnce(&held.form, maker, settings, form)
}

// compositeCodec exchanges the composites of the generated code as the server's own form of them, and any other
// Go type as the codec of pgx it holds does.
type compositeCodec struct {
	*pgtype.CompositeCodec
	// The type's name, by which another type of the same fields is told apart.
	name     string
	exchange *containerExchange
}

// CompositeCodec is the codec of a composite type for a type map, given the names of its schema and the type,
// and its fields as the server has them. It is for generated code.
func CompositeCodec(m *pgtype.Map, schema, name string, fields []pgtype.CompositeCodecField) pgtype.Codec {
	return &compositeCodec{&pgtype.CompositeCodec{Fields: fields}, printedTypeName(schema, name), containersOf(m)}
}

func (c *compositeCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	source, ok := value.(anyComposite)
	if !ok {
		return c.CompositeCodec.PlanEncode(m, oid, format, value)
	}
	kind := source.compositeType()
	return &compositeEncodePlan{codec: c, kind: kind, failure: c.readable(kind), encoders: fieldEncoders(m, c.Fields, format), format: format}
}

func (c *compositeCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	made, ok := target.(compositeTarget)
	if !ok {
		return c.CompositeCodec.PlanScan(m, oid, format, target)
	}
	// pgx plans for the pointer it has not made yet of a value that may be NULL.
	if pointer := reflect.ValueOf(target); pointer.IsNil() {
		made = reflect.New(pointer.Type().Elem()).Interface().(compositeTarget)
	}
	kind := made.compositeType()
	plan := &compositeScanPlan{codec: c, kind: kind, failure: c.readable(kind), format: format}
	if plan.failure == nil {
		for index, field := range c.Fields {
			plan.read = append(plan.read, kind.fields[index].reader(m, field.Type, format))
		}
	}
	return plan
}

// readable is an error where a type's fields on the server are not those its generated type has.
func (c *compositeCodec) readable(kind CompositeType) error {
	if kind.printed() != c.name {
		return fmt.Errorf("pgsid: a value of %s is not exchanged as %s", kind.printed(), c.name)
	}
	held, generated := make([]string, len(c.Fields)), make([]string, len(kind.fields))
	for index, field := range c.Fields {
		held[index] = field.Name
	}
	for index, field := range kind.fields {
		generated[index] = field.fieldName()
	}
	if strings.Join(held, "\x00") == strings.Join(generated, "\x00") {
		return nil
	}
	return fmt.Errorf("pgsid: %s has the fields (%s) on the server and (%s) in the code generated for it", c.name, strings.Join(held, ", "), strings.Join(generated, ", "))
}

func fieldEncoders(m *pgtype.Map, fields []pgtype.CompositeCodecField, format int16) []elementEncoder {
	encoders := make([]elementEncoder, len(fields))
	for index, field := range fields {
		encoders[index] = encoderOf(m, field.Type, format, "the field "+field.Name)
	}
	return encoders
}

type compositeEncodePlan struct {
	codec    *compositeCodec
	kind     CompositeType
	failure  error
	encoders []elementEncoder
	format   int16
}

func (p *compositeEncodePlan) Encode(value any, to []byte) ([]byte, error) {
	if p.failure != nil {
		return nil, p.failure
	}
	return appendComposite(p.kind, value.(anyComposite), p.encoders, p.format, to)
}

// The binary format is the number of fields, then each one's type, length and bytes, -1 for NULL.
func appendComposite(kind CompositeType, value anyComposite, encoders []elementEncoder, format int16, to []byte) ([]byte, error) {
	text := format == pgtype.TextFormatCode
	if text {
		to = append(to, '(')
	} else {
		to = binary.BigEndian.AppendUint32(to, uint32(len(encoders)))
	}
	for index, cell := range compositeCells(value) {
		encoder := &encoders[index]
		item, present := kind.fields[index].present(cell)
		var err error
		switch {
		case text:
			if index > 0 {
				to = append(to, ',')
			}
			if present {
				var written []byte
				written, err = encoder.append(cell, item, []byte{})
				to = append(to, quotedPart(string(written), "")...)
			}
		case present:
			to, err = sizedPart(binary.BigEndian.AppendUint32(to, encoder.oid), func(to []byte) ([]byte, error) { return encoder.append(cell, item, to) })
		default:
			to = binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(to, encoder.oid), 1<<32-1)
		}
		if err != nil {
			return nil, err
		}
	}
	if text {
		to = append(to, ')')
	}
	return to, nil
}

type compositeScanPlan struct {
	codec   *compositeCodec
	kind    CompositeType
	failure error
	read    []func(raw []byte) (any, error)
	format  int16
}

func (p *compositeScanPlan) Scan(raw []byte, target any) error {
	if raw == nil {
		return fmt.Errorf("cannot scan NULL into %T", target)
	}
	if p.failure != nil {
		return p.failure
	}
	fields, err := p.parts(raw)
	if err != nil {
		return fmt.Errorf("pgsid: the server sent %s that is not read: %w", p.codec.name, err)
	}
	held := &heldComposite{kind: p.kind, values: make([]any, len(p.read))}
	if p.kind.carries {
		held.carried = givenSettings(&p.codec.exchange.given)
	}
	for index, read := range p.read {
		// A reader may keep what it is given, which is the connection's.
		if held.values[index], err = read(bytes.Clone(fields[index])); err != nil {
			return fmt.Errorf("pgsid: the field %s of %s: %w", p.codec.Fields[index].Name, p.codec.name, err)
		}
	}
	target.(compositeTarget).hold(held)
	return nil
}

// parts are the bytes of each field, nil for a NULL.
func (p *compositeScanPlan) parts(raw []byte) ([][]byte, error) {
	fields := make([][]byte, len(p.read))
	if p.format == pgtype.TextFormatCode {
		plan := pg_catalog.PrepareCompositeText(checkruntime.MakeTextValue(string(raw)), len(p.read))
		for index := range fields {
			if !pg_catalog.CompositeTextHasField(plan) {
				break
			}
			if item := pg_catalog.CompositeTextField(plan); item.Kind == checkruntime.TextValueValue {
				fields[index] = append([]byte{}, item.Value...)
			}
			plan = pg_catalog.AppendCompositeText(plan, checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, true)
		}
		switch read := pg_catalog.FinishCompositeText(plan, p.kind.name); read.Kind {
		case checkruntime.CompositeValueValue:
			return fields, nil
		case checkruntime.CompositeValueError:
			return nil, refusal(read.Error)
		}
		return nil, errors.New("its text is not read here")
	}
	if len(raw) < 4 {
		return nil, errors.New("its header is cut short")
	}
	if count := int32(binary.BigEndian.Uint32(raw)); int(count) != len(p.read) {
		return nil, fmt.Errorf("it has %d fields, and the generated type has %d", count, len(p.read))
	}
	raw = raw[4:]
	for index, field := range p.codec.Fields {
		if len(raw) < 8 {
			return nil, errors.New("a field is absent")
		}
		if oid := binary.BigEndian.Uint32(raw); oid != field.Type.OID {
			return nil, fmt.Errorf("its field %s is of the type %d, and not %d", field.Name, oid, field.Type.OID)
		}
		raw = raw[4:]
		if binary.BigEndian.Uint32(raw) == 1<<32-1 {
			raw = raw[4:]
			continue
		}
		var err error
		if fields[index], raw, err = sentPart(raw, "a field"); err != nil {
			return nil, err
		}
	}
	if len(raw) > 0 {
		return nil, errors.New("bytes follow its fields")
	}
	return fields, nil
}
