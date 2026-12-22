import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The server reads every value of a row before it routes the row: a value only one partition's
// check reads, whose reading fails, fails the row wherever it lands, where no partition takes it,
// and where computing its partition key raises an error.
const schema = `CREATE TABLE rr (k integer, t text) PARTITION BY LIST (k);
CREATE TABLE rr1 PARTITION OF rr (CONSTRAINT t_short CHECK (length(t) < 3)) FOR VALUES IN (1);
CREATE TABLE rr2 PARTITION OF rr FOR VALUES IN (2);
CREATE TABLE rk (k integer, t text) PARTITION BY RANGE ((100 / k));
CREATE TABLE rk1 PARTITION OF rk (CONSTRAINT t_short CHECK (length(t) < 3)) FOR VALUES FROM (0) TO (1000);
`
const queries = `-- name: InsertRr :exec
INSERT INTO rr (k, t) VALUES (@k, @t);

-- name: InsertRk :exec
INSERT INTO rk (k, t) VALUES (@k, @t);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-routing-readings-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    typescript:
      schema: { outDir: generated/schema }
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
  await writeGoModule(root, 'example.com/pgsid-check-routing-readings')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-routing-readings')
  const built = await buildProject({ baseDirectory: root, settings: { clientEncoding: 'UTF8' } })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write: 'accepted', or its error's message.
const server = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { message: string }) => error.message,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const nulByte = 'invalid byte sequence for encoding "UTF8": 0x00'
const noPartition = 'no partition of relation "rr" found for row'
const tShort = 'new row for relation "rr1" violates check constraint "t_short"'

it('the server reads every value before it routes the row', async () => {
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [5, 'a\0b'])).toBe(nulByte)
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [2, 'a\0b'])).toBe(nulByte)
  expect(await server('INSERT INTO rk VALUES ($1, $2)', [0, 'a\0b'])).toBe(nulByte)
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [5, 'ab'])).toBe(noPartition)
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [5, 'é'])).toBe(noPartition)
  expect(await server('INSERT INTO rk VALUES ($1, $2)', [0, 'ab'])).toBe('division by zero')
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [2, 'abc'])).toBe('accepted')
  expect(await server('INSERT INTO rr VALUES ($1, $2)', [1, 'abc'])).toBe(tShort)
})

it('reads every value before routing in TypeScript', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => unknown
  >
  const read = {
    ok: false,
    error: { kind: 'evaluation', read: 't', error: { code: '22021', message: nulByte } },
  }
  expect(checks['validatePublicRrChecks']!({ k: 5, t: 'a\0b' })).toMatchObject(read)
  expect(checks['validatePublicRrChecks']!({ k: 2, t: 'a\0b' })).toMatchObject(read)
  expect(checks['validatePublicRkChecks']!({ k: 0, t: 'a\0b' })).toMatchObject(read)
  expect(checks['validatePublicRrChecks']!({ k: 5, t: 'ab' })).toMatchObject({
    ok: false,
    error: { kind: 'partition', message: noPartition },
  })
  // Text beyond ASCII under an undeclared server encoding leaves that reading undecided and skipped,
  // so no-partition still rejects the row.
  expect(checks['validatePublicRrChecks']!({ k: 5, t: 'é' })).toMatchObject({
    ok: false,
    error: { kind: 'partition', message: noPartition },
  })
  expect(checks['validatePublicRkChecks']!({ k: 0, t: 'ab' })).toMatchObject({
    ok: false,
    error: { kind: 'partition-key', error: { code: '22012' } },
  })
  expect(checks['validatePublicRrChecks']!({ k: 2, t: 'abc' })).toEqual({
    ok: true,
    value: undefined,
  })
  expect(checks['validatePublicRrChecks']!({ k: 1, t: 'abc' })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 't_short', relation: 'rr1' },
  })
  // The evaluations meet the reading first, wherever the row lands.
  expect(checks['evaluatePublicRrChecks']!({ k: 2, t: 'a\0b' })).toMatchObject({
    ok: true,
    value: [{ owner: 'public.rr1', constraint: 't_short', read: 't', relation: null }],
  })

  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  type Query = (
    db: unknown,
    params: object,
  ) => Promise<{ ok: boolean; error?: { message?: string } }>
  const run = async (file: string, name: string, params: object) => {
    let calls = 0
    const query = (
      (await import(join(root, `generated/runtime/rows/${file}.ts`))) as Record<string, Query>
    )[name]!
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
      return [result.ok ? 'accepted' : result.error!.message, calls]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  expect(await run('InsertRr', 'insertRr', { k: 5, t: 'a\0b' })).toEqual([nulByte, 0])
  expect(await run('InsertRr', 'insertRr', { k: 2, t: 'a\0b' })).toEqual([nulByte, 0])
  expect(await run('InsertRk', 'insertRk', { k: 0, t: 'a\0b' })).toEqual([nulByte, 0])
  expect(await run('InsertRr', 'insertRr', { k: 5, t: 'ab' })).toEqual([noPartition, 0])
  // Reading the text is undecided and skipped, so no-partition rejects unsent.
  expect(await run('InsertRr', 'insertRr', { k: 5, t: 'é' })).toEqual([noPartition, 0])
})

const goValidators = `package public

