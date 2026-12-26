import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result as MadeResult } from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf, listsOf } from '../support/typescript-arrays.js'
import { compositeOf } from '../support/typescript-composites.js'

// The uuid of each target in generated code against the server: a uuid column, a nullable one, an
// array of uuids with a NULL element, a domain over uuid and a record with a uuid field are written
// and read back unchanged, among them a uuid the server made; the CHECKs over them decide as the
// server does, reading the uuid's payload as it is; and the uuids each target generates are of the
// version and the time the server reads in them.
const schema = `CREATE DOMAIN ident AS uuid CONSTRAINT ident_set CHECK (VALUE <> '00000000-0000-0000-0000-000000000000');
CREATE TYPE tagged AS (id uuid, label text);
CREATE TABLE things (
  n int PRIMARY KEY,
  id uuid NOT NULL,
  maybe uuid,
  ids uuid[],
  owner ident,
  pair tagged,
  CONSTRAINT things_distinct CHECK (maybe <> id)
);
`
const queries = `-- name: InsertThing :exec
INSERT INTO things (n, id, maybe, ids, owner, pair) VALUES (@n, @id, @maybe, @ids, @owner, @pair);
-- name: GetThing :one
SELECT n, id, maybe, ids, owner, pair FROM things WHERE n = @n;
-- name: MakeUuid :one
SELECT uuidv7() AS made;
-- name: Inspect :one
SELECT uuid_extract_version(@value::uuid) AS version, (extract(epoch FROM uuid_extract_timestamp(@value::uuid)) * 1000)::float8 AS millis;
`

const zero = '00000000-0000-0000-0000-000000000000'
const ones = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
const sample = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'

