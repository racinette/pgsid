import { PGlite } from '@electric-sql/pglite'
import { loadModule, parseSync } from 'libpg-query'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DomainInfo } from '../../src/catalog/types.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { bindCatalogValue, type CheckColumn } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  catalogSimplificationFacts,
  irType,
  noEngine,
  plannerSupportHandling,
  rangeBoundOperators,
  simplifiedByOrigin,
  simplifiedNodes,
  simplifyExpression,
  type ConstantEngine,
  type PlanningError,
  type EngineAnswer,
  type IrNode,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../../src/sql-semantics/expression-simplification.js'
import type { SqlExpression } from '../../src/sql-semantics/expressions.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'
import {
  compareShapes,
  constMatchesRuntime,
  constValue,
  pgShape,
  type ComputedPair,
  planColumnName,
  planTargetExpression,
  readCatalog,
  readCollations,
  simplifiedShape,
  statedCollations,
} from '../support/planner-oracle/compare.js'
import { readOracleCorpus, type CorpusEntry } from '../support/planner-oracle/corpus-source.js'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { evaluateBound, evaluatorError } from '../../src/query/expression-evaluation.js'
import {
  builtinCallables,
  builtinRangeType,
  functionMetadata,
  operatorMetadata,
} from '../../src/postgres/builtins/inventory.js'
import { callableIdentity } from '../../src/postgres/builtins/catalog.js'
import { PG18_RANGE_TYPES } from '../../src/postgres/builtins/type-ranges.generated.js'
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
  // COLLATE: on a column, on a literal, on an expression, nested, and under a coercion.
  'SELECT b COLLATE "default" FROM t',
  'SELECT bc COLLATE "C" FROM tm',
  'SELECT bc COLLATE "POSIX" FROM tm',
  'SELECT \'x\'::text COLLATE "C"',
  'SELECT (\'x\' COLLATE "C") || b FROM t',
  'SELECT (b || \'x\') COLLATE "C" FROM t',
  'SELECT (b COLLATE "C") COLLATE "POSIX" FROM t',
  'SELECT (b COLLATE "C") || \'x\' FROM t',
  'SELECT lower(b COLLATE "C") FROM t',
  'SELECT (b COLLATE "C")::varchar FROM t',
  'SELECT (b COLLATE "C")::int FROM t',
  'SELECT b COLLATE "C" IS NULL FROM t',
  // Untyped literals passed to "any" and to polymorphic parameters.
  "SELECT concat('a', 1, NULL)",
  "SELECT format('%s-%s', 'a', b) FROM t",
  "SELECT num_nulls(NULL, 'a', a) FROM t",
  "SELECT array_append(d, '7') FROM t",
  // Casts to a type with and without a modifier, to the operand's own type and through relabels.
  'SELECT v::varchar FROM tm',
  'SELECT v::varchar(5) FROM tm',
  'SELECT v::varchar(3) FROM tm',
  'SELECT v::text FROM tm',
  'SELECT v::varchar::text FROM tm',
  'SELECT b::text FROM t',
  'SELECT b::varchar::text::varchar FROM t',
  'SELECT a::varchar FROM t',
  'SELECT n::numeric FROM tm',
  'SELECT n::numeric(10,2) FROM tm',
  'SELECT n::numeric(12,2) FROM tm',
  'SELECT a::numeric(10,2) FROM t',
  'SELECT ch::bpchar FROM tm',
  'SELECT ch::char(3) FROM tm',
  'SELECT ch::char(5) FROM tm',
  'SELECT ts::timestamp FROM tm',
  'SELECT ts::timestamp(2) FROM tm',
  'SELECT ts::timestamp(4) FROM tm',
  'SELECT bt::bit(4) FROM tm',
  'SELECT bt::bit(2) FROM tm',
  'SELECT bt::varbit FROM tm',
  // A literal the parser reads itself against a cast through text at run time.
  "SELECT '1.5'::float8",
  "SELECT ('1.5'::text)::float8",
  'SELECT b::float8 FROM t',
  'SELECT v::float8 FROM tm',
  "SELECT 'abc'::bytea",
  'SELECT b::bytea FROM t',
  "SELECT '101'::bit(3)",
  'SELECT b::varbit FROM t',
  'SELECT b::date FROM t',
  // Domains over domains, with and without constraints.
  'SELECT a::dfree2 FROM t',
  'SELECT a::dpos2 FROM t',
  'SELECT 1::dfree2',
  'SELECT (a + 1)::dfree FROM t',
  'SELECT (a::dfree) IS NULL FROM t',
  // Constants the pass computes: chains, decisions that read them, casts through text, strict
  // calls over a computed NULL, and failures reached and not reached, first in PostgreSQL's order.
  'SELECT a + (2 * 3 - 1) FROM t',
  'SELECT (1 + 2) * 3 = 9 AND a > 0 FROM t',
  'SELECT a = 1 + 0 * 5 FROM t',
  'SELECT 1 + 1 IS DISTINCT FROM a FROM t',
  'SELECT CASE WHEN 1 + 1 = 2 THEN 1 ELSE a END FROM t',
  'SELECT COALESCE(NULLIF(1, 1), a) FROM t',
  'SELECT COALESCE(1, 1 / 0)',
  'SELECT COALESCE(a, 1 / 0) FROM t',
  'SELECT (1 / 0 = 1) OR true',
  'SELECT true OR (1 / 0 = 1)',
  'SELECT (1 / 0 = 1) OR a > 0 FROM t',
  'SELECT (1 + 1)::text',
  "SELECT ('4' || '2')::int",
  'SELECT ((2 * 3)::text)::int',
  "SELECT ('x' || 'y')::int",
  'SELECT abs(NULLIF(1, 1))',
  'SELECT a + NULLIF(1, 1) FROM t',
  'SELECT abs(a / 0) + NULL::int FROM t',
  'SELECT CASE WHEN 1 + 1 = 3 THEN 1 / 0 ELSE a END FROM t',
  'SELECT CASE WHEN false THEN 1 / 0 ELSE a END FROM t',
  'SELECT CASE WHEN a > 5 THEN 1 / 0 ELSE a END FROM t',
  "SELECT CASE WHEN 'a' < 'B' THEN 1 ELSE a END FROM t",
  'SELECT (1 / 0) + (2147483647 + 1)',
  'SELECT (2147483647 + 1) + (1 / 0)',
  'SELECT 2147483647 + 1, 1 / 0',
  'SELECT 1 / 0 FROM t WHERE 2147483647 + 1 > 0',
  'SELECT a FROM t WHERE 1 / 0 = 1 LIMIT 2147483647 + 1',
  'SELECT a FROM t WHERE 2147483647 + 1 > 0 LIMIT 1 / 0',
  // Length coercions the planner support functions drop, and those they keep.
  'SELECT v::varchar(10) FROM tm',
  'SELECT n::numeric(10,3) FROM tm',
  'SELECT n::numeric(8,2) FROM tm',
  'SELECT ts::timestamp(6) FROM tm',
  'SELECT ts::timestamp(1) FROM tm',
  'SELECT vb::varbit(8) FROM tl',
  'SELECT vb::varbit(2) FROM tl',
  'SELECT tt::time(4) FROM tl',
  'SELECT tt::time(1) FROM tl',
  'SELECT tz::timetz(6) FROM tl',
  'SELECT tsz::timestamptz(0) FROM tl',
  'SELECT iv::interval day to second(4) FROM tl',
  'SELECT iv::interval hour to minute FROM tl',
  'SELECT iy::interval month FROM tl',
  "SELECT 'abc'::varchar(3)",
  // An element tested against a constant range, and support functions that simplify nothing.
  "SELECT a <@ '[1,)'::int4range FROM t",
  "SELECT a <@ '(,10]'::int4range FROM t",
  "SELECT a <@ '(,)'::int4range FROM t",
  'SELECT a <@ NULL::int4range FROM t',
  'SELECT (a + 1) <@ int4range(1, 10) FROM t',
  'SELECT a::int8 <@ int8range(1, 10) FROM t',
  'SELECT random()::int <@ int4range(1, 10)',
  "SELECT random()::int <@ '[1,)'::int4range",
  "SELECT b LIKE 'x%' FROM t",
  "SELECT starts_with(b, 'x') FROM t",
  // Columns of domain types: read as they are, read as the base type, and read where not told.
  'SELECT x FROM td',
  'SELECT x + 1 FROM td',
  'SELECT y + 1 FROM td',
  'SELECT z + 1 FROM td',
  'SELECT w FROM td',
  "SELECT w || 'a' FROM td",
  "SELECT u || 'a' FROM td",
  'SELECT lower(u) FROM td',
  'SELECT x IS NULL FROM td',
  'SELECT x IS DISTINCT FROM 1 FROM td',
  'SELECT nullif(x, 1) FROM td',
  'SELECT x::int FROM td',
  'SELECT w::text FROM td',
  'SELECT u::text FROM td',
  'SELECT w::varchar FROM td',
  "SELECT x = ANY('{1,2}') FROM td",
  'SELECT COALESCE(x, 1) FROM td',
  // Array casts with other element conversions, casts through text and a COLLATE they drop.
  "SELECT '{1,2}'::int[]::dfree[]",
  'SELECT d::text[] FROM t',
  'SELECT a::varchar(3) FROM t',
  'SELECT 12::varchar',
  'SELECT (b COLLATE "C")::bool FROM t',
  // Modifiers and collations a node takes from its arguments.
  "SELECT CASE WHEN v = 'a' THEN v ELSE 'b'::varchar(5) END FROM tm",
  'SELECT COALESCE(v, v) FROM tm',
  'SELECT ARRAY[v, v] FROM tm',
  'SELECT GREATEST(v, v) FROM tm',
  'SELECT nullif(v, v) FROM tm',
  "SELECT CASE v WHEN 'a' THEN 1 ELSE 2 END FROM tm",
  // Arguments the pass runs over a second time: spliced into an enclosing OR or AND after a NOT,
  // a boolean equality, a NULL test of a row or a planner support function made them that
  // clause; a CASE's constant test value; a support function's result; an expanded SQL body.
  "SELECT c OR NOT (a > 1 AND b = 'x') FROM t",
  'SELECT c OR NOT (a > 1 AND NULL) FROM t',
  "SELECT c OR NOT (a = ANY('{1,2}') AND c) FROM t",
  'SELECT c AND ((a > 1 AND c) = true) FROM t',
  'SELECT c AND ROW(a, b) IS NULL FROM t',
  'SELECT c AND a <@ int4range(1, 10) FROM t',
  "SELECT CASE 1 WHEN a THEN 'x' ELSE 'y' END FROM t",
  "SELECT CASE 'x'::varchar(3) WHEN 'a' THEN 1 ELSE 2 END",
  'SELECT (v::varchar(10))::text FROM tm',
  'SELECT lpad(b, 3) FROM t',
]

