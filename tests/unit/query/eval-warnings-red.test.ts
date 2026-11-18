import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract } from '../../../src/query/nullability-walk.js'
import type { EvalWarning, WalkOptions } from '../../../src/query/nullability-walk.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// ---------------------------------------------------------------------------
// The RED SUITE for the evaluation WARNING channel — FLIPPED 2026-08-23,
// when the recording wrapper landed (see AGENTS.md, rule 1).
//
// An evaluation that fails costs the statement PRECISION, never soundness:
// the round records no answer and the walk falls back to whatever it claimed
// before evaluation existed. That degradation is already correct and already
// measured — a rejecting evaluator returns `[false]` where a working one
// returns `[true]`, and nothing throws.
//
// What is missing is that it happens SILENTLY. A consumer whose evaluator
// broke gets a less precise contract and no way to know it, so "my types got
// worse" has no diagnosis. The channel is a sink on WalkOptions, the shape
// `joinAudit` and `typeSetAudit` already use, so no consumer contract changes
// and consumers opt in by passing an array.
//
// A broken evaluator is modelled as one whose evaluation rejects. An
// expression it merely cannot decide is no failure and records nothing.
//
// The plain `it` blocks are the BOUNDARY GUARDS: a working evaluator must
// stay silent, and a broken one must still degrade rather than throw.
// ---------------------------------------------------------------------------

let pg: PGlite
let catalog: NullabilityCatalog

const SCHEMA = `
  CREATE TABLE orders (id int NOT NULL, status text);
  CREATE DOMAIN nn_text AS text NOT NULL;
  CREATE FUNCTION dom_lenient(x text) RETURNS nn_text
    LANGUAGE sql AS $$ SELECT 'v'::nn_text $$;
`

/** A closed guard the statement map answers, so the claim depends on a probe. */
const CLOSED_GUARD = 'SELECT CASE WHEN 2 + 2 = 4 THEN o.id ELSE NULL END AS c FROM orders o'

/** A closed set-returning call, so the cardinality round has a question. */
const CLOSED_SRF = "SELECT * FROM ROWS FROM (dom_lenient('a'), generate_series(1, 1))"

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

const live = createExpressionEvaluator()
const broken: NonNullable<WalkOptions['evaluate']> = {
  evaluateClosed: async () => {
    throw new Error('evaluator module failed to load')
  },
}

async function contractOf(
  sql: string,
  evaluate: NonNullable<WalkOptions['evaluate']>,
  sink?: EvalWarning[],
) {
  const parsed = await parseSql(sql)
  return inferQueryContract(parsed.stmts![0]!.stmt!, catalog, {
    evaluate,
    evalWarnings: sink,
  })
}

describe('evaluation warning channel', () => {
  it('a broken evaluator is reported, not just absorbed', async () => {
    const sink: EvalWarning[] = []
    await contractOf(CLOSED_GUARD, broken, sink)
    expect(sink.length).toBeGreaterThan(0)
  })

  it('the warning names the round that went unanswered', async () => {
    const sink: EvalWarning[] = []
    await contractOf(CLOSED_GUARD, broken, sink)
    expect(sink.map((w) => w.round)).toContain('statement-map')
  })

  it("the warning carries the evaluator's own reason", async () => {
    const sink: EvalWarning[] = []
    await contractOf(CLOSED_GUARD, broken, sink)
    expect(sink[0]?.detail).toContain('failed to load')
  })

  // --- Boundary guards: these must not move. --------------------------------

  it('a working evaluator emits no warnings', async () => {
    const sink: EvalWarning[] = []
    const c = await contractOf(CLOSED_GUARD, live, sink)
    expect(c.outputs[0]!.notNull).toBe(true)
    expect(sink).toEqual([])
  })

  it('a broken evaluator degrades rather than throwing', async () => {
    // The whole reason this is a WARNING and not an error: the contract is
    // still returned, still sound, only less precise.
    const c = await contractOf(CLOSED_GUARD, broken)
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  it('no sink means no bookkeeping, and the same answer', async () => {
    const c = await contractOf(CLOSED_SRF, live)
    expect(c.outputs[0]!.notNull).toBe(true)
  })
})
