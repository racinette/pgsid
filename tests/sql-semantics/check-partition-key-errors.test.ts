import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { domainMade } from '../support/typescript-domains.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// Tuple routing computes a partitioned table's expression keys once the row's values are read,
// a domain's checked as it is read, and before it compares any bound: an error a key raises fails
// the row with that error, before the NOT NULL constraints and the checks of the partition it would
// land in, by list and by range, and at a level below another, routed to from above or written
// directly.
const schema = `CREATE DOMAIN dpos AS integer CONSTRAINT dpos_positive CHECK (VALUE > 0);
CREATE TABLE ek (a integer, b integer NOT NULL, d dpos, CONSTRAINT ek_small CHECK (b < 10))
  PARTITION BY LIST ((100 / a));
CREATE TABLE ek1 PARTITION OF ek FOR VALUES IN (1, 2);
CREATE TABLE ekd PARTITION OF ek DEFAULT;
CREATE TABLE eo (a integer, b integer, CONSTRAINT eo_small CHECK (b < 10)) PARTITION BY RANGE ((100 / a));
CREATE TABLE eo1 PARTITION OF eo FOR VALUES FROM (1) TO (50);
CREATE TABLE eod PARTITION OF eo DEFAULT;
CREATE TABLE en (k integer, v integer, CONSTRAINT en_small CHECK (v < 10)) PARTITION BY LIST (k);
CREATE TABLE en1 PARTITION OF en FOR VALUES IN (1) PARTITION BY LIST ((100 / v));
CREATE TABLE en1a PARTITION OF en1 FOR VALUES IN (1, 2);
CREATE TABLE en1d PARTITION OF en1 DEFAULT;
CREATE TABLE en2 PARTITION OF en FOR VALUES IN (2);
`
const queries = `-- name: InsertEk :exec
INSERT INTO ek (a, b, d) VALUES (@a, @b, @d);

-- name: InsertEo :exec
INSERT INTO eo (a, b) VALUES (@a, @b);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-partition-key-errors-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema, zod: true }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-partition-key-errors')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-partition-key-errors')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write: 'accepted', or its error's SQLSTATE and message.
const server = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { code: string; message: string }) => `${error.code} ${error.message}`,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const division = 'division by zero'
const nullB = 'null value in column "b" of relation "ek1" violates not-null constraint'

it('the server fails a row whose key raises before its NOT NULL constraints and checks', async () => {
  const ek = 'INSERT INTO ek VALUES ($1, $2, $3)'
  expect(await server(ek, [0, null, 5])).toBe(`22012 ${division}`)
  expect(await server(ek, [0, 50, 5])).toBe(`22012 ${division}`)
  // A domain's value is checked as it is read, before routing.
  expect(await server(ek, [0, 1, -1])).toBe(
    '23514 value for domain dpos violates check constraint "dpos_positive"',
  )
  expect(await server(ek, [100, 50, 5])).toBe(
    '23514 new row for relation "ek1" violates check constraint "ek_small"',
  )
  expect(await server(ek, [100, null, 5])).toBe(`23502 ${nullB}`)
  expect(await server('INSERT INTO eo VALUES ($1, $2)', [0, 50])).toBe(`22012 ${division}`)
  expect(await server('INSERT INTO eo VALUES ($1, $2)', [5, 50])).toBe(
    '23514 new row for relation "eo1" violates check constraint "eo_small"',
  )
  // A level below another computes its key once the row reaches it.
  expect(await server('INSERT INTO en VALUES ($1, $2)', [1, 0])).toBe(`22012 ${division}`)
  expect(await server('INSERT INTO en VALUES ($1, $2)', [2, 0])).toBe('accepted')
  expect(await server('INSERT INTO en VALUES ($1, $2)', [1, 50])).toBe(
    '23514 new row for relation "en1a" violates check constraint "en_small"',
  )
  expect(await server('INSERT INTO en1 VALUES ($1, $2)', [1, 0])).toBe(`22012 ${division}`)
  expect(await server('INSERT INTO en1 VALUES ($1, $2)', [2, 0])).toBe(
    '23514 new row for relation "en1" violates partition constraint',
  )
})

type Validation = { ok: boolean; error?: Record<string, unknown> }

it('rejects such a row in TypeScript, in its zod refinement and unsent in its query', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const keyFailure = (owner: string) => ({
    ok: false,
    error: {
      kind: 'partition-key',
      owner,
      error: { kind: 'sql', code: '22012', message: division },
    },
  })
  expect(checks['validatePublicEkChecks']!({ a: 0, b: null, d: 5 })).toEqual(
    keyFailure('public.ek'),
  )
  expect(checks['validatePublicEkChecks']!({ a: 0, b: 50, d: 5 })).toEqual(keyFailure('public.ek'))
  expect(checks['validatePublicEkChecks']!({ a: 0, b: 1, d: -1 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', owner: 'public.dpos', constraint: 'dpos_positive' },
  })
  expect(checks['validatePublicEkChecks']!({ a: 100, b: 50, d: 5 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'ek_small', relation: 'ek1' },
  })
  expect(checks['validatePublicEkChecks']!({ a: 100, b: null, d: 5 })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', column: 'b', error: { code: '23502', message: nullB } },
  })
  expect(checks['validatePublicEoChecks']!({ a: 0, b: 50 })).toEqual(keyFailure('public.eo'))
  expect(checks['validatePublicEnChecks']!({ k: 1, v: 0 })).toEqual(keyFailure('public.en1'))
  expect(checks['validatePublicEnChecks']!({ k: 2, v: 0 })).toEqual({ ok: true, value: undefined })
  expect(checks['validatePublicEn1Checks']!({ k: 1, v: 0 })).toEqual(keyFailure('public.en1'))
  expect(checks['validatePublicEn1Checks']!({ k: 2, v: 0 })).toMatchObject({
    ok: false,
    error: {
      kind: 'partition',
      message: 'new row for relation "en1" violates partition constraint',
    },
  })
  // Where the key the row reaches the level by is not given, a partition whose key raises and one
  // that takes the row differ: the server decides.
  expect(checks['validatePublicEnChecks']!({ v: 0 })).toEqual({ ok: true, value: undefined })
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    (schema: unknown) => {
      safeParse(value: unknown): {
        success: boolean
        error?: { issues: { message: string; params?: { code?: string } }[] }
      }
    }
  >
  const refined = zod['withEkChecks']!(
    z.object({ a: z.number(), b: z.number().nullable(), d: z.number() }),
  ).safeParse({ a: 0, b: null, d: 5 })
  expect(refined.error?.issues.map(({ message, params }) => [message, params?.code])).toEqual([
    [division, '22012'],
  ])
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  type Query = (
    db: unknown,
    params: object,
  ) => Promise<{ ok: boolean; error?: { code?: string; message?: string; owner?: string } }>
  const run = async (file: string, params: object) => {
    const query = (
      (await import(join(root, `generated/runtime/rows/${file}.ts`))) as Record<string, Query>
    )[file[0]!.toLowerCase() + file.slice(1)]!
    let calls = 0
    await db.exec('BEGIN')
    try {
      const result = await query(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        params,
      )
      return [result.ok ? 'accepted' : `${result.error!.code} ${result.error!.message}`, calls]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  expect(await run('InsertEk', { a: 0, b: 50, d: 5 })).toEqual([`22012 ${division}`, 0])
  // The domain's constructor refuses a value of its own, which the server does before it routes the row. One forced
  // past it leaves the key's error.
  const types = (await import(join(root, 'generated/schema/public/types.ts'))) as object
  const refused = {
    code: '23514',
    message: 'value for domain dpos violates check constraint "dpos_positive"',
  }
  expect(domainMade(types, 'dpos', -1, {})).toMatchObject({ ok: false, error: refused })
  await expect(db.query('INSERT INTO ek (a, b, d) VALUES (0, 1, -1)')).rejects.toMatchObject(
    refused,
  )
  expect(await run('InsertEk', { a: 0, b: 1, d: -1 })).toEqual([`22012 ${division}`, 0])
  expect(await run('InsertEo', { a: 0, b: 50 })).toEqual([`22012 ${division}`, 0])
  expect(await run('InsertEo', { a: 5, b: 1 })).toEqual(['accepted', 1])
})

const goValidators = `package public