const goTest = `package things

import (
	"context"
	"errors"
	"math"
	"os"
	"testing"
	"time"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-uuid-values/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-uuid-values/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := New(conn)
	made, err := q.MakeUuid(ctx)
	if err != nil {
		t.Fatal(err)
	}
	zero, ones, sample := pgsid.MustParseUUID("${zero}"), pgsid.MustParseUUID("${ones}"), pgsid.MustParseUUID("${sample}")
	rows := []InsertThingParams{
		{N: 101, Id: zero, Ids: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.UUID]{some(ones), {}})), Owner: some(public.MustNewIdent(sample)), Pair: some(public.MustNewTagged(pgsid.Settings{ServerEncoding: some(pgsid.ServerEncodingUTF8)}, public.TaggedFields{Id: some(made.Made), Label: some("x")}))},
		{N: 102, Id: ones, Maybe: some(sample), Ids: some(pgsid.MustNewArray1([]pgsid.Null[pgsid.UUID]{})), Pair: some(public.Tagged{})},
		{N: 103, Id: made.Made, Maybe: some(zero), Owner: some(public.MustNewIdent(pgsid.NewUUIDV7()))},
	}
	for _, row := range rows {
		if err := q.InsertThing(ctx, row); err != nil {
			t.Fatal(row.N, err)
		}
		back, err := q.GetThing(ctx, GetThingParams{N: some(row.N)})
		if err != nil {
			t.Fatal(row.N, err)
		}
		// A nullable uuid column is a pgsid.Null of the uuid.
		var maybe pgsid.Null[pgsid.UUID] = back.Maybe
		if back.Id != row.Id || maybe != row.Maybe || back.Owner != row.Owner || back.Pair.Valid != row.Pair.Valid || !public.TaggedIsIdentical(back.Pair.V, row.Pair.V) || back.Ids.Valid != row.Ids.Valid || len(back.Ids.V.List()) != len(row.Ids.V.List()) {
			t.Fatalf("%d read back as %+v", row.N, back)
		}
		for index := range row.Ids.V.List() {
			if back.Ids.V.List()[index] != row.Ids.V.List()[index] {
				t.Fatalf("%d element %d read back as %v", row.N, index, back.Ids.V.List()[index])
			}
		}
		var text string
		if err := conn.QueryRow(ctx, "SELECT id::text FROM things WHERE n = $1", row.N).Scan(&text); err != nil || text != row.Id.String() {
			t.Fatalf("%d stored as %s, %v", row.N, text, err)
		}
	}
	// Over the simple protocol pgx sends the uuid as its text.
	var text string
	if err := conn.QueryRow(ctx, "SELECT $1::uuid::text", pgx.QueryExecModeSimpleProtocol, sample).Scan(&text); err != nil || text != "${sample}" {
		t.Fatalf("sent as %s, %v", text, err)
	}
}

func TestChecks(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := New(conn)
	same := pgsid.NewUUIDV4()
	server := func(sql string, args ...any) string {
		_, err := conn.Exec(ctx, sql, args...)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) {
			return pgErr.Code + " " + pgErr.ConstraintName
		}
		if err != nil {
			t.Fatal(err)
		}
		return "stored"
	}
	local := func(err error) string {
		var violation *pgsid.CheckViolation
		if errors.As(err, &violation) {
			return violation.SQLState() + " " + violation.Constraint()
		}
		if err != nil {
			t.Fatal(err)
		}
		return "stored"
	}
	for _, c := range []struct {
		params InsertThingParams
		sql    string
		args   []any
	}{
		{InsertThingParams{N: 201, Id: same, Maybe: some(same)}, "INSERT INTO things (n, id, maybe) VALUES (301, $1, $2)", []any{same, same}},
		{InsertThingParams{N: 202, Id: same}, "INSERT INTO things (n, id, owner) VALUES (302, $1, $2)", []any{same, pgsid.UUID{}}},
		{InsertThingParams{N: 203, Id: same, Maybe: some(pgsid.NewUUIDV7()), Owner: some(public.MustNewIdent(same))}, "INSERT INTO things (n, id, owner) VALUES (303, $1, $2)", []any{same, same}},
	} {
		want := server(c.sql, c.args...)
		if c.params.N == 202 {
			_, err := public.NewIdent(pgsid.UUID{})
			var refused *pgsid.SQLError
			if !errors.As(err, &refused) || refused.SQLState()+" "+pgsidtest.Violated(refused) != want {
				t.Errorf("%d: the constructor gives %v, the server %q", c.params.N, err, want)
			}
			continue
		}
		if got := local(q.InsertThing(ctx, c.params)); got != want {
			t.Errorf("%d: the generated query gives %q, the server %q", c.params.N, got, want)
		}
	}
	evaluations, err := public.EvaluatePublicThingsChecks(public.PublicThingsCheckInput{Id: pgsid.KnownCheckValue(same), Maybe: pgsid.KnownCheckValue(same)})
	if err != nil {
		t.Fatal(err)
	}
	for _, evaluation := range evaluations {
		if value, failure := evaluation.Result(); evaluation.Constraint() == "things_distinct" && (failure != nil || !value.Valid || value.V) {
			t.Errorf("things_distinct evaluated as %v, %v", value, failure)
		}
	}
}

func TestGenerated(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	q := New(conn)
	for _, c := range []struct {
		value   pgsid.UUID
		version int16
	}{{pgsid.NewUUIDV4(), 4}, {pgsid.NewUUIDV7(), 7}} {
		read, err := q.Inspect(ctx, InspectParams{Value: some(c.value)})
		if err != nil {
			t.Fatal(err)
		}
		if !read.Version.Valid || read.Version.V != c.version {
			t.Errorf("the server reads version %v in %s", read.Version, c.value)
		}
		if c.version == 7 && (!read.Millis.Valid || math.Abs(read.Millis.V-float64(time.Now().UnixMilli())) > 1000) {
			t.Errorf("the server reads the time %v in %s", read.Millis, c.value)
		}
	}
}
`

const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
use pgsid::{CheckValue, Uuid};

