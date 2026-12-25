package pgsid_test

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/checkruntime"
)

// Range types of a project: over text of the collation C, of the default one and of one only the server orders
// by, over name, over bpchar, over arrays of text, over jsonb, over regclass, over bytea and over int4.

func textParts[B any](name, text string, collation func() pgsid.Collation) pgsid.RangeParts[B] {
	return pgsid.RangeParts[B]{Name: "public." + name, Multirange: "public." + name + "_multi", Text: text, Collation: collation}
}
func enUS() pgsid.Collation {
	return pgsid.MustNewCollation(pgsid.CollationParts{Name: "en_US", Deterministic: true})
}

type inC struct{}
type inDefault struct{}
type inEnUS struct{}
type names struct{}
type padded struct{}
type lists struct{}
type documents struct{}
type relations struct{}
type blobs struct{}
type int4r2 struct{}
type feelings struct{}
type bursting struct{}
type burstingRange struct{}
type nestedType struct{}

func (inC) Checked_range() pgsid.RangeParts[string] {
	return textParts[string]("in_c", "text", pgsid.CollationC)
}
func (inDefault) Checked_range() pgsid.RangeParts[string] {
	return textParts[string]("in_default", "text", pgsid.CollationDefault)
}
func (inEnUS) Unchecked_range() pgsid.RangeParts[string] {
	return textParts[string]("in_en_us", "text", enUS)
}
func (names) Checked_range() pgsid.RangeParts[string] {
	return textParts[string]("names", "name", pgsid.CollationC)
}
func (padded) Checked_range() pgsid.RangeParts[string] {
	return textParts[string]("padded", "bpchar", pgsid.CollationC)
}
func (lists) Checked_range() pgsid.RangeParts[pgsid.Array1[string]] {
	return textParts[pgsid.Array1[string]]("lists", "text", pgsid.CollationC)
}
func (documents) Unchecked_range() pgsid.RangeParts[pgsid.JSONB[any]] {
	return textParts[pgsid.JSONB[any]]("documents", "", nil)
}
func (relations) Unchecked_range() pgsid.RangeParts[pgsid.Regclass] {
	return textParts[pgsid.Regclass]("relations", "", nil)
}
func (blobs) Checked_range() pgsid.RangeParts[[]byte] { return textParts[[]byte]("blobs", "", nil) }
func (int4r2) Checked_range() pgsid.RangeParts[int32] { return textParts[int32]("int4r2", "", nil) }
func (feelings) Checked_range() pgsid.RangeParts[mood] {
	return textParts[mood]("feelings", "", nil)
}
func (nestedType) Checked_range() pgsid.RangeParts[pgsid.NumRange] {
	return textParts[pgsid.NumRange]("nested", "", nil)
}

// A bound whose reader panics.
func (*bursting) Scan(any) error { panic("the reader burst") }
func (burstingRange) Unchecked_range() pgsid.RangeParts[bursting] {
	return textParts[bursting]("bursting", "", nil)
}

func rangeSettings() pgsid.Settings {
	settings := arraySettings()
	settings.MaxIdentifierBytes = given(pgsid.MaxIdentifierBytes(8))
	return settings
}
func int4(text string) pgsid.Int4Range { return pgsid.MustParseInt4Range(text) }
func num(text string) pgsid.NumRange   { return pgsid.MustParseNumRange(text) }

// The settings given last make the ranges of a marker over text.
func texts[M pgsid.CheckedRangeType[string]](t *testing.T, settings pgsid.Settings) func(text string) pgsid.Range[string, M] {
	return func(text string) pgsid.Range[string, M] {
		t.Helper()
		return answered[pgsid.Range[string, M]](t)(pgsid.ParseRange[M](settings, text))
	}
}

// A range's bytes as the server sends them: its flags, then the length and the bytes of each present bound.
func sentRange(flags byte, bounds ...[]byte) []byte {
	raw := []byte{flags}
	for _, bound := range bounds {
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(bound))), bound...)
	}
	return raw
}
func sentRanges(ranges ...[]byte) []byte {
	raw := binary.BigEndian.AppendUint32(nil, uint32(len(ranges)))
	for _, item := range ranges {
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(item))), item...)
	}
	return raw
}

// A map with range types of a project: each marker's name, over a type the map has.
func rangeMap(settings pgsid.Settings, subtypes map[string]uint32) (m *pgtype.Map, of func(name string) (rangeOID, multirangeOID uint32)) {
	m = arrayMap(settings)
	oids := map[string]uint32{}
	next := uint32(91000)
	for name, oid := range subtypes {
		subtype, _ := m.TypeForOID(oid)
		held := &pgtype.Type{Name: name, OID: next, Codec: pgsid.RangeCodec(m, "public", name, subtype)}
		m.RegisterType(held)
		m.RegisterType(&pgtype.Type{Name: name + "_multi", OID: next + 1, Codec: pgsid.MultirangeCodec(m, "public", name+"_multi", held)})
		oids[name] = next
		next += 2
	}
	return m, func(name string) (uint32, uint32) { return oids[name], oids[name] + 1 }
}

