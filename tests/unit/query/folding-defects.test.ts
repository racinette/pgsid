import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import type { SubtreeEvaluationCatalog } from '../../../src/query/subtree-evaluator.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'
import { writtenColumnConstants } from '../../../src/query/written-value-guards.js'

// A defect in what folding reads (a binding that throws, a builtin's classification that throws, a
// column type that does not parse) fails the call that met it; it is never read as an expression
// without an answer.
const injected = vi.hoisted(() => ({ classification: false }))
vi.mock('../../../src/sql-semantics/nullability.js', async (original) => {
  const actual = await original<typeof import('../../../src/sql-semantics/nullability.js')>()
  const failing =
    <Args extends unknown[], Result>(run: (...args: Args) => Result) =>
    (...args: Args): Result => {
      if (injected.classification) throw new Error('injected classification defect')
      return run(...args)
    }
  return {
    ...actual,
    functionNullability: failing(actual.functionNullability),
    operatorNullability: failing(actual.operatorNullability),
  }
})

let pg: PGlite
let catalog: NullabilityCatalog & SubtreeEvaluationCatalog

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec('CREATE TABLE notes (id integer, body text)')
  catalog = (await buildNullabilityCatalog(await snapshotCatalog(pg))) as NullabilityCatalog &
    SubtreeEvaluationCatalog
}, 60_000)
afterAll(async () => {
  await pg.close()
})

const statement = async (sql: string) => (await parseSql(sql)).stmts![0]!.stmt!

describe('folding meets a defect', () => {
  it('fails where a binding throws', async () => {
    const stmt = await statement('SELECT 2 + 2 AS g')
    expect([...createExpressionEvaluator().evaluateClosed(stmt, catalog).values()]).toEqual([
      { isNull: false, value: 4, type: 'pg_catalog.int4' },
    ])
    const broken = {
      ...catalog,
      valueBindingCatalog: () => {
        throw new Error('injected binding defect')
      },
    }
    expect(() => createExpressionEvaluator().evaluateClosed(stmt, broken)).toThrow(
      'injected binding defect',
    )
  })

  it("fails where a builtin's nullability classification throws", async () => {
    // A comparison under the database's default collation is not told, so whether it is NULL is
    // read from the operator's classification.
    const stmt = await statement("SELECT ('a'::text < 'b'::text) IS NULL AS g")
    const answered = createExpressionEvaluator().evaluateClosed(stmt, catalog)
    expect([...answered.values()]).toEqual([
      { isNull: false, value: false, type: 'pg_catalog.bool' },
    ])
    injected.classification = true
    try {
      expect(() => createExpressionEvaluator().evaluateClosed(stmt, catalog)).toThrow(
        'injected classification defect',
      )
    } finally {
      injected.classification = false
    }
  })

  it('fails where a written column has a type that does not parse', async () => {
    const stmt = await statement("INSERT INTO notes (id, body) VALUES (1, 'x') RETURNING id")
    expect([...writtenColumnConstants(stmt, catalog).keys()]).toEqual(['id', 'body'])
    const broken = { ...catalog, resolveColumnTypeName: () => 'integer (' }
    expect(() => writtenColumnConstants(stmt, broken)).toThrow()
  })
})
