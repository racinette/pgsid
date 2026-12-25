import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeRuntimeDependency } from '../support/rust-crate.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import {
  deploymentTypeHolder,
  parsedTypeName,
  printedTypeReference,
  roleDependentNames,
  snapshotTypeName,
} from '../../src/catalog/type-lookup.js'
import { parseSql } from '../../src/ast.js'
import { inferQueryContract } from '../../src/query/nullability-walk.js'
import { tableColumnCases } from '../../src/query/check-cases.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { lowerDomainCheck, lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'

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
    await writeGoModule(root, 'example.com/names')
    await writeRuntimeDependency(root)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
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
    const tables = await read('ts/public/tables.ts')
    expect(field(tables, 'export type Bigint', 'n')).toBe('"n": _PgsidPg.Int8;')
    expect(field(tables, 'export type Date', 'd')).toBe('"d": _PgsidPg.Date;')
    expect(field(tables, 'export type Text', 't')).toBe('"t": string;')
    expect(field(tables, 'export type Int4', 'i')).toBe('"i": _PgsidPg.Int4;')
    expect(field(tables, 'export type Uses', 'ds')).toBe(
      '"ds": _PgsidPg.PgArray<_PgsidPg.Date, 1>;',
    )
    expect(field(tables, 'export type Uses', 'rowd')).toBe(
      '"rowd": import("./row-types.js").Date | null;',
    )
    const query = await read('tsq/q/Q.ts')
    for (const [name, type] of [
      ['d', '_PgsidPg.Date'],
      ['ds', '_PgsidPg.PgArray<_PgsidPg.Date, 1>'],
      ['t', 'string'],
      ['i', '_PgsidPg.Int4'],
      ['n', '_PgsidPg.Int8'],
      ['c1', '_PgsidPg.Date'],
      ['c2', 'string'],
      ['c3', '_PgsidPg.Int4'],
      ['c4', '_PgsidPg.Int8'],
      ['c5', '_PgsidPg.Int4'],
    ])
      expect(field(query, 'export type QRow', name!)).toBe(`"${name}": ${type};`)
    expect(field(query, 'export type QRow', 'rowd')).toBe(
      '"rowd": import("../../ts/public/row-types.js").Date | null;',
    )
    expect(await read('ts/public/domains.ts')).toContain(
      'export type Dday = _PgsidPg.Domain<_PgsidPg.Date, "public.dday">',
    )

    const goSchema = await read('go/schema/public/schema.go')
    expect(field(goSchema, 'type Bigint struct', 'N')).toMatch(/^N\s+int64\s/u)
    expect(field(goSchema, 'type Date struct', 'D')).toMatch(/^D\s+pgsid\.Date\s/u)
    expect(goSchema).toContain('func (value Pair) A() pgsid.Null[pgsid.Date] {')
    expect(goSchema).toContain('func (value Pair) B() pgsid.Null[string] {')
    expect(field(goSchema, 'type Uses struct', 'Rowd')).toMatch(
      /^Rowd\s+pgsid\.Null\[DateRowType\]\s/u,
    )
    const goQuery = await read('go/queries/q/q.go')
    expect(field(goQuery, 'type QRow struct', 'C1')).toMatch(/^C1\s+pgsid\.Date\s/u)
    expect(field(goQuery, 'type QRow struct', 'Rowd')).toMatch(
      /^Rowd\s+pgsid\.Null\[public\.DateRowType\]\s/u,
    )

    const rustSchema = await read('rust/schema/public.rs')
    expect(field(rustSchema, 'pub struct Bigint {', 'n')).toBe('pub n: i64,')
    expect(field(rustSchema, 'pub struct Date {', 'd')).toBe('pub d: ::pgsid::Date,')
    expect(field(rustSchema, 'pub struct Uses {', 'rowd')).toBe(
      'pub rowd: ::core::option::Option<row_types::Date>,',
    )
    const rustQuery = await read('rust/queries/q.rs')
    expect(field(rustQuery, 'pub struct QRow {', 'n')).toBe('pub n: i64,')
    expect(field(rustQuery, 'pub struct QRow {', 'c1')).toBe('pub c1: ::pgsid::Date,')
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
    const tables = await read('ts/public/tables.ts')
    expect(field(tables, 'export type T2', 'rowd')).toBe(
      '"rowd": import("./row-types.js").Date | null;',
    )
    expect(field(tables, 'export type T2', 'real_d')).toBe('"real_d": _PgsidPg.Date;')
    expect(field(await read('tsq/q/Q.ts'), 'export type QRow', 'real_d')).toBe(
      '"real_d": _PgsidPg.Date;',
    )
    expect(field(await read('tsq/q/P.ts'), 'export type PRow', 'v')).toBe(
      '"v": import("../../ts/public/row-types.js").Date | null;',
    )
    const rustQuery = await read('rust/queries/q.rs')
    expect(field(rustQuery, 'pub struct PRow {', 'v')).toBe(
      'pub v: ::core::option::Option<crate::db::public::row_types::Date>,',
    )
    expect(field(rustQuery, 'pub struct QRow {', 'real_d')).toBe('pub real_d: ::pgsid::Date,')
    const goQuery = await read('go/queries/q/q.go')
    expect(field(goQuery, 'type QRow struct', 'RealD')).toMatch(/^RealD\s+pgsid\.Date\s/u)
    expect(field(await read('go/queries/q/p.go'), 'type PRow struct', 'V')).toMatch(
      /^V\s+pgsid\.Null\[public\.DateRowType\]\s/u,
    )
  }, 180_000)
})

