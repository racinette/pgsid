package pgsid_test

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/checkruntime"
)

func arraySettings() pgsid.Settings {
	settings := utf8Settings
	settings.ArrayNulls = given(pgsid.ArrayNulls(true))
	settings.XMLOption = given(pgsid.XMLOptionContent)
	settings.IdentifierInput = given(pgsid.IdentifierInput{BinaryPrefix: true, LongBits: 64})
	settings.MaxIdentifierBytes = given(pgsid.MaxIdentifierBytes(63))
	return settings
}
func orderedSettings() pgsid.Settings {
	settings := arraySettings()
	settings.DefaultCollation = given(pgsid.DefaultCollationC)
	return settings
}
func given[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func nulls[T any](values ...any) []pgsid.Null[T] {
	list := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		if value != nil {
			list[index] = given(value.(T))
		}
	}
	return list
}
func integers(values ...any) pgsid.Array1[int32] { return pgsid.MustNewArray1(nulls[int32](values...)) }
func parsed[T any](text string) pgsid.Array1[T] {
	return pgsid.MustParseArray1[T](arraySettings(), text)
}
func textsC(values ...any) pgsid.Array1[string] {
	return pgsid.MustNewTextArray1WithCollation(arraySettings(), nulls[string](values...), pgsid.CollationC())
}
func answered[T any](t *testing.T) func(value T, err error) T {
	return func(value T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}

// The text of the panic of a call.
func panicOf(t *testing.T, call func()) (message string) {
	t.Helper()
	defer func() {
		if message = fmt.Sprint(recover()); message == "<nil>" {
			t.Error("the call did not panic")
		}
	}()
	call()
	return ""
}
func panics(t *testing.T, wants string, call func()) {
	t.Helper()
	if message := panicOf(t, call); !strings.Contains(message, wants) {
		t.Errorf("%q does not say %q", message, wants)
	}
}

// An array's bytes as the server sends them: dimensions by length and lower bound, then elements.
func sentArray(element uint32, dimensions [][2]int32, elements ...[]byte) []byte {
	words := []int32{int32(len(dimensions)), 0, int32(element)}
	for _, item := range elements {
		if item == nil {
			words[1] = 1
		}
	}
	for _, dimension := range dimensions {
		words = append(words, dimension[0], dimension[1])
	}
	var raw []byte
	for _, word := range words {
		raw = binary.BigEndian.AppendUint32(raw, uint32(word))
	}
	for _, item := range elements {
		if item == nil {
			raw = binary.BigEndian.AppendUint32(raw, math.MaxUint32)
			continue
		}
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(item))), item...)
	}
	return raw
}
func word(value uint32) []byte { return binary.BigEndian.AppendUint32(nil, value) }
func arrayMap(settings pgsid.Settings) *pgtype.Map {
	m := pgtype.NewMap()
	pgsid.RegisterSettings(m, settings)
	return m
}

type domainText_held = pgsid.Domain[domainText, string]
type domainText struct{ domainText_held }

func (domainText) Domain_type() pgsid.DomainType {
	return pgsid.DomainTypeOf(pgsid.DomainParts[domainText, string]{
		Schema: "public", Name: "tag", Message: "tag", Quoted: `"tag"`,
		Beneath: pgsid.FieldOf[string]("tag").Text("varchar", pgsid.CollationC()),
		Null:    pgsid.DomainRefusesNull,
	})
}
func newDomainText(value string) domainText { return pgsid.DirectDomain[domainText](value) }

type domainCount_held = pgsid.Domain[domainCount, int32]
type domainCount struct{ domainCount_held }

func (domainCount) Domain_type() pgsid.DomainType {
	return pgsid.DomainTypeOf(pgsid.DomainParts[domainCount, int32]{
		Schema: "public", Name: "count", Message: "count", Quoted: `"count"`, Beneath: pgsid.FieldOf[int32]("count"),
	})
}
func newDomainCount(value int32) domainCount { return pgsid.DirectDomain[domainCount](value) }

type mood_held = pgsid.Enum[mood]
type mood struct{ mood_held }

var mood_enum = pgsid.EnumTypeOf("public", "mood", "mood", "sad", "happy")

func (mood) Enum_type() pgsid.EnumType { return mood_enum }

var sad, happy = pgsid.EnumLabel[mood](1), pgsid.EnumLabel[mood](2)

type labelled_held = pgsid.Composite[labelled]
type labelled struct{ labelled_held }

func (labelled) Composite_type() pgsid.CompositeType {
	return pgsid.CompositeTypeOf("public", "labelled",
		pgsid.FieldOf[string]("name").Text("text", pgsid.CollationDefault()),
		pgsid.FieldOf[pgsid.Array1[string]]("tags").Text("text", pgsid.CollationC()),
	)
}
func newLabelled(name pgsid.Null[string], tags pgsid.Null[pgsid.Array1[string]]) labelled {
	return pgsid.MustComposite(pgsid.NewComposite[labelled](arraySettings(), name, tags))
}

