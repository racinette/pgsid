package pgsid

import (
	"bytes"
	"encoding"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
)

// jsonType is what the evaluator does for json or jsonb, whose payload P is.
type jsonType[P any] struct {
	name string
	// read is the payload of a text the server printed, false of one that is no document.
	read  func(string) (P, bool)
	print func(P) string
	// sent is whether every server reads the document: its stack may refuse one nested deep.
	sent func(P) bool
	// The bytes the binary form has before the text.
	version string
}

// jsonState is what the copies of a value share. Each form that is absent is made when something
// first needs it, and kept.
type jsonState[P any] struct {
	carried carriedSettings
	mutex   sync.Mutex
	// The text, nil until a value made of a document prints it.
	text *string
	// The evaluator's document, and whether the text was read for it.
	payload *P
	read    bool
	sure    *bool
	// The schemas the document was checked against, each with why it is refused.
	checked map[any]error
	// The schema of the column the value was read from, which Value checks.
	column  *JSONSchema
	refused func(error) error
}

// JSONSchema is a JSON Schema documents are checked against. Its key, which is compared with ==, tells
// one schema from another. It is for generated code.
type JSONSchema struct {
	Key      any
	Validate func(document []byte) error
}

func (s *jsonState[P]) written(of *jsonType[P]) string {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.text == nil {
		text := of.print(*s.payload)
		s.text = &text
	}
	return *s.text
}

// sameText is whether both have their text at hand, and the same one.
func (s *jsonState[P]) sameText(other *jsonState[P]) bool {
	text := func(state *jsonState[P]) *string {
		state.mutex.Lock()
		defer state.mutex.Unlock()
		return state.text
	}
	left, right := text(s), text(other)
	return left != nil && right != nil && *left == *right
}

// document is the payload, read of the text once. It panics on a text that is no document.
func (s *jsonState[P]) document(of *jsonType[P]) P {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.payload == nil && !s.read {
		s.read = true
		if payload, ok := of.read(*s.text); ok {
			s.payload = &payload
		}
	}
	if s.payload == nil {
		panic("pgsid: the server sent an invalid " + of.name)
	}
	return *s.payload
}

// surely is whether every server reads the document it is sent.
func (s *jsonState[P]) surely(of *jsonType[P]) bool {
	payload := s.document(of)
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.sure == nil {
		sure := of.sent(payload)
		s.sure = &sure
	}
	return *s.sure
}

// check is why the schema refuses the document, nil where it admits it, found out once.
func (s *jsonState[P]) check(of *jsonType[P], schema JSONSchema) error {
	text := s.written(of)
	s.mutex.Lock()
	defer s.mutex.Unlock()
	refused, known := s.checked[schema.Key]
	if !known {
		refused = schema.Validate([]byte(text))
		if s.checked == nil {
			s.checked = map[any]error{}
		}
		s.checked[schema.Key] = refused
	}
	return refused
}

// columnRefusal is the error of the column's schema, nil of a value that has none.
func (s *jsonState[P]) columnRefusal(of *jsonType[P]) error {
	if s.column == nil {
		return nil
	}
	if err := s.check(of, *s.column); err != nil {
		return s.refused(err)
	}
	return nil
}

func (s *jsonState[P]) append(of *jsonType[P], format int16, to []byte) []byte {
	if format == pgtype.BinaryFormatCode {
		to = append(to, of.version...)
	}
	return append(to, s.written(of)...)
}

func receivedJSON[P any](of *jsonType[P], carried carriedSettings, format int16, raw []byte) *jsonState[P] {
	text := string(raw)
	if format == pgtype.BinaryFormatCode {
		// A version this package does not know leaves a text that is no document.
		text = strings.TrimPrefix(text, of.version)
	}
	return &jsonState[P]{carried: carried, text: &text}
}

// decodeJSON is a document as T.
func decodeJSON[T, P any](of *jsonType[P], state *jsonState[P]) (T, error) {
	var value T
	if err := state.columnRefusal(of); err != nil {
		return value, err
	}
	err := json.Unmarshal([]byte(state.written(of)), &value)
	if err != nil {
		var none T
		value = none
		if state.column != nil {
			err = state.refused(err)
		}
	}
	return value, err
}

// serialisedJSON is a value's document as encoding/json writes it, without its escapes of characters
// HTML gives a meaning. What has none, and what encoding/json would change without a word, is refused
// with 22023.
func serialisedJSON(value any) (string, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return "", unserialised(err)
	}
	text := strings.TrimSuffix(buffer.String(), "\n")
	if (strings.Contains(text, "\ufffd") || strings.Contains(text, `\ufffd`)) && holdsInvalidText(reflect.ValueOf(value)) {
		return "", unserialised(errors.New("a string is not valid UTF-8"))
	}
	return plainEscapes(text), nil
}

func unserialised(err error) error {
	return NewSQLError("22023", "a value has no JSON document: "+err.Error())
}