// The walk reads names of two conventions: the statement's, written under the project's search
// path, and the catalog's (view definitions, defaults, CHECKs, rendered function bodies), printed
// under an empty one. Under `public, pg_catalog`, `text` written in a statement is the NOT NULL
// domain public."text" and `date` the table's row type, while the same names printed by the server
// are pg_catalog's.
describe('nullability where the search path puts a schema before pg_catalog', () => {
  const schema = `
CREATE TABLE public."date" (id int PRIMARY KEY, d pg_catalog.date NOT NULL);
CREATE DOMAIN public."text" AS pg_catalog.text NOT NULL;
CREATE TABLE public.t (id int PRIMARY KEY, real_d pg_catalog.date NOT NULL, rowd public."date");
CREATE VIEW public.v AS SELECT NULL::pg_catalog.text AS x, t.real_d FROM public.t;
CREATE FUNCTION public.atomic_null() RETURNS pg_catalog.text LANGUAGE sql
  BEGIN ATOMIC SELECT NULL::pg_catalog.text; END;
INSERT INTO public."date" VALUES (1, '2020-01-01');
INSERT INTO public.t VALUES (1, '2020-01-01', NULL);
`
  const path = ['public', 'pg_catalog']
  let pg: PGlite
  let nullability: Awaited<ReturnType<typeof buildNullabilityCatalog>>
  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(schema)
    nullability = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: path })
    await pg.query("SELECT set_config('search_path', $1, false)", [pathSetting(path)])
  }, 120_000)
  afterAll(async () => {
    await pg.close()
  })
  const contract = async (sql: string) => {
    const parsed = await parseSql(sql)
    return (await inferQueryContract(parsed.stmts![0]!.stmt!, nullability)).outputs.map(
      (output) => [output.name, output.notNull] as const,
    )
  }
  const server = async (sql: string) => {
    try {
      const result = await pg.query<Record<string, unknown>>(sql)
      return { rows: result.rows, fields: result.fields.map((field) => field.name) }
    } catch (error) {
      return { error: (error as { code?: string }).code }
    }
  }

  it('reads the names of view definitions and rendered bodies as pg_catalog types', async () => {
    // The server stores the view's cast and the body's as pg_catalog.text, and both give NULL.
    expect(await server('SELECT x, real_d FROM v')).toEqual({
      rows: [{ x: null, real_d: new Date('2020-01-01T00:00:00.000Z') }],
      fields: ['x', 'real_d'],
    })
    expect(await server('SELECT atomic_null() AS a')).toEqual({
      rows: [{ a: null }],
      fields: ['a'],
    })
    expect(await contract('SELECT x, real_d FROM v')).toEqual([
      ['x', false],
      ['real_d', true],
    ])
    expect(await contract('SELECT atomic_null() AS a')).toEqual([['a', false]])
  })

  it("reads a statement's own names under the search path", async () => {
    // `text` written here is the NOT NULL domain, whose cast of NULL raises; pg_catalog.text's
    // gives NULL.
    expect(await server('SELECT NULL::text AS y')).toEqual({ error: '23502' })
    expect(await server('SELECT NULL::pg_catalog.text AS z')).toEqual({
      rows: [{ z: null }],
      fields: ['z'],
    })
    expect(await contract('SELECT NULL::text AS y')).toEqual([['y', true]])
    expect(await contract('SELECT NULL::pg_catalog.text AS z')).toEqual([['z', false]])
    // `date` written here is the table's row type, which expands to its columns.
    expect(await server('SELECT (NULL::date).*')).toEqual({
      rows: [{ id: null, d: null }],
      fields: ['id', 'd'],
    })
    expect(await contract('SELECT (NULL::date).*')).toEqual([
      ['id', false],
      ['d', false],
    ])
  })

  it('reads a pg_catalog.date column and a row-type column as the server does', async () => {
    expect(await server('SELECT real_d, rowd, (rowd).* FROM t')).toEqual({
      rows: [{ real_d: new Date('2020-01-01T00:00:00.000Z'), rowd: null, id: null, d: null }],
      fields: ['real_d', 'rowd', 'id', 'd'],
    })
    expect(await contract('SELECT real_d, rowd, (rowd).* FROM t')).toEqual([
      ['real_d', true],
      ['rowd', false],
      ['id', false],
      ['d', false],
    ])
  })
})

