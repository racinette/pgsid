import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  compositeAnswers,
  compositeFixture,
  compositeTexts,
  orderedComposites,
} from '../support/composite-cases.js'
import { writeGoModule } from '../support/go-module.js'

// Composites of a project's types and the row types of its relations, held against the server's: what each
// refuses and stores, how it orders two, and what a query gives back of one it sent.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_go_composites_${process.pid}_${encoding.toLowerCase()}`
const urlOf = (encoding?: Encoding): string => {
  const url = new URL(serverUrl!)
  if (encoding) url.pathname = `/${database(encoding)}`
  return url.href
}

const names = Object.keys(compositeTexts)
const plain = (type: string): string => type.slice(4)
const goType = (type: string): string =>
  type === 'app.tbl' ? 'TblRowType' : `${plain(type)[0]!.toUpperCase()}${plain(type).slice(1)}`
// The types whose text is read under no setting.
const settled = new Set(['app.amt', 'app.geo', 'app.odd', 'app.times'])
const numbered = (count: number, item: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => item(index))
const wide = numbered(200, (index) => `f${index} ${index % 2 ? 'int4' : 'varchar(3)'}`).join(', ')
const schema = `${compositeFixture}CREATE TYPE app.words AS (
  "new" int4, "parse" int4, "new_value" int4, "string" int4, "eq" int4, "marshal_text" int4, "type" int4,
  "self" int4, "held" int4, "settings" text, "key" int4, "pgsid" int4, "is_identical" int4, "composite_type" int4
);
-- Names that generated ones would have.
CREATE TYPE app.amt_key AS (n int4);
CREATE TYPE app.new_amt AS (n int4);
CREATE TYPE app.wide_table_row_type AS (n int4);
CREATE DOMAIN app.inner_text AS varchar(3) CHECK (VALUE <> 'no');
CREATE DOMAIN app.outer_text AS app.inner_text NOT NULL;
CREATE DOMAIN app.home AS app.address CHECK ((VALUE).street <> 'no');
CREATE TYPE app.deep AS (t app.outer_text, h app.home, l app.m[]);
CREATE TYPE app.address_range AS RANGE (subtype = app.address);
CREATE TYPE app.grants AS (n int4, a aclitem);
CREATE TYPE app.named AS (n name[]);
CREATE TYPE app.wide AS (${wide});
CREATE TABLE app.wide_table (${wide});
CREATE TABLE app.held (
  id integer PRIMARY KEY, ${names.map((name) => `${plain(name)} ${name}`).join(', ')},
  addresses app.address[], places app.place[], amts app.amt_range, rows app.tbl[], deep app.deep,
  wide app.wide, words app.words
);
CREATE TABLE app.checked (
  addr app.address CHECK ((addr).street <> 'bad'),
  m app.m CHECK ((m).n < 1.01),
  c app.c CHECK ((c).a > 0),
  place app.place CHECK (((place).addr).city IS DISTINCT FROM 'no' AND (place).tags[1] <> 'x'),
  amts app.amt_range CHECK (amts @> ROW(1, 1)::app.amt),
  words app.words CHECK ((words).new > (words).parse AND (words).type > 0 AND (words).settings <> 'no'),
  label app.label CHECK ((label).street < 'b')
);
`
const columns = [
  ...names.map(plain),
  'addresses',
  'places',
  'amts',
  'rows',
  'deep',
  'wide',
  'words',
]
const queries = `-- name: InsertHeld :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
-- name: WholeRow :one
SELECT t FROM app.tbl t WHERE a = @a;
-- name: Differ :one
SELECT @a::app.address IS DISTINCT FROM @b::app.address AS differs, @a::app.address AS a, @b::app.address AS b;
`

const cell = (name: string): string => `${name[0]!.toUpperCase()}${name.slice(1)}`
const everyPlace = Math.max(...Object.values(compositeTexts).map((texts) => texts.length))
const goTest = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	"example.com/composites/generated/db/app"
	support "example.com/composites/generated/queries/pgsid/pgx"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

type answered struct{ Text, Refused, Message *string }
type cases struct {
	Name   string
	Texts  []string
	Stored []answered
	Order  [][]int
}

