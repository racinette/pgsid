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
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { connected } from '../support/connected.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf, isContainer, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf, rangeOf } from '../support/typescript-ranges.js'
import { compositeOf } from '../support/typescript-composites.js'

// The date, time and timetz of each target in generated code against the server: columns, nullable
// columns, arrays with a NULL element, a range, a multirange, a domain and a record of them are
// written and read back unchanged; the CHECKs over them decide as the server does, reading each
// value's payload as it is; the texts and keys of the values are the same in the three targets; and
// a date the server holds but refuses to read is read, sent back as the same bytes and refused
// before it is sent where a query writes it.
const shiftOf = (fields: object) => compositeOf('public.shift', ['day', 'opens', 'closes'], fields)
const schema = `CREATE DOMAIN workday AS date CONSTRAINT workday_weekday CHECK (extract(isodow FROM VALUE) < 6);
CREATE TYPE shift AS (day date, opens time, closes timetz);
CREATE TABLE plans (
  n int PRIMARY KEY,
  day date NOT NULL,
  until date,
  clock time,
  zoned timetz,
  days date[],
  clocks time[],
  zones timetz[],
  span daterange,
  spans datemultirange,
  office workday,
  shift shift,
  CONSTRAINT plans_order CHECK (until >= day),
  CONSTRAINT plans_morning CHECK (clock < '12:00'),
  CONSTRAINT plans_late CHECK (zoned > '01:00:00+00'),
  CONSTRAINT plans_modern CHECK (lower(span) >= '2000-01-01'),
  CONSTRAINT plans_first CHECK (days[1] < '3000-01-01'),
  CONSTRAINT plans_opens CHECK ((shift).opens >= '06:00')
);
`
const queries = `-- name: InsertPlan :exec
INSERT INTO plans (n, day, until, clock, zoned, days, clocks, zones, span, spans, office, shift) VALUES (@n, @day, @until, @clock, @zoned, @days, @clocks, @zones, @span, @spans, @office, @shift);
-- name: GetPlan :one
SELECT n, day, until, clock, zoned, days, clocks, zones, span, spans, office, shift FROM plans WHERE n = @n;
-- name: Echo :one
SELECT @day::date AS day, @clock::time AS clock, @zoned::timetz AS zoned, @day::date::text AS day_text, @clock::time::text AS clock_text, @zoned::timetz::text AS zoned_text;
-- name: HeldDate :one
SELECT ('4714-11-24 00:00:00+00 BC'::timestamptz)::date AS held;
`

// Each value's canonical text, which is its key, and the server's text for it.
const texts = {
  date: [
    ['2000-01-01', '2000-01-01'],
    ['2026-12-20', '2026-12-20'],
    ['0001-01-01', '0001-01-01'],
    ['0000-12-31', '0001-12-31 BC'],
    ['-004713-11-24', '4714-11-24 BC'],
    ['+5874897-12-31', '5874897-12-31'],
    ['+010000-01-01', '10000-01-01'],
    ['infinity', 'infinity'],
    ['-infinity', '-infinity'],
  ],
  time: [
    ['00:00:00.000000', '00:00:00'],
    ['24:00:00.000000', '24:00:00'],
    ['23:59:59.999999', '23:59:59.999999'],
    ['10:11:12.500000', '10:11:12.5'],
  ],
  timetz: [
    ['10:11:12.000000+02:00', '10:11:12+02'],
    ['10:11:12.000000-05:30', '10:11:12-05:30'],
    ['10:11:12.000000+05:30:15', '10:11:12+05:30:15'],
    ['24:00:00.000000-15:59:59', '24:00:00-15:59:59'],
    ['00:00:00.000000+15:59:59', '00:00:00+15:59:59'],
  ],
} as const
type Family = keyof typeof texts
// The families side by side, the shorter lists repeated.
const echoes = texts.date.map((date, index) => ({
  date,
  time: texts.time[index % texts.time.length]!,
  timetz: texts.timetz[index % texts.timetz.length]!,
}))
const quoted = (rows: readonly (readonly string[])[]) =>
  rows.map((row) => `{${row.map((text) => JSON.stringify(text)).join(', ')}}`).join(', ')

