import { loadModule, parseSync } from 'libpg-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  catalogSimplificationFacts,
  simplifyExpression,
  type IrNode,
  type Simplified,
} from '../../src/sql-semantics/expression-simplification.js'

beforeAll(loadModule)

// A value with each object met again written as the position it was first met at, so that two equal
// trees differ where one holds an object twice and the other two equal ones.
const shape = (root: unknown): string => {
  const places = new Map<object, number>()
  return JSON.stringify(
    root,
    (_, value: unknown) => {
      if (typeof value === 'bigint') return `${value}n`
      if (value === null || typeof value !== 'object') return value
      const place = places.get(value)
      if (place !== undefined) return `met at ${place}`
      places.set(value, places.size)
      return value
    },
    1,
  )
}

const table = {
  schema: 'public',
  name: 't',
  columns: ['level', 'n'].map((name) => ({
    name,
    typeOid: 23,
    typeName: 'integer',
    isRowType: false,
    collationByCodePoint: null,
    collationIsDefault: null,
    collationDeterministic: null,
  })),
}

describe('a CHECK and those generated before it', () => {
  // The results of the CHECKs, lowered in this order by a generator that has lowered nothing else.
  const lowered = async (definitions: readonly string[]): Promise<Map<string, string>> => {
    vi.resetModules()
    const { lowerTableCheck } = await import('../../src/sql-semantics/catalog-checks.js')
    await (await import('libpg-query')).loadModule()
    return new Map(
      definitions.map((definition) => [
        definition,
        shape(lowerTableCheck(table, { name: 'rule', type: 'check', definition })),
      ]),
    )
  }

  // Planning the second computes both arrays of two, and the array made of them.
  it('lowers two CHECKs alike in either order', async () => {
    const first = 'CHECK ((level = ANY (ARRAY[1, 2])))'
    const second = 'CHECK ((n = ANY (array_cat(ARRAY[1, 2], ARRAY[1, 2]))))'
    const alone = new Map([...(await lowered([first])), ...(await lowered([second]))])
    for (const result of alone.values()) expect(result).toContain('"kind": "eval-scalar"')
    expect(await lowered([first, second])).toEqual(alone)
    expect(await lowered([second, first])).toEqual(alone)
  })
})

describe('the engine', () => {
  const facts = catalogSimplificationFacts()
  const bound = (expression: string): IrNode => {
    const { stmts } = parseSync(`SELECT ${expression}`) as {
      stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
    }
    return bindCatalogValue(
      stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val,
      [],
      {},
      {
        parseFacts: true,
      },
    ).expression
  }

  it.each([
    "num_nulls(array_position(ARRAY[1, 2], 3), upper('é'))",
    "num_nulls(NULLIF(5 / 2, 2), upper('é'))",
    "upper('é') || (array_position(ARRAY[1, 2], 2) + 1)::text",
    "array_position(ARRAY['a', 'b'], upper('é'))",
  ])('answers each part of %s alike whatever it was asked before', (expression) => {
    const root = bound(expression)
    const asked: Simplified[] = []
    const inOrder = createEvaluatorEngine()
    simplifyExpression(root, facts, (node) => {
      asked.push(node)
      return inOrder.engine(node)
    })
    expect(asked.length).toBeGreaterThan(1)
    const reversed = createEvaluatorEngine()
    const answers = [...asked]
      .reverse()
      .map((node) => reversed.engine(node))
      .reverse()
    asked.forEach((node, index) => {
      const alone = createEvaluatorEngine().engine(node)
      expect(inOrder.engine(node)).toEqual(alone)
      expect(answers[index]).toEqual(alone)
    })
  })

  // Whether computing it can fail is told by its parts: the search finds nothing and gives NULL.
  it('tells that a call over a part that is NULL does not fail before it is asked of the part', () => {
    let last: Simplified | undefined
    const other = createEvaluatorEngine()
    simplifyExpression(
      bound("num_nulls(array_position(ARRAY[1, 2], 3), upper('é'))"),
      facts,
      (node) => other.engine((last = node)),
    )
    expect(createEvaluatorEngine().engine(last!)).toEqual({
      kind: 'not-computed',
      reason: 'database',
      noFailure: true,
    })
  })
})
