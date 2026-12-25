import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// A table CHECK violation in every target's text, against the server's: a plain table and
// constraint, and a table and a constraint whose names need quoting, one holding a double quote.
// A domain column's check that a table's evaluation meets names the column's domain, as the server
// reads the column's value as that domain, though a base domain declares the check. A domain the
// search path shows is named unqualified.
const schema = `CREATE TABLE plain (n integer, CONSTRAINT positive CHECK (n > 0));
CREATE DOMAIN bounded AS integer CONSTRAINT bounded CHECK (VALUE < 10);
CREATE TABLE limits (n bounded);
CREATE TABLE "Odd Rows" (n integer, CONSTRAINT "Odd ""Bound""" CHECK (n > 0));
CREATE SCHEMA app;
CREATE DOMAIN app.small AS integer CONSTRAINT small CHECK (VALUE < 10);
CREATE DOMAIN app.positive AS integer CONSTRAINT positive CHECK (VALUE > 0);
CREATE DOMAIN app.tiny AS app.positive CONSTRAINT tiny CHECK (VALUE < 5);
CREATE TABLE pair (a app.small, b app.tiny, CONSTRAINT ordered CHECK (a <= b));
`
const queries = `-- name: InsertPlain :exec
INSERT INTO plain (n) VALUES (@n);

-- name: InsertOdd :exec
INSERT INTO "Odd Rows" (n) VALUES (@n);
`

const goValidators = `package public

import (
	"encoding/json"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestMessages(t *testing.T) {
	zero := int32(0)
	document, err := json.Marshal(map[string]string{
		"plain": ValidatePublicPlainChecks(PublicPlainCheckInput{N: pgsid.KnownCheckValue(zero)}).Error(),
		"odd":   ValidatePublicOddRowsChecks(PublicOddRowsCheckInput{N: pgsid.KnownCheckValue(zero)}).Error(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_MESSAGES"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

const goExecutor = `package rows

