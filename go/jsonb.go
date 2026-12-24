package pgsid

import (
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// JSONB is a PostgreSQL jsonb value: one document, whose text the server writes in one form. NewJSONB
// makes one of a Go value, and ParseJSONB of text. The zero value is the document null, which is not
// SQL's NULL.
//
// Its fields are unexported, and it is not comparable with ==: Equal is the server's equality, and Key
// a string for a map. A value read from a row keeps the server's text, which is read when something
// first needs the document. Only then does a text that is none panic.
type JSONB[T any] struct {
	_     [0]func()
	state *jsonState[checkruntime.JsonbPayload]
}

var jsonbType = jsonType[checkruntime.JsonbPayload]{
	name: "jsonb",
	read: func(text string) (checkruntime.JsonbPayload, bool) {
		read := checkruntime.JsonbFromOutputText(checkruntime.MakeTextValue(text))
		return read.Value, read.Kind == checkruntime.JsonbValueValue
	},
	print: printedJSONB,
	sent: func(payload checkruntime.JsonbPayload) bool {
		return pg_catalog.JsonbSentValue(payload).Kind == checkruntime.JsonbValueValue
	},
	version: "\x01",
}

func madeJSONB(payload checkruntime.JsonbPayload) checkruntime.JsonbValue {
	return checkruntime.JsonbValue{Kind: checkruntime.JsonbValueValue, Value: payload}
}

func printedJSONB(payload checkruntime.JsonbPayload) string {
	text := pg_catalog.JsonbTextContext(madeJSONB(payload), true)
	if text.Kind != checkruntime.TextValueValue {
		panic("pgsid: the evaluator wrote no text for a jsonb value")
	}
	return text.Value
}

func (v JSONB[T]) held() *jsonState[checkruntime.JsonbPayload] {
	if v.state == nil {
		text := "null"
		return &jsonState[checkruntime.JsonbPayload]{text: &text}
	}
	return v.state
}

// NewJSONB is the jsonb of a Go value, as encoding/json writes it.
//
// What NewJSON refuses is refused, and a string with the character U+0000, which the server's jsonb
// refuses. It panics where the settings lack the server's encoding, under LATIN1 for a key beyond ASCII
// beside another, and for a document nested deeper than 500 levels, which a server may refuse to read.
// The value takes the database's default collation from the settings where they have it.
func NewJSONB[T any](settings Settings, value T) (JSONB[T], error) {
	text, err := serialisedJSON(value)
	if err != nil {
		return JSONB[T]{}, err
	}
	return parseJSONB[T](settings, text, true)
}

// ParseJSONB is the jsonb of a text, read as jsonb input reads it: of a key given twice the last is
// kept, and a number keeps every digit.
//
// What the server refuses is refused with its error, a *SQLError, without the parser's detail. It
// panics as NewJSONB does, and for an escape beyond ASCII, such as \u00e9, under another encoding than
// UTF8.
func ParseJSONB[T any](settings Settings, text string) (JSONB[T], error) {
	return parseJSONB[T](settings, text, false)
}

// `escapes` tells whether an escape beyond ASCII is one the serialiser wrote of a character it was
// given, rather than one the server converts to its encoding.
func parseJSONB[T any](settings Settings, text string, escapes bool) (JSONB[T], error) {
	encoding, err := settledEncoding("jsonb", settings, text)
	if err != nil {
		return JSONB[T]{}, err
	}
	utf8 := encoding == ServerEncodingUTF8
	given := checkruntime.MakeTextValue(text)
	read := checkruntime.JsonbFromTextContext(given, escapes || utf8)
	switch read.Kind {
	case checkruntime.JsonbValueValue:
	case checkruntime.JsonbValueError:
		return JSONB[T]{}, refusal(read.Error)
	default:
		if !escapes && !utf8 {
			under := checkruntime.JsonbFromTextContext(given, true).Kind
			if under == checkruntime.JsonbValueValue || under == checkruntime.JsonbValueError {
				panic(undecidedEncoding("jsonb", encoding))
			}
		}
		panic(undecidedDepth("jsonb"))
	}
	if !utf8 {
		// A server of LATIN1 has keys beyond ASCII in an order of its own, which is not written here.
		if encoding == ServerEncodingLATIN1 && checkruntime.JsonbToText(read).Kind != checkruntime.TextValueValue {
			panic(undecidedEncoding("jsonb", encoding))
		}
		if refused, _ := TextRefusal(printedJSONB(read.Value), settings); refused != nil {
			return JSONB[T]{}, refused
		}
	}
	sure := true
	return JSONB[T]{state: &jsonState[checkruntime.JsonbPayload]{carried: carriedOf(settings), payload: &read.Value, sure: &sure}}, nil
}

// MustNewJSONB is NewJSONB for a value known to have a document; it panics on any other.
func MustNewJSONB[T any](settings Settings, value T) JSONB[T] {
	return mustText(NewJSONB(settings, value))
}

// MustParseJSONB is ParseJSONB for a text known to be a document; it panics on any other.
func MustParseJSONB[T any](settings Settings, text string) JSONB[T] {
	return mustText(ParseJSONB[T](settings, text))
}

// NewSchemaJSONB is NewJSONB for a value a JSON Schema admits, or the schema's error: the document is
// checked once, as it is sent. It is for generated code.
func NewSchemaJSONB[T any](settings Settings, value T, schema JSONSchema) (JSONB[T], error) {
	text, err := serialisedJSON(value)
	if err != nil {
		return JSONB[T]{}, err
	}
	if err := schema.Validate([]byte(text)); err != nil {
		return JSONB[T]{}, err
	}
	made, err := parseJSONB[T](settings, text, true)
	if err == nil {
		made.state.checked = map[any]error{schema.Key: nil}
	}
	return made, err
}

// Value is the document decoded as encoding/json decodes it into T, anew at each call. Where the value
// was read from a column with a JSON Schema, the document is checked against it first.
func (v JSONB[T]) Value() (T, error) { return decodeJSON[T](&jsonbType, v.held()) }

// String is the text the server prints: {"b": 1, "aa": 2}, with the shorter keys first.
func (v JSONB[T]) String() string { return v.held().written(&jsonbType) }

// Equal is whether the values are equal, as the server's = tells: a number is compared by its value,
// so that 1.0 equals 1.00, and keys in any order. It panics with an UnansweredError for values of two
// server encodings.
func (v JSONB[T]) Equal(other JSONB[T]) bool {
	left, right := v.held(), other.held()
	sameEncoding("jsonb_eq", left.carried.encoding, right.carried.encoding)
	if left == right || left.sameText(right) {
		return true
	}
	equal := pg_catalog.JsonbEqTfah(WrapJSONB(v), WrapJSONB(other))
	if equal.Kind != checkruntime.BoolValueValue {
		panic("pgsid: the evaluator left a jsonb comparison undecided")
	}
	return equal.Value
}

// Key is a string two values share exactly when they are equal, for a map.
func (v JSONB[T]) Key() string {
	key := pg_catalog.JsonbKeyText(v.held().document(&jsonbType))
	if key.Kind != checkruntime.TextValueValue {
		panic("pgsid: the evaluator wrote no key for a jsonb value")
	}
	return key.Value
}

// IsIdentical is whether the values have the same text: 1.0 and 1.00, which are equal, differ.
func (v JSONB[T]) IsIdentical(other JSONB[T]) bool { return v.String() == other.String() }

// MarshalJSON is the document itself.
func (v JSONB[T]) MarshalJSON() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalJSON reads a document as jsonb input does, without the encoding of a server. It fails where
// a constructor refuses the document or panics for its depth.
func (v *JSONB[T]) UnmarshalJSON(data []byte) error {
	read := checkruntime.JsonbFromTextContext(checkruntime.MakeTextValue(string(data)), true)
	switch read.Kind {
	case checkruntime.JsonbValueValue:
		sure := true
		v.state = &jsonState[checkruntime.JsonbPayload]{payload: &read.Value, sure: &sure}
		return nil
	case checkruntime.JsonbValueError:
		return refusal(read.Error)
	}
	return undecidedDepth("jsonb")
}

func (v JSONB[T]) serverEncoding() ServerEncoding { return v.held().carried.encoding }
func (v JSONB[T]) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return v.held().append(&jsonbType, format, to), nil
}
func (v *JSONB[T]) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	v.state = receivedJSON(&jsonbType, carried, format, raw)
	return nil
}
func (v JSONB[T]) checkSchema(schema JSONSchema) error { return v.held().check(&jsonbType, schema) }
func (v *JSONB[T]) bindSchema(schema JSONSchema, refused func(error) error) {
	v.state.column, v.state.refused = &schema, refused
}

