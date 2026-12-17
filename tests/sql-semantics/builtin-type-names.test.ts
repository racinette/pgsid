import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import {
  deploymentTypeHolder,
  parsedTypeName,
  printedTypeReference,
  snapshotTypeName,
} from '../../src/catalog/type-lookup.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { lowerDomainCheck, lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { buildProject } from '../../src/project-runtime.js'

// A relation's row type is a type of the relation's name, so a table can be named after a built-in
// type. The grammar takes a keyword type (bigint, integer, double precision, ...) as pg_catalog's
// whatever exists; any other unqualified name is the type of the first schema on the search path
// holding one, pg_catalog first unless the path names it (namespace.c). Every reading here is
// measured against the server.
const shadowing = `
CREATE SCHEMA app;
CREATE TABLE public."bigint" (n bigint NOT NULL);
CREATE TABLE public."date" (id int PRIMARY KEY, d date NOT NULL);
CREATE TABLE public."text" (t text NOT NULL);
CREATE TABLE public."int4" (i int4 NOT NULL);
CREATE DOMAIN app."uuid" AS text;
CREATE TYPE app.mood AS ENUM ('calm', 'busy');
`
// Columns, casts, domains, composites, arrays, ranges and routines spelling those names as the
// built-in types, written under the default search path.
const uses = `
CREATE DOMAIN public.dday AS date CHECK (VALUE > '2000-01-01'::date);
CREATE DOMAIN public.short_text AS text CHECK (length(VALUE) < CAST(5 AS int4));
CREATE TYPE public.pair AS (a date, b text, c int4, d bigint, e date[]);
CREATE TYPE public.drange AS RANGE (subtype = date);
CREATE TABLE public.uses (
  id int PRIMARY KEY,
  d date NOT NULL CHECK (d > '2000-01-01'::date),
  ds date[] NOT NULL CHECK (cardinality(ds) < 3 AND ds[1] >= CAST('2000-01-01' AS date)),
  t text NOT NULL CHECK (t <> 'x'::text),
  i int4 NOT NULL CHECK (i > 0::int4),
  n bigint NOT NULL CHECK (n > '0'::bigint),
  dd public.dday NOT NULL,
  st public.short_text NOT NULL,
  p public.pair NOT NULL,
  r public.drange NOT NULL,
  rowd public."date"
);
CREATE FUNCTION public.f(x date, y text) RETURNS int4 LANGUAGE sql IMMUTABLE AS 'SELECT 1';
CREATE PROCEDURE public.pr(x date, y bigint) LANGUAGE sql AS 'SELECT 1';
`

const paths: readonly (readonly string[])[] = [
  [],
  ['public'],
  ['public', 'pg_catalog'],
  ['pg_catalog', 'public'],
  ['app', 'public'],
  ['public', 'app', 'pg_catalog'],
]
const pathSetting = (path: readonly string[]) =>
  path.map((schema) => `"${schema.replaceAll('"', '""')}"`).join(', ')

describe('type names that a relation of the deployment shares with a built-in type', () => {
  let pg: PGlite
  let catalog: CatalogSnapshot
  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(shadowing + uses)
    catalog = await snapshotCatalog(pg)
  }, 120_000)
  afterAll(async () => {
    await pg.close()
  })

  it('reads a type name as the server looks it up, under each search path', async () => {
    const names = [
      'bigint',
      '"bigint"',
      'public."bigint"',
      'integer',
      'int4',
      '"int4"',
      'date',
      'date[]',
      'public.date',
      'pg_catalog.date',
      'text',
      'uuid',
      'mood',
      'app.mood',
      'double precision',
      'timestamp(3) with time zone',
      'character varying(5)',
      '"char"',
      'numeric(4,1)',
      'nosuch',
    ]
    const holds = deploymentTypeHolder(catalog)
    for (const path of paths) {
      await pg.query("SELECT set_config('search_path', $1, false)", [pathSetting(path)])
      const nullability = await buildNullabilityCatalog(catalog, { searchPath: path })
      for (const name of names) {
        const server = (
          await pg.query<{ schema: string; name: string; array: boolean }>(
            `SELECT n.nspname AS schema, e.typname AS name, t.typcategory = 'A' AS array
             FROM pg_type t
             JOIN pg_type e ON e.oid = CASE WHEN t.typcategory = 'A' THEN t.typelem ELSE t.oid END
             JOIN pg_namespace n ON n.oid = e.typnamespace
             WHERE t.oid = to_regtype($1)`,
            [name],
          )
        ).rows[0]
        const ours = printedTypeReference(name, path, holds)
        expect(ours, `${name} under ${pathSetting(path)}`).toEqual(server ?? null)
        // The query binder qualifies a name the statement leaves unqualified by the schema of the
        // deployment's type it reaches, and leaves pg_catalog's alone.
        const written = parsedTypeName(name)
        if (written?.names.length === 1 && !written.array)
          expect(
            nullability.resolveTypeName(written.names[0]!),
            `${name} under ${pathSetting(path)}`,
          ).toEqual(server && server.schema !== 'pg_catalog' ? [server.schema, server.name] : null)
      }
    }
    await pg.query("SELECT set_config('search_path', 'public', false)")
  })

  it('prints a type name described under a search path as the snapshot prints it', async () => {
    const holds = deploymentTypeHolder(catalog)
    const oids = (
      await pg.query<{ oid: number }>(
        `SELECT t.oid::int AS oid FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE (n.nspname IN ('public', 'app') AND t.typtype IN ('b', 'c', 'd', 'e', 'r', 'm'))
            OR t.oid IN ('int8'::regtype, 'int4'::regtype, 'date'::regtype, 'text'::regtype,
                         'uuid'::regtype, 'float8'::regtype, 'timestamptz'::regtype,
                         'varchar'::regtype, '"char"'::regtype, 'bpchar'::regtype,
                         'bit'::regtype, 'json'::regtype, 'daterange'::regtype)
            OR t.typelem IN ('int8'::regtype, 'date'::regtype, 'text'::regtype, 'int4'::regtype)
         ORDER BY 1`,
      )
    ).rows.map((row) => row.oid)
    await pg.query("SELECT set_config('search_path', '', false)")
    const printed = async () =>
      (
        await pg.query<{ name: string }>(
          `SELECT format_type(oid, NULL) AS name FROM unnest($1::oid[]) WITH ORDINALITY AS t(oid, at)
           ORDER BY at`,
          [oids],
        )
      ).rows.map((row) => row.name)
    const snapshotNames = await printed()
    expect(snapshotNames).toContain('public.date')
    expect(snapshotNames).toContain('public."bigint"')
    for (const path of paths) {
      await pg.query("SELECT set_config('search_path', $1, false)", [pathSetting(path)])
      const sessionNames = await printed()
      expect(
        sessionNames.map((name) => snapshotTypeName(name, path, holds)),
        pathSetting(path),
      ).toEqual(snapshotNames)
    }
    await pg.query("SELECT set_config('search_path', 'public', false)")
  })

  it('binds CHECK constraints over built-in types as it does without the shadowing relations', async () => {
    const plain = await PGlite.create()
    try {
      await plain.exec('CREATE SCHEMA app;' + uses.replace('rowd public."date"', 'rowd text'))
      const without = await snapshotCatalog(plain)
      const lowered = (snapshot: CatalogSnapshot) => {
        const table = snapshot.tables.find((item) => item.name === 'uses')!
        const tableChecks = table.constraints
          .filter((constraint) => constraint.definition.startsWith('CHECK'))
          .map((constraint) =>
            lowerTableCheck(
              table,
              constraint,
              snapshot.enums,
              snapshot.domains,
              'stored',
              snapshot.rangeTypes,
              snapshot.compositeTypeGraph,
            ),
          )
        const domainChecks = snapshot.domains
          .filter((domain) => domain.schema === 'public')
          .flatMap((domain) =>
            domain.checks.map((check) =>
              lowerDomainCheck(
                domain,
                check,
                snapshot.enums,
                snapshot.domains,
                snapshot.rangeTypes,
                snapshot.compositeTypeGraph,
              ),
            ),
          )
        return [...tableChecks, ...domainChecks].map((plan) => plan!.expression)
      }
      const shadowed = lowered(catalog)
      expect(shadowed).toHaveLength(7)
      for (const expression of shadowed) expect(hasUncertain(expression)).toBe(false)
      expect(shadowed).toEqual(lowered(without))
      // The server reads each column's type as the built-in one.
      const columns = (
        await pg.query<{ name: string; type: string }>(
          `SELECT a.attname AS name, format_type(a.atttypid, NULL) AS type FROM pg_attribute a
           WHERE a.attrelid = 'public.uses'::regclass AND a.attnum > 0 ORDER BY a.attnum`,
        )
      ).rows
      const table = catalog.tables.find((item) => item.name === 'uses')!
      await pg.query("SELECT set_config('search_path', '', false)")
      const unqualified = (
        await pg.query<{ name: string; type: string }>(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
           FROM pg_attribute a
           WHERE a.attrelid = 'public.uses'::regclass AND a.attnum > 0 ORDER BY a.attnum`,
        )
      ).rows
      await pg.query("SELECT set_config('search_path', 'public', false)")
      expect(table.columns.map((column) => column.typeName)).toEqual(
        unqualified.map((column) => column.type),
      )
      expect(Object.fromEntries(columns.map((column) => [column.name, column.type]))).toEqual({
        id: 'integer',
        d: 'date',
        ds: 'date[]',
        t: 'text',
        i: 'integer',
        n: 'bigint',
        dd: 'dday',
        st: 'short_text',
        p: 'pair',
        r: 'drange',
        rowd: 'public.date',
      })
    } finally {
      await plain.close()
    }
  })
})

// The generated types of every target, for the schema above and for a project whose search path
// puts public before pg_catalog, where `date` written unqualified is the table's row type.
describe('generated types for relations named after built-in types', () => {
  const roots: string[] = []
  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true })
  })

  const generate = async (searchPath: string, migration: string, queries: string) => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-builtin-type-names-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), migration)
    await writeFile(join(root, 'queries/q.sql'), queries)
    await writeFile(join(root, 'go.mod'), 'module example.com/names\n\ngo 1.22\n')
    await writeFile(
      join(root, 'pgsid.yaml'),
      `schema: schema.sql
sql:
  searchPath: ${searchPath}
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/ts }
      queries:
        out:
          queries: generated/tsq
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: generated/rust/schema, module: crate::db }
      queries:
        out:
          queries: generated/rust/queries
`,
    )
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    return (path: string) => readFile(join(root, 'generated', path), 'utf8')
  }
  const field = (source: string, declaration: string, name: string): string => {
    const start = source.indexOf(declaration)
    expect(start, declaration).toBeGreaterThanOrEqual(0)
    const line = source
      .slice(start)
      .split('\n')
      .find((text) => new RegExp(`^\\s*(?:pub )?"?${name}"?[?:\\s]`, 'iu').test(text))
    expect(line, `${declaration} ${name}`).toBeDefined()
    return line!.trim()
  }

  it('types columns, composites, domains and query results by the built-in types', async () => {
    const read = await generate(
      '[public]',
      shadowing + uses,
      `-- name: Q :one
SELECT d, ds, t, i, n, dd, p, rowd, '2020-01-01'::date AS c1, 'x'::text AS c2, 1::int4 AS c3,
  CAST(2 AS bigint) AS c4, f(d, t) AS c5 FROM uses LIMIT 1;
`,
    )
    const tables = await read('ts/public/tables.d.ts')
    expect(field(tables, 'export type Bigint', 'n')).toBe('"n": bigint;')
    expect(field(tables, 'export type Date', 'd')).toBe('"d": string;')
    expect(field(tables, 'export type Text', 't')).toBe('"t": string;')
    expect(field(tables, 'export type Int4', 'i')).toBe('"i": number;')
    expect(field(tables, 'export type Uses', 'ds')).toBe('"ds": (string | null)[];')
    expect(field(tables, 'export type Uses', 'rowd')).toBe('"rowd": {')
    const query = await read('tsq/q/Q.d.ts')
    for (const [name, type] of [
      ['d', 'string'],
      ['ds', '(string | null)[]'],
      ['t', 'string'],
      ['i', 'number'],
      ['n', 'bigint'],
      ['c1', 'string'],
      ['c2', 'string'],
      ['c3', 'number'],
      ['c4', 'bigint'],
      ['c5', 'number'],
    ])
      expect(field(query, 'export type QRow', name!)).toBe(`"${name}": ${type};`)
    expect(field(query, 'export type QRow', 'rowd')).toBe('"rowd": {')
    expect(await read('ts/public/domains.d.ts')).toContain('export type Dday = string & {')

    const goSchema = await read('go/schema/public/schema.go')
    expect(field(goSchema, 'type Bigint struct', 'N')).toMatch(/^N\s+int64\s/u)
    expect(field(goSchema, 'type Date struct', 'D')).toMatch(/^D\s+pgsid\.Date\s/u)
    expect(field(goSchema, 'type Pair struct', 'A')).toMatch(/^A\s+\*pgsid\.Date\s/u)
    expect(field(goSchema, 'type Pair struct', 'B')).toMatch(/^B\s+\*string\s/u)
    // Go reads a relation's row type as any value.
    expect(field(goSchema, 'type Uses struct', 'Rowd')).toMatch(/^Rowd\s+\*any\s/u)
    const goQuery = await read('go/queries/q/q.go')
    expect(field(goQuery, 'type QRow struct', 'C1')).toMatch(/^C1\s+pgsid\.Date\s/u)
    expect(field(goQuery, 'type QRow struct', 'Rowd')).toMatch(/^Rowd\s+\*any\s/u)

    const rustSchema = await read('rust/schema/public.rs')
    expect(field(rustSchema, 'pub struct Bigint {', 'n')).toBe('pub n: i64,')
    expect(field(rustSchema, 'pub struct Date {', 'd')).toBe('pub d: super::pgsid::Date,')
    expect(field(rustSchema, 'pub struct Uses {', 'rowd')).toBe(
      'pub rowd: ::core::option::Option<row_types::Date>,',
    )
    const rustQuery = await read('rust/queries/q.rs')
    expect(field(rustQuery, 'pub struct QRow {', 'n')).toBe('pub n: i64,')
    expect(field(rustQuery, 'pub struct QRow {', 'c1')).toBe('pub c1: crate::db::pgsid::Date,')
  }, 180_000)

  it('takes the row type where the search path puts its schema before pg_catalog', async () => {
    const migration = `CREATE TABLE public."date" (id int PRIMARY KEY, d pg_catalog.date NOT NULL);
SET search_path = public, pg_catalog;
CREATE TABLE public.t2 (id int PRIMARY KEY, rowd date, real_d pg_catalog.date NOT NULL);
`
    const pg = await PGlite.create()
    try {
      await pg.exec(migration)
      // The server takes the unqualified name as the table's row type.
      expect(
        (
          await pg.query<{ type: string }>(
            `SELECT format_type(atttypid, NULL) AS type FROM pg_attribute
             WHERE attrelid = 'public.t2'::regclass AND attname IN ('rowd', 'real_d')
             ORDER BY attnum`,
          )
        ).rows.map((row) => row.type),
      ).toEqual(['date', 'pg_catalog.date'])
      expect(
        (await pg.query<{ type: string }>(`SELECT pg_typeof($1::date)::text AS type`, [null]))
          .rows[0]!.type,
      ).toBe('date')
    } finally {
      await pg.close()
    }
    const read = await generate(
      '[public, pg_catalog]',
      migration,
      `-- name: Q :one
SELECT rowd, real_d FROM t2 LIMIT 1;
-- name: P :one
SELECT $1::date AS v;
`,
    )
    const tables = await read('ts/public/tables.d.ts')
    expect(field(tables, 'export type T2', 'rowd')).toBe('"rowd": {')
    expect(field(tables, 'export type T2', 'real_d')).toBe('"real_d": string;')
    expect(field(await read('tsq/q/Q.d.ts'), 'export type QRow', 'real_d')).toBe(
      '"real_d": string;',
    )
    expect(field(await read('tsq/q/P.d.ts'), 'export type PRow', 'v')).toBe('"v": {')
    const rustQuery = await read('rust/queries/q.rs')
    expect(field(rustQuery, 'pub struct PRow {', 'v')).toBe(
      'pub v: ::core::option::Option<crate::db::public::row_types::Date>,',
    )
    expect(field(rustQuery, 'pub struct QRow {', 'real_d')).toBe(
      'pub real_d: crate::db::pgsid::Date,',
    )
    const goQuery = await read('go/queries/q/q.go')
    expect(field(goQuery, 'type QRow struct', 'RealD')).toMatch(/^RealD\s+pgsid\.Date\s/u)
    expect(field(await read('go/queries/q/p.go'), 'type PRow struct', 'V')).toMatch(/^V\s+\*any\s/u)
  }, 180_000)
})
