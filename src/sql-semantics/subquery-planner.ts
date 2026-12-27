import {
  builtinBtreeComparisons,
  builtinCallable,
  builtinTypeComparison,
} from '../postgres/builtins/inventory.js'
import type {
  Aggregation,
  CollationFact,
  EvalExpression,
  FunctionRows,
  RowSet,
  SortKey,
} from './eval-expressions.js'
import type { ScalarType } from './expressions.js'
import type {
  IrNode,
  NodeFacts,
  SimplificationFacts,
  Simplified,
} from './expression-simplification.js'

// Planned representations of a subquery's RowSet, produced by PostgreSQL's subquery_planner rules
// (simplify_EXISTS_query, pull_up_simple_values, preprocess_expression, distribute_qual_to_rels,
// process_equivalence, order_qual_clauses, get_eclass_for_sort_expr / pathkey_is_redundant,
// make_sort_input_target) and lowered back to EvalExpression RowSet by planned-expression.ts.

export type PlannedExpr = {
  readonly simplified: Simplified
  readonly bound?: EvalExpression
}

export type PlannedFunctionRows =
  | {
      readonly kind: 'series'
      readonly type: 'pg_catalog.int4' | 'pg_catalog.int8'
      readonly start: PlannedExpr
      readonly finish: PlannedExpr
      readonly step: PlannedExpr
    }
  | {
      readonly kind: 'unnest'
      readonly elementType: ScalarType
      readonly array: PlannedExpr
    }

export type PlannedRowSource =
  | {
      readonly kind: 'rows'
      readonly rows: readonly (readonly PlannedExpr[])[]
    }
  | PlannedFunctionRows

export type PlannedAggregation = {
  readonly name: string
  readonly type: ScalarType
  readonly state: ScalarType
  readonly transition: Aggregation['transition']
  readonly initial: Aggregation['initial']
  readonly final: Aggregation['final']
  readonly arguments: readonly PlannedExpr[]
}

export type PlannedRowSet = {
  readonly columns: readonly { readonly name: string; readonly type: ScalarType }[]
  readonly source: PlannedRowSource
  readonly oneTimeFilter?: PlannedExpr
  readonly filters: readonly PlannedExpr[]
  readonly expand?: {
    readonly column: { readonly name: string; readonly type: ScalarType }
    readonly source: PlannedFunctionRows
  }
  readonly aggregates?: readonly PlannedAggregation[]
  readonly limit?: {
    readonly offset: PlannedExpr | null
    readonly count: PlannedExpr | null
  }
  readonly union?: readonly PlannedRowSet[]
  readonly setOperation?: {
    readonly operation: 'intersect' | 'except'
    readonly all: boolean
    readonly arms: readonly [PlannedRowSet, PlannedRowSet]
    readonly keys: readonly SortKey[]
  }
  readonly order?: {
    readonly extras: readonly PlannedExpr[]
    readonly keys: readonly SortKey[]
    readonly distinct?: { readonly written: number; readonly on?: number }
  }
  readonly lazy?: 'plan'
  readonly firstOnly?: true
  readonly postponed?: readonly number[]
  readonly expandAfterSort?: true
  readonly junk?: readonly PlannedExpr[]
  readonly targets: readonly PlannedExpr[]
}

// Every Simplified expression held directly inside a PlannedRowSet, in visiting order.
export function plannedRowSetChildren(rows: PlannedRowSet): Simplified[] {
  const out: Simplified[] = []
  const pushSource = (source: PlannedRowSource): void => {
    if (source.kind === 'rows') {
      for (const row of source.rows) for (const cell of row) out.push(cell.simplified)
    } else if (source.kind === 'series') {
      out.push(source.start.simplified, source.finish.simplified, source.step.simplified)
    } else {
      out.push(source.array.simplified)
    }
  }
  if (rows.union) {
    for (const arm of rows.union) out.push(...plannedRowSetChildren(arm))
  }
  for (const arm of rows.setOperation?.arms ?? []) out.push(...plannedRowSetChildren(arm))
  pushSource(rows.source)
  if (rows.expand) pushSource(rows.expand.source)
  if (rows.oneTimeFilter) out.push(rows.oneTimeFilter.simplified)
  for (const filter of rows.filters) out.push(filter.simplified)
  for (const agg of rows.aggregates ?? []) for (const arg of agg.arguments) out.push(arg.simplified)
  if (rows.limit) {
    if (rows.limit.offset) out.push(rows.limit.offset.simplified)
    if (rows.limit.count) out.push(rows.limit.count.simplified)
  }
  for (const extra of rows.order?.extras ?? []) out.push(extra.simplified)
  for (const junk of rows.junk ?? []) out.push(junk.simplified)
  for (const target of rows.targets) out.push(target.simplified)
  return out
}

// The column names defined by a RowSet (and its arms/aggregates/sort comparisons).
export function ownRowSetNames(rows: RowSet): Set<string> {
  const names = new Set(rows.columns.map((column) => column.name))
  if (rows.expand) names.add(rows.expand.column.name)
  for (const aggregate of rows.aggregates ?? []) names.add(aggregate.name)
  for (const key of rows.order?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.union ?? []) for (const name of ownRowSetNames(arm)) names.add(name)
  for (const key of rows.setOperation?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.setOperation?.arms ?? [])
    for (const name of ownRowSetNames(arm)) names.add(name)
  return names
}

