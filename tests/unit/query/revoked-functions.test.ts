import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { loadModule, parseSync } from 'libpg-query'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../../src/catalog/types.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createEvaluatorEngine } from '../../../src/query/constant-engine.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import { inferNullability } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'
import {
  catalogSimplificationFacts,
  simplifiedNodes,
  simplifyExpression,
  type SimplificationFacts,
} from '../../../src/sql-semantics/expression-simplification.js'
import { snapshotRoutineResolver } from '../../../src/sql-semantics/sql-function-bodies.js'

// pgsid keeps the role a query runs as out of its picture: a function revoked from PUBLIC is
// expanded, inlined and computed as one PUBLIC may execute, as the server does for a role that
// holds EXECUTE on it. Each revoked_ function is the open_ one of the same body, revoked from
// PUBLIC and granted to reader, and the server answers each query as reader.
const schema = `CREATE ROLE reader;
CREATE TABLE notes (id integer, body text);
INSERT INTO notes VALUES (1, NULL), (2, 'two');
GRANT SELECT ON notes TO reader;
CREATE FUNCTION open_twice(x integer) RETURNS integer LANGUAGE sql IMMUTABLE RETURN x * 2;
CREATE FUNCTION revoked_twice(x integer) RETURNS integer LANGUAGE sql IMMUTABLE RETURN x * 2;
CREATE FUNCTION open_label(x text) RETURNS text LANGUAGE sql IMMUTABLE
  RETURN coalesce(x, 'none');
CREATE FUNCTION revoked_label(x text) RETURNS text LANGUAGE sql IMMUTABLE
  RETURN coalesce(x, 'none');
REVOKE EXECUTE ON FUNCTION revoked_twice(integer), revoked_label(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION revoked_twice(integer), revoked_label(text) TO reader;
`

let pg: PGlite
let snapshot: CatalogSnapshot
let facts: SimplificationFacts
const engine = createEvaluatorEngine()

beforeAll(async () => {
  await loadModule()
  pg = await PGlite.create()
  await pg.exec(schema)
  snapshot = await snapshotCatalog(pg)
  facts = catalogSimplificationFacts(
    new Map(snapshot.functions.map((routine) => [routine.identity, routine])),
    { domains: snapshot.domains, resolve: snapshotRoutineResolver(snapshot.functions, ['public']) },
  )
}, 120_000)
afterAll(async () => {
  await pg?.close()
})

// What the server answers the query, run as reader.
const asReader = async (sql: string): Promise<Record<string, unknown>[]> => {
  await pg.exec('BEGIN; SET LOCAL ROLE reader')
  try {
    return (await pg.query<Record<string, unknown>>(sql)).rows
  } finally {
    await pg.exec('ROLLBACK')
  }
}

// The planner's output list for the query as reader plans it.
const plannedOutput = async (sql: string): Promise<string> => {
  const plan = await asReader(`EXPLAIN (VERBOSE, COSTS OFF) ${sql}`)
  const output = plan
    .map((row) => String(row['QUERY PLAN']))
    .find((line) => line.trim().startsWith('Output:'))
  return output!.trim().slice('Output: '.length)
}

// The first target of the query as the planner simplifies it here.
const simplified = (sql: string) => {
  const select = (parseSync(sql) as { stmts: { stmt: Record<string, unknown> }[] }).stmts[0]!.stmt[
    'SelectStmt'
  ] as Record<string, unknown>
  const target = (select['targetList'] as Record<string, Record<string, unknown>>[])[0]!
  const columns = select['fromClause']
    ? snapshot.tables.find((table) => table.name === 'notes')!.columns
    : []
  const bound = facts.bindBody(target['ResTarget']!['val'], columns)!.expression
  return simplifyExpression(bound, facts, engine.engine)
}

it('inlines a function revoked from PUBLIC as the planner does for a role holding EXECUTE', async () => {
  for (const name of ['open_twice', 'revoked_twice']) {
    const sql = `SELECT ${name}(id) FROM notes`
    expect(await plannedOutput(sql), name).toBe('(id * 2)')
    const result = simplified(sql)
    expect(result.outcome, name).toBe('simplified')
    if (result.outcome !== 'simplified') continue
    const kinds = [...simplifiedNodes(result.tree)].map((node) => node.kind)
    expect(kinds, name).not.toContain('unknown')
    // Expanded in place: the body's multiplication over the column.
    expect(result.tree, name).toMatchObject({
      kind: 'call',
      call: {
        kind: 'operator',
        signature: 'operator:["pg_catalog","*"](pg_catalog.int4,pg_catalog.int4)',
      },
      operands: [{ kind: 'var', name: 'id' }, { kind: 'constant' }],
    })
  }
})

it('computes a call of a function revoked from PUBLIC over constants as the planner does', async () => {
  for (const name of ['open_twice', 'revoked_twice']) {
    const sql = `SELECT ${name}(21)`
    expect(await plannedOutput(sql), name).toBe('42')
    expect(await asReader(`${sql} AS v`)).toEqual([{ v: 42 }])
    const result = simplified(sql)
    expect(result.outcome, name).toBe('simplified')
    if (result.outcome !== 'simplified') continue
    // Computed while planned, as evaluate_function computes it.
    expect(result.tree, name).toMatchObject({
      kind: 'constant',
      value: {
        kind: 'computed',
        value: {
          isNull: false,
          expression: { expression: { kind: 'integer', type: 'pg_catalog.int4', value: '42' } },
        },
      },
    })
  }
})

it('infers the same nullability for a revoked function as for an ordinary one', async () => {
  const catalog = (await buildNullabilityCatalog(snapshot)) as NullabilityCatalog
  const evaluate = createExpressionEvaluator()
  const verdicts = new Map<string, unknown>()
  for (const name of ['open_label', 'revoked_label']) {
    const sql = `SELECT ${name}(body) AS label, ${name}(NULL) AS fallback FROM notes`
    const rows = await asReader(`${sql} ORDER BY id`)
    expect(rows).toEqual([
      { label: 'none', fallback: 'none' },
      { label: 'two', fallback: 'none' },
    ])
    const results = await inferNullability((await parseSql(sql)).stmts![0]!.stmt!, catalog, {
      evaluate,
    })
    // A column told not NULL holds no NULL on the server.
    for (const result of results)
      if (result.notNull)
        expect(
          rows.every((row) => row[result.name!] !== null),
          `${name} ${result.name}`,
        ).toBe(true)
    verdicts.set(
      name,
      results.map((result) => [result.name, result.notNull]),
    )
  }
  expect(verdicts.get('revoked_label')).toEqual(verdicts.get('open_label'))
})