import (
	pgsid "github.com/racinette/pgsid/go"
	"context"
	"encoding/json"
	"os"
	"testing"

	pgsidpgx "example.com/pgsid-check-violation-messages/generated/go/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func TestPrevalidation(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	zero := int32(0)
	document, err := json.Marshal(map[string]string{
		"plain": queries.InsertPlain(context.Background(), InsertPlainParams{N: pgsid.NullFromPtr(&zero)}).Error(),
		"odd":   queries.InsertOdd(context.Background(), InsertOddParams{N: pgsid.NullFromPtr(&zero)}).Error(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
	if err := os.WriteFile(os.Getenv("PGSID_PREVALIDATION"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

const rustMain = `mod db;

use db::pgsid::*;
use db::public::*;
${rustDecoded}
fn main() {
    let plain = PlainCheckInput { n: CheckValue::Value(0) }.validate().unwrap_err();
    let odd = OddRowsCheckInput { n: CheckValue::Value(0) }.validate().unwrap_err();
    assert_eq!(Bounded::new(10).unwrap_err().code(), "23514");
    let bounded = sent_integer::<Bounded>(10).validate_checks().unwrap_err();
    for error in [&plain, &odd] {
        if !matches!(error, CheckError::Violation { .. }) {
            panic!("{error:?}");
        }
    }
    if !matches!(bounded, CheckError::DomainViolation { .. }) {
        panic!("{bounded:?}");
    }
    println!("plain\\t{plain}");
    println!("odd\\t{odd}");
    println!("bounded\\t{bounded}");
}
`

type Run = (
  db: unknown,
  params: Record<string, unknown>,
) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
type Zod = Record<
  string,
  { safeParse(value: unknown): { success: boolean; error?: { issues: { message: string }[] } } }
> &
  Record<string, (schema: unknown) => Zod[string]>

let root: string
let db: PGlite
// The server's message for each table's row of zero.
const server: Record<string, string> = {}
// The server's message for a pair of zeros, which the second column's domain rejects.
let serverDomain: string
// The server's message for a value its domain on the search path rejects.
let serverBounded: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-violation-messages-'))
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
  await writeGoModule(root, 'example.com/pgsid-check-violation-messages')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-violation-messages')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  for (const [name, table] of [
    ['plain', 'plain'],
    ['odd', '"Odd Rows"'],
  ] as const)
    server[name] = await db.query(`INSERT INTO ${table} (n) VALUES (0)`).then(
      () => {
        throw new Error(`${table} took a row of zero`)
      },
      (error: Error & { code: string }) => {
        expect(error.code).toBe('23514')
        return error.message
      },
    )
  serverBounded = await db.query('INSERT INTO limits (n) VALUES (10)').then(
    () => {
      throw new Error('limits took 10')
    },
    (error: Error & { code: string }) => {
      expect(error.code).toBe('23514')
      return error.message
    },
  )
  serverDomain = await db.query('INSERT INTO pair (a, b) VALUES (0, 0)').then(
    () => {
      throw new Error('pair took a row of zeros')
    },
    (error: Error & { code: string }) => {
      expect(error.code).toBe('23514')
      return error.message
    },
  )
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it('the server names the relation and the constraint unqualified, each in double quotes as it is', () => {
  expect(server).toEqual({
    plain: 'new row for relation "plain" violates check constraint "positive"',
    odd: 'new row for relation "Odd Rows" violates check constraint "Odd "Bound""',
  })
})

it('the server names a domain outside the search path qualified, and one on it unqualified', () => {
  expect(serverDomain).toBe('value for domain app.tiny violates check constraint "positive"')
  expect(serverBounded).toBe('value for domain bounded violates check constraint "bounded"')
})

it("validates a TypeScript row and refines a zod shape with the server's domain message", async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => {
      ok: boolean
      error?: { kind: string; owner: string; constraint: string; domain?: string }
    }
  >
  const validation = checks['validatePublicPairChecks']!({ a: 0, b: 0 })
  expect(validation.error).toEqual({
    kind: 'violation',
    owner: 'app.positive',
    constraint: 'positive',
    domain: 'app.tiny',
  })
  expect(
    `value for domain ${validation.error!.domain} violates check constraint "${validation.error!.constraint}"`,
  ).toBe(serverDomain)
  // A shape that leaves the columns' domains unchecked, so the refinement meets them.
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Zod
  const parsed = zod['withPairChecks']!(
    z.object({ a: z.number(), b: z.number() }) as unknown as Zod[string],
  ).safeParse({ a: 0, b: 0 })
  expect(parsed.success).toBe(false)
  expect(parsed.error!.issues.map((issue) => issue.message)).toEqual([serverDomain])
})

it("rejects a TypeScript query's row and refines a zod shape with the server's message", async () => {
  const { insertPlain } = (await import(join(root, 'generated/runtime/rows/InsertPlain.ts'))) as {
    insertPlain: Run
  }
  const { insertOdd } = (await import(join(root, 'generated/runtime/rows/InsertOdd.ts'))) as {
    insertOdd: Run
  }
  let calls = 0
  const queryable = {
    queryText: () => {
      calls++
      return Promise.resolve({ rows: [], fields: [] })
    },
  }
  for (const [name, run] of [
    ['plain', insertPlain],
    ['odd', insertOdd],
  ] as const) {
    const result = await run(queryable, { n: 0 })
    expect(result.error, name).toMatchObject({ code: '23514', message: server[name] })
  }
  expect(calls).toBe(0)
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Zod
  for (const [name, shape, refine] of [
    ['plain', 'plainInsertSchema', 'withPlainChecks'],
    ['odd', 'oddRowsInsertSchema', 'withOddRowsChecks'],
  ] as const) {
    const parsed = zod[refine]!(zod[shape]!).safeParse({ n: 0 })
    expect(parsed.success, name).toBe(false)
    expect(parsed.error!.issues.map((issue) => issue.message)).toEqual([server[name]])
  }
})

it("validates a Go row and rejects a Go query's with the server's message", async () => {
  await writeFile(join(root, 'generated/go/schema/public/messages_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/prevalidation_test.go'), goExecutor)
  const env = {
    ...process.env,
    PGSID_MESSAGES: join(root, 'messages.json'),
    PGSID_PREVALIDATION: join(root, 'prevalidation.json'),
  }
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/', './generated/go/queries/rows/'],
    { cwd: root, env },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
  expect(JSON.parse(await readFile(env.PGSID_MESSAGES, 'utf8'))).toEqual(server)
  expect(JSON.parse(await readFile(env.PGSID_PREVALIDATION, 'utf8'))).toEqual(server)
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  "validates a Rust row with the server's message",
  async () => {
    await writeFile(join(root, 'rust/src/main.rs'), rustMain)
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(
      Object.fromEntries(
        result.stdout
          .trim()
          .split('\n')
          .map((line) => line.split('\t')),
      ),
    ).toEqual({ ...server, bounded: serverBounded })
  },
  1_000_000,
)