// TextValue is the server's text, for a type map without this package's codecs.
func (v JSONB[T]) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

// Scan reads the server's text, without the settings of its server.
func (v *JSONB[T]) Scan(source any) error { return scanEncoded(v, source) }

// WrapJSONB is the evaluator's value of a jsonb value.
func WrapJSONB[T any](value JSONB[T]) checkruntime.JsonbValue {
	return madeJSONB(value.held().document(&jsonbType))
}

// UnwrapJSONB is the jsonb value of the evaluator's payload.
func UnwrapJSONB[T any](payload checkruntime.JsonbPayload) JSONB[T] {
	return JSONB[T]{state: &jsonState[checkruntime.JsonbPayload]{payload: &payload}}
}

// AnyJSONB is a JSONB of any type of document.
type AnyJSONB interface {
	EncodedValue
	fmt.Stringer
	// The value as every server reads it, unknown where one may refuse a document nested so deep.
	input() checkruntime.JsonbValue
}

func (v JSONB[T]) input() checkruntime.JsonbValue {
	if !v.held().surely(&jsonbType) {
		return checkruntime.JsonbUnknown()
	}
	return WrapJSONB(v)
}

// InputJSONB is a value as the server reads it from a parameter, given what the server makes of its text
// as it converts it: unknown where the server's stack decides whether it reads the document.
func InputJSONB(converted checkruntime.TextValue, value AnyJSONB) checkruntime.JsonbValue {
	if converted.Kind != checkruntime.TextValueValue {
		return checkruntime.JsonbFromTextContext(converted, true)
	}
	return value.input()
}