// One column of a plan and a value the CHECK over it, or its domain's, decides; the server gives
// what each insert becomes.
const refusals: readonly (readonly [string, string])[] = [
  ['until', '2026-12-19'],
  ['until', '-infinity'],
  ['until', 'infinity'],
  ['clock', '12:00:00.000000'],
  ['clock', '11:59:59.999999'],
  ['zoned', '02:00:00.000000+01:00'],
  ['zoned', '02:00:00.000000+00:59'],
  ['office', '2026-12-20'],
  ['office', '2026-12-21'],
]

const goTest = `package plans

import (
	"context"
	"encoding/hex"
	"errors"
	"os"
	"reflect"
	"testing"

	pgsidpgx "example.com/pgsid-date-time/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-date-time/generated/go/schema/public"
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
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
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
	day, noon, zoned := pgsid.MustNewDate, pgsid.MustNewTime(9, 30, 0, 1), pgsid.MustNewTimetz(9, 30, 0, 0, 19815)
	quarter := pgsid.MustNewDateRange(pgsid.Inclusive(day(2026, 1, 1)), pgsid.Exclusive(day(2026, 4, 1)))
	rows := []InsertPlanParams{
		{N: 101, Day: day(2026, 12, 21), Until: some(pgsid.DateInfinity), Clock: some(noon), Zoned: some(zoned),
			Days:   some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Date]{some(day(-43, 3, 15)), {}, some(pgsid.DateNegInfinity)})),
			Clocks: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Time]{some(pgsid.MustNewTime(24, 0, 0, 0)), {}})),
			Zones:  some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Timetz]{some(zoned), {}})),
			Span:   some(quarter), Spans: some(pgsid.NewDateMultirange([]pgsid.DateRange{quarter})), Office: some(public.MustNewWorkday(pgsid.Settings{}, day(2026, 12, 21))),
			Shift: some(public.NewShift(public.ShiftFields{Day: some(day(2026, 12, 21)), Opens: some(noon), Closes: some(zoned)}))},
		{N: 102, Day: pgsid.DateNegInfinity},
	}
	for _, row := range rows {
		if err := q.InsertPlan(ctx, row); err != nil {
			t.Fatal(row.N, err)
		}
		back, err := q.GetPlan(ctx, GetPlanParams{N: some(row.N)})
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
	// A nullable value scans into a pgsid.Null of it.
	var null pgsid.Null[pgsid.Date]
	if err := conn.QueryRow(ctx, "SELECT NULL::date").Scan(&null); err != nil || null.Valid {
		t.Fatalf("NULL read as %v, %v", null, err)
	}
	if err := conn.QueryRow(ctx, "SELECT '2026-12-20'::date").Scan(&null); err != nil || null != some(day(2026, 12, 20)) {
		t.Fatalf("a date read as %v, %v", null, err)
	}
}

func TestTexts(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	for _, c := range []struct{ day, clock, zoned [2]string }{
${echoes.map((row) => `		{[2]string${quoted([row.date])}, [2]string${quoted([row.time])}, [2]string${quoted([row.timetz])}},`).join('\n')}
	} {
		day, clock, zoned := pgsid.MustParseDate(c.day[0]), pgsid.MustParseTime(c.clock[0]), pgsid.MustParseTimetz(c.zoned[0])
		if day.Key() != c.day[0] || clock.Key() != c.clock[0] || zoned.Key() != c.zoned[0] {
			t.Errorf("keys %s %s %s", day.Key(), clock.Key(), zoned.Key())
		}
		back, err := q.Echo(ctx, EchoParams{Day: some(day), Clock: some(clock), Zoned: some(zoned)})
		if err != nil {
			t.Fatal(err)
		}
		if back.Day != some(day) || back.Clock != some(clock) || back.Zoned != some(zoned) {
			t.Errorf("read back as %v %v %v", back.Day, back.Clock, back.Zoned)
		}
		if back.DayText != some(c.day[1]) || back.ClockText != some(c.clock[1]) || back.ZonedText != some(c.zoned[1]) {
			t.Errorf("sent as %v %v %v", back.DayText, back.ClockText, back.ZonedText)
		}
		// The simple protocol sends and reads the values as text.
		var text [3]string
		if err := conn.QueryRow(ctx, "SELECT $1::date::text, $2::time::text, $3::timetz::text", pgx.QueryExecModeSimpleProtocol, day, clock, zoned).Scan(&text[0], &text[1], &text[2]); err != nil || text != [3]string{c.day[1], c.clock[1], c.zoned[1]} {
			t.Errorf("sent as text %v, %v", text, err)
		}
	}
}

func outcome(err error) string {
	var server *pgconn.PgError
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.ConstraintName
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Constraint()
	case errors.As(err, &refused):
		return refused.SQLState() + " " + pgsidtest.Violated(refused)
	}
	return "unsent " + err.Error()
}

func TestChecks(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	day := pgsid.MustNewDate(2026, 12, 20)
	for index, c := range [][2]string{${quoted(refusals)}} {
		row := InsertPlanParams{N: int32(200 + index), Day: day}
		var refused error
		switch c[0] {
		case "until":
			row.Until = some(pgsid.MustParseDate(c[1]))
		case "clock":
			row.Clock = some(pgsid.MustParseTime(c[1]))
		case "zoned":
			row.Zoned = some(pgsid.MustParseTimetz(c[1]))
		case "office":
			office, err := public.NewWorkday(pgsid.Settings{}, pgsid.MustParseDate(c[1]))
			row.Office, refused = some(office), err
		}
		_, err := conn.Exec(ctx, "INSERT INTO plans (n, day, "+c[0]+") VALUES ($1, $2, $3::text::"+map[string]string{"until": "date", "clock": "time", "zoned": "timetz", "office": "workday"}[c[0]]+")", 300+index, day, c[1])
		if refused == nil {
			refused = q.InsertPlan(ctx, row)
		}
		if got, want := outcome(refused), outcome(err); got != want {
			t.Errorf("%v: the generated code gives %q, the server %q", c, got, want)
		}
	}
}

func TestHeldDate(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	if _, err := conn.Exec(ctx, "SET TimeZone = '-167.999'"); err != nil {
		t.Fatal(err)
	}
	read, err := q.HeldDate(ctx)
	var bytes string
	bytesErr := conn.QueryRow(ctx, "SELECT encode(date_send(('4714-11-24 00:00:00+00 BC'::timestamptz)::date), 'hex')").Scan(&bytes)
	if _, reset := conn.Exec(ctx, "SET TimeZone = 'UTC'"); err != nil || bytesErr != nil || reset != nil {
		t.Fatal(err, bytesErr, reset)
	}
	held := read.Held
	if year, month, date, ok := held.YMD(); !ok || year != -4713 || month != 11 || date != 17 || held.String() != "-004713-11-17" {
		t.Fatalf("held as %s", held)
	}
	sent, err := conn.TypeMap().Encode(pgtype.DateOID, pgtype.BinaryFormatCode, held, nil)
	if err != nil || hex.EncodeToString(sent) != bytes {
		t.Errorf("sent as %x, %v, the server's %s", sent, err, bytes)
	}
	_, err = conn.Exec(ctx, "INSERT INTO plans (n, day) VALUES (400, $1)", held)
	if want := outcome(err); want != "22008 " || outcome(q.InsertPlan(ctx, InsertPlanParams{N: 401, Day: held})) != want {
		t.Errorf("the server gives %q, the generated query %q", want, outcome(q.InsertPlan(ctx, InsertPlanParams{N: 401, Day: held})))
	}
}
`

