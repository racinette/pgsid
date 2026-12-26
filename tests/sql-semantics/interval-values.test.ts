import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import { servePglite } from '../support/pglite-server.js'
import { goAlike } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { connected } from '../support/connected.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf, isContainer, listsOf } from '../support/typescript-arrays.js'
import { rangeOf } from '../support/typescript-ranges.js'
import { compositeOf } from '../support/typescript-composites.js'

// The interval of each target in generated code against the server: columns, nullable columns,
// arrays with a NULL element, a range, a domain and a record of it are written and read back with
// the counts they had; the CHECKs over them decide as the server does, reading each value's payload
// as it is; the texts and the keys of the values are the same in the three targets, and what is
// sent is the same interval under every IntervalStyle; a style no codec reads fails by its name;
// and an operator that would tell equal intervals apart is refused where a program is compiled.
const legOf = (fields: object) => compositeOf('public.leg', ['span', 'note'], fields)
const schema = `CREATE DOMAIN brief AS interval CONSTRAINT brief_month CHECK (VALUE <= '1 month');
CREATE TYPE spanrange AS RANGE (subtype = interval);
CREATE TYPE leg AS (span interval, note text);
CREATE TABLE trips (
  n int PRIMARY KEY,
  span interval NOT NULL,
  rest interval,
  spans interval[],
  period spanrange,
  kept brief,
  leg leg,
  CONSTRAINT trips_rest CHECK (rest >= span),
  CONSTRAINT trips_first CHECK (spans[1] < '31 days'),
  CONSTRAINT trips_leg CHECK ((leg).span >= '0')
);
`
const columns = ['n', 'span', 'rest', 'spans', 'period', 'kept', 'leg'] as const
const queries = `-- name: InsertTrip :exec
INSERT INTO trips (${columns.join(', ')}) VALUES (${columns.map((name) => `@${name}`).join(', ')});
-- name: GetTrip :one
SELECT ${columns.join(', ')} FROM trips WHERE n = @n;
-- name: Echo :one
SELECT @span::interval AS span;
-- name: GetSpan :one
SELECT span FROM trips WHERE n = @n;
-- name: GetSpans :one
SELECT spans FROM trips WHERE n = @n;
-- name: GetLeg :one
SELECT leg FROM trips WHERE n = @n;
`

// Each value's three counts, its text and its key.
const values = (
  [
    ['0', '0', '0', 'PT0S', '0/0'],
    ['14', '25', '18367500000', 'P1Y2M25DT5H6M7.5S', '445/18367500000'],
    ['-14', '40', '-91806500000', 'P-1Y-2M40DT-25H-30M-6.5S', '-382/80993500000'],
    ['1', '0', '0', 'P1M', '30/0'],
    ['0', '30', '0', 'P30D', '30/0'],
    ['0', '29', '86400000000', 'P29DT24H', '30/0'],
    ['0', '1', '0', 'P1D', '1/0'],
    ['0', '0', '86400000000', 'PT24H', '1/0'],
    ['0', '0', '-1', 'PT-0.000001S', '-1/86399999999'],
    [
      '2147483647',
      '2147483647',
      '9223372036854775806',
      'P178956970Y7M2147483647DT2562047788H54.775806S',
      '66678745048/14454775806',
    ],
    [
      '-2147483648',
      '-2147483648',
      '-9223372036854775807',
      'P-178956970Y-8M-2147483648DT-2562047788H-54.775807S',
      '-66678745080/71945224193',
    ],
    ['2147483647', '2147483647', '9223372036854775807', 'infinity', 'infinity'],
    ['-2147483648', '-2147483648', '-9223372036854775808', '-infinity', '-infinity'],
  ] as const
).map(([months, days, microseconds, text, key]) => ({ months, days, microseconds, text, key }))
const styles = ['postgres', 'iso_8601', 'sql_standard', 'postgres_verbose'] as const

// One column of a trip whose span is a month, and a value the CHECK over it, or its domain's,
// decides; the server gives what each insert becomes.
const refusals: readonly (readonly [string, string])[] = [
  ['rest', 'P30D'],
  ['rest', 'P29DT24H'],
  ['rest', 'P29DT23H59M59.999999S'],
  ['rest', 'infinity'],
  ['rest', '-infinity'],
  ['kept', 'P30D'],
  ['kept', 'P30DT0.000001S'],
  ['kept', 'infinity'],
]

