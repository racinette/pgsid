import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import { goAlike } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { timestamptzModule } from '../support/timestamptz-module.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { connected } from '../support/connected.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf, isContainer, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf, rangeOf } from '../support/typescript-ranges.js'
import { compositeOf } from '../support/typescript-composites.js'

// The timestamp and timestamptz of each target in generated code against the server: columns,
// nullable columns, arrays with a NULL element, ranges, a multirange, a domain and a record of them
// are written and read back unchanged; the CHECKs over them decide as the server does, reading each
// value's payload as it is; the texts, the keys and the counts of the values are the same in the
// three targets; a moment the server holds but refuses to read is read, sent back as the same bytes
// and refused before it is sent where a query writes it; and one type is no other where a program
// is compiled.
const visitOf = (fields: object) => compositeOf('public.visit', ['seen', 'planned'], fields)
const schema = `CREATE DOMAIN modern AS timestamptz CONSTRAINT modern_floor CHECK (VALUE >= '2000-01-01 00:00:00+00');
CREATE TYPE visit AS (seen timestamptz, planned timestamp);
CREATE TABLE stays (
  n int PRIMARY KEY,
  opened timestamptz NOT NULL,
  closed timestamptz,
  planned timestamp,
  instants timestamptz[],
  locals timestamp[],
  span tstzrange,
  spans tstzmultirange,
  plan tsrange,
  first modern,
  visit visit,
  CONSTRAINT stays_order CHECK (closed >= opened),
  CONSTRAINT stays_planned CHECK (planned < '2100-01-01'),
  CONSTRAINT stays_first CHECK (instants[1] < '3000-01-01 00:00:00+00'),
  CONSTRAINT stays_span CHECK (lower(span) >= '2000-01-01 00:00:00+00'),
  CONSTRAINT stays_visit CHECK ((visit).planned >= '2000-01-01')
);
`
const columns = [
  'n',
  'opened',
  'closed',
  'planned',
  'instants',
  'locals',
  'span',
  'spans',
  'plan',
  'first',
  'visit',
] as const
const queries = `-- name: InsertStay :exec
INSERT INTO stays (${columns.join(', ')}) VALUES (${columns.map((name) => `@${name}`).join(', ')});
-- name: GetStay :one
SELECT ${columns.join(', ')} FROM stays WHERE n = @n;
-- name: Echo :one
SELECT @planned::timestamp AS planned, @seen::timestamptz AS seen, @planned::timestamp::text AS planned_text, @seen::timestamptz::text AS seen_text;
-- name: Held :one
SELECT '294276-12-31 23:59:59.6'::timestamp::timestamp(0) AS planned, '294276-12-31 23:59:59.6+00'::timestamptz::timestamptz(0) AS seen;
`

// Each value's canonical text, which is its key and to which an instant adds Z, the server's text
// for the timestamp, and the instant's count from the Unix epoch.
const moments = [
  ['2026-12-20T10:11:12.500000', '2026-12-20 10:11:12.5', '1797761472500000'],
  ['2000-01-01T00:00:00.000000', '2000-01-01 00:00:00', '946684800000000'],
  ['2000-01-01T00:00:00.000001', '2000-01-01 00:00:00.000001', '946684800000001'],
  ['1999-12-31T23:59:59.999999', '1999-12-31 23:59:59.999999', '946684799999999'],
  ['1970-01-01T00:00:00.000000', '1970-01-01 00:00:00', '0'],
  ['1970-01-01T00:00:00.000001', '1970-01-01 00:00:00.000001', '1'],
  ['1969-12-31T23:59:59.999999', '1969-12-31 23:59:59.999999', '-1'],
  ['-000043-03-15T01:02:03.000004', '0044-03-15 01:02:03.000004 BC', '-63517820276999996'],
  ['+010000-01-01T00:00:00.000000', '10000-01-01 00:00:00', '253402300800000000'],
  ['-004713-11-24T00:00:00.000000', '4714-11-24 00:00:00 BC', '-210866803200000000'],
  ['+294247-01-10T04:00:54.775807', '294247-01-10 04:00:54.775807', '9223372036854775807'],
  ['+294276-12-31T23:59:59.999999', '294276-12-31 23:59:59.999999', '9224318015999999999'],
  ['infinity', 'infinity', 'Infinity'],
  ['-infinity', '-infinity', '-Infinity'],
].map(([text, server, epoch]) => {
  const finite = !text!.endsWith('infinity')
  return {
    text: text!,
    server: server!,
    epoch: epoch!,
    zoned: finite ? `${text}Z` : text!,
    zonedServer: finite ? server!.replace(/( BC)?$/u, (era) => `+00${era}`) : server!,
  }
})

