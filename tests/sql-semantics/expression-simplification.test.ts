import { PGlite } from '@electric-sql/pglite'
import { loadModule, parseSync } from 'libpg-query'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bindCatalogValue, type CheckColumn } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  simplifiedByOrigin,
  simplifiedNodes,
  simplifyExpression,
  type ConstantEngine,
  type IrNode,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../../src/sql-semantics/expression-simplification.js'
import type { SqlExpression } from '../../src/sql-semantics/expressions.js'
import {
  compareShapes,
  pgShape,
  planColumnName,
  planTargetExpression,
  readCatalog,
  simplifiedShape,
} from '../support/planner-oracle/compare.js'
import { readOracleCorpus, type CorpusEntry } from '../support/planner-oracle/corpus-source.js'
import { planExpressions, queryExpressions } from '../support/planner-oracle/extract.js'
import { runOracle } from '../support/planner-oracle/run.js'

// Each statement is bound, its expressions simplified, and the simplified trees compared with the
// plan PostgreSQL makes of the same statement in PGlite. Only the outermost query's output
// columns are compared, written ones and the hidden ones ORDER BY adds: PostgreSQL rewrites
// WHERE, HAVING and LIMIT further after this pass (qualification canonical form, equivalence
// classes, cost order, pull-ups), and plans each subquery on its own. A plan node's references to
// its child's columns are replaced by the child's expressions before comparing, which undoes the
// planner's final renumbering.

const corpus = readOracleCorpus(fileURLToPath(new URL('./planner-oracle.test.ts', import.meta.url)))

// Statements for rules the corpus does not reach.
const handWritten: readonly string[] = [
  'SELECT true = c FROM t',
  'SELECT false <> c FROM t',
  'SELECT NOT (c = true) FROM t',
  'SELECT (a > 1) OR NOT (c AND a < 0) FROM t',
  'SELECT (a > 1) AND NULL AND NULL FROM t',
  'SELECT false OR NULL',
  'SELECT true AND NULL',
  'SELECT (a > 1) OR (c OR false) FROM t',
  'SELECT a + NULL::int FROM t',
  'SELECT abs(NULL::int)',
  'SELECT a IS DISTINCT FROM NULL::int FROM t',
  'SELECT NOT (a IS DISTINCT FROM 1) FROM t',
  'SELECT 1 IS NULL',
  'SELECT ROW(1, 2) IS NOT NULL',
  'SELECT ROW(NULL, a) IS NOT NULL FROM t',
  'SELECT ROW(a, b) IS NULL FROM t',
  'SELECT a IN (1) FROM t',
  'SELECT a IN (1, a) FROM t',
  'SELECT a NOT IN (1, 2) FROM t',
  'SELECT NOT (a IN (1, 2)) FROM t',
  'SELECT a IN (NULL, 1) FROM t',
  'SELECT c IN (true) FROM t',
  'SELECT NOT (c IS NOT FALSE) FROM t',
  'SELECT NOT (c IS UNKNOWN) FROM t',
  'SELECT NOT (NOT (a > 1)) FROM t',
  'SELECT COALESCE(a, NULL, 2) FROM t',
  'SELECT COALESCE(NULL::int, a) FROM t',
  'SELECT GREATEST(a, NULL) FROM t',
  'SELECT nullif(1, NULL)',
  'SELECT nullif(a, b::int) FROM t',
  'SELECT CASE NULL::int WHEN 1 THEN 1 ELSE 2 END',
  'SELECT CASE 1 WHEN 2 THEN a WHEN 1 THEN 3 ELSE 4 END FROM t',
  'SELECT CASE WHEN c THEN 1 WHEN false THEN 2 END FROM t',
  'SELECT CASE WHEN c THEN a > 1 ELSE NULL END FROM t',
  'SELECT CASE WHEN false THEN c ELSE NOT c END FROM t',
  'SELECT a BETWEEN 1 AND 2 FROM t',
  'SELECT a NOT BETWEEN 1 AND 2 FROM t',
  "SELECT ('1'::text)::int",
  "SELECT ('t'::text)::bool",
  'SELECT (b)::int FROM t',
  "SELECT '2020-01-01'::text::date",
  'SELECT b::varchar FROM t',
  'SELECT a::int8 FROM t',
  'SELECT a::int8 + NULL FROM t',
  'SELECT ARRAY[a, NULL] FROM t',
  'SELECT ARRAY[[1, 2], [3, 4]]',
  'SELECT d[NULL] FROM t',
  'SELECT (ROW(1, 2) < ROW(1, a)) FROM t',
  'SELECT random() > 2 OR true',
  'SELECT a = ANY(ARRAY[NULL::int]) FROM t',
  'SELECT a FROM t ORDER BY CASE WHEN c THEN 1 ELSE 1 END',
  'SELECT a FROM t ORDER BY a > 1 OR true, a',
  "SELECT a FROM t ORDER BY b || 'x'",
]