import (
	"errors"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestRoutingReadings(t *testing.T) {
	read := func(name string, failure pgsid.CheckValidationFailure) {
		t.Helper()
		var sql *pgsid.SQLError
		if !errors.As(failure, &sql) || sql.SQLState() != "22021" || sql.Message() != ${JSON.stringify(nulByte)} {
			t.Errorf("%s: %v", name, failure)
		}
	}
	read("no partition", ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(5)), T: pgsid.KnownCheckValue("a\\x00b")}))
	read("a partition not reading the value", ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(2)), T: pgsid.KnownCheckValue("a\\x00b")}))
	read("a key failing", ValidatePublicRkChecks(PublicRkCheckInput{K: pgsid.KnownCheckValue(int32(0)), T: pgsid.KnownCheckValue("a\\x00b")}))
	if failure, ok := ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(5)), T: pgsid.KnownCheckValue("ab")}).(*pgsid.CheckPartitionFailure); !ok || failure.Error() != ${JSON.stringify(noPartition)} {
		t.Errorf("no partition: %v", failure)
	}
	if failure, ok := ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(5)), T: pgsid.KnownCheckValue("é")}).(*pgsid.CheckPartitionFailure); !ok || failure.Error() != ${JSON.stringify(noPartition)} {
		t.Errorf("an undecided reading before no partition: %v", failure)
	}
	if failure, ok := ValidatePublicRkChecks(PublicRkCheckInput{K: pgsid.KnownCheckValue(int32(0)), T: pgsid.KnownCheckValue("ab")}).(*pgsid.CheckPartitionKeyFailure); !ok || failure.SQLState() != "22012" {
		t.Errorf("a key failing: %v", failure)
	}
	if failure := ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(2)), T: pgsid.KnownCheckValue("abc")}); failure != nil {
		t.Errorf("a partition not reading the value: %v", failure)
	}
	if violation, ok := ValidatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(1)), T: pgsid.KnownCheckValue("abc")}).(*pgsid.CheckViolation); !ok || violation.Error() != ${JSON.stringify(tShort)} {
		t.Errorf("the partition's check: %v", violation)
	}
	checks, err := EvaluatePublicRrChecks(PublicRrCheckInput{K: pgsid.KnownCheckValue(int32(2)), T: pgsid.KnownCheckValue("a\\x00b")})
	if err != nil || len(checks) != 1 || checks[0].Owner() != "public.rr1" || checks[0].Constraint() != "t_short" {
		t.Errorf("the evaluations meet the reading: %v %v", checks, err)
	}
}
`

const goQueries = `package rows

