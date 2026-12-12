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
// reach its row. The evaluator plans each subquery as the server does, so it has no value for one
// whose planning fails, and the walk claims nothing from it. Each statement is executed under
// both plan modes: a custom plan knows the parameter and drops the arm holding the subquery, a
// generic plan keeps it and fails while planning it, so the rows the server returns are the
// guarded arm's alone.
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

it('claims nothing from a subquery whose planning fails', async () => {
  const evaluate = createExpressionEvaluator()
  for (const [index, { sql, held }] of statements.entries()) {
    const contract = await inferQueryContract((await parseSql(sql)).stmts![0]!.stmt!, catalog, {
      evaluate,
    })
    const output = contract.outputs[0]!
    expect([sql, output.notNull, output.alwaysNull === true]).toEqual([sql, false, false])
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
