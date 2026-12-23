package pgsid

import (
	"encoding/json"
	"fmt"
	"net"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// Macaddr is a PostgreSQL macaddr: a six-byte MAC address. Its field is unexported, and what makes one
// refuses what the server refuses, with the server's error, a *SQLError. The zero value is the
// address of zeros, and == is the server's equality.
type Macaddr struct{ bytes [6]byte }

// ParseMacaddr reads text as the server reads a macaddr parameter. It panics with an UnansweredError
// where the server's C library decides the text: one that turns on a 0x that no digit follows.
func ParseMacaddr(text string) (Macaddr, error) {
	read := checkruntime.MacaddrFromText(WrapText(text))
	if read.Kind == checkruntime.MacaddrValueUnknown {
		panic(UnansweredError{Function: "macaddr", Reason: "The server's C library decides how it reads a 0x without digits."})
	}
	return macaddrResult(read)
}

// MustParseMacaddr is ParseMacaddr for text known to be a macaddr; it panics on any other.
func MustParseMacaddr(text string) Macaddr { return must(ParseMacaddr(text)) }

// MacaddrFromBytes is the macaddr of six bytes. Other lengths are refused as the server's macaddr
// receive refuses them: fewer with 08P01, more with 22P03.
func MacaddrFromBytes(b []byte) (Macaddr, error) {
	return macaddrResult(pg_catalog.MacaddrRecv28ms(checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: b}, true))
}

// MustMacaddrFromBytes is MacaddrFromBytes for bytes known to be a macaddr; it panics on any other.
func MustMacaddrFromBytes(b []byte) Macaddr { return must(MacaddrFromBytes(b)) }

func macaddrResult(value checkruntime.MacaddrValue) (Macaddr, error) {
	switch value.Kind {
	case checkruntime.MacaddrValueValue:
		return UnwrapMacaddr(value.Value), nil
	case checkruntime.MacaddrValueError:
		return Macaddr{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a macaddr undecided")
}

func (v Macaddr) payload() checkruntime.MacAddress {
	word := func(index int) int { return int(v.bytes[2*index])<<8 | int(v.bytes[2*index+1]) }
	return checkruntime.MacAddress{Word0: word(0), Word1: word(1), Word2: word(2)}
}

func macaddrOf(payload checkruntime.MacAddress) Macaddr {
	var value Macaddr
	for index, word := range [3]int{payload.Word0, payload.Word1, payload.Word2} {
		value.bytes[2*index] = byte(word >> 8)
		value.bytes[2*index+1] = byte(word)
	}
	return value
}

// Bytes is the six bytes, in the order the text writes them.
func (v Macaddr) Bytes() [6]byte { return v.bytes }

// HardwareAddr is the address as net's, which MacaddrFromBytes takes back.
func (v Macaddr) HardwareAddr() net.HardwareAddr { return net.HardwareAddr(v.bytes[:]) }

// String is the server's text: lower case, a colon between each two bytes.
func (v Macaddr) String() string { return pg_catalog.MacaddrToText(WrapMacaddr(v)).Value }

// Key is a text two addresses share exactly when they are equal: String.
func (v Macaddr) Key() string { return v.String() }

// Equal is PostgreSQL's equality, that of the bytes, as == is.
func (v Macaddr) Equal(other Macaddr) bool { return v == other }

// Compare is -1, 0 or 1 in PostgreSQL's order, byte by byte.
func (v Macaddr) Compare(other Macaddr) int {
	return pg_catalog.MacaddrCmpJv7y(WrapMacaddr(v), WrapMacaddr(other)).Value
}

// ScanText reads the macaddr from pgx's codecs.
func (v *Macaddr) ScanText(text pgtype.Text) error {
	if !text.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Macaddr")
	}
	return v.UnmarshalText([]byte(text.String))
}

// TextValue gives pgx's codecs the macaddr.
func (v Macaddr) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Macaddr) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseMacaddr does.
func (v *Macaddr) UnmarshalText(text []byte) error {
	value, err := ParseMacaddr(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Macaddr) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseMacaddr reads text.
func (v *Macaddr) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Macaddr8 is a PostgreSQL macaddr8: an eight-byte MAC address. Its field is unexported, and what makes one
// refuses what the server refuses, with the server's error, a *SQLError. The zero value is the
// address of zeros, and == is the server's equality.
type Macaddr8 struct{ bytes [8]byte }

// ParseMacaddr8 reads text as the server reads a macaddr8 parameter. Six bytes become eight, with
// ff:fe between the third and the fourth.
func ParseMacaddr8(text string) (Macaddr8, error) {
	return macaddr8Result(checkruntime.Macaddr8FromText(WrapText(text)))
}

// MustParseMacaddr8 is ParseMacaddr8 for text known to be a macaddr8; it panics on any other.
func MustParseMacaddr8(text string) Macaddr8 { return must(ParseMacaddr8(text)) }

// Macaddr8FromBytes is the macaddr8 of eight bytes, or of six, which become eight as in text. Other
// lengths are refused as the server's macaddr8 receive refuses them, with 08P01 or 22P03.
func Macaddr8FromBytes(b []byte) (Macaddr8, error) {
	return macaddr8Result(pg_catalog.Macaddr8RecvKzl1(checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: b}, true))
}

