import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract, type WalkOptions } from '../../../src/query/nullability-walk.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// An evaluator that throws has a defect, and the walk fails with it wherever the evaluator is
// asked, instead of answering the statement with less precision.

let pg: PGlite
let catalog: NullabilityCatalog

const SCHEMA = `
  CREATE TABLE orders (id int NOT NULL, status text, qty int CHECK (qty > 0 OR 1 > 2));
  CREATE DOMAIN nn_text AS text NOT NULL;
  CREATE FUNCTION dom_lenient(x text) RETURNS nn_text
    LANGUAGE sql AS $$ SELECT 'v'::nn_text $$;
`

/** A closed guard the statement map answers, so the claim depends on the evaluator. */
const CLOSED_GUARD = 'SELECT CASE WHEN 2 + 2 = 4 THEN o.id ELSE NULL END AS c FROM orders o'

/** A closed set-returning call, so the cardinality round has a question. */
const CLOSED_SRF = "SELECT * FROM ROWS FROM (dom_lenient('a'), generate_series(1, 1))"

/** Statements that between them have every pre-walk round ask the evaluator. */
const EVERY_ROUND = [
  "INSERT INTO orders (id, status, qty) VALUES ($1, 'new', 1) " +
    "RETURNING CASE WHEN 2 + 2 = 4 THEN id END AS c, CASE WHEN status = 'new' THEN qty END AS q",
  'SELECT qty FROM orders',
]

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

const live = createExpressionEvaluator()
const defect = new Error('evaluator module failed to load')

/** The live evaluator, counting its calls; the `at`th one throws. */
const failingAt = (at: number) => {
  let calls = 0
  const evaluate: NonNullable<WalkOptions['evaluate']> = {
    evaluateClosed: (root, names) => {
      if (++calls === at) throw defect
      return live.evaluateClosed(root, names)
    },
  }
  return { evaluate, calls: () => calls }
}

async function contractOf(sql: string, evaluate: NonNullable<WalkOptions['evaluate']>) {
  const parsed = await parseSql(sql)
  return inferQueryContract(parsed.stmts![0]!.stmt!, catalog, { evaluate })
}

describe('an evaluator defect', () => {
  it('fails the statement', async () => {
    await expect(contractOf(CLOSED_GUARD, failingAt(1).evaluate)).rejects.toThrow(defect)
  })

  it.each(EVERY_ROUND)('fails %j wherever the walk asks the evaluator', async (sql) => {
    const counted = failingAt(0)
    await contractOf(sql, counted.evaluate)
    expect(counted.calls()).toBeGreaterThan(1)
    for (let at = 1; at <= counted.calls(); at++)
      await expect(contractOf(sql, failingAt(at).evaluate), `call ${at}`).rejects.toThrow(defect)
  })

  it('leaves a working evaluator answering', async () => {
    expect((await contractOf(CLOSED_GUARD, live)).outputs[0]!.notNull).toBe(true)
    expect((await contractOf(CLOSED_SRF, live)).outputs[0]!.notNull).toBe(true)
  })
})
