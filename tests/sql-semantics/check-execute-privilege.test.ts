import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { evaluating } from './check-evaluations.js'

// Preparing a CHECK checks EXECUTE on every function it calls as the session's current user
// (ExecInitFunc), and fails every row with 42501 where the user lacks it. pgsid assumes the role
// writing a row may execute every function the row's CHECKs call, so a CHECK calling a function
// revoked from PUBLIC is decided here as the server decides it for writer, which holds EXECUTE on
// each: on abs(integer) through trusted, whose privileges it inherits, on abs(bigint) and on
// below_hundred directly. Each table's a_rejects refuses n = 0.
const schema = `CREATE ROLE trusted;
CREATE ROLE writer;
GRANT trusted TO writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.abs(integer) TO trusted;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.abs(bigint) TO writer;
CREATE FUNCTION public.below_hundred(integer) RETURNS boolean LANGUAGE sql IMMUTABLE
  RETURN $1 < 100;
REVOKE EXECUTE ON FUNCTION public.below_hundred(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.below_hundred(integer) TO writer;
CREATE DOMAIN small AS integer CONSTRAINT small_abs CHECK (abs(VALUE::bigint) < 100);
CREATE TABLE inherited (n integer, CONSTRAINT a_rejects CHECK (n <> 0),
  CONSTRAINT b_small CHECK (abs(n) < 100));
CREATE TABLE restricted (n integer, CONSTRAINT a_rejects CHECK (n <> 0),
  CONSTRAINT b_small CHECK (abs(n::bigint) < 100));
CREATE TABLE own (n integer, CONSTRAINT a_rejects CHECK (n <> 0),
  CONSTRAINT b_small CHECK (public.below_hundred(n)));
CREATE TABLE domained (n integer, d small, CONSTRAINT a_rejects CHECK (n <> 0));
CREATE TABLE session (n integer, CONSTRAINT a_current_user CHECK (current_user <> 'nobody'),
  CONSTRAINT b_session_user CHECK (session_user <> 'nobody'),
  CONSTRAINT c_current_role CHECK (current_role <> 'nobody'),
  CONSTRAINT d_user CHECK (user <> 'nobody'));
CREATE TABLE asks (n integer,
  CONSTRAINT a_function CHECK (has_function_privilege('pg_catalog.abs(bigint)', 'EXECUTE')),
  CONSTRAINT b_schema CHECK (has_schema_privilege('public', 'USAGE')),
  CONSTRAINT c_table CHECK (has_table_privilege('public.own', 'INSERT')));
GRANT INSERT ON inherited, restricted, own, domained, session TO writer;
`

let root: string
let db: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-execute-privilege-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    typescript:
      schema: { outDir: generated/schema }
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-execute-privilege')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-execute-privilege')
  const built = await buildProject({ baseDirectory: root, settings: { clientEncoding: 'UTF8' } })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  catalog = await snapshotCatalog(db)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write made as writer: 'accepted', or its error's code and message.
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

// Each table's rows, with the constraint the server refuses each with as writer, null where it
// accepts it.
const rows: readonly {
  table: string
  row: { n: number; d?: number }
  refused: string | null
}[] = [
  { table: 'inherited', row: { n: 500 }, refused: 'b_small' },
  { table: 'inherited', row: { n: 0 }, refused: 'a_rejects' },
  { table: 'inherited', row: { n: 5 }, refused: null },
  { table: 'restricted', row: { n: 500 }, refused: 'b_small' },
  { table: 'restricted', row: { n: 0 }, refused: 'a_rejects' },
  { table: 'restricted', row: { n: -5 }, refused: null },
  { table: 'own', row: { n: 500 }, refused: 'b_small' },
  { table: 'own', row: { n: 0 }, refused: 'a_rejects' },
  { table: 'own', row: { n: 5 }, refused: null },
  // A domain's checks run as its value is read, before the row's.
  { table: 'domained', row: { n: 0, d: 500 }, refused: 'small_abs' },
  { table: 'domained', row: { n: 0, d: 5 }, refused: 'a_rejects' },
  { table: 'domained', row: { n: 1, d: -5 }, refused: null },
]