func TestRangesInTheFormTheServerStores(t *testing.T) {
	made := func(lower, upper pgsid.Bound[int32]) string { return pgsid.MustNewInt4Range(lower, upper).String() }
	in, out, open := pgsid.Inclusive[int32], pgsid.Exclusive[int32], pgsid.Unbounded[int32]()
	expect(t, made(in(1), out(5)), "[1,5)")
	expect(t, made(out(0), in(5)), "[1,6)")
	expect(t, made(open, in(5)), "(,6)")
	expect(t, made(in(1), open), "[1,)")
	expect(t, made(open, open), "(,)")
	expect(t, made(out(3), out(4)), "empty")
	expect(t, made(in(3), out(3)), "empty")
	item := pgsid.MustNewInt4Range(out(1), in(5))
	expect(t, item.Lower(), in(2))
	expect(t, item.Upper(), out(6))
	expect(t, item.IsEmpty(), false)
	// The zero value is the empty range, whose bounds are both absent.
	var zero pgsid.Int4Range
	expect(t, zero.IsEmpty(), true)
	expect(t, zero.String(), "empty")
	expect(t, zero.Lower(), open)
	expect(t, zero.Equal(int4("[3,3)")), true)
	expect(t, zero.Compare(int4("(,)")), -1)
	var none pgsid.Int4Multirange
	expect(t, none.String(), "{}")
	expect(t, none.IsEmpty(), true)
	expect(t, len(none.Ranges()), 0)
	expect(t, none.Equal(pgsid.NewInt4Multirange([]pgsid.Int4Range{zero})), true)

	// The type is what has a canonical function, and not its subtype.
	expect(t, answered[pgsid.Range[int32, int4r2]](t)(pgsid.NewRange[int4r2](pgsid.Settings{}, out(3), out(4))).String(), "(3,4)")
	expect(t, pgsid.MustParseDateRange("[2026-01-01,2026-01-31]").String(), "[2026-01-01,2026-02-01)")
	expect(t, pgsid.MustParseDateRange("[2026-01-01,infinity]").String(), "[2026-01-01,infinity]")
	expect(t, num("[1.0,5.00]").String(), "[1.0,5.00]")
	expect(t, pgsid.MustParseTstzRange("[2026-01-01T05:30:00+05:30,)").String(), "[2026-01-01T00:00:00.000000Z,)")
}

func TestRefusedRanges(t *testing.T) {
	in, open := pgsid.Inclusive[int32], pgsid.Unbounded[int32]()
	const above = "range lower bound must be less than or equal to range upper bound (SQLSTATE 22000)"
	_, err := pgsid.NewInt4Range(in(5), in(1))
	systemRefusal(t, err, above)
	panics(t, above, func() { pgsid.MustNewInt4Range(in(5), in(1)) })
	_, err = pgsid.ParseNumRange("[2,1]")
	systemRefusal(t, err, above)
	_, err = pgsid.NewInt4Range(in(1), in(2147483647))
	systemRefusal(t, err, "integer out of range (SQLSTATE 22003)")
	_, err = pgsid.NewInt8Range(pgsid.Exclusive[int64](9223372036854775807), pgsid.Unbounded[int64]())
	systemRefusal(t, err, "bigint out of range (SQLSTATE 22003)")
	_, err = pgsid.NewDateRange(pgsid.Unbounded[pgsid.Date](), pgsid.Inclusive(pgsid.MustNewDate(5874897, 12, 31)))
	systemRefusal(t, err, "date out of range (SQLSTATE 22008)")
	_, err = pgsid.ParseInt4Range("[1,5")
	systemRefusal(t, err, `malformed range literal: "[1,5" (SQLSTATE 22P02)`)
	_, err = pgsid.ParseInt4Range("[1,x)")
	systemRefusal(t, err, `invalid input syntax for type integer: "x" (SQLSTATE 22P02)`)
	_, err = pgsid.ParseInt4Multirange("{[1,2)")
	systemRefusal(t, err, `malformed multirange literal: "{[1,2)" (SQLSTATE 22P02)`)
	_, err = pgsid.ParseInt4Multirange("{[5,1)}")
	systemRefusal(t, err, above)
	// A label the enum lacks, where one bound alone is given too.
	_, err = pgsid.NewRange[feelings](pgsid.Settings{}, pgsid.Inclusive(mood{}), pgsid.Unbounded[mood]())
	expect(t, fmt.Sprint(err), "pgsid: the zero value of public.mood is none of its labels")
	expect(t, pgsid.MustNewInt4Range(open, open).IsEmpty(), false)
}

func TestRangesOfAMultirange(t *testing.T) {
	read := func(text string) string { return pgsid.MustParseInt4Multirange(text).String() }
	expect(t, read("{[5,7),[1,3),[2,4)}"), "{[1,4),[5,7)}")
	expect(t, read("{empty,[1,2)}"), "{[1,2)}")
	expect(t, read("{}"), "{}")
	read = func(text string) string { return pgsid.MustParseNumMultirange(text).String() }
	expect(t, read("{[1,3),(3,5)}"), "{[1,3),(3,5)}")
	expect(t, read("{[1,3],(3,5)}"), "{[1,5)}")
	expect(t, read("{[1.0,2.0],[1.00,2.00]}"), "{[1.00,2.00]}")

	given := []pgsid.Int4Range{int4("[5,7)"), {}, int4("[1,3)")}
	made := pgsid.NewInt4Multirange(given)
	expect(t, given[0].String(), "[5,7)")
	expect(t, len(made.Ranges()), 2)
	expect(t, made.Ranges()[0].Equal(int4("[1,3)")), true)
	made.Ranges()[0] = int4("[9,10)")
	expect(t, made.String(), "{[1,3),[5,7)}")
}