// Relations and domains for statements the corpus does not reach.
const extraSetup = `
CREATE TABLE tm (v varchar(5), n numeric(10,2), ch char(3), ts timestamp(2), bt bit(4),
  bc text COLLATE "C");
CREATE DOMAIN dfree2 AS dfree;
CREATE DOMAIN dpos2 AS dpos;
CREATE DOMAIN dvar AS varchar(5);
CREATE DOMAIN dtext AS text COLLATE "C";
CREATE TABLE td (x dpos, y dfree, z dpos2, w dvar, u dtext);
INSERT INTO td VALUES (1, 2, 3, 'ab', 'cd');
CREATE TABLE tl (vb varbit(4), tt time(2), tz timetz(3), tsz timestamptz(1),
  iv interval day to second(2), iy interval year);
`

// The relations statements may read, with their columns and the domains as the catalog has them.
const boundRelations = ['t', 'tm', 'td', 'tl']
let relationColumns: ReadonlyMap<string, readonly CheckColumn[]>
let domains: readonly DomainInfo[]

type Category =
  | 'claimed'
  // The top node is a constant whose value depends on the database, or whose computing is not
  // supported.
  | 'value-database'
  | 'value-unsupported'
  | 'cant-tell'
  | 'not-bindable'
  | 'planning-failed'
  // PostgreSQL failed while planning, and planned a subquery, whose own simplification is not
  // followed here, before anything told here raises.
  | 'planning-failed-in-subquery'

