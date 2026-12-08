import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parse } from 'libpg-query'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { plannedFirst, serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { checkDatabaseHints } from '../../src/codegen/shared/check-diagnostics.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { importTypescriptChecks } from './check-production.js'

// load_domaintype_info plans a domain's own CHECKs, then each base domain's, each level's in the
// order the scan of pg_constraint by contypid meets their rows, which is the order they are
// stored in, not their names. stored_b is created before stored_a, and renaming late_a twice
// stores it after late_b; each pair fails while planned with errors that differ. alike_a and
// alike_b fail alike. outer's own check fails while planned before its base domain's, whose
// planning the evaluator does not compute (opaque is PL/pgSQL).
const schema = `CREATE FUNCTION opaque(integer) RETURNS integer LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN RETURN $1; END $$;
CREATE DOMAIN stored AS integer CONSTRAINT stored_b CHECK (VALUE > 1 / 0)
  CONSTRAINT stored_a CHECK (VALUE > sqrt(-1::float8));
CREATE DOMAIN late AS integer CONSTRAINT late_a CHECK (VALUE > sqrt(-1::float8))
  CONSTRAINT late_b CHECK (VALUE > 1 / 0);
ALTER DOMAIN late RENAME CONSTRAINT late_a TO late_tmp;
ALTER DOMAIN late RENAME CONSTRAINT late_tmp TO late_a;
CREATE DOMAIN alike AS integer CONSTRAINT alike_a CHECK (VALUE > 1 / 0)
  CONSTRAINT alike_b CHECK (VALUE > 2 / 0);
CREATE DOMAIN inner_opaque AS integer CONSTRAINT inner_check CHECK (VALUE > opaque(1));
CREATE DOMAIN outer_failing AS inner_opaque CONSTRAINT outer_check CHECK (VALUE > 1 / 0);
CREATE TABLE holds_stored (v stored);
CREATE TABLE holds_late (v late);
CREATE TABLE holds_alike (v alike);
CREATE TABLE holds_outer (v outer_failing);
`

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await parse('SELECT 1')
  await pg.exec(schema)
  catalog = await snapshotCatalog(pg)
}, 120_000)
afterAll(async () => pg?.close())

const server = async (domain: string): Promise<string> =>
  pg.query(`SELECT 5::public.${domain}`).then(
    () => 'accepted',
    (error: { code: string; message: string }) => `${error.code} ${error.message}`,
  )

it('plans a domain level in the order its rows are stored, as the server does', async () => {
  // Neither creation nor name order: the rows' stored order.
  expect(await server('stored')).toBe('22012 division by zero')
  expect(await server('late')).toBe('22012 division by zero')
  expect(
    (
      await pg.query<{ name: string }>(
        `SELECT conname AS name FROM pg_catalog.pg_constraint
         WHERE contypid = 'public.late'::regtype ORDER BY ctid`,
      )
    ).rows.map((row) => row.name),
  ).toEqual(['late_b', 'late_a'])
  expect(await server('alike')).toBe('22012 division by zero')
  expect(await server('outer_failing')).toBe('22012 division by zero')

  const groups = serverCheckGroups([], catalog.domains)
  const group = (name: string) => groups.find((item) => item.source.name === name)!
  for (const name of ['stored', 'late']) {
    const checks = group(name).checks
    expect(
      checks.every((check) => plannedFirst(check.plan)),
      name,
    ).toBe(true)
    for (const check of checks) {
      expect(check.plan.expression, name).toEqual({
        kind: 'uncertain',
        reason: 'context',
        waits: [{ kind: 'session-state', state: 'constraint-order' }],
      })
      expect(checkDatabaseHints(check.plan.expression), name).toContain(
        'in the order the database stores them',
      )
    }
  }
  expect(group('alike').checks.map((check) => check.plan.planning)).toEqual(['fails', 'fails'])
  // The domain's own level is planned before its base domain's.
  expect(
    group('outer_failing').checks.map((check) => [
      check.plan.name,
      check.plan.planning ?? check.plan.expression.kind,
    ]),
  ).toEqual([
    ['outer_check', 'fails'],
    ['inner_check', 'uncertain'],
  ])
})

it('reads values through those plans in generated TypeScript', async () => {
  const tables = catalog.tables.filter((table) => table.schema === 'public')
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-domain-planning-order-'))
  try {
    const generated = await importTypescriptChecks(
      directory,
      renderTypescriptSchemaCheckArtifacts(tables, catalog.domains, catalog.domains),
    )
    const validate = (table: string) =>
      (generated[`validatePublicHolds${table}Checks`] as (row: object) => object)({ v: 5 })
    // Undecided: the row is sent.
    expect(validate('Stored')).toEqual({ ok: true, value: undefined })
    expect(validate('Late')).toEqual({ ok: true, value: undefined })
    expect(validate('Alike')).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'alike_a', error: { code: '22012' } },
    })
    expect(validate('Outer')).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'outer_check', error: { code: '22012' } },
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)