const goText = (text: string): string => JSON.stringify(text)
// Go and Rust negate a literal, so the least 64-bit integer has none.
const goInt64 = (text: string) => (text === '-9223372036854775808' ? 'math.MinInt64' : text)
const rustInt64 = (text: string) => (text === '-9223372036854775808' ? 'i64::MIN' : text)
const goTest = `package trips

import (
	"context"
	"errors"
	"math"
	"os"
	"reflect"
	"testing"

	pgsidpgx "example.com/pgsid-intervals/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-intervals/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func connect(t *testing.T, ctx context.Context) *pgx.Conn {
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	// Every connection reaches the one server session, which keeps the statements prepared before.
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL; RESET IntervalStyle"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	return conn
}

func queries(t *testing.T, ctx context.Context, conn *pgx.Conn) *Queries {
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	return New(connection)
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

${goAlike}
func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	span, back := pgsid.IntervalOf(1, 2, 3), pgsid.IntervalOf(-14, 40, -91806500000)
	rows := []InsertTripParams{
		{N: 101, Span: span, Rest: some(pgsid.IntervalInfinity),
			Spans:  some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Interval]{some(back), {}, some(pgsid.IntervalNegInfinity)})),
			Period: some(public.MustNewSpanrange(pgsid.Inclusive(back), pgsid.Exclusive(span))),
			Kept:   some(public.MustNewBrief(pgsid.IntervalOf(0, 30, 0))), Leg: some(public.MustNewLeg(pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}, public.LegFields{Span: some(span), Note: some("slow")}))},
		{N: 102, Span: pgsid.IntervalNegInfinity},
	}
	for _, row := range rows {
		if err := q.InsertTrip(ctx, row); err != nil {
			t.Fatal(row.N, err)
		}
		// The binary format carries the counts whatever the session's style is.
		for _, style := range []string{${styles.map(goText).join(', ')}} {
			if _, err := conn.Exec(ctx, "SET IntervalStyle = "+style); err != nil {
				t.Fatal(err)
			}
			back, err := q.GetTrip(ctx, GetTripParams{N: some(row.N)})
			if err != nil {
				t.Fatal(row.N, err)
			}
			got, want := reflect.ValueOf(back), reflect.ValueOf(row)
			for index := range want.NumField() {
				name := want.Type().Field(index).Name
				if !alike(got.FieldByName(name).Interface(), want.Field(index).Interface()) {
					t.Errorf("%d: %s read back as %v", row.N, name, got.FieldByName(name))
				}
			}
		}
	}
}

func TestValues(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	for _, c := range []struct {
		value     pgsid.Interval
		text, key string
	}{
${values.map((row) => `		{pgsid.IntervalOf(${row.months}, ${row.days}, ${goInt64(row.microseconds)}), ${goText(row.text)}, ${goText(row.key)}},`).join('\n')}
	} {
		if c.value.String() != c.text || c.value.Key() != c.key || !pgsid.MustParseInterval(c.text).IsIdentical(c.value) {
			t.Errorf("%s with the key %s, not %s with %s", c.value, c.value.Key(), c.text, c.key)
		}
		back, err := q.Echo(ctx, EchoParams{Span: some(c.value)})
		if err != nil || !back.Span.Valid || !back.Span.V.IsIdentical(c.value) {
			t.Errorf("%s read back as %v, %v", c.text, back.Span, err)
		}
		// The simple protocol sends and reads the values as text.
		for _, style := range []string{${styles.map(goText).join(', ')}} {
			if _, err := conn.Exec(ctx, "SET IntervalStyle = "+style); err != nil {
				t.Fatal(err)
			}
			var same bool
			if err := conn.QueryRow(ctx, "SELECT interval_send($1::interval) = interval_send($2::text::interval)", pgx.QueryExecModeSimpleProtocol, c.value, c.text).Scan(&same); err != nil || !same {
				t.Errorf("%s sent as another interval under %s, %v", c.text, style, err)
			}
		}
		for _, style := range []string{"postgres", "iso_8601"} {
			if _, err := conn.Exec(ctx, "SET IntervalStyle = "+style); err != nil {
				t.Fatal(err)
			}
			var read pgsid.Interval
			if err := conn.QueryRow(ctx, "SELECT $1::interval", pgx.QueryExecModeSimpleProtocol, c.value).Scan(&read); err != nil || !read.IsIdentical(c.value) {
				t.Errorf("%s read as %s under %s, %v", c.text, read, style, err)
			}
		}
	}
}

func outcome(err error) string {
	var server *pgconn.PgError
	var violation *pgsid.CheckViolation
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.ConstraintName
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Constraint()
	}
	return "unsent " + err.Error()
}

func TestChecks(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	month := pgsid.IntervalOf(1, 0, 0)
	for index, c := range [][2]string{${refusals.map((row) => `{${row.map(goText).join(', ')}}`).join(', ')}} {
		row := InsertTripParams{N: int32(200 + index), Span: month}
		value := some(pgsid.MustParseInterval(c[1]))
		if c[0] == "rest" {
			row.Rest = value
		} else {
			_, made := public.NewBrief(value.V)
			var refused *pgsid.SQLError
			var server *pgconn.PgError
			_, err := conn.Exec(ctx, "SELECT $1::text::brief", c[1])
			if errors.As(err, &server) != errors.As(made, &refused) || server != nil && server.Message != refused.Message() {
				t.Errorf("%v: made with %v, the server %v", c, made, err)
			}
			row.Kept = some(pgsidtest.Sent[public.Brief](pgtype.IntervalOID, c[1]))
		}
		_, err := conn.Exec(ctx, "INSERT INTO trips (n, span, "+c[0]+") VALUES ($1, $2, $3::text::interval)", 300+index, month, c[1])
		if got, want := outcome(q.InsertTrip(ctx, row)), outcome(err); got != want {
			t.Errorf("%v: the generated query gives %q, the server %q", c, got, want)
		}
	}
}
`
const goMistaken = `package mistaken

import pgsid "github.com/racinette/pgsid/go"

var month, days = pgsid.IntervalOf(1, 0, 0), pgsid.IntervalOf(0, 30, 0)
var same = month == days
var nullable = pgsid.Null[pgsid.Interval]{V: month} == pgsid.Null[pgsid.Interval]{V: days}
var counted map[pgsid.Interval]int
`