describe('$user in the search path', () => {
  it('reports a type name whose meaning turns on the connecting role', async () => {
    const pg = await PGlite.create()
    try {
      await pg.exec(`CREATE SCHEMA app; CREATE TABLE app.mood (m text);
        CREATE TABLE public.thing (id int);`)
      const catalog = await snapshotCatalog(pg)
      // app could be the role's schema; public could not, nor any pg_ schema.
      expect(roleDependentNames(['$user', 'public'], catalog).types).toEqual(['mood'])
      expect(roleDependentNames(['public'], catalog).types).toEqual([])
      // Named anyway later on the path, app's types are found whatever the role.
      expect(roleDependentNames(['$user', 'public', 'app'], catalog).types).toEqual([])
      // A schema before $user holding the name decides it first.
      expect(roleDependentNames(['app', '$user'], catalog).types).toEqual([])
      // The server takes $user as the role's schema: under role postgres, none here.
      await pg.query("SELECT set_config('search_path', '\"$user\", public', false)")
      expect((await pg.query(`SELECT to_regtype('mood') AS t`)).rows).toEqual([{ t: null }])
      expect((await pg.query(`SELECT to_regtype('thing') AS t`)).rows).toEqual([{ t: 'thing' }])
    } finally {
      await pg.close()
    }
  })

  it('refuses to build a project whose type names turn on the connecting role', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-role-schema-'))
    try {
      await writeFile(
        join(root, 'schema.sql'),
        "CREATE SCHEMA app; CREATE TYPE app.mood AS ENUM ('a');\n",
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        "migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  searchPath: ['$user', public]\n",
      )
      await expect(buildProject({ baseDirectory: root })).rejects.toThrow(
        'type "mood"; name the schemas in sql.searchPath instead',
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        "migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  searchPath: ['$user', public, app]\n",
      )
      expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)
})

// The CHECK readers compare a cast's type in a stored CHECK, which the server prints under an
// empty search path, with one in a statement, which the walk qualifies under the project's path.
// A type of the deployment named as a built-in one is not that built-in type.
describe('CHECK readings where a type of the deployment is named as a built-in one', () => {
  it('does not entail from a cast to a domain named text what a cast to text would', async () => {
    const pg = await PGlite.create()
    try {
      // The domain compares as bpchar, blank-insensitively, where text does not.
      await pg.exec(`
CREATE DOMAIN public."text" AS pg_catalog.bpchar NOT NULL;
CREATE TABLE public.e (id int PRIMARY KEY, k varchar(4) NOT NULL, x int,
  CONSTRAINT kx CHECK (k <> 'a ' OR x IS NOT NULL));
INSERT INTO public.e VALUES (1, 'a', NULL);`)
      const path = ['public', 'pg_catalog']
      const catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: path })
      await pg.query("SELECT set_config('search_path', $1, false)", [pathSetting(path)])
      const contract = async (sql: string) =>
        (await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)).outputs.map(
          (output) => [output.name, output.notNull],
        )
      // `text` here is the domain: the row whose k is 'a' matches 'a ' and its x is NULL.
      expect((await pg.query(`SELECT x FROM e WHERE k = 'a '::text`)).rows).toEqual([{ x: null }])
      expect(await contract(`SELECT x FROM e WHERE k = 'a '::text`)).toEqual([['x', false]])
      // pg_catalog's text matches no row, and the CHECK makes x NOT NULL wherever it would.
      expect((await pg.query(`SELECT x FROM e WHERE k = 'a '::pg_catalog.text`)).rows).toEqual([])
      expect(await contract(`SELECT x FROM e WHERE k = 'a '::pg_catalog.text`)).toEqual([
        ['x', true],
      ])
    } finally {
      await pg.close()
    }
  }, 120_000)

  it("reads a column of a built-in type by its own CHECKs, not a same-named domain's", async () => {
    const pg = await PGlite.create()
    try {
      await pg.exec(`
CREATE TYPE public.mood AS ENUM ('x', 'y');
CREATE DOMAIN public."text" AS public.mood;
CREATE TABLE public.c (id int PRIMARY KEY, t pg_catalog.text NOT NULL CHECK (t <> 'x'));`)
      // The column is pg_catalog's text: the CHECK leaves every value but 'x'.
      await pg.query(`INSERT INTO public.c VALUES (1, 'zzz')`)
      expect((await pg.query(`SELECT t FROM public.c`)).rows).toEqual([{ t: 'zzz' }])
      for (const path of [['public'], ['public', 'pg_catalog']]) {
        const catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), {
          searchPath: path,
        })
        expect(tableColumnCases(catalog, 'public', 'c', ['t'], 'stored')).toBeUndefined()
      }
    } finally {
      await pg.close()
    }
  }, 120_000)
})

