import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferNullability } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

let pg: PGlite
let catalog: NullabilityCatalog

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`
    CREATE TABLE documents (body xml);
    CREATE FUNCTION pair(OUT x int, OUT y text) AS $$ SELECT 1, 'a' $$ LANGUAGE sql;
    CREATE FUNCTION defaults(a varchar = 'a', OUT _a varchar, c numeric = NULL, OUT _c numeric)
      RETURNS record AS $$ SELECT $1, $2 $$ LANGUAGE sql;
    CREATE FUNCTION pairs(OUT x int, OUT y text) RETURNS SETOF record
      AS $$ SELECT 1, 'a' $$ LANGUAGE sql;`)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: ['public'] })
}, 60000)

afterAll(async () => {
  await pg.close()
})

it.each([
  'SELECT (pair()).*',
  'SELECT (defaults()).*',
  'SELECT (pairs()).*',
  "SELECT xmltable.* FROM documents, LATERAL xmltable('/r' PASSING body COLUMNS id int PATH '@id', name text)",
  "SELECT xmltable.name FROM documents, LATERAL xmltable('/r' PASSING body COLUMNS id int, name text)",
  `SELECT json_table.* FROM json_table('[1]'::jsonb, '$[*]' COLUMNS (n int PATH '$', o FOR ORDINALITY))`,
])('expands %s to the columns PostgreSQL describes', async (sql) => {
  const described = (await pg.describeQuery(sql)).resultFields.map((f) => f.name)
  const claims = await inferNullability((await parseSql(sql)).stmts![0]!.stmt!, catalog)
  expect(claims.map((c) => c.name)).toEqual(described)
})
