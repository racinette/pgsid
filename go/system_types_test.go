package pgsid_test

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/checkruntime"
)

const (
	lsnOID, snapshotOID, int2vectorOID, oidvectorOID = 3220, 5038, 22, 30
	regclassOID, regclassArrayOID, refcursorOID      = 2205, 2210, 1790
)

// A server of UTF8 whose database's default collation is C.
func systemSettings() pgsid.Settings {
	settings := utf8Settings
	settings.DefaultCollation = pgsid.Null[pgsid.DefaultCollation]{V: pgsid.DefaultCollationC, Valid: true}
	return settings
}
func systemMap(settings pgsid.Settings) *pgtype.Map {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	pgsid.RegisterCarriedSettings(m, settings)
	return m
}
func expect(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%v, not %v", got, want)
	}
}
func systemRefusal(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || err.Error() != want {
		t.Errorf("%v, not %s", err, want)
	}
}

// What a value is sent as in a format, by a map of the server's settings.
func sentAs(value any, oid uint32, format int16) (string, error) {
	sent, err := systemMap(systemSettings()).Encode(oid, format, value, nil)
	return string(sent), err
}

// Reads a value of each form it is sent in, and gives its texts.
func returned[T fmt.Stringer](t *testing.T, oid uint32, value T) {
	t.Helper()
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		m := systemMap(systemSettings())
		sent, err := m.Encode(oid, format, value, nil)
		if err != nil {
			t.Fatal(err)
		}
		var read T
		if err := m.Scan(oid, format, sent, &read); err != nil || read.String() != value.String() {
			t.Errorf("%s in format %d reads as %s, %v", value, format, read, err)
		}
		var kept any
		if err := m.Scan(oid, format, sent, &kept); err != nil || reflect.TypeOf(kept) != reflect.TypeOf(value) {
			t.Errorf("%s in format %d decodes as %T, %v", value, format, kept, err)
		}
	}
}

func TestPositions(t *testing.T) {
	expect(t, pgsid.LSNFromUint64(math.MaxUint64).String(), "FFFFFFFF/FFFFFFFF")
	expect(t, pgsid.MustParseLSN("0/00000001"), pgsid.LSNFromUint64(1))
	for _, text := range []string{"100000000/0", "16B374D848", " 0/0"} {
		_, err := pgsid.ParseLSN(text)
		systemRefusal(t, err, `invalid input syntax for type pg_lsn: "`+text+`" (SQLSTATE 22P02)`)
	}
	expect(t, pgsid.LSNFromUint64(math.MaxUint64).Compare(pgsid.LSNFromUint64(math.MaxInt64)), 1)
	returned(t, lsnOID, pgsid.LSNFromUint64(math.MaxUint64))
	library := pgsid.Settings{IdentifierInput: pgsid.Null[pgsid.IdentifierInput]{V: pgsid.IdentifierInput{BinaryPrefix: true, LongBits: 64}, Valid: true}}
	expect(t, pgsid.MustParseTID(library, "(-1,1)"), pgsid.NewTID(math.MaxUint32, 1))
	_, err := pgsid.ParseTID(library, "(1,-1)")
	systemRefusal(t, err, `invalid input syntax for type tid: "(1,-1)" (SQLSTATE 22P02)`)
	if message := panicked(func() { pgsid.MustParseTID(pgsid.Settings{}, "(-2147483649,1)") }); !strings.HasSuffix(message, "(waits on identifierInput)") {
		t.Error(message)
	}
	if message := panicked(func() { pgsid.MustParseTID(library, "(,1)") }); !strings.HasSuffix(message, "0 or is refused.") {
		t.Error(message)
	}
	expect(t, pgsid.NewTID(2, 0).Compare(pgsid.NewTID(1, 65535)), 1)
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent, _ := sentAs(pgsid.NewTID(12, 3), pgtype.TIDOID, format)
		var tid pgsid.TID
		var other pgtype.TID
		m := systemMap(pgsid.Settings{})
		if err := m.Scan(pgtype.TIDOID, format, []byte(sent), &tid); err != nil {
			t.Error(err)
		}
		if err := m.Scan(pgtype.TIDOID, format, []byte(sent), &other); err != nil {
			t.Error(err)
		}
		expect(t, tid, pgsid.NewTID(12, 3))
		expect(t, other, pgtype.TID{BlockNumber: 12, OffsetNumber: 3, Valid: true})
	}
}