func TestComparedRanges(t *testing.T) {
	expect(t, int4("[1,5]").Equal(int4("[1,6)")), true)
	expect(t, num("[1.0,5.00)").Equal(num("[1,5)")), true)
	expect(t, num("[1.0,5.00)").IsIdentical(num("[1,5)")), false)
	expect(t, num("(1,5]").Equal(num("[1,5]")), false)
	expect(t, num("[1.0,5.00)").Key(), `["1","5")`)
	expect(t, num("(,5]").Key(), `(,"5"]`)
	expect(t, pgsid.NumRange{}.Key(), "empty")
	order := []string{"empty", "(,5)", "(,)", "[1,2)", "[1,2]", "[1,)", "(1,2)"}
	for left := range order {
		for right := range order {
			want := 0
			if left < right {
				want = -1
			} else if left > right {
				want = 1
			}
			expect(t, num(order[left]).Compare(num(order[right])), want)
		}
	}
	several := pgsid.MustParseNumMultirange
	expect(t, several("{[1.0,2)}").Equal(several("{[1,2.0)}")), true)
	expect(t, several("{[1.0,2),[3,4]}").Key(), `{["1","2"),["3","4"]}`)
	expect(t, several("{}").Compare(several("{[1,2)}")), -1)
	expect(t, several("{[1,2),[3,4)}").Compare(several("{[1,2)}")), 1)
	expect(t, several("{[1,2),[3,4)}").Compare(several("{[1,3)}")), -1)
	expect(t, several("{[1,2)}").IsIdentical(several("{[1.0,2)}")), false)
	nested := func(text string) pgsid.Range[pgsid.NumRange, nestedType] {
		return answered[pgsid.Range[pgsid.NumRange, nestedType]](t)(pgsid.ParseRange[nestedType](pgsid.Settings{}, text))
	}
	expect(t, nested(`["[1.0,2)","[1,3)"]`).Equal(nested(`["[1,2)","[1,3)"]`)), true)
	expect(t, nested(`(empty,"[1,2)")`).String(), `(empty,"[1,2)")`)
}

func TestRangesOfText(t *testing.T) {
	c := texts[inC](t, rangeSettings())
	expect(t, c("[B,a]").String(), "[B,a]")
	_, err := pgsid.ParseRange[inC](rangeSettings(), "[b,a]")
	expect(t, err.(*pgsid.SQLError).SQLState(), "22000")
	expect(t, c(`["a, b","c \" d"]`).String(), `["a, b","c "" d"]`)
	expect(t, c(`["",a)`).String(), `["",a)`)
	// The bounds of a range over bpchar are compared without the spaces that end them.
	spaces := texts[padded](t, rangeSettings())
	expect(t, spaces(`["a ",b]`).Equal(spaces(`[a,"b  "]`)), true)
	expect(t, spaces(`["a ",b]`).Key(), `["a","b"]`)
	expect(t, spaces(`(a,"a ")`).IsEmpty(), true)

	// Under the default collation, whose order the settings may have.
	const unknown = "The order of the database's default collation is not known. (waits on defaultCollation)"
	panics(t, "public.in_default is unanswered: "+unknown, func() { _, _ = pgsid.ParseRange[inDefault](rangeSettings(), "[a,b]") })
	loose := texts[inDefault](t, rangeSettings())
	expect(t, loose("[a,)").String(), "[a,)")
	settings := rangeSettings()
	settings.DefaultCollation = given(pgsid.DefaultCollationC)
	ordered := texts[inDefault](t, settings)("[a,b]")
	expect(t, ordered.Compare(loose("[b,)")), -1)
	expect(t, loose("[b,)").Compare(ordered), 1)
	expect(t, loose("[b,)").Equal(loose("[b,)")), true)
	panics(t, "public.in_default_multi is unanswered: "+unknown, func() {
		pgsid.NewMultirange([]pgsid.Range[string, inDefault]{loose("[b,)"), loose("[c,)")})
	})
	panics(t, "range_cmp is unanswered: "+unknown, func() { loose("[b,)").Compare(loose("[c,)")) })

	latin := rangeSettings()
	latin.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	_, err = pgsid.NewRange[inC](latin, pgsid.Inclusive("€"), pgsid.Unbounded[string]())
	expect(t, err.(*pgsid.SQLError).SQLState(), "22P05")
	panics(t, "range_eq is unanswered: Its operands are of two server encodings, LATIN1 and UTF8.", func() { texts[inC](t, latin)("[a,)").Equal(c("[a,)")) })
	panics(t, "public.in_c is unanswered: The server's encoding is not known. (waits on serverEncoding)", func() {
		_, _ = pgsid.NewRange[inC](pgsid.Settings{}, pgsid.Inclusive("a"), pgsid.Unbounded[string]())
	})
	// A name is cut as the server cuts it, before it is compared.
	expect(t, answered[pgsid.Range[string, names]](t)(pgsid.NewRange[names](rangeSettings(), pgsid.Exclusive("abcdefgh1"), pgsid.Inclusive("abcdefgh2"))).IsEmpty(), true)
	expect(t, texts[names](t, rangeSettings())("[abcdefgh1,b)").Lower(), pgsid.Inclusive("abcdefgh"))
}

