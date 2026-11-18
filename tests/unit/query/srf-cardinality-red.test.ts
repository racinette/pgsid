import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferQueryContract, type QueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'

const expressionEvaluator = createExpressionEvaluator()

// ---------------------------------------------------------------------------
// Set-returning CARDINALITY ahead of execution.
//
// The lockstep padding rule expands `ROWS FROM` arms to the LONGEST one's row
// count and NULL-pads the rest, so an arm survives on its MINIMUM and pads the
// others on their MAXIMUM. `armRowBounds` counts two shapes on its own — a
// call returning one value, and `generate_series` over constant integer
// bounds — and everything else is UNBOUNDED, which both fails to survive and
// pads everyone else.
//
// A CLOSED set-returning call such as `jsonb_path_query('[1]'::jsonb, '$[*]')`
// does emit a fixed number of rows, but counting them is a jsonpath
// evaluation over a row set, and the expression evaluator computes values,
// not row sets. So the count is unknown, and the NOT NULL domain beside it is
// padded.
//
// Adjudicated against PostgreSQL:
//
//   ROWS FROM (dom_lenient('a'), jsonb_path_query('[1]'::jsonb,   '$[*]'))
//     -> 1 row,  dom_lenient = 'v'
//   ROWS FROM (dom_lenient('a'), jsonb_path_query('[1,2,3]'::jsonb, '$[*]'))
//     -> 3 rows, dom_lenient = 'v', NULL, NULL
//
// Every block is a BOUNDARY GUARD: the first two are refusals of a true
// claim, and the rest refuse claims PostgreSQL's own rows would falsify.
// ---------------------------------------------------------------------------

let pg: PGlite
let catalog: NullabilityCatalog

const SCHEMA = `
  CREATE DOMAIN nn_text AS text NOT NULL;
  -- Returns a NOT NULL domain and contributes exactly one row, so it is the
  -- arm with a flag to lose to the padding.
  CREATE FUNCTION dom_lenient(x text) RETURNS nn_text
    LANGUAGE sql AS $$ SELECT 'v'::nn_text $$;
  -- A document the statement reads rather than spells: the open-argument
  -- guard needs a jsonb that is a COLUMN.
  CREATE TABLE doc (data jsonb NOT NULL);
`

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

async function contract(sql: string): Promise<QueryContract> {
  const parsed = await parseSql(sql)
  return inferQueryContract(parsed.stmts![0]!.stmt!, catalog, {
    evaluate: expressionEvaluator,
  })
}

describe('closed set-returning cardinality', () => {
  it('a one-row jsonpath query is not counted, so the domain arm is padded', async () => {
    const c = await contract(
      "SELECT * FROM ROWS FROM (dom_lenient('a'), jsonb_path_query('[1]'::jsonb, '$[*]'))",
    )
    // One row from each arm, so nothing is padded and nn_text would survive;
    // the count is unknown, so the claim is not made.
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  it('an empty jsonpath match is not counted either', async () => {
    const c = await contract(
      "SELECT * FROM ROWS FROM (dom_lenient('a'), jsonb_path_query('[]'::jsonb, '$[*]'))",
    )
    // Zero rows from that arm would leave the one-row arm the longest, with
    // its flag; the count is unknown, so the claim is not made.
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  it('a longer jsonpath query still pads the domain arm', async () => {
    const c = await contract(
      "SELECT * FROM ROWS FROM (dom_lenient('a'), jsonb_path_query('[1,2,3]'::jsonb, '$[*]'))",
    )
    // Three rows against one: the domain arm is padded on rows 2 and 3, and
    // PostgreSQL returns NULL there.
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  it('a STABLE set-returning call is never counted', async () => {
    const c = await contract(
      "SELECT * FROM ROWS FROM (dom_lenient('a'), jsonb_path_query_tz('[1]'::jsonb, '$[*]'))",
    )
    // `jsonb_path_query_tz` reads the session TimeZone through jsonpath
    // datetime comparisons, so its count at analysis time binds nothing at
    // execution time. Claiming notNull here would be UNSOUND, not eager.
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  // Closure says a call has no free variables; it says nothing about how
  // expensive it is. A count taken by running the call would HANG here, so
  // the per-test timeout is deliberately short: a hang that reports in
  // seconds is a test result, and one that reports in ten minutes is a
  // wedged CI job.
  it('an unbounded series yields no bound, and yields it immediately', async () => {
    const started = Date.now()
    const c = await contract(
      "SELECT * FROM ROWS FROM (dom_lenient('a'), generate_series(1, 10000000000))",
    )
    // Ten billion rows against one: the domain arm is padded.
    expect(c.outputs[0]!.notNull).toBe(false)
    expect(Date.now() - started).toBeLessThan(5_000)
  }, 10_000)

  it('a constant series longer than one row pads the domain arm', async () => {
    const c = await contract("SELECT * FROM ROWS FROM (dom_lenient('a'), generate_series(1, 1000))")
    // 1000 rows against one, counted from the constant bounds.
    expect(c.outputs[0]!.notNull).toBe(false)
  })

  it('an OPEN argument is never counted', async () => {
    const c = await contract(
      'SELECT x.dom_lenient FROM doc d, ' +
        "ROWS FROM (dom_lenient('a'), jsonb_path_query(d.data, '$[*]')) x",
    )
    // The document is a column reference, so there is nothing to run ahead of
    // the statement and the arm stays unbounded.
    expect(c.outputs[0]!.notNull).toBe(false)
  })
})
