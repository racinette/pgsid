import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// The evaluator computes a closed subquery as written, while the server's planner may compute its
// constant parts first and raise from a row the scan never reaches. That moves where an error is
// raised, never what a value is, so a claim made from the as-written value is either confirmed by
// the rows the server returns or never meets a row at all. Each statement here is claimed from
// such a value and executed under both plan modes: a custom plan knows the parameter and drops
// the arm holding the subquery, a generic plan keeps it and raises while planning it.
const statements = [
  {
    sql: "SELECT CASE WHEN $1::int > 0 THEN 'a' WHEN EXISTS (VALUES (1), (1 / 0)) THEN 'b' END AS v",
    claim: 'notNull',
  },
  // An IN over a subquery the server may hash reads every row before it compares, and a row
  // after the match fails only then: folding leaves that open, so the walk claims nothing, while
  // the rows the server returns still hold the value as written.
  {
    sql: "SELECT CASE WHEN $1::int > 0 THEN 'a' WHEN 1 IN (VALUES (1), (1 / 0)) THEN 'b' END AS v",
    claim: 'notNull',
    open: true,
  },
  {
    sql: 'SELECT CASE WHEN $1::int > 0 THEN NULL ELSE (SELECT 1 / 0 WHERE false) END AS v',
    claim: 'alwaysNull',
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

it('claims from an as-written subquery value only what every plan confirms or never returns', async () => {
  const evaluate = createExpressionEvaluator()
  for (const [index, statement] of statements.entries()) {
    const { sql, claim } = statement
    const contract = await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog, {
      evaluate,
    })
    const output = contract.outputs[0]!
    if ('open' in statement)
      expect([sql, output.notNull, output.alwaysNull === true]).toEqual([sql, false, false])
    else
      expect([sql, claim === 'notNull' ? output.notNull : output.alwaysNull]).toEqual([sql, true])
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
            claim === 'alwaysNull',
          ])
      }
    }
  }
})
