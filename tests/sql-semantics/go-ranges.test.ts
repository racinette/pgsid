import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { multirangeTexts, rangeAnswers, rangeFixture, rangeTexts } from '../support/range-cases.js'

// Ranges and multiranges of PostgreSQL's types and of a project's own, held against the server's: what each
// refuses and stores, how it orders two, and what a query gives back of one it sent.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
// The last database has the server's own default collation, which no order is implemented of.
const databases = [...encodings, 'linguistic'] as const
type Database = (typeof databases)[number]
const database = (name: Database) =>
  `pgsid_enc_probe_go_ranges_${process.pid}_${name.toLowerCase()}`
const urlOf = (name?: Database): string => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${database(name)}`
  return url.href
}

const columns = {
  small: 'int4range',
  exact: 'numrange',
  days: 'daterange',
  local: 'tsrange',
  instant: 'tstzrange',
  floats: 'floatrange',
  bare: 'int4r2',
  words: 'textrange_c',
  smalls: 'int4multirange',
  instants: 'tstzmultirange',
  wordsets: 'textmultirange_c',
} as const
const names = Object.keys(columns) as (keyof typeof columns)[]
const schema = `${rangeFixture}
CREATE TYPE mood AS ENUM ('sad', 'happy');
CREATE TYPE moodrange AS RANGE (subtype = mood);
CREATE DOMAIN tag AS text COLLATE "C" CHECK (VALUE <> 'no');
CREATE TYPE tagrange AS RANGE (subtype = tag);
CREATE TYPE listrange AS RANGE (subtype = text[], collation = "C");
CREATE TYPE documentrange AS RANGE (subtype = jsonb);
CREATE SCHEMA other;
CREATE TYPE other.within AS RANGE (subtype = moodrange, multirange_type_name = withins);
CREATE DOMAIN open_days AS daterange CHECK (NOT isempty(VALUE));
CREATE TYPE span AS (days daterange, moods moodmultirange);
CREATE TABLE held (
  id integer PRIMARY KEY, ${names.map((name) => `${name} ${columns[name]}`).join(', ')}
);
CREATE TABLE ordered (words textrange_d CHECK (words @> 'b'::text));
CREATE TABLE loose (id integer PRIMARY KEY, words textrange_u, wordsets textmultirange_u);
CREATE TABLE kinds (
  id integer PRIMARY KEY,
  moods moodrange[] CHECK (moods[1] @> 'sad'::mood),
  tags tagrange CHECK (tags @> 'b'::tag),
  lists listrange,
  documents documentrange CHECK (NOT isempty(documents)),
  within other.within,
  withins withins,
  days open_days,
  span span
);
`
const queries = `-- name: InsertHeld :exec
INSERT INTO held (id, ${names.join(', ')}) VALUES (@id, ${names.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${names.join(', ')} FROM held WHERE id = @id;
-- name: Same :one
SELECT count(DISTINCT (${names.join(', ')})::text) AS n FROM held WHERE id IN (@id, @other);
-- name: InsertLoose :exec
INSERT INTO loose (id, words, wordsets) VALUES (@id, @words, @wordsets);
-- name: GetLoose :one
SELECT words, wordsets FROM loose WHERE id = @id;
-- name: InsertKinds :exec
INSERT INTO kinds (id, moods, tags, lists, documents, within, withins, days, span)
VALUES (@id, @moods, @tags, @lists, @documents, @within, @withins, @days, @span);
-- name: GetKinds :one
SELECT moods, tags, lists, documents, within, withins, days, span FROM kinds WHERE id = @id;
`

// The functions of the program that read a case's texts, by the case's name.
const parsers: Readonly<Record<string, string>> = {
  int4range: 'plain(pgsid.ParseInt4Range)',
  int8range: 'plain(pgsid.ParseInt8Range)',
  numrange: 'plain(pgsid.ParseNumRange)',
  daterange: 'plain(pgsid.ParseDateRange)',
  tsrange: 'plain(pgsid.ParseTsRange)',
  tstzrange: 'plain(pgsid.ParseTstzRange)',
  floatrange: 'plain(public.ParseFloatrange)',
  int4r2: 'plain(public.ParseInt4r2)',
  textrange_c: 'public.ParseTextrangeC',
  textrange_d: 'public.ParseTextrangeD',
  int4multirange: 'plain(pgsid.ParseInt4Multirange)',
  nummultirange: 'plain(pgsid.ParseNumMultirange)',
  int4multirange2: 'plain(public.ParseInt4r2Multirange)',
  textmultirange_c: 'public.ParseTextmultirangeC',
}
const goName = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

const source = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	pgsidpgx "example.com/pgsid-ranges/generated/queries/pgsid/pgx"
	public "example.com/pgsid-ranges/generated/schema/public"
	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pgsid "github.com/racinette/pgsid/go"
)

func connect(t *testing.T, database string) (context.Context, *pgx.Conn, *pgsid.Connection) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_RANGES_"+strings.ToUpper(database)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{ArrayNulls: some(pgsid.ArrayNulls(true))})
	if err != nil {
		t.Fatal(err)
	}
	return ctx, conn, connection
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func same[T any](t *testing.T, name string, actual, expected T) {
	t.Helper()
	if fmt.Sprint(actual) != fmt.Sprint(expected) {
		t.Errorf("%s: %v is not %v", name, actual, expected)
	}
}
func panicked(t *testing.T, name, expected string, call func()) {
	t.Helper()
	defer func() {
		if said := fmt.Sprint(recover()); !strings.Contains(said, expected) {
			t.Errorf("%s: it panics with %s", name, said)
		}
	}()
	call()
}
func plain[R any](parse func(string) (R, error)) func(pgsid.Settings, string) (R, error) {
	return func(_ pgsid.Settings, text string) (R, error) { return parse(text) }
}

type answer struct{ Text, Refused, Message string }
type rangeCase struct {
	Name, Server string
	Texts        []string
	Stored       []answer
	Order        [][]int
}
type compared[R any] interface {
	String() string
	Key() string
	Compare(R) int
	Equal(R) bool
	IsIdentical(R) bool
}

func cases(t *testing.T, database string) (read []rangeCase) {
	t.Helper()
	content, err := os.ReadFile("../../../" + database + ".json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(content, &read); err != nil {
		t.Fatal(err)
	}
	return read
}

func compares[R compared[R]](t *testing.T, ctx context.Context, conn *pgx.Conn, settings pgsid.Settings, given rangeCase, parse func(pgsid.Settings, string) (R, error)) {
	type pair struct{ made, read R }
	var values []pair
	for index, text := range given.Texts {
		name, wanted := given.Name+" "+text, given.Stored[index]
		value, err := parse(settings, text)
		if wanted.Refused != "" {
			var refused *pgsid.SQLError
			if !errors.As(err, &refused) {
				t.Errorf("%s is not refused: %v", name, err)
				continue
			}
			same(t, name, refused.SQLState()+" "+refused.Message(), wanted.Refused+" "+wanted.Message)
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		// The server stores of the value what it stores of the text given, and gives the value back, in each
		// way pgx sends a statement; the simple protocol is of UTF8 alone.
		var read R
		modes := []pgx.QueryExecMode{pgx.QueryExecModeCacheStatement}
		if conn.PgConn().ParameterStatus("client_encoding") == "UTF8" {
			modes = append(modes, pgx.QueryExecModeSimpleProtocol)
		}
		for _, mode := range modes {
			var parsed R
			var stored string
			sql := strings.ReplaceAll("SELECT $1::?, $1::?::text, $2::text::?", "?", given.Server)
			if err := conn.QueryRow(ctx, sql, mode, value, text).Scan(&read, &stored, &parsed); err != nil {
				t.Fatal(name, mode, err)
			}
			same(t, name, stored, wanted.Text)
			for _, back := range []R{read, parsed} {
				if !back.IsIdentical(value) || back.String() != value.String() {
					t.Errorf("%s is read as %s", name, back)
				}
			}
		}
		values = append(values, pair{value, read})
	}
	if len(values) < 3 {
		t.Errorf("%s has %d values", given.Name, len(values))
	}
	for i, left := range values {
		for j, right := range values {
			order := given.Order[i][j]
			// One read from a row compares as one made here does.
			for _, two := range [][2]R{{left.made, right.made}, {left.made, right.read}, {left.read, right.read}} {
				name := fmt.Sprintf("%s %s %s", given.Name, two[0], two[1])
				same(t, name, two[0].Compare(two[1]), order)
				same(t, name, two[0].Equal(two[1]), order == 0)
				same(t, name, two[0].Key() == two[1].Key(), order == 0)
			}
		}
	}
}

func TestTheServersOrder(t *testing.T) {
	for _, database := range []string{"utf8", "latin1", "sql_ascii"} {
		ctx, conn, connection := connect(t, database)
		if _, err := conn.Exec(ctx, "SET TimeZone = 'UTC'"); err != nil {
			t.Fatal(err)
		}
		for _, given := range cases(t, database) {
			switch given.Name {
${Object.entries(parsers)
  .map(
    ([name, parser]) =>
      `			case "${name}":\n				compares(t, ctx, conn, connection.Settings(), given, ${parser})`,
  )
  .join('\n')}
			default:
				t.Errorf("no type is given for %s", given.Name)
			}
		}
	}
}

// Rows of texts of each type, sent, read back, and sent again as they were read.
func TestRowsOfRanges(t *testing.T) {
	ctx, conn, connection := connect(t, "utf8")
	q, settings := New(connection), connection.Settings()
	given := cases(t, "utf8")
	at := func(name string, row int) string {
		for _, item := range given {
			if item.Name != name {
				continue
			}
			for index, text := range item.Texts {
				if item.Stored[index].Refused != "" {
					continue
				}
				if row == 0 {
					return text
				}
				row--
			}
		}
		return ""
	}
	instants := some(pgsid.MustParseTstzMultirange("{[2026-01-01T00:00:00Z,infinity)}"))
	for id := range 14 {
		sent := InsertHeldParams{
			Id: int32(id),
${names
  .map((name) =>
    name === 'instants'
      ? '			Instants: instants,'
      : `			${goName(name)}: optional(settings, at("${columns[name]}", id), ${parsers[columns[name]]}),`,
  )
  .join('\n')}
		}
		if err := q.InsertHeld(ctx, sent); err != nil {
			t.Fatal(err)
		}
		// Whatever zone the session writes its moments in, they are the same ones.
		for _, zone := range []string{"UTC", "Asia/Kolkata"} {
			if _, err := conn.Exec(ctx, "SET TimeZone = '"+zone+"'"); err != nil {
				t.Fatal(err)
			}
			back, err := q.GetHeld(ctx, GetHeldParams{Id: some(int32(id))})
			if err != nil {
				t.Fatal(err)
			}
${names.map((name) => `			identical(t, "${name}", sent.${goName(name)}, back.${goName(name)})`).join('\n')}
			again := InsertHeldParams{Id: int32(1000 + id), ${names.map((name) => `${goName(name)}: back.${goName(name)}`).join(', ')}}
			if err := q.InsertHeld(ctx, again); err != nil {
				t.Fatal(err)
			}
			kinds, err := q.Same(ctx, SameParams{Id: some(int32(id)), Other: some(int32(1000 + id))})
			if err != nil || kinds.N != 1 {
				t.Errorf("%d kinds, %v", kinds.N, err)
			}
			if _, err := conn.Exec(ctx, "DELETE FROM held WHERE id = $1", 1000+id); err != nil {
				t.Fatal(err)
			}
		}
	}
}
func optional[R any](settings pgsid.Settings, text string, parse func(pgsid.Settings, string) (R, error)) pgsid.Null[R] {
	if text == "" {
		return pgsid.Null[R]{}
	}
	return some(must(parse(settings, text)))
}
func identical[R interface {
	IsIdentical(R) bool
	String() string
}](t *testing.T, name string, left, right pgsid.Null[R]) {
	t.Helper()
	if left.Valid != right.Valid || left.Valid && !left.V.IsIdentical(right.V) {
		t.Errorf("%s: %s is read as %s", name, left.V, right.V)
	}
}

func TestAnUncheckedTypeIsTheServers(t *testing.T) {
	ctx, _, connection := connect(t, "utf8")
	q, settings := New(connection), connection.Settings()
	make := func(lower, upper string) public.TextrangeU {
		return public.NewTextrangeU(settings, pgsid.Exclusive(lower), pgsid.Exclusive(upper))
	}
	nothing := make("a", "a")
	same(t, "a range of nothing", nothing.String(), "(a,a)")
	same(t, "a range of nothing is empty", nothing.IsEmpty(), false)
	var refused *pgconn.PgError
	if err := q.InsertLoose(ctx, InsertLooseParams{Id: 1, Words: some(make("b", "a"))}); !errors.As(err, &refused) || refused.Code != "22000" {
		t.Errorf("reversed bounds: %v", err)
	}
	open := public.NewTextrangeU(settings, pgsid.Inclusive("é"), pgsid.Unbounded[string]())
	sets := public.NewTextmultirangeU([]public.TextrangeU{open, make("a", "b"), nothing})
	if err := q.InsertLoose(ctx, InsertLooseParams{Id: 1, Words: some(nothing), Wordsets: some(sets)}); err != nil {
		t.Fatal(err)
	}
	back, err := q.GetLoose(ctx, GetLooseParams{Id: some[int32](1)})
	if err != nil {
		t.Fatal(err)
	}
	same(t, "the server's empty range", back.Words.V.IsEmpty(), true)
	same(t, "the server's multirange", back.Wordsets.V.String(), "{(a,b),[é,)}")
}

// Ranges over an enum, a domain, an array, a document and a range, in arrays, domains and composites.
func TestEverySubtype(t *testing.T) {
	ctx, conn, connection := connect(t, "utf8")
	q, settings := New(connection), connection.Settings()
	list := func(text string) pgsid.Bound[pgsid.Array1[string]] {
		return pgsid.Inclusive(pgsid.MustNewTextArray1(settings, []pgsid.Null[string]{some(text)}))
	}
	moods := public.MustNewMoodrange(pgsid.Inclusive(public.MoodSad), pgsid.Inclusive(public.MoodHappy))
	// The bounds are arrays of the default collation, ordered under the range type's.
	lists := public.MustNewListrange(settings, list("B"), list("a"))
	within := public.MustNewOtherWithin(pgsid.Exclusive(public.Moodrange{}), pgsid.Inclusive(moods))
	days := pgsid.MustParseDateRange("[2026-01-01,2026-01-31]")
	sent := InsertKindsParams{
		Id:        1,
		Moods:     some(pgsid.MustNewArray1([]pgsid.Null[public.Moodrange]{some(moods), some(public.Moodrange{}), {}})),
		Tags:      some(public.MustNewTagrange(settings, pgsid.Inclusive(public.MustNewTag(settings, "a")), pgsid.Exclusive(public.MustNewTag(settings, "c")))),
		Lists:     some(lists),
		Documents: some(public.MustParseDocumentrange(settings, \`["{""é"": 1}",)\`)),
		Within:    some(within),
		Withins:   some(public.NewWithins([]public.OtherWithin{within})),
		Days:      some(public.MustNewOpenDays(pgsid.Settings{}, days)),
		Span:      some(public.NewSpan(public.SpanFields{Days: some(days), Moods: some(public.NewMoodmultirange([]public.Moodrange{moods}))})),
	}
	if err := q.InsertKinds(ctx, sent); err != nil {
		t.Fatal(err)
	}
	back, err := q.GetKinds(ctx, GetKindsParams{Id: some[int32](1)})
	if err != nil {
		t.Fatal(err)
	}
	same(t, "moods", back.Moods.V.String(), \`{"[sad,happy]",empty,NULL}\`)
	same(t, "moods are equal", must(back.Moods.V.Equal(sent.Moods.V)), true)
	same(t, "tags", back.Tags.V.Equal(sent.Tags.V), true)
	same(t, "lists", back.Lists.V.Equal(lists), true)
	same(t, "lists", lists.String(), "[{B},{a}]")
	document, _ := back.Documents.V.Lower().Value()
	first, _ := sent.Documents.V.Lower().Value()
	same(t, "documents", document.Equal(first), true)
	same(t, "a range of ranges", back.Within.V.Equal(within), true)
	same(t, "a multirange of ranges", back.Withins.V.Equal(sent.Withins.V), true)
	same(t, "a domain", back.Days.V.Base().Equal(days), true)
	same(t, "a composite", back.Span.V.Days().V.Equal(days) && back.Span.V.Moods().V.Equal(sent.Span.V.Moods().V), true)

	// What a domain or an enum refuses of a bound's text, as the server words it.
	for _, item := range []struct {
		name, text string
		parse      func(text string) error
	}{
		{"tagrange", "[no,)", func(text string) error { _, err := public.ParseTagrange(settings, text); return err }},
		{"moodrange", "[glad,)", func(text string) error { _, err := public.ParseMoodrange(text); return err }},
		{"listrange", "[{b},{a}]", func(text string) error { _, err := public.ParseListrange(settings, text); return err }},
	} {
		var here *pgsid.SQLError
		var there *pgconn.PgError
		var taken string
		if !errors.As(item.parse(item.text), &here) || !errors.As(conn.QueryRow(ctx, "SELECT $1::text::"+item.name+"::text", item.text).Scan(&taken), &there) {
			t.Errorf("%s is not refused", item.name)
			continue
		}
		same(t, item.name, here.SQLState()+" "+here.Message(), there.Code+" "+there.Message)
	}
	// Two reads of a check of one range, decided alike.
	input := public.PublicKindsCheckInput{
		Id: pgsid.KnownCheckValue[int32](1), Moods: pgsid.KnownCheckValue(back.Moods.V), Tags: pgsid.KnownCheckValue(back.Tags.V), Documents: pgsid.KnownCheckValue(back.Documents.V),
	}
	for range 2 {
		evaluations, err := public.EvaluatePublicKindsChecks(settings, input)
		if err != nil {
			t.Fatal(err)
		}
		hold := 0
		for _, evaluation := range evaluations {
			if result, failure := evaluation.Result(); failure == nil && result.Valid {
				same(t, "a check", result.V, true)
				hold++
			}
		}
		if hold < 2 {
			t.Errorf("%d checks hold: %v", hold, evaluations)
		}
	}
	// The check of a bound's domain is its constructor's, and that of the table is made before a statement is sent.
	var refusal *pgsid.SQLError
	if _, err := public.NewTag(settings, "no"); !errors.As(err, &refusal) || pgsidtest.Violated(refusal) != "tag_check" {
		t.Errorf("tag_check: %v", err)
	}
	var violation *pgsid.CheckViolation
	if err := q.InsertKinds(ctx, InsertKindsParams{Id: 2, Tags: some(public.MustParseTagrange(settings, "[d,e)"))}); !errors.As(err, &violation) || violation.Constraint() != "kinds_tags_check" {
		t.Errorf("kinds_tags_check: %v", err)
	}
	// A bound its constructor did not make is for the server to refuse.
	var server *pgconn.PgError
	past := public.MustNewTagrange(settings, pgsid.Unbounded[public.Tag](), pgsid.Inclusive(pgsidtest.SentText[public.Tag]("no")))
	if err := q.InsertKinds(ctx, InsertKindsParams{Id: 2, Tags: some(past)}); !errors.As(err, &server) || server.ConstraintName != "tag_check" {
		t.Errorf("a bound past its constructor: %v", err)
	}
}

func TestAnOrderOnlyTheServerHas(t *testing.T) {
	ctx, conn, connection := connect(t, "linguistic")
	settings := connection.Settings()
	if settings.DefaultCollation.Valid {
		t.Fatal("the order of the default collation is known")
	}
	var one, other public.TextrangeD
	if err := conn.QueryRow(ctx, "SELECT textrange_d('a', 'B'), textrange_d('a', 'C')").Scan(&one, &other); err != nil {
		t.Fatal(err)
	}
	same(t, "the server's range", one.String(), "[a,B)")
	same(t, "a range equals itself", one.Equal(one) && !one.Equal(other), true)
	panicked(t, "an order", "(waits on defaultCollation)", func() { one.Compare(other) })
	// Its bounds are in the wrong order by code points and in the right one there.
	panicked(t, "a constructor", "public.textrange_d is unanswered: The order of the database's default collation is not known. (waits on defaultCollation)", func() {
		_, _ = public.ParseTextrangeD(settings, "[a,B)")
	})

	// A check that orders its bounds is the server's to decide, and is decided where the collation is known.
	known := settings
	known.DefaultCollation = some(pgsid.DefaultCollationC)
	decided := func(under pgsid.Settings, words public.TextrangeD) (pgsid.Null[bool], error) {
		evaluations := must(public.EvaluatePublicOrderedChecks(under, public.PublicOrderedCheckInput{Words: pgsid.KnownCheckValue(words)}))
		return evaluations[0].Result()
	}
	for range 2 {
		_, failure := decided(settings, one)
		var database *pgsid.UndecidedDatabase
		if !errors.As(failure, &database) {
			t.Errorf("a check of an unknown order: %v", failure)
		}
		same(t, "a check", must(decided(known, public.MustParseTextrangeD(known, "[a,c)"))), some(true))
		same(t, "a check", must(decided(known, public.MustParseTextrangeD(known, "[c,d)"))), some(false))
	}
}
`

const go = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(go, ['version'], { encoding: 'utf8' }).status === 0

const over = async <T>(work: (client: Client) => Promise<T>, name?: Database): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

const run = (root: string, args: readonly string[], environment: Record<string, string> = {}) =>
  promisify(execFile)(go, [...args], {
    cwd: root,
    env: {
      ...process.env,
      GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
      GOTOOLCHAIN: 'local',
      ...environment,
    },
    timeout: 540_000,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Go failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })

const project = async (root: string, sql: string, queries: string, codegen: string) => {
  await writeGoModule(root, 'example.com/pgsid-ranges')
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), sql)
  await writeFile(join(root, 'queries/held.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
${codegen}`,
  )
  const built = await buildProject({ baseDirectory: root })
  return built.state.diagnostics.map(({ diagnostic }) => diagnostic)
}
const withSchema = `      schema: { outDir: generated/schema }
      queries:
        out:
          queries: generated/queries
`

describe.skipIf(!serverUrl || !goAvailable)('ranges in Go', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-ranges-'))
    for (const name of databases) {
      const options =
        name === 'linguistic'
          ? `ENCODING 'UTF8' LOCALE 'en_US.utf8'`
          : `ENCODING '${name}' LOCALE 'C'`
      await over((client) =>
        client.query(`CREATE DATABASE ${database(name)} ${options} TEMPLATE template0`),
      )
      // The collation of one type is of a UTF8 database alone.
      const usable = name === 'UTF8' || name === 'linguistic'
      const types = rangeFixture.split('\n').filter((line) => !line.includes('en_US'))
      await over((client) => client.query(usable ? schema : types.join('\n')), name)
    }
  }, 300_000)
  afterAll(async () => {
    for (const name of databases)
      await over((client) => client.query(`DROP DATABASE IF EXISTS ${database(name)} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('makes, orders, sends and reads what the server does', async () => {
    const diagnostics = await project(root, schema, queries, withSchema)
    // Each range type only the server orders is reported, with the reason.
    const unchecked = (type: string, reason: string) => ({
      code: 'unchecked-range-type',
      queryId: '<schema>',
      severity: 'info',
      message: `Range type ${type} is unchecked: ${reason}, so its values have no operators and are checked by the server alone`,
    })
    expect(diagnostics).toEqual([
      unchecked('public.documentrange', 'the order of jsonb is not implemented'),
      unchecked('public.textrange_u', 'the order of the collation en_US is not implemented'),
    ])
    for (const encoding of encodings) {
      // What the server holds in each: a character past U+FFFF has no place in LATIN1.
      const words = ['[e,)', '[é,)', '[z,é]', '(é,z)', '[e,é)', '[,é)']
      if (encoding !== 'LATIN1') words.push('[\u{10000},)', '[\uffff,\u{10000}]', '[\u{10000},é]')
      const texts =
        encoding === 'UTF8'
          ? { ...rangeTexts, ...multirangeTexts, textrange_d: words }
          : { textrange_c: words, textrange_d: words }
      const cases = await over(async (client) => {
        await client.query("SET TimeZone = 'UTC'")
        const found = []
        for (const [name, given] of Object.entries(texts))
          found.push({
            name,
            server: name === 'int4multirange2' ? 'int4r2_multirange' : name,
            texts: given,
            ...(await rangeAnswers(client, name, given)),
          })
        return found
      }, encoding)
      await writeFile(join(root, `${encoding.toLowerCase()}.json`), JSON.stringify(cases))
    }
    await writeFile(join(root, 'generated/queries/held/ranges_test.go'), source)
    await run(
      root,
      ['test', '-race', '-count=1', './generated/...'],
      Object.fromEntries(
        databases.map((name) => [`PGSID_RANGES_${name.toUpperCase()}`, urlOf(name)]),
      ),
    )
  }, 1_000_000)
})

// The bounds' type, the range type and the multirange type are each of another schema than one of the others
// is, and tables of both schemas have columns of both.
const scattered = `CREATE SCHEMA a;
CREATE SCHEMA b;
CREATE DOMAIN b.tally AS integer CHECK (VALUE > 0);
CREATE DOMAIN b.price AS numeric CHECK (VALUE > 0);
CREATE TYPE a.counts AS RANGE (subtype = b.tally, multirange_type_name = b.countsets);
CREATE TYPE b.nested AS RANGE (subtype = a.counts, multirange_type_name = a.nests);
CREATE TYPE a.sizes AS RANGE (subtype = integer, multirange_type_name = b.sizesets);
CREATE TYPE b.prices AS RANGE (subtype = b.price);
CREATE TABLE a.held (id integer, counts a.counts, sets b.countsets, nested b.nested, nests a.nests, sizes a.sizes);
CREATE TABLE b.held (id integer, counts a.counts, sets b.countsets, nested b.nested, prices b.prices, exact numrange);
`
const scatteredQueries = `-- name: InsertHeld :exec
INSERT INTO b.held (id, counts, sets, prices, exact) VALUES (@id, @counts, @sets, @prices, @exact);
-- name: Sizes :many
SELECT sizes, nests FROM a.held;
`

describe.skipIf(!goAvailable)('range types of several schemas in Go', () => {
  // What refuses a program that has the function with the body given.
  const refusal = async (root: string, body: string, imports: string): Promise<string> => {
    await writeFile(
      join(root, 'main.go'),
      `package main

import (
${imports}
)

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func main() {
${body}
}
`,
    )
    return run(root, ['vet', './...']).then(
      () => '',
      (error: Error) => error.message,
    )
  }

  it('are declared beside the type of their bounds, so that no two packages import each other', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-ranges-schemas-'))
    try {
      expect(
        await project(
          root,
          scattered,
          scatteredQueries,
          `${withSchema}      mappings:
        pgType:
          pg_catalog.numeric: string
`,
        ),
      ).toEqual([])
      const imports = `	"example.com/pgsid-ranges/generated/queries/held"
	"example.com/pgsid-ranges/generated/schema/a"
	"example.com/pgsid-ranges/generated/schema/b"
	pgsid "github.com/racinette/pgsid/go"`
      // The bounds are of the types the ranges order, whatever a mapping gives their columns.
      const uses = `	counts := b.MustNewACounts(pgsid.Inclusive(b.MustNewTally(1)), pgsid.Exclusive(b.MustNewTally(3)))
	nested := b.MustNewNested(pgsid.Inclusive(counts), pgsid.Unbounded[b.ACounts]())
	prices := b.MustNewPrices(pgsid.Inclusive(pgsid.MustParseNumeric("1.50")), pgsid.Unbounded[pgsid.Numeric]())
	first := a.Held{Counts: some(counts), Sets: some(b.NewCountsets([]b.ACounts{counts})), Nested: some(nested),
		Nests: some(b.NewANests([]b.Nested{nested})), Sizes: some(a.MustParseSizes("[1,5)"))}
	second := b.Held{Counts: first.Counts, Sets: first.Sets, Nested: first.Nested, Prices: some(prices), Exact: some(pgsid.MustParseNumRange("[1,2]"))}
	sets := a.NewBSizesets([]a.Sizes{first.Sizes.V})
	params := held.InsertHeldParams{Counts: second.Counts, Prices: second.Prices, Exact: second.Exact}
	_, _, _ = sets, params, held.SizesRow{Sizes: first.Sizes, Nests: first.Nests}
`
      expect(await refusal(root, uses, imports)).toBe('')
      // No row, parameters or value that holds a range has the operator that would tell apart two the server
      // holds equal.
      for (const compared of [
        'first == a.Held{}',
        'second == b.Held{}',
        'params == held.InsertHeldParams{}',
        'counts == b.ACounts{}',
        'first.Counts == second.Counts',
        'nested == b.Nested{}',
      ])
        expect(await refusal(root, `${uses}	_ = ${compared}`, imports)).toContain(
          `invalid operation: ${compared.split(' ')[0]} == `,
        )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("are declared by the project's package where no schema package is", async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-ranges-queries-'))
    try {
      expect(
        await project(
          root,
          scattered,
          scatteredQueries,
          `      queries:
        out:
          queries: generated/queries
`,
        ),
      ).toEqual([])
      const imports = `	"example.com/pgsid-ranges/generated/queries/held"
	pgsiddb "example.com/pgsid-ranges/generated/queries/pgsid/db"
	pgsid "github.com/racinette/pgsid/go"`
      expect(
        await refusal(
          root,
          `	counts := pgsiddb.MustNewCounts(pgsid.Inclusive[int32](1), pgsid.Exclusive[int32](3))
	params := held.InsertHeldParams{Counts: some(counts), Sets: some(pgsiddb.NewCountsets([]pgsiddb.Counts{counts}))}
	_, _ = params, held.SizesRow{Sizes: some(pgsiddb.MustParseSizes("[1,5)"))}`,
          imports,
        ),
      ).toBe('')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)
})
