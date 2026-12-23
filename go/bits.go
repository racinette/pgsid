package pgsid

import (
	"cmp"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

func bitsResult(value checkruntime.BitValue) (checkruntime.BitPayload, error) {
	switch value.Kind {
	case checkruntime.BitValueValue:
		return value.Value, nil
	case checkruntime.BitValueError:
		return checkruntime.BitPayload{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a bit string undecided")
}

func wrapBits(payload checkruntime.BitPayload) checkruntime.BitValue {
	return checkruntime.BitValue{Kind: checkruntime.BitValueValue, Value: payload}
}

func bitsFromBools(bits []bool) (checkruntime.BitPayload, error) {
	packed := make([]byte, (len(bits)+7)/8)
	for index, bit := range bits {
		if bit {
			packed[index/8] |= 0x80 >> (index % 8)
		}
	}
	return bitsResult(pg_catalog.BitFromBytes(packed, int64(len(bits))))
}

func bitAt(payload checkruntime.BitPayload, i int) bool {
	return payload.Bytes[i/8]&(0x80>>(i%8)) != 0
}

func bitBools(payload checkruntime.BitPayload) []bool {
	bits := make([]bool, payload.Length)
	for index := range bits {
		bits[index] = bitAt(payload, index)
	}
	return bits
}

// The bytes pgx reads into and hands over are not shared with the value, which never changes.
func scanBits(from pgtype.Bits, name string) (checkruntime.BitPayload, error) {
	if !from.Valid {
		return checkruntime.BitPayload{}, fmt.Errorf("cannot scan NULL into pgsid.%s", name)
	}
	return bitsResult(pg_catalog.BitFromBytes(append([]byte{}, from.Bytes...), int64(from.Len)))
}

// Bit is a PostgreSQL bit: a string of bits. Its field is unexported, and what makes one refuses what the
// server refuses, with the server's error, a *SQLError. It has no declared length, which is a
// column's. The zero value is the empty bit string. == does not compile on it: Equal compares two,
// and Key gives a map its key.
type Bit struct{ payload checkruntime.BitPayload }

// ParseBit reads text as the server reads a bit parameter: binary digits, with or without a b before
// them, or hexadecimal digits after an x.
func ParseBit(text string) (Bit, error) {
	payload, err := bitsResult(checkruntime.BitFromText(WrapText(text)))
	return Bit{payload}, err
}

// MustParseBit is ParseBit for text known to be a bit; it panics on any other.
func MustParseBit(text string) Bit { return must(ParseBit(text)) }

// BitFromBools is the bit of these bits, the leftmost first. More than a bit holds are refused.
func BitFromBools(bits []bool) (Bit, error) {
	payload, err := bitsFromBools(bits)
	return Bit{payload}, err
}

// MustBitFromBools is BitFromBools for no more bits than a bit holds; it panics on more.
func MustBitFromBools(bits []bool) Bit { return must(BitFromBools(bits)) }

// Len is the number of bits.
func (v Bit) Len() int { return v.payload.Length }

// Get returns the bit at a position counted from the left, from 0, and false where there is none.
func (v Bit) Get(i int) (bit, ok bool) {
	if i < 0 || i >= v.Len() {
		return false, false
	}
	return bitAt(v.payload, i), true
}

// Bools is every bit, the leftmost first, a fresh slice on each call.
func (v Bit) Bools() []bool { return bitBools(v.payload) }

// Varbit is the varbit of the same bits.
func (v Bit) Varbit() Varbit { return Varbit(v) }

// String is the server's text: a 0 or a 1 for each bit, without a prefix.
func (v Bit) String() string { return checkruntime.BitToText(WrapBit(v)).Value }

// Key is a text two values share exactly when they are equal: String.
func (v Bit) Key() string { return v.String() }

// Equal is whether the bits are the same, and as many.
func (v Bit) Equal(other Bit) bool { return pg_catalog.Biteq320u(WrapBit(v), WrapBit(other)).Value }

// Compare is -1, 0 or 1 in PostgreSQL's order, bit by bit from the left, a value before any other
// that begins with it.
func (v Bit) Compare(other Bit) int {
	// Only the sign: the server's difference of two bytes is its C library's.
	return cmp.Compare(pg_catalog.Bitcmp2r1v(WrapBit(v), WrapBit(other), false, true).Value, 0)
}

// ScanBits reads the bit from pgx's bit string codec.
func (v *Bit) ScanBits(from pgtype.Bits) error {
	payload, err := scanBits(from, "Bit")
	if err == nil {
		*v = Bit{payload}
	}
	return err
}

// BitsValue gives pgx's bit string codec the bit.
func (v Bit) BitsValue() (pgtype.Bits, error) {
	return pgtype.Bits{Bytes: append([]byte{}, v.payload.Bytes...), Len: int32(v.payload.Length), Valid: true}, nil
}

func (v Bit) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseBit does.
func (v *Bit) UnmarshalText(text []byte) error {
	value, err := ParseBit(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Bit) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseBit reads text.
func (v *Bit) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Varbit is a PostgreSQL varbit: a string of bits of a length that varies. Its field is unexported, and what makes one refuses what the
// server refuses, with the server's error, a *SQLError. It has no declared length, which is a
// column's. The zero value is the empty bit string. == does not compile on it: Equal compares two,
// and Key gives a map its key.
type Varbit struct{ payload checkruntime.BitPayload }

// ParseVarbit reads text as the server reads a varbit parameter: binary digits, with or without a b before
// them, or hexadecimal digits after an x.
func ParseVarbit(text string) (Varbit, error) {
	payload, err := bitsResult(checkruntime.BitFromText(WrapText(text)))
	return Varbit{payload}, err
}

// MustParseVarbit is ParseVarbit for text known to be a varbit; it panics on any other.
func MustParseVarbit(text string) Varbit { return must(ParseVarbit(text)) }

// VarbitFromBools is the varbit of these bits, the leftmost first. More than a varbit holds are refused.
func VarbitFromBools(bits []bool) (Varbit, error) {
	payload, err := bitsFromBools(bits)
	return Varbit{payload}, err
}

// MustVarbitFromBools is VarbitFromBools for no more bits than a varbit holds; it panics on more.
func MustVarbitFromBools(bits []bool) Varbit { return must(VarbitFromBools(bits)) }

// Len is the number of bits.
func (v Varbit) Len() int { return v.payload.Length }

// Get returns the bit at a position counted from the left, from 0, and false where there is none.
func (v Varbit) Get(i int) (bit, ok bool) {
	if i < 0 || i >= v.Len() {
		return false, false
	}
	return bitAt(v.payload, i), true
}

// Bools is every bit, the leftmost first, a fresh slice on each call.
func (v Varbit) Bools() []bool { return bitBools(v.payload) }

// Bit is the bit of the same bits.
func (v Varbit) Bit() Bit { return Bit(v) }

// String is the server's text: a 0 or a 1 for each bit, without a prefix.
func (v Varbit) String() string { return checkruntime.BitToText(WrapVarbit(v)).Value }

// Key is a text two values share exactly when they are equal: String.
func (v Varbit) Key() string { return v.String() }

// Equal is whether the bits are the same, and as many.
func (v Varbit) Equal(other Varbit) bool {
	return pg_catalog.VarbiteqD8r9(WrapVarbit(v), WrapVarbit(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, bit by bit from the left, a value before any other
// that begins with it.
func (v Varbit) Compare(other Varbit) int {
	// Only the sign: the server's difference of two bytes is its C library's.
	return cmp.Compare(pg_catalog.VarbitcmpVqwo(WrapVarbit(v), WrapVarbit(other), false, true).Value, 0)
}

// ScanBits reads the varbit from pgx's bit string codec.
func (v *Varbit) ScanBits(from pgtype.Bits) error {
	payload, err := scanBits(from, "Varbit")
	if err == nil {
		*v = Varbit{payload}
	}
	return err
}

// BitsValue gives pgx's bit string codec the varbit.
func (v Varbit) BitsValue() (pgtype.Bits, error) {
	return pgtype.Bits{Bytes: append([]byte{}, v.payload.Bytes...), Len: int32(v.payload.Length), Valid: true}, nil
}

func (v Varbit) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseVarbit does.
func (v *Varbit) UnmarshalText(text []byte) error {
	value, err := ParseVarbit(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Varbit) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseVarbit reads text.
func (v *Varbit) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }
