import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parse } from 'libpg-query'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { plannedFirst, serverCheckGroups } from '../../src/codegen/shared/check-inputs.js'

// What planning a CHECK the evaluator leaves wholly to the database reads of the deployment's own
// casts, routines and domains (PostgreSQL 18.6): an implicit cast of the deployment's that the
// parser applied is computed over a constant (evaluate_function), a routine that is not immutable
// is never computed, an omitted parameter's default is inserted and computed, a coercion to a
// domain plans the CHECKs of the domain and of each domain beneath it, and a SQL function is
// expanded in place, its body's constants computed (one inline_function refuses, a strict function
// whose body is not strict, is not), and where the body comes to a constant, what is computed over
// that constant is computed too. pg_current_logfile is neither strict nor
// immutable, so none of these CHECKs is computed here; each table's a_rejects refuses n = 0. A
// condition's coercion to boolean is not printed in the CHECK's definition.
const superuser = { role: 'postgres' }
const schema = `CREATE TYPE public.flag AS ENUM ('yes', 'no');
CREATE FUNCTION public.flag_bool(public.flag) RETURNS boolean LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN IF $1::text = 'no' THEN RAISE EXCEPTION 'no flag'; END IF; RETURN true; END $$;
CREATE CAST (public.flag AS boolean) WITH FUNCTION public.flag_bool(public.flag) AS IMPLICIT;
CREATE FUNCTION public.stable_text(integer) RETURNS text LANGUAGE plpgsql STABLE
  AS $$ BEGIN RETURN $1::text; END $$;
CREATE FUNCTION public.immutable_text(integer) RETURNS text LANGUAGE plpgsql IMMUTABLE
  AS $$ BEGIN IF $1 = 0 THEN RAISE EXCEPTION 'zero text'; END IF; RETURN $1::text; END $$;
CREATE FUNCTION public.defaulted(a integer, b integer DEFAULT 1 / 0) RETURNS text
  LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN a::text; END $$;
CREATE FUNCTION public.expanded(integer) RETURNS text LANGUAGE sql IMMUTABLE
  AS 'SELECT $1::text || (1 / 0)::text';
CREATE FUNCTION public.computing(integer) RETURNS text LANGUAGE sql IMMUTABLE
  RETURN $1::text || (4 / 2)::text;
CREATE FUNCTION public.kept(integer) RETURNS text LANGUAGE sql IMMUTABLE STRICT
  RETURN coalesce($1, 1 / 0)::text;
CREATE FUNCTION public.zero(integer) RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 0';
CREATE DOMAIN public.small AS integer CONSTRAINT small_check CHECK (VALUE < 1000);
CREATE DOMAIN public.dividing AS integer CONSTRAINT dividing_check CHECK (VALUE > 1 / 0);
CREATE DOMAIN public.over_dividing AS public.dividing CONSTRAINT over_check CHECK (VALUE < 100);
`
const tables = {
  cast: "pg_current_logfile(CASE WHEN 'no'::flag THEN t END) IS NULL",
  stable: 'pg_current_logfile(t || stable_text(n)) IS NULL',
  immutable: 'pg_current_logfile(t || immutable_text(n)) IS NULL',
  constant: 'pg_current_logfile(t || immutable_text(0)) IS NULL',
  defaulted: 'pg_current_logfile(t || defaulted(n)) IS NULL',
  expanded: 'pg_current_logfile(t || expanded(n)) IS NULL',
  computing: 'pg_current_logfile(t || computing(n)) IS NULL',
  kept: 'pg_current_logfile(t || kept(n)) IS NULL',
  over_constant_call: 'pg_current_logfile(t || (10 / zero(n))) IS NULL',
  domain: 'pg_current_logfile(CASE WHEN n::small > 0 THEN t END) IS NULL',
  based: 'pg_current_logfile(CASE WHEN n::over_dividing > 0 THEN t END) IS NULL',
} as const
// The tables whose CHECK the planner may fail on, as the server's planning shows for them.
const failing = new Set([
  'cast',
  'constant',
  'defaulted',
  'expanded',
  'based',
  'over_constant_call',
])

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await parse('SELECT 1')
  await pg.exec(
    schema +
      Object.entries(tables)
        .map(
          ([name, check]) => `CREATE TABLE public.${name} (n integer, t text, d date,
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
    return await pg.query(`INSERT INTO public.${table} VALUES (0, 'x', DATE '2000-01-02')`).then(
      () => 'accepted',
      (error: { message: string }) => error.message,
    )
  } finally {
    await pg.exec('ROLLBACK')
  }
}

it("reads the deployment's casts, routines and domains as the server plans a CHECK", async () => {
  expect((await pg.query('SELECT current_user AS role')).rows).toEqual([superuser])
  const relations = catalog.tables.filter((table) => table.schema === 'public')
  const groups = serverCheckGroups(
    relations,
    catalog.domains,
    [],
    [],
    [],
    undefined,
    superuser,
    catalog.functions,
  )
  for (const name of Object.keys(tables)) {
    const message = await server(name)
    const group = groups.find((item) => item.source.name === name)!
    const database = group.checks.find((check) => check.plan.name === 'b_database')!
    expect(database.plan.expression.kind, name).toBe('uncertain')
    if (failing.has(name)) {
      expect(message, name).not.toContain('violates check constraint')
      expect(plannedFirst(database.plan), name).toBe(true)
    } else {
      expect(message, name).toBe(
        `new row for relation "${name}" violates check constraint "a_rejects"`,
      )
      expect(database.plan.planning, name).toBe('total')
      expect(
        group.checks.map((check) => check.plan.name),
        name,
      ).toEqual(['a_rejects', 'b_database'])
    }
  }
  // The planning failures the server gives.
  expect(await server('cast')).toBe('no flag')
  expect(await server('constant')).toBe('zero text')
  expect(await server('defaulted')).toBe('division by zero')
  expect(await server('expanded')).toBe('division by zero')
  expect(await server('over_constant_call')).toBe('division by zero')
  expect(await server('based')).toBe('division by zero')
})

it('reads them from the tree the catalog stores', () => {
  const facts = (name: string) =>
    catalog.tables
      .find((table) => table.name === name)!
      .constraints.find((constraint) => constraint.name === 'b_database')!.planningFacts
  expect(facts('cast')).toEqual({
    domains: [],
    expands: false,
    expanded: [],
    casts: [{ source: 'public.flag', target: 'pg_catalog.bool', context: 'i' }],
  })
  expect(facts('stable')).toEqual({ domains: [], expands: false, expanded: [], casts: [] })
  expect(facts('expanded')).toEqual({
    domains: [],
    expands: false,
    expanded: [{ schema: 'public', name: 'expanded' }],
    casts: [],
  })
  const over = catalog.domains.find((domain) => domain.name === 'over_dividing')!
  expect(facts('based')).toEqual({ domains: [over.oid], expands: false, expanded: [], casts: [] })
})