// holdsInvalidText is whether a value that encoding/json wrote with a character U+FFFD holds a string
// that is no UTF-8, in place of whose bytes it writes one.
func holdsInvalidText(value reflect.Value) bool {
	if !value.IsValid() {
		return false
	}
	if value.CanInterface() && (value.Kind() != reflect.Pointer || !value.IsNil()) {
		switch written := value.Interface().(type) {
		case json.Marshaler:
			document, err := written.MarshalJSON()
			return err == nil && !utf8.Valid(document)
		case encoding.TextMarshaler:
			text, err := written.MarshalText()
			return err == nil && !utf8.Valid(text)
		}
	}
	switch value.Kind() {
	case reflect.String:
		return !utf8.ValidString(value.String())
	case reflect.Pointer, reflect.Interface:
		return holdsInvalidText(value.Elem())
	case reflect.Slice, reflect.Array:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			return false
		}
		for index := range value.Len() {
			if holdsInvalidText(value.Index(index)) {
				return true
			}
		}
	case reflect.Map:
		for entries := value.MapRange(); entries.Next(); {
			if holdsInvalidText(entries.Key()) || holdsInvalidText(entries.Value()) {
				return true
			}
		}
	case reflect.Struct:
		for index := range value.NumField() {
			field := value.Type().Field(index)
			if (field.IsExported() || field.Anonymous) && field.Tag.Get("json") != "-" && holdsInvalidText(value.Field(index)) {
				return true
			}
		}
	}
	return false
}

// plainEscapes writes the two characters above ASCII that encoding/json escapes as they are.
func plainEscapes(text string) string {
	if !strings.Contains(text, `\u202`) {
		return text
	}
	var plain strings.Builder
	for index := 0; index < len(text); index++ {
		if text[index] != '\\' {
			plain.WriteByte(text[index])
			continue
		}
		if rest := text[index:]; strings.HasPrefix(rest, `\u2028`) || strings.HasPrefix(rest, `\u2029`) {
			plain.WriteRune('\u2028' + rune(rest[5]-'8'))
			index += 5
		} else {
			plain.WriteString(rest[:2])
			index++
		}
	}
	return plain.String()
}

func undecidedDepth(name string) UnansweredError {
	return UnansweredError{Function: name, Reason: "The server's stack and memory decide whether it reads a document so deep or so large."}
}

// schemaDocument is a value a JSON Schema can be checked of.
type schemaDocument interface {
	checkSchema(JSONSchema) error
	serverEncoding() ServerEncoding
}
type schemaTarget interface {
	bindSchema(JSONSchema, func(error) error)
}

// BindJSONSchema gives a JSON or JSONB just read from a column the column's schema, which Value then
// checks; `refused` makes the error of what the schema refuses. It is for generated code.
func BindJSONSchema(target any, schema JSONSchema, refused func(error) error) error {
	bound, ok := target.(schemaTarget)
	if !ok {
		return fmt.Errorf("a JSON Schema checks a pgsid.JSON or pgsid.JSONB, not a %T", target)
	}
	bound.bindSchema(schema, refused)
	return nil
}

// CheckJSONSchema is why a schema refuses a JSON or JSONB, nil where it admits it: a value checked
// against the schema before is not checked again. known is false of any other value. It is for
// generated code.
func CheckJSONSchema(value any, schema JSONSchema) (refused error, known bool) {
	document, ok := value.(schemaDocument)
	if !ok {
		return nil, false
	}
	return document.checkSchema(schema), true
}

// DocumentText is the text of a JSON, a JSONB or a JSONPath as the evaluator reads it: unknown where it is beyond
// ASCII and the server's encoding is not known to be UTF8. It is for generated code.
func DocumentText(value fmt.Stringer, serverUTF8 bool) checkruntime.TextValue {
	text := value.String()
	if !serverUTF8 && strings.ContainsFunc(text, func(character rune) bool { return character > 0x7f }) {
		return checkruntime.TextUnknown()
	}
	return checkruntime.MakeTextValue(text)
}

// ReadDocument is the text of a JSON, or of a JSONB, and whether every server reads the document; known
// is false of any other value. It is for generated code.
func ReadDocument(value any, jsonb bool) (text string, read, known bool) {
	if document, ok := value.(AnyJSONB); ok && jsonb {
		return document.String(), document.input().Kind == checkruntime.JsonbValueValue, true
	}
	if document, ok := value.(AnyJSON); ok && !jsonb {
		return document.String(), document.input().Kind == checkruntime.JsonValueValue, true
	}
	return "", false, false
}

func registerJSON(m *pgtype.Map) {
	for _, oids := range [][2]uint32{{pgtype.JSONOID, pgtype.JSONArrayOID}, {pgtype.JSONBOID, pgtype.JSONBArrayOID}} {
		wrapCodec(m, oids[0], [][2]uint32{{oids[1], oids[0]}}, func(codec pgtype.Codec) pgtype.Codec {
			return &encodedCodec{Codec: codec}
		})
	}
}