// The bounds are arrays of the default collation, whose order is not known, and the range type has C.
func TestRangesOfArraysOfText(t *testing.T) {
	list := func(text string) pgsid.Bound[pgsid.Array1[string]] {
		return pgsid.Inclusive(pgsid.MustNewTextArray1(rangeSettings(), nulls[string](text)))
	}
	item := answered[pgsid.Range[pgsid.Array1[string], lists]](t)(pgsid.NewRange[lists](rangeSettings(), list("B"), list("a")))
	expect(t, item.String(), "[{B},{a}]")
	expect(t, item.Key(), `["{\"B\"}","{\"a\"}"]`)
	_, err := pgsid.NewRange[lists](rangeSettings(), list("a"), list("B"))
	expect(t, err.(*pgsid.SQLError).SQLState(), "22000")
	expect(t, answered[pgsid.Range[pgsid.Array1[string], lists]](t)(pgsid.ParseRange[lists](rangeSettings(), "[{B},{a}]")).Equal(item), true)
	// One the server sent orders its bounds without the collation of a column.
	m, of := rangeMap(rangeSettings(), map[string]uint32{"lists": pgtype.TextArrayOID})
	oid, _ := of("lists")
	var read pgsid.Range[pgsid.Array1[string], lists]
	if err := m.Scan(oid, 1, sentRange(2|16, sentArray(pgtype.TextOID, [][2]int32{{1, 1}}, []byte("a"))), &read); err != nil {
		t.Fatal(err)
	}
	expect(t, item.Compare(read), -1)
	expect(t, read.Equal(read), true)
}

func TestUncheckedRanges(t *testing.T) {
	make := func(lower, upper string) pgsid.UncheckedRange[string, inEnUS] {
		return pgsid.NewUncheckedRange[inEnUS](rangeSettings(), pgsid.Exclusive(lower), pgsid.Exclusive(upper))
	}
	reversed := make("b", "a")
	expect(t, reversed.String(), "(b,a)")
	expect(t, make("a", "a").IsEmpty(), false)
	expect(t, reversed.IsIdentical(answered[pgsid.UncheckedRange[string, inEnUS]](t)(pgsid.ParseUncheckedRange[inEnUS](rangeSettings(), "(b,a)"))), true)
	_, err := pgsid.ParseUncheckedRange[inEnUS](rangeSettings(), "(b,a")
	expect(t, err.(*pgsid.SQLError).SQLState(), "22P02")
	several := pgsid.NewUncheckedMultirange([]pgsid.UncheckedRange[string, inEnUS]{reversed, {}, reversed})
	expect(t, several.String(), "{(b,a),empty,(b,a)}")
	expect(t, len(several.Ranges()), 3)
	expect(t, several.IsIdentical(answered[pgsid.UncheckedMultirange[string, inEnUS]](t)(pgsid.ParseUncheckedMultirange[inEnUS](rangeSettings(), "{(b,a),empty,(b,a)}"))), true)
	array := pgsid.MustArray1FromSlice([]pgsid.UncheckedRange[string, inEnUS]{reversed})
	expect(t, array.IsIdentical(array), true)
	panics(t, "Only the server orders the bounds of public.in_en_us", func() { _, _ = array.Equal(array) })
	document := answered[pgsid.UncheckedRange[pgsid.JSONB[any], documents]](t)(pgsid.ParseUncheckedRange[documents](rangeSettings(), `["{""a"": 1}",)`))
	expect(t, document.String(), `["{""a"": 1}",)`)

	// An alias held by its name has no binary form, wherever it is.
	relation := pgsid.NewUncheckedRange[relations](pgsid.Settings{}, pgsid.Inclusive(pgsid.RegclassFromName("grids")), pgsid.Unbounded[pgsid.Regclass]())
	m, of := rangeMap(rangeSettings(), map[string]uint32{"relations": 2205})
	one, many := of("relations")
	for oid, value := range map[uint32]any{one: relation, many: pgsid.NewUncheckedMultirange([]pgsid.UncheckedRange[pgsid.Regclass, relations]{relation})} {
		if _, err := m.Encode(oid, 1, value, nil); err == nil || !strings.Contains(err.Error(), "regclass") {
			t.Errorf("%v", err)
		}
		expect(t, strings.Contains(string(answered[[]byte](t)(m.Encode(oid, 0, value, nil))), "[grids,)"), true)
	}
}