// Replace references to a one-row VALUES RTE's columns with copies of its row expressions
// (pull_up_simple_values / perform_pullup_replace_vars in prepjointree.c).
export function substituteRowValues<T>(
  node: T,
  substitutions: ReadonlyMap<string, EvalExpression>,
): T {
  if (substitutions.size === 0 || node === null || typeof node !== 'object') return node
  if (Array.isArray(node))
    return node.map((item) => substituteRowValues(item, substitutions)) as unknown as T
  const record = node as Record<string, unknown>
  if (record['kind'] === 'input' && typeof record['name'] === 'string') {
    const replacement = substitutions.get(record['name'])
    if (replacement !== undefined) return replacement as unknown as T
    return node
  }
  if (record['kind'] === 'input-null-test' && typeof record['name'] === 'string') {
    const replacement = substitutions.get(record['name'])
    if (replacement !== undefined) {
      return {
        kind: 'null-test',
        type: 'pg_catalog.bool',
        negated: Boolean(record['negated']),
        operand: replacement,
      } as unknown as T
    }
    return node
  }
  if (record['kind'] === 'sublink' && record['rows']) {
    const innerRows = record['rows'] as RowSet
    const shadowed = ownRowSetNames(innerRows)
    const innerMap = new Map<string, EvalExpression>()
    for (const [key, val] of substitutions) if (!shadowed.has(key)) innerMap.set(key, val)
    const nextRows = substituteRowSet(innerRows, innerMap)
    const combine = record['combine'] as
      | { inputs: readonly string[]; comparison: EvalExpression; hashed?: 'plan' | 'unmodelled' }
      | undefined
    let nextCombine = combine
    if (combine) {
      const combineMap = new Map<string, EvalExpression>()
      for (const [key, val] of substitutions)
        if (!combine.inputs.includes(key)) combineMap.set(key, val)
      const nextComp = substituteRowValues(combine.comparison, combineMap)
      if (nextComp !== combine.comparison) nextCombine = { ...combine, comparison: nextComp }
    }
    if (nextRows === innerRows && nextCombine === combine) return node
    return {
      ...record,
      rows: nextRows,
      ...(nextCombine ? { combine: nextCombine } : {}),
    } as unknown as T
  }
  let changed = false
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    const next = substituteRowValues(value, substitutions)
    if (next !== value) changed = true
    copy[key] = next
  }
  return changed ? (copy as unknown as T) : node
}

function substituteFunctionRows(
  source: FunctionRows,
  substitutions: ReadonlyMap<string, EvalExpression>,
): FunctionRows {
  if (source.kind === 'series') {
    const start = substituteRowValues(source.start, substitutions)
    const finish = substituteRowValues(source.finish, substitutions)
    const step = substituteRowValues(source.step, substitutions)
    return start === source.start && finish === source.finish && step === source.step
      ? source
      : { ...source, start, finish, step }
  }
  const array = substituteRowValues(source.array, substitutions)
  return array === source.array ? source : { ...source, array }
}

export function substituteRowSet(
  rows: RowSet,
  substitutions: ReadonlyMap<string, EvalExpression>,
): RowSet {
  if (substitutions.size === 0) return rows
  const source: RowSet['source'] =
    rows.source.kind === 'rows'
      ? {
          kind: 'rows',
          rows: rows.source.rows.map((row) =>
            row.map((cell) => substituteRowValues(cell, substitutions)),
          ),
        }
      : substituteFunctionRows(rows.source, substitutions)
  const filter = rows.filter ? substituteRowValues(rows.filter, substitutions) : null
  const oneTimeFilter = rows.oneTimeFilter
    ? substituteRowValues(rows.oneTimeFilter, substitutions)
    : undefined
  const expand = rows.expand
    ? { ...rows.expand, source: substituteFunctionRows(rows.expand.source, substitutions) }
    : undefined
  const aggregates = rows.aggregates?.map((agg) => ({
    ...agg,
    arguments: agg.arguments.map((arg) => substituteRowValues(arg, substitutions)),
  }))
  const limit = rows.limit
    ? {
        offset: rows.limit.offset ? substituteRowValues(rows.limit.offset, substitutions) : null,
        count: rows.limit.count ? substituteRowValues(rows.limit.count, substitutions) : null,
      }
    : undefined
  const order = rows.order
    ? {
        ...rows.order,
        extras: rows.order.extras.map((extra) => substituteRowValues(extra, substitutions)),
      }
    : undefined
  const junk = rows.junk?.map((item) => substituteRowValues(item, substitutions))
  const targets = rows.targets.map((target) => substituteRowValues(target, substitutions))
  const union = rows.union?.map((arm) => substituteRowSet(arm, substitutions))
  const setOperation = rows.setOperation
    ? {
        ...rows.setOperation,
        arms: rows.setOperation.arms.map((arm) => substituteRowSet(arm, substitutions)) as [
          RowSet,
          RowSet,
        ],
      }
    : undefined
  return {
    ...rows,
    source,
    ...(oneTimeFilter ? { oneTimeFilter } : {}),
    filter,
    ...(expand ? { expand } : {}),
    ...(aggregates ? { aggregates } : {}),
    ...(limit ? { limit } : {}),
    ...(order ? { order } : {}),
    ...(junk ? { junk } : {}),
    ...(union ? { union } : {}),
    ...(setOperation ? { setOperation } : {}),
    targets,
  }
}

export type Three = 'yes' | 'no' | 'maybe'

function routineVolatilityAndSet(
  signature: string,
  facts: SimplificationFacts,
): { volatility: 'i' | 's' | 'v'; returnsSet: boolean } | null {
  let identity = signature
  const builtin = builtinCallable(signature)
  if (builtin?.kind === 'operator') identity = builtin.implementation
  else if (builtin !== null && builtin.kind !== 'function') return null
  const metadata = facts.routine(identity)
  if (metadata !== undefined)
    return { volatility: metadata.volatility, returnsSet: metadata.returnsSet }
  if (builtin !== null) return { volatility: builtin.volatility, returnsSet: builtin.returnsSet }
  return null
}