const rustTexts = (family: Family) =>
  `[${texts[family].map(([text, server]) => `(${JSON.stringify(text)}, ${JSON.stringify(server)})`).join(', ')}]`
const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
use pgsid::{Date, Settings, Time, Timetz};

${rustDecoded}
fn code(result: &Result<u64, tokio_postgres::Error>) -> Option<String> {
    result.as_ref().err().map(|error| error.code().unwrap_or_else(|| panic!("{error}")).code().to_owned())
}

fn plan(n: i32, day: Date) -> Plans {
    Plans { n, day, until: None, clock: None, zoned: None, days: None, clocks: None, zones: None, span: None, spans: None, office: None, shift: None }
}

async fn insert(client: &tokio_postgres::Client, row: &Plans) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO plans (n, day, until, clock, zoned, days, clocks, zones, span, spans, office, shift) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
            &[&row.n, &row.day, &row.until, &row.clock, &row.zoned, &row.days, &row.clocks, &row.zones, &row.span, &row.spans, &row.office, &row.shift],
        )
        .await
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let mut failures = 0;
    let day = |year, month, date| Date::new(year, month, date).unwrap();
    let clock = Time::new(9, 30, 0, 1).unwrap();
    let zoned = Timetz::new(9, 30, 0, 0, 19815).unwrap();
    let quarter = DateRange::new(Bound::Included(day(2026, 1, 1)), Bound::Excluded(day(2026, 4, 1))).unwrap();
    let full = Plans {
        until: Some(Date::INFINITY),
        clock: Some(clock),
        zoned: Some(zoned),
        days: Some(PgArray::new(vec![Some(day(-43, 3, 15)), None, Some(Date::NEG_INFINITY)]).unwrap()),
        clocks: Some(PgArray::new(vec![Some(Time::new(24, 0, 0, 0).unwrap()), None]).unwrap()),
        zones: Some(PgArray::new(vec![Some(zoned), None]).unwrap()),
        span: Some(quarter.clone()),
        spans: Some(DateMultirange::new(vec![quarter])),
        office: Some(Workday::new(&Settings::default(), day(2026, 12, 21)).unwrap()),
        shift: Some(Shift::new(ShiftFields { day: Some(day(2026, 12, 21)), opens: Some(clock), closes: Some(zoned) })),
        ..plan(501, day(2026, 12, 21))
    };
    for row in [full, plan(502, Date::NEG_INFINITY)] {
        insert(&client, &row).await.unwrap();
        let back = Plans::from_row(&client.query_one("SELECT n, day, until, clock, zoned, days, clocks, zones, span, spans, office, shift FROM plans WHERE n = $1", &[&row.n]).await.unwrap()).unwrap();
        if back != row {
            eprintln!("{} read back as {back:?}", row.n);
            failures += 1;
        }
    }
    for (text, server) in ${rustTexts('date')} {
        let value = Date::parse(text).unwrap();
        let row = client.query_one("SELECT $1::date, $1::date::text", &[&value]).await.unwrap();
        if value.key() != text || row.get::<_, Date>(0) != value || row.get::<_, String>(1) != server {
            eprintln!("{text} sent as {row:?}");
            failures += 1;
        }
    }
    for (text, server) in ${rustTexts('time')} {
        let value = Time::parse(text).unwrap();
        let row = client.query_one("SELECT $1::time, $1::time::text", &[&value]).await.unwrap();
        if value.key() != text || row.get::<_, Time>(0) != value || row.get::<_, String>(1) != server {
            eprintln!("{text} sent as {row:?}");
            failures += 1;
        }
    }
    for (text, server) in ${rustTexts('timetz')} {
        let value = Timetz::parse(text).unwrap();
        let row = client.query_one("SELECT $1::timetz, $1::timetz::text", &[&value]).await.unwrap();
        if value.key() != text || row.get::<_, Timetz>(0) != value || row.get::<_, String>(1) != server {
            eprintln!("{text} sent as {row:?}");
            failures += 1;
        }
    }
    let refusals = [${refusals.map((row) => `(${row.map((text) => JSON.stringify(text)).join(', ')})`).join(', ')}];
    for (index, (column, text)) in refusals.into_iter().enumerate() {
        let mut row = plan(600 + index as i32, day(2026, 12, 20));
        match column {
            "until" => row.until = Some(Date::parse(text).unwrap()),
            "clock" => row.clock = Some(Time::parse(text).unwrap()),
            "zoned" => row.zoned = Some(Timetz::parse(text).unwrap()),
            _ => row.office = Some(unchecked(postgres_types::Type::DATE, Date::parse(text).unwrap())),
        }
        let evaluations = PlansCheckInput::from(&row).evaluate(&Settings::default());
        let local = validate_checks("plans", evaluations.clone()).err().map(|error| error.sqlstate().to_owned());
        let stored = insert(&client, &row).await;
        if local != code(&stored) {
            eprintln!("{column} {text}: evaluated {local:?} from {evaluations:?}, the server answered {stored:?}");
            failures += 1;
        }
    }
    // The binary format carries a date whatever the session's style is.
    client.batch_execute("SET DateStyle = 'SQL, DMY'").await.unwrap();
    let styled: Date = client.query_one("SELECT '2026-12-20'::date", &[]).await.unwrap().get(0);
    client.batch_execute("RESET DateStyle; SET TimeZone = '-167.999'").await.unwrap();
    let held: Date = client.query_one("SELECT ('4714-11-24 00:00:00+00 BC'::timestamptz)::date", &[]).await.unwrap().get(0);
    client.batch_execute("SET TimeZone = 'UTC'").await.unwrap();
    if styled != day(2026, 12, 20) || held.ymd() != Some((-4713, 11, 17)) || held.to_string() != "-004713-11-17" {
        eprintln!("read as {styled} and {held}");
        failures += 1;
    }
    let row = plan(700, held);
    let local = validate_checks("plans", PlansCheckInput::from(&row).evaluate(&Settings::default())).err().map(|error| error.sqlstate().to_owned());
    let stored = insert(&client, &row).await;
    if code(&stored).as_deref() != Some("22008") || local != code(&stored) {
        eprintln!("a held date evaluated as {local:?}, the server answered {stored:?}");
        failures += 1;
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-date-time-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/plans.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-date-time')
  await writeRustCrate(root, 'pgsid-date-time')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = await PGlite.create()
  await db.exec(schema)
  await db.exec("SET TimeZone = 'UTC'")
  server = await servePglite(db)
}, 300_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