func connect(t *testing.T, database string) (*pgx.Conn, pgsid.Settings) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_COMPOSITES_"+strings.ToUpper(database)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if _, err := conn.Exec(ctx, "SET client_encoding = 'UTF8'"); err != nil {
		t.Fatal(err)
	}
	if err := support.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{ArrayNulls: given(pgsid.ArrayNulls(true))})
	if err != nil {
		t.Fatal(err)
	}
	return conn, connection.Settings()
}
func given[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func null[T any]() pgsid.Null[T]         { return pgsid.Null[T]{} }
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func refused(t *testing.T, err error, code, message string) {
	t.Helper()
	var failure *pgsid.SQLError
	if !errors.As(err, &failure) || failure.SQLState() != code || message != "" && failure.Message() != message {
		t.Errorf("%v is not %s %s", err, code, message)
	}
}
func same[T comparable](t *testing.T, got, wants T) {
	t.Helper()
	if got != wants {
		t.Errorf("%v is not %v", got, wants)
	}
}
func panicked(t *testing.T, call func()) (message string) {
	t.Helper()
	defer func() {
		cause := recover()
		if cause == nil {
			t.Error("the call did not panic")
		}
		message = fmt.Sprint(cause)
	}()
	call()
	return ""
}
func n(text string) pgsid.Null[pgsid.Numeric] { return given(pgsid.MustParseNumeric(text)) }

// The server prints no declaration of a document that is held with one.
func declared(text string) bool { return strings.Contains(text, "<?xml") }

type composite[C any] struct {
	parse            func(settings pgsid.Settings, text string) (C, error)
	text             func(value C) string
	identical, equal func(left, right C) bool
	key              func(value C) string
	compare          func(left, right C) int
}

func holds[C any](t *testing.T, conn *pgx.Conn, settings pgsid.Settings, kind composite[C], given cases) {
	ctx := context.Background()
	var values [][2]C
	for index, text := range given.Texts {
		shown := given.Name + " " + text
		value, err := kind.parse(settings, text)
		if stored := given.Stored[index]; stored.Refused != nil {
			refused(t, err, *stored.Refused, *stored.Message)
			if err == nil {
				t.Errorf("%s is not refused", shown)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: %v", shown, err)
		}
		// The server stores of the value what it stores of the text given, and gives the value back, in either
		// format.
		select_ := fmt.Sprintf("SELECT $1::%[1]s, $1::%[1]s::text, $2::text::%[1]s", given.Name)
		var last C
		for _, mode := range [][]any{{}, {pgx.QueryResultFormats{pgx.TextFormatCode}}, {pgx.QueryExecModeSimpleProtocol}} {
			var back, read C
			var held string
			if err := conn.QueryRow(ctx, select_, append(mode, value, text)...).Scan(&back, &held, &read); err != nil {
				t.Fatalf("%s: %v", shown, err)
			}
			same(t, held, *given.Stored[index].Text)
			for _, back := range []C{back, read} {
				if kind.identical(back, value) == declared(text) || !declared(text) && kind.text(back) != kind.text(value) {
					t.Errorf("%s: %s", shown, kind.text(back))
				}
			}
			last = back
		}
		if again, err := kind.parse(settings, kind.text(value)); err != nil || kind.identical(again, value) == declared(text) {
			t.Errorf("%s: %s, %v", shown, kind.text(value), err)
		}
		values = append(values, [2]C{value, last})
	}
	if len(values) == 0 {
		t.Errorf("%s has no values", given.Name)
	}
	for left, orders := range given.Order {
		for right, order := range orders {
			// One read from a row compares as one made here does.
			for _, pair := range [][2]C{{values[left][0], values[right][0]}, {values[left][0], values[right][1]}, {values[left][1], values[right][1]}} {
				if kind.compare(pair[0], pair[1]) != order || kind.equal(pair[0], pair[1]) != (order == 0) || (kind.key(pair[0]) == kind.key(pair[1])) != (order == 0) {
					t.Errorf("%s: %s and %s are not %d", given.Name, kind.text(pair[0]), kind.text(pair[1]), order)
				}
			}
		}
	}
}

func casesOf(t *testing.T, database string) (all []cases) {
	raw, err := os.ReadFile("../../../" + database + ".json")
	if err == nil {
		err = json.Unmarshal(raw, &all)
	}
	if err != nil {
		t.Fatal(err)
	}
	return all
}

func TestOrdersWhatTheServerDoes(t *testing.T) {
	for _, database := range []string{"utf8", "latin1", "sql_ascii"} {
		conn, settings := connect(t, database)
		if _, err := conn.Exec(context.Background(), "SET TimeZone = 'UTC'"); err != nil {
			t.Fatal(err)
		}
		for _, given := range casesOf(t, database) {
			switch given.Name {
${names
  .map((name) => {
    const type = goType(name)
    const parse = settled.has(name)
      ? `func(_ pgsid.Settings, text string) (app.${type}, error) { return app.Parse${type}(text) }`
      : `app.Parse${type}`
    const operators = orderedComposites.includes(name)
      ? `, app.${type}Equal, app.${type}Key${name === 'app.amt' ? '_' : ''}, app.${type}Compare`
      : ', nil, nil, nil'
    return `			case "${name}":
				holds(t, conn, settings, composite[app.${type}]{${parse}, app.${type}String, app.${type}IsIdentical${operators}}, given)`
  })
  .join('\n')}
			default:
				t.Errorf("no type is given for %s", given.Name)
			}
		}
	}
}

func under(encoding pgsid.ServerEncoding) pgsid.Settings {
	return pgsid.Settings{ServerEncoding: given(encoding), DefaultCollation: given(pgsid.DefaultCollationC)}
}

func texts(settings pgsid.Settings, words ...string) pgsid.Null[pgsid.Array1[string]] {
	elements := make([]pgsid.Null[string], len(words))
	for index, word := range words {
		elements[index] = given(word)
	}
	return given(must(pgsid.NewTextArray1(settings, elements)))
}

func TestMakesAValueTheServerWouldHold(t *testing.T) {
	utf8 := under(pgsid.ServerEncodingUTF8)
	address := must(app.NewAddress(utf8, app.AddressFields{Street: given("1 Main St")}))
	same(t, address.Street(), given("1 Main St"))
	same(t, address.City(), null[string]())
	same(t, fmt.Sprint(address), "(\\"1 Main St\\",)")
	same(t, string(must(json.Marshal([]any{address}))), "[\\"(\\\\\\"1 Main St\\\\\\",)\\"]")
	if message := panicked(t, func() { _, _ = app.NewAddress(pgsid.Settings{}, app.AddressFields{Street: given("a")}) }); !strings.Contains(message, "serverEncoding") {
		t.Error(message)
	}

	// A modifier refuses, rounds and cuts, in arrays too.
	const long = "value too long for type character varying(3)"
	_, err := app.NewM(utf8, app.MFields{S: given("abcd")})
	refused(t, err, "22001", long)
	_, err = app.NewM(utf8, app.MFields{N: n("1000")})
	refused(t, err, "22003", "numeric field overflow")
	same(t, must(app.NewM(utf8, app.MFields{S: given("abc  "), N: n("1.005")})).String(), "(abc,1.01)")
	mods := func(v pgsid.Null[pgsid.Array1[string]], numbers pgsid.Null[pgsid.Array1[pgsid.Numeric]], b pgsid.Null[pgsid.Bit], c pgsid.Null[string]) (app.Mods, error) {
		return app.NewMods(utf8, app.ModsFields{V: v, N: numbers, B: b, C: c})
	}
	noNumbers, noBits := null[pgsid.Array1[pgsid.Numeric]](), null[pgsid.Bit]()
	numbers := given(must(pgsid.NewArray1([]pgsid.Null[pgsid.Numeric]{n("1.005"), {}})))
	held := must(mods(texts(utf8, "ab"), numbers, given(pgsid.MustParseBit("101")), given("a")))
	same(t, held.N().V.String(), "{1.01,NULL}")
	same(t, held.C(), given("a  "))
	_, err = mods(texts(utf8, "abcd"), noNumbers, noBits, null[string]())
	refused(t, err, "22001", long)
	_, err = mods(null[pgsid.Array1[string]](), noNumbers, given(pgsid.MustParseBit("10")), null[string]())
	refused(t, err, "22026", "")

	// NOT NULL and CHECK of a field's domain, by the domain's own name, base domains first.
	_, err = app.NewC(utf8, app.CFields{B: given(app.MustNewDck(pgsid.MustParseNumeric("2")))})
	refused(t, err, "23502", "domain app.dnn does not allow null values")
	_, err = app.NewC(utf8, app.CFields{A: given(app.NewDnn(1))})
	refused(t, err, "23514", "")
	// The domain's own modifier rounds the value before its CHECK sees it.
	_, err = app.NewDck(pgsid.MustParseNumeric("1.004"))
	refused(t, err, "23514", "")
	// A present value of a domain is one its constructor or the server made, and is checked no more.
	same(t, must(app.NewC(utf8, app.CFields{A: given(app.NewDnn(1)), B: given(pgsidtest.Sent[app.Dck](pgtype.NumericOID, "1.00"))})).String(), "(1,1.00)")
	same(t, must(app.NewC(utf8, app.CFields{A: given(app.NewDnn(1)), B: given(app.MustNewDck(pgsid.MustParseNumeric("1.005")))})).String(), "(1,1.01)")
	deep := func(word pgsid.Null[app.OuterText]) (app.Deep, error) {
		return app.NewDeep(utf8, app.DeepFields{T: word})
	}
	_, err = deep(null[app.OuterText]())
	refused(t, err, "23502", "domain app.outer_text does not allow null values")
	_, err = app.NewOuterText(utf8, "abcd")
	refused(t, err, "22001", long)
	same(t, must(deep(given(pgsidtest.SentText[app.OuterText]("abcd")))).String(), "(abcd,,)")
	_, err = app.ParseDeep(utf8, "(no,,)")
	refused(t, err, "23514", "")
	_, err = pgsid.ParseArray1[app.OuterText](utf8, "{abcd}")
	refused(t, err, "22001", long)

	// The zero value of a type is of NULL fields, and refused where one of them is.
	same(t, app.Address{}.String(), "(,)")
	same(t, app.AddressIsIdentical(app.Address{}, must(app.NewAddress(utf8, app.AddressFields{}))), true)
	_, err = pgsid.NewArray1([]pgsid.Null[app.C]{given(app.C{})})
	refused(t, err, "23502", "domain app.dnn does not allow null values")

	// A row type has the relation's modifiers and none of its constraints.
	same(t, must(app.NewTblRowType(utf8, app.TblRowTypeFields{})).String(), "(,)")
	same(t, must(app.NewTblRowType(utf8, app.TblRowTypeFields{A: given[int32](-5), S: given("abc")})).String(), "(-5,abc)")
	_, err = app.NewTblRowType(utf8, app.TblRowTypeFields{A: given[int32](1), S: given("abcd")})
	refused(t, err, "22001", long)

	// A width is of the server's characters, which are bytes in SQL_ASCII, and a text of its encoding.
	_, err = app.NewAddress(under(pgsid.ServerEncodingLATIN1), app.AddressFields{Street: given("€")})
	refused(t, err, "22P05", "")
	ascii := under(pgsid.ServerEncodingSQLASCII)
	same(t, must(app.NewM(ascii, app.MFields{S: given("éa")})).S(), given("éa"))
	_, err = app.NewM(ascii, app.MFields{S: given("éé")})
	refused(t, err, "22001", long)

	// An array of text is no array of names until the field cuts its elements, by the settings.
	limited := under(pgsid.ServerEncodingUTF8)
	limited.MaxIdentifierBytes = given(must(pgsid.NewMaxIdentifierBytes(63)))
	same(t, must(app.NewNamed(limited, app.NamedFields{N: texts(utf8, strings.Repeat("é", 40))})).String(), "({"+strings.Repeat("é", 31)+"})")

	// What a slice or an array an accessor gave is changed to is not the composite's.
	raw := app.NewRaw(app.RawFields{B: given([]byte{1})})
	raw.B().V[0] = 2
	same(t, raw.B().V[0], 1)
	geo := func(x float64) app.Geo { return app.NewGeo(app.GeoFields{P: given(pgsid.NewPoint(x, 0)), N: given[int32](1)}) }
	same(t, app.GeoIsIdentical(geo(1), geo(1)) && !app.GeoIsIdentical(geo(1), geo(2)), true)
}

func TestNamesFieldsAsTheTypeDoes(t *testing.T) {
	settings := under(pgsid.ServerEncodingUTF8)
	i := given[int32]
	of := func(last int32) app.Words {
		return must(app.NewWords(settings, app.WordsFields{New: i(1), Parse: i(2), NewValue: i(3), String: i(4), Eq: i(5), MarshalText: i(6), TypeValue: i(7), Self: i(8), Held: i(9), Settings: given("ten"), Key: i(11), Pgsid: i(12), IsIdentical: i(13), CompositeType: i(last)}))
	}
	words := of(14)
	// An accessor has its field's name, whatever the value has of its own, which the type's functions keep.
	numbers := []pgsid.Null[int32]{words.New(), words.Parse(), words.NewValue(), words.String(), words.Eq(), words.MarshalText(), words.TypeValue(), words.Self(), words.Held(), words.Key(), words.Pgsid(), words.IsIdentical(), words.CompositeType()}
	for index, wants := range []int32{1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14} {
		same(t, numbers[index], i(wants))
	}
	same(t, words.Settings(), given("ten"))
	const text = "(1,2,3,4,5,6,7,8,9,ten,11,12,13,14)"
	same(t, app.WordsString(words), text)
	again := must(app.ParseWords(settings, text))
	same(t, app.WordsEqual(words, again) && app.WordsIsIdentical(words, again) && app.WordsKey(words) == app.WordsKey(again), true)
	same(t, !app.WordsEqual(words, of(15)) && app.WordsCompare(words, of(15)) == -1, true)
	odd := must(app.ParseOdd("(1,2,3,4,5,6,7,8,9,10,11)"))
	for index, field := range []pgsid.Null[int32]{odd.Proto(), odd.ToString(), odd.AB(), odd.QUoTe(), odd.N2(), odd.N1()} {
		same(t, field, i([]int32{2, 3, 5, 6, 7, 8}[index]))
	}
	// A type of the project keeps the name it has.
	same(t, app.NewAmtKey(app.AmtKeyFields{N: i(1)}).String()+app.NewNewAmt(app.NewAmtFields{N: i(1)}).String()+app.NewAmt_(app.AmtFields{N: n("1")}).String()+app.NewWideTableRowType(app.WideTableRowTypeFields{N: i(1)}).String()+app.WideTableRowType_{}.String()[:2], "(1)(1)(1,)(1)(,")
}

func TestComparesUnderTheCollationsItsFieldsHave(t *testing.T) {
	settings := under(pgsid.ServerEncodingUTF8)
	unknown := pgsid.Settings{ServerEncoding: settings.ServerEncoding}
	of := func(street string, settings pgsid.Settings) app.Address {
		return must(app.NewAddress(settings, app.AddressFields{Street: given(street)}))
	}
	same(t, app.AddressEqual(of("a", unknown), of("B", unknown)), false)
	if message := panicked(t, func() { app.AddressCompare(of("a", unknown), of("B", unknown)) }); !strings.Contains(message, "(waits on defaultCollation)") {
		t.Error(message)
	}
	same(t, app.AddressCompare(of("a", settings), of("B", settings)), 1)
	// A field of a collation of its own needs no setting, nor does an array of text in one.
	colls := func(a string, b pgsid.Null[pgsid.Array1[string]]) app.Colls {
		return must(app.NewColls(unknown, app.CollsFields{A: given(a), B: b}))
	}
	none := null[pgsid.Array1[string]]()
	same(t, app.CollsCompare(colls("a", none), colls("B", none)), 1)
	same(t, app.CollsCompare(colls("a", texts(unknown, "a")), colls("a", texts(unknown, "B"))), 1)
	if message := panicked(t, func() { app.AddressEqual(of("a", under(pgsid.ServerEncodingLATIN1)), of("a", settings)) }); !strings.Contains(message, "encoding") {
		t.Error(message)
	}
}

func taken[C any](t *testing.T, all []cases, name string, parse func(text string) (C, error)) (values []pgsid.Null[C]) {
	for _, given := range all {
		if given.Name != name {
			continue
		}
		for index, text := range given.Texts {
			if given.Stored[index].Refused == nil && !declared(text) {
				values = append(values, pgsid.Null[C]{V: must(parse(text)), Valid: true})
			}
		}
	}
	return values
}
func at[C any](values []pgsid.Null[C], index int) pgsid.Null[C] {
	if index < len(values) {
		return values[index]
	}
	return pgsid.Null[C]{}
}
func back[C any](t *testing.T, name string, sent, back pgsid.Null[C], identical func(left, right C) bool) {
	t.Helper()
	if sent.Valid != back.Valid || sent.Valid && !identical(sent.V, back.V) {
		t.Errorf("%s: %v came back as %v", name, sent, back)
	}
}

func TestGivesBackWhatItSent(t *testing.T) {
	ctx := context.Background()
	conn, settings := connect(t, "utf8")
	queries := New(must(pgsid.Connect(ctx, conn, settings)))
	all := casesOf(t, "utf8")
${names
  .map((name) => {
    const type = goType(name)
    return `	${plain(name)}Values := taken(t, all, "${name}", func(text string) (app.${type}, error) { return app.Parse${type}(${settled.has(name) ? '' : 'settings, '}text) })`
  })
  .join('\n')}
	addresses := append(append([]pgsid.Null[app.Address]{}, addressValues...), null[app.Address](), given(app.Address{}))
	amt := func(n string, f float64) app.Amt { return app.NewAmt_(app.AmtFields{N: given(pgsid.MustParseNumeric(n)), F: given(f)}) }
	amts := must(app.NewAmtRange(pgsid.Inclusive(amt("1.0", 0.5)), pgsid.Exclusive(amt("2", -1))))
	same(t, amts.String(), "[\\"(1.0,0.5)\\",\\"(2,-1)\\")")
	// Its bounds are in the order of its composites.
	_, err := app.NewAmtRange(pgsid.Inclusive(amt("1", 1)), pgsid.Inclusive(amt("1.0", 0.5)))
	refused(t, err, "22000", "")
	m := must(app.NewM(settings, app.MFields{S: given("abc"), N: n("1.005")}))
	deep := must(app.NewDeep(settings, app.DeepFields{T: given(app.MustNewOuterText(settings, "abc")), H: given(app.MustNewHome(settings, must(app.ParseAddress(settings, "(a,b)")))), L: given(must(pgsid.NewArray1([]pgsid.Null[app.M]{given(m), {}})))}))
	wide := must(app.NewWide(settings, app.WideFields{${numbered(200, (index) => `F${index}: ${index % 2 ? `given[int32](${index})` : `given("${index}")`}`).join(', ')}}))
	same(t, wide.F0(), given("0"))
	same(t, wide.F199(), given[int32](199))
	words := must(app.ParseWords(settings, "(1,2,3,4,5,6,7,8,9,ten,11,12,13,14)"))
	for id := range ${everyPlace} {
		sent := InsertHeldParams{
			Id: int32(id),
${names.map((name) => `			${cell(plain(name))}: at(${plain(name)}Values, id),`).join('\n')}
			Addresses: given(must(pgsid.NewArray1(addresses))),
			Places: given(must(pgsid.NewArray1(placeValues))),
			Rows: given(must(pgsid.NewArray1([]pgsid.Null[app.TblRowType]{tblValues[len(tblValues)-1], {}}))),
			Amts: given(amts), Deep: given(deep), Wide: given(wide), Words: given(words),
		}
		if err := queries.InsertHeld(ctx, sent); err != nil {
			t.Fatal(err)
		}
		for _, styles := range []string{"SET TimeZone = 'UTC'; SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres'", "SET TimeZone = 'Asia/Kolkata'; SET DateStyle = 'ISO, DMY'; SET IntervalStyle = 'iso_8601'"} {
			if _, err := conn.Exec(ctx, styles); err != nil {
				t.Fatal(err)
			}
			read, err := queries.GetHeld(ctx, GetHeldParams{Id: given(int32(id))})
			if err != nil {
				t.Fatal(err)
			}
${[...names, 'app.deep', 'app.wide', 'app.words']
  .map(
    (name) =>
      `			back(t, "${name}", sent.${cell(plain(name))}, read.${cell(plain(name))}, app.${goType(name)}IsIdentical)`,
  )
  .join('\n')}
			same(t, sent.Addresses.V.IsIdentical(read.Addresses.V) && sent.Places.V.IsIdentical(read.Places.V) && sent.Rows.V.IsIdentical(read.Rows.V) && sent.Amts.V.IsIdentical(read.Amts.V), true)
			same(t, must(sent.Addresses.V.Equal(read.Addresses.V)), true)
			// A NULL element and one whose fields are all NULL are two values.
			last := read.Addresses.V.List()[len(addressValues):]
			same(t, !last[0].Valid && last[1].Valid && last[1].V.String() == "(,)", true)
			again := InsertHeldParams{Id: int32(1000 + id), ${columns.map((name) => `${cell(name)}: read.${cell(name)}`).join(', ')}}
			if err := queries.InsertHeld(ctx, again); err != nil {
				t.Fatal(err)
			}
			var different int
			if err := conn.QueryRow(ctx, "SELECT count(DISTINCT (${columns.join(', ')})::text) FROM app.held WHERE id IN ($1, $2)", id, 1000+id).Scan(&different); err != nil {
				t.Fatal(err)
			}
			same(t, different, 1)
			if _, err := conn.Exec(ctx, "DELETE FROM app.held WHERE id = $1", 1000+id); err != nil {
				t.Fatal(err)
			}
		}
	}
	differ := must(queries.Differ(ctx, DifferParams{B: given(app.Address{})}))
	same(t, differ.Differs && !differ.A.Valid && differ.B.Valid && app.AddressIsIdentical(differ.B.V, app.Address{}), true)
	if _, err := conn.Exec(ctx, "INSERT INTO app.tbl VALUES (7, 'abc')"); err != nil {
		t.Fatal(err)
	}
	whole := must(queries.WholeRow(ctx, WholeRowParams{A: given[int32](7)}))
	same(t, whole.T.Valid && app.TblRowTypeEqual(whole.T.V, must(app.NewTblRowType(settings, app.TblRowTypeFields{A: given[int32](7), S: given("abc")}))), true)
	// A value of a type the server refuses is refused by it where nothing here has made it.
	_, err = conn.Exec(ctx, "SELECT $1::app.c", app.C{})
	if err == nil || !strings.Contains(err.Error(), "23502") {
		t.Errorf("the zero value was taken: %v", err)
	}
	// A type with no binary form sends the composite as text.
	var grants string
	if err := conn.QueryRow(ctx, "SELECT $1::app.grants::text", app.NewGrants(app.GrantsFields{N: given[int32](1), A: given(pgsid.ACLItemFromText(settings, "=r/postgres"))})).Scan(&grants); err != nil || grants != "(1,=r/postgres)" {
		t.Errorf("%s, %v", grants, err)
	}
}

// The text of a temporal field is in the session's styles, and read in none it was not written in.
func TestReadsTextInItsStyles(t *testing.T) {
	ctx := context.Background()
	conn, _ := connect(t, "utf8")
	wants := must(app.ParseTimes("(2026-02-01T00:00:00Z,2026-02-01,P-1DT-2H)"))
	for _, styles := range [][2]string{{"ISO, MDY", "postgres"}, {"ISO, DMY", "sql_standard"}, {"SQL, DMY", "postgres"}, {"SQL, MDY", "iso_8601"}, {"German, DMY", "postgres_verbose"}, {"Postgres, DMY", "postgres"}} {
		if _, err := conn.Exec(ctx, fmt.Sprintf("SET TimeZone = 'UTC'; SET DateStyle = '%s'; SET IntervalStyle = '%s'", styles[0], styles[1])); err != nil {
			t.Fatal(err)
		}
		for _, format := range []int16{pgx.BinaryFormatCode, pgx.TextFormatCode} {
			var read app.Times
			err := conn.QueryRow(ctx, "SELECT $1::app.times", pgx.QueryResultFormats{format}, wants).Scan(&read)
			if err == nil && app.TimesIsIdentical(read, wants) {
				continue
			}
			if err == nil || format == pgx.BinaryFormatCode || styles[0] == "ISO, MDY" || !strings.Contains(err.Error(), "style") {
				t.Errorf("%s: %s, %v", styles, read, err)
			}
		}
		var read app.Times
		if err := conn.QueryRow(ctx, "SELECT $1::text::app.times", wants.String()).Scan(&read); err != nil || !app.TimesIsIdentical(read, wants) {
			t.Errorf("%s: %s, %v", styles, read, err)
		}
	}
}

// Ranges over a composite of text are ordered as the composites are, under the settings those hold.
func TestOrdersRanges(t *testing.T) {
	ctx := context.Background()
	conn, settings := connect(t, "utf8")
	of := func(settings pgsid.Settings, street string) app.Address {
		return must(app.NewAddress(settings, app.AddressFields{Street: given(street)}))
	}
	span := must(app.NewAddressRange(pgsid.Inclusive(of(settings, "B")), pgsid.Exclusive(of(settings, "a"))))
	var read app.AddressRange
	var text string
	var list pgsid.Array1[app.AddressRange]
	if err := conn.QueryRow(ctx, "SELECT $1::app.address_range, $1::app.address_range::text, ARRAY[$1::app.address_range, 'empty']", span).Scan(&read, &text, &list); err != nil {
		t.Fatal(err)
	}
	same(t, text, span.String())
	same(t, read.IsIdentical(span) && read.Equal(span), true)
	same(t, must(list.Equal(must(pgsid.NewArray1([]pgsid.Null[app.AddressRange]{given(span), given(app.AddressRange{})})))), true)
	for _, bounds := range [][2]string{{"a", "B"}, {"b", "a"}} {
		_, err := conn.Exec(ctx, fmt.Sprintf("SELECT app.address_range(ROW('%s', NULL)::app.address, ROW('%s', NULL)::app.address)", bounds[0], bounds[1]))
		if err == nil {
			t.Fatal("the server took them")
		}
		_, made := app.NewAddressRange(pgsid.Inclusive(of(settings, bounds[0])), pgsid.Exclusive(of(settings, bounds[1])))
		refused(t, made, "22000", "")
		same(t, strings.Contains(err.Error(), "22000") && strings.Contains(err.Error(), made.(*pgsid.SQLError).Message()), true)
		_, made = app.ParseAddressRange(settings, fmt.Sprintf(${'`'}["(%s,)","(%s,)")${'`'}, bounds[0], bounds[1]))
		refused(t, made, "22000", "")
	}
	unknown := settings
	unknown.DefaultCollation = null[pgsid.DefaultCollation]()
	if message := panicked(t, func() {
		_, _ = app.NewAddressRange(pgsid.Inclusive(of(unknown, "a")), pgsid.Exclusive(of(unknown, "b")))
	}); !strings.Contains(message, "waits on defaultCollation") {
		t.Error(message)
	}
}

func TestChecksTheValueItHolds(t *testing.T) {
	_, settings := connect(t, "utf8")
	address := func(street, city pgsid.Null[string]) pgsid.Null[app.Address] {
		return given(must(app.NewAddress(settings, app.AddressFields{Street: street, City: city})))
	}
	amt := func(n string, f float64) app.Amt { return app.NewAmt_(app.AmtFields{N: given(pgsid.MustParseNumeric(n)), F: given(f)}) }
	words := func(last string) pgsid.Null[app.Words] {
		return given(must(app.NewWords(settings, app.WordsFields{New: given[int32](3), Parse: given[int32](2), TypeValue: given[int32](1), Settings: given(last)})))
	}
	none := null[string]()
	bad := app.Checked{
		Addr:  address(given("bad"), none),
		M:     given(must(app.NewM(settings, app.MFields{N: n("1.005")}))),
		C:     given(must(app.NewC(settings, app.CFields{A: given(app.NewDnn(0)), B: given(app.MustNewDck(pgsid.MustParseNumeric("2")))}))),
		Place: given(app.NewPlace(app.PlaceFields{Addr: address(none, given("no")), Tags: texts(settings, "y")})),
		Amts:  given(must(app.NewAmtRange(pgsid.Inclusive(amt("1", 2)), pgsid.Unbounded[app.Amt]()))),
		Words: words("no"),
		Label: given(must(app.NewLabel(settings, app.LabelFields{Street: given("c")}))),
	}
	good := app.Checked{
		Addr:  address(given("good"), none),
		M:     given(must(app.NewM(settings, app.MFields{N: n("1.004")}))),
		C:     given(must(app.NewC(settings, app.CFields{A: given(app.NewDnn(1)), B: given(app.MustNewDck(pgsid.MustParseNumeric("2")))}))),
		Place: given(app.NewPlace(app.PlaceFields{Tags: texts(settings, "y")})),
		Amts:  given(must(app.NewAmtRange(pgsid.Inclusive(amt("1", 0)), pgsid.Exclusive(amt("1", 1.5))))),
		Words: words("yes"),
		Label: given(must(app.NewLabel(settings, app.LabelFields{Street: given("a")}))),
	}
	decided := func(row app.Checked, settings pgsid.Settings) (results []pgsid.Null[bool], failures []error) {
		evaluated, err := app.EvaluateAppCheckedChecks(settings, app.AppCheckedCheckInput{
			Addr: pgsid.CheckValueOfNull(row.Addr), M: pgsid.CheckValueOfNull(row.M), C: pgsid.CheckValueOfNull(row.C), Place: pgsid.CheckValueOfNull(row.Place),
			Amts: pgsid.CheckValueOfNull(row.Amts), Words: pgsid.CheckValueOfNull(row.Words), Label: pgsid.CheckValueOfNull(row.Label),
		})
		if err != nil {
			t.Fatal(err)
		}
		for _, check := range evaluated {
			value, failure := check.Result()
			results, failures = append(results, value), append(failures, failure)
		}
		return results, failures
	}
	elsewhere := pgsid.Settings{ServerEncoding: settings.ServerEncoding}
	for range 2 {
		for wants, row := range map[bool]app.Checked{false: bad, true: good} {
			results, failures := decided(row, settings)
			same(t, len(results), 7)
			for index, result := range results {
				if result != given(wants) || failures[index] != nil {
					t.Errorf("%d of %v is %v, %v", index, wants, result, failures[index])
				}
			}
		}
		// One held under these settings is checked under others by theirs, which know no order here.
		undecided := 0
		_, failures := decided(good, elsewhere)
		for _, failure := range failures {
			if _, ok := failure.(*pgsid.UndecidedDatabase); ok {
				undecided++
			} else if failure != nil {
				t.Error(failure)
			}
		}
		same(t, undecided, 1)
	}
	// A zero value is NULL in each field, which its domain's checks are given.
	results, _ := decided(app.Checked{Addr: given(app.Address{})}, settings)
	same(t, results[0], null[bool]())
}

// Reads no value of a type whose fields changed since its code was generated, and sends it none.
func TestZRefusesAChangedType(t *testing.T) {
	ctx := context.Background()
	conn, settings := connect(t, "utf8")
	if _, err := conn.Exec(ctx, "INSERT INTO app.held (id, gone) VALUES (5000, ROW(1, 2, NULL))"); err != nil {
		t.Fatal(err)
	}
	var one app.Gone
	if err := conn.QueryRow(ctx, "SELECT gone FROM app.held WHERE id = 5000").Scan(&one); err != nil || one.String() != "(1,2,)" {
		t.Fatal(one, err)
	}
	for _, change := range [][3]string{
		{"ALTER TYPE app.gone ADD ATTRIBUTE e text", "(1,2,,)", "a, c, d, e"},
		{"ALTER TYPE app.gone DROP ATTRIBUTE e, DROP ATTRIBUTE d", "(1,2)", "a, c"},
		{"ALTER TYPE app.gone ADD ATTRIBUTE z text", "(1,2,)", "a, c, z"},
	} {
		if _, err := conn.Exec(ctx, change[0]); err != nil {
			t.Fatal(err)
		}
		// A client that has read the type before, and one that has not. The bytes of a value name no field, so
		// the first cannot tell one from another of its type.
		fresh, _ := connect(t, "utf8")
		clients := []*pgx.Conn{conn, fresh}
		if strings.HasSuffix(change[2], "z") {
			clients = clients[1:]
		}
		wants := fmt.Sprintf("app.gone has the fields (%s) on the server and (a, c, d) in the code generated for it", change[2])
		for _, client := range clients {
			var text string
			if err := client.QueryRow(ctx, "SELECT gone::text FROM app.held WHERE id = 5000").Scan(&text); err != nil || text != change[1] {
				t.Errorf("%s, %v", text, err)
			}
			for _, mode := range []pgx.QueryExecMode{pgx.QueryExecModeCacheDescribe, pgx.QueryExecModeSimpleProtocol} {
				err := client.QueryRow(ctx, "SELECT gone FROM app.held WHERE id = 5000", mode).Scan(&one)
				if err == nil || !strings.Contains(err.Error(), wants) && !strings.Contains(err.Error(), "the server sent app.gone that is not read") {
					t.Errorf("%s: %v", change[0], err)
				}
				var list pgsid.Array1[app.Gone]
				err = client.QueryRow(ctx, "SELECT ARRAY[gone] FROM app.held WHERE id = 5000", mode).Scan(&list)
				if err == nil {
					if message := panicked(t, func() { _ = list.List() }); !strings.Contains(message, "app.gone") {
						t.Error(message)
					}
				}
			}
		}
		gone := must(app.NewGone(settings, app.GoneFields{A: given[int32](1), C: given[int32](2)}))
		if _, err := fresh.Exec(ctx, "SELECT $1::app.gone::text", gone); err == nil || !strings.Contains(err.Error(), wants) {
			t.Error(err)
		}
	}
}
`

// What the compiler refuses of a program, by the words of its error.
const mistakes: Readonly<Record<string, readonly [string, string]>> = {
  'a struct literal': ['unknown field N in struct literal', '_ = app.Amt{N: none, F: none}'],
  'a struct literal by position': [
    'implicit assignment to unexported field',
    '_ = app.Geo{app.Geo{}}',
  ],
  'a changed field': ['cannot assign to', 'geo := app.Geo{}; geo.N = none'],
  'another type of the same fields': [
    'cannot use',
    'var label pgsid.Null[app.Label]; _ = app.NewPlace(app.PlaceFields{Addr: label})',
  ],
  "a relation's row for its row type": ['cannot use', 'var _ app.TblRowType = app.Tbl{A: 1}'],
  'the operator of a type with a function for it': [
    'cannot be compared',
    '_ = app.Amt{} == app.Amt{}',
  ],
  'a map by a composite': ['invalid map key type', '_ = map[app.Address]bool{}'],
  'equality of a type without one': [
    'undefined: app.GeoEqual',
    '_ = app.GeoEqual(app.Geo{}, app.Geo{})',
  ],
  'an order of a type without one': [
    'undefined: app.RawCompare',
    '_ = app.RawCompare(app.Raw{}, app.Raw{})',
  ],
  'a field given without its name': ['cannot use', '_ = app.NewGeo(pgsid.Null[pgsid.Point]{})'],
  'text without the settings': [
    'not enough arguments',
    '_, _ = app.NewAddress(app.AddressFields{})',
  ],
}

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: Encoding): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}
const project = async (root: string, tables: string, statements?: string): Promise<void> => {
  await writeGoModule(root, 'example.com/composites')
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), tables)
  if (statements) await writeFile(join(root, 'queries/held.sql'), statements)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/db }
      queries:
        out:
          queries: generated/queries
`,
  )
}