func TestChar(t *testing.T) {
	for value, text := range map[byte]string{97: "a", 0: "", 200: `\310`} {
		char := pgsid.NewChar(value)
		expect(t, char.String(), text)
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			sent, _ := sentAs(char, pgtype.QCharOID, format)
			maps := []*pgtype.Map{systemMap(pgsid.Settings{})}
			// As a value is read through pgx's own codec, whose text form has one byte alone.
			if format == pgtype.BinaryFormatCode {
				maps = append(maps, pgtype.NewMap())
			}
			for _, m := range maps {
				var read pgsid.Char
				if err := m.Scan(pgtype.QCharOID, format, []byte(sent), &read); err != nil || read != char {
					t.Errorf("%q in format %d reads as %s, %v", sent, format, read, err)
				}
			}
		}
	}
	expect(t, pgsid.MustParseChar(utf8Settings, "é").Byte(), byte(195))
	expect(t, pgsid.MustParseChar(encoded(pgsid.ServerEncodingLATIN1), "é").Byte(), byte(233))
	expect(t, pgsid.MustParseChar(utf8Settings, `\303`).Byte(), byte(195))
	if message := panicked(func() { pgsid.MustParseChar(pgsid.Settings{}, "a") }); !strings.HasSuffix(message, "(waits on serverEncoding)") {
		t.Error(message)
	}
}

func TestSnapshots(t *testing.T) {
	snapshot := pgsid.MustParsePgSnapshot("10:20:10,14,14,15")
	expect(t, snapshot.String(), "10:20:10,14,15")
	expect(t, []any{snapshot.Xmin(), snapshot.Xmax()}, []any{pgsid.NewXID8(10), pgsid.NewXID8(20)})
	expect(t, snapshot.Running(), []pgsid.XID8{pgsid.NewXID8(10), pgsid.NewXID8(14), pgsid.NewXID8(15)})
	_, err := pgsid.ParseTxidSnapshot("20:10:")
	systemRefusal(t, err, `invalid input syntax for type pg_snapshot: "20:10:" (SQLSTATE 22P02)`)
	last := "18446744073709551615:18446744073709551615:"
	expect(t, pgsid.MustParseTxidSnapshot(last).Xmin(), int64(-1))
	expect(t, pgsid.MustParsePgSnapshot(last).Xmin(), pgsid.NewXID8(math.MaxUint64))
	returned(t, snapshotOID, snapshot)
	expect(t, pgsid.WrapPgSnapshot(pgsid.PgSnapshot{}).Kind, checkruntime.SnapshotValueKind(checkruntime.SnapshotValueError))
	expect(t, snapshot.IsIdentical(pgsid.MustParsePgSnapshot("10:20:10,14,15")), true)
}

func TestVectors(t *testing.T) {
	oids := func(numbers ...uint32) pgsid.OIDVector {
		items := make([]pgsid.OID, len(numbers))
		for index, number := range numbers {
			items[index] = pgsid.NewOID(number)
		}
		return pgsid.NewOIDVector(items)
	}
	vector := pgsid.NewInt2vector([]int16{1, -2, 3})
	expect(t, []any{vector.String(), vector.Len(), vector.List()}, []any{"1 -2 3", 3, []int16{1, -2, 3}})
	expect(t, pgsid.MustParseOIDVector(utf8Settings, "-1").String(), "4294967295")
	_, err := pgsid.ParseInt2vector("32768")
	systemRefusal(t, err, `value "32768" is out of range for type smallint (SQLSTATE 22003)`)
	expect(t, oids(2).Compare(oids(1, 5)), -1)
	expect(t, pgsid.NewInt2vector([]int16{2}).Compare(pgsid.NewInt2vector([]int16{1, 5})), 1)
	expect(t, []bool{oids(1).Equal(oids(1)), oids().Equal(pgsid.OIDVector{}), oids(1, 2).Equal(oids(2, 1))}, []bool{true, true, false})
	returned(t, int2vectorOID, vector)
	returned(t, oidvectorOID, oids(1, math.MaxUint32))
	expect(t, pgsid.WrapOIDVector(pgsid.OIDVector{}), pgsid.WrapOIDVector(oids()))
	text, err := json.Marshal([]any{vector, oids(), oids(7)})
	expect(t, []any{string(text), err}, []any{"[[1,-2,3],[],[7]]", error(nil)})
	// The server sends an empty vector in binary and refuses it.
	if sent, err := sentAs(oids(), oidvectorOID, pgtype.BinaryFormatCode); err == nil {
		t.Errorf("sent as %q", sent)
	}
}