// Whether a bound (pre-simplification) expression contains any volatile function or (when
// checkSrf is true) any set-returning function: is_simple_values in prepjointree.c.
export function boundContainsVolatileOrSrf(
  node: unknown,
  facts: SimplificationFacts,
  checkSrf: boolean,
): Three {
  if (node === null || node === undefined || typeof node !== 'object') return 'no'
  if (Array.isArray(node)) {
    let result: Three = 'no'
    for (const item of node) {
      const inner = boundContainsVolatileOrSrf(item, facts, checkSrf)
      if (inner === 'yes') return 'yes'
      if (inner === 'maybe') result = 'maybe'
    }
    return result
  }
  const record = node as Record<string, unknown>
  const kind = record['kind']
  if (kind === 'uncertain') return 'maybe'
  let result: Three = 'no'
  const checkSig = (sig: unknown): Three => {
    if (typeof sig !== 'string') return 'no'
    const info = routineVolatilityAndSet(sig, facts)
    if (info === null) return 'maybe'
    if (info.volatility === 'v') return 'yes'
    if (checkSrf && info.returnsSet) return 'yes'
    return 'no'
  }
  if (kind === 'call') {
    const call = record['call'] as { signature?: unknown } | undefined
    const own = checkSig(call?.signature)
    if (own === 'yes') return 'yes'
    if (own === 'maybe') result = 'maybe'
  } else if (kind === 'distinct' || kind === 'nullif' || kind === 'scalar-array-op') {
    const comp = record['comparison'] as { signature?: unknown } | undefined
    const own = checkSig(comp?.signature)
    if (own === 'yes') return 'yes'
    if (own === 'maybe') result = 'maybe'
  } else if (kind === 'sublink') {
    // contain_volatile_functions recurses into SubLink subqueries, whereas expression_returns_set
    // does not (a SubLink's own result is scalar/array/boolean).
    const rows = record['rows'] as RowSet
    const inner = boundRowSetContainsVolatile(rows, facts)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
    const combine = record['combine'] as { comparison?: unknown } | undefined
    if (combine?.comparison) {
      const comp = boundContainsVolatileOrSrf(combine.comparison, facts, checkSrf)
      if (comp === 'yes') return 'yes'
      if (comp === 'maybe') result = 'maybe'
    }
    return result
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === 'call' || key === 'comparison' || key === 'parsed' || key === 'facts') continue
    const inner = boundContainsVolatileOrSrf(value, facts, checkSrf)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
  }
  return result
}

function boundRowSetContainsVolatile(rows: RowSet, facts: SimplificationFacts): Three {
  const parts: unknown[] = []
  if (rows.source.kind === 'rows') parts.push(rows.source.rows)
  else if (rows.source.kind === 'series')
    parts.push(rows.source.start, rows.source.finish, rows.source.step)
  else parts.push(rows.source.array)
  if (rows.expand) {
    if (rows.expand.source.kind === 'series')
      parts.push(rows.expand.source.start, rows.expand.source.finish, rows.expand.source.step)
    else parts.push(rows.expand.source.array)
  }
  if (rows.oneTimeFilter) parts.push(rows.oneTimeFilter)
  if (rows.filter) parts.push(rows.filter)
  for (const agg of rows.aggregates ?? []) parts.push(agg.arguments)
  if (rows.limit) parts.push(rows.limit.offset, rows.limit.count)
  if (rows.order) parts.push(rows.order.extras)
  if (rows.junk) parts.push(rows.junk)
  parts.push(rows.targets)
  let result: Three = 'no'
  for (const part of parts) {
    const inner = boundContainsVolatileOrSrf(part, facts, false)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
  }
  for (const arm of [...(rows.union ?? []), ...(rows.setOperation?.arms ?? [])]) {
    const inner = boundRowSetContainsVolatile(arm, facts)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
  }
  return result
}

// Whether a Simplified expression contains any volatile function (contain_volatile_functions).
export function simplifiedContainsVolatile(node: Simplified, facts: SimplificationFacts): Three {
  let result: Three = 'no'
  const checkSig = (sig: string): Three => {
    const info = routineVolatilityAndSet(sig, facts)
    if (info === null) return 'maybe'
    return info.volatility === 'v' ? 'yes' : 'no'
  }
  const merge = (inner: Three): Three | null => {
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
    return null
  }
  switch (node.kind) {
    case 'unknown':
      return 'maybe'
    case 'constant':
    case 'var':
    case 'param':
    case 'case-test':
      return 'no'
    case 'call':
      if (merge(checkSig(node.call.signature)) === 'yes') return 'yes'
      for (const operand of node.operands)
        if (merge(simplifiedContainsVolatile(operand, facts)) === 'yes') return 'yes'
      return result
    case 'distinct':
    case 'nullif':
    case 'scalar-array-op':
      if (merge(checkSig(node.comparison.signature)) === 'yes') return 'yes'
      for (const operand of node.operands)
        if (merge(simplifiedContainsVolatile(operand, facts)) === 'yes') return 'yes'
      return result
    case 'coerce-io':
      if (merge(checkSig(node.output)) === 'yes') return 'yes'
      if (merge(checkSig(node.input)) === 'yes') return 'yes'
      return merge(simplifiedContainsVolatile(node.operand, facts)) ?? result
    case 'relabel':
    case 'coerce-domain':
    case 'convert-row':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      return simplifiedContainsVolatile(node.operand, facts)
    case 'array-coerce':
      if (merge(simplifiedContainsVolatile(node.operand, facts)) === 'yes') return 'yes'
      return merge(simplifiedContainsVolatile(node.element, facts)) ?? result
    case 'subscript':
      for (const item of [...node.upper, ...node.lower, node.operand])
        if (item !== null && merge(simplifiedContainsVolatile(item, facts)) === 'yes') return 'yes'
      return result
    case 'row-compare':
      for (const item of [...node.left, ...node.right])
        if (merge(simplifiedContainsVolatile(item, facts)) === 'yes') return 'yes'
      return result
    case 'bool':
    case 'array':
    case 'row':
    case 'minmax':
    case 'coalesce':
    case 'xml':
      for (const operand of node.operands)
        if (merge(simplifiedContainsVolatile(operand, facts)) === 'yes') return 'yes'
      return result
    case 'case':
      if (node.arg && merge(simplifiedContainsVolatile(node.arg, facts)) === 'yes') return 'yes'
      for (const branch of node.branches) {
        if (merge(simplifiedContainsVolatile(branch.condition, facts)) === 'yes') return 'yes'
        if (merge(simplifiedContainsVolatile(branch.result, facts)) === 'yes') return 'yes'
      }
      if (node.otherwise && merge(simplifiedContainsVolatile(node.otherwise, facts)) === 'yes')
        return 'yes'
      return result
    case 'sublink':
      if (node.comparison && merge(simplifiedContainsVolatile(node.comparison, facts)) === 'yes')
        return 'yes'
      if (node.plannedRows) {
        for (const child of plannedRowSetChildren(node.plannedRows))
          if (merge(simplifiedContainsVolatile(child, facts)) === 'yes') return 'yes'
        return result
      }
      return merge(boundRowSetContainsVolatile(node.sublink.rows, facts)) ?? result
  }
}

