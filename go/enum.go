package pgsid

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// The enums of a project are types of its generated code, each a struct that embeds the Enum of itself. The
// type tells its labels by a method of its own, and what is done with a value is done here.

// EnumType is an enum as generated code declares it: its names and its labels.
type EnumType struct {
	schema, name string
	// The name the server's messages give the type.
	message string
	labels  []string
	// The labels as the evaluator takes them.
	joined string
}

// EnumTypeOf is the enum of a schema with these labels, in the type's order, and the name the server's
// messages give it. It is for generated code, as is the rest that takes or gives an EnumType.
func EnumTypeOf(schema, name, message string, labels ...string) EnumType {
	return EnumType{schema: schema, name: name, message: message, labels: labels, joined: strings.Join(labels, "\x00")}
}

func (t EnumType) printed() string { return printedTypeName(t.schema, t.name) }

// position is the place of a label among the type's, from one, or 0 where it is none of them.
func (t EnumType) position(label string) int32 { return int32(slices.Index(t.labels, label)) + 1 }

func (t EnumType) zero() error {
	return errors.New("pgsid: the zero value of " + t.printed() + " is none of its labels")
}

// Enum is what an enum E of the generated code is beside its constants and its reader. The zero value is no
// label: it is not valid, and is refused wherever a label is sent, written or held.
type Enum[E any] struct {
	// The label's place among the type's, from one, so that the zero value has none.
	position int32
}

// declaredEnum is an enum of the generated code.
type declaredEnum interface{ Enum_type() EnumType }

func enumTypeOf[E any]() EnumType {
	var zero E
	return any(zero).(declaredEnum).Enum_type()
}

// anyEnum is a value of any enum.
type anyEnum interface{ place() int32 }

// enumTarget is where a label is put.
type enumTarget interface{ put(position int32) }

func (e Enum[E]) place() int32        { return e.position }
func (e *Enum[E]) put(position int32) { e.position = position }

func placeOf[E any](value E) int32 { return any(value).(anyEnum).place() }

// EnumLabel is the value of the label at a place among the type's, from one. It is for generated code.
func EnumLabel[E any](position int32) (made E) {
	any(&made).(enumTarget).put(position)
	return made
}

// ParseEnum reads one of the type's labels, as it is written, and refuses any other text with the server's
// error.
func ParseEnum[E any](text string) (value E, _ error) {
	kind := enumTypeOf[E]()
	switch read := pg_catalog.ScalarEnumFromText(WrapText(text), kind.joined, len(kind.labels), kind.message); read.Kind {
	case checkruntime.EnumValueValue:
		return EnumLabel[E](int32(read.Value.Ordinal) + 1), nil
	case checkruntime.EnumValueError:
		return value, refusal(read.Error)
	}
	panic(UnansweredError{Function: "enum_in", Reason: "The evaluator leaves the text of an enum undecided."})
}

// MustParseEnum is ParseEnum for text known to be a label; it panics on any other.
func MustParseEnum[E any](text string) E {
	value, err := ParseEnum[E](text)
	if err != nil {
		panic(err)
	}
	return value
}

// String is the label, and nothing for the zero value.
func (e Enum[E]) String() string {
	if e.position == 0 {
		return ""
	}
	return enumTypeOf[E]().labels[e.position-1]
}

// IsValid is whether the value is a label, which the zero value alone is not.
func (e Enum[E]) IsValid() bool { return e.position != 0 }

// Equal is whether the two are the same label, as == is.
func (e Enum[E]) Equal(other E) bool { return e.Compare(other) == 0 }

// Compare is the order of the two in the type, -1, 0 or 1, which is not that of their texts. The zero value is
// before every label.
func (e Enum[E]) Compare(other E) int {
	place := placeOf(other)
	if e.position == 0 || place == 0 {
		return boolIndex(e.position > place) - boolIndex(e.position < place)
	}
	order := pg_catalog.EnumCmpHjt6(enumForm(e.position), enumForm(place))
	if order.Kind != checkruntime.Int4ValueValue {
		panic(UnansweredError{Function: "enum_cmp", Reason: "The evaluator leaves the order of labels undecided."})
	}
	return order.Value
}

// Key is the label, a string two values share exactly when they are equal, the same in each language pgsid has
// values for. That of the zero value is one no label has.
func (e Enum[E]) Key() string {
	if e.position == 0 {
		return "\x00"
	}
	return e.String()
}

// label is the label's text, or the error refusing the zero value.
func (e Enum[E]) label() (string, error) {
	if e.position == 0 {
		return "", enumTypeOf[E]().zero()
	}
	return e.String(), nil
}

// TextValue gives the label to pgx, which the server reads as it is.
func (e Enum[E]) TextValue() (pgtype.Text, error) {
	label, err := e.label()
	return pgtype.Text{String: label, Valid: err == nil}, err
}

// ScanText reads the label the server sent, which is one the code was generated with.
func (e *Enum[E]) ScanText(text pgtype.Text) error {
	kind := enumTypeOf[E]()
	if !text.Valid {
		return fmt.Errorf("cannot scan NULL into %s", kind.printed())
	}
	position := kind.position(text.String)
	if position == 0 {
		return fmt.Errorf("pgsid: %q is not among the labels %s had when this code was generated, which must be generated again", text.String, kind.printed())
	}
	e.position = position
	return nil
}

// MarshalText is the label, so that encoding/json writes it as a string.
func (e Enum[E]) MarshalText() ([]byte, error) {
	label, err := e.label()
	return []byte(label), err
}

// UnmarshalText reads one of the type's labels.
func (e *Enum[E]) UnmarshalText(text []byte) error {
	value, err := ParseEnum[E](string(text))
	if err == nil {
		e.position = placeOf(value)
	}
	return err
}

func enumForm(position int32) checkruntime.EnumValue {
	if position == 0 {
		return checkruntime.EnumUnknown()
	}
	return checkruntime.MakeEnumValue(int(position) - 1)
}

// EnumLabelOf is the label of a value of an enum or of a domain over one, none for the zero value, and whether
// the value is of such a type. It is for generated code.
func EnumLabelOf(value any) (label Null[string], enum bool) {
	value, _, _ = DomainHeld(value)
	held, enum := value.(interface {
		anyEnum
		String() string
	})
	if !enum || held.place() == 0 {
		return label, enum
	}
	return Null[string]{V: held.String(), Valid: true}, true
}

// arrayElement is an enum as the type of an array's elements, of a range's bounds and of a composite's fields.
func (Enum[E]) arrayElement() elementType { return enumElement(enumTypeOf[E](), ParseEnum[E]) }

func enumElement[E any](kind EnumType, parse func(text string) (E, error)) elementType {
	order := func(left, right any) int { return any(left.(E)).(interface{ Compare(E) int }).Compare(right.(E)) }
	return elementType{
		name:      quotedTypeName(kind.name),
		partial:   true,
		text:      func(value any) string { return kind.labels[value.(anyEnum).place()-1] },
		identical: func(left, right any) bool { return left == right },
		equal:     func(left, right any, _ comparison) bool { return order(left, right) == 0 },
		key:       func(value any, _ comparison) string { return kind.labels[value.(anyEnum).place()-1] },
		compare:   func(left, right any, _ comparison) int { return order(left, right) },
		parse:     func(_ Settings, text string) (any, error) { return parse(text) },
		refuse: func(_ Settings, value any) error {
			if value.(anyEnum).place() == 0 {
				return kind.zero()
			}
			return nil
		},
	}
}
