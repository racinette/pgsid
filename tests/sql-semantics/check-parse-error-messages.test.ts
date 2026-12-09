import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// An error the server raises while it prepares a CHECK, before it computes any part of it, comes
// with the server's message in every target: preparing a call the role may not execute (42501),
// for a table's check and a domain's.
const schema = `CREATE ROLE writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(bigint) FROM PUBLIC;
CREATE DOMAIN small AS integer CONSTRAINT small_abs CHECK (abs(VALUE::bigint) < 100);
CREATE TABLE refused (n integer, CONSTRAINT b_small CHECK (abs(n::bigint) < 100));
CREATE TABLE domained (d small, CONSTRAINT a_rejects CHECK (d <> 0));
GRANT INSERT ON refused, domained TO writer;
`
const queries = `-- name: InsertRefused :exec
INSERT INTO refused (n) VALUES (@n);

-- name: InsertDomained :exec
INSERT INTO domained (d) VALUES (@d);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-parse-error-messages-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    checks: { role: writer }
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      driver: pgx
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-parse-error-messages')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-parse-error-messages')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write made as writer: 'accepted', or its error's SQLSTATE and message.
const server = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN; SET LOCAL ROLE writer')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { code: string; message: string }) => `${error.code} ${error.message}`,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const denied = 'permission denied for function abs'

it('the server fails these writes while it prepares the checks', async () => {
  expect(await server('INSERT INTO refused VALUES ($1)', [5])).toBe(`42501 ${denied}`)
  expect(await server('INSERT INTO domained VALUES ($1)', [5])).toBe(`42501 ${denied}`)
})

type Validation = { ok: boolean; error?: { error?: { code?: string; message?: string } } }

it("gives the server's message in TypeScript validators and queries", async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const failed = (result: Validation) =>
    `${result.error?.error?.code} ${result.error?.error?.message}`
  expect(failed(checks['validatePublicRefusedChecks']!({ n: 5 }))).toBe(`42501 ${denied}`)
  expect(failed(checks['validatePublicDomainedChecks']!({ d: 5 }))).toBe(`42501 ${denied}`)
  type Query = (
    db: unknown,
    params: object,
  ) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
  const run = async (file: string, params: object) => {
    const query = (
      (await import(join(root, `generated/runtime/rows/${file}.ts`))) as Record<string, Query>
    )[file[0]!.toLowerCase() + file.slice(1)]!
    let calls = 0
    const result = await query(
      {
        queryText: () => {
          calls++
          return Promise.resolve({ rows: [], rowCount: 1 })
        },
      },
      params,
    )
    return [result.ok ? 'accepted' : `${result.error!.code} ${result.error!.message}`, calls]
  }
  expect(await run('InsertRefused', { n: 5 })).toEqual([`42501 ${denied}`, 0])
  expect(await run('InsertDomained', { d: 5 })).toEqual([`42501 ${denied}`, 0])
})

const goValidators = `package public

import (
	"errors"
	"testing"

	pgsid "example.com/pgsid-check-parse-error-messages/generated/go/pgsid"
)

func pointer[T any](value T) *T { return &value }

func TestParseErrorMessages(t *testing.T) {
	expect := func(name string, failure error, code, message string) {
		t.Helper()
		var sql *pgsid.SQLError
		if !errors.As(failure, &sql) || sql.SQLState() != code || sql.Message() != message {
			t.Errorf("%s: %v", name, failure)
		}
	}
	expect("a table's check", ValidatePublicRefusedChecks(PublicRefusedCheckInput{}), "42501", ${JSON.stringify(denied)})
	expect("a domain's check", ValidatePublicDomainedChecks(PublicDomainedCheckInput{D: KnownCheckValue(pointer(Small(5)))}), "42501", ${JSON.stringify(denied)})
}
`

const goQueries = `package rows

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	public "example.com/pgsid-check-parse-error-messages/generated/go/schema/public"
	pgsidpgx "example.com/pgsid-check-parse-error-messages/generated/go/queries/pgsid/pgx"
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
	expect := func(name string, err error, db *recordingDB, code, message string) {
		t.Helper()
		var sql interface {
			SQLState() string
			Message() string
		}
		if !errors.As(err, &sql) || sql.SQLState() != code || sql.Message() != message || db.calls != 0 {
			t.Errorf("%s: %v, sent %d", name, err, db.calls)
		}
	}
	db := &recordingDB{}
	expect("a table's check", New(db).InsertRefused(context.Background(), InsertRefusedParams{N: pointer(int32(5))}), db, "42501", ${JSON.stringify(denied)})
	db = &recordingDB{}
	expect("a domain's check", New(db).InsertDomained(context.Background(), InsertDomainedParams{D: pointer(public.Small(5))}), db, "42501", ${JSON.stringify(denied)})
}
`

it("gives the server's message in Go validators and queries", async () => {
  await writeFile(join(root, 'generated/go/schema/public/messages_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/messages_test.go'), goQueries)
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
  "gives the server's message in Rust validators",
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    let expect = |result: Result<(), CheckError>, code: &str, message: &str| {
        assert!(
            matches!(&result, Err(CheckError::Evaluation { error, .. }) if error.code() == code && error.message() == message),
            "{result:?}"
        );
    };
    expect(RefusedCheckInput::default().validate(), "42501", ${JSON.stringify(denied)});
    expect(DomainedCheckInput { d: CheckValue::Value(Small(5)) }.validate(), "42501", ${JSON.stringify(denied)});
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