// MustMacaddr8FromBytes is Macaddr8FromBytes for bytes known to be a macaddr8; it panics on any other.
func MustMacaddr8FromBytes(b []byte) Macaddr8 { return must(Macaddr8FromBytes(b)) }

func macaddr8Result(value checkruntime.Macaddr8Value) (Macaddr8, error) {
	switch value.Kind {
	case checkruntime.Macaddr8ValueValue:
		return UnwrapMacaddr8(value.Value), nil
	case checkruntime.Macaddr8ValueError:
		return Macaddr8{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a macaddr8 undecided")
}

func (v Macaddr8) payload() checkruntime.MacAddress {
	word := func(index int) int { return int(v.bytes[2*index])<<8 | int(v.bytes[2*index+1]) }
	return checkruntime.MacAddress{Word0: word(0), Word1: word(1), Word2: word(2), Word3: word(3)}
}

func macaddr8Of(payload checkruntime.MacAddress) Macaddr8 {
	var value Macaddr8
	for index, word := range [4]int{payload.Word0, payload.Word1, payload.Word2, payload.Word3} {
		value.bytes[2*index] = byte(word >> 8)
		value.bytes[2*index+1] = byte(word)
	}
	return value
}

// Bytes is the eight bytes, in the order the text writes them.
func (v Macaddr8) Bytes() [8]byte { return v.bytes }

// HardwareAddr is the address as net's, which Macaddr8FromBytes takes back.
func (v Macaddr8) HardwareAddr() net.HardwareAddr { return net.HardwareAddr(v.bytes[:]) }

// String is the server's text: lower case, a colon between each two bytes.
func (v Macaddr8) String() string { return pg_catalog.Macaddr8ToText(WrapMacaddr8(v)).Value }

// Key is a text two addresses share exactly when they are equal: String.
func (v Macaddr8) Key() string { return v.String() }

// Equal is PostgreSQL's equality, that of the bytes, as == is.
func (v Macaddr8) Equal(other Macaddr8) bool { return v == other }

// Compare is -1, 0 or 1 in PostgreSQL's order, byte by byte.
func (v Macaddr8) Compare(other Macaddr8) int {
	return pg_catalog.Macaddr8CmpId7f(WrapMacaddr8(v), WrapMacaddr8(other)).Value
}

// ScanText reads the macaddr8 from pgx's codecs.
func (v *Macaddr8) ScanText(text pgtype.Text) error {
	if !text.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Macaddr8")
	}
	return v.UnmarshalText([]byte(text.String))
}

// TextValue gives pgx's codecs the macaddr8.
func (v Macaddr8) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Macaddr8) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseMacaddr8 does.
func (v *Macaddr8) UnmarshalText(text []byte) error {
	value, err := ParseMacaddr8(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Macaddr8) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseMacaddr8 reads text.
func (v *Macaddr8) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }
