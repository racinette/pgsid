import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { SchemaBuilder } from '../../../src/schema-builder.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNotes } from '../../support/note-project.js'

/** What the columns of the tables and views say of themselves, once the migrations are applied. */
const facts = async (...migrations: string[]) => {
  const pg = await PGlite.create()
  try {
    const builder = new SchemaBuilder({ checkPlpgsql: false })
    for (const [index, migration] of migrations.entries())
      expect(await builder.applyMigration(pg, Buffer.from(migration), index)).toMatchObject({
        success: true,
      })
    expect(await builder.validate(pg)).toEqual([])
    const catalog = await snapshotCatalog(pg, builder.stubObjects, builder.noted!.facts)
    return Object.fromEntries(
      [...catalog.tables, ...catalog.views].flatMap((relation) =>
        relation.columns.flatMap(({ name, arrayDimensions, jsonSchema }) =>
          arrayDimensions || jsonSchema
            ? [[`${relation.name}.${name}`, jsonSchema ?? arrayDimensions]]
            : [],
        ),
      ),
    )
  } finally {
    await pg.close()
  }
}

describe('the notes beside columns', () => {
  it('reads the numbers of dimensions from notes and from CHECK constraints', async () => {
    expect(
      await facts(`CREATE TABLE t (
  noted integer[], -- @check array_ndims(noted) = 2
  either integer[], -- @check array_ndims(either) IN (1, 2)
  bounded integer[], -- @check array_ndims(bounded) BETWEEN 2 AND 3
  one_of integer[], -- @check array_ndims(one_of) = 1 OR array_ndims(one_of) = 3
  checked integer[] CHECK (array_ndims(checked) = 2 AND cardinality(checked) < 10),
  both_say integer[] CHECK (array_ndims(both_say) > 1), -- @check array_ndims(both_say) < 4
  several integer[] CHECK (cardinality(several) = 4),
  "Odd Name" text[] -- @check array_ndims("Odd Name") = 2
);
CREATE TABLE child () INHERITS (t);`),
    ).toEqual(
      Object.fromEntries(
        ['t', 'child'].flatMap((table) =>
          Object.entries({
            noted: [2],
            either: [1, 2],
            bounded: [2, 3],
            one_of: [1, 3],
            checked: [2],
            both_say: [2, 3],
            'Odd Name': [2],
          }).map(([column, dimensions]) => [`${table}.${column}`, dimensions]),
        ),
      ),
    )
  })

  it('follows the columns through later migrations', async () => {
    expect(
      await facts(
        `CREATE TABLE t (
  a jsonb, -- @json One
  b jsonb, -- @json One
  c jsonb, -- @json One
  d jsonb, -- @json One
  e jsonb
);`,
        `ALTER TABLE t RENAME COLUMN a TO renamed;
ALTER TABLE t ALTER COLUMN b SET NOT NULL; -- @json Two
ALTER TABLE t ALTER COLUMN c TYPE text;
ALTER TABLE t DROP COLUMN d, ADD COLUMN d jsonb;
ALTER TABLE t ALTER COLUMN e SET NOT NULL; -- @json Three
ALTER TABLE t RENAME TO u;`,
      ),
    ).toEqual({ 'u.renamed': 'One', 'u.b': 'Two', 'u.e': 'Three' })
  })

  it('refuses a note its column cannot have', async () => {
    const { diagnostics } = await buildNotes({
      'pgsid.yaml': `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
jsonSchemas: [schemas/*.json]
sql: { paths: [queries/*.sql] }
`,
      'schemas/Payload.json': '{}',
      'queries/ping.sql': '-- name: Ping :one\nSELECT 1 AS one;',
      'migrations/1.sql': `CREATE TABLE t (
  a integer[] CHECK (array_ndims(a) = 2), -- @check array_ndims(a) = 3
  b integer[], -- @check array_ndims(b) = 9
  c integer[], -- @check cardinality(c) = 9
  d integer, -- @check d > 0
  e jsonb, -- @json
  f jsonb, -- @json Paylod
  g text, -- @json Payload
  h jsonb -- @json Payload
);`,
    })
    const own = 'a condition on a column is a CHECK constraint of its table'
    expect(diagnostics.map((item) => item.replace('error migrations/1.sql ', ''))).toEqual([
      '"@check array_ndims(a) = 3": @check of column public.t.a: the CHECK constraint t_a_check of the table refuses such arrays',
      `"@check array_ndims(b) = 9": @check of column public.t.b: it tells no number of dimensions: here it compares array_ndims(b) with one or several, and ${own}`,
      `"@check cardinality(c) = 9": @check of column public.t.c: it tells no number of dimensions: here it compares array_ndims(c) with one or several, and ${own}`,
      `"@check d > 0": @check of column public.t.d: the note tells how many dimensions an array has, and the column is of type integer: ${own}`,
      '"@json": @json of column public.t.e: it names no JSON Schema',
      '"@json Payload": @json of column public.t.g: the column is of type text, and not json or jsonb',
      '"@json Paylod": @json of column public.t.f: there is no JSON Schema "Paylod"; the files of jsonSchemas in the config are named Payload',
    ])
  })
})
