import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parse } from 'libpg-query'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { plannedFirst, serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { importTypescriptChecks } from './check-production.js'
import type { CheckResult } from '../support/check-server-results.js'

// A CHECK the evaluator leaves wholly to the database is planned by the server before any
// verdict. Where no part its planner computes can fail, the verdicts named before it come first;
// where one may, it stands before them. pg_current_logfile is neither strict nor immutable, so
// none of these CHECKs is computed here; each table's a_rejects refuses n = 0. The server runs
// as postgres, a superuser, which may execute pg_current_logfile, revoked from PUBLIC; the
// checks are planned as that role.
const superuser = { role: 'postgres' }
const tables = {
  bare: 'pg_current_logfile(t) IS NULL',
  computed: 'pg_current_logfile(t || (1 + 1)::text) IS NULL',
  coerced: 'pg_current_logfile(CASE WHEN f > 1.5 THEN t END) IS NULL',
  runtime:
    'pg_current_logfile(CASE WHEN n > 1 / (CASE WHEN n > 0 THEN 0 ELSE n END) THEN t END) IS NULL',
  dividing: 'pg_current_logfile(t || (1 / 0)::text) IS NULL',
  overflowing: 'pg_current_logfile(CASE WHEN f > 1e400 THEN t END) IS NULL',
  folded:
    'pg_current_logfile(CASE WHEN n > 1 / (CASE WHEN true THEN 0 ELSE n END) THEN t END) IS NULL',
  domain: 'pg_current_logfile(CASE WHEN n::positive > 0 THEN t END) IS NULL',
} as const
// The tables whose CHECK the planner may fail on, as the server's planning shows for them.
const failing = new Set(['dividing', 'overflowing', 'folded', 'domain'])

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await parse('SELECT 1')
  await pg.exec(
    `CREATE DOMAIN public.positive AS integer CONSTRAINT positive_check CHECK (VALUE > 1 / 0);` +
      Object.entries(tables)
        .map(
          ([name, check]) => `CREATE TABLE public.${name} (n integer, t text, f real,
            CONSTRAINT a_rejects CHECK (n <> 0), CONSTRAINT b_database CHECK (${check}));`,
        )
        .join('\n'),
  )
  catalog = await snapshotCatalog(pg)
}, 120_000)
afterAll(async () => pg?.close())

const server = async (table: string): Promise<string> => {
  await pg.exec('BEGIN')
  try {
    return await pg.query(`INSERT INTO public.${table} VALUES (0, 'x', 1)`).then(
      () => 'accepted',
      (error: { message: string }) => error.message,
    )
  } finally {
    await pg.exec('ROLLBACK')
  }
}

it('keeps a CHECK no part of whose planning can fail among the verdicts, as the server does', async () => {
  const relations = catalog.tables.filter((table) => table.schema === 'public')
  expect((await pg.query('SELECT current_user AS role')).rows).toEqual([superuser])
  const groups = serverCheckGroups(relations, catalog.domains, [], [], [], undefined, superuser)
  // A role not declared may not execute it, which the server checks before any verdict.
  for (const group of serverCheckGroups(relations, catalog.domains, []))
    expect(
      group.checks.map((check) => [check.plan.name, plannedFirst(check.plan)]),
      group.source.name,
    ).toEqual([
      ['b_database', true],
      ['a_rejects', false],
    ])
  for (const name of Object.keys(tables)) {
    const message = await server(name)
    const group = groups.find((item) => item.source.name === name)!
    const database = group.checks.find((check) => check.plan.name === 'b_database')!
    expect(database.plan.expression.kind, name).toBe('uncertain')
    if (failing.has(name)) {
      expect(message, name).not.toContain('violates check constraint')
      expect(plannedFirst(database.plan), name).toBe(true)
      expect(
        group.checks.map((check) => check.plan.name),
        name,
      ).toEqual(['b_database', 'a_rejects'])
    } else {
      expect(message, name).toBe(
        `new row for relation "${name}" violates check constraint "a_rejects"`,
      )
      expect(database.plan.planning, name).toBe('total')
      expect(plannedFirst(database.plan), name).toBe(false)
      expect(
        group.checks.map((check) => check.plan.name),
        name,
      ).toEqual(['a_rejects', 'b_database'])
    }
  }
  // The planning failures the server gives.
  expect(await server('dividing')).toBe('division by zero')
  expect(await server('folded')).toBe('division by zero')
  expect(await server('domain')).toBe('division by zero')
  expect(await server('overflowing')).toContain('out of range for type double precision')
})

it('validates rows in that order in generated TypeScript', async () => {
  const relations = catalog.tables.filter((table) => table.schema === 'public')
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-planning-totality-'))
  try {
    const generated = await importTypescriptChecks(
      directory,
      renderTypescriptSchemaCheckArtifacts(relations, catalog.domains, [], {
        executionContext: superuser,
      }),
    )
    for (const name of Object.keys(tables)) {
      const title = name[0]!.toUpperCase() + name.slice(1)
      const row = { n: 0, t: 'x', f: 1 }
      const evaluate = generated[`evaluatePublic${title}Checks`] as (
        row: object,
      ) => { constraint: string; result: CheckResult }[]
      const validate = generated[`validatePublic${title}Checks`] as (row: object) => {
        ok: boolean
        error?: { kind: string; constraint: string }
      }
      const evaluations = evaluate(row)
      if (failing.has(name)) {
        expect(
          evaluations.map((item) => item.constraint),
          name,
        ).toEqual(['b_database', 'a_rejects'])
        // Undecided, not a decided error.
        const first = evaluations[0]!.result
        expect(first.ok, name).toBe(false)
        expect(['database', 'unsupported'], name).toContain(!first.ok && first.error.kind)
        // Undecided before the verdict: the row is sent.
        expect(validate(row), name).toEqual({ ok: true, value: undefined })
      } else {
        expect(
          evaluations.map((item) => item.constraint),
          name,
        ).toEqual(['a_rejects', 'b_database'])
        expect(validate(row), name).toMatchObject({
          ok: false,
          error: { kind: 'violation', constraint: 'a_rejects' },
        })
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

it('casts a NULL constant to NULL without computing it', async () => {
  // Every builtin cast's function is strict, and so are the input and output functions an I/O
  // cast calls, so the planner folds a cast of NULL to NULL.
  expect(
    (
      await pg.query(`SELECT c.oid FROM pg_catalog.pg_cast c
        LEFT JOIN pg_catalog.pg_proc f ON f.oid = c.castfunc
        JOIN pg_catalog.pg_type s ON s.oid = c.castsource
        JOIN pg_catalog.pg_type t ON t.oid = c.casttarget
        JOIN pg_catalog.pg_proc o ON o.oid = s.typoutput
        JOIN pg_catalog.pg_proc i ON i.oid = t.typinput
        WHERE (c.castmethod = 'f' AND NOT f.proisstrict)
          OR (c.castmethod = 'i' AND NOT (o.proisstrict AND i.proisstrict))`)
    ).rows,
  ).toEqual([])
})