// A relation, a function and an operator are looked up along the same path as a type: `$user`
// stands for the connecting role's schema, and a schema literally named "$user" is not it.
describe('relation and routine lookup in the walk', () => {
  it('reads the search path as the server does', async () => {
    const pg = await PGlite.create()
    try {
      await pg.exec(`
CREATE SCHEMA "$user";
CREATE TABLE "$user".t (a int NOT NULL);
CREATE TABLE public.t (b int);
CREATE FUNCTION "$user".f() RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT 1';
CREATE FUNCTION public.f() RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT NULL::int';
CREATE TABLE public.pg_stats (x int NOT NULL);
INSERT INTO "$user".t VALUES (1);
INSERT INTO public.t VALUES (NULL);`)
      const path = ['$user', 'public']
      const catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: path })
      await pg.query("SELECT set_config('search_path', $1, false)", ['"$user", public'])
      const contract = async (sql: string) =>
        (await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog)).outputs.map(
          (output) => [output.name, output.notNull],
        )
      // Under role postgres $user names no schema, so t and f are public's.
      expect((await pg.query(`SELECT * FROM t`)).rows).toEqual([{ b: null }])
      expect(await contract(`SELECT * FROM t`)).toEqual([['b', false]])
      expect((await pg.query(`SELECT f() AS v`)).rows).toEqual([{ v: null }])
      expect(await contract(`SELECT f() AS v`)).toEqual([['v', false]])
      // pg_catalog is searched first for a relation too: pg_stats is the system view.
      const stats = await pg.query(`SELECT * FROM pg_stats LIMIT 0`)
      expect(stats.fields.map((field) => field.name)).toContain('schemaname')
      await expect(contract(`SELECT * FROM pg_stats`)).rejects.toThrow()
    } finally {
      await pg.close()
    }
  }, 120_000)

  it('reports relations and routines whose meaning turns on the connecting role', async () => {
    const pg = await PGlite.create()
    try {
      await pg.exec(`
CREATE SCHEMA postgres;
CREATE TABLE postgres.t2 (a int);
CREATE FUNCTION postgres.g() RETURNS int LANGUAGE sql AS 'SELECT 1';
CREATE TABLE public.thing (id int);`)
      const catalog = await snapshotCatalog(pg)
      // The server takes $user as the schema named as the role, postgres here.
      await pg.query("SELECT set_config('search_path', '\"$user\", public', false)")
      expect(
        (
          await pg.query(
            `SELECT relnamespace::regnamespace::text AS r FROM pg_class WHERE oid = to_regclass('t2')`,
          )
        ).rows,
      ).toEqual([{ r: 'postgres' }])
      const names = roleDependentNames(['$user', 'public'], catalog)
      expect(names.relations).toEqual(['t2'])
      expect(names.routines).toEqual(['g'])
      expect(names.types).toEqual(['t2'])
      expect(roleDependentNames(['$user', 'public', 'postgres'], catalog)).toEqual({
        types: [],
        relations: [],
        routines: [],
      })
    } finally {
      await pg.close()
    }
  }, 120_000)

  it('refuses to build a project whose relations turn on the connecting role', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-role-relation-'))
    try {
      await writeFile(
        join(root, 'schema.sql'),
        'CREATE SCHEMA app; CREATE SEQUENCE app.counter; CREATE TABLE public.thing (id int);\n',
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        "migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  searchPath: ['$user', public]\n",
      )
      await expect(buildProject({ baseDirectory: root })).rejects.toThrow(
        'relation "counter"; name the schemas in sql.searchPath instead',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)
})