it('gives the verdicts the server gives as a role that may execute every function called', async () => {
  for (const { table, row, refused } of rows) {
    const values = row.d === undefined ? [row.n] : [row.n, row.d]
    const placeholders = values.map((_, index) => `$${index + 1}`).join(', ')
    const message = await server(`INSERT INTO ${table} VALUES (${placeholders})`, values)
    expect(message, `${table} ${JSON.stringify(row)}`).toBe(
      refused === null
        ? 'accepted'
        : refused === 'small_abs'
          ? '23514 value for domain small violates check constraint "small_abs"'
          : `23514 new row for relation "${table}" violates check constraint "${refused}"`,
    )
  }
})

it('decides every check that calls a function revoked from PUBLIC', () => {
  const groups = serverCheckGroups(
    catalog.tables.filter((table) => table.schema === 'public'),
    catalog.domains,
    catalog.domains,
    [],
    [],
    undefined,
    {},
    catalog.functions,
  )
  const plans = (name: string) =>
    groups.find((group) => group.source.name === name)!.checks.map(({ plan }) => plan)
  for (const name of ['inherited', 'restricted', 'own', 'small']) {
    expect(JSON.stringify(plans(name)), name).not.toContain('"uncertain"')
    expect(
      plans(name).every((plan) => plan.planning !== 'fails'),
      name,
    ).toBe(true)
  }
  // The checks keep their order by name: none is prepared before another's verdict.
  for (const name of ['inherited', 'restricted', 'own'])
    expect(
      plans(name).map((plan) => plan.name),
      name,
    ).toEqual(['a_rejects', 'b_small'])
})

it("leaves the session's user and role names, read in a CHECK, to the database", () => {
  const [group] = serverCheckGroups(
    catalog.tables.filter((table) => table.name === 'session'),
    catalog.domains,
    [],
  )
  expect(
    group!.checks.map(({ plan }) => {
      const reads = JSON.stringify(plan.expression).match(/"operation":"(\w+)"/gu) ?? []
      return [plan.name, plan.expression.kind, reads]
    }),
  ).toEqual([
    ['a_current_user', 'uncertain', ['"operation":"current_user"']],
    ['b_session_user', 'uncertain', ['"operation":"session_user"']],
    ['c_current_role', 'uncertain', ['"operation":"current_role"']],
    ['d_user', 'uncertain', ['"operation":"user"']],
  ])
})

it('leaves a privilege a CHECK asks of the role to the database', async () => {
  const checks = evaluating(
    (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
      string,
      (row: object) => { constraint: string; result: unknown }[]
    >,
  )
  expect(
    Object.fromEntries(
      checks['evaluatePublicAsksChecks']!({ n: 1 }).map((item) => [item.constraint, item.result]),
    ),
  ).toEqual({
    a_function: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
    b_schema: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
    c_table: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
  })
}, 300_000)

type Validation = {
  ok: boolean
  error?: { kind: string; constraint?: string }
}

it('validates rows in TypeScript as the server does', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const title = (table: string) => table[0]!.toUpperCase() + table.slice(1)
  for (const { table, row, refused } of rows)
    expect(
      checks[`validatePublic${title(table)}Checks`]!(row),
      `${table} ${JSON.stringify(row)}`,
    ).toEqual(
      refused === null
        ? { ok: true, value: undefined }
        : expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ kind: 'violation', constraint: refused }),
          }),
    )
  // A check reading the session's user is sent to the database.
  expect(checks['validatePublicSessionChecks']!({ n: 1 })).toEqual({ ok: true, value: undefined })
}, 300_000)

