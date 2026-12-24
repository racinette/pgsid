package pgsid

import (
	"database/sql/driver"
	"sync"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// JSONPath is a PostgreSQL jsonpath: a path into a JSON document. ParseJSONPath makes one. A value read
// from a row keeps the server's text, and its path is read once something first needs it. The zero value
// is $, the whole document. Its fields are unexported, and it is not comparable with ==: the server has no
// equality for it. IsIdentical compares the texts.
type JSONPath struct {
	_     [0]func()
	state *jsonpathState
}

// jsonpathState is what the copies of a value share: the text the server prints, or the path it is printed
// of, one at least. Each is made when something first needs it, and kept.
type jsonpathState struct {
	encoding ServerEncoding
	mutex    sync.Mutex
	text     *string
	path     *checkruntime.JsonpathPayload
}

func (v JSONPath) held() *jsonpathState {
	if v.state == nil {
		whole := "$"
		return &jsonpathState{text: &whole}
	}
	return v.state
}

// ParseJSONPath is the path of a text, read as jsonpath input reads it. The server keeps a normal form,
// which String writes. What it refuses is refused with its error, a *SQLError.
//
// The settings' ServerEncoding must be known. A like_regex without the flag q is compiled under the
// database's default collation, so the settings' DefaultCollation must be C for one. It panics with an
// UnansweredError otherwise, and where another encoding than UTF8 decides a path beyond ASCII: one with a
// backslash, and under SQL_ASCII one with such a like_regex too.
func ParseJSONPath(settings Settings, text string) (JSONPath, error) {
	encoding, err := settledEncoding("jsonpath", settings, text)
	if err != nil {
		return JSONPath{}, err
	}
	read := func(collationC bool) checkruntime.JsonpathValue {
		return pg_catalog.JsonpathFromEncodedText(checkruntime.MakeTextValue(text), collationC, encodingArgument(encoding))
	}
	known := DefaultCollationCArgument(settings)
	switch value := read(known); value.Kind {
	case checkruntime.JsonpathValueValue:
		return JSONPath{state: &jsonpathState{encoding: encoding, path: &value.Value}}, nil
	case checkruntime.JsonpathValueError:
		return JSONPath{}, refusal(value.Error)
	case checkruntime.JsonpathValueUnimplemented:
		panic(UnansweredError{Function: "jsonpath", Reason: "The evaluator does not compile its regular expression."})
	}
	if !known && read(true).Kind != checkruntime.JsonpathValueUnknown {
		panic(UnansweredError{Function: "jsonpath", Reason: "The database's default collation, which its like_regex is compiled under, is not known to be C.", Settings: []string{"defaultCollation"}})
	}
	panic(undecidedEncoding("jsonpath", encoding))
}

// MustParseJSONPath is ParseJSONPath for a text known to be a path; it panics on any other.
func MustParseJSONPath(settings Settings, text string) JSONPath {
	return mustText(ParseJSONPath(settings, text))
}

// String is the text the server prints: its keys quoted and lax left out, as $."a"[*]?(@ > 1).
func (v JSONPath) String() string {
	held := v.held()
	held.mutex.Lock()
	defer held.mutex.Unlock()
	if held.text == nil {
		text := pg_catalog.JsonpathToText(checkruntime.JsonpathValue{Kind: checkruntime.JsonpathValueValue, Value: *held.path})
		held.text = &text.Value
	}
	return *held.text
}

// IsIdentical is whether the server prints the two paths alike.
func (v JSONPath) IsIdentical(other JSONPath) bool { return v.String() == other.String() }

func (v JSONPath) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// parsed is the path, which a text the server sent is read for at the first call. It panics where the text
// is none.
func (v JSONPath) parsed() checkruntime.JsonpathPayload {
	held := v.held()
	held.mutex.Lock()
	defer held.mutex.Unlock()
	if held.path == nil {
		read := pg_catalog.JsonpathFromCoercedSourceUtf8(WrapText(*held.text))
		if read.Kind != checkruntime.JsonpathValueValue {
			panic("pgsid: the server sent an invalid jsonpath")
		}
		held.path = &read.Value
	}
	return *held.path
}

func (v JSONPath) serverEncoding() ServerEncoding { return v.held().encoding }

// The binary form is a version byte, then the text.
const jsonpathVersion = 1

func (v JSONPath) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format == pgtype.BinaryFormatCode {
		to = append(to, jsonpathVersion)
	}
	return append(to, v.String()...), nil
}
func (v *JSONPath) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	if format == pgtype.BinaryFormatCode {
		if len(raw) == 0 || raw[0] != jsonpathVersion {
			return malformed("jsonpath", raw)
		}
		raw = raw[1:]
	}
	text := string(raw)
	v.state = &jsonpathState{encoding: carried.encoding, text: &text}
	return nil
}

// Value is the text.
func (v JSONPath) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text, without the encoding of its server.
func (v *JSONPath) Scan(source any) error { return scanEncoded(v, source) }

// WrapJSONPath is the evaluator's value for a function, which gives it as a server of UTF8 does. It panics
// where the value is a text the server sent that is no jsonpath, or holds text the evaluator does not read
// under the server's encoding.
func WrapJSONPath(value JSONPath) checkruntime.JsonpathValue {
	if encoding := value.serverEncoding(); encoding != ServerEncodingUTF8 && beyondASCII(value.String()) {
		panic(undecidedEncoding("jsonpath", encoding))
	}
	return checkruntime.JsonpathValue{Kind: checkruntime.JsonpathValueValue, Value: value.parsed()}
}

// UnwrapJSONPath is the path of the evaluator's payload.
func UnwrapJSONPath(payload checkruntime.JsonpathPayload) JSONPath {
	return JSONPath{state: &jsonpathState{path: &payload}}
}

// InputJSONPath is a value as the server reads it from a parameter's text, given what the server makes of
// that text as it converts it. The path is not read again. It is for generated code.
func InputJSONPath(converted checkruntime.TextValue, value JSONPath) checkruntime.JsonpathValue {
	if converted.Kind != checkruntime.TextValueValue {
		return pg_catalog.JsonpathFromTextUtf8(converted, false)
	}
	return checkruntime.JsonpathValue{Kind: checkruntime.JsonpathValueValue, Value: value.parsed()}
}