// One column of a stay and a value the CHECK over it, or its domain's, decides; the server gives
// what each insert becomes.
const refusals: readonly (readonly [string, string])[] = [
  ['closed', '2026-12-20T09:59:59.999999Z'],
  ['closed', '2026-12-20T10:00:00.000000Z'],
  ['closed', '-infinity'],
  ['closed', 'infinity'],
  ['planned', '2099-12-31T23:59:59.999999'],
  ['planned', '2100-01-01T00:00:00.000000'],
  ['planned', '-infinity'],
  ['first', '1999-12-31T23:59:59.999999Z'],
  ['first', '2000-01-01T00:00:00.000000Z'],
]
const opened = '2026-12-20T10:00:00Z'

const goText = (text: string): string => JSON.stringify(text)
const goTest = `package stays

import (
	"context"
	"encoding/hex"
	"errors"
	"os"
	"reflect"
	"testing"

	pgsidpgx "example.com/pgsid-timestamps/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-timestamps/generated/go/schema/public"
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
	seen, local := pgsid.MustParseTimestamptz("2026-12-20T10:11:12.5+05:30"), pgsid.MustNewTimestamp(-43, 3, 15, 1, 2, 3, 4)
	stay := pgsid.MustNewTstzRange(pgsid.Inclusive(seen), pgsid.Exclusive(pgsid.TimestamptzInfinity))
	planned := pgsid.MustNewTimestamp(2026, 12, 20, 9, 30, 0, 1)
	rows := []InsertStayParams{
		{N: 101, Opened: seen, Closed: some(pgsid.TimestamptzInfinity), Planned: some(local),
			Instants: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Timestamptz]{some(seen), {}, some(pgsid.TimestamptzNegInfinity)})),
			Locals:   some(pgsid.MustNewArray1([]pgsid.Null[pgsid.Timestamp]{some(local), {}, some(pgsid.TimestampInfinity)})),
			Span:     some(stay), Spans: some(pgsid.NewTstzMultirange([]pgsid.TstzRange{stay})),
			Plan:  some(pgsid.MustNewTsRange(pgsid.Exclusive(local), pgsid.Unbounded[pgsid.Timestamp]())),
			First: some(public.MustNewModern(seen)), Visit: some(public.NewVisit(public.VisitFields{Seen: some(seen), Planned: some(planned)}))},
		{N: 102, Opened: pgsid.TimestamptzNegInfinity},
	}
	for _, row := range rows {
		if err := q.InsertStay(ctx, row); err != nil {
			t.Fatal(row.N, err)
		}
		// The binary format carries the values whatever the session's style and time zone are.
		for _, session := range []string{"RESET DateStyle", "SET DateStyle = 'SQL, DMY'; SET TimeZone = 'America/New_York'"} {
			if _, err := conn.Exec(ctx, session); err != nil {
				t.Fatal(err)
			}
			back, err := q.GetStay(ctx, GetStayParams{N: some(row.N)})
			if _, reset := conn.Exec(ctx, "RESET DateStyle; SET TimeZone = 'UTC'"); err != nil || reset != nil {
				t.Fatal(row.N, err, reset)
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
	// A nullable value scans into a pgsid.Null of it.
	var null pgsid.Null[pgsid.Timestamptz]
	if err := conn.QueryRow(ctx, "SELECT NULL::timestamptz").Scan(&null); err != nil || null.Valid {
		t.Fatalf("NULL read as %v, %v", null, err)
	}
}

func TestTexts(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	for _, c := range []struct{ text, server, zoned, zonedServer, epoch string }{
${moments.map((row) => `		{${[row.text, row.server, row.zoned, row.zonedServer, row.epoch].map(goText).join(', ')}},`).join('\n')}
	} {
		planned, seen := pgsid.MustParseTimestamp(c.text), pgsid.MustParseTimestamptz(c.zoned)
		if planned.Key() != c.text || seen.Key() != c.zoned || seen.EpochMicroseconds().String() != c.epoch {
			t.Errorf("keys %s %s, counted %s", planned.Key(), seen.Key(), seen.EpochMicroseconds())
		}
		back, err := q.Echo(ctx, EchoParams{Planned: some(planned), Seen: some(seen)})
		if err != nil {
			t.Fatal(err)
		}
		if back.Planned != some(planned) || back.Seen != some(seen) {
			t.Errorf("read back as %v %v", back.Planned, back.Seen)
		}
		if back.PlannedText != some(c.server) || back.SeenText != some(c.zonedServer) {
			t.Errorf("sent as %v %v", back.PlannedText, back.SeenText)
		}
		// The simple protocol sends and reads the values as text.
		var text [2]string
		if err := conn.QueryRow(ctx, "SELECT $1::timestamp::text, $2::timestamptz::text", pgx.QueryExecModeSimpleProtocol, planned, seen).Scan(&text[0], &text[1]); err != nil || text != [2]string{c.server, c.zonedServer} {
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
	opened := pgsid.MustParseTimestamptz(${goText(opened)})
	for index, c := range [][2]string{${refusals.map((row) => `{${row.map(goText).join(', ')}}`).join(', ')}} {
		row := InsertStayParams{N: int32(200 + index), Opened: opened}
		var refused error
		switch c[0] {
		case "closed":
			row.Closed = some(pgsid.MustParseTimestamptz(c[1]))
		case "planned":
			row.Planned = some(pgsid.MustParseTimestamp(c[1]))
		case "first":
			first, err := public.NewModern(pgsid.MustParseTimestamptz(c[1]))
			row.First, refused = some(first), err
		}
		_, err := conn.Exec(ctx, "INSERT INTO stays (n, opened, "+c[0]+") VALUES ($1, $2, $3::text::"+map[string]string{"closed": "timestamptz", "planned": "timestamp", "first": "modern"}[c[0]]+")", 300+index, opened, c[1])
		if refused == nil {
			refused = q.InsertStay(ctx, row)
		}
		if got, want := outcome(refused), outcome(err); got != want {
			t.Errorf("%v: the generated code gives %q, the server %q", c, got, want)
		}
	}
}

func TestHeldMoments(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := queries(t, ctx, conn)
	read, err := q.Held(ctx)
	if err != nil {
		t.Fatal(err)
	}
	planned, seen := read.Planned, read.Seen
	if planned.String() != "+294277-01-01T00:00:00.000000" || seen.String() != "+294277-01-01T00:00:00.000000Z" {
		t.Fatalf("held as %s and %s", planned, seen)
	}
	var bytes string
	if err := conn.QueryRow(ctx, "SELECT encode(timestamptz_send('294276-12-31 23:59:59.6+00'::timestamptz::timestamptz(0)), 'hex')").Scan(&bytes); err != nil {
		t.Fatal(err)
	}
	if sent, err := conn.TypeMap().Encode(pgtype.TimestamptzOID, pgtype.BinaryFormatCode, seen, nil); err != nil || hex.EncodeToString(sent) != bytes {
		t.Errorf("sent as %x, %v, the server's %s", sent, err, bytes)
	}
	opened := pgsid.MustParseTimestamptz(${goText(opened)})
	_, zonedErr := conn.Exec(ctx, "INSERT INTO stays (n, opened) VALUES (400, $1)", seen)
	_, localErr := conn.Exec(ctx, "INSERT INTO stays (n, opened, planned) VALUES (400, $1, $2)", opened, planned)
	for row, server := range map[*InsertStayParams]error{
		{N: 401, Opened: seen}:                            zonedErr,
		{N: 402, Opened: opened, Planned: some(planned)}: localErr,
	} {
		if got, want := outcome(q.InsertStay(ctx, *row)), outcome(server); got != want || want != "22008 " {
			t.Errorf("the server gives %q, the generated query %q", want, got)
		}
	}
}
`
const goMistaken = `package mistaken

import pgsid "github.com/racinette/pgsid/go"

var instant pgsid.Timestamptz = pgsid.TimestampInfinity
var reading pgsid.Timestamp = pgsid.TimestamptzInfinity
`

