import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { renderRustSchemaArtifacts } from '../../src/codegen/rust/schema.js'
import { columnCollation } from '../../src/codegen/shared/column-collations.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { parseConfigString } from '../../src/config/loader.js'

const other = (name: string, order: string, deterministic = true) => ({
  name,
  deterministic,
  order,
})

// Each column's type and the collation exported for it; null where none is.
const columns: Record<string, [string, ReturnType<typeof columnCollation>]> = {
  plain: ['text', 'default'],
  short: ['varchar(4) COLLATE "C"', 'C'],
  fixed: ['char(4) COLLATE "POSIX"', 'POSIX'],
  named: ['name', 'C'],
  named_default: ['name COLLATE "default"', 'default'],
  sorted: ['text COLLATE "en_US.utf8"', other('en_US.utf8', 'en_US.UTF-8')],
  builtin: ['text COLLATE ucs_basic', other('ucs_basic', 'C')],
  own: ['text COLLATE app.words', other('app.words', 'C')],
  // A collation of the project's own that takes a built-in's name is another collation.
  own_c: ['text COLLATE app."C"', other('app."C"', 'C')],
  own_quoted: ['text COLLATE app."a ""b"""', other('app."a ""b"""', 'C')],
  domain: ['code', 'C'],
  derived: ['long_code', 'C'],
  domain_default: ['label', 'default'],
  domain_override: ['code COLLATE "en_US.utf8"', other('en_US.utf8', 'en_US.UTF-8')],
  domain_to_default: ['code COLLATE "default"', 'default'],
  list: ['text[] COLLATE "C"', 'C'],
  grid: ['varchar(3)[][]', 'default'],
  codes: ['code[]', 'C'],
  count: ['integer', null],
  document: ['jsonb', null],
  single: ['"char"', null],
  pair: ['pair', null],
  pairs: ['pair[]', null],
  words: ['tsvector', null],
  mood: ['mood', null],
  numbers: ['int4range', null],
}

describe('the collation exported for a column', () => {
  let pg: PGlite
  let catalog: CatalogSnapshot

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(`
      CREATE SCHEMA app;
      CREATE COLLATION app.words FROM "C";
      CREATE COLLATION app."C" FROM "C";
      CREATE COLLATION app."a ""b""" FROM "C";
      CREATE DOMAIN code AS text COLLATE "C";
      CREATE DOMAIN long_code AS code;
      CREATE DOMAIN label AS text;
      CREATE TYPE pair AS (first text COLLATE "C", second text);
      CREATE TYPE mood AS ENUM ('good');
      CREATE TABLE every_kind (${Object.entries(columns)
        .map(([name, [type]]) => `${name} ${type}`)
        .join(', ')});
      CREATE VIEW seen AS SELECT short, plain || 'x' AS joined, count FROM every_kind;
      CREATE TABLE class (id integer, "__proto__" text, "a-b" name);
      CREATE TABLE numbers_only (id integer);
      CREATE TABLE accounts (id integer CHECK (id > 0), note text);
      CREATE TABLE accounts_select_schema (note text);
    `)
    catalog = await snapshotCatalog(pg)
  })
  afterAll(async () => {
    await pg.close()
  })

  it("is the column's own, and that of a domain or of an array's elements without one", () => {
    const table = catalog.tables.find((item) => item.name === 'every_kind')!
    expect(
      Object.fromEntries(
        table.columns.map((column) => [column.name, columnCollation(column, catalog)]),
      ),
    ).toEqual(Object.fromEntries(Object.entries(columns).map(([name, [, given]]) => [name, given])))
    const plain = table.columns.find((column) => column.name === 'sorted')!
    expect(columnCollation({ ...plain, collationDeterministic: false }, catalog)).toEqual(
      other('en_US.utf8', 'en_US.UTF-8', false),
    )
  })

  const config = parseConfigString(`
    migrations: [{ tool: sql, paths: [schema.sql] }]
    sql:
      codegen:
        typescript: { schema: { outDir: ts, zod: true } }
        go: { schema: { outDir: go } }
        rust: { schema: { outDir: rust, module: 'crate::db' } }
  `)

  it('is a constant of each relation with a text column in TypeScript', () => {
    const { artifacts, diagnostics } = renderTypescriptSchemaArtifacts(catalog, config, {}, '/out')
    expect(diagnostics).toEqual([])
    const file = (name: string) =>
      artifacts.find((artifact) => artifact.path === `/out/public/${name}.ts`)!.content
    const source = ts.createSourceFile('columns.ts', file('columns'), ts.ScriptTarget.ES2022, true)
    const constants = source.statements.flatMap((statement) =>
      ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((item) => item.name.getText())
        : [],
    )
    // A relation without a text column has none, and a reserved word gives way.
    expect(constants).toEqual(['accounts', 'accountsSelectSchema', 'class_', 'everyKind', 'seen'])
    expect(file('columns')).toContain('["__proto__"]: { collation: _collationDefault }')
    expect(file('columns')).toContain('"a-b": { collation: _collationC }')
    // The index exports the zod schema of the name two modules export; the constant stays its
    // module's.
    expect(/^export const accountsSelectSchema = /mu.test(file('zod'))).toBe(true)
    expect(file('index')).toContain('export { accountsSelectSchema } from "./zod.js"')
  })

  it("is a function of the row's type in Rust and one named by it in Go", () => {
    const go = renderGoSchemaArtifacts(catalog, config, {}, '/out', 'example.com/db')
    const rust = renderRustSchemaArtifacts(catalog, '/out', config).artifacts
    expect(go.diagnostics).toEqual([])
    const goSource = go.artifacts.find((item) => item.path === '/out/public/schema.go')!.content
    const rustSource = rust.find((item) => item.path === '/out/public.rs')!.content
    const named = Object.entries(columns).filter(([, [, given]]) => given !== null)
    expect(goSource.match(/func EveryKind_\w+Collation\(\) pgsid\.Collation/gu)).toHaveLength(
      named.length,
    )
    expect(rustSource).toContain('pub fn own_c_collation() -> ::pgsid::Collation')
    for (const [name] of named) expect(rustSource).toContain(`pub fn ${name}_collation()`)
    expect(rustSource).not.toContain('count_collation')
  })
})