const goValidators = `package public

import (
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func refused(t *testing.T, name string, failure error, constraint string) {
	t.Helper()
	if constraint == "" {
		if failure != nil {
			t.Errorf("%s: %v", name, failure)
		}
		return
	}
	if violation, ok := failure.(*pgsid.CheckViolation); !ok || violation.Constraint() != constraint {
		t.Errorf("%s: %v", name, failure)
	}
}

func TestExecuteAssumed(t *testing.T) {
	refused(t, "inherited 500", ValidatePublicInheritedChecks(PublicInheritedCheckInput{N: pgsid.KnownCheckValue(int32(500))}), "b_small")
	refused(t, "inherited 0", ValidatePublicInheritedChecks(PublicInheritedCheckInput{N: pgsid.KnownCheckValue(int32(0))}), "a_rejects")
	refused(t, "inherited 5", ValidatePublicInheritedChecks(PublicInheritedCheckInput{N: pgsid.KnownCheckValue(int32(5))}), "")
	refused(t, "restricted 500", ValidatePublicRestrictedChecks(PublicRestrictedCheckInput{N: pgsid.KnownCheckValue(int32(500))}), "b_small")
	refused(t, "restricted 0", ValidatePublicRestrictedChecks(PublicRestrictedCheckInput{N: pgsid.KnownCheckValue(int32(0))}), "a_rejects")
	refused(t, "restricted -5", ValidatePublicRestrictedChecks(PublicRestrictedCheckInput{N: pgsid.KnownCheckValue(int32(-5))}), "")
	refused(t, "own 500", ValidatePublicOwnChecks(PublicOwnCheckInput{N: pgsid.KnownCheckValue(int32(500))}), "b_small")
	refused(t, "own 0", ValidatePublicOwnChecks(PublicOwnCheckInput{N: pgsid.KnownCheckValue(int32(0))}), "a_rejects")
	refused(t, "own 5", ValidatePublicOwnChecks(PublicOwnCheckInput{N: pgsid.KnownCheckValue(int32(5))}), "")
	refused(t, "domained 0 500", ValidatePublicDomainedChecks(PublicDomainedCheckInput{N: pgsid.KnownCheckValue(int32(0)), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Small](500))}), "small_abs")
	refused(t, "domained 0 5", ValidatePublicDomainedChecks(PublicDomainedCheckInput{N: pgsid.KnownCheckValue(int32(0)), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Small](5))}), "a_rejects")
	refused(t, "domained 1 -5", ValidatePublicDomainedChecks(PublicDomainedCheckInput{N: pgsid.KnownCheckValue(int32(1)), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Small](-5))}), "")
	_, err := NewSmall(500)
	if made, ok := err.(*pgsid.SQLError); !ok || made.SQLState() != "23514" || made.Message() != "value for domain small violates check constraint \\"small_abs\\"" {
		t.Errorf("500 as a small: %v", err)
	}
}
`

it('validates rows in Go as the server does', async () => {
  await writeFile(join(root, 'generated/go/schema/public/execute_assumed_test.go'), goValidators)
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/'],
    { cwd: root, env: { ...process.env, GOTOOLCHAIN: 'local' } },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'validates rows in Rust as the server does',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;
${rustDecoded}
fn main() {
    let inherited = |n| InheritedCheckInput { n: CheckValue::Value(n) }.validate();
    assert!(matches!(inherited(500), Err(CheckError::Violation { constraint: "b_small", .. })));
    assert!(matches!(inherited(0), Err(CheckError::Violation { constraint: "a_rejects", .. })));
    assert!(inherited(5).is_ok());
    let restricted = |n| RestrictedCheckInput { n: CheckValue::Value(n) }.validate();
    assert!(matches!(restricted(500), Err(CheckError::Violation { constraint: "b_small", .. })));
    assert!(matches!(restricted(0), Err(CheckError::Violation { constraint: "a_rejects", .. })));
    assert!(restricted(-5).is_ok());
    let own = |n| OwnCheckInput { n: CheckValue::Value(n) }.validate();
    assert!(matches!(own(500), Err(CheckError::Violation { constraint: "b_small", .. })));
    assert!(matches!(own(0), Err(CheckError::Violation { constraint: "a_rejects", .. })));
    assert!(own(5).is_ok());
    let domained = |n, d| DomainedCheckInput { n: CheckValue::Value(n), d: CheckValue::Value(sent_integer(d)) }.validate();
    let domain = domained(0, 500);
    assert!(
        matches!(domain, Err(CheckError::DomainViolation { constraint: "small_abs", .. })),
        "{domain:?}"
    );
    assert!(matches!(domained(0, 5), Err(CheckError::Violation { constraint: "a_rejects", .. })));
    assert!(domained(1, -5).is_ok());
    let made = Small::new(500).unwrap_err();
    assert_eq!((made.code(), made.message()), ("23514", "value for domain small violates check constraint \\"small_abs\\""));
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