func TestArraysOfLists(t *testing.T) {
	array := integers(int32(1), nil, int32(3))
	expect(t, array.Dimensions(), []pgsid.ArrayDimension{pgsid.NewArrayDimension(1, 3)})
	expect(t, array.String(), "{1,NULL,3}")
	expect(t, array.List(), nulls[int32](int32(1), nil, int32(3)))
	expect(t, []pgsid.Null[int32]{array.At(1), array.At(2), array.At(4), array.At(0)}, []pgsid.Null[int32]{given(int32(1)), {}, {}, {}})
	for _, empty := range []pgsid.Array2[int32]{{}, pgsid.MustNewArray2([][]pgsid.Null[int32]{}), pgsid.MustNewArray2([][]pgsid.Null[int32]{{}, {}})} {
		expect(t, empty.DimensionCount(), 0)
		expect(t, empty.String(), "{}")
		expect(t, len(empty.List()), 0)
		expect(t, empty.List() != nil, true)
		expect(t, len(empty.Dimensions()), 0)
		expect(t, empty.At(1, 1), pgsid.Null[int32]{})
	}
	two := pgsid.MustNewArray2([][]pgsid.Null[int32]{nulls[int32](int32(1), int32(2)), nulls[int32](int32(3), int32(4))})
	expect(t, two.String(), "{{1,2},{3,4}}")
	expect(t, two.At(2, 1), given(int32(3)))
	expect(t, two.List(), [][]pgsid.Null[int32]{nulls[int32](int32(1), int32(2)), nulls[int32](int32(3), int32(4))})
	six := pgsid.MustNewArray6([][][][][][]pgsid.Null[bool]{{{{{{given(true)}}}}}})
	expect(t, six.String(), "{{{{{{t}}}}}}")
	expect(t, six.At(1, 1, 1, 1, 1, 1), given(true))
	expect(t, len(six.List()[0][0][0][0][0]), 1)
	expect(t, pgsid.MustArray1FromSlice([]int64{1, 2}).String(), "{1,2}")
	// What is made keeps nothing of the list, and gives none of its own away.
	list := nulls[int32](int32(1))
	kept := pgsid.MustNewArray1(list)
	list[0].V = 9
	kept.List()[0].V = 8
	expect(t, kept.String(), "{1}")
}

func TestArraysOfDimensions(t *testing.T) {
	shifted := pgsid.MustArray1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 3)}, nulls[int32](int32(1), nil, int32(3)))
	expect(t, shifted.String(), "[0:2]={1,NULL,3}")
	expect(t, []pgsid.Null[int32]{shifted.At(0), shifted.At(3)}, []pgsid.Null[int32]{given(int32(1)), {}})
	last := pgsid.MustArray1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(2147483646, 1)}, nulls[int32](int32(1)))
	expect(t, last.String(), "[2147483646:2147483646]={1}")
	two := pgsid.MustArray2Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(-2, 2), pgsid.NewArrayDimension(5, 2)}, nulls[int32](int32(1), int32(2), int32(3), int32(4)))
	expect(t, two.String(), "[-2:-1][5:6]={{1,2},{3,4}}")
	expect(t, pgsid.MustArray1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(4, 0)}, []pgsid.Null[int32]{}).DimensionCount(), 0)
}

func TestRefusedArrays(t *testing.T) {
	_, err := pgsid.NewArray2([][]pgsid.Null[int32]{nulls[int32](int32(1), int32(2)), nulls[int32](int32(3))})
	systemRefusal(t, err, "multidimensional arrays must have array expressions with matching dimensions (SQLSTATE 2202E)")
	panics(t, "2202E", func() {
		pgsid.MustNewArray2([][]pgsid.Null[int32]{nulls[int32](int32(1)), {}})
	})
	for _, item := range []struct {
		lower, length int32
		count         int
		want          string
	}{
		{2147483647, 1, 1, "array lower bound is too large: 2147483647 (SQLSTATE 54000)"},
		{1, 134217728, 1, "array size exceeds the maximum allowed (134217727) (SQLSTATE 54000)"},
		{1, -1, 0, "array size exceeds the maximum allowed (134217727) (SQLSTATE 54000)"},
		{1, 4, 3, "the number of array elements is not the product of the lengths of its dimensions (SQLSTATE 22023)"},
	} {
		_, err := pgsid.Array1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(item.lower, item.length)}, make([]pgsid.Null[int32], item.count))
		systemRefusal(t, err, item.want)
	}
	_, err = pgsid.Array2Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(1, 1)}, nulls[int32](int32(1)))
	systemRefusal(t, err, "an array declared to have 2 dimensions cannot have 1 (SQLSTATE 22023)")
	_, err = pgsid.NewArray1(nulls[mood](sad, mood{}))
	expect(t, fmt.Sprint(err), "pgsid: the zero value of public.mood is none of its labels")
	panics(t, "waits on serverEncoding", func() { pgsid.MustNewArray1(nulls[string]("a")) })
}

func TestParsedArrays(t *testing.T) {
	expect(t, parsed[int32](" { 1 , null, 3 } ").String(), "{1,NULL,3}")
	expect(t, parsed[int32]("[0:1]={1,2}").Dimensions(), []pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 2)})
	for text, code := range map[string]string{"{1": "22P02", "{a}": "22P02", "{2147483648}": "22003", "{{1}}": "22023"} {
		_, err := pgsid.ParseArray1[int32](arraySettings(), text)
		var refused *pgsid.SQLError
		if !errors.As(err, &refused) || refused.SQLState() != code {
			t.Errorf("%s: %v", text, err)
		}
	}
	_, err := pgsid.ParseArray2[int32](arraySettings(), "{{1},{2,3}}")
	expect(t, err.(*pgsid.SQLError).SQLState(), "22P02")
	expect(t, pgsid.MustParseArray2[int32](arraySettings(), "{{},{}}").DimensionCount(), 0)
	// The word NULL without quotes is what the setting makes of it.
	off := arraySettings()
	off.ArrayNulls = given(pgsid.ArrayNulls(false))
	expect(t, parsed[string]("{1,NULL}").List(), nulls[string]("1", nil))
	expect(t, pgsid.MustParseArray1[string](off, "{1,NULL}").String(), `{1,"NULL"}`)
	_, err = pgsid.ParseArray1[int32](off, "{NULL}")
	expect(t, err.(*pgsid.SQLError).SQLState(), "22P02")
	absent := arraySettings()
	absent.ArrayNulls = pgsid.Null[pgsid.ArrayNulls]{}
	expect(t, pgsid.MustParseArray1[int32](absent, "{1}").String(), "{1}")
	panics(t, "waits on arrayNulls", func() { pgsid.MustParseArray1[int32](absent, "{NULL}") })
	// An element's reader names the setting it needs.
	panics(t, "identifierInput", func() { pgsid.MustParseArray1[pgsid.OID](pgsid.Settings{}, "{0b1}") })
}

