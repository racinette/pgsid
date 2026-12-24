package pgsid

import (
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// JSON is a PostgreSQL json value: the text of one document, kept as written. NewJSON makes one of a
// Go value, and ParseJSON of text. The zero value is the document null, which is not SQL's NULL.
//
// The server has no equality for json, so JSON has none and is not comparable with ==: IsIdentical
// compares the texts. Its fields are unexported.
type JSON[T any] struct {
	_     [0]func()
	state *jsonState[checkruntime.JsonPayload]
}

var jsonOnlyType = jsonType[checkruntime.JsonPayload]{
	name: "json",
	read: func(text string) (checkruntime.JsonPayload, bool) {
		read := checkruntime.MakeJsonValue(text)
		return read.Value, read.Kind == checkruntime.JsonValueValue
	},
	print: func(payload checkruntime.JsonPayload) string { return payload.Source },
	sent: func(payload checkruntime.JsonPayload) bool {
		return pg_catalog.JsonSentValue(payload).Kind == checkruntime.JsonValueValue
	},
}

func (v JSON[T]) held() *jsonState[checkruntime.JsonPayload] {
	if v.state == nil {
		text := "null"
		return &jsonState[checkruntime.JsonPayload]{text: &text}
	}
	return v.state
}

// NewJSON is the json of a Go value, as encoding/json writes it, with the characters <, > and & as
// they are.
//
// What has no document is refused with a *SQLError of the code 22023: what encoding/json fails on,
// such as a NaN, and a string that is not UTF-8. A character the server's encoding lacks is refused
// with the server's error. It panics where the settings lack that encoding, and for a document nested
// deeper than 500 levels, which a server may refuse to read.
func NewJSON[T any](settings Settings, value T) (JSON[T], error) {
	text, err := serialisedJSON(value)
	if err != nil {
		return JSON[T]{}, err
	}
	return ParseJSON[T](settings, text)
}

// ParseJSON is the json of a text, which is kept as written: its spaces, the order of its keys, a key
// given twice and how a number is spelled.
//
// What the server refuses is refused with its error, a *SQLError, without the parser's detail. It
// panics as NewJSON does.
func ParseJSON[T any](settings Settings, text string) (JSON[T], error) {
	if _, err := settledEncoding("json", settings, text); err != nil {
		return JSON[T]{}, err
	}
	read := pg_catalog.JsonFromText(checkruntime.MakeTextValue(text))
	switch read.Kind {
	case checkruntime.JsonValueValue:
		sure := true
		return JSON[T]{state: &jsonState[checkruntime.JsonPayload]{carried: carriedOf(settings), text: &text, payload: &read.Value, sure: &sure}}, nil
	case checkruntime.JsonValueError:
		return JSON[T]{}, refusal(read.Error)
	}
	panic(undecidedDepth("json"))
}

// MustNewJSON is NewJSON for a value known to have a document; it panics on any other.
func MustNewJSON[T any](settings Settings, value T) JSON[T] {
	return mustText(NewJSON(settings, value))
}

// MustParseJSON is ParseJSON for a text known to be a document; it panics on any other.
func MustParseJSON[T any](settings Settings, text string) JSON[T] {
	return mustText(ParseJSON[T](settings, text))
}

// NewSchemaJSON is NewJSON for a value a JSON Schema admits, or the schema's error: the document is
// checked once, as it is sent. It is for generated code.
func NewSchemaJSON[T any](settings Settings, value T, schema JSONSchema) (JSON[T], error) {
	text, err := serialisedJSON(value)
	if err != nil {
		return JSON[T]{}, err
	}
	if err := schema.Validate([]byte(text)); err != nil {
		return JSON[T]{}, err
	}
	made, err := ParseJSON[T](settings, text)
	if err == nil {
		made.state.checked = map[any]error{schema.Key: nil}
	}
	return made, err
}

// Value is the document decoded as encoding/json decodes it into T, anew at each call. Where the value
// was read from a column with a JSON Schema, the document is checked against it first.
func (v JSON[T]) Value() (T, error) { return decodeJSON[T](&jsonOnlyType, v.held()) }

// String is the text, exactly as it was written.
func (v JSON[T]) String() string { return v.held().written(&jsonOnlyType) }

// IsIdentical is whether the values have the same text: 1.0 and 1.00 differ.
func (v JSON[T]) IsIdentical(other JSON[T]) bool { return v.String() == other.String() }

// MarshalJSON is the document itself.
func (v JSON[T]) MarshalJSON() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalJSON keeps a document as written, without the encoding of a server.
func (v *JSON[T]) UnmarshalJSON(data []byte) error {
	v.state = receivedJSON(&jsonOnlyType, carriedSettings{}, pgtype.TextFormatCode, data)
	return nil
}

func (v JSON[T]) serverEncoding() ServerEncoding { return v.held().carried.encoding }
func (v JSON[T]) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return v.held().append(&jsonOnlyType, format, to), nil
}
func (v *JSON[T]) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	v.state = receivedJSON(&jsonOnlyType, carried, format, raw)
	return nil
}
func (v JSON[T]) checkSchema(schema JSONSchema) error { return v.held().check(&jsonOnlyType, schema) }
func (v *JSON[T]) bindSchema(schema JSONSchema, refused func(error) error) {
	v.state.column, v.state.refused = &schema, refused
}

// TextValue is the text, for a type map without this package's codecs.
func (v JSON[T]) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

// Scan reads the server's text, without the settings of its server.
func (v *JSON[T]) Scan(source any) error { return scanEncoded(v, source) }

// WrapJSON is the evaluator's value of a json value.
func WrapJSON[T any](value JSON[T]) checkruntime.JsonValue {
	return checkruntime.JsonValue{Kind: checkruntime.JsonValueValue, Value: value.held().document(&jsonOnlyType)}
}

// UnwrapJSON is the json value of the evaluator's payload.
func UnwrapJSON[T any](payload checkruntime.JsonPayload) JSON[T] {
	return JSON[T]{state: &jsonState[checkruntime.JsonPayload]{payload: &payload}}
}

// AnyJSON is a JSON of any type of document.
type AnyJSON interface {
	EncodedValue
	fmt.Stringer
	// The value as every server reads it, unknown where one may refuse a document nested so deep.
	input() checkruntime.JsonValue
}

func (v JSON[T]) input() checkruntime.JsonValue {
	if !v.held().surely(&jsonOnlyType) {
		return checkruntime.JsonUnknown()
	}
	return WrapJSON(v)
}

// InputJSON is a value as the server reads it from a parameter, given what the server makes of its text
// as it converts it: unknown where the server's stack decides whether it reads the document.
func InputJSON(converted checkruntime.TextValue, value AnyJSON) checkruntime.JsonValue {
	if converted.Kind != checkruntime.TextValueValue {
		return pg_catalog.JsonFromText(converted)
	}
	return value.input()
}