${rustDecoded}
fn server(result: Result<u64, tokio_postgres::Error>) -> String {
    match result {
        Ok(_) => "stored".to_owned(),
        Err(error) => error.as_db_error().map(|error| format!("{} {}", error.code().code(), error.constraint().unwrap_or(""))).unwrap_or_else(|| panic!("{error}")),
    }
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let known = pgsid::Client::connect(&client, Default::default()).await.unwrap();
    let mut failures = 0;
    let made: Uuid = client.query_one("SELECT uuidv7()", &[]).await.unwrap().get(0);
    let zero = Uuid::parse("${zero}").unwrap();
    let ones = Uuid::parse("${ones}").unwrap();
    let sample = Uuid::parse("${sample}").unwrap();
    let utf8 = pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() };
    let rows = vec![
        Things { n: 401, id: zero, maybe: None, ids: Some(::pgsid::PgArray::new(vec![Some(ones), None]).unwrap()), owner: Some(Ident::new(sample).unwrap()), pair: Some(Tagged::new(&utf8, TaggedFields { id: Some(made), label: Some("x".to_owned()) }).unwrap()) },
        Things { n: 402, id: ones, maybe: Some(sample), ids: Some(::pgsid::PgArray::new(vec![]).unwrap()), owner: None, pair: Some(Tagged::new(&utf8, TaggedFields { id: None, label: None }).unwrap()) },
        Things { n: 403, id: made, maybe: Some(zero), ids: None, owner: Some(Ident::new(Uuid::v7()).unwrap()), pair: None },
    ];
    for row in rows {
        client
            .execute(
                "INSERT INTO things (n, id, maybe, ids, owner, pair) VALUES ($1, $2, $3, $4, $5, $6)",
                &[&row.n, &row.id, &row.maybe, &row.ids, &row.owner, &row.pair],
            )
            .await
            .unwrap();
        let back = Things::from_row(&known, &client.query_one("SELECT n, id, maybe, ids, owner, pair FROM things WHERE n = $1", &[&row.n]).await.unwrap()).unwrap();
        // A nullable uuid column is an Option of the uuid.
        let maybe: Option<Uuid> = back.maybe;
        let text: String = client.query_one("SELECT id::text FROM things WHERE n = $1", &[&row.n]).await.unwrap().get(0);
        if back != row || maybe != row.maybe || text != row.id.to_string() {
            eprintln!("{} read back as {back:?}, stored as {text}", row.n);
            failures += 1;
        }
    }
    let same = Uuid::v4();
    let cases = vec![
        (Things { n: 501, id: same, maybe: Some(same), ids: None, owner: None, pair: None }, "things"),
        (Things { n: 502, id: same, maybe: None, ids: None, owner: Some(unchecked(postgres_types::Type::UUID, zero)), pair: None }, "things"),
        (Things { n: 503, id: same, maybe: Some(Uuid::v7()), ids: None, owner: Some(Ident::new(same).unwrap()), pair: None }, "things"),
    ];
    for (row, table) in cases {
        let evaluations = ThingsCheckInput::from(&row).evaluate();
        let local = validate_checks(table, evaluations.clone()).err().map(|error| error.sqlstate().to_owned());
        let stored = server(client.execute("INSERT INTO things (n, id, maybe, owner) VALUES ($1, $2, $3, $4)", &[&row.n, &row.id, &row.maybe, &row.owner]).await);
        if local.clone().unwrap_or_else(|| "stored".to_owned()) != stored.split(' ').next().unwrap() {
            eprintln!("{}: evaluated {local:?} from {evaluations:?}, the server answered {stored}", row.n);
            failures += 1;
        }
    }
    let direct = ThingsCheckInput { id: CheckValue::Value(same), maybe: CheckValue::Value(same), ..Default::default() }.evaluate();
    if validate_checks("things", direct.clone()).map_err(|error| error.sqlstate().to_owned()) != Err("23514".to_owned()) {
        eprintln!("equal uuids evaluated as {direct:?}");
        failures += 1;
    }
    for (value, version) in [(Uuid::v4(), 4i16), (Uuid::v7(), 7)] {
        let read = client
            .query_one("SELECT uuid_extract_version($1::uuid), (extract(epoch FROM uuid_extract_timestamp($1::uuid)) * 1000)::float8", &[&value])
            .await
            .unwrap();
        let read_version: Option<i16> = read.get(0);
        let millis: Option<f64> = read.get(1);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64;
        if read_version != Some(version) || (version == 7 && (millis.unwrap() - now).abs() > 1000.0) {
            eprintln!("the server reads {read_version:?} and {millis:?} in {value}");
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-uuid-values-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/things.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-uuid-values')
  await writeRustCrate(root, 'pgsid-uuid-values')
  const built = await buildProject({ baseDirectory: root, settings: { arrayNulls: true } })
  expect(built.state.diagnostics).toEqual([])
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 300_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

type Result = { ok: true; value?: unknown } | { ok: false; error: { code?: string } }
type Module = Record<string, (...args: unknown[]) => Promise<Result>>
type Uuid = { toString(): string; readonly version: number | null }
type UuidModule = {
  uuid(text: string): MadeResult<Uuid, unknown>
  uuidV4(): Uuid
  uuidV7(): Uuid
}

// A row's values by their text, which a uuid holds no field of its own to compare by.
const texts = (value: unknown): unknown =>
  value === null || typeof value !== 'object'
    ? value
    : Array.isArray(value)
      ? value.map(texts)
      : value.constructor.name === 'PgArray'
        ? texts(listsOf(value))
        : value.constructor === Object
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, texts(item)]))
          : `${value.constructor.name} ${String(value)}`

