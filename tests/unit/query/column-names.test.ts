import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { figureColumnName } from '../../../src/query/column-names.js'

// Every rule of PostgreSQL's naming of unnamed output columns, each against the name the server
// itself reports for the same select list.
const expressions = [
  // Column references, their last field, a qualified star's relation
  'id',
  'items.id',
  'public.items.id',
  // Indirection: a field selection names the column, a subscript does not
  '(pair).left_side',
  'tags[1]',
  '(tags)[1:2]',
  // Calls by their last name, NULLIF as a call, other operators unnamed
  'lower(label)',
  'pg_catalog.lower(label)',
  'count(*)',
  'nullif(id, 1)',
  'id + 1',
  '-id',
  'id IS NULL',
  'id BETWEEN 1 AND 2',
  'label LIKE $$a%$$',
  'id IN (1, 2)',
  'NOT true',
  'true AND false',
  // Casts name by their type unless the operand names itself strongly
  '1::integer',
  '$$x$$::text',
  'id::text',
  'lower(label)::varchar',
  '(id + 1)::bigint',
  'CAST(1 AS numeric(10, 2))',
  "'{1}'::int4[]",
  '$$x$$::text::varchar',
  '(1 + 1)::text::integer',
  'label COLLATE "C"',
  // Conditionals: CASE by its ELSE, unless only weakly named
  'CASE WHEN true THEN 1 END',
  'CASE WHEN true THEN 1 ELSE id END',
  'CASE WHEN true THEN 1 ELSE 2 END',
  "CASE WHEN true THEN 'a' ELSE 2::text END",
  "CASE WHEN true THEN 'a' ELSE lower(label) END",
  // Constructors and function-like forms
  'ARRAY[1, 2]',
  'ROW(1, 2)',
  '(1, 2)',
  'coalesce(id, 0)',
  'greatest(1, 2)',
  'least(1, 2)',
  'current_date',
  'current_time',
  'current_time(2)',
  'current_timestamp',
  'localtime',
  'localtimestamp(1)',
  'current_role',
  'current_user',
  'user',
  'session_user',
  'current_catalog',
  'current_schema',
  // Subqueries: EXISTS and ARRAY by their kind, a scalar one by its own column
  'EXISTS (SELECT 1)',
  'ARRAY(SELECT 1)',
  '(SELECT 1)',
  '(SELECT id FROM items)',
  '(SELECT id AS other FROM items)',
  '(SELECT lower(label) FROM items)',
  '(SELECT 1 UNION SELECT 2)',
  '(SELECT id FROM items UNION SELECT 2)',
  '1 = ANY (SELECT 1)',
  '1 = ALL (SELECT 1)',
  // SQL/XML and SQL/JSON forms named as their functions
  "xmlconcat('<a/>', '<b/>')",
  'xmlelement(name a)',
  'xmlforest(1 AS a)',
  "xmlparse(document '<a/>')",
  'xmlpi(name php)',
  "xmlroot('<a/>', version '1.0')",
  "xmlserialize(content '<a/>'::xml AS text)",
  "'<a/>'::xml IS DOCUMENT",
  "JSON('{}')",
  'JSON_SCALAR(1)',
  "JSON_SERIALIZE('{}')",
  "JSON_OBJECT('a': 1)",
  'JSON_ARRAY(1, 2)',
  'JSON_ARRAY(SELECT 1)',
  "JSON_EXISTS('{}', '$.a')",
  "JSON_QUERY('{}', '$.a')",
  "JSON_VALUE('{}', '$.a')",
  // Literals and parameters are unnamed
  '1',
  "'text'",
  'NULL',
  'true',
  '$1::integer',
]

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE TYPE pair AS (left_side integer, right_side text);
    CREATE TABLE items (id integer, label text, tags text[], pair pair)`)
})
afterAll(async () => {
  await db?.close()
})

const targets = async (sql: string) =>
  (
    (await parseSql(sql)) as unknown as {
      stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
    }
  ).stmts[0]!.stmt.SelectStmt.targetList.map((target) => target.ResTarget.val)

describe('figured column names', () => {
  it('names every unnamed select-list form as PostgreSQL does', async () => {
    for (const expression of expressions) {
      const sql = `SELECT ${expression} FROM items`
      const described = await db.describeQuery(sql)
      expect({ expression, name: figureColumnName((await targets(sql))[0]) }).toEqual({
        expression,
        name: described.resultFields[0]!.name,
      })
    }
  })

  it('names aggregate-only forms as PostgreSQL does', async () => {
    for (const [expression, from] of [
      ['GROUPING(id)', 'FROM items GROUP BY id'],
      ['JSON_OBJECTAGG(label: id)', 'FROM items'],
      ['JSON_ARRAYAGG(id)', 'FROM items'],
    ] as const) {
      const sql = `SELECT ${expression} ${from}`
      const described = await db.describeQuery(sql)
      expect({ expression, name: figureColumnName((await targets(sql))[0]) }).toEqual({
        expression,
        name: described.resultFields[0]!.name,
      })
    }
  })

  it('leaves a scalar subquery over a star unnamed, which only analysis can name', async () => {
    const sql = 'SELECT (SELECT * FROM (SELECT 1 AS one) AS s)'
    expect((await db.describeQuery(sql)).resultFields[0]!.name).toBe('one')
    expect(figureColumnName((await targets(sql))[0])).toBe('')
  })
})