func TestSentRanges(t *testing.T) {
	m := arrayMap(rangeSettings())
	sent := func(oid uint32, value any) []byte {
		t.Helper()
		return answered[[]byte](t)(m.Encode(oid, 1, value, nil))
	}
	// Flags and bounds the server would not give: an inclusive upper bound of an int4range.
	raw := sentRange(2|4, word(1), word(5))
	buffer := append([]byte(nil), raw...)
	var item pgsid.Int4Range
	if err := m.Scan(pgtype.Int4rangeOID, 1, buffer, &item); err != nil {
		t.Fatal(err)
	}
	// The connection reads on into the bytes it gave.
	clear(buffer)
	expect(t, sent(pgtype.Int4rangeOID, item), raw)
	expect(t, item.String(), "[1,5]")
	expect(t, sent(pgtype.Int4rangeOID, &item), raw)
	expect(t, sent(pgtype.Int4rangeOID, int4("[1,5)")), sentRange(2, word(1), word(5)))
	expect(t, sent(pgtype.Int4rangeOID, int4("(,5)")), sentRange(8, word(5)))
	expect(t, sent(pgtype.Int4rangeOID, pgsid.Int4Range{}), []byte{1})
	if err := m.Scan(pgtype.Int4rangeOID, 1, []byte{1}, &item); err != nil || !item.IsEmpty() {
		t.Error(item, err)
	}

	ranges := sentRanges(raw, sentRange(2|16, word(9)))
	var many pgsid.Int4Multirange
	if err := m.Scan(pgtype.Int4multirangeOID, 1, ranges, &many); err != nil {
		t.Fatal(err)
	}
	expect(t, sent(pgtype.Int4multirangeOID, many), ranges)
	expect(t, many.String(), "{[1,5],[9,)}")
	expect(t, many.IsEmpty(), false)
	expect(t, sent(pgtype.Int4multirangeOID, many), ranges)
	expect(t, sent(pgtype.Int4rangeOID, many.Ranges()[0]), raw)
	expect(t, sent(pgtype.Int4multirangeOID, pgsid.NewInt4Multirange([]pgsid.Int4Range{int4("[1,2)")})), sentRanges(sentRange(2, word(1), word(2))))
	expect(t, sent(pgtype.Int4multirangeOID, pgsid.Int4Multirange{}), []byte{0, 0, 0, 0})
	if err := m.Scan(pgtype.Int4multirangeOID, 1, []byte{0, 0, 0, 0}, &many); err != nil || !many.IsEmpty() {
		t.Error(many, err)
	}

	// Another range type over the same subtype is another type.
	other, _ := pgsid.ParseRange[int4r2](pgsid.Settings{}, "(3,4)")
	if _, err := m.Encode(pgtype.Int4rangeOID, 1, other, nil); err == nil {
		t.Error("a range of another type was sent")
	}
	if err := m.PlanScan(pgtype.Int4rangeOID, 1, &other).Scan(raw, &other); err == nil || !strings.Contains(err.Error(), "int4range is not read into") {
		t.Errorf("%v", err)
	}
	if err := m.PlanScan(pgtype.Int4rangeOID, 1, &item).Scan(nil, &item); err == nil || !strings.Contains(err.Error(), "cannot scan NULL") {
		t.Errorf("%v", err)
	}
}

func TestRangesSentAsText(t *testing.T) {
	m := arrayMap(rangeSettings())
	text := func(oid uint32, value any) string {
		t.Helper()
		return string(answered[[]byte](t)(m.Encode(oid, 0, value, nil)))
	}
	// The simple protocol has no parameter type to plan by.
	for _, oid := range []uint32{pgtype.Int4rangeOID, 0} {
		expect(t, text(oid, int4("[1,5]")), "[1,6)")
		expect(t, text(oid, pgsid.Int4Range{}), "empty")
	}
	expect(t, text(0, texts[inC](t, rangeSettings())(`["a b","q\"\\"]`)), `["a b","q""\\"]`)
	expect(t, text(0, pgsid.MustParseNumMultirange("{[1.0,2),[3,)}")), "{[1.0,2),[3,)}")
	expect(t, text(0, pgsid.MustArray1FromSlice([]pgsid.Int4Range{int4("[1,5)")})), `{"[1,5)"}`)
	// What the server wrote is sent again as it came, but for text that a session's settings give a form.
	var kept pgsid.NumRange
	if err := m.Scan(pgtype.NumrangeOID, 0, []byte(`["1.0",5]`), &kept); err != nil {
		t.Fatal(err)
	}
	expect(t, text(pgtype.NumrangeOID, kept), `["1.0",5]`)
	expect(t, kept.String(), "[1.0,5]")
	expect(t, answered[[]byte](t)(m.Encode(pgtype.NumrangeOID, 1, kept, nil)), answered[[]byte](t)(m.Encode(pgtype.NumrangeOID, 1, num("[1.0,5]"), nil)))
	var many pgsid.NumMultirange
	if err := m.Scan(pgtype.NummultirangeOID, 0, []byte("{[1.0,2),[3,4]}"), &many); err != nil {
		t.Fatal(err)
	}
	expect(t, many.Ranges()[1].String(), "[3,4]")
	var days pgsid.DateRange
	if err := m.Scan(pgtype.DaterangeOID, 0, []byte("[2024-02-29,2024-03-01)"), &days); err != nil {
		t.Fatal(err)
	}
	expect(t, text(pgtype.DaterangeOID, days), "[2024-02-29,2024-03-01)")
	if err := m.Scan(pgtype.DaterangeOID, 0, []byte("[29/02/2024,)"), &days); err == nil {
		t.Error("a date of another style was read")
	}
	var spans pgsid.DateMultirange
	if err := m.Scan(pgtype.DatemultirangeOID, 0, []byte("{[29/02/2024,)}"), &spans); err == nil {
		t.Error("a date of another style was read")
	}
}