// Whether a Simplified expression reads any column in `names` (pull_varnos at the current level).
export function simplifiedReadsRow(node: Simplified, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false
  switch (node.kind) {
    case 'var':
    case 'param':
      return names.has(node.name)
    case 'constant':
    case 'case-test':
    case 'unknown':
      return false
    case 'call':
    case 'bool':
    case 'array':
    case 'row':
    case 'minmax':
    case 'coalesce':
    case 'xml':
    case 'distinct':
    case 'nullif':
    case 'scalar-array-op':
      return node.operands.some((operand) => simplifiedReadsRow(operand, names))
    case 'relabel':
    case 'coerce-io':
    case 'coerce-domain':
    case 'convert-row':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      return simplifiedReadsRow(node.operand, names)
    case 'array-coerce':
      return simplifiedReadsRow(node.operand, names) || simplifiedReadsRow(node.element, names)
    case 'subscript':
      return (
        simplifiedReadsRow(node.operand, names) ||
        node.lower.some((item) => item !== null && simplifiedReadsRow(item, names)) ||
        node.upper.some((item) => item !== null && simplifiedReadsRow(item, names))
      )
    case 'row-compare':
      return (
        node.left.some((item) => simplifiedReadsRow(item, names)) ||
        node.right.some((item) => simplifiedReadsRow(item, names))
      )
    case 'case':
      return (
        (node.arg !== null && simplifiedReadsRow(node.arg, names)) ||
        node.branches.some(
          (branch) =>
            simplifiedReadsRow(branch.condition, names) || simplifiedReadsRow(branch.result, names),
        ) ||
        (node.otherwise !== null && simplifiedReadsRow(node.otherwise, names))
      )
    case 'sublink': {
      if (node.comparison && simplifiedReadsRow(node.comparison, names)) return true
      if (node.plannedRows) {
        const innerOwn = plannedRowSetOwnNames(node.plannedRows)
        const remaining = new Set([...names].filter((name) => !innerOwn.has(name)))
        if (remaining.size === 0) return false
        return plannedRowSetChildren(node.plannedRows).some((child) =>
          simplifiedReadsRow(child, remaining),
        )
      }
      const innerOwn = ownRowSetNames(node.sublink.rows)
      const remaining = new Set([...names].filter((name) => !innerOwn.has(name)))
      return boundReadsNames(node.sublink.rows, remaining)
    }
  }
}

function plannedRowSetOwnNames(rows: PlannedRowSet): Set<string> {
  const names = new Set(rows.columns.map((column) => column.name))
  if (rows.expand) names.add(rows.expand.column.name)
  for (const agg of rows.aggregates ?? []) names.add(agg.name)
  for (const key of rows.order?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.union ?? []) for (const name of plannedRowSetOwnNames(arm)) names.add(name)
  for (const key of rows.setOperation?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.setOperation?.arms ?? [])
    for (const name of plannedRowSetOwnNames(arm)) names.add(name)
  return names
}

function boundReadsNames(node: unknown, names: ReadonlySet<string>): boolean {
  if (names.size === 0 || node === null || node === undefined || typeof node !== 'object')
    return false
  if (Array.isArray(node)) return node.some((item) => boundReadsNames(item, names))
  const record = node as Record<string, unknown>
  if (
    (record['kind'] === 'input' || record['kind'] === 'input-null-test') &&
    typeof record['name'] === 'string'
  )
    return names.has(record['name'])
  if (record['kind'] === 'sublink' && record['rows']) {
    const innerOwn = ownRowSetNames(record['rows'] as RowSet)
    const remaining = new Set([...names].filter((name) => !innerOwn.has(name)))
    if (boundReadsNames(record['rows'], remaining)) return true
    const combine = record['combine'] as { comparison?: unknown } | undefined
    return boundReadsNames(combine?.comparison, names)
  }
  return Object.values(record).some((value) => boundReadsNames(value, names))
}

// Strip top-level binary-coercible RelabelTypes to match PostgreSQL's canonicalize_ec_expression /
// applyRelabelType when comparing expressions inside the same (opfamilies, collation, datatype).
function stripRelabels(node: Simplified): Simplified {
  let current = node
  while (current.kind === 'relabel') current = current.operand
  return current
}

function sameCollationKey(left: CollationFact | null, right: CollationFact | null): boolean {
  if (left === null || right === null) return left === right
  if (left.form !== right.form) return false
  if (left.form === 'none') return true
  if (left.form === 'named' && right.form === 'named')
    return (
      left.names.length === right.names.length &&
      left.names.every((name, index) => name === right.names[index])
    )
  if (left.form === 'column' && right.form === 'column') return left.column === right.column
  return false
}