import (
	pgsid "github.com/racinette/pgsid/go"
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	pgsidpgx "example.com/pgsid-check-routing-readings/generated/go/queries/pgsid/pgx"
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
	read := ${JSON.stringify(`${nulByte} (SQLSTATE 22021)`)}
	db := &recordingDB{}
	expect("no partition", New(db).InsertRr(context.Background(), InsertRrParams{K: pgsid.NullFromPtr(pointer(int32(5))), T: pgsid.NullFromPtr(pointer("a\\x00b"))}), db, read, 0)
	db = &recordingDB{}
	expect("a partition not reading the value", New(db).InsertRr(context.Background(), InsertRrParams{K: pgsid.NullFromPtr(pointer(int32(2))), T: pgsid.NullFromPtr(pointer("a\\x00b"))}), db, read, 0)
	db = &recordingDB{}
	expect("a key failing", New(db).InsertRk(context.Background(), InsertRkParams{K: pgsid.NullFromPtr(pointer(int32(0))), T: pgsid.NullFromPtr(pointer("a\\x00b"))}), db, read, 0)
	db = &recordingDB{}
	expect("an undecided reading before no partition", New(db).InsertRr(context.Background(), InsertRrParams{K: pgsid.NullFromPtr(pointer(int32(5))), T: pgsid.NullFromPtr(pointer("é"))}), db, ${JSON.stringify(noPartition)}, 0)
}
`

it('reads every value before routing in Go', async () => {
  await writeFile(join(root, 'generated/go/schema/public/routing_readings_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/routing_readings_test.go'), goQueries)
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
  'reads every value before routing in Rust',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn read(name: &str, result: Result<(), CheckError>) {
    assert!(
        matches!(&result, Err(CheckError::Evaluation { error, .. }) if error.code() == "22021" && error.message() == ${JSON.stringify(nulByte)}),
        "{name}: {result:?}"
    );
}

fn main() {
    read("no partition", RrCheckInput { k: CheckValue::Value(5), t: CheckValue::Value("a\\0b".to_owned()) }.validate());
    read("a partition not reading the value", RrCheckInput { k: CheckValue::Value(2), t: CheckValue::Value("a\\0b".to_owned()) }.validate());
    read("a key failing", RkCheckInput { k: CheckValue::Value(0), t: CheckValue::Value("a\\0b".to_owned()) }.validate());
    let rejected = RrCheckInput { k: CheckValue::Value(5), t: CheckValue::Value("ab".to_owned()) }.validate();
    assert!(matches!(rejected, Err(CheckError::Partition { .. })), "no partition: {rejected:?}");
    let undecided = RrCheckInput { k: CheckValue::Value(5), t: CheckValue::Value("é".to_owned()) }.validate();
    assert!(matches!(undecided, Err(CheckError::Partition { .. })), "an undecided reading before no partition: {undecided:?}");
    let key = RkCheckInput { k: CheckValue::Value(0), t: CheckValue::Value("ab".to_owned()) }.validate();
    assert!(matches!(&key, Err(CheckError::PartitionKey { error, .. }) if error.code() == "22012"), "a key failing: {key:?}");
    let other = RrCheckInput { k: CheckValue::Value(2), t: CheckValue::Value("abc".to_owned()) }.validate();
    assert!(other.is_ok(), "a partition not reading the value: {other:?}");
    let violation = RrCheckInput { k: CheckValue::Value(1), t: CheckValue::Value("abc".to_owned()) }.validate();
    assert!(matches!(violation, Err(CheckError::Violation { constraint: "t_short", .. })), "the partition's check: {violation:?}");
    let evaluated = RrCheckInput { k: CheckValue::Value(2), t: CheckValue::Value("a\\0b".to_owned()) }.evaluate();
    assert!(
        matches!(evaluated.as_slice(), [CheckEvaluation { owner: "public.rr1", constraint: "t_short", read: Some("t"), .. }]),
        "the evaluations meet the reading: {evaluated:?}"
    );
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