func printedAlike[T any](t *testing.T, text string) {
	t.Helper()
	expect(t, parsed[T](text).String(), text)
}

func TestPrintedArrays(t *testing.T) {
	printedAlike[bool](t, "{t,f}")
	printedAlike[float32](t, "{1.5,NaN,-0,1e+20,Infinity}")
	printedAlike[float64](t, "{0.1,1e-07,-Infinity}")
	printedAlike[[]byte](t, `{"\\x00ff","\\x"}`)
	printedAlike[pgsid.Numeric](t, "{1.50,NaN}")
	printedAlike[pgsid.Box](t, "{(1,1),(0,0);(2,2),(0,0)}")
	printedAlike[pgsid.Point](t, `{"(1,2)"}`)
	printedAlike[pgsid.Path](t, `{"[(1,2),(3,4)]"}`)
	printedAlike[pgsid.Date](t, "{2024-02-29,infinity}")
	printedAlike[pgsid.Timestamptz](t, "{2026-01-01T00:00:00.000000Z}")
	printedAlike[pgsid.Interval](t, "{P1DT2H}")
	printedAlike[pgsid.UUID](t, "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}")
	printedAlike[pgsid.Inet](t, "{10.0.0.1/8}")
	printedAlike[pgsid.Bit](t, "{101}")
	printedAlike[pgsid.Char](t, `{a,""}`)
	printedAlike[pgsid.Regclass](t, "{pg_class,1259}")
	printedAlike[pgsid.Refcursor](t, `{"a b"}`)
	printedAlike[pgsid.Int2vector](t, `{"1 2",""}`)
	printedAlike[pgsid.XML](t, "{<a/>}")
	printedAlike[pgsid.JSONB[any]](t, `{"{\"a\": 1}"}`)
	printedAlike[pgsid.Tsvector](t, `{"'a':1 'b'"}`)
	expect(t, textsC("NULL", "a,b", "", "a b", "{", `q"\`, "null", "é").String(), `{"NULL","a,b","","a b","{","q\"\\","null",é}`)
	ranges := pgsid.MustArray1FromSlice([]pgsid.Int4Range{pgsid.MustParseInt4Range("[1,)"), {}})
	expect(t, ranges.String(), `{"[1,)",empty}`)
	written, err := json.Marshal(integers(int32(1)))
	expect(t, err, nil)
	expect(t, string(written), `"{1}"`)
}

func TestComparedArrays(t *testing.T) {
	equal := func(left, right pgsid.Array1[int32]) bool { return answered[bool](t)(left.Equal(right)) }
	compare := func(left, right pgsid.Array1[int32]) int { return answered[int](t)(left.Compare(right)) }
	shifted := pgsid.MustArray1Of([]pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 2)}, nulls[int32](int32(1), int32(2)))
	plain := integers(int32(1), int32(2))
	key := func(key string, err error) string { return answered[string](t)(key, err) }
	one, two := parsed[pgsid.Numeric]("{1.0}"), parsed[pgsid.Numeric]("{1.00}")
	expect(t, answered[bool](t)(one.Equal(two)), true)
	expect(t, key(one.Key()), key(two.Key()))
	expect(t, one.IsIdentical(two), false)
	expect(t, equal(shifted, plain), false)
	expect(t, key(shifted.Key()) == key(plain.Key()), false)
	expect(t, compare(shifted, plain), -1)
	expect(t, equal(integers(nil), integers(nil)), true)
	expect(t, compare(plain, integers(int32(1), int32(2), int32(3))), -1)
	expect(t, compare(integers(nil), integers(int32(1))), 1)
	expect(t, key(plain.Key()), `{"1","2"}`)
	expect(t, key(integers(nil).Key()), "{NULL}")
	floats := func(values ...float64) pgsid.Array1[float64] { return pgsid.MustArray1FromSlice(values) }
	negative := math.Copysign(0, -1)
	expect(t, answered[bool](t)(floats(math.NaN(), 0).Equal(floats(math.NaN(), negative))), true)
	expect(t, key(floats(0).Key()), key(floats(negative).Key()))
	expect(t, floats(0).IsIdentical(floats(negative)), false)
	expect(t, floats(math.NaN()).IsIdentical(floats(math.Float64frombits(0xfff8000000000001))), true)
	expect(t, answered[int](t)(floats(math.NaN()).Compare(floats(math.Inf(1)))), 1)
	points := parsed[pgsid.Point](`{"(1,2)",NULL}`)
	expect(t, points.IsIdentical(parsed[pgsid.Point](`{"(1,2)",NULL}`)), true)
	expect(t, points.IsIdentical(parsed[pgsid.Point](`{NULL,NULL}`)), false)
	_, err := points.Equal(points)
	systemRefusal(t, err, "could not identify an equality operator for type point (SQLSTATE 42883)")
	_, err = points.Key()
	systemRefusal(t, err, "could not identify an equality operator for type point (SQLSTATE 42883)")
	_, err = points.Compare(points)
	systemRefusal(t, err, "could not identify a comparison function for type point (SQLSTATE 42883)")
	// A composite has the operators all of its fields have.
	composites := pgsid.MustArray1FromSlice([]labelled{newLabelled(given("a"), pgsid.Null[pgsid.Array1[string]]{}), {}})
	expect(t, answered[bool](t)(composites.Equal(composites)), true)
	expect(t, answered[string](t)(composites.Key()), `{"(\"a\",)","(,)"}`)
	untold := pgsid.MustArray1FromSlice([]document{{}})
	_, refused := untold.Equal(untold)
	expect(t, fmt.Sprint(refused), "could not identify an equality operator for type document (SQLSTATE 42883)")
}

func TestComparedTextArrays(t *testing.T) {
	compare := func(left, right pgsid.Array1[string]) int { return answered[int](t)(left.Compare(right)) }
	equal := func(left, right pgsid.Array1[string]) bool { return answered[bool](t)(left.Equal(right)) }
	key := func(array pgsid.Array1[string]) string { return answered[string](t)(array.Key()) }
	expect(t, compare(textsC("\U00010000"), textsC("\uFFFF")), 1)
	expect(t, compare(textsC("é"), textsC("e")), 1)
	expect(t, key(textsC("é")) == key(textsC("e")), false)
	// The default collation's order comes from the settings.
	made := func(settings pgsid.Settings, value string) pgsid.Array1[string] {
		return pgsid.MustNewTextArray1(settings, nulls[string](value))
	}
	expect(t, compare(made(orderedSettings(), "a"), made(orderedSettings(), "b")), -1)
	expect(t, equal(made(arraySettings(), "a"), made(arraySettings(), "a")), true)
	panics(t, "waits on defaultCollation", func() { compare(made(arraySettings(), "a"), made(arraySettings(), "b")) })
	// Another gives way to the default, and two others conflict.
	expect(t, equal(made(arraySettings(), "a"), textsC("a")), true)
	under := func(name string, deterministic bool) pgsid.Array1[string] {
		collation := pgsid.MustNewCollation(pgsid.CollationParts{Name: name, Deterministic: deterministic})
		return pgsid.MustNewTextArray1WithCollation(arraySettings(), nulls[string]("a"), collation)
	}
	french := under("fr_FR.utf8", true)
	expect(t, equal(french, french), true)
	panics(t, "42P22", func() { equal(french, textsC("a")) })
	panics(t, "fr_FR.utf8", func() { compare(french, french) })
	panics(t, "not deterministic", func() { equal(under("loose", false), under("loose", false)) })
	latin := arraySettings()
	latin.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	panics(t, "two server encodings", func() { equal(made(latin, "a"), made(arraySettings(), "a")) })
	// The spaces that end a bpchar count for nothing.
	padded := func(value string) pgsid.Array1[string] {
		return pgsid.MustNewBpcharArray1(orderedSettings(), nulls[string](value))
	}
	expect(t, equal(padded("a "), padded("a")), true)
	expect(t, key(padded("a ")), `{"a"}`)
	expect(t, padded("a ").String(), `{"a "}`)
	expect(t, compare(made(orderedSettings(), "a "), made(orderedSettings(), "a")), 1)
	panics(t, "bpchar", func() { equal(padded("a"), textsC("a")) })
}

func TestTextTheEncodingHolds(t *testing.T) {
	latin := arraySettings()
	latin.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	_, err := pgsid.NewTextArray1(latin, nulls[string]("€"))
	expect(t, err.(*pgsid.SQLError).SQLState(), "22P05")
	_, err = pgsid.NewVarcharArray1(arraySettings(), nulls[string]("a\x00"))
	expect(t, err.(*pgsid.SQLError).SQLState(), "22021")
	panics(t, "waits on serverEncoding", func() { pgsid.MustNewTextArray1(pgsid.Settings{}, nulls[string]("a")) })
	long := pgsid.MustNewNameArray1(arraySettings(), nulls[string](strings.Repeat("a", 70)))
	expect(t, len(long.At(1).V), 63)
	of := pgsid.MustTextArray1Of(arraySettings(), []pgsid.ArrayDimension{pgsid.NewArrayDimension(3, 1)}, nulls[string]("a"))
	expect(t, of.String(), "[3:3]={a}")
}

func TestSentArrays(t *testing.T) {
	m := arrayMap(arraySettings())
	raw := sentArray(pgtype.Int4OID, [][2]int32{{2, -2}, {2, 5}}, word(1), word(2), word(3), word(4))
	var array pgsid.Array2[int32]
	if err := m.Scan(pgtype.Int4ArrayOID, 1, raw, &array); err != nil {
		t.Fatal(err)
	}
	sent := func(oid uint32, value any) []byte {
		t.Helper()
		return answered[[]byte](t)(m.Encode(oid, 1, value, nil))
	}
	expect(t, array.DimensionCount(), 2)
	expect(t, sent(pgtype.Int4ArrayOID, array), raw)
	expect(t, sent(pgtype.Int4ArrayOID, &array), raw)
	expect(t, array.String(), "[-2:-1][5:6]={{1,2},{3,4}}")
	expect(t, sent(pgtype.Int4ArrayOID, pgsid.MustArray2Of(array.Dimensions(), nulls[int32](int32(1), int32(2), int32(3), int32(4)))), raw)
	expect(t, sent(pgtype.Int4ArrayOID, integers(nil, int32(7))), sentArray(pgtype.Int4OID, [][2]int32{{2, 1}}, nil, word(7)))
	// Another element type has its elements written anew.
	var text pgsid.Array1[string]
	if err := m.Scan(pgtype.TextArrayOID, 1, sentArray(pgtype.TextOID, [][2]int32{{1, 1}}, []byte("a")), &text); err != nil {
		t.Fatal(err)
	}
	expect(t, sent(pgtype.VarcharArrayOID, text), sentArray(pgtype.VarcharOID, [][2]int32{{1, 1}}, []byte("a")))
	var one pgsid.Array1[int32]
	err := m.PlanScan(pgtype.Int4ArrayOID, 1, &one).Scan(raw, &one)
	var dimensions *pgsid.ArrayDimensionError
	if !errors.As(err, &dimensions) || dimensions.Actual != 2 {
		t.Errorf("%v", err)
	}
	expect(t, m.PlanScan(pgtype.Int4ArrayOID, 1, &one).Scan(nil, &one).Error(), "cannot scan NULL into pgsid.Array1 of int32")
	// A nil is no value, and is not sent as NULL.
	_, err = m.Encode(pgtype.ByteaArrayOID, 1, pgsid.MustArray1FromSlice([][]byte{nil}), nil)
	if err == nil || !strings.Contains(err.Error(), "cannot be nil") {
		t.Errorf("%v", err)
	}
	expect(t, sent(pgtype.ByteaArrayOID, pgsid.MustArray1FromSlice([][]byte{{}})), sentArray(pgtype.ByteaOID, [][2]int32{{1, 1}}, []byte{}))
}

func TestArraysSentAsText(t *testing.T) {
	on := arrayMap(arraySettings())
	bare := pgtype.NewMap()
	pgsid.RegisterCodecs(bare)
	text := func(m *pgtype.Map, oid uint32, value any) string {
		t.Helper()
		return string(answered[[]byte](t)(m.Encode(oid, 0, value, nil)))
	}
	expect(t, text(on, pgtype.Int4ArrayOID, integers(int32(1), nil)), `{"1",NULL}`)
	// The simple protocol has no parameter type to plan by.
	expect(t, text(on, 0, integers(int32(1), nil)), `{"1",NULL}`)
	expect(t, text(on, 0, textsC(`a"b\`, "NULL")), `{"a\"b\\","NULL"}`)
	expect(t, text(on, pgtype.BoxArrayOID, parsed[pgsid.Box]("{(1,1),(0,0);(2,2),(0,0)}")), `{"(1,1),(0,0)";"(2,2),(0,0)"}`)
	expect(t, text(bare, pgtype.Int4ArrayOID, integers(int32(1))), `{"1"}`)
	for _, oid := range []uint32{pgtype.Int4ArrayOID, 0} {
		for _, value := range []any{integers(nil), pgsid.ArrayArgument(pgsid.Settings{}, integers(nil))} {
			m := bare
			if _, argument := value.(pgsid.Array1[int32]); !argument {
				m = on
			}
			if _, err := m.Encode(oid, 0, value, nil); err == nil || !strings.Contains(err.Error(), "arrayNulls") {
				t.Errorf("%v", err)
			}
		}
		expect(t, text(bare, oid, pgsid.ArrayArgument(arraySettings(), integers(nil))), "{NULL}")
	}
	// What the server wrote is sent again as it came, but for text that a session's settings give a form.
	for _, kept := range []string{"[0:1]={1,2}", "{ 1, 2}", "{1,bad}"} {
		var array pgsid.Array1[int32]
		if err := bare.Scan(pgtype.Int4ArrayOID, 0, []byte(kept), &array); err != nil {
			t.Fatal(err)
		}
		expect(t, text(bare, pgtype.Int4ArrayOID, array), kept)
		expect(t, text(bare, 0, array), kept)
	}
	for kept, holds := range map[string]bool{`{a,NULL}`: true, `{{NULL}}`: true, `{"NULL"}`: false, `{NULLS,"a\",NULL"}`: false} {
		var array pgsid.Array2[string]
		if !strings.HasPrefix(kept, "{{") {
			kept = "{" + kept + "}"
		}
		if err := bare.Scan(pgtype.TextArrayOID, 0, []byte(kept), &array); err != nil {
			t.Fatal(err)
		}
		_, err := bare.Encode(pgtype.TextArrayOID, 0, array, nil)
		expect(t, err != nil, holds)
		expect(t, text(on, pgtype.TextArrayOID, array), kept)
	}
	var dates pgsid.Array1[pgsid.Date]
	if err := bare.Scan(pgtype.DateArrayOID, 0, []byte("{2024-02-29}"), &dates); err != nil {
		t.Fatal(err)
	}
	expect(t, text(bare, pgtype.DateArrayOID, dates), `{"2024-02-29"}`)
	if err := bare.Scan(pgtype.DateArrayOID, 0, []byte("{29/02/2024}"), &dates); err == nil {
		t.Error("a date of another style was read")
	}
}

func TestArraysOfTypesWithATextAlone(t *testing.T) {
	m := arrayMap(arraySettings())
	acl := pgsid.ACLItemFromText(arraySettings(), "a=r/b")
	_, err := m.Encode(pgtype.ACLItemArrayOID, 1, pgsid.MustArray1FromSlice([]pgsid.ACLItem{acl}), nil)
	if err == nil || !strings.Contains(err.Error(), "aclitem has no binary form") {
		t.Errorf("%v", err)
	}
	expect(t, m.FormatCodeForOID(pgtype.ACLItemArrayOID), int16(0))
	expect(t, m.FormatCodeForOID(pgtype.Int4ArrayOID), int16(1))
	// COPY sends a string of another type in that type's own form, and the bounds with it.
	numbers := pgsid.MustTextArray1Of(arraySettings(), []pgsid.ArrayDimension{pgsid.NewArrayDimension(0, 1)}, nulls[string]("7"))
	expect(t, answered[[]byte](t)(m.Encode(pgtype.Int4ArrayOID, 1, numbers, nil)), sentArray(pgtype.Int4OID, [][2]int32{{1, 0}}, word(7)))
}

func TestMalformedArrays(t *testing.T) {
	m := arrayMap(arraySettings())
	raw := sentArray(pgtype.Int4OID, [][2]int32{{1, 1}}, word(1))
	copy(raw[20:], word(9))
	var array pgsid.Array1[int32]
	if err := m.Scan(pgtype.Int4ArrayOID, 1, raw, &array); err != nil {
		t.Fatal(err)
	}
	expect(t, answered[[]byte](t)(m.Encode(pgtype.Int4ArrayOID, 1, array, nil)), raw)
	for range 2 {
		panics(t, "pgsid: the server sent a malformed int4[]: an element is cut short", func() { array.List() })
	}
	panics(t, "malformed int4[]", func() { _, _ = array.Equal(array) })
	// A length that no bytes stand behind allocates nothing.
	var huge pgsid.Array2[int32]
	if err := m.Scan(pgtype.Int4ArrayOID, 1, sentArray(pgtype.Int4OID, [][2]int32{{math.MaxInt32, 1}, {math.MaxInt32, 1}}), &huge); err != nil {
		t.Fatal(err)
	}
	panics(t, "fewer elements", func() { huge.Dimensions() })
	if err := m.Scan(pgtype.Int4ArrayOID, 1, raw[:8], &array); err == nil {
		t.Error("a header cut short was read")
	}
	if err := m.Scan(pgtype.Int4ArrayOID, 0, []byte("1"), &array); err == nil {
		t.Error("a text that is no array was read")
	}
}

func TestWhatAReadArrayCarries(t *testing.T) {
	m := arrayMap(orderedSettings())
	raw := sentArray(pgtype.TextOID, [][2]int32{{1, 1}}, []byte("a"))
	read := func(target any, oid uint32, raw []byte) {
		t.Helper()
		if err := m.Scan(oid, 1, raw, target); err != nil {
			t.Fatal(err)
		}
	}
	var computed pgsid.Array1[string]
	read(&computed, pgtype.TextArrayOID, raw)
	panics(t, "collation of an array the server sent is not known", func() { _, _ = computed.Equal(computed) })
	var whole pgsid.Null[pgsid.Array1[string]]
	read(pgsid.ArrayTarget(&whole, pgsid.ArrayColumn{Collation: pgsid.CollationDefault()}), pgtype.TextArrayOID, raw)
	expect(t, answered[bool](t)(whole.V.Equal(textsC("a"))), true)
	expect(t, answered[int](t)(whole.V.Compare(whole.V)), 0)
	// The elements read later have what the map had.
	latin := orderedSettings()
	latin.ServerEncoding = given(pgsid.ServerEncodingLATIN1)
	var documents pgsid.Array1[pgsid.JSONB[any]]
	read(&documents, pgtype.JSONBArrayOID, sentArray(pgtype.JSONBOID, [][2]int32{{1, 1}}, []byte("\x01{\"a\": 1}")))
	other, err := pgsid.ParseJSONB[any](latin, `{"a": 1}`)
	expect(t, err, nil)
	panics(t, "two server encodings", func() { documents.At(1).V.Equal(other) })
	// A domain over bpchar is compared as a bpchar is, and a string that holds another type is not.
	bpchar, _ := m.TypeForOID(pgtype.BPCharOID)
	numeric, _ := m.TypeForOID(pgtype.NumericOID)
	for _, item := range []struct {
		element *pgtype.Type
		base    uint32
	}{{&pgtype.Type{Name: "padded", OID: 90000, Codec: bpchar.Codec}, pgtype.BPCharOID}, {&pgtype.Type{Name: "amount", OID: 90002, Codec: numeric.Codec}, pgtype.NumericOID}} {
		m.RegisterType(item.element)
		m.RegisterType(&pgtype.Type{Name: "_" + item.element.Name, OID: item.element.OID + 1, Codec: pgsid.ArrayCodec(m, item.element, item.base, ",")})
	}
	padded := func(text string) (array pgsid.Array1[string]) {
		read(pgsid.ArrayTarget(&array, pgsid.ArrayColumn{Collation: pgsid.CollationC()}), 90001, sentArray(90000, [][2]int32{{1, 1}}, []byte(text)))
		return array
	}
	expect(t, answered[bool](t)(padded("a ").Equal(padded("a"))), true)
	var amounts pgsid.Array1[string]
	if err := m.Scan(90003, 0, []byte("{1.0}"), pgsid.ArrayTarget(&amounts, pgsid.ArrayColumn{Collation: pgsid.CollationC()})); err != nil {
		t.Fatal(err)
	}
	expect(t, amounts.At(1), given("1.0"))
	panics(t, "values of another type", func() { _, _ = amounts.Equal(amounts) })
}

func TestArraysOfAProjectsTypes(t *testing.T) {
	expect(t, answered[int](t)(parsed[mood]("{happy}").Compare(parsed[mood]("{sad,happy}"))), 1)
	expect(t, answered[bool](t)(parsed[mood]("{sad,NULL}").Equal(pgsid.MustNewArray1(nulls[mood](sad, nil)))), true)
	_, err := pgsid.ParseArray1[mood](arraySettings(), "{glad}")
	systemRefusal(t, err, `invalid input value for enum mood: "glad" (SQLSTATE 22P02)`)
	_, err = pgsid.NewArray1WithSettings(arraySettings(), nulls[domainText](nil))
	systemRefusal(t, err, "domain tag does not allow null values (SQLSTATE 23502)")
	_, err = pgsid.ParseArray1[domainText](arraySettings(), "{NULL}")
	systemRefusal(t, err, "domain tag does not allow null values (SQLSTATE 23502)")
	// Its own collation is one with an order here, which the settings do not have the default's of.
	tag := func(value string) pgsid.Array1[domainText] {
		return pgsid.MustNewArray1WithSettings(arraySettings(), nulls[domainText](newDomainText(value)))
	}
	expect(t, answered[int](t)(tag("a").Compare(tag("b"))), -1)
	counts := pgsid.MustArray1FromSlice([]domainCount{newDomainCount(1), newDomainCount(2)})
	expect(t, counts.String(), "{1,2}")
	expect(t, answered[bool](t)(counts.Equal(parsed[domainCount]("{1,2}"))), true)
	nested := pgsid.MustArray1FromSlice([]pgsid.Array1[int32]{integers(int32(1), nil)})
	expect(t, nested.String(), `{"{1,NULL}"}`)
	expect(t, answered[bool](t)(nested.Equal(nested)), true)
	composites := pgsid.MustArray1FromSlice([]labelled{newLabelled(given("a b"), given(textsC("x", nil))), {}})
	expect(t, composites.String(), `{"(\"a b\",\"{x,NULL}\")","(,)"}`)
	expect(t, composites.IsIdentical(composites), true)
}

func TestArraysOfSeveralNumbersOfDimensions(t *testing.T) {
	m := arrayMap(arraySettings())
	column := pgsid.ArrayColumn{Query: "Q", Column: "c", Setting: "the mapping"}
	read := func(dimensions ...[2]int32) (choice pgsid.Array1Or2[int32], err error) {
		var elements [][]byte
		if len(dimensions) > 0 {
			elements = [][]byte{word(1)}
		}
		raw := sentArray(pgtype.Int4OID, dimensions, elements...)
		target := pgsid.ArrayChoiceTarget[pgsid.Array1Or2[int32]](&choice, column, pgsid.Array1[int32]{}, pgsid.Array2[int32]{})
		err = m.PlanScan(pgtype.Int4ArrayOID, 1, target).Scan(raw, target)
		return choice, err
	}
	empty, err := read()
	expect(t, err, nil)
	_, one := empty.(pgsid.Array1[int32])
	expect(t, one, true)
	two, err := read([2]int32{1, 1}, [2]int32{1, 0})
	expect(t, err, nil)
	expect(t, two.String(), "[1:1][0:0]={{1}}")
	_, isTwo := two.(pgsid.Array2[int32])
	expect(t, isTwo, true)
	_, err = read([2]int32{1, 1}, [2]int32{1, 1}, [2]int32{1, 1})
	systemRefusal(t, err, "Q.c: the server returned an array of 3 dimensions where the mapping allows 1 or 2")
	var nullable pgsid.Null[pgsid.Array1Or2[int32]]
	target := pgsid.ArrayChoiceTarget[pgsid.Array1Or2[int32]](&nullable, column, pgsid.Array1[int32]{}, pgsid.Array2[int32]{})
	plan := m.PlanScan(pgtype.Int4ArrayOID, 1, target)
	expect(t, plan.Scan(sentArray(pgtype.Int4OID, [][2]int32{{1, 1}}, word(5)), target), nil)
	expect(t, nullable.Valid, true)
	expect(t, nullable.V.String(), "{5}")
	expect(t, plan.Scan(nil, target), nil)
	expect(t, nullable.Valid, false)
	if _, err := m.Encode(pgtype.Int4ArrayOID, 1, pgsid.ArrayArgument(arraySettings(), nil), nil); err == nil {
		t.Error("a choice of no array was sent")
	}
}

func TestTheFormOfAnArray(t *testing.T) {
	array := integers(int32(1))
	built := 0
	form := func(settings pgsid.Settings) {
		pgsid.ArrayForm(array, "maker", settings, func() (checkruntime.ArrayValue, bool) {
			built++
			return checkruntime.ArrayValue{}, true
		})
	}
	form(arraySettings())
	form(arraySettings())
	expect(t, built, 1)
	form(orderedSettings())
	expect(t, built, 2)
	dimensions, cells, ok := pgsid.ArrayCells(array)
	expect(t, []any{len(dimensions), cells[0], ok}, []any{1, any(given(int32(1))), true})
}

// Arrays are read by several goroutines at once, while the connection they came through reads others and is
// given its settings.
func TestArraysReadByManyGoroutines(t *testing.T) {
	m := arrayMap(orderedSettings())
	pair := &pgtype.Type{Name: "labelled", OID: 90010}
	text, _ := m.TypeForOID(pgtype.TextOID)
	texts, _ := m.TypeForOID(pgtype.TextArrayOID)
	pair.Codec = pgsid.CompositeCodec(m, "public", "labelled", []pgtype.CompositeCodecField{{Name: "name", Type: text}, {Name: "tags", Type: texts}})
	m.RegisterType(pair)
	m.RegisterType(&pgtype.Type{Name: "_labelled", OID: 90011, Codec: pgsid.ArrayCodec(m, pair, pair.OID, ",")})
	m.TryWrapScanPlanFuncs = append([]pgtype.TryWrapScanPlanFunc{scanNull}, m.TryWrapScanPlanFuncs...)
	tags := sentArray(pgtype.TextOID, [][2]int32{{1, 1}}, []byte("x"))
	row := append(word(2), word(pgtype.TextOID)...)
	row = append(append(row, word(1)...), 'a')
	row = append(append(append(row, word(pgtype.TextArrayOID)...), word(uint32(len(tags)))...), tags...)
	document := []byte("\x01{\"a\": 1}")
	// A codec that keeps what it reads.
	moods := &pgtype.Type{Name: "mood", OID: 90020, Codec: &pgtype.EnumCodec{}}
	m.RegisterType(moods)
	m.RegisterType(&pgtype.Type{Name: "_mood", OID: 90021, Codec: pgsid.ArrayCodec(m, moods, moods.OID, ",")})
	var all sync.WaitGroup
	// The first reads of all of them are at once.
	begin := make(chan struct{})
	for range 40 {
		var composites pgsid.Array1[labelled]
		var documents pgsid.Array1[pgsid.JSONB[any]]
		if err := m.Scan(90011, 1, sentArray(90010, [][2]int32{{1, 1}}, row), &composites); err != nil {
			t.Fatal(err)
		}
		if err := m.Scan(pgtype.JSONBArrayOID, 1, sentArray(pgtype.JSONBOID, [][2]int32{{2, 1}}, document, document), &documents); err != nil {
			t.Fatal(err)
		}
		var feelings pgsid.Array1[domainText]
		if err := m.Scan(90021, 1, sentArray(90020, [][2]int32{{1, 1}}, []byte("sad")), &feelings); err != nil {
			t.Fatal(err)
		}
		pgsid.RegisterSettings(m, orderedSettings())
		for range 4 {
			all.Go(func() {
				<-begin
				tags := pgsid.CompositeField[pgsid.Array1[string]](composites.At(1).V.labelled_held, 1).V
				if order, err := tags.Compare(tags); order != 0 || err != nil || tags.String() != "{x}" {
					t.Error(order, err, tags)
				}
				if feelings.At(1).V != newDomainText("sad") {
					t.Error(feelings)
				}
				if !documents.At(1).V.Equal(documents.At(2).V) {
					t.Error("the documents differ")
				}
				pgsid.ArrayForm(documents, "maker", arraySettings(), func() (checkruntime.ArrayValue, bool) { return checkruntime.ArrayValue{}, true })
			})
		}
	}
	close(begin)
	for range 40 {
		var more pgsid.Array1[int32]
		if err := m.Scan(pgtype.Int4ArrayOID, 1, sentArray(pgtype.Int4OID, [][2]int32{{1, 1}}, word(1)), &more); err != nil {
			t.Fatal(err)
		}
		pgsid.RegisterSettings(m, orderedSettings())
	}
	all.Wait()
}

type nullScan struct{ next pgtype.ScanPlan }

func (p *nullScan) SetNext(next pgtype.ScanPlan) { p.next = next }
func (p *nullScan) Scan(raw []byte, target any) error {
	wrapper := target.(interface {
		SQLTarget() any
		SetSQLValid(bool)
	})
	wrapper.SetSQLValid(raw != nil)
	if raw == nil {
		return nil
	}
	return p.next.Scan(raw, wrapper.SQLTarget())
}
func scanNull(target any) (pgtype.WrappedScanPlanNextSetter, any, bool) {
	wrapper, ok := target.(interface {
		SQLTarget() any
		SetSQLValid(bool)
	})
	if !ok {
		return nil, nil, false
	}
	return &nullScan{}, wrapper.SQLTarget(), true
}

// Every array type a map has is given the codec, and registering again changes nothing.
func TestEveryArrayTypeHasTheCodec(t *testing.T) {
	m := arrayMap(arraySettings())
	pgsid.RegisterCodecs(m)
	for oid := uint32(1); oid < 10000; oid++ {
		known, ok := m.TypeForOID(oid)
		if !ok {
			continue
		}
		if _, plain := known.Codec.(*pgtype.ArrayCodec); plain {
			t.Errorf("%s has the codec of pgx", known.Name)
		}
	}
	before, _ := m.TypeForOID(pgtype.TextArrayOID)
	pgsid.RegisterCodecs(m)
	pgsid.RegisterSettings(m, arraySettings())
	after, _ := m.TypeForOID(pgtype.TextArrayOID)
	expect(t, before == after, true)
}

// The elements are read and written by the codecs this package gives the map, not by those of pgx the
// array types were made with: the scale of a zero numeric tells them apart.
func TestElementsHaveTheCodecsOfTheMap(t *testing.T) {
	m := arrayMap(arraySettings())
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent, err := m.Encode(pgtype.NumericArrayOID, format, pgsid.MustParseArray1[pgsid.Numeric](arraySettings(), "{0.00,NULL,NaN}"), nil)
		if err != nil {
			t.Fatal(err)
		}
		var read pgsid.Array1[pgsid.Numeric]
		if err := m.Scan(pgtype.NumericArrayOID, format, sent, &read); err != nil {
			t.Fatal(err)
		}
		expect(t, read.String(), "{0.00,NULL,NaN}")
	}
}

// Nothing done to a list an array was made of, or to one it gave, changes the array.
func TestAnArrayOwnsItsElements(t *testing.T) {
	m := arrayMap(arraySettings())
	given := [][]byte{{1}, {2}}
	made := pgsid.MustArray1FromSlice(given)
	sent, err := m.Encode(pgtype.ByteaArrayOID, 1, made, nil)
	if err != nil {
		t.Fatal(err)
	}
	var read pgsid.Array1[[]byte]
	if err := m.Scan(pgtype.ByteaArrayOID, 1, sent, &read); err != nil {
		t.Fatal(err)
	}
	given[0][0] = 9
	for _, array := range []pgsid.Array1[[]byte]{made, read} {
		array.List()[0].V[0] = 9
		array.At(1).V[0] = 9
		expect(t, array.String(), `{"\\x01","\\x02"}`)
	}
}