it('refuses two fields of one Go name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-composite-names-'))
  try {
    await project(
      root,
      'CREATE TYPE pair AS ("a b" int4, a_b int4);',
      '-- name: One :one\nSELECT 1 AS one;\n',
    )
    const { state } = await buildProject({ baseDirectory: root })
    expect(state.diagnostics.map(({ diagnostic }) => diagnostic)).toMatchObject([
      {
        code: 'generated-name-collision',
        message: 'attribute in composite public.pair names "a b" and "a_b" both generate AB',
      },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)

describe.skipIf(!serverUrl || !goAvailable)('composites in Go', () => {
  let root: string
  const run = (...args: string[]): Promise<{ stdout: string; stderr: string; failed: boolean }> =>
    promisify(execFile)(goBinary, args, {
      cwd: root,
      env: {
        ...process.env,
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
        ...Object.fromEntries(
          encodings.map((name) => [`PGSID_COMPOSITES_${name.toUpperCase()}`, urlOf(name)]),
        ),
      },
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      (output) => ({ ...output, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
        failed: true,
      }),
    )
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-composites-'))
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), encoding)
    }
    await project(root, schema, queries)
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([])
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('makes, orders, sends, checks and reads what the server does', async () => {
    for (const encoding of encodings) {
      const cases = await over(async (client) => {
        await client.query("SET TimeZone = 'UTC'")
        const found = []
        for (const [name, texts] of Object.entries(compositeTexts))
          found.push({ name, texts, ...(await compositeAnswers(client, name, texts)) })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    await writeFile(join(root, 'generated/queries/held/composites_test.go'), goTest)
    const result = await run('test', '-race', '-count=1', './generated/...')
    if (result.failed) throw new Error(`Go tests failed:\n${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toMatch(/^ok\s+example\.com\/composites\/generated\/queries\/held/mu)
  }, 600_000)

  it('lets the compiler refuse what no value of a type is', async () => {
    const program = async (name: string, body: string) => {
      await mkdir(join(root, name), { recursive: true })
      await writeFile(
        join(root, name, 'main.go'),
        `package main

import (
	"example.com/composites/generated/db/app"
	pgsid "github.com/racinette/pgsid/go"
)

func main() {
	var none pgsid.Null[int32]
	_ = none
	${body}
}
`,
      )
      return run('build', '-o', '/dev/null', `./${name}`)
    }
    expect(await program('right', '_ = app.NewGeo(app.GeoFields{})')).toMatchObject({
      stderr: '',
      failed: false,
    })
    for (const [index, [title, [words, body]]] of Object.entries(mistakes).entries()) {
      const { stderr } = await program(`mistake${index}`, body)
      expect([title, stderr]).toEqual([title, expect.stringContaining(words)])
    }
  }, 600_000)
})
