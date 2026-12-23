package pgsid_test

import (
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

const moneyOID, moneyArrayOID = 790, 791

func TestMoneyIsItsCount(t *testing.T) {
	for _, c := range []struct {
		units int64
		text  string
	}{{0, "0"}, {123450, "123450"}, {-1, "-1"}, {math.MaxInt64, "9223372036854775807"}, {math.MinInt64, "-9223372036854775808"}} {
		value := pgsid.NewMoney(c.units)
		if value.Units() != c.units || value.String() != c.text || value.Key() != c.text {
			t.Errorf("%d is %s with the key %s", c.units, value, value.Key())
		}
		encoded, err := json.Marshal(value)
		var back pgsid.Money
		if err != nil || string(encoded) != `"`+c.text+`"` || json.Unmarshal(encoded, &back) != nil || back != value {
			t.Errorf("%s is %s in JSON, read as %s, %v", value, encoded, back, err)
		}
	}
	var refused pgsid.Money
	if json.Unmarshal([]byte(`"9223372036854775808"`), &refused) == nil || json.Unmarshal([]byte(`"1.5"`), &refused) == nil {
		t.Error("read from no count of units")
	}
	if a, b := pgsid.NewMoney(-1), pgsid.NewMoney(1); a.Compare(b) != -1 || b.Compare(a) != 1 || a.Compare(a) != 0 || a.Equal(b) || !a.Equal(a) {
		t.Error("amounts compare by their counts")
	}
}

func TestMoneyIsExchanged(t *testing.T) {
	for _, known := range []bool{false, true} {
		m := pgtype.NewMap()
		pgsid.RegisterCodecs(m)
		// An array's codec, made before the settings are given, reads by them all the same.
		array, _ := m.TypeForOID(moneyArrayOID)
		if known {
			pgsid.RegisterSettings(m, pgsid.Settings{MoneyLocale: pgsid.Null[pgsid.MoneyLocale]{V: pgsid.MoneyLocaleC, Valid: true}})
		}
		pgsid.RegisterCodecs(m)
		if kept, _ := m.TypeForOID(moneyArrayOID); kept != array {
			t.Error("the array is registered again")
		}
		for units, text := range map[int64]string{0: "$0.00", 123450: "$1,234.50", -1: "-$0.01", math.MinInt64: "-$92,233,720,368,547,758.08"} {
			value := pgsid.NewMoney(units)
			sent, err := m.Encode(moneyOID, pgtype.BinaryFormatCode, value, nil)
			var back pgsid.Money
			if err != nil || len(sent) != 8 || m.Scan(moneyOID, pgtype.BinaryFormatCode, sent, &back) != nil || back != value {
				t.Errorf("%s sent as %x, %v, and read as %s", value, sent, err, back)
			}
			var shown string
			if err := m.Scan(moneyOID, pgtype.BinaryFormatCode, sent, &shown); known != (err == nil && shown == text) {
				t.Errorf("%s read into a string as %q, %v", value, shown, err)
			}
			// The simple protocol names no type.
			for _, oid := range []uint32{moneyOID, 0} {
				sent, err := m.Encode(oid, pgtype.TextFormatCode, value, nil)
				if known != (err == nil && string(sent) == text) || !known && !strings.Contains(err.Error(), "moneyLocale") {
					t.Errorf("%s sent as %q, %v", value, sent, err)
				}
			}
			back = pgsid.Money{}
			if err := m.Scan(moneyOID, pgtype.TextFormatCode, []byte(text), &back); known != (err == nil && back == value) || !known && !strings.Contains(err.Error(), "moneyLocale") {
				t.Errorf("%q read as %s, %v", text, back, err)
			}
		}
		values := []*pgsid.Money{{}, nil}
		sent, err := m.Encode(moneyArrayOID, pgtype.TextFormatCode, values, nil)
		if known != (err == nil && string(sent) == `{$0.00,NULL}`) {
			t.Errorf("an array sent as %q, %v", sent, err)
		}
		if m.Scan(moneyOID, pgtype.BinaryFormatCode, nil, new(pgsid.Money)) == nil {
			t.Error("scanned NULL")
		}
	}
	// A map without the codecs sends none.
	if _, err := pgtype.NewMap().Encode(0, pgtype.TextFormatCode, pgsid.NewMoney(1), nil); err == nil || !strings.Contains(err.Error(), "moneyLocale") {
		t.Errorf("sent without a codec: %v", err)
	}
}

func TestAMoneyCodecTheMapHasIsKept(t *testing.T) {
	m := pgtype.NewMap()
	own := &pgtype.Type{Name: "own", OID: moneyOID, Codec: pgtype.TextCodec{}}
	m.RegisterType(own)
	pgsid.RegisterSettings(m, pgsid.Settings{})
	if kept, ok := m.TypeForOID(moneyOID); !ok || kept != own {
		t.Errorf("replaced by %v", kept)
	}
}
