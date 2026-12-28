import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { FunctionInfo } from '../../../src/catalog/types.js'
import type { FunctionConclusions } from '../../../src/plpgsql/index.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { columnsNotNull } from '../../../src/plpgsql/conclusions.js'
import { combinations, inputs, nothingObserved, observe } from './observed-rows.js'

const TEXTS = [
  null,
  'ann@example.com',
  'new@example.com',
  'gold',
  'mail',
  'lamp',
  'email',
  '42',
  'x',
  '',
]
const VALUES: Record<string, readonly (string | null)[]> = {
  text: TEXTS,
  bigint: [null, '1', '2', '3', '4', '999'],
  integer: [null, '0', '1', '2', '5', '-1'],
  numeric: [null, '0', '5', '150', '5000', '-3'],
  jsonb: [null, '{}', '{"lamp": "12.5", "nothing": "1"}', '"text"', 'null'],
  'text[]': [null, '{}', '{lamp,desk,none}', '{NULL,lamp}'],
  'public.order_status': [null, 'draft', 'placed', 'paid', 'shipped', 'cancelled'],
}

// A rollback leaves the sequences where they were.
const EMPTY =
  'TRUNCATE customers, products, orders, order_items, jobs, settings, audit RESTART IDENTITY;'

// What the tables hold as a function is called.
const STATES: Record<string, string> = {
  empty: EMPTY,
  filled: `${EMPTY}
    INSERT INTO customers (email, name, tier, credit, deleted_at) VALUES
      ('ann@example.com', 'Ann', 'gold', 200, NULL),
      ('bob@example.com', NULL, 'silver', 0, now()),
      ('eve@example.com', '', 'basic', 10, NULL);
    INSERT INTO products (sku, price, stock) VALUES ('lamp', 10, 0), ('desk', 200, 3), ('x', 1, 9);
    INSERT INTO orders (customer_id, status, placed_at, total) VALUES
      (1, 'draft', NULL, 0), (1, 'draft', NULL, 0), (2, 'paid', now(), 30), (3, 'shipped', now(), 0);
    INSERT INTO order_items VALUES (1, 1, 2, 10), (3, 2, 1, 30);
    INSERT INTO jobs (queue, payload, state, attempts, last_error) VALUES
      ('mail', '{"to": "ann", "x": null}', 'queued', 0, NULL), ('mail', NULL, 'failed', 1, NULL),
      ('mail', '{}', 'running', 1, NULL), ('x', NULL, 'done', 2, NULL), ('mail', 'null', 'failed', 9, 'gone');
    INSERT INTO settings VALUES ('gold', NULL), ('mail', '25'), ('x', 'many');`,
  sparse: `${EMPTY}
    INSERT INTO customers (email) VALUES ('ann@example.com');
    INSERT INTO orders (customer_id, note) VALUES (1, 'only');
    INSERT INTO jobs (queue, state) VALUES ('mail', 'queued');
    INSERT INTO settings VALUES ('42', '42');`,
}

// The columns no call returns NULL in of which that is not concluded, and why.
const NO_ROW_UPDATED = 'the UPDATE of a row that was found and locked is not known to find it again'
const DYNAMIC = 'the rows are those of a query made at run time'
const NOT_CONCLUDED: Record<string, string> = {
  'claim_job.attempts': NO_ROW_UPDATED,
  'claim_job.id': NO_ROW_UPDATED,
  'claim_job.queue': NO_ROW_UPDATED,
  'claim_job.state': NO_ROW_UPDATED,
  'search_dynamic.credit': DYNAMIC,
  'search_dynamic.email': DYNAMIC,
  'search_dynamic.id': DYNAMIC,
  'search_dynamic.tier': DYNAMIC,
}

describe('realistic functions', () => {
  let pg: PGlite
  let functions: readonly FunctionInfo[]
  const concluded = new Map<string, FunctionConclusions | null>()

  beforeAll(async () => {
    pg = new PGlite()
    await pg.exec(readFileSync('tests/fixtures/plpgsql/realistic.sql', 'utf8'))
    const snapshot = await snapshotCatalog(pg)
    functions = snapshot.functions
    const catalog = await buildNullabilityCatalog(snapshot)
    for (const fn of functions) concluded.set(fn.name, catalog.resolveFunctionConclusions(fn))
  })
  afterAll(() => pg.close())

  it('returns no row against what is concluded, and concludes most of what never is NULL', async () => {
    expect(functions.length).toBeGreaterThanOrEqual(30)
    const violations: string[] = []
    const idle: string[] = []
    const missed: string[] = []
    let proved = 0
    for (const fn of functions) {
      // PGlite answers without a turn of the event loop, which the test runner waits for.
      await new Promise((resolve) => setImmediate(resolve))
      const conclusions = concluded.get(fn.name)
      expect(conclusions, fn.name).not.toBeNull()
      let seen = nothingObserved(conclusions!)
      const calls = combinations(
        inputs(fn).map((arg) => VALUES[arg.typeName]!),
        50,
      )
      for (const state of Object.values(STATES)) {
        for (const args of calls) {
          await pg.exec(`BEGIN; ${state}`)
          seen = await observe(pg, fn, conclusions!, args, seen)
          await pg.exec('ROLLBACK')
        }
        // Again with what each call leaves to the next.
        await pg.exec(`BEGIN; ${state}`)
        for (const args of calls) {
          await pg.exec('SAVEPOINT call')
          const before = seen.errors
          seen = await observe(pg, fn, conclusions!, args, seen)
          if (seen.errors > before) await pg.exec('ROLLBACK TO SAVEPOINT call')
        }
        await pg.exec('ROLLBACK')
      }
      violations.push(...seen.violations)
      if (seen.rows === 0) idle.push(fn.name)
      const flags = columnsNotNull(conclusions!, [])
      conclusions!.columns.forEach((column, index) => {
        if (seen.nulls[index] || fn.strict) return
        if (flags[index]) proved++
        else missed.push(`${fn.name}.${column.name}`)
      })
    }
    expect(violations).toEqual([])
    expect(idle).toEqual([])
    expect(missed.sort()).toEqual(Object.keys(NOT_CONCLUDED).sort())
    expect(proved).toBeGreaterThan(50)
  }, 300_000)
})
