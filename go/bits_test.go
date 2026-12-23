package pgsid_test

import (
	"encoding/json"
	"reflect"
	"slices"
	"sort"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func TestBitsReadAsTheServerDoes(t *testing.T) {
	for text, want := range map[string]string{
		"":       "ok ",
		"101":    "ok 101",
		"b101":   "ok 101",
		"B":      "ok ",
		"x1F":    "ok 00011111",
		"X":      "ok ",
		" 101":   `22P02 " " is not a valid binary digit`,
		"102":    `22P02 "2" is not a valid binary digit`,
		"xg":     `22P02 "g" is not a valid hexadecimal digit`,
		"1\x000": `22021 invalid byte sequence for encoding "UTF8": 0x00`,
	} {
		check(t, text, shownNumeric(pgsid.ParseBit(text)), want)
		check(t, text, shownNumeric(pgsid.ParseVarbit(text)), want)
	}
	mustPanic(t, func() { pgsid.MustParseBit("2") })
	mustPanic(t, func() { pgsid.MustParseVarbit("2") })
}

func TestBitParts(t *testing.T) {
	bools := []bool{true, false, true, true, false, false, false, false, true}
	value := pgsid.MustBitFromBools(bools)
	check(t, "text", value.String(), "101100001")
	check(t, "length", value.Len(), 9)
	check(t, "bools", slices.Equal(value.Bools(), bools), true)
	for index := -1; index <= 9; index++ {
		bit, ok := value.Get(index)
		check(t, "there", ok, index >= 0 && index < 9)
		check(t, "bit", bit, ok && bools[index])
	}
	check(t, "varbit", value.Varbit().Equal(pgsid.MustVarbitFromBools(bools)), true)
	check(t, "bit", value.Varbit().Bit().Equal(value), true)
	check(t, "zero", pgsid.Bit{}.Equal(pgsid.MustParseBit("")), true)
	check(t, "zero", pgsid.Varbit{}.String(), "")
	check(t, "comparable", reflect.TypeOf(value).Comparable(), false)
	check(t, "comparable", reflect.TypeOf(value.Varbit()).Comparable(), false)
}

func TestBitOrder(t *testing.T) {
	ordered := []string{"", "0", "00", "00000000", "000000001", "01", "1", "10", "100000000", "11"}
	values := make([]pgsid.Bit, len(ordered))
	for index, text := range ordered {
		values[len(ordered)-1-index] = pgsid.MustParseBit(text)
	}
	check(t, "far", pgsid.MustParseBit("11111111").Compare(pgsid.MustParseBit("00000001")), 1)
	sort.Slice(values, func(a, b int) bool { return values[a].Compare(values[b]) < 0 })
	for index, value := range values {
		check(t, "order", value.String(), ordered[index])
		for other := range values {
			check(t, "equal", value.Equal(values[other]), index == other)
			check(t, "key", value.Key() == values[other].Key(), index == other)
			check(t, "varbit", value.Varbit().Compare(values[other].Varbit()), value.Compare(values[other]))
		}
	}
}

func TestBitCodecs(t *testing.T) {
	m := pgtype.NewMap()
	for _, text := range []string{"", "1", "10110000", "101100001"} {
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			value := pgsid.MustParseBit(text)
			sent, err := m.Encode(pgtype.BitOID, format, value, []byte{})
			if err != nil {
				t.Fatal(err)
			}
			var bit pgsid.Bit
			var varbit pgsid.Varbit
			if err := m.Scan(pgtype.BitOID, format, sent, &bit); err != nil {
				t.Fatal(err)
			}
			if err := m.Scan(pgtype.VarbitOID, format, sent, &varbit); err != nil {
				t.Fatal(err)
			}
			check(t, text, bit.Equal(value), true)
			check(t, text, varbit.Equal(value.Varbit()), true)
			check(t, "NULL", m.Scan(pgtype.BitOID, format, nil, &bit) != nil, true)
		}
	}
	// The bits past the last are cleared, whatever a sender left in them.
	var bit pgsid.Bit
	if err := m.Scan(pgtype.BitOID, pgtype.BinaryFormatCode, []byte{0, 0, 0, 3, 0xff}, &bit); err != nil {
		t.Fatal(err)
	}
	check(t, "padding", bit.Equal(pgsid.MustParseBit("111")), true)
	given, _ := bit.BitsValue()
	check(t, "padding", given.Bytes[0], 0xe0)
	given.Bytes[0] = 0
	check(t, "shared", bit.String(), "111")
}

func TestBitJSON(t *testing.T) {
	text, err := json.Marshal([]any{pgsid.MustParseBit("101"), pgsid.Varbit{}})
	if err != nil {
		t.Fatal(err)
	}
	check(t, "JSON", string(text), `["101",""]`)
	var read pgsid.Bit
	check(t, "read", json.Unmarshal([]byte(`"b101"`), &read), nil)
	check(t, "read", read.String(), "101")
	check(t, "refused", json.Unmarshal([]byte(`"2"`), &read) != nil, true)
}