const tableColumns: readonly CheckColumn[] = [
  { name: 'a', typeName: 'integer', collationIsC: false },
  { name: 'b', typeName: 'text', collationIsC: false },
  { name: 'c', typeName: 'boolean', collationIsC: false },
  { name: 'd', typeName: 'integer[]', collationIsC: false },
]

type Category = 'claimed' | 'value-not-computed' | 'cant-tell' | 'not-bindable' | 'planning-failed'

type UnitResult = {
  readonly sql: string
  readonly unit: string
  readonly category: Category
  readonly mismatches: readonly string[]
  readonly holes: readonly string[]
  readonly pending: number
}

let pg: PGlite
let facts: SimplificationFacts
const results: UnitResult[] = []

beforeAll(async () => {
  await loadModule()
  pg = await PGlite.create()
  await pg.exec(corpus.setup)
  const rows = await pg.query<{
    schema: string
    name: string
    args: string[] | null
    support: string | null
  }>(
    `SELECT n.nspname AS schema, p.proname AS name,
       (SELECT array_agg((SELECT quote_ident(tn.nspname) || '.' || quote_ident(ty.typname)
          FROM pg_type ty JOIN pg_namespace tn ON tn.oid = ty.typnamespace WHERE ty.oid = u.t) ORDER BY u.o)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS args,
       (SELECT s.proname FROM pg_proc s WHERE s.oid = p.prosupport) AS support
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'pg_catalog'`,
  )
  const support = new Map<string, string | null>()
  for (const row of rows.rows)
    support.set(
      `function:${JSON.stringify([row.schema, row.name])}(${(row.args ?? []).join(',')})`,
      row.support,
    )
  facts = { support: (identity) => support.get(identity) }
})

afterAll(async () => {
  await pg.close()
})

type Raw = Record<string, unknown>

const allowedSelectKeys = new Set([
  'targetList',
  'fromClause',
  'whereClause',
  'sortClause',
  'limitCount',
  'limitOffset',
  'limitOption',
  'op',
])

// The statements bound here: one SELECT over table t or over nothing, without grouping, windows,
// DISTINCT or set operations.
function boundColumns(select: Raw): readonly CheckColumn[] | null {
  for (const [key, value] of Object.entries(select)) {
    if (allowedSelectKeys.has(key)) continue
    if (Array.isArray(value) && value.length === 0) continue
    return null
  }
  if (select['op'] !== undefined && select['op'] !== 'SETOP_NONE') return null
  const from = select['fromClause'] as Raw[] | undefined
  if (from === undefined) return []
  if (from.length !== 1) return null
  const range = from[0]!['RangeVar'] as Raw | undefined
  return range?.['relname'] === 't' && range['schemaname'] === undefined ? tableColumns : null
}