const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
use pgsid::{Interval, Settings};

const COLUMNS: &str = "${columns.join(', ')}";

${rustDecoded}
fn code(result: &Result<u64, tokio_postgres::Error>) -> Option<String> {
    result.as_ref().err().map(|error| error.code().unwrap_or_else(|| panic!("{error}")).code().to_owned())
}

fn trip(n: i32, span: Interval) -> Trips {
    Trips { n, span, rest: None, spans: None, period: None, kept: None, leg: None }
}

async fn insert(client: &tokio_postgres::Client, row: &Trips) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            &format!("INSERT INTO trips ({COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)"),
            &[&row.n, &row.span, &row.rest, &row.spans, &row.period, &row.kept, &row.leg],
        )
        .await
}

fn evaluated(row: &Trips) -> Option<String> {
    validate_checks("trips", TripsCheckInput::from(row).evaluate(&Settings::default())).err().map(|error| error.sqlstate().to_owned())
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let known = pgsid::Client::connect(&client, Settings::default()).await.unwrap();
    let mut failures = 0;
    let (span, back) = (Interval::of(1, 2, 3), Interval::of(-14, 40, -91806500000));
    let full = Trips {
        rest: Some(Interval::INFINITY),
        spans: Some(PgArray::new(vec![Some(back), None, Some(Interval::NEG_INFINITY)]).unwrap()),
        period: Some(Spanrange::new(Bound::Included(back), Bound::Excluded(span)).unwrap()),
        kept: Some(Brief::new(Interval::of(0, 30, 0)).unwrap()),
        leg: Some(Leg::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, LegFields { span: Some(span), note: Some("slow".to_owned()) }).unwrap()),
        ..trip(501, span)
    };
    for row in [full, trip(502, Interval::NEG_INFINITY)] {
        insert(&client, &row).await.unwrap();
        // The binary format carries the counts whatever the session's style is.
        for style in [${styles.map(goText).join(', ')}] {
            client.batch_execute(&format!("SET IntervalStyle = {style}")).await.unwrap();
            let back = client.query_one(&format!("SELECT {COLUMNS} FROM trips WHERE n = $1"), &[&row.n]).await.unwrap();
            let back = Trips::from_row(&known, &back).unwrap();
            // Equal intervals can differ, and their texts do not.
            if back != row || format!("{back:?}") != format!("{row:?}") {
                eprintln!("{} read back as {back:?} under {style}", row.n);
                failures += 1;
            }
        }
    }
    client.batch_execute("RESET IntervalStyle").await.unwrap();
    for (value, text, key) in [${values.map((row) => `(Interval::of(${row.months}, ${row.days}, ${rustInt64(row.microseconds)}), ${goText(row.text)}, ${goText(row.key)})`).join(', ')}] {
        let row = client.query_one("SELECT $1::interval, interval_send($1) = interval_send($2::text::interval)", &[&value, &text]).await.unwrap();
        if (value.to_string().as_str(), value.key().as_str()) != (text, key)
            || !Interval::parse(text).unwrap().is_identical(&value)
            || !row.get::<_, Interval>(0).is_identical(&value)
            || !row.get::<_, bool>(1)
        {
            eprintln!("{text} is {value} with the key {} and sent as {row:?}", value.key());
            failures += 1;
        }
    }
    let refusals = [${refusals.map((row) => `(${row.map(goText).join(', ')})`).join(', ')}];
    for (index, (column, text)) in refusals.into_iter().enumerate() {
        let mut row = trip(600 + index as i32, Interval::of(1, 0, 0));
        let value = Interval::parse(text).unwrap();
        match column {
            "rest" => row.rest = Some(value),
            _ => row.kept = Some(unchecked(postgres_types::Type::INTERVAL, value)),
        }
        let (local, stored) = (evaluated(&row), insert(&client, &row).await);
        if local != code(&stored) {
            eprintln!("{column} {text}: evaluated {local:?}, the server answered {stored:?}");
            failures += 1;
        }
    }
    if failures > 0 {
        std::process::exit(1);
    }
    println!("ok");
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  buildTypescriptRuntime()
  root = await mkdtemp(join(tmpdir(), 'pgsid-intervals-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/trips.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/ts/schema }
      queries:
        out:
          queries:
            types: generated/ts/types
            runtime: generated/ts/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-intervals')
  await writeRustCrate(root, 'pgsid-intervals')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = await PGlite.create()
  await db.exec(schema)
  // A key two values share exactly where the server's equality holds.
  const { rows } = await db.query<{ a: string; b: string; equal: boolean }>(
    `SELECT a, b, a::interval = b::interval AS equal
      FROM unnest($1::text[]) AS a, unnest($1::text[]) AS b`,
    [values.map(({ text }) => text)],
  )
  const keys = new Map<string, string>(values.map(({ text, key }) => [text, key]))
  for (const { a, b, equal } of rows) expect(keys.get(a) === keys.get(b), `${a} ${b}`).toBe(equal)
  server = await servePglite(db)
}, 300_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

type Failure = { code?: string; constraint?: string; kind?: string; message?: string }
type Result = { ok: true; value?: unknown } | { ok: false; error: Failure }
type Module = Record<string, (...args: unknown[]) => Promise<Result>>

const loaded = async () => {
  const intervals = (await import(
    typescriptRuntimeModule('pg/interval')
  )) as typeof import('../../packages/runtime/src/pg/interval.js')
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const query: Module = {}
  for (const name of ['InsertTrip', 'GetTrip', 'Echo', 'GetSpan', 'GetSpans', 'GetLeg'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/trips/${name}.ts`)))
  return { ...intervals, query, queryable: await connected(fromPglite(db)) }
}
const under = async <T>(style: string, work: () => Promise<T>): Promise<T> => {
  await db.exec(`SET IntervalStyle = '${style}'`)
  try {
    return await work()
  } finally {
    await db.exec('RESET IntervalStyle')
  }
}
// A row's values by their class and text, which an opaque value holds no field of its own to
// compare by.
const shown = (value: unknown): unknown =>
  value === null || typeof value !== 'object'
    ? value
    : Array.isArray(value)
      ? value.map(shown)
      : isContainer(value)
        ? shown(listsOf(value))
        : value.constructor === Object
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shown(item)]))
          : `${value.constructor.name} ${String(value)}`
const unset = Object.fromEntries(columns.slice(2).map((column) => [column, null]))
const outcome = (result: Result) =>
  result.ok ? 'stored' : `${result.error.code} ${result.error.constraint ?? ''}`

it('writes, reads and checks the values in TypeScript as the server does', async () => {
  const {
    interval,
    intervalInfinity,
    intervalNegInfinity,
    intervalOf,
    parseInterval,
    query,
    queryable,
  } = await loaded()
  const span = must(intervalOf(1, 2, 3n))
  const back = must(intervalOf(-14, 40, -91806500000n))
  for (const row of [
    {
      n: 1,
      span,
      rest: intervalInfinity,
      spans: arrayOf([back, null, intervalNegInfinity]),
      period: rangeOf({
        empty: false,
        lower: { value: back, inclusive: true },
        upper: { value: span, inclusive: false },
      }),
      kept: must(interval({ days: 30 })),
      leg: legOf({ span, note: 'slow' }),
    },
    { n: 2, ...unset, span: intervalNegInfinity },
  ]) {
    expect(await query['insertTrip']!(queryable, row)).toEqual({ ok: true, value: undefined })
    for (const style of ['postgres', 'iso_8601']) {
      const read = await under(style, () => query['getTrip']!(queryable, { n: row.n }))
      if (!read.ok) throw read.error
      expect(shown(read.value), style).toEqual(shown(row))
    }
  }
  const types = await readFile(join(root, 'generated/ts/types/trips/GetTrip.ts'), 'utf8')
  expect(types).toContain('"span": _PgsidPg.Interval;')
  expect(types).toContain('"spans": _PgsidPg.PgArray<_PgsidPg.Interval, 1> | null;')

  for (const [index, { months, days, microseconds, text, key }] of values.entries()) {
    const value = must(intervalOf(Number(months), Number(days), BigInt(microseconds)))
    expect([String(value), value.key()]).toEqual([text, key])
    for (const [offset, style] of styles.entries()) {
      const n = 1000 + index * styles.length + offset
      const sent = await under(style, () =>
        query['insertTrip']!(queryable, { n, ...unset, span: value }),
      )
      expect(sent, `${style} ${text}`).toEqual({ ok: true, value: undefined })
      const { rows } = await db.query(
        'SELECT interval_send(span) = interval_send($2::text::interval) AS same FROM trips WHERE n = $1',
        [n, text],
      )
      expect(rows, `${style} ${text}`).toEqual([{ same: true }])
    }
    expect(shown(await query['echo']!(queryable, { span: value }))).toEqual({
      ok: true,
      value: { span: `Interval ${text}` },
    })
  }

  const month = must(interval({ months: 1 }))
  for (const [index, [column, text]] of refusals.entries()) {
    const value = must(parseInterval(text))
    const stored = await db
      .query(`INSERT INTO trips (n, span, ${column}) VALUES (${50 + index}, '1 mon', '${text}')`)
      .then(
        () => 'stored',
        (error: Failure) => `${error.code} ${error.constraint ?? ''}`,
      )
    const row = { n: 30 + index, ...unset, span: month, [column]: value }
    expect(outcome(await query['insertTrip']!(queryable, row)), `${column} ${text}`).toBe(stored)
  }
  // An array's element and a record's field reach the checks as they are.
  for (const [change, constraint] of [
    [{ spans: arrayOf([must(interval({ months: 1, days: 1 }))]) }, 'trips_first'],
    [{ leg: legOf({ span: must(interval({ microseconds: -1n })), note: null }) }, 'trips_leg'],
  ] as const)
    expect(
      outcome(await query['insertTrip']!(queryable, { n: 70, ...unset, span: month, ...change })),
    ).toBe(`23514 ${constraint}`)
  await expect(
    query['insertTrip']!(queryable, {
      n: 71,
      ...unset,
      span: { months: 1, days: 0, microseconds: 0n },
    }),
  ).rejects.toThrow(/malformed interval/u)
}, 300_000)

it('fails by its name a style no codec reads, of a column, an array and a record', async () => {
  const { interval, intervalOf, query, queryable } = await loaded()
  const span = must(intervalOf(14, 3, 4n))
  expect(
    await query['insertTrip']!(queryable, {
      n: 90,
      ...unset,
      span,
      spans: arrayOf([must(interval({ days: 3, hours: 1 }))]),
      leg: legOf({ span, note: null }),
    }),
  ).toEqual({ ok: true, value: undefined })
  for (const style of ['sql_standard', 'postgres_verbose'])
    for (const name of ['getSpan', 'getSpans', 'getLeg']) {
      const read = await under(style, () => query[name]!(queryable, { n: 90 }))
      expect(read, `${style} ${name}`).toMatchObject({
        ok: false,
        error: { kind: 'conversion', message: expect.stringMatching(/intervalStyle/u) as string },
      })
    }
}, 300_000)

it('reads the payloads in a CHECK, in each target, with no text between', async () => {
  const { interval } = await loaded()
  // The checks decide with every way from a value to its text or its fields taken away.
  const checks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
    string,
    (...args: object[]) => unknown
  >
  const span = must(interval({ months: 1 }))
  const row = {
    n: 1,
    span,
    rest: must(interval({ days: 29 })),
    spans: arrayOf([span]),
    leg: legOf({ span, note: null }),
  }
  const prototype = Object.getPrototypeOf(span) as object
  const taken: (() => void)[] = []
  for (const name of ['toString', 'toJSON', 'key', 'fields', Symbol.toPrimitive]) {
    const method = Object.getOwnPropertyDescriptor(prototype, name)!
    Object.defineProperty(prototype, name, {
      ...method,
      value: () => {
        throw new Error(`a check formats a value: ${String(name)}`)
      },
    })
    taken.push(() => Object.defineProperty(prototype, name, method))
  }
  try {
    expect(() => String(span)).toThrow('formats')
    expect(checks['validatePublicTripsChecks']!({}, row)).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'trips_rest' },
    })
  } finally {
    for (const restore of taken) restore()
  }
  const typescript = await readFile(
    join(root, 'generated/ts/schema/pgsid/check-runtime.ts'),
    'utf8',
  )
  const go = await readFile(join(root, 'generated/go/schema/public/checks.go'), 'utf8')
  const rust =
    (await readFile(join(root, 'src/db/public.rs'), 'utf8')) +
    (await readFile(join(root, 'src/db/pgsid/checks.rs'), 'utf8'))
  const adapter = /export function checkRustInterval\([^]*?\n\}/u.exec(typescript)![0]
  expect(adapter).toContain('_checkRustInterval.wrapInterval(value)')
  expect(adapter).not.toMatch(/FromText|IsoText|make\w+Value|toString|String\(/u)
  const converter = /func checkPublicInterval\([^]*?\n\}/u.exec(go)![0]
  expect(converter).toContain('pgsid.WrapInterval(value)')
  expect(converter).not.toMatch(/FromText|IsoText|String\(\)|Parse/u)
  expect(rust).toContain('::pgsid::wrap::interval')
  expect(rust).not.toMatch(/interval_from_(?:iso_)?text|interval_iso_text/u)
}, 120_000)

it('takes an interval alone where a program is compiled in TypeScript', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { InsertTripParams } from './generated/ts/types/trips/InsertTrip.js'
declare const trip: InsertTripParams
export const right: InsertTripParams = { ...trip, span: pg.must(pg.interval({ days: 1 })) }
// @ts-expect-error an object of counts is no interval
export const counts: InsertTripParams = { ...trip, span: { months: 1, days: 0, microseconds: 0n } }
// @ts-expect-error nor is a text
export const text: InsertTripParams = { ...trip, span: 'P1D' }
// @ts-expect-error a count of microseconds is a bigint
pg.interval({ microseconds: 1 })
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 120_000)

const goEnvironment = {
  ...process.env,
  GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
  GOTOOLCHAIN: 'local',
}
it.skipIf(!goAvailable)(
  'writes, reads and checks the values in Go as the server does',
  async () => {
    await writeFile(join(root, 'generated/go/queries/trips/trips_test.go'), goTest)
    const result = await promisify(execFile)(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/...'],
      {
        cwd: root,
        env: {
          ...goEnvironment,
          PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
    // An interval, and what holds one, has no == and is no key of a map.
    await mkdir(join(root, 'mistaken'))
    await writeFile(join(root, 'mistaken/mistaken.go'), goMistaken)
    const built = await promisify(execFile)(goBinary, ['build', '-mod=readonly', './mistaken'], {
      cwd: root,
      env: goEnvironment,
    }).then(
      () => 'built',
      (error: { stderr: string }) => error.stderr,
    )
    expect(built).toMatch(/invalid operation: month == days/u)
    expect(built).toMatch(/invalid operation: pgsid\.Null\[pgsid\.Interval\]/u)
    expect(built).toMatch(/invalid map key type pgsid\.Interval/u)
  },
  300_000,
)

it.skipIf(!cargoAvailable)(
  'writes, reads and checks the values in Rust as the server does',
  async () => {
    await writeFile(join(root, 'src', 'main.rs'), rustMain)
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
  },
  1_000_000,
)
