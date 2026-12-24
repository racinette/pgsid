package pgsid

import (
	"cmp"
	"database/sql/driver"
	"encoding/binary"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// LSN is a PostgreSQL pg_lsn: a position in the write-ahead log, a 64-bit unsigned number. Its field is
// unexported; == compares the numbers. The zero value is 0/0.
type LSN struct{ value uint64 }

// LSNFromUint64 is the position of this number.
func LSNFromUint64(value uint64) LSN { return LSN{value} }

// ParseLSN reads text as the server reads a pg_lsn parameter: two halves of one to eight hexadecimal
// digits, as 16/B374D848. Anything else is refused with the server's error, a *SQLError.
func ParseLSN(text string) (LSN, error) {
	switch read := pg_catalog.PgLsnFromText(WrapText(text)); read.Kind {
	case checkruntime.PgLsnValueValue:
		return LSN{uint64(read.Value)}, nil
	case checkruntime.PgLsnValueError:
		return LSN{}, refusal(read.Error)
	}
	panic("pgsid: the evaluator read no pg_lsn of a text")
}

// MustParseLSN is ParseLSN for a text known to be a position; it panics on any other.
func MustParseLSN(text string) LSN { return mustText(ParseLSN(text)) }

// Uint64 is the position's number.
func (v LSN) Uint64() uint64 { return v.value }

// String is the server's text: the two halves in upper-case hexadecimal.
func (v LSN) String() string { return fmt.Sprintf("%X/%X", v.value>>32, uint32(v.value)) }

// Equal is whether the positions are the same, as the server's = tells.
func (v LSN) Equal(other LSN) bool { return v == other }

// Compare is -1, 0 or 1, by the server's order: that of the numbers.
func (v LSN) Compare(other LSN) int { return cmp.Compare(v.value, other.value) }

// Key is a string that is the same for equal positions alone: the text.
func (v LSN) Key() string { return v.String() }

func (v LSN) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v LSN) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format == pgtype.BinaryFormatCode {
		return binary.BigEndian.AppendUint64(to, v.value), nil
	}
	return append(to, v.String()...), nil
}
func (v *LSN) receiveEncoded(_ carriedSettings, format int16, raw []byte) (err error) {
	if format == pgtype.BinaryFormatCode {
		v.value, err = exactBytes("pg_lsn", raw, 8)
		return err
	}
	*v, err = ParseLSN(string(raw))
	return err
}

// Value is the server's text.
func (v LSN) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text.
func (v *LSN) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads text as ParseLSN does.
func (v *LSN) UnmarshalText(text []byte) (err error) {
	*v, err = ParseLSN(string(text))
	return err
}

// TID is a PostgreSQL tid: the place of a row version in its table, a block and a line pointer within it.
// Its fields are unexported; == compares them. The zero value is (0,0).
type TID struct {
	block  uint32
	offset uint16
}

// NewTID is the tid of a block and a line pointer.
func NewTID(block uint32, offset uint16) TID { return TID{block, offset} }

// ParseTID reads text as the server reads a tid parameter, whose block wraps where it is a small negative
// number: (-1,1) is (4294967295,1). What the server refuses is refused with its error, a *SQLError.
//
// It panics with an UnansweredError where the text turns on the width of the server's C long, as
// (-4294967295,1) does, and the settings lack its IdentifierInput; and for a part without digits, which
// some C libraries take for 0.
func ParseTID(settings Settings, text string) (TID, error) {
	read := func(library int) checkruntime.TidValue { return pg_catalog.TidFromText(WrapText(text), library) }
	switch value := read(IdentifierInputArgument(settings)); value.Kind {
	case checkruntime.TidValueValue:
		return UnwrapTID(value.Value), nil
	case checkruntime.TidValueError:
		return TID{}, refusal(value.Error)
	}
	if IdentifierInputArgument(settings) == 0 && read(1).Kind != checkruntime.TidValueUnknown {
		panic(UnansweredError{Function: "tid", Reason: "The width of the server's C long decides how it reads it.", Settings: []string{"identifierInput"}})
	}
	panic(UnansweredError{Function: "tid", Reason: "The server's C library decides whether a part without digits is 0 or is refused."})
}

// MustParseTID is ParseTID for a text known to be a tid; it panics on any other.
func MustParseTID(settings Settings, text string) TID { return mustText(ParseTID(settings, text)) }

// Block is the block.
func (v TID) Block() uint32 { return v.block }

// Offset is the line pointer within the block.
func (v TID) Offset() uint16 { return v.offset }

// String is the server's text: (12,3).
func (v TID) String() string { return fmt.Sprintf("(%d,%d)", v.block, v.offset) }

// Equal is whether the places are the same, as the server's = tells.
func (v TID) Equal(other TID) bool { return v == other }

// Compare is -1, 0 or 1, by the server's order: the block, then the line pointer.
func (v TID) Compare(other TID) int {
	return cmp.Or(cmp.Compare(v.block, other.block), cmp.Compare(v.offset, other.offset))
}

// Key is a string that is the same for equal places alone: the text.
func (v TID) Key() string { return v.String() }

func (v TID) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v TID) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format == pgtype.BinaryFormatCode {
		return binary.BigEndian.AppendUint16(binary.BigEndian.AppendUint32(to, v.block), v.offset), nil
	}
	return append(to, v.String()...), nil
}
func (v *TID) receiveEncoded(_ carriedSettings, format int16, raw []byte) error {
	if format == pgtype.BinaryFormatCode {
		number, err := exactBytes("tid", raw, 6)
		*v = TID{uint32(number >> 16), uint16(number)}
		return err
	}
	// Every C library reads what the server prints alike.
	read := pg_catalog.TidFromText(WrapText(string(raw)), 0)
	if read.Kind != checkruntime.TidValueValue {
		return malformed("tid", raw)
	}
	*v = UnwrapTID(read.Value)
	return nil
}

// Value is the server's text.
func (v TID) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text.
func (v *TID) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads the text the server prints of a tid.
func (v *TID) UnmarshalText(text []byte) error { return v.Scan(string(text)) }

// WrapLSN is the evaluator's value, which holds the 64 bits as a signed integer.
func WrapLSN(value LSN) checkruntime.PgLsnValue {
	return checkruntime.PgLsnValue{Kind: checkruntime.PgLsnValueValue, Value: int64(value.value)}
}

// UnwrapLSN is the position of the evaluator's payload.
func UnwrapLSN(payload int64) LSN { return LSN{uint64(payload)} }

// WrapTID is the evaluator's value, one number: the block above the 16 bits of the line pointer.
func WrapTID(value TID) checkruntime.TidValue {
	return checkruntime.TidValue{Kind: checkruntime.TidValueValue, Value: int64(value.block)<<16 | int64(value.offset)}
}

// UnwrapTID is the tid of the evaluator's payload.
func UnwrapTID(payload int64) TID { return TID{uint32(payload >> 16), uint16(payload)} }
