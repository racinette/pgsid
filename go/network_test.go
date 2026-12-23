package pgsid_test

import (
	"encoding/json"
	"net/netip"
	"slices"
	"sort"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func TestInetReadsAsTheServerDoes(t *testing.T) {
	for text, want := range map[string]string{
		"192.168.1.5/24":       "ok 192.168.1.5/24",
		"192.168.1.5/32":       "ok 192.168.1.5",
		"2001:DB8::1":          "ok 2001:db8::1",
		"::ffff:1.2.3.4/120":   "ok ::ffff:1.2.3.4/120",
		"::/0":                 "ok ::/0",
		"10.1":                 `22P02 invalid input syntax for type inet: "10.1"`,
		"1.2.3.4/33":           `22P02 invalid input syntax for type inet: "1.2.3.4/33"`,
		"":                     `22P02 invalid input syntax for type inet: ""`,
		"1.2.3.4\x00":          `22021 invalid byte sequence for encoding "UTF8": 0x00`,
		"fe80::1%eth0":         `22P02 invalid input syntax for type inet: "fe80::1%eth0"`,
		"1.2.3.4/000000000024": "ok 1.2.3.4/24",
	} {
		check(t, text, shownNumeric(pgsid.ParseInet(text)), want)
	}
	for text, want := range map[string]string{
		"10":             "ok 10.0.0.0/8",
		"192.168.1":      "ok 192.168.1.0/24",
		"1.2.3.4":        "ok 1.2.3.4/32",
		"192.168.1.5/24": `22P02 invalid cidr value: "192.168.1.5/24"`,
		"x":              `22P02 invalid input syntax for type cidr: "x"`,
	} {
		check(t, text, shownNumeric(pgsid.ParseCidr(text)), want)
	}
	mustPanic(t, func() { pgsid.MustParseInet("x") })
	mustPanic(t, func() { pgsid.MustParseCidr("x") })
}

func TestNetworkParts(t *testing.T) {
	four := []byte{192, 168, 1, 5}
	check(t, "inet", shownNumeric(pgsid.InetOf(four, 24)), "ok 192.168.1.5/24")
	check(t, "prefix", shownNumeric(pgsid.InetOf(four, 33)), `22P03 invalid bits in external "inet" value`)
	check(t, "length", shownNumeric(pgsid.InetOf(four[:3], 8)), `22P03 invalid length in external "inet" value`)
	check(t, "cidr length", shownNumeric(pgsid.CidrOf(nil, 8)), `22P03 invalid length in external "cidr" value`)
	check(t, "host bits", shownNumeric(pgsid.CidrOf(four, 24)), `22P03 invalid external "cidr" value`)
	value := pgsid.MustInetOf(make([]byte, 16), 64)
	check(t, "family", value.Family(), 6)
	check(t, "prefix", value.Prefix(), 64)
	check(t, "bytes", len(value.Bytes()), 16)
	inet := pgsid.MustInetOf(four, 24)
	inet.Bytes()[0] = 1
	if !slices.Equal(inet.Bytes(), four) {
		t.Error("the bytes are shared")
	}
	cidr := pgsid.CidrFromInet(inet)
	check(t, "network", cidr.String(), "192.168.1.0/24")
	check(t, "inet", cidr.Inet().String(), "192.168.1.0/24")
	full := pgsid.MustParseCidr("1.2.3.4")
	check(t, "cidr text", full.String(), "1.2.3.4/32")
	check(t, "cidr key", full.Key(), full.Inet().Key())
	check(t, "zero", pgsid.Inet{}.String(), "0.0.0.0/0")
	check(t, "zero", pgsid.Cidr{} == pgsid.MustParseCidr("0/0"), true)
}

func TestNetipConversions(t *testing.T) {
	for _, text := range []string{"192.168.1.5/24", "2001:db8::1/64", "::ffff:1.2.3.4/120"} {
		prefix := netip.MustParsePrefix(text)
		check(t, text, pgsid.MustInetFromNetipPrefix(prefix).NetipPrefix(), prefix)
	}
	_, err := pgsid.InetFromNetipPrefix(netip.Prefix{})
	check(t, "no prefix", err != nil, true)
	_, err = pgsid.InetFromNetipAddr(netip.Addr{})
	check(t, "no address", err != nil, true)
	_, err = pgsid.InetFromNetipAddr(netip.MustParseAddr("fe80::1%eth0"))
	check(t, "a zone", err != nil, true)
	check(t, "address", pgsid.MustInetFromNetipAddr(netip.MustParseAddr("::1")).String(), "::1")
	check(t, "addr", pgsid.MustParseInet("::1/8").Addr(), netip.MustParseAddr("::1"))
	check(t, "host bits", shownNumeric(pgsid.CidrFromNetipPrefix(netip.MustParsePrefix("192.168.1.5/24"))), `22P03 invalid external "cidr" value`)
}

func TestNetworkOrder(t *testing.T) {
	ordered := []string{
		"0.0.0.0/0", "10.0.0.0/8", "10.0.0.1/8", "10.0.0.0/9", "10.0.0.1", "11.0.0.0/8", "192.168.1.5/24", "::/0", "::1", "2001:db8::/32",
	}
	values := make([]pgsid.Inet, len(ordered))
	for index, text := range ordered {
		values[len(ordered)-1-index] = pgsid.MustParseInet(text)
	}
	sort.Slice(values, func(a, b int) bool { return values[a].Compare(values[b]) < 0 })
	for index, value := range values {
		check(t, "order", value.String(), ordered[index])
		for other := range values {
			same := index == other
			check(t, "equal", value.Equal(values[other]), same)
			check(t, "==", value == values[other], same)
			check(t, "key", value.Key() == values[other].Key(), same)
			check(t, "compare", value.Compare(values[other]) == 0, same)
		}
	}
	check(t, "cidr", pgsid.MustParseCidr("10/8").Compare(pgsid.MustParseCidr("10/9")), -1)
	check(t, "far", pgsid.MustParseInet("255.0.0.1").Compare(pgsid.MustParseInet("10.0.0.1")), 1)
}

func TestNetworkCodecs(t *testing.T) {
	m := pgtype.NewMap()
	for _, text := range []string{"0.0.0.0/0", "192.168.1.0/24", "1.2.3.4", "::1", "2001:db8::/32", "::ffff:1.2.3.0/120"} {
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			inet := pgsid.MustParseInet(text)
			sent, err := m.Encode(pgtype.InetOID, format, inet, nil)
			if err != nil {
				t.Fatal(err)
			}
			var read pgsid.Inet
			if err := m.Scan(pgtype.InetOID, format, sent, &read); err != nil {
				t.Fatal(text, format, err)
			}
			check(t, text, read, inet)
			cidr := pgsid.MustParseCidr(text)
			var network pgsid.Cidr
			if err := m.Scan(pgtype.CIDROID, format, sent, &network); err != nil {
				t.Fatal(err)
			}
			check(t, text, network, cidr)
			check(t, "NULL", m.Scan(pgtype.InetOID, format, nil, &read) != nil, true)
		}
	}
}

func TestNetworkJSON(t *testing.T) {
	type both struct {
		Inet pgsid.Inet
		Cidr pgsid.Cidr
	}
	text, err := json.Marshal(both{pgsid.MustParseInet("1.2.3.4"), pgsid.MustParseCidr("1.2.3.4")})
	if err != nil {
		t.Fatal(err)
	}
	check(t, "JSON", string(text), `{"Inet":"1.2.3.4","Cidr":"1.2.3.4/32"}`)
	var read both
	if err := json.Unmarshal(text, &read); err != nil {
		t.Fatal(err)
	}
	check(t, "read", read.Cidr.Inet(), read.Inet)
	check(t, "refused", json.Unmarshal([]byte(`"x"`), &read.Inet) != nil, true)
	check(t, "refused", json.Unmarshal([]byte(`1`), &read.Cidr) != nil, true)
}
