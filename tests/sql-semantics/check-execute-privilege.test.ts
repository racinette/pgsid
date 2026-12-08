import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { plannedFirst, serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { importTypescriptChecks } from './check-production.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// Preparing a CHECK checks EXECUTE on every function it calls as the session's current user,
// before any CHECK's verdict; a domain's checks are prepared as a value is read. writer holds
// EXECUTE on abs(integer) through trusted, whose privileges it inherits, and not on abs(bigint),
// which only superusers may execute; each table's a_rejects refuses n = 0.
const schema = `CREATE ROLE trusted;
CREATE ROLE writer;
GRANT trusted TO writer;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.abs(integer) TO trusted;
REVOKE EXECUTE ON FUNCTION pg_catalog.abs(bigint) FROM PUBLIC;
CREATE DOMAIN small AS integer CONSTRAINT small_abs CHECK (abs(VALUE::bigint) < 100);
CREATE DOMAIN small_ok AS integer CONSTRAINT small_ok_abs CHECK (abs(VALUE) < 100);
CREATE TABLE granted (n integer, CONSTRAINT a_rejects CHECK (n <> 0),
  CONSTRAINT b_small CHECK (abs(n) < 100));
CREATE TABLE refused (n integer, CONSTRAINT a_rejects CHECK (n <> 0),
  CONSTRAINT b_small CHECK (abs(n::bigint) < 100));
CREATE TABLE domained (n integer, d small, CONSTRAINT a_rejects CHECK (n <> 0));
CREATE TABLE domained_ok (n integer, d small_ok, CONSTRAINT a_rejects CHECK (n <> 0));
GRANT INSERT ON granted, refused, domained, domained_ok TO writer;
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
    `schema: schema.sql
sql:
  codegen:
    checks: { clientEncoding: UTF8, role: writer }
    typescript:
      schema: { outDir: generated/schema }
    go:
      driver: pgx
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-execute-privilege')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-execute-privilege')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  catalog = await snapshotCatalog(db)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write made as the role: 'accepted', or its error's message.
const server = async (role: string, sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec(`BEGIN; SET LOCAL ROLE ${role}`)
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { code: string; message: string }) => `${error.code} ${error.message}`,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const deniedSmall = '42501 permission denied for function abs'
const violation = (relation: string, constraint: string) =>
  `23514 new row for relation "${relation}" violates check constraint "${constraint}"`

it('checks EXECUTE on the calls of every CHECK before any verdict, as the writing role', async () => {
  expect(await server('writer', 'INSERT INTO granted VALUES ($1)', [500])).toBe(
    violation('granted', 'b_small'),
  )
  expect(await server('writer', 'INSERT INTO granted VALUES ($1)', [0])).toBe(
    violation('granted', 'a_rejects'),
  )
  // a_rejects' verdict comes after b_small is prepared.
  expect(await server('writer', 'INSERT INTO refused VALUES ($1)', [0])).toBe(deniedSmall)
  expect(await server('postgres', 'INSERT INTO refused VALUES ($1)', [0])).toBe(
    violation('refused', 'a_rejects'),
  )
  // A domain's checks are prepared as its value is read, before the row's checks.
  expect(await server('writer', 'INSERT INTO domained VALUES ($1, $2)', [0, 5])).toBe(deniedSmall)
  expect(await server('writer', 'INSERT INTO domained_ok VALUES ($1, $2)', [0, 500])).toBe(
    '23514 value for domain small_ok violates check constraint "small_ok_abs"',
  )
})

it('plans the checks as the declared role may execute their calls', () => {
  const tables = catalog.tables.filter((table) => table.schema === 'public')
  const plans = (context: { role?: string }) =>
    new Map(
      serverCheckGroups(tables, catalog.domains, catalog.domains, [], [], undefined, context).map(
        (group) => [group.source.name, group.checks.map(({ plan }) => plan)],
      ),
    )
  const privilege = { kind: 'session-state', state: 'execute-privilege' }
  const undecided = {
    kind: 'uncertain',
    reason: 'context',
    waits: [privilege],
  }
  const denied = {
    kind: 'parse-error',
    state: '42501',
    message: 'permission denied for function abs',
  }
  // Undeclared, or declared and not among the catalog's roles: undecided before every verdict.
  for (const context of [{}, { role: 'nobody' }]) {
    const planned = plans(context)
    for (const name of ['granted', 'refused', 'small', 'small_ok']) {
      const first = planned.get(name)![0]!
      expect(first.expression, name).toEqual(undecided)
      expect(plannedFirst(first), name).toBe(true)
    }
    expect(planned.get('granted')!.map((plan) => plan.name)).toEqual(['b_small', 'a_rejects'])
  }
  const writer = plans({ role: 'writer' })
  // Held through trusted: the checks keep their order by name and their verdicts.
  expect(writer.get('granted')!.map((plan) => [plan.name, plan.expression.kind])).toEqual([
    ['a_rejects', 'eval-scalar'],
    ['b_small', 'eval-scalar'],
  ])
  expect(writer.get('small_ok')![0]!.expression.kind).toBe('eval-scalar')
  expect(writer.get('refused')!.map((plan) => [plan.name, plan.expression])).toEqual([
    ['b_small', denied],
    ['a_rejects', expect.objectContaining({ kind: 'eval-scalar' })],
  ])
  expect(writer.get('refused')![0]!.planning).toBe('fails')
  expect(writer.get('small')![0]!).toMatchObject({ expression: denied, planning: 'fails' })
  // A superuser holds every privilege.
  const superuser = plans({ role: 'postgres' })
  expect(superuser.get('refused')!.map((plan) => plan.expression.kind)).toEqual([
    'eval-scalar',
    'eval-scalar',
  ])
  // The reason names the setting that declares the role.
  expect(checkDatabaseHints(plans({}).get('refused')![0]!.expression)).toContain(
    'sql.codegen.checks.role',
  )
})