func TestMalformedRanges(t *testing.T) {
	m := arrayMap(rangeSettings())
	const malformed = "pgsid: the server sent a malformed int4range: "
	for name, raw := range map[string][]byte{
		"a bound is cut short":         {2 | 16, 0, 0, 0, 4, 0, 0},
		"a bound is absent":            sentRange(2, word(1)),
		"it is empty and has bounds":   {1 | 8 | 16, 0},
		"bytes follow its bounds":      append(sentRange(2|16, word(1)), 0),
		"invalid length for int4: [2]": sentRange(2|16, []byte{0, 1}),
	} {
		var item pgsid.Int4Range
		if err := m.Scan(pgtype.Int4rangeOID, 1, raw, &item); err != nil {
			t.Fatal(name, err)
		}
		expect(t, answered[[]byte](t)(m.Encode(pgtype.Int4rangeOID, 1, item, nil)), raw)
		expect(t, item.IsEmpty(), false)
		if strings.HasPrefix(name, "invalid") {
			name = ""
		}
		for range 2 {
			panics(t, malformed+name, func() { _ = item.String() })
		}
		var many pgsid.Int4Multirange
		if err := m.Scan(pgtype.Int4multirangeOID, 1, sentRanges(raw), &many); err != nil {
			t.Fatal(err)
		}
		expect(t, len(many.Ranges()), 1)
		panics(t, malformed+name, func() { _ = many.String() })
	}
	var nothing pgsid.Int4Range
	if err := m.PlanScan(pgtype.Int4rangeOID, 1, &nothing).Scan([]byte{}, &nothing); err == nil || !strings.Contains(err.Error(), "of no bytes") {
		t.Errorf("%v", err)
	}
	one := sentRanges(sentRange(2|16, word(9)))
	for name, raw := range map[string][]byte{
		"a range is cut short":             one[:len(one)-1],
		"its header is cut short":          {0, 0},
		"it has fewer ranges than it says": {0, 0, 0, 2, 0, 0, 0, 0},
		"bytes follow its ranges":          append(one[:len(one):len(one)], 0),
	} {
		var many pgsid.Int4Multirange
		if err := m.Scan(pgtype.Int4multirangeOID, 1, raw, &many); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			panics(t, "pgsid: the server sent a malformed int4multirange: "+name, func() { many.Ranges() })
		}
	}
	// A reader that panics leaves nothing half read.
	of := func() (item pgsid.UncheckedRange[bursting, burstingRange]) {
		m, of := rangeMap(rangeSettings(), map[string]uint32{"bursting": pgtype.TextOID})
		oid, _ := of("bursting")
		if err := m.Scan(oid, 1, sentRange(2|16, []byte("a")), &item); err != nil {
			t.Fatal(err)
		}
		return item
	}()
	panics(t, "the reader burst", func() { of.Lower() })
	panics(t, "its bounds were not read to the end", func() { of.Lower() })
}

func TestARangeOwnsItsBounds(t *testing.T) {
	lower := []byte{1}
	made := answered[pgsid.Range[[]byte, blobs]](t)(pgsid.NewRange[blobs](pgsid.Settings{}, pgsid.Inclusive(lower), pgsid.Unbounded[[]byte]()))
	lower[0] = 9
	got, _ := made.Lower().Value()
	got[0] = 9
	expect(t, made.String(), `["\\x01",)`)
	m, of := rangeMap(rangeSettings(), map[string]uint32{"blobs": pgtype.ByteaOID})
	oid, _ := of("blobs")
	var read pgsid.Range[[]byte, blobs]
	if err := m.Scan(oid, 1, sentRange(2|16, []byte{1}), &read); err != nil {
		t.Fatal(err)
	}
	got, _ = read.Lower().Value()
	got[0] = 9
	expect(t, read.Equal(made), true)
	// A nil is no value, and is not sent as an unbounded end.
	none := answered[pgsid.Range[[]byte, blobs]](t)(pgsid.NewRange[blobs](pgsid.Settings{}, pgsid.Inclusive([]byte(nil)), pgsid.Unbounded[[]byte]()))
	if _, err := m.Encode(oid, 1, none, nil); err == nil || !strings.Contains(err.Error(), "cannot be nil") {
		t.Errorf("%v", err)
	}
}