function bind(node: unknown, columns: readonly CheckColumn[]): IrNode | null {
  const bound = bindCatalogValue(node, columns).expression
  return bound.kind === 'uncertain' ? null : bound
}

function mayFailPlanning(simplification: Simplification): boolean {
  if (simplification.outcome === 'raises') return true
  return (
    simplification.evaluations.length > 0 ||
    simplification.sublinks.length > 0 ||
    [...simplifiedNodes(simplification.tree)].some((node) => node.kind === 'unknown')
  )
}

async function examine(sql: string, params?: readonly unknown[]): Promise<UnitResult[]> {
  const select = (parseSync(sql) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt['SelectStmt'] as Raw
  const targets = ((select['targetList'] as Raw[] | undefined) ?? []).map(
    (target) => (target['ResTarget'] as Raw)['val'],
  )
  const columns = params === undefined ? boundColumns(select) : null
  const unit = (label: string, category: Category): UnitResult => ({
    sql,
    unit: label,
    category,
    mismatches: [],
    holes: [],
    pending: 0,
  })
  if (columns === null)
    return targets.map((_, index) => unit(`target ${index + 1}`, 'not-bindable'))
  const run = await runOracle(pg, sql)
  if (run.outcome === 'analysis-error') throw new Error(`${sql}: ${run.error.message}`)
  const query = queryExpressions(run.query)
  const units: { label: string; resno: number; raw: unknown }[] = targets.map((raw, index) => ({
    label: `target ${index + 1}`,
    resno: index + 1,
    raw,
  }))
  const sorts = ((select['sortClause'] as Raw[] | undefined) ?? []).map(
    (item) => (item['SortBy'] as Raw)['node'],
  )
  if (sorts.length === query.sortKeys.length)
    query.sortKeys.forEach((key, index) => {
      if (key.target.junk)
        units.push({ label: `sort key ${index + 1}`, resno: key.target.resno, raw: sorts[index] })
    })
  const simplified = units.map((item) => {
    const ir = bind(item.raw, columns)
    return { ...item, simplification: ir === null ? null : simplifyExpression(ir, facts) }
  })
  const others = ['whereClause', 'limitCount', 'limitOffset'].flatMap((key) => {
    if (select[key] === undefined) return []
    const ir = bind(select[key], columns)
    return ir === null ? [] : [simplifyExpression(ir, facts)]
  })
  if (run.outcome === 'planning-error') {
    // PostgreSQL failed while planning: something the pass reached must be able to fail.
    const all = [
      ...simplified.flatMap((item) => (item.simplification ? [item.simplification] : [])),
      ...others,
    ]
    const unbound = simplified.some((item) => item.simplification === null)
    expect(unbound || all.some(mayFailPlanning), `${sql} failed while planning`).toBe(true)
    return simplified.map((item) =>
      unit(item.label, item.simplification ? 'planning-failed' : 'not-bindable'),
    )
  }
  const plan = planExpressions(run.statement)
  const columnName = planColumnName(plan.rangeTable)
  const outcomes: UnitResult[] = []
  for (const item of simplified) {
    if (item.simplification === null) {
      outcomes.push(unit(item.label, 'not-bindable'))
      continue
    }
    if (item.simplification.outcome !== 'simplified') throw new Error('no engine can fail planning')
    const tree = item.simplification.tree
    const category: Category =
      tree.kind === 'unknown'
        ? 'cant-tell'
        : tree.kind === 'constant' && tree.value.kind === 'not-computed'
          ? 'value-not-computed'
          : 'claimed'
    const actual = planTargetExpression(plan.root.node, item.resno)
    if (actual === null) throw new Error(`${sql}: the plan has no column ${item.resno}`)
    const catalog = await readCatalog(pg, [actual])
    const comparison = compareShapes(simplifiedShape(tree), pgShape(actual, catalog, columnName))
    outcomes.push({
      sql,
      unit: item.label,
      category,
      mismatches: comparison.mismatches,
      holes: comparison.holes,
      pending: comparison.pending,
    })
  }
  return outcomes
}

const statements: readonly { readonly sql: string; readonly params?: readonly unknown[] }[] = [
  ...corpus.entries.map((entry: CorpusEntry) => ({
    sql: entry.sql,
    ...(entry.params ? { params: entry.params } : {}),
  })),
  ...handWritten.map((sql) => ({ sql })),
]

// Claims that differ from the plan because the bound tree states something PostgreSQL's parser
// does not: an untyped literal passed to a parameter of type "any" stays of unknown type there,
// and COLLATE leaves no node in the bound tree.
const knownDivergences: Readonly<Record<string, readonly string[]>> = {
  "SELECT concat_ws(',', 'a', 'b') target 1": [
    '$.1: type pg_catalog.text vs pg_catalog.unknown',
    '$.2: type pg_catalog.text vs pg_catalog.unknown',
  ],
  'SELECT b COLLATE "C" FROM t target 1': ['$: var vs relabel'],
}

describe('against the planner', () => {
  it.each(statements)('$sql', async ({ sql, params }) => {
    const outcomes = await examine(sql, params)
    results.push(...outcomes)
    for (const outcome of outcomes) {
      const key = `${sql} ${outcome.unit}`
      expect(outcome.mismatches, key).toEqual(knownDivergences[key] ?? [])
    }
  })

  it('covers what it covers', () => {
    const tally = (category: Category): number =>
      results.filter((result) => result.category === category).length
    const counts = {
      statements: statements.length,
      claimed: tally('claimed'),
      valueNotComputed: tally('value-not-computed'),
      cantTell: tally('cant-tell'),
      notBindable: tally('not-bindable'),
      planningFailed: tally('planning-failed'),
      innerHoles: results.reduce((sum, result) => sum + result.holes.length, 0),
      innerPending: results.reduce((sum, result) => sum + result.pending, 0),
    }
    console.log(JSON.stringify(counts))
    expect(counts).toEqual({
      statements: 230,
      claimed: 143,
      valueNotComputed: 22,
      cantTell: 17,
      notBindable: 46,
      planningFailed: 9,
      innerHoles: 17,
      innerPending: 35,
    })
  })
})

function bound(expression: string): IrNode {
  const select = (parseSync(`SELECT ${expression}`) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt[
    'SelectStmt'
  ] as Raw
  const target = ((select['targetList'] as Raw[])[0]!['ResTarget'] as Raw)['val']
  const ir = bind(target, tableColumns)
  if (ir === null) throw new Error(`${expression} did not bind`)
  return ir
}

const int4 = 'pg_catalog.int4'
const operator = (name: string): string =>
  `operator:${JSON.stringify(['pg_catalog', name])}(${int4},${int4})`

function integerOf(node: Simplified): bigint | null {
  if (node.kind !== 'constant') return null
  const value = node.value
  const expression: SqlExpression | null =
    value.kind === 'computed'
      ? value.value
      : value.kind === 'literal' && value.literal.kind === 'certain'
        ? value.literal.expression
        : null
  return expression?.kind === 'integer' && expression.value !== null
    ? BigInt(expression.value)
    : null
}

// Integer +, / and = over literals, failing on a zero divisor as PostgreSQL does.
const arithmetic: ConstantEngine = (node) => {
  if (node.kind !== 'call') return { kind: 'not-computed' }
  const [left, right] = node.operands.map(integerOf)
  if (left === null || right === null || left === undefined || right === undefined)
    return { kind: 'not-computed' }
  const integer = (value: bigint) =>
    ({ kind: 'value', value: { kind: 'integer', type: int4, value: value.toString() } }) as const
  switch (node.call.signature) {
    case operator('+'):
      return integer(left + right)
    case operator('/'):
      return right === 0n ? { kind: 'raises', error: '22012' } : integer(left / right)
    case operator('='):
      return {
        kind: 'value',
        value: { kind: 'boolean', type: 'pg_catalog.bool', value: left === right },
      }
    default:
      return { kind: 'not-computed' }
  }
}

describe('with an engine', () => {
  it('fails planning at the first execution that fails while every earlier node is told', () => {
    const result = simplifyExpression(bound('(1 / 0 = 1) OR true'), facts, arithmetic)
    expect(result).toMatchObject({ outcome: 'raises', error: '22012' })
  })

  it('never reaches an argument after a forcing constant', () => {
    const result = simplifyExpression(bound('true OR (1 / 0 = 1)'), facts, arithmetic)
    expect(result).toMatchObject({
      outcome: 'simplified',
      tree: { kind: 'constant', value: { kind: 'made', truth: true } },
      evaluations: [],
    })
  })

  it('decides a CASE from computed values and never reaches its ELSE', () => {
    const result = simplifyExpression(
      bound('CASE WHEN 1 + 1 = 2 THEN a ELSE 1 / 0 END'),
      facts,
      arithmetic,
    )
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ kind: 'var', name: 'a' })
    expect(
      result.evaluations.map((evaluation) => [evaluation.answer.kind, evaluation.reached]),
    ).toEqual([
      ['value', 'certain'],
      ['value', 'certain'],
    ])
  })

  it('fails planning in a result whose WHEN is not a constant', () => {
    const result = simplifyExpression(
      bound('CASE WHEN a > 0 THEN 1 / 0 ELSE a END'),
      facts,
      arithmetic,
    )
    expect(result).toMatchObject({ outcome: 'raises', error: '22012' })
  })

  it('records a failure behind a node it cannot tell without claiming it', () => {
    const result = simplifyExpression(bound("(b::text = 'x') OR (1 / 0 = 1)"), facts, arithmetic)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree.kind).toBe('unknown')
    expect(
      result.evaluations.map((evaluation) => [evaluation.answer.kind, evaluation.reached]),
    ).toEqual([
      ['raises', 'maybe'],
      ['not-computed', 'maybe'],
    ])
  })

  it('claims a call over a computed constant that it cannot claim without one', () => {
    expect(simplifyExpression(bound('a + 1 * 2'), facts).outcome === 'simplified').toBe(true)
    const without = simplifyExpression(bound('a + (1 + 1)'), facts)
    const withEngine = simplifyExpression(bound('a + (1 + 1)'), facts, arithmetic)
    if (without.outcome !== 'simplified' || withEngine.outcome !== 'simplified')
      throw new Error('raised')
    expect(without.tree.kind).toBe('unknown')
    expect(withEngine.tree).toMatchObject({
      kind: 'call',
      operands: [
        { kind: 'var', name: 'a' },
        { kind: 'constant', value: { kind: 'computed' } },
      ],
    })
  })
})

describe('provenance', () => {
  it('keys the arm a CASE reduces to by the CASE, and drops the pruned arm', () => {
    const root = bound('CASE WHEN true THEN 1 ELSE a END')
    const result = simplifyExpression(root, facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    const byOrigin = simplifiedByOrigin(result.tree)
    const caseNode = root.kind === 'eval-scalar' ? root.expression : root
    expect(byOrigin.get(caseNode)).toEqual([result.tree])
    if (caseNode.kind !== 'case') throw new Error(caseNode.kind)
    expect(byOrigin.has(caseNode.otherwise)).toBe(false)
    expect(byOrigin.get(caseNode.branches[0]!.then)).toEqual([result.tree])
  })

  it('keys a negated operator by the NOT and by the operator', () => {
    const root = bound('NOT (a > 1)')
    const result = simplifyExpression(root, facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({
      kind: 'call',
      call: { signature: operator('<=') },
    })
    expect(result.tree.origins.map((origin) => origin.kind)).toEqual([
      'eval-boolean-logic',
      'eval-scalar',
      'call',
    ])
  })
})
