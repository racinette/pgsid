package pgsid

import (
	"bytes"
	"math"
	"unicode/utf8"

	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

// The Wrap functions give the evaluator its value of a type from the public value, and the Unwrap
// functions the public value from the payload of the evaluator's. They are for generated code. A
// wrap converts and does not parse; the text family's is the one that can refuse, since a Go
// string can hold what PostgreSQL text cannot.

func WrapBool(value bool) checkruntime.BoolValue  { return checkruntime.MakeBoolValue(value) }
func WrapInt2(value int16) checkruntime.Int2Value { return checkruntime.MakeInt2Value(int(value)) }
func WrapInt4(value int32) checkruntime.Int4Value { return checkruntime.MakeInt4Value(int(value)) }
func WrapInt8(value int64) checkruntime.Int8Value { return checkruntime.MakeInt8Value(value) }
func WrapOID(value OID) checkruntime.OidValue     { return checkruntime.MakeOidValue(int64(value.value)) }
func WrapXID(value XID) checkruntime.XidValue     { return checkruntime.MakeXidValue(int64(value.value)) }
func WrapCID(value CID) checkruntime.CidValue     { return checkruntime.MakeCidValue(int64(value.value)) }
func WrapXID8(value XID8) checkruntime.Xid8Value {
	return checkruntime.MakeXid8Bits(int64(value.value))
}
func WrapUUID(value UUID) checkruntime.UuidValue {
	return checkruntime.UuidValue{Kind: checkruntime.UuidValueValue, Value: value.value}
}
func WrapBytea(value []byte) checkruntime.ByteaValue {
	return checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: bytes.Clone(value)}
}

// WrapFloat4 keeps the float's exact bits, signed zero and NaN payloads included.
func WrapFloat4(value float32) checkruntime.Float4Value {
	return checkruntime.MakeFloat4Bits(int(int32(math.Float32bits(value))))
}

// WrapFloat8 keeps the float's exact bits, signed zero and NaN payloads included.
func WrapFloat8(value float64) checkruntime.Float8Value {
	return checkruntime.MakeFloat8Bits(int64(math.Float64bits(value)))
}

const characterNotInRepertoire = 3452617

// The server refuses a NUL, and bytes that are no UTF-8, as it converts a parameter's text from
// the client's UTF8 encoding, before any input function reads it, naming the bytes refused.
func textRefusal(value string) (checkruntime.TextValue, bool) {
	for index := 0; index < len(value); {
		character, width := utf8.DecodeRuneInString(value[index:])
		if character != 0 && (character != utf8.RuneError || width != 1) {
			index += width
			continue
		}
		lead, length := value[index], 1
		switch {
		case lead&0xe0 == 0xc0:
			length = 2
		case lead&0xf0 == 0xe0:
			length = 3
		case lead&0xf8 == 0xf0:
			length = 4
		}
		message := "invalid byte sequence for encoding \"UTF8\":"
		for _, part := range []byte(value[index:min(index+length, len(value))]) {
			message += " 0x" + string("0123456789abcdef"[part>>4]) + string("0123456789abcdef"[part&15])
		}
		return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: checkruntime.MakeSqlErrorMessage(characterNotInRepertoire, message)}, true
	}
	return checkruntime.TextValue{}, false
}

// WrapText is the evaluator's value of text, varchar and bpchar.
func WrapText(value string) checkruntime.TextValue {
	if refused, ok := textRefusal(value); ok {
		return refused
	}
	return checkruntime.MakeTextValue(value)
}

// WrapName is the evaluator's value of name.
func WrapName(value string) checkruntime.TextValue {
	if refused, ok := textRefusal(value); ok {
		return refused
	}
	return checkruntime.MakeNameTextValue(value)
}

func UnwrapBool(payload bool) bool { return payload }

// UnwrapInt2 narrows the evaluator's integer, which holds a smallint within its range.
func UnwrapInt2(payload int) int16     { return int16(payload) }
func UnwrapInt4(payload int) int32     { return int32(payload) }
func UnwrapInt8(payload int64) int64   { return payload }
func UnwrapFloat4(payload int) float32 { return math.Float32frombits(uint32(int32(payload))) }
func UnwrapFloat8(payload int64) float64 {
	return math.Float64frombits(uint64(payload))
}
func UnwrapBytea(payload []byte) []byte         { return payload }
func UnwrapText(payload string) string          { return payload }
func UnwrapOID(payload int64) OID               { return OID{uint32(payload)} }
func UnwrapXID(payload int64) XID               { return XID{uint32(payload)} }
func UnwrapCID(payload int64) CID               { return CID{uint32(payload)} }
func UnwrapXID8(payload int64) XID8             { return XID8{uint64(payload)} }
func UnwrapUUID(payload checkruntime.Uuid) UUID { return UUID{payload} }