it('writes, reads, checks and generates uuids in TypeScript as the server does', async () => {
  const { uuid, uuidV4, uuidV7 } = (await import(typescriptRuntimeModule('pg/uuid'))) as UuidModule
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): unknown
  }
  const queryable = fromPglite(db)
  const query: Module = {}
  for (const name of ['InsertThing', 'GetThing', 'MakeUuid', 'Inspect'])
    Object.assign(query, await import(join(root, `generated/ts/runtime/things/${name}.ts`)))
  const made = (await query['makeUuid']!(queryable)) as { ok: true; value: { made: Uuid } }
  expect(made.ok).toBe(true)
  const rows = [
    {
      n: 1,
      id: must(uuid(zero)),
      maybe: null,
      ids: arrayOf([must(uuid(ones)), null]),
      owner: must(uuid(sample)),
      pair: compositeOf('public.tagged', ['id', 'label'], { id: made.value.made, label: 'x' }),
    },
    {
      n: 2,
      id: must(uuid(ones)),
      maybe: must(uuid(sample)),
      ids: arrayOf([]),
      owner: null,
      pair: compositeOf('public.tagged', ['id', 'label'], { id: null, label: null }),
    },
    { n: 3, id: made.value.made, maybe: must(uuid(zero)), ids: null, owner: uuidV7(), pair: null },
  ]
  for (const row of rows) {
    expect(await query['insertThing']!(queryable, row)).toEqual({ ok: true, value: undefined })
    const back = (await query['getThing']!(queryable, { n: row.n })) as {
      ok: true
      value: unknown
    }
    expect(texts(back.value)).toEqual(texts(row))
    expect(
      (await db.query<{ id: string }>('SELECT id::text AS id FROM things WHERE n = $1', [row.n]))
        .rows[0]!.id,
    ).toBe(String(row.id))
  }
  // A nullable uuid column is the uuid or null, and an array's element too.
  const types = await readFile(join(root, 'generated/ts/types/things/GetThing.ts'), 'utf8')
  expect(types).toContain('"maybe": _PgsidPg.Uuid | null;')
  expect(types).toContain('"ids": _PgsidPg.PgArray<_PgsidPg.Uuid, 1> | null;')

  // A CHECK over uuids decides as the server does on insert, and the query sends nothing it
  // refuses.
  const same = uuidV4()
  const serverAnswer = async (sql: string, params: unknown[]) =>
    db.query(sql, params).then(
      () => 'stored',
      (error: { code: string; constraint?: string }) => `${error.code} ${error.constraint ?? ''}`,
    )
  for (const [n, row, sql, params] of [
    [
      11,
      { id: same, maybe: same },
      'INSERT INTO things (n, id, maybe) VALUES (21, $1, $2)',
      [String(same), String(same)],
    ],
    [
      12,
      { id: same, owner: must(uuid(zero)) },
      'INSERT INTO things (n, id, owner) VALUES (22, $1, $2)',
      [String(same), zero],
    ],
    [
      13,
      { id: same, maybe: uuidV7(), owner: same },
      'INSERT INTO things (n, id, owner) VALUES (23, $1, $2)',
      [String(same), String(same)],
    ],
  ] as const) {
    const expected = await serverAnswer(sql, [...params])
    const unset: Record<string, null> = { maybe: null, ids: null, owner: null, pair: null }
    const result = await query['insertThing']!(queryable, { n, ...unset, ...row })
    expect(
      result.ok
        ? 'stored'
        : `${result.error.code} ${(result.error as { constraint?: string }).constraint ?? ''}`,
      `row ${n}`,
    ).toBe(expected)
  }
  const checks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => unknown
  >
  expect(checks['validatePublicThingsChecks']!({ id: same, maybe: same })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'things_distinct' },
  })
  expect(checks['validatePublicIdentDomainChecks']!({ value: must(uuid(zero)) })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'ident_set' },
  })
  // A string is no uuid the checks read.
  expect(() => checks['evaluatePublicThingsChecks']!({ id: sample })).toThrow(TypeError)

  for (const [value, version] of [
    [uuidV4(), 4],
    [uuidV7(), 7],
  ] as const) {
    const read = (await query['inspect']!(queryable, { value })) as {
      ok: true
      value: { version: number; millis: number }
    }
    expect(read.value.version).toBe(version)
    expect(value.version).toBe(version)
    if (version === 7) expect(Math.abs(read.value.millis - Date.now())).toBeLessThan(1000)
  }
}, 300_000)