type UnitResult = {
  readonly sql: string
  readonly unit: string
  readonly category: Category
  // For a unit that can't tell, what its top node cannot tell.
  readonly reason: string | null
  readonly mismatches: readonly string[]
  readonly holes: readonly string[]
  readonly pending: number
  readonly computed: readonly ComputedPair[]
  readonly unstatedTypmods: number
  readonly unstatedCollations: number
}

let pg: PGlite
let facts: SimplificationFacts
const results: UnitResult[] = []
const engineResults: UnitResult[] = []
// One engine serves every statement: an answer is a fact of the expression asked alone.
const evaluator = createEvaluatorEngine()

beforeAll(async () => {
  await loadModule()
  pg = await PGlite.create()
  await pg.exec(corpus.setup)
  await pg.exec(extraSetup)
  const catalog = await snapshotCatalog(pg)
  relationColumns = new Map(
    catalog.tables
      .filter((table) => table.schema === 'public' && boundRelations.includes(table.name))
      .map((table) => [table.name, table.columns]),
  )
  domains = catalog.domains
  facts = catalogSimplificationFacts(
    new Map(catalog.functions.map((routine) => [routine.identity, routine])),
  )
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

// The statements bound here: one SELECT over one of the bound relations or over nothing, without
// grouping, windows, DISTINCT or set operations.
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
  if (range === undefined || range['schemaname'] !== undefined) return null
  return relationColumns.get(String(range['relname'])) ?? null
}

function bind(node: unknown, columns: readonly CheckColumn[]): IrNode | null {
  const bound = bindCatalogValue(node, columns, { domains }, { parseFacts: true }).expression
  return bound.kind === 'uncertain' ? null : bound
}

function selectOf(sql: string): Raw {
  return (parseSync(sql) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt['SelectStmt'] as Raw
}

// The clauses after the target list, in the order PostgreSQL simplifies them.
const laterClauses = ['whereClause', 'limitOffset', 'limitCount']

function mayFailPlanning(simplification: Simplification): boolean {
  if (simplification.outcome === 'raises') return true
  return (
    simplification.evaluations.length > 0 ||
    simplification.sublinks.length > 0 ||
    [...simplifiedNodes(simplification.tree)].some((node) => node.kind === 'unknown')
  )
}

// The error planning fails with, as the simplified parts tell it: the first that raises, where
// nothing simplified or planned before it can fail. Lists come in the order PostgreSQL simplifies
// them, and each list's subqueries are planned once the whole list is simplified, which this
// pass does not follow: 'subquery' where one of them is reached first.
function planningError(
  lists: readonly (readonly (Simplification | null)[])[],
): PlanningError | 'untold' | 'subquery' | null {
  for (const list of lists) {
    for (const part of list) {
      if (part === null) return 'untold'
      if (part.outcome === 'raises') return part.error
      if (
        part.evaluations.some((evaluation) => evaluation.answer.kind !== 'value') ||
        [...simplifiedNodes(part.tree)].some((node) => node.kind === 'unknown')
      )
        return 'untold'
    }
    if (list.some((part) => part?.outcome === 'simplified' && part.sublinks.length > 0))
      return 'subquery'
  }
  return null
}

async function examine(
  sql: string,
  params: readonly unknown[] | undefined,
  engine: ConstantEngine,
): Promise<UnitResult[]> {
  const select = selectOf(sql)
  const targets = ((select['targetList'] as Raw[] | undefined) ?? []).map(
    (target) => (target['ResTarget'] as Raw)['val'],
  )
  const columns = params === undefined ? boundColumns(select) : null
  const unit = (label: string, category: Category): UnitResult => ({
    sql,
    unit: label,
    category,
    reason: null,
    mismatches: [],
    holes: [],
    pending: 0,
    computed: [],
    unstatedTypmods: 0,
    unstatedCollations: 0,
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
  // The target list is simplified as one list, in the order of its entries.
  units.sort((left, right) => left.resno - right.resno)
  const simplified = units.map((item) => {
    const ir = bind(item.raw, columns)
    return { ...item, simplification: ir === null ? null : simplifyExpression(ir, facts, engine) }
  })
  const others = laterClauses.flatMap((key) => {
    if (select[key] === undefined) return []
    const ir = bind(select[key], columns)
    return [ir === null ? null : simplifyExpression(ir, facts, engine)]
  })
  const parts = [...simplified.map((item) => item.simplification), ...others]
  if (run.outcome === 'planning-error') {
    if (engine === noEngine) {
      // PostgreSQL failed while planning: something the pass reached must be able to fail.
      const unbound = simplified.some((item) => item.simplification === null)
      expect(
        unbound || parts.some((part) => part !== null && mayFailPlanning(part)),
        `${sql} failed while planning`,
      ).toBe(true)
    } else {
      const told = planningError([
        simplified.map((item) => item.simplification),
        ...others.map((part) => [part]),
      ])
      if (told === 'subquery')
        return simplified.map((item) =>
          unit(item.label, item.simplification ? 'planning-failed-in-subquery' : 'not-bindable'),
        )
      expect(told, `${sql} failed while planning`).toMatchObject({ code: run.error.code })
    }
    return simplified.map((item) =>
      unit(item.label, item.simplification ? 'planning-failed' : 'not-bindable'),
    )
  }
  expect(
    parts.every((part) => part === null || part.outcome === 'simplified'),
    `${sql} plans without failing`,
  ).toBe(true)
  const plan = planExpressions(run.statement)
  const columnName = planColumnName(plan.rangeTable)
  const relation = (
    (select['fromClause'] as Raw[] | undefined)?.[0]?.['RangeVar'] as Raw | undefined
  )?.['relname']
  const outcomes: UnitResult[] = []
  for (const item of simplified) {
    if (item.simplification === null) {
      outcomes.push(unit(item.label, 'not-bindable'))
      continue
    }
    if (item.simplification.outcome !== 'simplified') throw new Error(`${sql} raised`)
    const tree = item.simplification.tree
    const category: Category =
      tree.kind === 'unknown'
        ? 'cant-tell'
        : tree.kind === 'constant' && tree.value.kind === 'not-computed'
          ? tree.value.reason === 'database'
            ? 'value-database'
            : 'value-unsupported'
          : 'claimed'
    const actual = planTargetExpression(plan.root.node, item.resno)
    if (actual === null) throw new Error(`${sql}: the plan has no column ${item.resno}`)
    const catalog = await readCatalog(pg, [actual])
    const collations = await readCollations(
      pg,
      statedCollations(tree),
      typeof relation === 'string' ? relation : null,
    )
    const comparison = compareShapes(
      simplifiedShape(tree, collations),
      pgShape(actual, catalog, columnName),
    )
    outcomes.push({
      sql,
      unit: item.label,
      category,
      reason: tree.kind === 'unknown' ? tree.reason : null,
      mismatches: comparison.mismatches,
      holes: comparison.holes,
      pending: comparison.pending,
      computed: comparison.computed,
      unstatedTypmods: comparison.unstatedTypmods,
      unstatedCollations: comparison.unstatedCollations,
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

type Counts = Record<string, number>

function tally(units: readonly UnitResult[]): Counts {
  const count = (category: Category): number =>
    units.filter((result) => result.category === category).length
  return {
    statements: statements.length,
    claimed: count('claimed'),
    valueDatabase: count('value-database'),
    valueUnsupported: count('value-unsupported'),
    cantTell: count('cant-tell'),
    notBindable: count('not-bindable'),
    planningFailed: count('planning-failed'),
    ...(units.some((unit) => unit.category === 'planning-failed-in-subquery')
      ? { planningFailedInSubquery: count('planning-failed-in-subquery') }
      : {}),
    innerHoles: units.reduce((sum, result) => sum + result.holes.length, 0),
    innerPending: units.reduce((sum, result) => sum + result.pending, 0),
    unstatedTypmods: units.reduce((sum, result) => sum + result.unstatedTypmods, 0),
    unstatedCollations: units.reduce((sum, result) => sum + result.unstatedCollations, 0),
  }
}

describe('against the planner', () => {
  it.each(statements)('$sql', async ({ sql, params }) => {
    const outcomes = await examine(sql, params, noEngine)
    results.push(...outcomes)
    for (const outcome of outcomes) expect(outcome.mismatches, outcome.unit).toEqual([])
  })

  it('covers what it covers', () => {
    const counts = tally(results)
    console.log(JSON.stringify(counts))
    expect(counts).toEqual({
      statements: 372,
      claimed: 255,
      valueDatabase: 0,
      valueUnsupported: 32,
      cantTell: 31,
      notBindable: 41,
      planningFailed: 21,
      innerHoles: 31,
      innerPending: 47,
      unstatedTypmods: 0,
      unstatedCollations: 7,
    })
  })
})

// The value the evaluator computes for a computed constant against the Const PostgreSQL holds in
// its place, read from the Const's bytes. A difference, or a value not compared, is described.
function valueDifference(pair: ComputedPair): string | null {
  const type = irType(pair.computed)
  const ours =
    type === null
      ? undefined
      : evaluateBound([
          {
            expression: { kind: 'eval-scalar', expression: pair.computed as EvalExpression },
            type,
          },
        ])?.[0]
  if (ours?.kind !== 'Value') return `${pair.path}: the evaluator gives ${ours?.kind ?? 'nothing'}`
  const decoded = constValue(pair.node, pair.type)
  if (decoded !== null)
    return String(ours.value) === decoded
      ? null
      : `${pair.path}: ${String(ours.value)} vs ${decoded}`
  const same = constMatchesRuntime(pair.node, pair.type, ours.value)
  if (same === null) return `${pair.path}: a ${pair.type} Const is not read`
  return same ? null : `${pair.path}: the values differ`
}

describe("with the evaluator's constants", () => {
  it.each(statements)('$sql', async ({ sql, params }) => {
    const outcomes = await examine(sql, params, evaluator.engine)
    engineResults.push(...outcomes)
    for (const outcome of outcomes) {
      expect(outcome.mismatches, outcome.unit).toEqual([])
      for (const pair of outcome.computed) expect(valueDifference(pair), outcome.unit).toBeNull()
    }
  })

  it('covers what it covers', () => {
    const counts = tally(engineResults)
    console.log(JSON.stringify(counts))
    expect(counts).toEqual({
      statements: 372,
      claimed: 313,
      valueDatabase: 1,
      valueUnsupported: 0,
      cantTell: 4,
      notBindable: 41,
      planningFailed: 19,
      planningFailedInSubquery: 2,
      innerHoles: 4,
      innerPending: 1,
      unstatedTypmods: 0,
      unstatedCollations: 7,
    })
    const before = new Map(results.map((result) => [`${result.sql} | ${result.unit}`, result]))
    for (const result of engineResults) {
      const old = before.get(`${result.sql} | ${result.unit}`)
      if (old?.category !== result.category)
        console.log(`moved ${old?.category} -> ${result.category}: ${result.sql} | ${result.unit}`)
    }
    expect(
      engineResults
        .filter((result) =>
          ['value-database', 'value-unsupported', 'cant-tell'].includes(result.category),
        )
        .map((result) => `${result.reason ?? result.category}: ${result.sql} | ${result.unit}`)
        .sort(),
    ).toEqual([
      "constant-value: SELECT CASE WHEN 'a' < 'B' THEN 1 ELSE a END FROM t | target 1",
      'sql-function-inlining: SELECT lpad(b, 3) FROM t | target 1',
      'undecided-child: SELECT COALESCE(x, 1) FROM td | target 1',
      "undecided-child: SELECT x = ANY('{1,2}') FROM td | target 1",
      "value-database: SELECT 'a' < 'B' | target 1",
    ])
  })
})

const parseFactKeys = new Set(['facts', 'parsed', 'untyped', 'omitted', 'nominalType'])

function withoutParseFacts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutParseFacts)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !parseFactKeys.has(key))
      .map(([key, item]) => [key, withoutParseFacts(item)]),
  )
}

describe('parse facts', () => {
  it('claims nothing for a COLLATE the parser rejects', () => {
    const result = simplifyExpression(bound('a COLLATE "C"'), facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ kind: 'unknown', reason: 'typmod-or-collation' })
  })

  it.each(statements)('only add to the tree bound without them: $sql', ({ sql, params }) => {
    const select = (parseSync(sql) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt[
      'SelectStmt'
    ] as Raw
    const columns = params === undefined ? boundColumns(select) : null
    if (columns === null) return
    const roots = [
      ...((select['targetList'] as Raw[] | undefined) ?? []).map(
        (target) => (target['ResTarget'] as Raw)['val'],
      ),
      ...((select['sortClause'] as Raw[] | undefined) ?? []).map(
        (item) => (item['SortBy'] as Raw)['node'],
      ),
      ...['whereClause', 'limitCount', 'limitOffset'].flatMap((key) =>
        select[key] === undefined ? [] : [select[key]],
      ),
    ]
    for (const root of roots)
      expect(
        withoutParseFacts(bindCatalogValue(root, columns, { domains }, { parseFacts: true })),
      ).toEqual(bindCatalogValue(root, columns, { domains }))
  })
})

function bound(expression: string): IrNode {
  const select = (parseSync(`SELECT ${expression}`) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt[
    'SelectStmt'
  ] as Raw
  const target = ((select['targetList'] as Raw[])[0]!['ResTarget'] as Raw)['val']
  const ir = bind(target, relationColumns.get('t')!)
  if (ir === null) throw new Error(`${expression} did not bind`)
  return ir
}

const int4 = 'pg_catalog.int4'
const operator = (name: string): string =>
  `operator:${JSON.stringify(['pg_catalog', name])}(${int4},${int4})`

function integerOf(node: Simplified): bigint | null {
  if (node.kind !== 'constant') return null
  const value = node.value
  const written =
    value.kind === 'computed'
      ? value.value.expression
      : value.kind === 'literal'
        ? value.literal
        : null
  const expression: SqlExpression | null = written?.kind === 'certain' ? written.expression : null
  return expression?.kind === 'integer' && expression.value !== null
    ? BigInt(expression.value)
    : null
}

const computed = (expression: SqlExpression, truth: boolean | null = null): EngineAnswer => ({
  kind: 'value',
  value: { isNull: false, truth, expression: { kind: 'certain', expression } },
})

// Integer +, / and = over literals, failing on a zero divisor as PostgreSQL does.
const notSupported: EngineAnswer = { kind: 'not-computed', reason: 'unsupported' }

const arithmetic: ConstantEngine = (node) => {
  if (node.kind !== 'call') return notSupported
  const [left, right] = node.operands.map(integerOf)
  if (left === null || right === null || left === undefined || right === undefined)
    return notSupported
  const integer = (value: bigint) =>
    computed({ kind: 'integer', type: int4, value: value.toString() })
  switch (node.call.signature) {
    case operator('+'):
      return integer(left + right)
    case operator('/'):
      return right === 0n
        ? { kind: 'raises', error: { code: '22012', message: 'division by zero' } }
        : integer(left / right)
    case operator('='):
      return computed(
        { kind: 'boolean', type: 'pg_catalog.bool', value: left === right },
        left === right,
      )
    default:
      return notSupported
  }
}

describe('with an engine', () => {
  it('fails planning at the first execution that fails while every earlier node is told', () => {
    const result = simplifyExpression(bound('(1 / 0 = 1) OR true'), facts, arithmetic)
    expect(result).toMatchObject({ outcome: 'raises', error: { code: '22012' } })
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
    expect(result).toMatchObject({ outcome: 'raises', error: { code: '22012' } })
  })

  it('records a failure behind a node it cannot tell without claiming it', () => {
    const result = simplifyExpression(bound("(b || 1 = 'x') OR (1 / 0 = 1)"), facts, arithmetic)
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

// The roots each bindable statement gives: its target list, ORDER BY, WHERE, OFFSET and LIMIT.
function statementRoots(): IrNode[][] {
  return statements.flatMap(({ sql, params }) => {
    const select = selectOf(sql)
    const columns = params === undefined ? boundColumns(select) : null
    if (columns === null) return []
    const raws = [
      ...((select['targetList'] as Raw[] | undefined) ?? []).map(
        (target) => (target['ResTarget'] as Raw)['val'],
      ),
      ...((select['sortClause'] as Raw[] | undefined) ?? []).map(
        (item) => (item['SortBy'] as Raw)['node'],
      ),
      ...laterClauses.flatMap((key) => (select[key] === undefined ? [] : [select[key]])),
    ]
    return [
      raws.flatMap((raw) => {
        const ir = bind(raw, columns)
        return ir === null ? [] : [ir]
      }),
    ]
  })
}

describe("with the evaluator's engine", () => {
  const simplified = (expression: string) => {
    const result = simplifyExpression(bound(expression), facts, evaluator.engine)
    if (result.outcome !== 'simplified') throw new Error(`${expression} raised`)
    return result
  }

  // Values PostgreSQL computes under the database's collation, the session's float output
  // setting or the server's time zone data.
  it.each([
    "'a' < 'B'",
    "lower('A')",
    '(0.1::float8 * 3)::text',
    "timezone('UTC', '2020-01-01 00:00'::timestamp)",
  ])('leaves %s not computed', (expression) => {
    const result = simplified(expression)
    expect(result.tree).toMatchObject({
      kind: 'constant',
      value: { kind: 'not-computed', reason: 'database' },
    })
    expect(result.evaluations.at(-1)?.answer).toEqual({ kind: 'not-computed', reason: 'database' })
  })

  it('computes a comparison under the C collation', () => {
    expect(simplified(`'a' COLLATE "C" < 'B'`).tree).toMatchObject({
      kind: 'constant',
      value: { kind: 'computed', value: { isNull: false, truth: false } },
    })
  })

  it.each([
    ['(1 / 0) + (2147483647 + 1)', '22012'],
    ['(2147483647 + 1) + (1 / 0)', '22003'],
    ['CASE WHEN a > 5 THEN 1 / 0 ELSE a END', '22012'],
    ["('x' || 'y')::int", '22P02'],
  ])('fails planning at the first failure reached in %s', (expression, sqlstate) => {
    expect(simplifyExpression(bound(expression), facts, evaluator.engine)).toMatchObject({
      outcome: 'raises',
      error: { code: sqlstate },
    })
  })

  it('executes nothing behind a forcing constant or in a dead arm', () => {
    expect(simplified('true OR (1 / 0 = 1)').evaluations).toEqual([])
    const dead = simplified('CASE WHEN 1 + 1 = 3 THEN 1 / 0 ELSE a END')
    expect(dead.tree).toMatchObject({ kind: 'var', name: 'a' })
    expect(dead.evaluations.map((evaluation) => evaluation.answer.kind)).toEqual(['value', 'value'])
  })

  it('makes a strict call over a computed NULL a NULL without executing it', () => {
    const result = simplified('a + NULLIF(1, 1)')
    expect(result.tree).toMatchObject({ kind: 'constant', value: { kind: 'made', isNull: true } })
    expect(result.evaluations.map((evaluation) => evaluation.answer)).toMatchObject([
      { kind: 'value', value: { isNull: true } },
    ])
  })

  // Each statement alone node by node is the reference; each alone in rounds, and all of them in
  // rounds through one engine, must give the same.
  it('answers in rounds what answering node by node gives', () => {
    const perStatement = statementRoots()
    const measured = <T>(work: () => T): { result: T; milliseconds: number } => {
      const started = performance.now()
      const result = work()
      return { result, milliseconds: Math.round(performance.now() - started) }
    }
    let runs = 0
    const alone = measured(() =>
      perStatement.flatMap((roots) => {
        const engine = createEvaluatorEngine()
        const result = roots.map((root) => simplifyExpression(root, facts, engine.engine))
        runs += engine.runs()
        return result
      }),
    )
    const aloneRuns = runs
    runs = 0
    const aloneInRounds = measured(() =>
      perStatement.flatMap((roots) => {
        const engine = createEvaluatorEngine()
        const result = engine.simplifyAll(roots, facts)
        runs += engine.runs()
        return result
      }),
    )
    const shared = createEvaluatorEngine()
    const allInRounds = measured(() => shared.simplifyAll(perStatement.flat(), facts))
    console.log(
      JSON.stringify({
        statements: perStatement.length,
        roots: perStatement.flat().length,
        executions: alone.result.reduce((sum, result) => sum + result.evaluations.length, 0),
        alone: { runs: aloneRuns, milliseconds: alone.milliseconds },
        aloneInRounds: { runs, milliseconds: aloneInRounds.milliseconds },
        allInRounds: { runs: shared.runs(), milliseconds: allInRounds.milliseconds },
      }),
    )
    expect(aloneInRounds.result).toEqual(alone.result)
    expect(allInRounds.result).toEqual(alone.result)
  })
})

describe('why a value is not computed', () => {
  const answering =
    (answer: EngineAnswer): ConstantEngine =>
    (node) =>
      node.kind === 'call' ? answer : notSupported

  it.each(['database', 'unsupported'] as const)(
    'carries the reason %s from the engine to the constant and what depends on it',
    (reason) => {
      const engine = answering({ kind: 'not-computed', reason })
      const result = simplifyExpression(bound('(1 + 1) IS NULL'), facts, engine)
      if (result.outcome !== 'simplified') throw new Error(result.outcome)
      expect(result.tree).toMatchObject({
        kind: 'constant',
        value: { kind: 'not-computed', reason },
      })
      expect(result.evaluations.map((evaluation) => evaluation.answer)).toEqual([
        { kind: 'not-computed', reason },
      ])
    },
  )

  it('takes a value the database decides over one not supported in the same operands', () => {
    const engine: ConstantEngine = (node) =>
      node.kind === 'call' && node.call.signature === operator('+')
        ? { kind: 'not-computed', reason: 'unsupported' }
        : { kind: 'not-computed', reason: 'database' }
    const result = simplifyExpression(bound('(1 + 1) * (2 * 2)'), facts, engine)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ value: { kind: 'not-computed', reason: 'unsupported' } })
  })

  it("answers with the evaluator's reason", () => {
    const database = simplifyExpression(bound("'a' < 'B'"), facts, evaluator.engine)
    if (database.outcome !== 'simplified') throw new Error(database.outcome)
    expect(database.evaluations.map((evaluation) => evaluation.answer)).toEqual([
      { kind: 'not-computed', reason: 'database' },
    ])
    // An element of a constant array whose value the database decides leaves the array so.
    const array = simplifyExpression(bound("ARRAY[lower('A')]"), facts, evaluator.engine)
    if (array.outcome !== 'simplified') throw new Error(array.outcome)
    expect(array.tree).toMatchObject({ value: { kind: 'not-computed', reason: 'database' } })
    // A subscript the engine cannot write as a bound expression is not supported.
    const one: Simplified = {
      kind: 'constant',
      type: int4,
      value: { kind: 'made', isNull: false, truth: null },
      origins: [],
      facts: { typmod: -1, collation: { form: 'none' } },
    }
    expect(
      evaluator.engine({
        kind: 'subscript',
        type: int4,
        operand: one,
        upper: [one],
        lower: [],
        origins: [],
        facts: one.facts,
      }),
    ).toEqual({ kind: 'not-computed', reason: 'unsupported' })
  })
})

describe('a planning failure', () => {
  it('carries what the evaluator returns for the same failure at run time', () => {
    const runtime = evaluateBound([
      { expression: bound('1 / 0') as Extract<IrNode, { kind: 'eval-scalar' }>, type: int4 },
    ])?.[0]
    expect(runtime?.kind).toBe('Error')
    const error = evaluatorError(runtime!.value)
    expect(error).toEqual({ code: '22012', message: 'division by zero' })
    expect(simplifyExpression(bound('a + 1 / 0'), facts, evaluator.engine)).toEqual({
      outcome: 'raises',
      error,
      evaluations: [expect.objectContaining({ answer: { kind: 'raises', error } })],
    })
  })
})

describe('planner support functions', () => {
  it('knows of every one the inventory names whether it simplifies a call', () => {
    const named = new Set(
      builtinCallables().flatMap((callable) =>
        callable.kind !== 'operator' && callable.plannerSupport ? [callable.plannerSupport] : [],
      ),
    )
    expect(named.size).toBeGreaterThan(0)
    for (const identity of named) expect(plannerSupportHandling(identity), identity).not.toBeNull()
  })

  it('reads the support function from the inventory and a user routine from the catalog', () => {
    const varchar =
      'function:["pg_catalog","varchar"](pg_catalog."varchar",pg_catalog.int4,pg_catalog.bool)'
    expect(facts.support(varchar)).toBe(functionMetadata(varchar).plannerSupport)
    expect(plannerSupportHandling(facts.support(varchar)!)).toBe('simplifies')
    expect(
      facts.support('function:["pg_catalog","int4pl"](pg_catalog.int4,pg_catalog.int4)'),
    ).toBeNull()
    const user = 'function:["public","f_add1"](pg_catalog.int4)'
    expect(facts.support(user)).toBeNull()
    expect(catalogSimplificationFacts(new Map([[user, { support: varchar }]])).support(user)).toBe(
      varchar,
    )
    expect(facts.support('function:["public","nowhere"]()')).toBeUndefined()
  })

  it("finds each builtin range's bound comparisons in exactly one B-tree family", () => {
    for (const range of Object.keys(PG18_RANGE_TYPES)) {
      const operators = rangeBoundOperators(range)
      const subtype = builtinRangeType(range)!.subtype
      for (const [strategy, identity] of Object.entries(operators)) {
        expect(identity, `${range} ${strategy}`).not.toBeNull()
        expect(operatorMetadata(identity!).args).toEqual([subtype, subtype])
      }
    }
  })
})

// The pass runs again over the arguments it splices into an enclosing AND or OR. Those are its own
// output, which it leaves as it is, given these catalog facts for the nodes made by another route
// than the node's own case.
describe('a second pass over spliced arguments', () => {
  it("gives a negated operator a function with the decisive facts of the original's", () => {
    const decisive = (identity: string) => {
      const routine = functionMetadata(identity)
      return [
        routine.volatility,
        routine.strict,
        routine.sqlBody === true,
        routine.returnsSet,
        routine.result === 'pg_catalog.record',
        routine.plannerSupport !== undefined &&
        plannerSupportHandling(routine.plannerSupport) !== 'other'
          ? routine.plannerSupport
          : null,
      ]
    }
    const operators = builtinCallables().filter((callable) => callable.kind === 'operator')
    const negated = operators.filter((callable) => callable.negator !== null)
    expect(negated.length).toBeGreaterThan(0)
    for (const callable of negated)
      expect(
        decisive(operatorMetadata(callable.negator!).implementation),
        callableIdentity(callable),
      ).toEqual(decisive(callable.implementation))
  })

  it("compares a range's bounds with operators no support function or SQL body rewrites", () => {
    for (const range of Object.keys(PG18_RANGE_TYPES))
      for (const identity of Object.values(rangeBoundOperators(range))) {
        const routine = functionMetadata(operatorMetadata(identity!).implementation)
        expect(routine.plannerSupport, identity!).toBeUndefined()
        expect(routine.sqlBody, identity!).toBeUndefined()
      }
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