type Validation = {
  ok: boolean
  error?: { kind: string; constraint?: string; error?: { code?: string; message?: string } }
}

it('validates rows in TypeScript as the declared role, and sends them undeclared', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  expect(checks['validatePublicGrantedChecks']!({ n: 500 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'b_small' },
  })
  expect(checks['validatePublicRefusedChecks']!({ n: 0 })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', constraint: 'b_small', error: { code: '42501' } },
  })
  expect(checks['validatePublicDomainedChecks']!({ n: 0, d: 5 })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', constraint: 'small_abs', error: { code: '42501' } },
  })
  expect(checks['validatePublicDomainedOkChecks']!({ n: 0, d: 500 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'small_ok_abs' },
  })
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-execute-privilege-undeclared-'))
  try {
    const undeclared = (await importTypescriptChecks(
      directory,
      renderTypescriptSchemaCheckArtifacts(
        catalog.tables.filter((table) => table.schema === 'public'),
        catalog.domains,
      ),
    )) as Record<string, (row: object) => Validation>
    for (const [name, row] of [
      ['validatePublicGrantedChecks', { n: 500 }],
      ['validatePublicRefusedChecks', { n: 0 }],
      ['validatePublicDomainedOkChecks', { n: 0, d: 500 }],
    ] as const)
      expect(undeclared[name]!(row), name).toEqual({ ok: true, value: undefined })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

const goValidators = `package public

import (
	"errors"
	"testing"

	pgsid "example.com/pgsid-check-execute-privilege/generated/go/pgsid"
)

func pointer[T any](value T) *T { return &value }

func TestExecutePrivilege(t *testing.T) {
	if violation, ok := ValidatePublicGrantedChecks(PublicGrantedCheckInput{N: KnownCheckValue(pointer(int32(500)))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "b_small" {
		t.Errorf("a function the role may execute: %v", violation)
	}
	var sql *pgsid.SQLError
	if failure := ValidatePublicRefusedChecks(PublicRefusedCheckInput{N: KnownCheckValue(pointer(int32(0)))}); !errors.As(failure, &sql) || sql.SQLState() != "42501" {
		t.Errorf("a function the role may not execute: %v", failure)
	}
	if failure := ValidatePublicDomainedChecks(PublicDomainedCheckInput{N: KnownCheckValue(pointer(int32(0))), D: KnownCheckValue(pointer(Small(5)))}); !errors.As(failure, &sql) || sql.SQLState() != "42501" {
		t.Errorf("a domain's function the role may not execute: %v", failure)
	}
	if violation, ok := ValidatePublicDomainedOkChecks(PublicDomainedOkCheckInput{N: KnownCheckValue(pointer(int32(0))), D: KnownCheckValue(pointer(SmallOk(500)))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "small_ok_abs" {
		t.Errorf("a domain's function the role may execute: %v", violation)
	}
}
`

it('validates rows in Go as the declared role', async () => {
  await writeFile(join(root, 'generated/go/schema/public/execute_privilege_test.go'), goValidators)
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
  'validates rows in Rust as the declared role',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    let granted = GrantedCheckInput { n: CheckValue::Value(500) }.validate();
    assert!(
        matches!(granted, Err(CheckError::Violation { constraint: "b_small", .. })),
        "a function the role may execute: {granted:?}"
    );
    let refused = RefusedCheckInput { n: CheckValue::Value(0) }.validate();
    assert!(
        matches!(&refused, Err(CheckError::Evaluation { error, .. }) if error.code() == "42501"),
        "a function the role may not execute: {refused:?}"
    );
    let domain = DomainedCheckInput { n: CheckValue::Value(0), d: CheckValue::Value(Small(5)) }.validate();
    assert!(
        matches!(&domain, Err(CheckError::Evaluation { error, .. }) if error.code() == "42501"),
        "a domain's function the role may not execute: {domain:?}"
    );
    let held = DomainedOkCheckInput { n: CheckValue::Value(0), d: CheckValue::Value(SmallOk(500)) }.validate();
    assert!(
        matches!(held, Err(CheckError::DomainViolation { constraint: "small_ok_abs", .. })),
        "a domain's function the role may execute: {held:?}"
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