func TestAnAliasHoldsAnOIDOrAName(t *testing.T) {
	read := func(text string) pgsid.Regclass {
		var value pgsid.Regclass
		if err := systemMap(pgsid.Settings{}).Scan(regclassOID, pgtype.TextFormatCode, []byte(text), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	table, named := pgsid.RegclassFromOID(pgsid.NewOID(1259)), pgsid.RegclassFromName("pg_class")
	expect(t, read("1259").IsIdentical(table), true)
	expect(t, read("pg_class").IsIdentical(named), true)
	expect(t, read("-").IsIdentical(pgsid.Regclass{}), true)
	expect(t, table.IsIdentical(named), false)
	if name, ok := read(`"1259"`).Name(); !ok || name != `"1259"` {
		t.Errorf("%q", name)
	}
	var operator pgsid.Regoper
	if err := operator.Scan("-"); err != nil {
		t.Fatal(err)
	}
	if name, ok := operator.Name(); !ok || name != "-" {
		t.Errorf("%q", name)
	}
	// COPY sends an OID, and never the bytes of a name as one: neither alone nor in an array.
	sent, err := sentAs(table, regclassOID, pgtype.BinaryFormatCode)
	expect(t, []any{sent, err}, []any{"\x00\x00\x04\xeb", error(nil)})
	four := pgsid.RegclassFromName("abcd")
	for oid, value := range map[uint32]any{regclassOID: four, regclassArrayOID: []pgsid.Regclass{four}} {
		if sent, err := sentAs(value, oid, pgtype.BinaryFormatCode); err == nil || !strings.Contains(err.Error(), "a regclass that holds a name has no binary form") {
			t.Errorf("%q, %v", sent, err)
		}
	}
	if sent, err := sentAs("abcd", regclassOID, pgtype.BinaryFormatCode); err == nil {
		t.Errorf("a string is sent as %q", sent)
	}
	sent, err = sentAs([]pgsid.Regclass{four, table}, regclassArrayOID, systemMap(pgsid.Settings{}).FormatCodeForOID(regclassArrayOID))
	expect(t, []any{sent, err}, []any{"{abcd,1259}", error(nil)})
	input := func(value pgsid.Regclass) checkruntime.OidValueKind {
		return pgsid.InputOIDAlias(utf8Settings, checkruntime.MakeTextValue(value.String()), value).Kind
	}
	expect(t, []checkruntime.OidValueKind{input(table), input(named), input(pgsid.RegclassFromName("a..b"))},
		[]checkruntime.OidValueKind{checkruntime.OidValueValue, checkruntime.OidValueUnknown, checkruntime.OidValueError})
}

func TestJSONPath(t *testing.T) {
	made := func(text string) pgsid.JSONPath { return pgsid.MustParseJSONPath(systemSettings(), text) }
	expect(t, made("$.a[*] ? (@ > 1)").String(), `$."a"[*]?(@ > 1)`)
	expect(t, []string{made("lax $.a").String(), made("strict $.a").String(), pgsid.JSONPath{}.String()}, []string{`$."a"`, `strict $."a"`, "$"})
	_, err := pgsid.ParseJSONPath(systemSettings(), "$.a[")
	systemRefusal(t, err, "syntax error at end of jsonpath input (SQLSTATE 42601)")
	latin := encoded(pgsid.ServerEncodingLATIN1)
	expect(t, pgsid.MustParseJSONPath(latin, `$."é"`).String(), `$."é"`)
	expect(t, pgsid.MustParseJSONPath(latin, `$.a ? (@ like_regex "^a")`).String(), `$."a"?(@ like_regex "^a")`)
	if message := panicked(func() { pgsid.MustParseJSONPath(latin, `$."é\u4e00"`) }); !strings.Contains(message, "serverEncoding") {
		t.Error(message)
	}
	// Whether a character is a space that expanded syntax skips is the locale's to say.
	spaced := "$.a ? (@ like_regex \"(?x)a|\u2003*\")"
	if message := panicked(func() { made(spaced) }); !strings.Contains(message, "locale decides") {
		t.Error(message)
	}
	returned(t, pgtype.JSONPathOID, made(`$.a ? (@ like_regex "^a")`))
	for _, value := range []any{made("$"), []pgsid.JSONPath{made("$")}} {
		oid := uint32(pgtype.JSONPathOID)
		if reflect.TypeOf(value).Kind() == reflect.Slice {
			oid = pgtype.JSONPathArrayOID
		}
		if sent, err := sentAs(value, oid, pgtype.BinaryFormatCode); err != nil || !strings.HasSuffix(sent, "\x01$") {
			t.Errorf("%q, %v", sent, err)
		}
	}
	if sent, err := sentAs("$", pgtype.JSONPathOID, pgtype.BinaryFormatCode); err == nil {
		t.Errorf("a string's bytes are sent as the binary form: %q", sent)
	}
	var malformed, beyond pgsid.JSONPath
	if err := malformed.Scan("$.a["); err != nil {
		t.Fatal(err)
	}
	expect(t, malformed.String(), "$.a[")
	expect(t, panicked(func() { pgsid.WrapJSONPath(malformed) }), "pgsid: the server sent an invalid jsonpath")
	if err := systemMap(latin).Scan(pgtype.JSONPathOID, pgtype.TextFormatCode, []byte(`$."é"`), &beyond); err != nil {
		t.Fatal(err)
	}
	if message := panicked(func() { pgsid.WrapJSONPath(beyond) }); !strings.Contains(message, "LATIN1") {
		t.Error(message)
	}
}

func TestACLItemAndRefcursor(t *testing.T) {
	limited := func(encoding pgsid.ServerEncoding) pgsid.Settings {
		settings := encoded(encoding)
		settings.MaxIdentifierBytes = pgsid.Null[pgsid.MaxIdentifierBytes]{V: 63, Valid: true}
		return settings
	}
	// A name of forty characters is eighty bytes under UTF8 and forty under LATIN1.
	long := strings.Repeat("é", 40) + "=r/postgres"
	for encoding, kind := range map[pgsid.ServerEncoding]checkruntime.AclitemValueKind{
		pgsid.ServerEncodingUTF8: checkruntime.AclitemValueError, pgsid.ServerEncodingLATIN1: checkruntime.AclitemValueUnknown,
	} {
		var read pgsid.ACLItem
		if err := systemMap(limited(encoding)).Scan(pgtype.ACLItemOID, pgtype.TextFormatCode, []byte(long), &read); err != nil {
			t.Fatal(err)
		}
		expect(t, pgsid.WrapACLItem(read).Kind, kind)
		expect(t, pgsid.WrapACLItem(pgsid.ACLItemFromText(limited(encoding), long)).Kind, kind)
	}
	item := pgsid.ACLItemFromText(utf8Settings, "=r/postgres")
	if _, err := sentAs(item, pgtype.ACLItemOID, pgtype.BinaryFormatCode); err == nil || !strings.Contains(err.Error(), "aclitem has no binary form") {
		t.Error(err)
	}
	sent, err := sentAs(item, pgtype.ACLItemOID, pgtype.TextFormatCode)
	expect(t, []any{sent, err}, []any{"=r/postgres", error(nil)})
	returned(t, refcursorOID, pgsid.NewRefcursor("c1"))
}

func TestSystemValuesFromJSON(t *testing.T) {
	kept := func(target any, text string) {
		t.Helper()
		if err := json.Unmarshal([]byte(text), target); err != nil {
			t.Fatal(text, err)
		}
		if back, err := json.Marshal(target); err != nil || string(back) != text {
			t.Errorf("%s came back as %s, %v", text, back, err)
		}
	}
	kept(&pgsid.LSN{}, `"16/B374D848"`)
	kept(&pgsid.TID{}, `"(4294967295,3)"`)
	kept(&pgsid.Char{}, `"\\310"`)
	kept(&pgsid.PgSnapshot{}, `"10:20:14"`)
	kept(&pgsid.TxidSnapshot{}, `"10:20:14"`)
	kept(&pgsid.Refcursor{}, `"a cursor"`)
	kept(&pgsid.Int2vector{}, `[1,-2]`)
	kept(&pgsid.OIDVector{}, `[4294967295]`)
	kept(&pgsid.Regclass{}, `"pg_class"`)
	var table pgsid.Regclass
	kept(&table, `"1259"`)
	if oid, ok := table.OID(); !ok || oid != pgsid.NewOID(1259) {
		t.Errorf("read as %v", table)
	}
	for target, text := range map[any]string{&pgsid.LSN{}: `"x"`, &pgsid.TID{}: `"(,1)"`, &pgsid.Char{}: `"ab"`, &pgsid.Int2vector{}: `[32768]`} {
		if json.Unmarshal([]byte(text), target) == nil {
			t.Errorf("%s was read", text)
		}
	}
}
