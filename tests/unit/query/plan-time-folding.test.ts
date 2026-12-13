import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// The server computes a subquery's constant parts while it plans it, a VALUES list's rows and a
// target list included, so a part that fails makes planning fail even where the scan would never
// reach its row. A row the server returns never holds a value whose planning fails, so the walk
// claims of it what every other arm allows. Each statement is executed under both plan modes: a
// custom plan knows the parameter and drops the arm holding the subquery, a generic plan keeps it
// and fails while planning it, so the rows the server returns are the guarded arm's alone.
const statements = [
  {
    sql: "SELECT CASE WHEN $1::int > 0 THEN 'a' WHEN EXISTS (VALUES (1), (1 / 0)) THEN 'b' END AS v",
    held: 'notNull',
  },
  {
    sql: "SELECT CASE WHEN $1::int > 0 THEN 'a' WHEN 1 IN (VALUES (1), (1 / 0)) THEN 'b' END AS v",
    held: 'notNull',
  },
  {
    sql: 'SELECT CASE WHEN $1::int > 0 THEN NULL ELSE (SELECT 1 / 0 WHERE false) END AS v',
    held: 'alwaysNull',
  },
  {
    sql: 'SELECT CASE WHEN $1::int > 0 THEN 1 ELSE (SELECT 1 / 0 WHERE false) END AS v',
    held: 'notNull',
  },
] as const

let pg: PGlite
let catalog: NullabilityCatalog

beforeAll(async () => {
  pg = await PGlite.create()
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

it('claims of a subquery whose planning fails what the other arms allow', async () => {
  const evaluate = createExpressionEvaluator()
  for (const [index, { sql, held }] of statements.entries()) {
    const contract = await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog, {
      evaluate,
    })
    const output = contract.outputs[0]!
    expect([sql, output.notNull, output.alwaysNull === true]).toEqual([
      sql,
      held === 'notNull',
      held === 'alwaysNull',
    ])
    for (const mode of ['force_custom_plan', 'force_generic_plan']) {
      await pg.exec(`SET plan_cache_mode = ${mode}`)
      const name = `plan_${index}_${mode}`
      await pg.exec(`PREPARE ${name}(int) AS ${sql}`)
      for (const argument of [1, 0]) {
        let rows: { v: unknown }[] | null
        try {
          rows = (await pg.query<{ v: unknown }>(`EXECUTE ${name}(${argument})`)).rows
        } catch {
          rows = null
        }
        // A custom plan knowing the guard true never plans the subquery; a generic plan does.
        expect([sql, mode, argument, rows === null]).toEqual([
          sql,
          mode,
          argument,
          mode === 'force_generic_plan' || argument === 0,
        ])
        for (const row of rows ?? [])
          expect([sql, mode, argument, row.v === null]).toEqual([
            sql,
            mode,
            argument,
            held === 'alwaysNull',
          ])
      }
    }
  }
})

// EXPLAIN plans a statement without running it, so it fails exactly where planning does. Where the
// evaluator decides a subquery's planning fails, the walk claims the column it reaches not NULL;
// where the subquery fails only as it runs, or the database decides whether planning fails (a
// comparison under the database's collation), the walk claims nothing of it.
const planned = [
  { sql: 'SELECT (SELECT 1 / 0 WHERE false) AS v', plans: false, notNull: true },
  {
    sql: 'WITH c AS (SELECT (SELECT 1 / 0 WHERE false) AS v) SELECT v FROM c',
    plans: false,
    notNull: true,
  },
  { sql: 'SELECT v FROM (SELECT (SELECT 1 / 0 WHERE false) AS v) s', plans: false, notNull: true },
  {
    sql: "SELECT CASE WHEN a > 1 THEN 'a' WHEN EXISTS (VALUES (1), (1 / 0)) THEN 'b' END AS v FROM generate_series(1, 2) a",
    plans: false,
    notNull: true,
  },
  { sql: 'SELECT (SELECT 1 / x FROM generate_series(0, 0) x) AS v', plans: true, notNull: false },
  {
    sql: 'SELECT CASE WHEN a > 0 THEN 1 ELSE (SELECT 1 / x FROM generate_series(0, 0) x) END AS v FROM generate_series(1, 2) a',
    plans: true,
    notNull: false,
  },
  {
    sql: "SELECT (SELECT 1 / ('a' < 'B')::int WHERE false) AS v",
    plans: false,
    notNull: false,
  },
] as const

it('claims not NULL only where the planning of a subquery is decided to fail', async () => {
  const evaluate = createExpressionEvaluator()
  for (const { sql, plans, notNull } of planned) {
    const contract = await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog, {
      evaluate,
    })
    expect([sql, contract.outputs[0]!.notNull]).toEqual([sql, notNull])
    expect([sql, contract.planningFails]).toEqual([
      sql,
      notNull ? [{ code: '22012', message: 'division by zero' }] : undefined,
    ])
    let explained: string | null = null
    try {
      await pg.query(`EXPLAIN ${sql}`)
    } catch (error) {
      explained = (error as { code: string }).code
    }
    expect([sql, explained]).toEqual([sql, plans ? null : '22012'])
    if (!plans) continue
    let rows: { v: unknown }[] = []
    try {
      rows = (await pg.query<{ v: unknown }>(sql)).rows
    } catch (error) {
      expect([sql, (error as { code: string }).code]).toEqual([sql, '22012'])
    }
    for (const row of rows) if (notNull) expect([sql, row.v]).not.toEqual([sql, null])
  }
})