const rustMoments = moments
  .map(
    (row) =>
      `(${[row.text, row.server, row.zoned, row.zonedServer, row.epoch].map((text) => JSON.stringify(text)).join(', ')})`,
  )
  .join(', ')
const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
use pgsid::{Settings, Timestamp, Timestamptz};

const COLUMNS: &str = "${columns.join(', ')}";

${rustDecoded}
fn code(result: &Result<u64, tokio_postgres::Error>) -> Option<String> {
    result.as_ref().err().map(|error| error.code().unwrap_or_else(|| panic!("{error}")).code().to_owned())
}

fn stay(n: i32, opened: Timestamptz) -> Stays {
    Stays { n, opened, closed: None, planned: None, instants: None, locals: None, span: None, spans: None, plan: None, first: None, visit: None }
}

async fn insert(client: &tokio_postgres::Client, row: &Stays) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            &format!("INSERT INTO stays ({COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)"),
            &[&row.n, &row.opened, &row.closed, &row.planned, &row.instants, &row.locals, &row.span, &row.spans, &row.plan, &row.first, &row.visit],
        )
        .await
}

fn evaluated(row: &Stays) -> Option<String> {
    validate_checks("stays", StaysCheckInput::from(row).evaluate(&Settings::default())).err().map(|error| error.sqlstate().to_owned())
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let mut failures = 0;
    let seen = Timestamptz::parse("2026-12-20T10:11:12.5+05:30").unwrap();
    let local = Timestamp::new(-43, 3, 15, 1, 2, 3, 4).unwrap();
    let span = TstzRange::new(Bound::Included(seen), Bound::Excluded(Timestamptz::INFINITY)).unwrap();
    let full = Stays {
        closed: Some(Timestamptz::INFINITY),
        planned: Some(local),
        instants: Some(PgArray::new(vec![Some(seen), None, Some(Timestamptz::NEG_INFINITY)]).unwrap()),
        locals: Some(PgArray::new(vec![Some(local), None, Some(Timestamp::INFINITY)]).unwrap()),
        span: Some(span.clone()),
        spans: Some(TstzMultirange::new(vec![span])),
        plan: Some(TsRange::new(Bound::Excluded(local), Bound::Unbounded).unwrap()),
        first: Some(Modern::new(seen).unwrap()),
        visit: Some(Visit::new(VisitFields { seen: Some(seen), planned: Some(Timestamp::new(2026, 12, 20, 9, 30, 0, 1).unwrap()) })),
        ..stay(501, seen)
    };
    for row in [full, stay(502, Timestamptz::NEG_INFINITY)] {
        insert(&client, &row).await.unwrap();
        // The binary format carries the values whatever the session's style and time zone are.
        for session in ["RESET DateStyle", "SET DateStyle = 'SQL, DMY'; SET TimeZone = 'America/New_York'"] {
            client.batch_execute(session).await.unwrap();
            let back = client.query_one(&format!("SELECT {COLUMNS} FROM stays WHERE n = $1"), &[&row.n]).await.unwrap();
            client.batch_execute("RESET DateStyle; SET TimeZone = 'UTC'").await.unwrap();
            let back = Stays::from_row(&back).unwrap();
            if back != row {
                eprintln!("{} read back as {back:?}", row.n);
                failures += 1;
            }
        }
    }
    for (text, server, zoned, zoned_server, epoch) in [${rustMoments}] {
        let (planned, seen) = (Timestamp::parse(text).unwrap(), Timestamptz::parse(zoned).unwrap());
        let row = client.query_one("SELECT $1::timestamp, $1::timestamp::text, $2::timestamptz, $2::timestamptz::text", &[&planned, &seen]).await.unwrap();
        if (planned.key().as_str(), seen.key().as_str(), seen.epoch_microseconds().to_string().as_str()) != (text, zoned, epoch)
            || (row.get::<_, Timestamp>(0), row.get::<_, Timestamptz>(2)) != (planned, seen)
            || (row.get::<_, &str>(1), row.get::<_, &str>(3)) != (server, zoned_server)
        {
            eprintln!("{text} sent as {row:?}");
            failures += 1;
        }
    }
    let opened = Timestamptz::parse("${opened}").unwrap();
    let refusals = [${refusals.map((row) => `(${row.map((text) => JSON.stringify(text)).join(', ')})`).join(', ')}];
    for (index, (column, text)) in refusals.into_iter().enumerate() {
        let mut row = stay(600 + index as i32, opened);
        match column {
            "closed" => row.closed = Some(Timestamptz::parse(text).unwrap()),
            "planned" => row.planned = Some(Timestamp::parse(text).unwrap()),
            _ => row.first = Some(unchecked(postgres_types::Type::TIMESTAMPTZ, Timestamptz::parse(text).unwrap())),
        }
        let (local, stored) = (evaluated(&row), insert(&client, &row).await);
        if local != code(&stored) {
            eprintln!("{column} {text}: evaluated {local:?}, the server answered {stored:?}");
            failures += 1;
        }
    }
    let held = client.query_one("SELECT '294276-12-31 23:59:59.6'::timestamp::timestamp(0), '294276-12-31 23:59:59.6+00'::timestamptz::timestamptz(0)", &[]).await.unwrap();
    let (planned, seen): (Timestamp, Timestamptz) = (held.get(0), held.get(1));
    if (planned.to_string().as_str(), seen.to_string().as_str()) != ("+294277-01-01T00:00:00.000000", "+294277-01-01T00:00:00.000000Z") {
        eprintln!("held as {planned} and {seen}");
        failures += 1;
    }
    for row in [stay(700, seen), Stays { planned: Some(planned), ..stay(701, opened) }] {
        let (local, stored) = (evaluated(&row), insert(&client, &row).await);
        if code(&stored).as_deref() != Some("22008") || local != code(&stored) {
            eprintln!("a held moment evaluated as {local:?}, the server answered {stored:?}");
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-timestamps-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/stays.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-timestamps')
  await writeRustCrate(root, 'pgsid-timestamps')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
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
  const timestamps = (await import(
    typescriptRuntimeModule('pg/timestamp')
  )) as typeof import('../../packages/runtime/src/pg/timestamp.js')
  const instants = await timestamptzModule()
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const query: Module = {}
  for (const name of ['InsertStay', 'GetStay', 'Echo', 'Held'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/stays/${name}.ts`)))
  return { ...timestamps, ...instants, query, queryable: await connected(fromPglite(db)) }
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
const insertedAs = async (n: number, column: string, text: string) =>
  db.query(`INSERT INTO stays (n, opened, ${column}) VALUES (${n}, '${opened}', '${text}')`).then(
    () => 'stored',
    (error: Failure) => `${error.code} ${error.constraint ?? ''}`,
  )

it('writes, reads and checks the values in TypeScript as the server does', async () => {
  const {
    parseTimestamp,
    timestamp,
    timestampInfinity,
    parseTimestamptz,
    timestamptzInfinity,
    timestamptzNegInfinity,
    query,
    queryable,
  } = await loaded()
  const seen = must(parseTimestamptz('2026-12-20T10:11:12.5+05:30'))
  const planned = must(timestamp(-43, 3, 15, 1, 2, 3, 4))
  const upper = { value: timestamptzInfinity, inclusive: false }
  const span = rangeOf({ empty: false, lower: { value: seen, inclusive: true }, upper })
  for (const row of [
    {
      n: 1,
      opened: seen,
      closed: timestamptzInfinity,
      planned,
      instants: arrayOf([seen, null, timestamptzNegInfinity]),
      locals: arrayOf([planned, null, timestampInfinity]),
      span,
      spans: multirangeOf([span]),
      plan: rangeOf({ empty: false, lower: { value: planned, inclusive: false }, upper: null }),
      first: seen,
      visit: visitOf({ seen, planned: must(timestamp(2026, 12, 20, 9, 30, 0, 1)) }),
    },
    { n: 2, opened: timestamptzNegInfinity, ...unset },
  ]) {
    expect(await query['insertStay']!(queryable, row)).toEqual({ ok: true, value: undefined })
    // Text in the session's time zone is the same instant.
    for (const zone of ['UTC', 'America/New_York']) {
      await db.exec(`SET TimeZone = '${zone}'`)
      const back = await query['getStay']!(queryable, { n: row.n }).finally(() =>
        db.exec("SET TimeZone = 'UTC'"),
      )
      if (!back.ok) throw back.error
      expect(shown(back.value), zone).toEqual(shown(row))
    }
  }
  const types = await readFile(join(root, 'generated/ts/types/stays/GetStay.ts'), 'utf8')
  expect(types).toContain('"closed": _PgsidPg.Timestamptz | null;')
  expect(types).toContain('"planned": _PgsidPg.Timestamp | null;')
  expect(types).toContain('"instants": _PgsidPg.PgArray<_PgsidPg.Timestamptz, 1> | null;')

  for (const { text, server: serverText, zoned, zonedServer, epoch } of moments) {
    const values = { planned: must(parseTimestamp(text)), seen: must(parseTimestamptz(zoned)) }
    expect([
      values.planned.key(),
      values.seen.key(),
      String(values.seen.epochMicroseconds()),
    ]).toEqual([text, zoned, epoch])
    const back = (await query['echo']!(queryable, values)) as { value: object }
    expect(shown(back.value)).toEqual({
      ...(shown(values) as object),
      planned_text: serverText,
      seen_text: zonedServer,
    })
  }

  const start = must(parseTimestamptz(opened))
  const inserted = async (n: number, change: object) =>
    outcome(await query['insertStay']!(queryable, { n, opened: start, ...unset, ...change }))
  for (const [index, [column, text]] of refusals.entries()) {
    const value = column === 'planned' ? must(parseTimestamp(text)) : must(parseTimestamptz(text))
    expect(await inserted(30 + index, { [column]: value }), `${column} ${text}`).toBe(
      await insertedAs(50 + index, column, text),
    )
  }
  // An array's element, a range's bound and a record's field reach the checks as they are.
  const early = must(parseTimestamptz('1999-01-01T00:00:00Z'))
  for (const [change, constraint] of [
    [{ instants: arrayOf([must(parseTimestamptz('3000-01-01T00:00:00Z'))]) }, 'stays_first'],
    [
      { span: rangeOf({ empty: false, lower: { value: early, inclusive: true }, upper }) },
      'stays_span',
    ],
    [{ visit: visitOf({ seen: null, planned: must(timestamp(1999, 1, 1)) }) }, 'stays_visit'],
  ] as const)
    expect(await inserted(70, change)).toBe(`23514 ${constraint}`)
  await expect(
    query['insertStay']!(queryable, { n: 71, ...unset, opened: planned }),
  ).rejects.toThrow(/malformed timestamptz/u)
}, 300_000)

it('reads a moment the server holds and refuses in TypeScript, and names the style it cannot read', async () => {
  const { parseTimestamptz, query, queryable } = await loaded()
  const read = (await query['held']!(queryable)) as {
    value: { planned: unknown; seen: unknown }
  }
  const { planned, seen } = read.value
  expect([String(planned), String(seen)]).toEqual([
    '+294277-01-01T00:00:00.000000',
    '+294277-01-01T00:00:00.000000Z',
  ])
  const refusal = async (type: string, text: string) =>
    db.query(`SELECT '${text}'::${type}`).then(
      () => undefined,
      (error: Failure) => error.message!.split(':')[0]!,
    )
  const message = (await refusal('timestamptz', '294277-01-01 00:00:00+00'))!
  expect(await refusal('timestamp', '294277-01-01 00:00:00')).toBe(message)
  const from = (value: unknown) =>
    rangeOf({ empty: false, lower: { value, inclusive: true }, upper: null })
  const span = from(seen)
  for (const change of [
    { opened: seen },
    { planned },
    { instants: arrayOf([null, seen]) },
    { locals: arrayOf([planned]) },
    { span },
    { spans: multirangeOf([span]) },
    { plan: from(planned) },
    { first: seen },
    { visit: visitOf({ seen, planned: null }) },
  ])
    expect(
      await query['insertStay']!(queryable, {
        n: 80,
        opened: must(parseTimestamptz(opened)),
        ...unset,
        ...change,
      }),
      Object.keys(change)[0],
    ).toMatchObject({
      ok: false,
      error: { code: '22008', message: expect.stringContaining(message) },
    })

  await db.exec("SET DateStyle = 'SQL, DMY'")
  const styled = (await query['getStay']!(queryable, { n: 1 }).finally(() =>
    db.exec('RESET DateStyle'),
  )) as { ok: false; error: { kind: string; message: string } }
  expect(styled.ok).toBe(false)
  expect(styled.error.kind).toBe('conversion')
  expect(styled.error.message).toMatch(/dateStyle/u)
}, 300_000)

it('reads the payloads in a CHECK, in each target, with no text between', async () => {
  const { timestamp, parseTimestamptz } = await loaded()
  // The checks decide with every way from a value to its text, its count or its fields taken away.
  const checks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
    string,
    (settings: object, row: object) => unknown
  >
  const instant = must(parseTimestamptz(opened))
  const reading = must(timestamp(2026, 12, 20))
  const span = rangeOf({ empty: false, lower: { value: instant, inclusive: true }, upper: null })
  const row = {
    n: 1,
    opened: instant,
    closed: must(parseTimestamptz('2026-12-19T00:00:00Z')),
    planned: reading,
    instants: arrayOf([instant]),
    span,
    visit: visitOf({ seen: instant, planned: reading }),
  }
  const names = [
    'toString',
    'toJSON',
    'key',
    'fields',
    'epochMicroseconds',
    'toDate',
    'toUtc',
    Symbol.toPrimitive,
  ]
  const taken: (() => void)[] = []
  for (const prototype of [instant, reading].map((value) => Object.getPrototypeOf(value) as object))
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
    expect(() => String(instant)).toThrow('formats')
    expect(() => String(reading)).toThrow('formats')
    expect(checks['validatePublicStaysChecks']!({}, row)).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'stays_order' },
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
  for (const name of ['Timestamp', 'Timestamptz']) {
    const adapter = new RegExp(`export function checkRust${name}\\([^]*?\\n\\}`, 'u').exec(
      typescript,
    )![0]
    expect(adapter).toContain(`_checkRust${name}.wrap${name}(value)`)
    expect(adapter).not.toMatch(/FromText|IsoText|make\w+Value|toString|String\(/u)
    const converter = new RegExp(`func checkPublic${name}\\([^]*?\\n\\}`, 'u').exec(go)![0]
    expect(converter).toContain(`checkruntime.Make${name}Value(pgsid.Wrap${name}(value).Value)`)
    expect(converter).not.toMatch(/FromText|IsoText|String\(\)|Parse|Time\(\)/u)
    const input = new RegExp(`pub fn ${name.toLowerCase()}\\([^]*?\\n\\}`, 'u').exec(rust)![0]
    expect(input).toContain(`match ::pgsid::wrap::${name.toLowerCase()}(value)`)
    expect(input).toContain(`make_${name.toLowerCase()}_value(count)`)
    expect(input).not.toMatch(/text|parse|to_string|format!/u)
  }
  expect(rust).not.toMatch(/chrono/u)
})

it('takes neither type for the other where a program is compiled in TypeScript', async () => {
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { InsertStayParams } from './generated/ts/types/stays/InsertStay.js'
declare const stay: InsertStayParams
const instant = pg.must(pg.timestamptzFromEpochMicroseconds(0n))
const reading = pg.must(pg.timestamp(2026, 1, 1))
export const right: InsertStayParams = { ...stay, opened: instant, planned: reading }
// @ts-expect-error a timestamp is no instant
export const local: InsertStayParams = { ...stay, opened: reading }
// @ts-expect-error an instant is no timestamp
export const zoned: InsertStayParams = { ...stay, planned: instant }
// @ts-expect-error a JavaScript Date is converted by the caller
export const native: InsertStayParams = { ...stay, opened: new Date() }
// @ts-expect-error an instant is not made from a number
pg.timestamptzFromEpochMicroseconds(0)
// @ts-expect-error a NULL is of its own type
export const absent: InsertStayParams = { ...stay, closed: pg.nullTimestamp }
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
    await writeFile(join(root, 'generated/go/queries/stays/stays_test.go'), goTest)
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
    // Neither type is the other where a program is compiled.
    await mkdir(join(root, 'mistaken'))
    await writeFile(join(root, 'mistaken/mistaken.go'), goMistaken)
    const built = await promisify(execFile)(goBinary, ['build', '-mod=readonly', './mistaken'], {
      cwd: root,
      env: goEnvironment,
    }).then(
      () => 'built',
      (error: { stderr: string }) => error.stderr,
    )
    expect(built.match(/cannot use pgsid\.Timestamp(?:tz)?Infinity/gu)).toHaveLength(2)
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