// Structural equality matching PostgreSQL's equal() on Simplified AST nodes.
export function equalSimplified(left: Simplified, right: Simplified): boolean {
  if (left === right) return true
  if (left.kind !== right.kind || left.type !== right.type) return false
  switch (left.kind) {
    case 'var':
    case 'param':
      return left.name === (right as typeof left).name
    case 'case-test':
      return true
    case 'unknown':
      return false
    case 'constant': {
      const r = right as typeof left
      if (left.value.kind !== r.value.kind) return false
      if (left.value.kind === 'made' && r.value.kind === 'made')
        return left.value.isNull === r.value.isNull && left.value.truth === r.value.truth
      if (left.value.kind === 'literal' && r.value.kind === 'literal')
        return equalIrValue(left.value.literal, r.value.literal)
      if (left.value.kind === 'computed' && r.value.kind === 'computed')
        return (
          left.value.value.isNull === r.value.value.isNull &&
          left.value.value.truth === r.value.value.truth &&
          equalIrValue(left.value.value.expression, r.value.value.expression)
        )
      return false
    }
    case 'call': {
      const r = right as typeof left
      return (
        left.call.signature === r.call.signature &&
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'relabel': {
      const r = right as typeof left
      return (
        equalSimplified(left.operand, r.operand) &&
        sameCollationKey(left.facts.collation, r.facts.collation)
      )
    }
    case 'coerce-io': {
      const r = right as typeof left
      return (
        left.output === r.output &&
        left.input === r.input &&
        equalSimplified(left.operand, r.operand)
      )
    }
    case 'coerce-domain':
    case 'convert-row':
      return equalSimplified(left.operand, (right as typeof left).operand)
    case 'array-coerce': {
      const r = right as typeof left
      return equalSimplified(left.operand, r.operand) && equalSimplified(left.element, r.element)
    }
    case 'bool': {
      const r = right as typeof left
      return (
        left.operation === r.operation &&
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'null-test': {
      const r = right as typeof left
      return left.negated === r.negated && equalSimplified(left.operand, r.operand)
    }
    case 'boolean-test': {
      const r = right as typeof left
      return (
        left.test === r.test &&
        left.negated === r.negated &&
        equalSimplified(left.operand, r.operand)
      )
    }
    case 'distinct':
    case 'nullif': {
      const r = right as typeof left
      return (
        left.comparison.signature === r.comparison.signature &&
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'scalar-array-op': {
      const r = right as typeof left
      return (
        left.any === r.any &&
        left.comparison.signature === r.comparison.signature &&
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'array':
    case 'row':
    case 'coalesce':
    case 'xml': {
      const r = right as typeof left
      return (
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'minmax': {
      const r = right as typeof left
      return (
        left.operation === r.operation &&
        left.operands.length === r.operands.length &&
        left.operands.every((item, index) => equalSimplified(item, r.operands[index]!))
      )
    }
    case 'field': {
      const r = right as typeof left
      return left.index === r.index && equalSimplified(left.operand, r.operand)
    }
    case 'subscript': {
      const r = right as typeof left
      const sameOpt = (a: Simplified | null, b: Simplified | null): boolean =>
        a === null ? b === null : b !== null && equalSimplified(a, b)
      return (
        equalSimplified(left.operand, r.operand) &&
        left.lower.length === r.lower.length &&
        left.upper.length === r.upper.length &&
        left.lower.every((item, index) => sameOpt(item, r.lower[index]!)) &&
        left.upper.every((item, index) => sameOpt(item, r.upper[index]!))
      )
    }
    case 'case': {
      const r = right as typeof left
      return (
        (left.arg === null ? r.arg === null : r.arg !== null && equalSimplified(left.arg, r.arg)) &&
        left.branches.length === r.branches.length &&
        left.branches.every(
          (branch, index) =>
            equalSimplified(branch.condition, r.branches[index]!.condition) &&
            equalSimplified(branch.result, r.branches[index]!.result),
        ) &&
        (left.otherwise === null
          ? r.otherwise === null
          : r.otherwise !== null && equalSimplified(left.otherwise, r.otherwise))
      )
    }
    case 'row-compare': {
      const r = right as typeof left
      return (
        left.left.length === r.left.length &&
        left.right.length === r.right.length &&
        left.left.every((item, index) => equalSimplified(item, r.left[index]!)) &&
        left.right.every((item, index) => equalSimplified(item, r.right[index]!))
      )
    }
    case 'sublink':
      return false
  }
}

function equalIrValue(left: IrNode, right: IrNode): boolean {
  if (left === right) return true
  if (left.kind !== right.kind) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

// Routine execution cost in multiples of cpu_operator_cost (pg_proc.procost, default 1 for C
// builtins, 100 for SQL/PL functions).
function routineCost(signature: string, facts: SimplificationFacts): number {
  let identity = signature
  const builtin = builtinCallable(signature)
  if (builtin?.kind === 'operator') identity = builtin.implementation
  const metadata = facts.routine(identity)
  if (metadata !== undefined && 'cost' in metadata && typeof metadata.cost === 'number')
    return metadata.cost
  const impl = builtinCallable(identity)
  if (impl !== null && impl.kind !== 'operator') return impl.cost
  return 1
}

function estimateArrayLength(node: Simplified): number {
  if (node.kind === 'array') return node.operands.length
  if (node.kind === 'constant' && node.value.kind === 'literal') {
    const lit = node.value.literal as { kind?: string; elements?: unknown[] }
    if (lit.kind === 'array-constructor' && Array.isArray(lit.elements)) return lit.elements.length
  }
  return 10
}

// Port of PostgreSQL 18.6's cost_qual_eval_walker (src/backend/optimizer/path/costsize.c),
// returning per_tuple cost in multiples of cpu_operator_cost (where 10 * cpu_operator_cost is 10).
export function costQualEval(
  node: Simplified,
  facts: SimplificationFacts,
  ownColumns: ReadonlySet<string> = new Set(),
): number {
  switch (node.kind) {
    case 'constant':
    case 'var':
    case 'param':
    case 'case-test':
    case 'unknown':
      return 0
    case 'call': {
      let total = routineCost(node.call.signature, facts)
      for (const operand of node.operands) total += costQualEval(operand, facts, ownColumns)
      return total
    }
    case 'distinct':
    case 'nullif': {
      let total = routineCost(node.comparison.signature, facts)
      for (const operand of node.operands) total += costQualEval(operand, facts, ownColumns)
      return total
    }
    case 'scalar-array-op': {
      const opCost = routineCost(node.comparison.signature, facts)
      const left = node.operands[0]!
      const right = node.operands[1]!
      const estLen = estimateArrayLength(right)
      const builtinOp = builtinCallable(node.comparison.signature)
      const hashed =
        node.any &&
        right.kind === 'constant' &&
        builtinOp?.kind === 'operator' &&
        builtinOp.canHash &&
        estLen >= 9
      const opTotal = hashed ? opCost + 1 : opCost * estLen * 0.5
      return (
        opTotal + costQualEval(left, facts, ownColumns) + costQualEval(right, facts, ownColumns)
      )
    }
    case 'coerce-io':
      return (
        routineCost(node.output, facts) +
        routineCost(node.input, facts) +
        costQualEval(node.operand, facts, ownColumns)
      )
    case 'array-coerce': {
      const elemCost = costQualEval(node.element, facts, ownColumns)
      return (
        (elemCost > 0 ? elemCost * estimateArrayLength(node.operand) : 0) +
        costQualEval(node.operand, facts, ownColumns)
      )
    }
    case 'row-compare': {
      let total = node.left.length
      for (const item of node.left) total += costQualEval(item, facts, ownColumns)
      for (const item of node.right) total += costQualEval(item, facts, ownColumns)
      return total
    }
    case 'minmax':
    case 'xml': {
      let total = 1
      for (const operand of node.operands) total += costQualEval(operand, facts, ownColumns)
      return total
    }
    case 'coerce-domain':
      return 1 + costQualEval(node.operand, facts, ownColumns)
    case 'relabel':
    case 'convert-row':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      return costQualEval(node.operand, facts, ownColumns)
    case 'bool':
    case 'array':
    case 'row':
    case 'coalesce': {
      let total = 0
      for (const operand of node.operands) total += costQualEval(operand, facts, ownColumns)
      return total
    }
    case 'subscript': {
      let total = costQualEval(node.operand, facts, ownColumns)
      for (const item of node.lower)
        if (item !== null) total += costQualEval(item, facts, ownColumns)
      for (const item of node.upper)
        if (item !== null) total += costQualEval(item, facts, ownColumns)
      return total
    }
    case 'case': {
      let total = node.arg ? costQualEval(node.arg, facts, ownColumns) : 0
      for (const branch of node.branches)
        total +=
          costQualEval(branch.condition, facts, ownColumns) +
          costQualEval(branch.result, facts, ownColumns)
      if (node.otherwise) total += costQualEval(node.otherwise, facts, ownColumns)
      return total
    }
    case 'sublink': {
      // Uncorrelated EXPR / ARRAY / EXISTS / InitPlan ROWCOMPARE becomes an InitPlan Param (cost 0).
      const correlated = simplifiedReadsRow(node, ownColumns)
      if (
        !correlated &&
        (node.sublink.sublink === 'expr' ||
          node.sublink.sublink === 'array' ||
          node.sublink.sublink === 'exists' ||
          node.initPlan)
      )
        return 0
      const testCost = node.comparison ? costQualEval(node.comparison, facts, ownColumns) : 0
      if (!correlated && node.sublink.sublink === 'any' && node.sublink.combine?.hashed === 'plan')
        return testCost
      // Correlated or unhashed SubPlan: estimate per_call_cost (Result ~4, Values ~5*n, Func ~4000).
      const rows = node.plannedRows
      const scanCost = !rows
        ? 4000
        : rows.source.kind === 'rows'
          ? rows.columns.length === 0
            ? 4
            : 5 * rows.source.rows.length
          : 4000
      return testCost + scanCost
    }
  }
}

// Port of PostgreSQL 18.6's order_qual_clauses (src/backend/optimizer/plan/createplan.c):
// stable insertion sort ascending by cost_qual_eval_node per_tuple cost.
export function orderQualClauses<T extends { readonly simplified: Simplified }>(
  clauses: readonly T[],
  facts: SimplificationFacts,
  ownColumns: ReadonlySet<string>,
): T[] {
  if (clauses.length <= 1) return [...clauses]
  const items = clauses.map((clause) => ({
    clause,
    cost: costQualEval(clause.simplified, facts, ownColumns),
  }))
  for (let i = 1; i < items.length; i++) {
    const current = items[i]!
    let j = i - 1
    while (j >= 0 && items[j]!.cost > current.cost) {
      items[j + 1] = items[j]!
      j--
    }
    items[j + 1] = current
  }
  return items.map((item) => item.clause)
}

// EquivalenceClass machinery: port of distribute_qual_to_rels, check_mergejoinable,
// process_equivalence, add_eq_member, get_eclass_for_sort_expr, and pathkey_is_redundant
// (src/backend/optimizer/plan/initsplan.c, path/equivclass.c, path/pathkeys.c).

export type EquivalenceMember = {
  readonly expr: Simplified
  readonly datatype: string
  readonly isConst: boolean
}

export type EquivalenceClass = {
  readonly opfamilies: readonly string[]
  readonly collation: CollationFact
  members: EquivalenceMember[]
  hasConst: boolean
  hasVolatile: boolean
}

const noneCollation: CollationFact = { form: 'none' }
const defaultCollation: CollationFact = { form: 'named', names: ['pg_catalog', 'default'] }
const cCollation: CollationFact = { form: 'named', names: ['pg_catalog', 'C'] }
const posixCollation: CollationFact = { form: 'named', names: ['pg_catalog', 'POSIX'] }

function operatorInputCollation(call: Extract<Simplified, { kind: 'call' }>): CollationFact | null {
  const leftColl = call.operands[0]?.facts.collation ?? null
  const rightColl = call.operands[1]?.facts.collation ?? null
  if (
    (leftColl === null || leftColl.form === 'none') &&
    (rightColl === null || rightColl.form === 'none')
  )
    return noneCollation
  if (call.call.kind !== 'cast') {
    // The call knows that its collation orders by code point, and the operands which it is: C where
    // they name none. Where they name both C and POSIX, one was written over the other, and which is
    // not told.
    if (call.call.collation === 'C') {
      const named = (fact: CollationFact): boolean =>
        sameCollationKey(leftColl, fact) || sameCollationKey(rightColl, fact)
      if (named(posixCollation)) return named(cCollation) ? null : posixCollation
      const other = [leftColl, rightColl].some(
        (fact) =>
          fact !== null &&
          fact.form !== 'none' &&
          !sameCollationKey(fact, defaultCollation) &&
          !sameCollationKey(fact, cCollation),
      )
      if (!other) return cCollation
      if (named(cCollation)) return null
    }
    if (call.call.collationDefault === true) return defaultCollation
  }
  if (leftColl && leftColl.form !== 'none' && !sameCollationKey(leftColl, defaultCollation))
    return leftColl
  if (rightColl && rightColl.form !== 'none' && !sameCollationKey(rightColl, defaultCollation))
    return rightColl
  return leftColl && leftColl.form !== 'none'
    ? leftColl
    : rightColl && rightColl.form !== 'none'
      ? rightColl
      : defaultCollation
}

function sameOpfamilies(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((family, index) => family === right[index])
}

function mergejoinOpfamilies(signature: string): readonly string[] {
  const meta = builtinCallable(signature)
  if (!meta || meta.kind !== 'operator' || !meta.canMerge) return []
  return builtinBtreeComparisons(signature)
    .filter((entry) => entry.strategy === 3)
    .map((entry) => entry.family)
    .sort()
}

export function sortTypeOpfamilies(type: string): readonly string[] {
  const comp = builtinTypeComparison(type)
  if (!comp?.equality) return []
  return builtinBtreeComparisons(comp.equality)
    .filter((entry) => entry.strategy === 3)
    .map((entry) => entry.family)
    .sort()
}

function ecMemberMatches(member: EquivalenceMember, expr: Simplified, datatype: string): boolean {
  return member.datatype === datatype && equalSimplified(member.expr, expr)
}

function exprIsConstForEc(
  expr: Simplified,
  ownColumns: ReadonlySet<string>,
  facts: SimplificationFacts,
  expandColumn: string | null,
): boolean {
  if (simplifiedReadsRow(expr, ownColumns)) return false
  if (expandColumn !== null && simplifiedReadsRow(expr, new Set([expandColumn]))) return false
  if (simplifiedContainsVolatile(expr, facts) !== 'no') return false
  return true
}

// Flatten top-level AND conjuncts (make_ands_implicit).
export function flattenAndClauses(node: Simplified, bound?: EvalExpression): PlannedExpr[] {
  if (node.kind === 'bool' && node.operation === 'and') {
    const boundOps =
      bound?.kind === 'check' &&
      bound.expression.kind === 'eval-boolean-logic' &&
      bound.expression.operation === 'and'
        ? bound.expression.operands
        : null
    const out: PlannedExpr[] = []
    node.operands.forEach((operand, index) => {
      const originBound = boundOps?.[index]
      out.push(
        ...flattenAndClauses(
          operand,
          originBound
            ? ({
                kind: 'check',
                type: 'pg_catalog.bool',
                expression: originBound,
              } as EvalExpression)
            : undefined,
        ),
      )
    })
    return out
  }
  return [{ simplified: node, ...(bound ? { bound } : {}) }]
}

// Process top-level WHERE quals: split pseudoconstant quals (Result One-Time Filter),
// build EquivalenceClasses from mergejoinable equalities (process_equivalence), and rewrite
// strict X = X into X IS NOT NULL.
export function processWhereQuals(
  clauses: readonly PlannedExpr[],
  ownColumns: ReadonlySet<string>,
  facts: SimplificationFacts,
  expandColumn: string | null,
  hasFromScan: boolean,
): {
  readonly oneTimeQuals: PlannedExpr[]
  readonly rowQuals: PlannedExpr[]
  readonly eqClasses: EquivalenceClass[]
} {
  const oneTimeQuals: PlannedExpr[] = []
  const rowQuals: PlannedExpr[] = []
  const eqClasses: EquivalenceClass[] = []
  const plainFacts: NodeFacts = { typmod: null, collation: noneCollation }

  for (const entry of clauses) {
    const clause = entry.simplified
    // Skip constant TRUE quals (eval_const_expressions / canonicalize_qual).
    if (
      clause.kind === 'constant' &&
      ((clause.value.kind === 'made' && !clause.value.isNull && clause.value.truth === true) ||
        (clause.value.kind === 'computed' &&
          !clause.value.value.isNull &&
          clause.value.value.truth === true))
    )
      continue

    // Pseudoconstant qual: reads no column of this query level and contains no volatile functions.
    const isPseudoconstant =
      !simplifiedReadsRow(clause, ownColumns) && simplifiedContainsVolatile(clause, facts) === 'no'

    if (hasFromScan && isPseudoconstant) {
      oneTimeQuals.push(entry)
      continue
    }

    // Check mergejoinable binary equality for process_equivalence.
    if (
      !isPseudoconstant &&
      clause.kind === 'call' &&
      clause.call.kind === 'operator' &&
      clause.operands.length === 2 &&
      simplifiedContainsVolatile(clause, facts) === 'no'
    ) {
      const opfamilies = mergejoinOpfamilies(clause.call.signature)
      const opMeta = builtinCallable(clause.call.signature)
      const collation = operatorInputCollation(clause)
      if (
        opfamilies.length > 0 &&
        opMeta?.kind === 'operator' &&
        opMeta.left !== null &&
        opMeta.right !== null &&
        collation !== null
      ) {
        const item1 = stripRelabels(clause.operands[0]!)
        const item2 = stripRelabels(clause.operands[1]!)
        const type1 = opMeta.left
        const type2 = opMeta.right

        // Clauses of the form X = X cannot become ECs; strict X = X rewrites to X IS NOT NULL.
        if (type1 === type2 && equalSimplified(item1, item2)) {
          if (opMeta.strict) {
            rowQuals.push({
              simplified: {
                kind: 'null-test',
                type: 'pg_catalog.bool',
                negated: true,
                row: false,
                operand: clause.operands[0]!,
                origins: [],
                facts: plainFacts,
              },
            })
          } else {
            rowQuals.push(entry)
          }
          continue
        }

        // Keep the clause in rowQuals and register the equivalence in eqClasses.
        rowQuals.push(entry)
        const const1 = exprIsConstForEc(item1, ownColumns, facts, expandColumn)
        const const2 = exprIsConstForEc(item2, ownColumns, facts, expandColumn)
        let ec1Index = -1
        let ec2Index = -1
        for (let idx = 0; idx < eqClasses.length; idx++) {
          const ec = eqClasses[idx]!
          if (ec.hasVolatile) continue
          if (!sameCollationKey(ec.collation, collation)) continue
          if (!sameOpfamilies(ec.opfamilies, opfamilies)) continue
          if (ec1Index < 0 && ec.members.some((m) => ecMemberMatches(m, item1, type1)))
            ec1Index = idx
          if (ec2Index < 0 && ec.members.some((m) => ecMemberMatches(m, item2, type2)))
            ec2Index = idx
        }
        if (ec1Index >= 0 && ec2Index >= 0) {
          if (ec1Index !== ec2Index) {
            const target = eqClasses[ec1Index]!
            const source = eqClasses[ec2Index]!
            for (const member of source.members) {
              if (!target.members.some((m) => ecMemberMatches(m, member.expr, member.datatype)))
                target.members.push(member)
            }
            target.hasConst = target.hasConst || source.hasConst
            eqClasses.splice(ec2Index, 1)
          }
        } else if (ec1Index >= 0) {
          const target = eqClasses[ec1Index]!
          target.members.push({ expr: item2, datatype: type2, isConst: const2 })
          target.hasConst = target.hasConst || const2
        } else if (ec2Index >= 0) {
          const target = eqClasses[ec2Index]!
          target.members.push({ expr: item1, datatype: type1, isConst: const1 })
          target.hasConst = target.hasConst || const1
        } else {
          eqClasses.push({
            opfamilies,
            collation,
            members: [
              { expr: item1, datatype: type1, isConst: const1 },
              { expr: item2, datatype: type2, isConst: const2 },
            ],
            hasConst: const1 || const2,
            hasVolatile: false,
          })
        }
        continue
      }
    }

    rowQuals.push(entry)
  }

  return { oneTimeQuals, rowQuals, eqClasses }
}

// Port of get_eclass_for_sort_expr (src/backend/optimizer/path/equivclass.c).
export function getEclassForSortExpr(
  expr: Simplified,
  keyType: string,
  eqClasses: EquivalenceClass[],
  ownColumns: ReadonlySet<string>,
  facts: SimplificationFacts,
  expandColumn: string | null,
  hasAggregates: boolean,
): EquivalenceClass {
  const opfamilies = sortTypeOpfamilies(keyType)
  const collation = expr.facts.collation ?? noneCollation
  const canonical = stripRelabels(expr)
  const volatile = simplifiedContainsVolatile(expr, facts) === 'yes'

  if (!volatile && opfamilies.length > 0) {
    for (const ec of eqClasses) {
      if (ec.hasVolatile) continue
      if (!sameCollationKey(ec.collation, collation)) continue
      if (!sameOpfamilies(ec.opfamilies, opfamilies)) continue
      if (ec.members.some((m) => ecMemberMatches(m, canonical, keyType))) return ec
    }
  }

  const readsExpand = expandColumn !== null && simplifiedReadsRow(expr, new Set([expandColumn]))
  const isConst =
    !simplifiedReadsRow(expr, ownColumns) && !volatile && !readsExpand && !hasAggregates
  const created: EquivalenceClass = {
    opfamilies,
    collation,
    members: [{ expr: canonical, datatype: keyType, isConst }],
    hasConst: isConst,
    hasVolatile: volatile,
  }
  eqClasses.push(created)
  return created
}

// Whether an output expression is one constant value across all rows of this query (either reads
// no row column and is non-volatile/non-SRF/non-agg, or is pinned to a constant by WHERE).
export function outputIsConstantInEc(
  expr: Simplified,
  type: string,
  eqClasses: EquivalenceClass[],
  ownColumns: ReadonlySet<string>,
  facts: SimplificationFacts,
  expandColumn: string | null,
  hasAggregates: boolean,
): boolean {
  const ec = getEclassForSortExpr(
    expr,
    type,
    eqClasses,
    ownColumns,
    facts,
    expandColumn,
    hasAggregates,
  )
  return ec.hasConst
}

// Port of make_pathkeys_for_sortclauses + pathkey_is_redundant: drop constant sort keys and
// duplicate keys sharing an EquivalenceClass.
export function eliminateRedundantSortKeys(
  keys: readonly NonNullable<RowSet['order']>['keys'][number][],
  cells: readonly PlannedExpr[],
  distinct: { readonly written: number; readonly on?: number } | undefined,
  eqClasses: EquivalenceClass[],
  ownColumns: ReadonlySet<string>,
  facts: SimplificationFacts,
  expandColumn: string | null,
  hasAggregates: boolean,
): {
  readonly keptKeys: NonNullable<RowSet['order']>['keys'][number][]
  readonly keptWritten: number
  // DISTINCT ON: how many of the keys its expressions sort by are kept.
  readonly keptOn: number
} {
  const keptKeys: NonNullable<RowSet['order']>['keys'][number][] = []
  const keptEcs: EquivalenceClass[] = []
  let keptWritten = 0
  let keptOn = 0
  const writtenLimit = distinct?.written ?? keys.length
  const onLimit = distinct?.on ?? keys.length

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!
    const cell = cells[key.cell]
    if (!cell) {
      keptKeys.push(key)
      if (index < writtenLimit) keptWritten++
      if (index < onLimit) keptOn++
      continue
    }
    const ec = getEclassForSortExpr(
      cell.simplified,
      key.type,
      eqClasses,
      ownColumns,
      facts,
      expandColumn,
      hasAggregates,
    )
    // pathkey_is_redundant: redundant if EC is constant or already present in kept pathkeys.
    if (ec.hasConst || keptEcs.includes(ec)) continue
    keptEcs.push(ec)
    keptKeys.push(key)
    if (index < writtenLimit) keptWritten++
    if (index < onLimit) keptOn++
  }

  return { keptKeys, keptWritten, keptOn }
}

// Port of PostgreSQL 18.6's make_sort_input_target (src/backend/optimizer/plan/planner.c:6574).
export function makeSortInputTarget(
  targets: readonly PlannedExpr[],
  extras: readonly PlannedExpr[],
  referencedTargets: ReadonlySet<number>,
  expandColumn: string | null,
  hasLimitCount: boolean,
  tupleFraction: number,
  facts: SimplificationFacts,
  ownColumns: ReadonlySet<string>,
): {
  readonly postponed: number[]
  readonly expandAfterSort: boolean
} {
  const expandSet = expandColumn !== null ? new Set([expandColumn]) : null
  const isSrf: boolean[] = targets.map(() => false)
  const postponeCol: boolean[] = targets.map(() => false)
  let haveSrf = false
  let haveVolatile = false
  let haveExpensive = false
  let haveSrfSortCols = false

  for (let i = 0; i < targets.length; i++) {
    const expr = targets[i]!.simplified
    const containsSrf = expandSet !== null && simplifiedReadsRow(expr, expandSet)
    if (!referencedTargets.has(i)) {
      if (containsSrf) {
        isSrf[i] = true
        haveSrf = true
      } else if (simplifiedContainsVolatile(expr, facts) === 'yes') {
        postponeCol[i] = true
        haveVolatile = true
      } else if (costQualEval(expr, facts, ownColumns) > 10) {
        postponeCol[i] = true
        haveExpensive = true
      }
    } else if (containsSrf) {
      haveSrfSortCols = true
    }
  }
  if (expandSet !== null && !haveSrfSortCols) {
    for (const extra of extras) {
      if (simplifiedReadsRow(extra.simplified, expandSet)) {
        haveSrfSortCols = true
        break
      }
    }
  }

  const postponeSrfs = haveSrf && !haveSrfSortCols
  const needPostSort =
    postponeSrfs || haveVolatile || (haveExpensive && (hasLimitCount || tupleFraction > 0))
  if (!needPostSort) return { postponed: [], expandAfterSort: false }

  const postponed: number[] = []
  for (let i = 0; i < targets.length; i++) {
    if (postponeCol[i] || (postponeSrfs && isSrf[i])) postponed.push(i)
  }
  return { postponed, expandAfterSort: postponeSrfs }
}