func TestRangesCarryWhatTheConnectionHas(t *testing.T) {
	settings := rangeSettings()
	settings.DefaultCollation = given(pgsid.DefaultCollationC)
	read := func(settings pgsid.Settings, text string) (item pgsid.Range[string, inDefault]) {
		m, of := rangeMap(settings, map[string]uint32{"in_default": pgtype.TextOID})
		oid, _ := of("in_default")
		if err := m.Scan(oid, 1, sentRange(2|16, []byte(text)), &item); err != nil {
			t.Fatal(err)
		}
		return item
	}
	expect(t, read(rangeSettings(), "a").Equal(read(rangeSettings(), "b")), false)
	panics(t, "waits on defaultCollation", func() { read(rangeSettings(), "a").Compare(read(rangeSettings(), "b")) })
	expect(t, read(rangeSettings(), "a").Compare(read(settings, "b")), -1)
	latin := rangeSettings()
	latin.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	panics(t, "two server encodings", func() { read(latin, "a").Equal(read(settings, "a")) })
	// The bounds of a range over jsonb carry it themselves.
	m, of := rangeMap(rangeSettings(), map[string]uint32{"documents": pgtype.JSONBOID})
	_, oid := of("documents")
	raw := sentRanges(sentRange(2|16, []byte("\x01{\"é\": 1}")))
	var many pgsid.UncheckedMultirange[pgsid.JSONB[any], documents]
	if err := m.Scan(oid, 1, raw, &many); err != nil {
		t.Fatal(err)
	}
	document, _ := many.Ranges()[0].Lower().Value()
	expect(t, document.Key(), pgsid.MustParseJSONB[any](rangeSettings(), `{"é": 1}`).Key())
	expect(t, answered[[]byte](t)(m.Encode(oid, 1, many, nil)), raw)
}

func TestRangesOfAnArray(t *testing.T) {
	array := parsed[pgsid.NumRange](`{"[1.0,2)",NULL,empty}`)
	expect(t, array.String(), `{"[1.0,2)",NULL,empty}`)
	same := func(left, right pgsid.Array1[pgsid.NumRange]) bool { return answered[bool](t)(left.Equal(right)) }
	expect(t, same(array, parsed[pgsid.NumRange](`{"[1,2.0)",NULL,"(3,3)"}`)), true)
	expect(t, answered[int](t)(array.Compare(parsed[pgsid.NumRange](`{"[1,2]"}`))), -1)
	expect(t, answered[string](t)(array.Key()), `{"[\"1\",\"2\")",NULL,"empty"}`)
	several := parsed[pgsid.Int4Multirange](`{"{[1,2),[2,3)}"}`)
	expect(t, several.At(1).V.String(), "{[1,3)}")
	written, err := json.Marshal(struct {
		Range  pgsid.NumRange
		Ranges pgsid.Null[pgsid.Int4Multirange]
	}{num("[1.50,)"), several.At(1)})
	expect(t, err, nil)
	expect(t, string(written), `{"Range":"[1.50,)","Ranges":"{[1,3)}"}`)
}

func TestTheFormOfARange(t *testing.T) {
	item, many := int4("[1,2)"), pgsid.MustParseInt4Multirange("{[1,2)}")
	built := 0
	form := func(settings pgsid.Settings, keep bool) {
		pgsid.RangeForm(item, "maker", settings, func() (checkruntime.RangeValue, bool) { built++; return checkruntime.RangeValue{}, keep })
		pgsid.MultirangeForm(many, "maker", settings, func() (checkruntime.MultirangeValue, bool) {
			built++
			return checkruntime.MultirangeValue{}, keep
		})
	}
	form(arraySettings(), false)
	form(arraySettings(), true)
	form(arraySettings(), true)
	expect(t, built, 4)
	form(orderedSettings(), true)
	expect(t, built, 6)
	empty, lower, upper, ok := pgsid.RangeCells(item)
	expect(t, []any{empty, lower, upper, ok}, []any{false, pgsid.Inclusive[any](int32(1)), pgsid.Exclusive[any](int32(2)), true})
	ranges, ok := pgsid.MultirangeCells(many)
	expect(t, []any{len(ranges), ok}, []any{1, true})
	_, _, _, ok = pgsid.RangeCells(many)
	expect(t, ok, false)
	_, ok = pgsid.MultirangeCells(item)
	expect(t, ok, false)
}