type Failure = { code?: string; constraint?: string; message?: string }
type Result = { ok: true; value?: unknown } | { ok: false; error: Failure }
type Module = Record<string, (...args: unknown[]) => Promise<Result>>

const loaded = async () => {
  const pg = {
    must,
    ...((await import(
      typescriptRuntimeModule('pg/date')
    )) as typeof import('../../packages/runtime/src/pg/date.js')),
    ...((await import(
      typescriptRuntimeModule('pg/time')
    )) as typeof import('../../packages/runtime/src/pg/time.js')),
    ...((await import(
      typescriptRuntimeModule('pg/timetz')
    )) as typeof import('../../packages/runtime/src/pg/timetz.js')),
  }
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const query: Module = {}
  for (const name of ['InsertPlan', 'GetPlan', 'Echo', 'HeldDate'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/plans/${name}.ts`)))
  return { pg, query, queryable: await connected(fromPglite(db)) }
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
const unset = {
  until: null,
  clock: null,
  zoned: null,
  days: null,
  clocks: null,
  zones: null,
  span: null,
  spans: null,
  office: null,
  shift: null,
}
const outcome = (result: Result) =>
  result.ok ? 'stored' : `${result.error.code} ${result.error.constraint ?? ''}`
const insertedAs = async (n: number, column: string, text: string) =>
  db.query(`INSERT INTO plans (n, day, ${column}) VALUES (${n}, '2026-12-20', '${text}')`).then(
    () => 'stored',
    (error: Failure) => `${error.code} ${error.constraint ?? ''}`,
  )

it('writes, reads and checks the values in TypeScript as the server does', async () => {
  const { pg, query, queryable } = await loaded()
  const day = (...parts: Parameters<typeof pg.date>) => pg.must(pg.date(...parts))
  const clock = pg.must(pg.time(9, 30, 0, 1))
  const zoned = pg.must(pg.timetz(9, 30, 0, 0, 19815))
  const until = (from: unknown) =>
    rangeOf({
      empty: false,
      lower: { value: from, inclusive: true },
      upper: { value: day(2026, 4, 1), inclusive: false },
    })
  const quarter = until(day(2026, 1, 1))
  for (const row of [
    {
      n: 1,
      day: day(2026, 12, 21),
      until: pg.dateInfinity,
      clock,
      zoned,
      days: arrayOf([day(-43, 3, 15), null, pg.dateNegInfinity]),
      clocks: arrayOf([pg.must(pg.time(24)), null]),
      zones: arrayOf([zoned, null]),
      span: quarter,
      spans: multirangeOf([quarter]),
      office: day(2026, 12, 21),
      shift: shiftOf({ day: day(2026, 12, 21), opens: clock, closes: zoned }),
    },
    { n: 2, day: pg.dateNegInfinity, ...unset },
  ]) {
    expect(await query['insertPlan']!(queryable, row)).toEqual({ ok: true, value: undefined })
    const back = await query['getPlan']!(queryable, { n: row.n })
    if (!back.ok) throw back.error
    expect(shown(back.value)).toEqual(shown(row))
  }
  const types = await readFile(join(root, 'generated/ts/types/plans/GetPlan.ts'), 'utf8')
  expect(types).toContain('"until": _PgsidPg.Date | null;')
  expect(types).toContain('"clocks": _PgsidPg.PgArray<_PgsidPg.Time, 1> | null;')
  expect(types).toContain('"zoned": _PgsidPg.Timetz | null;')

  for (const row of echoes) {
    const values = {
      day: pg.must(pg.parseDate(row.date[0])),
      clock: pg.must(pg.parseTime(row.time[0])),
      zoned: pg.must(pg.parseTimetz(row.timetz[0])),
    }
    expect(Object.values(values).map((value) => value.key())).toEqual([
      row.date[0],
      row.time[0],
      row.timetz[0],
    ])
    const back = (await query['echo']!(queryable, values)) as { value: object }
    expect(shown(back.value)).toEqual({
      ...(shown(values) as object),
      day_text: row.date[1],
      clock_text: row.time[1],
      zoned_text: row.timetz[1],
    })
  }

  for (const [index, [column, text]] of refusals.entries()) {
    const value =
      column === 'clock'
        ? pg.must(pg.parseTime(text))
        : column === 'zoned'
          ? pg.must(pg.parseTimetz(text))
          : pg.must(pg.parseDate(text))
    const result = await query['insertPlan']!(queryable, {
      n: 30 + index,
      day: day(2026, 12, 20),
      ...unset,
      [column]: value,
    })
    expect(outcome(result), `${column} ${text}`).toBe(await insertedAs(50 + index, column, text))
  }
  // An array's element, a range's bound and a record's field reach the checks as they are.
  for (const [column, value, constraint] of [
    ['days', arrayOf([day(3000, 1, 1)]), 'plans_first'],
    ['span', until(day(1999, 1, 1)), 'plans_modern'],
    ['shift', shiftOf({ day: null, opens: pg.must(pg.time(5)), closes: null }), 'plans_opens'],
  ] as const)
    expect(
      outcome(
        await query['insertPlan']!(queryable, {
          n: 70,
          day: day(2026, 12, 20),
          ...unset,
          [column]: value,
        }),
      ),
    ).toBe(`23514 ${constraint}`)
}, 300_000)

it('reads a date the server holds and refuses in TypeScript, and names the style it cannot read', async () => {
  const { pg, query, queryable } = await loaded()
  await db.exec("SET TimeZone = '-167.999'")
  const read = (await query['heldDate']!(queryable).finally(() =>
    db.exec("SET TimeZone = 'UTC'"),
  )) as { value: { held: typeof pg.dateInfinity } }
  expect(read).toMatchObject({ ok: true })
  const held = read.value.held
  expect(held.ymd()).toEqual({ year: -4713, month: 11, day: 17 })
  const server = (await db.query("SELECT '4714-11-17 BC'::text::date").then(
    () => undefined,
    (error: Failure) => error,
  ))!
  const quarter = rangeOf({ empty: false, lower: { value: held, inclusive: true }, upper: null })
  for (const change of [
    { day: held },
    { days: arrayOf([null, held]) },
    { span: quarter },
    { spans: multirangeOf([quarter]) },
    { office: held },
    { shift: shiftOf({ day: held, opens: null, closes: null }) },
  ]) {
    const result = await query['insertPlan']!(queryable, {
      n: 80,
      day: pg.must(pg.date(2026, 12, 20)),
      ...unset,
      ...change,
    })
    expect(result, Object.keys(change)[0]).toMatchObject({
      ok: false,
      error: { code: '22008', message: expect.stringContaining(server.message!) },
    })
  }

  await db.exec("SET DateStyle = 'SQL, DMY'")
  const styled = (await query['getPlan']!(queryable, { n: 1 }).finally(() =>
    db.exec('RESET DateStyle'),
  )) as { ok: false; error: { kind: string; message: string } }
  expect(styled.ok).toBe(false)
  expect(styled.error.kind).toBe('conversion')
  expect(styled.error.message).toMatch(/dateStyle/u)
}, 300_000)

it('reads the payloads in a CHECK, in each target, with no text between', async () => {
  const { pg } = await loaded()
  // The checks decide with every way from a value to its text or its fields taken away.
  const checks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
    string,
    (settings: object, row: object) => unknown
  >
  const row = {
    n: 1,
    day: pg.must(pg.date(2026, 12, 20)),
    until: pg.must(pg.date(2026, 12, 19)),
    clock: pg.must(pg.time(9)),
    zoned: pg.must(pg.timetz(9, 0, 0, 0, 0)),
    days: arrayOf([pg.must(pg.date(2026, 1, 1))]),
  }
  const values = [row.day, row.clock, row.zoned]
  const names = ['toString', 'toJSON', 'key', 'ymd', 'fields', Symbol.toPrimitive]
  const taken: (() => void)[] = []
  for (const prototype of values.map((value) => Object.getPrototypeOf(value) as object))
    for (const name of names) {
      const method = Object.getOwnPropertyDescriptor(prototype, name)
      if (!method) continue
      Object.defineProperty(prototype, name, {
        ...method,
        value: () => {
          throw new Error(`a check formats a value: ${String(name)}`)
        },
      })
      taken.push(() => Object.defineProperty(prototype, name, method))
    }
  try {
    expect(() => String(row.day)).toThrow('formats')
    expect(checks['validatePublicPlansChecks']!({}, row)).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'plans_order' },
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
  for (const name of ['Date', 'Time', 'Timetz']) {
    const adapter = new RegExp(`export function checkRust${name}\\([^]*?\\n\\}`, 'u').exec(
      typescript,
    )![0]
    expect(adapter).toContain(`_checkRust${name}.wrap${name}(value)`)
    expect(adapter).not.toMatch(/FromText|IsoText|make\w+Value|toString|String\(/u)
    const converter = new RegExp(`func checkPublic${name}\\([^]*?\\n\\}`, 'u').exec(go)![0]
    expect(converter).toContain(`pgsid.Wrap${name}(value)`)
    expect(converter).not.toMatch(/FromText|IsoText|String\(\)|Parse|Make\w+Value/u)
    expect(rust).toContain(`::pgsid::wrap::${name.toLowerCase()}`)
    expect(rust).not.toMatch(new RegExp(`make_(stored_)?${name.toLowerCase()}_value`, 'u'))
  }
})

it.skipIf(!goAvailable)(
  'writes, reads and checks the values in Go as the server does',
  async () => {
    await writeFile(join(root, 'generated/go/queries/plans/plans_test.go'), goTest)
    const result = await promisify(execFile)(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/...'],
      {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
          PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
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
