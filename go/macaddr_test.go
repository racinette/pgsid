package pgsid_test

import (
	"encoding/json"
	"net"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func TestMacaddrReadsAsTheServerDoes(t *testing.T) {
	for text, want := range map[string]string{
		"08:00:2b:01:02:03": "ok 08:00:2b:01:02:03",
		"08002B-010203":     "ok 08:00:2b:01:02:03",
		"0800.2b01.0203":    "ok 08:00:2b:01:02:03",
		strings.Repeat(" ", 300) + "08:00:2b:01:02:03": "ok 08:00:2b:01:02:03",
		"08:00:2b:01:02:03:04:05":                      `22P02 invalid input syntax for type macaddr: "08:00:2b:01:02:03:04:05"`,
		"300:0:0:0:0:0":                                `22003 invalid octet value in "macaddr" value: "300:0:0:0:0:0"`,
		"1\x00":                                        `22021 invalid byte sequence for encoding "UTF8": 0x00`,
	} {
		check(t, text, shownNumeric(pgsid.ParseMacaddr(text)), want)
	}
	for text, want := range map[string]string{
		"08:00:2b:01:02:03:04:05": "ok 08:00:2b:01:02:03:04:05",
		"08:00:2b:01:02:03":       "ok 08:00:2b:ff:fe:01:02:03",
		"x":                       `22P02 invalid input syntax for type macaddr8: "x"`,
	} {
		check(t, text, shownNumeric(pgsid.ParseMacaddr8(text)), want)
	}
	mustBeUnanswered(t, "macaddr", func() { pgsid.ParseMacaddr("0x:1:2:3:4:5") })
	mustPanic(t, func() { pgsid.MustParseMacaddr("x") })
	mustPanic(t, func() { pgsid.MustParseMacaddr8("x") })
}

func TestMacaddrBytes(t *testing.T) {
	six := []byte{8, 0, 0x2b, 1, 2, 3}
	value := pgsid.MustMacaddrFromBytes(six)
	check(t, "text", value.String(), "08:00:2b:01:02:03")
	check(t, "bytes", value.Bytes(), [6]byte(six))
	check(t, "back", pgsid.MustMacaddrFromBytes(value.HardwareAddr()), value)
	check(t, "short", shownNumeric(pgsid.MacaddrFromBytes(six[:5])), "08P01 no data left in message")
	check(t, "long", shownNumeric(pgsid.MacaddrFromBytes(make([]byte, 7))), "22P03 invalid message format")
	check(t, "six of eight", pgsid.MustMacaddr8FromBytes(six).String(), "08:00:2b:ff:fe:01:02:03")
	eight := net.HardwareAddr{1, 2, 3, 4, 5, 6, 7, 8}
	check(t, "eight", pgsid.MustMacaddr8FromBytes(eight).HardwareAddr().String(), eight.String())
	check(t, "eight", pgsid.MustMacaddr8FromBytes(eight).Bytes(), [8]byte(eight))
	check(t, "long", shownNumeric(pgsid.Macaddr8FromBytes(make([]byte, 9))), "22P03 invalid message format")
	check(t, "short", shownNumeric(pgsid.Macaddr8FromBytes(nil)), "08P01 no data left in message")
	check(t, "zero", pgsid.Macaddr{} == pgsid.MustMacaddrFromBytes(make([]byte, 6)), true)
}

func TestMacaddrOrder(t *testing.T) {
	low, high := pgsid.MustParseMacaddr("00:00:00:00:00:ff"), pgsid.MustParseMacaddr("00:00:00:00:01:00")
	check(t, "less", low.Compare(high), -1)
	check(t, "more", high.Compare(low), 1)
	check(t, "same", low.Compare(low), 0)
	check(t, "equal", low.Equal(pgsid.MustParseMacaddr("0000000000FF")), true)
	check(t, "key", low.Key(), "00:00:00:00:00:ff")
	first, last := pgsid.MustParseMacaddr8("00:00:00:00:00:00:00:01"), pgsid.MustParseMacaddr8("ff:00:00:00:00:00:00:00")
	check(t, "less", first.Compare(last), -1)
	check(t, "equal", first.Equal(last), false)
	check(t, "key", last.Key(), last.String())
}

func TestMacaddrCodecs(t *testing.T) {
	m := pgtype.NewMap()
	six, eight := pgsid.MustParseMacaddr("08:00:2b:01:02:03"), pgsid.MustParseMacaddr8("08:00:2b:01:02:03:04:05")
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent, err := m.Encode(pgtype.MacaddrOID, format, six, nil)
		if err != nil {
			t.Fatal(err)
		}
		var read pgsid.Macaddr
		if err := m.Scan(pgtype.MacaddrOID, format, sent, &read); err != nil {
			t.Fatal(err)
		}
		check(t, "macaddr", read, six)
		check(t, "NULL", m.Scan(pgtype.MacaddrOID, format, nil, &read) != nil, true)
		sent, err = m.Encode(pgtype.Macaddr8OID, format, eight, nil)
		if err != nil {
			t.Fatal(err)
		}
		var long pgsid.Macaddr8
		if err := m.Scan(pgtype.Macaddr8OID, format, sent, &long); err != nil {
			t.Fatal(err)
		}
		check(t, "macaddr8", long, eight)
	}
}

func TestMacaddrJSON(t *testing.T) {
	text, err := json.Marshal([]any{pgsid.MustParseMacaddr("08002b010203"), pgsid.Macaddr8{}})
	if err != nil {
		t.Fatal(err)
	}
	check(t, "JSON", string(text), `["08:00:2b:01:02:03","00:00:00:00:00:00:00:00"]`)
	var read pgsid.Macaddr
	check(t, "read", json.Unmarshal([]byte(`"08002b010203"`), &read), nil)
	check(t, "read", read.String(), "08:00:2b:01:02:03")
	check(t, "refused", json.Unmarshal([]byte(`"x"`), &read) != nil, true)
}
