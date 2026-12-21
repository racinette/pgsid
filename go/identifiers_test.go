package pgsid

import (
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

// Each identifier crosses pgx's codec for its type in both formats and comes back unchanged.
func TestIdentifiersRoundTripThroughPgx(t *testing.T) {
	m := pgtype.NewMap()
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		for _, number := range []uint32{0, 2147483648, 4294967295} {
			for _, oid := range []uint32{pgtype.OIDOID, pgtype.XIDOID, pgtype.CIDOID} {
				var sent any
				switch oid {
				case pgtype.OIDOID:
					sent = NewOID(number)
				case pgtype.XIDOID:
					sent = NewXID(number)
				default:
					sent = NewCID(number)
				}
				wire, err := m.Encode(oid, format, sent, nil)
				if err != nil {
					t.Fatal(oid, format, number, err)
				}
				switch oid {
				case pgtype.OIDOID:
					var read OID
					if err := m.Scan(oid, format, wire, &read); err != nil || read != NewOID(number) {
						t.Fatal(oid, format, number, read, err)
					}
				case pgtype.XIDOID:
					var read XID
					if err := m.Scan(oid, format, wire, &read); err != nil || read != NewXID(number) {
						t.Fatal(oid, format, number, read, err)
					}
				default:
					var read CID
					if err := m.Scan(oid, format, wire, &read); err != nil || read != NewCID(number) {
						t.Fatal(oid, format, number, read, err)
					}
				}
			}
		}
		for _, number := range []uint64{0, 9223372036854775808, 18446744073709551615} {
			wire, err := m.Encode(pgtype.XID8OID, format, NewXID8(number), nil)
			if err != nil {
				t.Fatal(format, number, err)
			}
			var read XID8
			if err := m.Scan(pgtype.XID8OID, format, wire, &read); err != nil || read != NewXID8(number) {
				t.Fatal(format, number, read, err)
			}
		}
	}
	var read OID
	if err := m.Scan(pgtype.OIDOID, pgtype.BinaryFormatCode, nil, &read); err == nil {
		t.Fatal("a NULL scanned into an OID")
	}
}

func TestIdentifiersGiveTheirNumber(t *testing.T) {
	if NewXID(1) != NewXID(1) || NewXID(1) == NewXID(2) {
		t.Fatal("== disagrees with the numbers")
	}
	if NewOID(4294967295).Uint32() != 4294967295 || NewXID8(18446744073709551615).Uint64() != 18446744073709551615 {
		t.Fatal("accessor")
	}
	if NewCID(3).String() != "3" || NewXID8(18446744073709551615).String() != "18446744073709551615" {
		t.Fatal("String")
	}
	text, err := json.Marshal(struct{ Owner OID }{NewOID(42)})
	if err != nil || string(text) != `{"Owner":42}` {
		t.Fatal(string(text), err)
	}
	var back struct{ Owner OID }
	if err := json.Unmarshal(text, &back); err != nil || back.Owner != NewOID(42) {
		t.Fatal(back, err)
	}
}

func TestWrapsConvertAndTheTextWrapRefuses(t *testing.T) {
	if v := WrapOID(NewOID(4294967295)); v.Kind != checkruntime.OidValueValue || v.Value != 4294967295 {
		t.Fatal(v)
	}
	if v := WrapXID8(NewXID8(18446744073709551615)); v.Kind != checkruntime.Xid8ValueValue || v.Value != -1 {
		t.Fatal(v)
	}
	if UnwrapXID8(-1) != NewXID8(18446744073709551615) || UnwrapInt2(-32768) != -32768 {
		t.Fatal("unwrap")
	}
	if v := WrapFloat4(float32(negativeZero())); v.Kind != checkruntime.Float4ValueValue || UnwrapFloat4(v.Value) != 0 || v.Value == 0 {
		t.Fatal("float4 sign", v)
	}
	for text, message := range map[string]string{
		"a\x00b":   `invalid byte sequence for encoding "UTF8": 0x00`,
		"a\xffb":   `invalid byte sequence for encoding "UTF8": 0xff`,
		"\xe2\x82": `invalid byte sequence for encoding "UTF8": 0xe2 0x82`,
	} {
		for _, v := range []checkruntime.TextValue{WrapText(text), WrapName(text)} {
			if v.Kind != checkruntime.TextValueError || v.Error.State != characterNotInRepertoire || v.Error.Message != message {
				t.Fatal(text, v)
			}
		}
	}
	if v := WrapText("é"); v.Kind != checkruntime.TextValueValue || v.Value != "é" {
		t.Fatal(v)
	}
}

func negativeZero() float64 {
	zero := 0.0
	return -zero
}
