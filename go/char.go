package pgsid

import (
	"cmp"
	"database/sql/driver"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// Char is PostgreSQL's one-byte type "char", which is not char(1). Its field is unexported; == compares
// the bytes. The zero value is byte 0, whose text is empty.
type Char struct{ value byte }

// NewChar is the "char" of a byte.
func NewChar(value byte) Char { return Char{value} }

// ParseChar reads text as the server reads a "char" parameter: its first byte in the server's encoding, or
// the byte that a backslash and three octal digits give, or byte 0 of the empty text. The text é is byte
// 195 under UTF8 and 233 under LATIN1. A text the server cannot hold is refused with its error, a
// *SQLError. It panics where the settings lack the server's encoding.
func ParseChar(settings Settings, text string) (Char, error) {
	encoding, err := settledEncoding(`"char"`, settings, text)
	if err != nil {
		return Char{}, err
	}
	read := pg_catalog.InternalCharFromText(checkruntime.MakeTextValue(text), encodingArgument(encoding))
	if read.Kind != checkruntime.InternalCharValueValue {
		panic(`pgsid: the evaluator read no "char" of a text`)
	}
	return UnwrapChar(read.Value), nil
}

// MustParseChar is ParseChar for a text known to be one the server can hold; it panics on any other.
func MustParseChar(settings Settings, text string) Char { return mustText(ParseChar(settings, text)) }

// Byte is the byte.
func (v Char) Byte() byte { return v.value }

// String is the server's text: the character, empty for byte 0, and \310 in octal for a byte above 127.
func (v Char) String() string { return pg_catalog.TextJ1jh(WrapChar(v)).Value }

// Equal is whether the bytes are the same, as the server's = tells.
func (v Char) Equal(other Char) bool { return v == other }

// Compare is -1, 0 or 1, by the server's order: that of the bytes as unsigned numbers.
func (v Char) Compare(other Char) int { return cmp.Compare(v.value, other.value) }

// Key is a string that is the same for equal bytes alone: the text.
func (v Char) Key() string { return v.String() }

func (v Char) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v Char) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format == pgtype.BinaryFormatCode {
		return append(to, v.value), nil
	}
	return append(to, v.String()...), nil
}
func (v *Char) receiveEncoded(_ carriedSettings, format int16, raw []byte) error {
	if format == pgtype.BinaryFormatCode {
		number, err := exactBytes(`"char"`, raw, 1)
		v.value = byte(number)
		return err
	}
	text := string(raw)
	// Without this package's codec pgx gives database/sql the byte as the character of its number, where
	// the server prints a byte above 127 in octal and byte 0 as nothing.
	if character, size := utf8.DecodeRuneInString(text); size == len(text) && size > 0 && (character == 0 || character >= 0x80 && character <= 0xff) {
		v.value = byte(character)
		return nil
	}
	read := pg_catalog.InternalCharFromText(WrapText(text), checkruntime.TextEncodingUtf8)
	if read.Kind != checkruntime.InternalCharValueValue || UnwrapChar(read.Value).String() != text {
		return malformed(`"char"`, raw)
	}
	*v = UnwrapChar(read.Value)
	return nil
}

// Value is the server's text.
func (v Char) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text.
func (v *Char) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads the text the server prints of a byte.
func (v *Char) UnmarshalText(text []byte) error { return v.Scan(string(text)) }

// WrapChar is the evaluator's value.
func WrapChar(value Char) checkruntime.InternalCharValue {
	return checkruntime.MakeInternalCharValue(int(value.value))
}

// UnwrapChar is the "char" of the evaluator's payload.
func UnwrapChar(payload int) Char { return Char{byte(payload)} }