it('reads the payload of a uuid in a CHECK, in each target, with no text between', async () => {
  // The adapter of each target wraps the value it is given; none formats it or parses it.
  const typescript = await readFile(
    join(root, 'generated/ts/schema/pgsid/check-runtime.ts'),
    'utf8',
  )
  const adapter = /export function checkRustUuid[^]*?\n\}/u.exec(typescript)![0]
  expect(adapter).toContain('_checkRustUuid.wrapUuid(value)')
  expect(adapter).not.toMatch(/FromText|makeUuidValue|toString|String\(/u)
  const go = await readFile(join(root, 'generated/go/schema/public/checks.go'), 'utf8')
  expect(go).toContain(
    'func checkPublicUuid(value pgsid.UUID) checkruntime.UuidValue {\n\treturn pgsid.WrapUUID(value)\n}',
  )
  expect(go).not.toContain('MakeUuidValue')
  const rust = await readFile(join(root, 'src/db/public.rs'), 'utf8')
  expect(rust).toContain('::pgsid::wrap::uuid(::pgsid::element::beneath(*value))')
  const rustChecks = await readFile(join(root, 'src/db/pgsid/checks.rs'), 'utf8')
  for (const source of [rust, rustChecks]) expect(source).not.toContain('make_uuid_value')
})

it.skipIf(!goAvailable)(
  'writes, reads, checks and generates uuids in Go as the server does',
  async () => {
    await writeFile(join(root, 'generated/go/queries/things/uuid_test.go'), goTest)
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
  'writes, reads, checks and generates uuids in Rust as the server does',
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