import (
	"errors"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func TestPartitionKeyErrors(t *testing.T) {
	key := func(name string, failure error, owner string) {
		t.Helper()
		var keyed *pgsid.CheckPartitionKeyFailure
		var sql *pgsid.SQLError
		if !errors.As(failure, &keyed) || keyed.Owner() != owner || keyed.SQLState() != "22012" || keyed.Error() != ${JSON.stringify(division)} || !errors.As(failure, &sql) || sql.Message() != ${JSON.stringify(division)} {
			t.Errorf("%s: %v", name, failure)
		}
	}
	key("NULL in a NOT NULL column", ValidatePublicEkChecks(PublicEkCheckInput{A: pgsid.KnownCheckValue(int32(0)), B: pgsid.NullCheckValue[int32](), D: pgsid.KnownCheckValue(MustNewDpos(5))}), "public.ek")
	key("a false check", ValidatePublicEkChecks(PublicEkCheckInput{A: pgsid.KnownCheckValue(int32(0)), B: pgsid.KnownCheckValue(int32(50)), D: pgsid.KnownCheckValue(MustNewDpos(5))}), "public.ek")
	key("a level below another", ValidatePublicEnChecks(PublicEnCheckInput{K: pgsid.KnownCheckValue(int32(1)), V: pgsid.KnownCheckValue(int32(0))}), "public.en1")
	key("a partition written directly", ValidatePublicEn1Checks(PublicEn1CheckInput{K: pgsid.KnownCheckValue(int32(1)), V: pgsid.KnownCheckValue(int32(0))}), "public.en1")
	key("a range key", ValidatePublicEoChecks(PublicEoCheckInput{A: pgsid.KnownCheckValue(int32(0)), B: pgsid.KnownCheckValue(int32(50))}), "public.eo")
	if violation, ok := ValidatePublicEkChecks(PublicEkCheckInput{A: pgsid.KnownCheckValue(int32(0)), B: pgsid.KnownCheckValue(int32(1)), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Dpos](-1))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "dpos_positive" {
		t.Errorf("a domain's check before routing: %v", violation)
	}
	var made *pgsid.SQLError
	if _, err := NewDpos(-1); !errors.As(err, &made) || made.SQLState() != "23514" || made.Message() != "value for domain dpos violates check constraint \\"dpos_positive\\"" {
		t.Errorf("-1 as a dpos: %v", err)
	}
	if violation, ok := ValidatePublicEkChecks(PublicEkCheckInput{A: pgsid.KnownCheckValue(int32(100)), B: pgsid.KnownCheckValue(int32(50)), D: pgsid.KnownCheckValue(MustNewDpos(5))}).(*pgsid.CheckViolation); !ok || violation.Error() != "new row for relation \\"ek1\\" violates check constraint \\"ek_small\\"" {
		t.Errorf("a key that computes: %v", violation)
	}
	if null, ok := ValidatePublicEkChecks(PublicEkCheckInput{A: pgsid.KnownCheckValue(int32(100)), B: pgsid.NullCheckValue[int32](), D: pgsid.KnownCheckValue(MustNewDpos(5))}).(*pgsid.NotNullViolation); !ok || null.Error() != ${JSON.stringify(nullB)} {
		t.Errorf("a NULL in the partition: %v", null)
	}
}
`

const goQueries = `package rows

import (
	pgsid "github.com/racinette/pgsid/go"
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	public "example.com/pgsid-check-partition-key-errors/generated/go/schema/public"
	pgsidpgx "example.com/pgsid-check-partition-key-errors/generated/go/queries/pgsid/pgx"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func pointer[T any](value T) *T { return &value }

func TestRows(t *testing.T) {
	expect := func(name string, err error, db *recordingDB, message string, calls int) {
		t.Helper()
		got := ""
		if err != nil { got = err.Error() }
		if got != message || db.calls != calls {
			t.Errorf("%s: %q, sent %d", name, got, db.calls)
		}
	}
	db := &recordingDB{}
	expect("a key that raises", New(db).InsertEk(context.Background(), InsertEkParams{A: pgsid.NullFromPtr(pointer(int32(0))), B: 50, D: pgsid.NullFromPtr(pointer(public.MustNewDpos(5)))}), db, ${JSON.stringify(division)}, 0)
	db = &recordingDB{}
	expect("a range key", New(db).InsertEo(context.Background(), InsertEoParams{A: pgsid.NullFromPtr(pointer(int32(0))), B: pgsid.NullFromPtr(pointer(int32(50)))}), db, ${JSON.stringify(division)}, 0)
	db = &recordingDB{}
	expect("a key that computes", New(db).InsertEo(context.Background(), InsertEoParams{A: pgsid.NullFromPtr(pointer(int32(5))), B: pgsid.NullFromPtr(pointer(int32(1)))}), db, "", 1)
}
`

it('rejects such a row in Go validators and queries', async () => {
  await writeFile(join(root, 'generated/go/schema/public/key_errors_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/key_errors_test.go'), goQueries)
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/', './generated/go/queries/rows/'],
    { cwd: root, env: { ...process.env, GOTOOLCHAIN: 'local' } },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'rejects such a row in Rust validators',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

${rustDecoded}
fn main() {
    let key = |result: Result<(), CheckError>, owner: &str| {
        assert!(
            matches!(&result, Err(CheckError::PartitionKey { owner: failed, error }) if *failed == owner && error.code() == "22012" && error.message() == ${JSON.stringify(division)}),
            "{result:?}"
        );
        assert_eq!(result.unwrap_err().to_string(), ${JSON.stringify(division)});
    };
    key(EkCheckInput { a: CheckValue::Value(0), b: CheckValue::Null, d: CheckValue::Value(Dpos::new(5).unwrap()) }.validate(), "public.ek");
    key(EkCheckInput { a: CheckValue::Value(0), b: CheckValue::Value(50), d: CheckValue::Value(Dpos::new(5).unwrap()) }.validate(), "public.ek");
    key(EoCheckInput { a: CheckValue::Value(0), b: CheckValue::Value(50) }.validate(), "public.eo");
    key(EnCheckInput { k: CheckValue::Value(1), v: CheckValue::Value(0) }.validate(), "public.en1");
    key(En1CheckInput { k: CheckValue::Value(En1K::N1), v: CheckValue::Value(0) }.validate(), "public.en1");
    let domain = EkCheckInput { a: CheckValue::Value(0), b: CheckValue::Value(1), d: CheckValue::Value(sent_integer(-1)) }.validate();
    assert!(matches!(domain, Err(CheckError::DomainViolation { constraint: "dpos_positive", .. })), "{domain:?}");
    let computed = EkCheckInput { a: CheckValue::Value(100), b: CheckValue::Value(50), d: CheckValue::Value(Dpos::new(5).unwrap()) }.validate();
    assert!(matches!(computed, Err(CheckError::Violation { relation: Some("ek1"), constraint: "ek_small", .. })), "{computed:?}");
    let null = EkCheckInput { a: CheckValue::Value(100), b: CheckValue::Null, d: CheckValue::Value(Dpos::new(5).unwrap()) }.validate();
    assert!(matches!(&null, Err(CheckError::NotNull { owner: "public.ek1", column: Some("b"), .. })), "{null:?}");
    println!("ok");
}
`,
    )
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout.trim()).toBe('ok')
  },
  1_000_000,
)