// Ranges are read by several goroutines at once, while the connection they came through reads others and is
// given its settings.
func TestRangesReadByManyGoroutines(t *testing.T) {
	m, of := rangeMap(orderedSettings(), map[string]uint32{"lists": pgtype.TextArrayOID, "documents": pgtype.JSONBOID})
	listed, _ := of("lists")
	_, documented := of("documents")
	begin := make(chan struct{})
	var all sync.WaitGroup
	for range 40 {
		var list pgsid.Range[pgsid.Array1[string], lists]
		var many pgsid.UncheckedMultirange[pgsid.JSONB[any], documents]
		var arrays pgsid.Array1[pgsid.NumRange]
		tags := sentArray(pgtype.TextOID, [][2]int32{{1, 1}}, []byte("x"))
		if err := m.Scan(listed, 1, sentRange(2|4, tags, tags), &list); err != nil {
			t.Fatal(err)
		}
		if err := m.Scan(documented, 1, sentRanges(sentRange(2|16, []byte("\x01{\"a\": 1}"))), &many); err != nil {
			t.Fatal(err)
		}
		bound := answered[[]byte](t)(m.Encode(pgtype.NumericOID, 1, pgsid.MustParseNumeric("1.50"), nil))
		if err := m.Scan(pgtype.NumrangeArrayOID, 1, sentArray(pgtype.NumrangeOID, [][2]int32{{1, 1}}, sentRange(2|16, bound)), &arrays); err != nil {
			t.Fatal(err)
		}
		for range 4 {
			all.Go(func() {
				<-begin
				if !list.Equal(list) || list.Compare(list) != 0 || list.Key() != `["{\"x\"}","{\"x\"}"]` {
					t.Error(list)
				}
				if many.String() != `{["{""a"": 1}",)}` || !many.IsIdentical(many) {
					t.Error(many)
				}
				if arrays.At(1).V.String() != "[1.50,)" {
					t.Error(arrays)
				}
				pgsid.RangeForm(list, "maker", arraySettings(), func() (checkruntime.RangeValue, bool) { return checkruntime.RangeValue{}, true })
			})
		}
	}
	close(begin)
	for range 40 {
		var more pgsid.Int4Range
		if err := m.Scan(pgtype.Int4rangeOID, 1, sentRange(2|16, word(1)), &more); err != nil {
			t.Fatal(err)
		}
		pgsid.RegisterSettings(m, orderedSettings())
	}
	all.Wait()
}

// Every range and multirange type a map has is given the codec, and registering again changes nothing.
func TestEveryRangeTypeHasTheCodec(t *testing.T) {
	m := arrayMap(arraySettings())
	pgsid.RegisterCodecs(m)
	for oid := uint32(1); oid < 10000; oid++ {
		known, ok := m.TypeForOID(oid)
		if !ok {
			continue
		}
		switch known.Codec.(type) {
		case *pgtype.RangeCodec, *pgtype.MultirangeCodec:
			t.Errorf("%s has the codec of pgx", known.Name)
		}
	}
	before, _ := m.TypeForOID(pgtype.Int4rangeOID)
	pgsid.RegisterCodecs(m)
	pgsid.RegisterSettings(m, arraySettings())
	after, _ := m.TypeForOID(pgtype.Int4rangeOID)
	expect(t, before == after, true)
	// The ranges of pgx are read and written as before.
	var plain pgtype.Range[pgtype.Int4]
	if err := m.Scan(pgtype.Int4rangeOID, 1, sentRange(2, word(1), word(5)), &plain); err != nil {
		t.Fatal(err)
	}
	expect(t, answered[[]byte](t)(m.Encode(pgtype.Int4rangeOID, 1, plain, nil)), sentRange(2, word(1), word(5)))
}

// The == of Go would tell apart ranges the server holds equal, so no program that has it compiles, whatever
// holds the range; and a range of one type is none of another.
func TestRangesHaveNoOperator(t *testing.T) {
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("there is no go command")
	}
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	build := func(body string) string {
		t.Helper()
		source := `package main

import pgsid "` + "github.com/racinette/pgsid/go" + `"

type other struct{}

func (other) Checked_range() pgsid.RangeParts[int32]    { return pgsid.RangeParts[int32]{} }
func (other) Unchecked_range() pgsid.RangeParts[int32]  { return pgsid.RangeParts[int32]{} }

type row[T any] struct{ Value T }

func main() {
	` + body + `
}
`
		path := filepath.Join(directory, "main.go")
		if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
			t.Fatal(err)
		}
		command := exec.Command("go", "vet", path)
		command.Dir = root
		output, err := command.CombinedOutput()
		var failed *exec.ExitError
		if err != nil && !errors.As(err, &failed) {
			t.Fatal(err)
		}
		return string(output)
	}
	kinds := []string{"pgsid.Int4Range", "pgsid.Int4Multirange", "pgsid.Range[int32, other]", "pgsid.Multirange[int32, other]", "pgsid.UncheckedRange[int32, other]", "pgsid.UncheckedMultirange[int32, other]"}
	var body, compared strings.Builder
	for _, kind := range kinds {
		for _, holder := range []string{kind, "pgsid.Null[" + kind + "]", "row[" + kind + "]", "row[pgsid.Null[" + kind + "]]"} {
			body.WriteString("{ var a, b " + holder + "; _, _ = a, b }\n")
			compared.WriteString("{ var a, b " + holder + "; _ = a == b }\n")
		}
	}
	expect(t, build(body.String()), "")
	// The compiler stops after ten errors, of which one is wanted for each.
	refused := 0
	for _, line := range strings.Split(strings.TrimSpace(compared.String()), "\n") {
		if strings.Contains(build(line), "a == b") {
			refused++
		}
	}
	expect(t, refused, 4*len(kinds))
	expect(t, strings.Contains(build("var a pgsid.Int4Range = pgsid.Range[int32, other]{}; _ = a"), "cannot use"), true)
	expect(t, strings.Contains(build("_ = pgsid.Range[int64, pgsid.Int4Range_type]{}"), "does not satisfy"), true)
}
