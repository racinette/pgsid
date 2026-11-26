import type { EvalBoolExpression } from './check-expressions.js'
import type { CollationFact, EvalExpression, OmittedNode } from './eval-expressions.js'
import {
  domainElementDefinition,
  domainElementType,
  type DomainElementType,
  type ScalarType,
  type SqlCallableExpression,
  type SqlExpression,
} from './expressions.js'
import { typeCollation } from './catalog-check-binder.js'
import {
  builtinBtreeComparisonRows,
  builtinCast,
  builtinMetadata,
  builtinRangeType,
  builtinSqlFunction,
  builtinTypeIO,
  functionMetadata,
} from '../postgres/builtins/inventory.js'
import type { FunctionMetadata } from '../postgres/builtins/catalog.js'

// The expression PostgreSQL's planner executes in place of a bound one: its constant-folding pass
// replayed case by case over the binder's tree, in the order PostgreSQL visits the nodes and with
// its short-circuits. Where the pass would compute a new constant, the value is asked of an
// engine; where a decision needs something this tree or engine cannot supply, the node says so.

export type IrNode = EvalExpression | EvalBoolExpression

// The bound nodes a simplified node stands for: its own, and those of every node the pass
// replaced by it.
export type Origins = readonly IrNode[]

// A node's type modifier and collation as exprTypmod and exprCollation report them; each is null
// where the bound tree does not establish it, which no comparison may take for a match.
export type NodeFacts = {
  readonly typmod: number | null
  readonly collation: CollationFact | null
}

// Why a constant's value is not computed: it depends on the database, its settings or the
// platform; or computing it is not supported here.
export type NotComputedReason = 'database' | 'unsupported'

export type ConstantValue =
  // A constant already written in the bound tree. Its nullness is null where the literal's form
  // is not read here.
  | { readonly kind: 'literal'; readonly literal: IrNode; readonly isNull: boolean | null }
  // A constant the pass makes itself: a boolean, or a typed NULL.
  | { readonly kind: 'made'; readonly isNull: boolean; readonly truth: boolean | null }
  // A value the engine computed.
  | { readonly kind: 'computed'; readonly value: ComputedValue }
  // PostgreSQL holds a constant here whose value is not computed.
  | { readonly kind: 'not-computed'; readonly reason: NotComputedReason }

// A value the engine computed: whether it is NULL, a boolean's truth, and a closed bound
// expression that computes it, a literal where the engine writes the value as one.
export type ComputedValue = {
  readonly isNull: boolean
  readonly truth: boolean | null
  readonly expression: IrNode
}

export type UnknownReason =
  // The binder left the node unbound.
  | 'unbound'
  // A bound node kind this pass has no case for.
  | 'unported-node'
  // A bound form that stands for something other than the node PostgreSQL's parser builds.
  | 'binder-form'
  // The bound tree does not record a type modifier, a collation or a node of the parser's that
  // the decision reads.
  | 'typmod-or-collation'
  // A catalog fact the decision reads is not available.
  | 'catalog-fact'
  // The function's planner support may rewrite the call, and that rewrite is not replayed.
  | 'support-function'
  // PostgreSQL may expand a SQL-language function in place, which is not replayed.
  | 'sql-function-inlining'
  // The decision reads the value of a constant whose value is not computed.
  | 'constant-value'
  // The decision reads whether a child that cannot be told is a constant or which node it is.
  | 'undecided-child'
  // The decision reads a planner setting of the session.
  | 'planner-setting'

type SimplifiedNode =
  | {
      readonly kind: 'constant'
      readonly type: string | null
      readonly value: ConstantValue
      readonly origins: Origins
    }
  | {
      readonly kind: 'var'
      readonly type: string | null
      readonly name: string
      readonly origins: Origins
    }
  // A value the subquery of an ANY or ALL sublink supplies to its comparison.
  | {
      readonly kind: 'param'
      readonly type: string | null
      readonly name: string
      readonly origins: Origins
    }
  // The simple CASE's test value, where it did not fold to a constant, or an array element an
  // array cast converts.
  | { readonly kind: 'case-test'; readonly type: string | null; readonly origins: Origins }
  | {
      readonly kind: 'call'
      readonly type: string
      readonly call: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'relabel'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'coerce-io'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'coerce-domain'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'array-coerce'
      readonly type: string
      readonly operand: Simplified
      readonly element: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'bool'
      readonly type: 'pg_catalog.bool'
      readonly operation: 'and' | 'or' | 'not'
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'case'
      readonly type: string | null
      readonly arg: Simplified | null
      readonly branches: readonly { readonly condition: Simplified; readonly result: Simplified }[]
      readonly otherwise: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'coalesce'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'minmax'
      readonly type: string
      readonly operation: 'greatest' | 'least'
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'null-test'
      readonly type: 'pg_catalog.bool'
      readonly negated: boolean
      // Whether the test reads a composite as a row; null where the operand's type is not known.
      readonly row: boolean | null
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'boolean-test'
      readonly type: 'pg_catalog.bool'
      readonly test: 'true' | 'false' | 'unknown'
      readonly negated: boolean
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'distinct'
      readonly type: 'pg_catalog.bool'
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'nullif'
      readonly type: string
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'scalar-array-op'
      readonly type: 'pg_catalog.bool'
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly any: boolean
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'array'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'row'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'subscript'
      readonly type: string
      readonly operand: Simplified
      readonly upper: readonly (Simplified | null)[]
      readonly lower: readonly (Simplified | null)[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'field'
      readonly type: string
      readonly index: number
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'row-compare'
      readonly type: 'pg_catalog.bool'
      readonly left: readonly Simplified[]
      readonly right: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'xml'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  // A subquery: never a constant in this pass, and simplified on its own only when the planner
  // reaches it afterwards.
  | {
      readonly kind: 'sublink'
      readonly type: string
      readonly sublink: Extract<EvalExpression, { kind: 'sublink' }>
      readonly comparison: Simplified | null
      readonly origins: Origins
    }
  | {
      readonly kind: 'unknown'
      readonly type: string | null
      readonly reason: UnknownReason
      readonly detail: string
      readonly origins: Origins
    }

export type Simplified = SimplifiedNode & { readonly facts: NodeFacts }

export type SimplifiedConstant = Extract<Simplified, { kind: 'constant' }>

// The error a failing execution yields: what the evaluator's result carries for a run-time
// error of the same condition, its SQLSTATE and the message the runtime gives it.
export type PlanningError = { readonly code: string; readonly message: string }

// What the engine says of a node the pass would execute to get its constant value.
export type EngineAnswer =
  | { readonly kind: 'value'; readonly value: ComputedValue }
  | { readonly kind: 'raises'; readonly error: PlanningError }
  | { readonly kind: 'not-computed'; readonly reason: NotComputedReason }

// Asked of a node whose operands are all constants, none of them left uncomputed: a node the pass
// executes, or a call that reads a constant the pass decides by.
export type ConstantEngine = (node: Simplified) => EngineAnswer

export const noEngine: ConstantEngine = () => ({ kind: 'not-computed', reason: 'unsupported' })

// One execution the pass performs while planning, in visiting order. `reached` is 'maybe' once
// an earlier node could have failed planning first: a node not told here, or an execution whose
// answer is not computed.
export type Evaluation = {
  readonly node: Simplified
  readonly answer: EngineAnswer
  readonly reached: 'certain' | 'maybe'
}

export type SimplificationFacts = {
  // The planner support function a routine names, null for none, undefined where the fact is
  // not known.
  readonly support: (identity: string) => string | null | undefined
}

// The facts the builtin inventory holds, and a user catalog's routines by identity.
export function catalogSimplificationFacts(
  routines: ReadonlyMap<string, { readonly support: string | null }> = new Map(),
): SimplificationFacts {
  return {
    support(identity) {
      const routine = routines.get(identity)
      if (routine) return routine.support
      try {
        return functionMetadata(identity).plannerSupport ?? null
      } catch {
        return undefined
      }
    },
  }
}

export type Simplification =
  | {
      readonly outcome: 'simplified'
      readonly tree: Simplified
      readonly evaluations: readonly Evaluation[]
      // Subqueries that survive, each planned afterwards, where it may fail on its own.
      readonly sublinks: readonly Simplified[]
    }
  | {
      readonly outcome: 'raises'
      readonly error: PlanningError
      readonly evaluations: readonly Evaluation[]
    }

const supportFunction = (name: string): string =>
  `function:${JSON.stringify(['pg_catalog', name])}(pg_catalog.internal)`

// The builtin support functions that answer a request to simplify a call, each with its port.
type SupportPort = 'numeric' | 'varchar' | 'varbit' | 'time' | 'timestamp' | 'interval' | 'range'
const simplifyingSupport = new Map<string, readonly [SupportPort, 'range-first' | 'range-last']>([
  [supportFunction('numeric_support'), ['numeric', 'range-first']],
  [supportFunction('varchar_support'), ['varchar', 'range-first']],
  [supportFunction('varbit_support'), ['varbit', 'range-first']],
  [supportFunction('time_support'), ['time', 'range-first']],
  [supportFunction('timestamp_support'), ['timestamp', 'range-first']],
  [supportFunction('interval_support'), ['interval', 'range-first']],
  [supportFunction('range_contains_elem_support'), ['range', 'range-first']],
  [supportFunction('elem_contained_by_range_support'), ['range', 'range-last']],
])

// The builtin support functions whose source answers no request to simplify a call: they handle
// selectivity, index conditions, row estimates, window monotonicity or in-place modification.
const otherSupport: ReadonlySet<string> = new Set(
  [
    'textlike_support',
    'texticlike_support',
    'textregexeq_support',
    'texticregexeq_support',
    'text_starts_with_support',
    'network_subset_support',
    'generate_series_int4_support',
    'generate_series_int8_support',
    'generate_series_numeric_support',
    'generate_series_timestamp_support',
    'int8inc_support',
    'window_row_number_support',
    'window_rank_support',
    'window_dense_rank_support',
    'window_percent_rank_support',
    'window_cume_dist_support',
    'window_ntile_support',
    'array_unnest_support',
    'array_subscript_handler_support',
    'array_append_support',
    'array_prepend_support',
  ].map(supportFunction),
)

// What this pass knows of a builtin planner support function: that it answers a request to
// simplify a call, ported here; that it answers none; or nothing.
export function plannerSupportHandling(identity: string): 'simplifies' | 'other' | null {
  if (simplifyingSupport.has(identity)) return 'simplifies'
  return otherSupport.has(identity) ? 'other' : null
}

// The B-tree operator a constant range's bound is compared with, for each strategy.
export function rangeBoundOperators(range: string): Readonly<Record<1 | 2 | 4 | 5, string | null>> {
  const metadata = builtinRangeType(range)
  const member = (strategy: 1 | 2 | 4 | 5) =>
    metadata === null ? null : rangeBoundOperator(metadata.comparator, metadata.subtype, strategy)
  return { 1: member(1), 2: member(2), 4: member(4), 5: member(5) }
}

const booleanEqual = 'operator:["pg_catalog","="](pg_catalog.bool,pg_catalog.bool)'
const booleanNotEqual = 'operator:["pg_catalog","<>"](pg_catalog.bool,pg_catalog.bool)'
const bool = 'pg_catalog.bool'
const int4 = 'pg_catalog.int4'

const noCollation: CollationFact = { form: 'none' }
const plainFacts: NodeFacts = { typmod: -1, collation: noCollation }
const unknownFacts: NodeFacts = { typmod: null, collation: null }

class PlanningFailed extends Error {
  constructor(readonly failure: PlanningError) {
    super('planning failed')
  }
}

type Three = 'yes' | 'no' | 'maybe'

type CallOutcome =
  | { readonly kind: 'replaced'; readonly node: Simplified }
  | { readonly kind: 'kept' }
  | { readonly kind: 'undecided'; readonly reason: UnknownReason; readonly detail: string }

type Source =
  | { readonly kind: 'ir'; readonly node: IrNode }
  | { readonly kind: 'done'; readonly node: Simplified }

const literalKinds = new Set<SqlExpression['kind']>([
  'boolean',
  'text',
  'refcursor',
  'name',
  'internal-char',
  'bytea',
  'bit',
  'point',
  'line',
  'lseg',
  'money',
  'tsvector',
  'tsquery',
  'aclitem',
  'xid',
  'cid',
  'pg_lsn',
  'tid',
  'xid8',
  'snapshot',
  'multirange',
  'range',
  'oid',
  'polygon',
  'path',
  'circle',
  'box',
  'uuid',
  'json',
  'jsonb',
  'jsonpath',
  'xml',
  'temporal',
  'enum',
  'integer',
  'network',
  'mac',
  'decimal',
  'float',
  'array',
  'temporal-storage',
  'geometry-storage',
  'system-storage',
  'snapshot-storage',
])

function literalNullness(expression: SqlExpression): boolean | null {
  if (expression.kind === 'float') return expression.bits === null
  if (expression.kind === 'array') return expression.elements === null
  if ('value' in expression) return expression.value === null
  return null
}

export function constantKnown(
  constant: SimplifiedConstant,
): { readonly isNull: boolean; readonly truth: boolean | null } | null {
  const value = constant.value
  switch (value.kind) {
    case 'made':
      return { isNull: value.isNull, truth: value.truth }
    case 'computed':
      return { isNull: value.value.isNull, truth: value.value.truth }
    case 'literal': {
      if (value.isNull === null) return null
      const literal = value.literal
      const truth =
        !value.isNull && literal.kind === 'certain' && literal.expression.kind === 'boolean'
          ? literal.expression.value
          : null
      return { isNull: value.isNull, truth }
    }
    case 'not-computed':
      return null
  }
}

// The integer a constant holds, where it is written as one; null otherwise.
function constantInteger(constant: SimplifiedConstant): number | null {
  const value = constant.value
  const written =
    value.kind === 'computed'
      ? value.value.expression
      : value.kind === 'literal'
        ? value.literal
        : null
  const expression = written?.kind === 'certain' ? written.expression : null
  return expression?.kind === 'integer' && expression.value !== null
    ? Number(expression.value)
    : null
}

function withOrigins(node: Simplified, more: Origins): Simplified {
  if (more.length === 0) return node
  return { ...node, origins: [...more, ...node.origins] } as Simplified
}

// type_is_rowtype: a composite or record type, or a domain over a composite.
function isRowType(type: string | null): boolean | null {
  if (type === null) return null
  const domain = domainElementDefinition(type)
  if (domain) return isRowType(domain.base)
  if (type.startsWith('domain:')) return null
  return type.startsWith('composite:') || type.startsWith('anonymous-record:')
}

// Whether values of the type carry a collation; null where that is not known. A domain over a
// type without one has none; a domain over one that has one may declare its own.
function collatable(type: string | null): boolean | null {
  if (type === null) return null
  if (type.startsWith('array:')) return collatable(type.slice('array:'.length))
  const domain = domainElementDefinition(type)
  if (domain) return collatable(domain.base) === false ? false : null
  const collation = typeCollation(type)
  return collation === null ? null : collation.form !== 'none'
}

// exprCollation of a node of the type, where the type alone decides it.
function fixedCollation(type: string | null): CollationFact | null {
  return collatable(type) === false ? noCollation : null
}

// The collation parse analysis gives a node over these children: none for a type without one;
// otherwise the one its collatable children share, or the type's own where none of them has one.
// Children that disagree, or one whose collation is not known, leave it not known: which one wins
// depends on how each was derived, which the simplified tree does not keep.
function bubbledCollation(
  type: string | null,
  children: readonly Simplified[],
): CollationFact | null {
  const own = collatable(type)
  if (own === false) return noCollation
  if (own === null) return null
  let found: CollationFact | null = null
  for (const child of children) {
    const collation = child.facts.collation
    if (collation === null) return null
    if (collation.form === 'none') {
      if (collatable(child.type) !== false) return null
      continue
    }
    if (found === null) found = collation
    else if (sameCollation(found, collation) !== true) return null
  }
  return found ?? typeCollation(type)
}

// exprTypmod of a CASE, COALESCE, GREATEST or LEAST and an array constructor: the modifier every
// alternative shares when each has the node's type, otherwise none.
function sharedTypmod(type: string | null, alternatives: readonly Simplified[]): number | null {
  if (alternatives.length === 0) return -1
  let typmod: number | null = null
  for (const [index, alternative] of alternatives.entries()) {
    if (alternative.type === null || type === null) return null
    if (alternative.type !== type) return -1
    const own = alternative.facts.typmod
    if (own === null) return null
    if (index === 0) {
      if (own < 0) return -1
      typmod = own
    } else if (own !== typmod) return -1
  }
  return typmod
}

// The type a bound node yields.
export function irType(node: IrNode): string | null {
  switch (node.kind) {
    case 'certain':
      return 'untyped' in node && node.untyped ? 'pg_catalog.unknown' : node.expression.type
    case 'call':
      return node.call.type
    case 'check':
    case 'eval-boolean-logic':
    case 'eval-case':
    case 'eval-test':
      return bool
    case 'eval-scalar':
      return irType(node.expression)
    case 'uncertain':
      return 'type' in node ? node.type : bool
    default:
      return 'type' in node ? (node.type as string) : null
  }
}

type Routine = { readonly identity: string; readonly metadata: FunctionMetadata }

// The function a builtin call executes: an operator's implementation, or the function itself.
function routineOf(signature: string): Routine | null {
  try {
    const metadata = builtinMetadata(signature)
    if (metadata.kind === 'operator')
      return {
        identity: metadata.implementation,
        metadata: functionMetadata(metadata.implementation),
      }
    return metadata.kind === 'function' ? { identity: signature, metadata } : null
  } catch {
    return null
  }
}

function negatorOf(signature: string): string | null | undefined {
  try {
    const metadata = builtinMetadata(signature)
    return metadata.kind === 'operator' ? metadata.negator : undefined
  } catch {
    return undefined
  }
}

// Whether two collations are the same catalog row. A collation is known by one name, so two
// different names are two rows; anything less than that is not told.
function sameCollation(left: CollationFact, right: CollationFact): boolean | null {
  if (left.form === 'none' || right.form === 'none') return left.form === right.form
  if (left.form === 'named' && right.form === 'named') {
    if (
      left.names.length === right.names.length &&
      left.names.every((n, i) => n === right.names[i])
    )
      return true
    return left.names.at(-1) === right.names.at(-1) ? null : false
  }
  if (left.form === 'oid' && right.form === 'oid') return left.oid === right.oid
  if (left.form === 'column' && right.form === 'column' && left.column === right.column) return true
  return null
}

// The IR type the parser's node has where the bound tree has a cast the parser did not build.
function parsedType(node: IrNode): string | null {
  return node.kind === 'call' && node.parsed?.form === 'none'
    ? parsedType(node.operands[0]!)
    : irType(node)
}

// The COLLATE nodes topmost above a bound node, which a coercion of it moves or drops.
function topCollates(node: IrNode): number {
  const omitted = 'omitted' in node ? (node.omitted ?? []) : []
  let count = 0
  while (count < omitted.length && omitted[omitted.length - 1 - count]!.form === 'collate') count++
  return count
}

// contain_volatile_functions and contain_mutable_functions over a simplified tree, for the node
// kinds whose functions this tree names; 'maybe' where a node cannot be told.
function containsFunctions(node: Simplified, volatilities: ReadonlySet<string>): Three {
  const routines: string[] = []
  switch (node.kind) {
    case 'unknown':
      return 'maybe'
    case 'call':
      routines.push(node.call.signature)
      break
    case 'distinct':
    case 'nullif':
    case 'scalar-array-op':
      routines.push(node.comparison.signature)
      break
    case 'coerce-io': {
      const output = node.operand.type === null ? null : builtinTypeIO(node.operand.type)?.output
      const input = builtinTypeIO(node.type)?.input
      if (!output || !input) return 'maybe'
      routines.push(output, input)
      break
    }
    case 'sublink':
    case 'row-compare':
    case 'xml':
    case 'subscript':
    case 'field':
    case 'array-coerce':
      return 'maybe'
  }
  let result: Three = 'no'
  for (const signature of routines) {
    const routine = routineOf(signature)
    if (routine === null) result = 'maybe'
    else if (volatilities.has(routine.metadata.volatility)) return 'yes'
  }
  for (const child of simplifiedChildren(node)) {
    if (child === null) continue
    const inner = containsFunctions(child, volatilities)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
  }
  return result
}

// cost_qual_eval of an expression in units of cpu_operator_cost, for the node kinds whose cost is
// a sum of their functions' procost; null for any other.
function operatorCost(node: Simplified): number | null {
  let own = 0
  switch (node.kind) {
    case 'constant':
    case 'var':
    case 'param':
    case 'case-test':
      return 0
    case 'call':
    case 'distinct':
    case 'nullif': {
      const routine = routineOf(
        node.kind === 'call' ? node.call.signature : node.comparison.signature,
      )
      if (routine === null) return null
      own = routine.metadata.cost
      break
    }
    case 'coerce-io': {
      const output = node.operand.type === null ? null : builtinTypeIO(node.operand.type)?.output
      const input = builtinTypeIO(node.type)?.input
      const routines = [output, input].map((signature) => (signature ? routineOf(signature) : null))
      if (routines.some((routine) => routine === null)) return null
      own = routines.reduce((sum, routine) => sum + routine!.metadata.cost, 0)
      break
    }
    case 'minmax':
    case 'xml':
    case 'coerce-domain':
      own = 1
      break
    case 'relabel':
    case 'bool':
    case 'null-test':
    case 'boolean-test':
    case 'case':
    case 'coalesce':
    case 'row':
    case 'array':
    case 'field':
      break
    default:
      return null
  }
  for (const child of simplifiedChildren(node)) {
    if (child === null) continue
    const inner = operatorCost(child)
    if (inner === null) return null
    own += inner
  }
  return own
}

class Simplifier {
  private caseValue: Simplified | null = null
  // Bound nodes whose COLLATE stands where the bound tree has it: where the parser coerced the
  // collated expression, it moved the COLLATE above the coercion or dropped it.
  private readonly collateInPlace = new Set<IrNode>()
  // Bound nodes under a coercion to a type without collations, which drops this many COLLATE
  // nodes topmost above them.
  private readonly collatesDropped = new Map<IrNode, number>()
  // Columns of a domain type read where the parser reads the Var as it is, and those read as the
  // given base type, which the parser relabels them to.
  private readonly domainAsIs = new Set<IrNode>()
  private readonly domainAsBase = new Map<IrNode, string>()
  private reached: 'certain' | 'maybe' = 'certain'
  private readonly params = new Set<string>()
  readonly evaluations: Evaluation[] = []
  readonly sublinks: Simplified[] = []

  constructor(
    private readonly engine: ConstantEngine,
    private readonly facts: SimplificationFacts,
  ) {}

  // A node not told here may hide an execution that fails planning before any later one.
  private unknown(
    type: string | null,
    reason: UnknownReason,
    detail: string,
    origins: Origins,
  ): Simplified {
    this.reached = 'maybe'
    return { kind: 'unknown', type, reason, detail, origins, facts: unknownFacts }
  }

  private made(
    type: string | null,
    isNull: boolean,
    truth: boolean | null,
    origins: Origins,
    facts: NodeFacts = plainFacts,
  ): Simplified {
    return { kind: 'constant', type, value: { kind: 'made', isNull, truth }, origins, facts }
  }

  private pending(
    type: string | null,
    reason: NotComputedReason,
    origins: Origins,
    facts: NodeFacts,
  ): Simplified {
    return { kind: 'constant', type, value: { kind: 'not-computed', reason }, origins, facts }
  }

  // Why a value computed from these operands is not computed: one of them is not computed or not
  // read, and a value not supported leaves unsupported what depends on it.
  private uncomputedReason(operands: readonly (Simplified | null)[]): NotComputedReason {
    let reason: NotComputedReason = 'database'
    let any = false
    for (const operand of operands) {
      if (operand === null || operand.kind !== 'constant') continue
      if (operand.value.kind === 'not-computed') {
        any = true
        if (operand.value.reason === 'unsupported') reason = 'unsupported'
      } else if (operand.value.kind === 'literal' && operand.value.isNull === null) {
        any = true
        reason = 'unsupported'
      }
    }
    return any ? reason : 'unsupported'
  }

  // The pass executes the node to get its value, as a constant with the given modifier and
  // collation; a failure there fails planning.
  private evaluate(
    node: Simplified,
    type: string | null,
    facts: NodeFacts,
    origins: Origins,
  ): Simplified {
    const operands = this.operandsOf(node)
    const computable = operands.every(
      (operand) =>
        operand === null || (operand.kind === 'constant' && operand.value.kind !== 'not-computed'),
    )
    const answer: EngineAnswer = computable
      ? this.engine(node)
      : { kind: 'not-computed', reason: this.uncomputedReason(operands) }
    this.evaluations.push({ node, answer, reached: this.reached })
    if (answer.kind === 'raises') {
      if (this.reached === 'certain') throw new PlanningFailed(answer.error)
      return this.pending(type, 'unsupported', origins, facts)
    }
    if (answer.kind === 'value') {
      return {
        kind: 'constant',
        type,
        value: { kind: 'computed', value: answer.value },
        origins,
        facts,
      }
    }
    this.reached = 'maybe'
    return this.pending(type, answer.reason, origins, facts)
  }

  // A value the decision reads, computed from constants without being an execution of the pass.
  private read(node: Simplified): EngineAnswer {
    const operands = this.operandsOf(node)
    if (
      !operands.every(
        (operand) =>
          operand === null ||
          (operand.kind === 'constant' && operand.value.kind !== 'not-computed'),
      )
    )
      return { kind: 'not-computed', reason: this.uncomputedReason(operands) }
    return this.engine(node)
  }

  private operandsOf(node: Simplified): readonly (Simplified | null)[] {
    switch (node.kind) {
      case 'call':
      case 'array':
      case 'row':
      case 'minmax':
      case 'coalesce':
      case 'xml':
        return node.operands
      case 'scalar-array-op':
      case 'distinct':
      case 'nullif':
        return node.operands
      case 'subscript':
        return [...node.upper, ...node.lower, node.operand]
      case 'field':
      case 'array-coerce':
        return [node.operand]
      default:
        return []
    }
  }

  // Reads a COLLATE on the node as standing where the bound tree has it.
  inPlace(node: IrNode): IrNode {
    this.collateInPlace.add(node)
    return node
  }

  // The operand of a node that is no coercion of the parser's or a RelabelType, which the pass
  // collapses whichever side of it a COLLATE stands: in place where the node itself is.
  private passThrough(node: IrNode, operand: IrNode): IrNode {
    return this.collateInPlace.has(node) ? this.inPlace(operand) : operand
  }

  // The operand of a coercion to the type: a COLLATE topmost above it is dropped where the type
  // has no collation.
  private coerced(operand: IrNode, type: string | null): IrNode {
    const count = topCollates(operand)
    if (count > 0 && collatable(type) === false) this.collatesDropped.set(operand, count)
    return operand
  }

  // A column of a domain type read as it is.
  asWritten(node: IrNode): IrNode {
    if (node.kind === 'input' && node.nominalType !== undefined) this.domainAsIs.add(node)
    return node
  }

  // An argument the parser coerces to the parameter's type: a column of a domain type read as its
  // base type is relabelled to it.
  private argument(node: IrNode, parameter: string | undefined): IrNode {
    if (node.kind !== 'input' || node.nominalType === undefined || parameter === undefined)
      return node
    const domain = domainElementDefinition(node.nominalType)
    if (domain && domain.base === parameter) this.domainAsBase.set(node, parameter)
    return node
  }

  // The node, then the nodes of the parse tree the bound tree leaves out above it.
  simplify(node: IrNode): Simplified {
    const all = 'omitted' in node ? (node.omitted ?? []) : []
    const omitted = all.slice(0, all.length - (this.collatesDropped.get(node) ?? 0))
    if (omitted.some((above) => above.form === 'collate') && !this.collateInPlace.has(node))
      return this.unknown(irType(node), 'binder-form', 'a COLLATE under a coercion', [node])
    // A column of a domain type cast to its base type is the column relabelled.
    if (node.kind === 'input' && omitted[0]?.form === 'relabel') this.asWritten(node)
    return omitted.reduce(
      (result, above) => this.omittedNode(above, result, node),
      this.simplifyNode(node),
    )
  }

  // A CollateExpr and a RelabelType become a RelabelType or nothing, and a CoerceToDomain to a
  // domain without constraints a RelabelType, as the pass applies them.
  private omittedNode(above: OmittedNode, operand: Simplified, node: IrNode): Simplified {
    switch (above.form) {
      case 'collate':
        return this.applyRelabel(operand, operand.type, operand.facts.typmod, above.collation, [
          node,
        ])
      case 'relabel':
        // The bound node has the type the RelabelType keeps, a domain value's base type.
        return this.applyRelabel(operand, irType(node), above.typmod, above.collation, [node])
      case 'domain':
        // A CoerceToDomain has modifier -1, and the collation parse analysis gives it.
        return this.applyRelabel(operand, above.domain, -1, fixedCollation(above.domain), [node])
      case 'unknown':
        return this.unknown(
          operand.type,
          'typmod-or-collation',
          'whether the parser built a node above this one',
          [node],
        )
    }
  }

  private simplifyNode(node: IrNode): Simplified {
    switch (node.kind) {
      case 'eval-scalar':
        return withOrigins(this.simplify(this.inPlace(node.expression)), [node])
      case 'check':
        return withOrigins(this.simplify(node.expression), [node])
      case 'certain':
        return this.certain(node)
      case 'uncertain':
        return this.unknown(irType(node), 'unbound', 'the binder left this node unbound', [node])
      case 'input':
        return this.input(node)
      case 'input-null-test':
        // Bound only for a column known not to be a composite, so the test reads it as a scalar.
        return this.nullTest(node, node.negated, false, () => ({
          kind: 'var',
          type: null,
          name: node.name,
          origins: [],
          facts: unknownFacts,
        }))
      case 'call':
        return this.call(node)
      case 'boolean-logic':
      case 'eval-boolean-logic':
        if (node.operation === 'not') return this.not(node, node.operands[0]!)
        return this.andOr(
          node.operation,
          node.operands.map((operand): Source => ({ kind: 'ir', node: operand })),
          [node],
        )
      case 'case':
        return this.caseExpression(node)
      case 'eval-case':
        return this.caseBranches(
          node,
          null,
          node.branches.map((branch) => ({
            condition: () => this.simplify(branch.when),
            result: branch.then,
          })),
          node.otherwise,
          bool,
        )
      case 'eval-test':
        return this.booleanTest(node, node.test, node.negated, node.operand)
      case 'null-test':
        return this.nullTest(
          node,
          node.negated,
          node.datum ? false : isRowType(irType(node.operand)),
          () => this.simplify(this.inPlace(this.asWritten(node.operand))),
        )
      case 'coalesce':
        return this.coalesce(node)
      case 'distinct':
        return this.distinct(node)
      case 'nullif':
        return this.nullif(node)
      case 'array-quantifier':
        return this.scalarArrayOp(
          node.comparison,
          node.any,
          () => this.simplify(node.operands[0]),
          () => this.simplify(node.operands[1]),
          [node],
        )
      case 'membership':
        return this.membership(node)
      case 'minmax':
        return this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({
            kind: 'minmax',
            type: node.type,
            operation: node.operation,
            operands,
            origins: [node],
            facts: {
              typmod: sharedTypmod(node.type, operands),
              collation: fixedCollation(node.type),
            },
          }),
          node.type,
          [node],
        )
      case 'array-constructor': {
        const sharedType = node.multidimensional
          ? node.type
          : node.type.startsWith('array:')
            ? node.type.slice('array:'.length)
            : null
        return this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({
            kind: 'array',
            type: node.type,
            operands,
            origins: [node],
            facts: {
              typmod: sharedType === null ? null : sharedTypmod(sharedType, operands),
              collation: fixedCollation(node.type),
            },
          }),
          node.type,
          [node],
        )
      }
      case 'composite-constructor':
        if (node.physical || node.wholeRow)
          return this.unknown(node.type, 'binder-form', 'a row constructor over stored fields', [
            node,
          ])
        return this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({
            kind: 'row',
            type: node.type,
            operands,
            origins: [node],
            facts: plainFacts,
          }),
          node.type,
          [node],
        )
      case 'array-subscript':
        return this.subscript(node)
      case 'composite-field':
        return this.field(node)
      case 'row-compare':
        return this.rowCompare(node)
      case 'xml-constructor':
        if (node.operation !== 'concat')
          return this.unknown(node.type, 'unported-node', `xml ${node.operation}`, [node])
        return {
          kind: 'xml',
          type: node.type,
          operands: node.operands.map((operand) => this.simplify(operand)),
          origins: [node],
          facts: plainFacts,
        }
      case 'domain-cast':
        return this.domain(node)
      case 'array-coerce':
        return this.arrayCoerce(node)
      case 'array-io-coerce':
        return this.arrayIoCoerce(node)
      case 'array-domain-coerce':
        return this.arrayDomainCoerce(node)
      case 'sublink':
        return this.sublink(node)
      case 'io-to-text':
        return this.coerceViaIo(node, node.operand, node.output, 'pg_catalog.text')
      case 'text-to-integer':
      case 'text-to-numeric':
      case 'text-to-boolean':
        if (node.literal) return this.literalCoercion(node)
        return this.coerceViaIo(
          node,
          node.operand,
          builtinTypeIO(irType(node.operand) ?? '')?.output ?? null,
          node.type,
        )
      case 'text-to-composite':
      case 'text-to-range':
      case 'text-to-multirange':
      case 'text-to-vector':
      case 'text-to-enum':
        if (node.literal) return this.literalCoercion(node)
        return this.unknown(node.type, 'unported-node', node.kind, [node])
      case 'text-to-float':
      case 'text-to-bytea':
      case 'text-to-bit':
      case 'text-to-date':
      case 'text-to-timestamp':
      case 'text-to-timestamptz':
        if (node.parsed === 'constant') return this.literalCoercion(node)
        if (node.parsed === 'coerce-via-io')
          return this.coerceViaIo(
            node,
            node.operand,
            builtinTypeIO(parsedType(node.operand) ?? '')?.output ?? null,
            node.type,
          )
        return this.unknown(node.type, 'unported-node', node.kind, [node])
      case 'array-text-literal':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
          facts: { typmod: -1, collation: typeCollation(node.type) },
        }
      case 'interval-literal':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
          facts: { typmod: node.modifier, collation: noCollation },
        }
      default:
        return this.unknown(irType(node), 'unported-node', node.kind, [node])
    }
  }

  // A column's Var. A column of a domain type has the domain's type: read as it is, or as its
  // base type through the RelabelType the parser adds, which has no modifier and the column's
  // collation; anywhere else its node is not told.
  private input(node: Extract<EvalExpression, { kind: 'input' }>): Simplified {
    if (this.params.has(node.name))
      return {
        kind: 'param',
        type: node.type,
        name: node.name,
        origins: [node],
        facts: { typmod: null, collation: fixedCollation(node.type) },
      }
    const type = node.nominalType ?? node.type
    const facts: NodeFacts = node.facts ?? { typmod: null, collation: fixedCollation(type) }
    const variable: Simplified = { kind: 'var', type, name: node.name, origins: [node], facts }
    if (node.nominalType === undefined || this.domainAsIs.has(node)) return variable
    const base = this.domainAsBase.get(node)
    if (base === undefined)
      return this.unknown(
        node.type,
        'binder-form',
        'a column of a domain type read as its base type',
        [node],
      )
    return {
      kind: 'relabel',
      type: base,
      operand: { ...variable, origins: [] },
      origins: [node],
      facts: { typmod: -1, collation: bubbledCollation(base, [variable]) },
    }
  }

  private certain(node: Extract<IrNode, { kind: 'certain' }>): Simplified {
    const expression = node.expression
    if (!literalKinds.has(expression.kind))
      return this.unknown(expression.type, 'binder-form', `a bound ${expression.kind}`, [node])
    const untyped = 'untyped' in node && node.untyped === true
    return {
      kind: 'constant',
      type: irType(node),
      value: { kind: 'literal', literal: node, isNull: literalNullness(expression) },
      origins: [node],
      // A literal's Const has its type's collation, an untyped one none.
      facts: { typmod: -1, collation: untyped ? noCollation : typeCollation(expression.type) },
    }
  }

  // A cast of an untyped literal, which the parser turns into a constant of the target type with
  // no modifier and the type's collation.
  private literalCoercion(node: EvalExpression & { operand: EvalExpression }): Simplified {
    const operand = node.operand
    const isNull =
      operand.kind === 'certain' && 'value' in operand.expression
        ? operand.expression.value === null
        : null
    const type = irType(node)
    return {
      kind: 'constant',
      type,
      value: { kind: 'literal', literal: node, isNull },
      origins: [node],
      facts: { typmod: -1, collation: typeCollation(type) },
    }
  }

  // exprTypmod and exprCollation of a bound call: those parse analysis recorded on it, or for a
  // call in cast form the modifier its constant int4 second argument gives, and the collation its
  // arguments give.
  private callFacts(
    node: Extract<EvalExpression, { kind: 'call' }>,
    type: string,
    operands: readonly Simplified[],
  ): NodeFacts {
    if (node.facts) return node.facts
    const castForm = node.call.kind === 'cast' || node.parsed?.form === 'length'
    let typmod: number | null = -1
    if (castForm && operands.length >= 2 && operands.length <= 3) {
      const second = operands[1]!
      if (second.kind === 'unknown') typmod = null
      else if (second.kind === 'constant' && second.type === int4) {
        const known = constantKnown(second)
        typmod = known === null ? null : known.isNull ? -1 : constantInteger(second)
      }
    }
    return { typmod, collation: bubbledCollation(type, operands) }
  }

  // A call of a builtin function or operator, as PostgreSQL simplifies one: the arguments first,
  // then execution, then the function's planner support, then expansion of a SQL body.
  private call(node: Extract<EvalExpression, { kind: 'call' }>): Simplified {
    const call = node.call
    if (node.inputConversion)
      return this.unknown(
        call.type,
        'binder-form',
        'a call reading its input through a conversion',
        [node],
      )
    if (call.signature === null) return this.relabel(node, node.operands[0]!)
    if (node.parsed?.form === 'none')
      return withOrigins(this.simplify(this.passThrough(node, node.operands[0]!)), [node])
    if (node.parsed?.form === 'unknown' || node.parsed?.form === 'coerce-via-io')
      return this.unknown(call.type, 'typmod-or-collation', 'whether the parser built this call', [
        node,
      ])
    const signature = call.signature
    let parameters: readonly string[] = []
    try {
      parameters = builtinMetadata(signature).args
    } catch {
      parameters = []
    }
    return this.routineCall(
      call,
      signature,
      () =>
        node.operands.map((operand, index) => {
          const argument = this.argument(operand, parameters[index])
          return this.simplify(
            node.parsed === undefined && this.readsAsWritten(signature, index, operand)
              ? this.inPlace(argument)
              : call.kind === 'cast'
                ? this.coerced(argument, call.type)
                : argument,
          )
        }),
      [node],
      (operands) => this.callFacts(node, call.type, operands),
    )
  }

  // Whether the call reads an argument as the parser built it, so that a COLLATE on it stands
  // where the bound tree has it: the parameter has the argument's type, and the function is not
  // one a cast between those types names, which the parser would have built from a cast written
  // around the COLLATE.
  private readsAsWritten(signature: string, index: number, operand: IrNode): boolean {
    let metadata
    try {
      metadata = builtinMetadata(signature)
    } catch {
      return false
    }
    const parameter = metadata.args[index]
    const type = irType(operand)
    if (parameter === undefined || type === null || parameter !== type) return false
    return (
      metadata.kind === 'operator' ||
      builtinCast(type, metadata.result)?.implementation !== signature
    )
  }

  // A function or operator call once its arguments are known: execution, planner support and
  // SQL-body expansion in that order, then the boolean equality rewrite for an operator.
  private routineCall(
    call: SqlCallableExpression,
    signature: string,
    operands: () => readonly Simplified[],
    origins: Origins,
    factsOf: (operands: readonly Simplified[]) => NodeFacts,
  ): Simplified {
    const type = call.type
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(type, 'catalog-fact', `no builtin ${signature}`, origins)
    const args = operands()
    const facts = factsOf(args)
    const build = (built: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { ...call, signature } as SqlCallableExpression & { readonly signature: string },
      operands: built,
      origins,
      facts: factsOf(built),
    })
    const outcome = this.simplifyFunction(routine, args, type, facts, true, build, origins)
    if (outcome.kind === 'replaced') return outcome.node
    if (outcome.kind === 'undecided')
      return this.unknown(type, outcome.reason, outcome.detail, origins)
    if (call.kind === 'operator' && (signature === booleanEqual || signature === booleanNotEqual)) {
      const equality = this.booleanEquality(signature === booleanEqual, args, origins)
      if (equality) return equality
    }
    return build(args)
  }

  // simplify_function: execution first; then, where a non-constant result is allowed, the planner
  // support function, whose result is taken as already simplified; then expansion of a SQL body.
  // `facts` are the modifier and collation the call's constant would have.
  private simplifyFunction(
    routine: Routine,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    allowNonConst: boolean,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    const evaluated = this.evaluateFunction(routine.metadata, operands, type, facts, build, origins)
    if (evaluated.kind !== 'kept' || !allowNonConst) return evaluated
    const identity = routine.identity
    const support = this.facts.support(identity)
    if (support === undefined)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `planner support of ${identity}` }
    if (support !== null) {
      const port = simplifyingSupport.get(support)
      if (port) {
        const supported = this.support(port, operands, origins)
        if (supported.kind !== 'kept') return supported
      } else if (!otherSupport.has(support))
        return { kind: 'undecided', reason: 'support-function', detail: support }
    }
    if (builtinSqlFunction(identity))
      return { kind: 'undecided', reason: 'sql-function-inlining', detail: identity }
    return evaluated
  }

  // A strict function with a NULL constant argument is never called, whatever its volatility and
  // its other arguments; otherwise only an immutable one over constants alone is executed.
  private evaluateFunction(
    metadata: FunctionMetadata,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    if (metadata.returnsSet || metadata.result === 'pg_catalog.record') return { kind: 'kept' }
    const nullArgument = this.anyNullConstant(operands)
    const nonConstant = this.anyNonConstant(operands)
    if (metadata.strict && nullArgument === 'yes')
      return { kind: 'replaced', node: this.made(type, true, null, origins, facts) }
    const executes: Three =
      nonConstant === 'yes'
        ? 'no'
        : nonConstant === 'maybe'
          ? 'maybe'
          : metadata.volatility === 'i'
            ? 'yes'
            : 'no'
    if (metadata.strict && nullArgument === 'maybe') {
      // Either branch gives a constant only when the call would otherwise be executed.
      if (executes === 'yes')
        return { kind: 'replaced', node: this.evaluate(build(operands), type, facts, origins) }
      return {
        kind: 'undecided',
        reason: this.undecidedReason(operands),
        detail: 'whether a strict call has a NULL constant argument',
      }
    }
    if (executes === 'maybe')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether every argument is a constant',
      }
    if (executes === 'yes')
      return { kind: 'replaced', node: this.evaluate(build(operands), type, facts, origins) }
    return { kind: 'kept' }
  }

  private undecidedReason(operands: readonly Simplified[]): UnknownReason {
    return operands.some((operand) => operand.kind === 'unknown')
      ? 'undecided-child'
      : 'constant-value'
  }

  private anyNullConstant(operands: readonly (Simplified | null)[]): Three {
    let result: Three = 'no'
    for (const operand of operands) {
      if (operand === null) continue
      if (operand.kind === 'unknown') result = 'maybe'
      else if (operand.kind === 'constant') {
        const known = constantKnown(operand)
        if (known === null) result = 'maybe'
        else if (known.isNull) return 'yes'
      }
    }
    return result
  }

  private anyNonConstant(operands: readonly (Simplified | null)[]): Three {
    let result: Three = 'no'
    for (const operand of operands) {
      if (operand === null || operand.kind === 'constant') continue
      if (operand.kind === 'unknown') result = 'maybe'
      else return 'yes'
    }
    return result
  }

  // A planner support function's answer to a request to simplify the call.
  private support(
    [port, order]: readonly [SupportPort, 'range-first' | 'range-last'],
    operands: readonly Simplified[],
    origins: Origins,
  ): CallOutcome {
    if (port === 'range') {
      const [range, element] =
        order === 'range-first' ? [operands[0]!, operands[1]!] : [operands[1]!, operands[0]!]
      return this.rangeSupport(range, element, origins)
    }
    return this.lengthSupport(port, operands, origins)
  }

  // A length coercion whose new modifier, a constant, cannot change the value is the source
  // relabelled to that modifier.
  private lengthSupport(
    port: Exclude<SupportPort, 'range'>,
    operands: readonly Simplified[],
    origins: Origins,
  ): CallOutcome {
    const [source, modifier] = operands as [Simplified, Simplified]
    if (modifier.kind === 'unknown')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether a length coercion has a constant modifier',
      }
    if (modifier.kind !== 'constant') return { kind: 'kept' }
    const known = constantKnown(modifier)
    if (known === null)
      return {
        kind: 'undecided',
        reason: 'constant-value',
        detail: 'the modifier of a length coercion',
      }
    if (known.isNull) return { kind: 'kept' }
    const target = constantInteger(modifier)
    if (target === null)
      return {
        kind: 'undecided',
        reason: 'constant-value',
        detail: 'the modifier of a length coercion',
      }
    const old = source.facts.typmod
    const noop = lengthNoop(port, old, target)
    if (noop === null)
      return {
        kind: 'undecided',
        reason: source.kind === 'unknown' ? 'undecided-child' : 'typmod-or-collation',
        detail: 'the modifier of a length coercion source',
      }
    if (!noop) return { kind: 'kept' }
    return {
      kind: 'replaced',
      node: this.applyRelabel(source, source.type, target, source.facts.collation, origins),
    }
  }

  // An element tested against a constant range: no element of an empty range, every element of
  // one unbounded both ways, otherwise a comparison with each finite bound by the operators of the
  // range's B-tree family, both only for an element that is not volatile and cheap.
  private rangeSupport(range: Simplified, element: Simplified, origins: Origins): CallOutcome {
    if (range.kind === 'unknown')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether a range is a constant',
      }
    if (range.kind !== 'constant') return { kind: 'kept' }
    const known = constantKnown(range)
    if (known === null)
      return { kind: 'undecided', reason: 'constant-value', detail: 'a constant range' }
    if (known.isNull) return { kind: 'kept' }
    const metadata = range.type === null ? null : builtinRangeType(range.type)
    if (metadata === null)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `the range type ${range.type}` }
    const elementType = metadata.subtype
    const ask = (name: string, type: string): EngineAnswer =>
      this.read({
        kind: 'call',
        type,
        call: {
          kind: 'function',
          signature: `function:${JSON.stringify(['pg_catalog', name])}(pg_catalog.anyrange)`,
          type,
        } as SqlCallableExpression & { readonly signature: string },
        operands: [range],
        origins: [],
        facts: plainFacts,
      })
    const truth = (name: string): boolean | null => {
      const answer = ask(name, bool)
      return answer.kind === 'value' ? answer.value.truth : null
    }
    const undecided: CallOutcome = {
      kind: 'undecided',
      reason: 'constant-value',
      detail: 'the bounds of a constant range',
    }
    const empty = truth('isempty')
    if (empty === null) return undecided
    if (empty) return { kind: 'replaced', node: this.made(bool, false, false, origins) }
    const lowerInfinite = truth('lower_inf')
    const upperInfinite = truth('upper_inf')
    if (lowerInfinite === null || upperInfinite === null) return undecided
    if (lowerInfinite && upperInfinite)
      return { kind: 'replaced', node: this.made(bool, false, true, origins) }
    if (!lowerInfinite && !upperInfinite) {
      const volatile = containsFunctions(element, new Set(['v']))
      if (volatile === 'yes') return { kind: 'kept' }
      const sublink = [...simplifiedNodes(element)].some((node) => node.kind === 'sublink')
      if (sublink) return { kind: 'kept' }
      const cost = operatorCost(element)
      if (volatile === 'maybe' || cost === null)
        return {
          kind: 'undecided',
          reason: 'undecided-child',
          detail: 'whether a range element is volatile or costly',
        }
      // Over ten operators' cost, the element is costly unless the session costs operators at 0.
      if (cost > 10)
        return {
          kind: 'undecided',
          reason: 'planner-setting',
          detail: 'whether a range element is costly',
        }
    }
    const bound = (lower: boolean): Simplified | CallOutcome => {
      const inclusive = truth(lower ? 'lower_inc' : 'upper_inc')
      if (inclusive === null) return undecided
      const strategy = lower ? (inclusive ? 4 : 5) : inclusive ? 2 : 1
      const operator = rangeBoundOperator(metadata.comparator, elementType, strategy)
      if (operator === null)
        return {
          kind: 'undecided',
          reason: 'catalog-fact',
          detail: `the B-tree family of ${metadata.identity}`,
        }
      const value = ask(lower ? 'lower' : 'upper', elementType)
      if (value.kind !== 'value') return undecided
      const constant: Simplified = {
        kind: 'constant',
        type: elementType,
        value: { kind: 'computed', value: value.value },
        origins: [],
        facts: { typmod: -1, collation: typeCollation(elementType) },
      }
      return {
        kind: 'call',
        type: bool,
        call: { kind: 'operator', signature: operator, type: bool } as SqlCallableExpression & {
          readonly signature: string
        },
        operands: [element, constant],
        origins,
        facts: plainFacts,
      }
    }
    const parts: Simplified[] = []
    if (!lowerInfinite) {
      const lower = bound(true)
      if (!('origins' in lower)) return lower
      parts.push(lower)
    }
    if (!upperInfinite) {
      const upper = bound(false)
      if (!('origins' in upper)) return upper
      parts.push(upper)
    }
    if (parts.length === 1) return { kind: 'replaced', node: parts[0]! }
    return {
      kind: 'replaced',
      node: {
        kind: 'bool',
        type: bool,
        operation: 'and',
        operands: parts,
        origins,
        facts: plainFacts,
      },
    }
  }

  // A node PostgreSQL executes whenever every argument is a constant, with no volatility check.
  // Its constant has the node's own modifier and collation.
  private generic(
    operands: readonly Simplified[],
    build: (operands: readonly Simplified[]) => Simplified,
    type: string | null,
    origins: Origins,
    others: readonly (Simplified | null)[] = [],
  ): Simplified {
    const all = this.anyNonConstant([...operands, ...others])
    const built = build(operands)
    if (all === 'yes') return built
    if (all === 'maybe')
      return this.unknown(type, 'undecided-child', 'whether every argument is a constant', origins)
    return this.evaluate(built, type, built.facts, origins)
  }

  // x = true is x, x = false is NOT x, and the reverse for <>. Reached only when the call did not
  // fold, so a constant side is never NULL.
  private booleanEquality(
    equal: boolean,
    operands: readonly Simplified[],
    origins: Origins,
  ): Simplified | null {
    const [left, right] = operands as [Simplified, Simplified]
    for (const [constant, other] of [
      [left, right],
      [right, left],
    ] as const) {
      if (constant.kind === 'unknown')
        return this.unknown(
          bool,
          'undecided-child',
          'whether a side of a boolean equality is a constant',
          origins,
        )
      if (constant.kind !== 'constant') continue
      const known = constantKnown(constant)
      if (known === null || known.truth === null)
        return this.unknown(
          bool,
          'constant-value',
          'the constant side of a boolean equality',
          origins,
        )
      return known.truth === equal ? withOrigins(other, origins) : this.negate(other, origins)
    }
    return null
  }

  // NOT is pushed into its argument where the result means the same: a constant flips, an
  // operator or array comparison takes its negator, AND and OR swap with their arguments negated,
  // a double NOT cancels, and scalar NULL and boolean tests flip.
  private not(node: IrNode, operand: IrNode): Simplified {
    return this.negate(this.simplify(operand), [node])
  }

  private negate(node: Simplified, origins: Origins): Simplified {
    const all = [...origins, ...node.origins]
    switch (node.kind) {
      case 'constant': {
        const known = constantKnown(node)
        if (known === null)
          return this.pending(bool, this.uncomputedReason([node]), all, plainFacts)
        if (known.isNull) return this.made(bool, true, null, all)
        return this.made(bool, false, !known.truth, all)
      }
      case 'call': {
        if (node.call.kind !== 'operator') break
        const negator = negatorOf(node.call.signature)
        if (negator === undefined)
          return this.unknown(bool, 'catalog-fact', `negator of ${node.call.signature}`, all)
        if (negator === null) break
        return { ...node, call: { ...node.call, signature: negator }, origins: all }
      }
      case 'scalar-array-op': {
        const negator = negatorOf(node.comparison.signature)
        if (negator === undefined)
          return this.unknown(bool, 'catalog-fact', `negator of ${node.comparison.signature}`, all)
        if (negator === null) break
        return {
          ...node,
          comparison: { ...node.comparison, signature: negator },
          any: !node.any,
          origins: all,
        }
      }
      case 'bool':
        if (node.operation === 'not') return withOrigins(node.operands[0]!, origins)
        return {
          kind: 'bool',
          type: bool,
          operation: node.operation === 'and' ? 'or' : 'and',
          operands: node.operands.map((operand) => this.negate(operand, [])),
          origins: all,
          facts: plainFacts,
        }
      case 'null-test':
        if (node.row === null)
          return this.unknown(bool, 'catalog-fact', 'whether a NULL test reads a row', all)
        if (node.row) break
        return { ...node, negated: !node.negated, origins: all }
      case 'boolean-test':
        return { ...node, negated: !node.negated, origins: all }
      case 'unknown':
        return this.unknown(bool, 'undecided-child', 'the negated node', all)
    }
    return {
      kind: 'bool',
      type: bool,
      operation: 'not',
      operands: [node],
      origins: origins,
      facts: plainFacts,
    }
  }

  // The arguments of a bound clause of the given kind, seen through the wrappers that are no node
  // of PostgreSQL's, with the bound nodes passed on the way.
  private nestedClause(
    node: IrNode,
    operation: 'and' | 'or',
  ): { readonly operands: readonly IrNode[]; readonly nodes: readonly IrNode[] } | null {
    if (node.kind === 'eval-scalar' || node.kind === 'check') {
      const inner = this.nestedClause(node.expression, operation)
      return inner && { operands: inner.operands, nodes: [node, ...inner.nodes] }
    }
    if (
      (node.kind === 'boolean-logic' || node.kind === 'eval-boolean-logic') &&
      node.operation === operation
    )
      return { operands: node.operands, nodes: [node] }
    return null
  }

  // AND and OR: nested ones of the same kind are flattened in order; each argument is simplified
  // in turn; a forcing constant (TRUE for OR, FALSE for AND) ends the scan before later arguments
  // are simplified; the other constant is dropped; one NULL is kept, placed last.
  private andOr(operation: 'and' | 'or', sources: readonly Source[], origins: Origins): Simplified {
    const forcing = operation === 'or'
    const queue: Source[] = [...sources]
    const kept: Simplified[] = []
    const all: IrNode[] = [...origins]
    let haveNull = false
    let undecided: Simplified | null = null
    while (queue.length > 0) {
      const source = queue.shift()!
      if (source.kind === 'ir') {
        const nested = this.nestedClause(source.node, operation)
        if (nested) {
          all.push(...nested.nodes)
          queue.unshift(...nested.operands.map((node): Source => ({ kind: 'ir', node })))
          continue
        }
      }
      // An argument that simplifies to the same kind of clause is spliced in and the pass runs
      // over its arguments again. Each is the pass's own output, which it leaves as it is: every
      // decision reads the node's own fields, the catalog facts of the functions it names and
      // which children are constants, and a negated operator's function has the facts of the
      // function it replaced.
      const argument = source.kind === 'ir' ? this.simplify(source.node) : source.node
      if (argument.kind === 'bool' && argument.operation === operation) {
        all.push(...argument.origins)
        queue.unshift(...argument.operands.map((node): Source => ({ kind: 'done', node })))
        continue
      }
      if (argument.kind === 'unknown') {
        undecided ??= argument
        kept.push(argument)
        continue
      }
      if (argument.kind === 'constant') {
        const known = constantKnown(argument)
        if (known === null) {
          undecided ??= argument
          kept.push(argument)
          continue
        }
        if (known.isNull) {
          haveNull = true
          continue
        }
        // Whatever an undecided earlier argument turns out to be, the result is this constant.
        if (known.truth === forcing)
          return this.made(bool, false, forcing, [...all, ...argument.origins])
        continue
      }
      kept.push(argument)
    }
    if (undecided)
      return this.unknown(
        bool,
        undecided.kind === 'unknown' ? 'undecided-child' : 'constant-value',
        `an ${operation.toUpperCase()} argument`,
        all,
      )
    if (haveNull) kept.push(this.made(bool, true, null, []))
    if (kept.length === 0) return this.made(bool, false, !forcing, all)
    if (kept.length === 1) return withOrigins(kept[0]!, all)
    return { kind: 'bool', type: bool, operation, operands: kept, origins: all, facts: plainFacts }
  }

  private caseExpression(node: Extract<EvalExpression, { kind: 'case' }>): Simplified {
    const scrutinee = node.scrutinee
    if (scrutinee?.binding !== undefined)
      return this.unknown(
        node.type,
        'binder-form',
        'a CASE whose test value is read through a named binding',
        [node],
      )
    if (scrutinee && node.branches.some((branch) => !branch.equality))
      return this.unknown(node.type, 'binder-form', 'a simple CASE without its equality', [node])
    // The parser keeps the test value as written and coerces the placeholder to the equality's
    // input in each WHEN. The bound tree applies a binary-compatible coercion to the test value
    // instead, which is moved into each WHEN here; any other coercion is not told.
    const written = scrutinee?.expression
    const coercion =
      written?.kind === 'call' &&
      written.call.signature === null &&
      written.parsed === undefined &&
      (written.omitted ?? []).length === 0
        ? { node: written, operand: written.operands[0]!, type: written.call.type }
        : null
    const compared = coercion ? coercion.type : written === undefined ? null : irType(written)
    if (
      scrutinee &&
      node.branches.some((branch) => {
        const signature = branch.equality!.signature
        if (signature === null) return false
        try {
          return builtinMetadata(signature).args[0] !== compared
        } catch {
          return true
        }
      })
    )
      return this.unknown(
        node.type,
        'binder-form',
        'a simple CASE whose test value the parser coerces',
        [node],
      )
    const placeholder = (value: Simplified): Simplified =>
      coercion
        ? this.applyRelabel(value, coercion.type, -1, bubbledCollation(coercion.type, [value]), [
            coercion.node,
          ])
        : value
    return this.caseBranches(
      node,
      coercion ? coercion.operand : (written ?? null),
      node.branches.map((branch) => ({
        condition: () =>
          scrutinee
            ? this.caseEquality(branch.equality!, branch.when, [branch.when], placeholder)
            : this.simplify(branch.when),
        result: branch.then,
      })),
      node.otherwise,
      node.type,
    )
  }

  // The parser compares a simple CASE's test value through a placeholder, which the pass replaces
  // with the test value when that is a constant; the placeholder has the test value's modifier
  // and collation.
  private caseTest: Simplified | null = null

  private caseEquality(
    equality: SqlCallableExpression,
    when: IrNode,
    origins: Origins,
    coerce: (placeholder: Simplified) => Simplified,
  ): Simplified {
    if (equality.signature === null)
      return this.unknown(bool, 'binder-form', 'a CASE equality that is a cast', origins)
    const placeholder: Simplified = this.caseValue ??
      this.caseTest ?? { kind: 'case-test', type: null, origins: [], facts: unknownFacts }
    return this.routineCall(
      equality,
      equality.signature,
      () => [coerce(placeholder), this.simplify(when)],
      origins,
      (operands) => ({ typmod: -1, collation: bubbledCollation(equality.type, operands) }),
    )
  }

  // CASE: a WHEN that is a FALSE or NULL constant is dropped without simplifying its result; the
  // first TRUE constant makes its result the default and ends the scan, so later WHENs and the
  // ELSE are never simplified; with no WHEN left, the CASE is its default.
  private caseBranches(
    node: IrNode,
    argument: IrNode | null,
    branches: readonly { readonly condition: () => Simplified; readonly result: IrNode }[],
    otherwise: IrNode,
    type: string | null,
  ): Simplified {
    const saved = this.caseValue
    const savedTest = this.caseTest
    let arg: Simplified | null = null
    this.caseTest = null
    if (argument !== null) {
      const simplified = this.simplify(argument)
      if (simplified.kind === 'unknown')
        return this.unknown(type, 'undecided-child', 'whether the CASE test value is a constant', [
          node,
        ])
      if (simplified.kind === 'constant') this.caseValue = simplified
      else {
        this.caseValue = null
        arg = simplified
        this.caseTest = {
          kind: 'case-test',
          type: simplified.type,
          origins: [],
          facts: simplified.facts,
        }
      }
    } else this.caseValue = null
    try {
      const kept: { condition: Simplified; result: Simplified }[] = []
      let defaultResult: Simplified | null = null
      for (const branch of branches) {
        const condition = branch.condition()
        if (condition.kind === 'unknown')
          return this.unknown(type, 'undecided-child', 'whether a WHEN is a constant', [node])
        if (condition.kind === 'constant') {
          const known = constantKnown(condition)
          if (known === null)
            return this.unknown(type, 'constant-value', 'the value of a constant WHEN', [node])
          if (known.isNull || !known.truth) continue
          defaultResult = this.simplify(branch.result)
          break
        }
        kept.push({ condition, result: this.simplify(branch.result) })
      }
      defaultResult ??= this.simplify(otherwise)
      if (kept.length === 0) return withOrigins(defaultResult, [node])
      return {
        kind: 'case',
        type,
        arg,
        branches: kept,
        otherwise: defaultResult,
        origins: [node],
        facts: {
          typmod: sharedTypmod(type, [defaultResult, ...kept.map((branch) => branch.result)]),
          collation: fixedCollation(type),
        },
      }
    } finally {
      this.caseValue = saved
      this.caseTest = savedTest
    }
  }

  // COALESCE: NULL constants are dropped; a non-NULL constant is the result when nothing precedes
  // it, and otherwise the last argument, the rest never simplified.
  private coalesce(node: Extract<EvalExpression, { kind: 'coalesce' }>): Simplified {
    const kept: Simplified[] = []
    for (const operand of node.operands) {
      const argument = this.simplify(operand)
      if (argument.kind === 'unknown')
        return this.unknown(
          node.type,
          'undecided-child',
          'whether a COALESCE argument is a constant',
          [node],
        )
      if (argument.kind === 'constant') {
        const known = constantKnown(argument)
        if (known === null)
          return this.unknown(node.type, 'constant-value', 'whether a COALESCE constant is NULL', [
            node,
          ])
        if (known.isNull) continue
        if (kept.length === 0) return withOrigins(argument, [node])
        kept.push(argument)
        break
      }
      kept.push(argument)
    }
    const collation = fixedCollation(node.type)
    if (kept.length === 0)
      return this.made(node.type, true, null, [node], { typmod: -1, collation })
    return {
      kind: 'coalesce',
      type: node.type,
      operands: kept,
      origins: [node],
      facts: { typmod: sharedTypmod(node.type, kept), collation },
    }
  }

  // IS [NOT] NULL over a row constructor becomes a test per field, a constant field deciding the
  // whole test or dropping out; a scalar test of a constant is a constant.
  private nullTest(
    node: IrNode,
    negated: boolean,
    row: boolean | null,
    operand: () => Simplified,
  ): Simplified {
    const argument = operand()
    if (argument.kind === 'unknown' && row !== false)
      return this.unknown(
        bool,
        'undecided-child',
        'whether a row NULL test reads a row constructor',
        [node],
      )
    if (row === true && argument.kind === 'row') {
      const tests: Simplified[] = []
      for (const field of argument.operands) {
        if (field.kind === 'unknown')
          return this.unknown(bool, 'undecided-child', 'whether a row field is a constant', [node])
        if (field.kind === 'constant') {
          const known = constantKnown(field)
          if (known === null)
            return this.unknown(bool, 'constant-value', 'whether a row field is NULL', [node])
          if (known.isNull === negated) return this.made(bool, false, false, [node])
          continue
        }
        tests.push({
          kind: 'null-test',
          type: bool,
          negated,
          row: false,
          operand: field,
          origins: [node],
          facts: plainFacts,
        })
      }
      if (tests.length === 0) return this.made(bool, false, true, [node])
      if (tests.length === 1) return tests[0]!
      return {
        kind: 'bool',
        type: bool,
        operation: 'and',
        operands: tests,
        origins: [node],
        facts: plainFacts,
      }
    }
    if (row === null && (argument.kind === 'row' || argument.kind === 'constant'))
      return this.unknown(bool, 'catalog-fact', 'whether a NULL test reads a row', [node])
    if (row === false && argument.kind === 'unknown')
      return this.unknown(bool, 'undecided-child', 'whether a NULL test operand is a constant', [
        node,
      ])
    if (row === false && argument.kind === 'constant') {
      const known = constantKnown(argument)
      if (known === null)
        return this.pending(bool, this.uncomputedReason([argument]), [node], plainFacts)
      return this.made(bool, false, known.isNull !== negated, [node])
    }
    return {
      kind: 'null-test',
      type: bool,
      negated,
      row,
      operand: argument,
      origins: [node],
      facts: plainFacts,
    }
  }

  private booleanTest(
    node: IrNode,
    test: 'true' | 'false' | 'unknown',
    negated: boolean,
    operand: IrNode,
  ): Simplified {
    const argument = this.simplify(operand)
    if (argument.kind === 'unknown')
      return this.unknown(bool, 'undecided-child', 'whether a boolean test operand is a constant', [
        node,
      ])
    if (argument.kind === 'constant') {
      const known = constantKnown(argument)
      if (known === null)
        return this.pending(bool, this.uncomputedReason([argument]), [node], plainFacts)
      const holds =
        test === 'unknown' ? known.isNull : !known.isNull && known.truth === (test === 'true')
      return this.made(bool, false, holds !== negated, [node])
    }
    return {
      kind: 'boolean-test',
      type: bool,
      test,
      negated,
      operand: argument,
      origins: [node],
      facts: plainFacts,
    }
  }

  // The two operands of a comparison, each read as the comparison's parameter type.
  private compared(
    comparison: SqlCallableExpression,
    operands: readonly [IrNode, IrNode],
  ): readonly [Simplified, Simplified] {
    let parameters: readonly string[] = []
    try {
      if (comparison.signature !== null) parameters = builtinMetadata(comparison.signature).args
    } catch {
      parameters = []
    }
    return [
      this.simplify(this.argument(operands[0], parameters[0])),
      this.simplify(this.argument(operands[1], parameters[1])),
    ]
  }

  // IS DISTINCT FROM over constants: both NULL is false, one NULL is true, otherwise the
  // equality is executed if immutable and its result negated. IS NOT DISTINCT FROM is the parser's
  // NOT over it.
  private distinct(node: Extract<EvalExpression, { kind: 'distinct' }>): Simplified {
    if (node.negated) {
      const inner: Extract<EvalExpression, { kind: 'distinct' }> = { ...node, negated: false }
      return this.negate(this.distinctNode(node, inner), [node])
    }
    return this.distinctNode(node, node)
  }

  private distinctNode(
    origin: IrNode,
    node: Extract<EvalExpression, { kind: 'distinct' }>,
  ): Simplified {
    const origins = origin === node ? [node] : []
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'a distinct test through a cast', [origin])
    const signature = comparison.signature
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(bool, 'catalog-fact', `no builtin ${signature}`, [origin])
    const metadata = routine.metadata
    const operands = this.compared(comparison, node.operands)
    const build: Simplified = {
      kind: 'distinct',
      type: bool,
      comparison: { ...comparison, signature },
      operands,
      origins,
      facts: plainFacts,
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'yes') return build
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', [origin])
    const known = operands.map((operand) => constantKnown(operand as SimplifiedConstant))
    const immutable =
      metadata.volatility === 'i' && !metadata.returnsSet && metadata.result !== 'pg_catalog.record'
    if (known.some((value) => value === null)) {
      if (immutable) return this.pending(bool, this.uncomputedReason(operands), origins, plainFacts)
      return this.unknown(bool, 'constant-value', 'whether a distinct side is NULL', [origin])
    }
    const nulls = known.map((value) => value!.isNull)
    if (nulls.every(Boolean)) return this.made(bool, false, false, origins)
    if (nulls.some(Boolean)) return this.made(bool, false, true, origins)
    if (!immutable) return build
    const equality: Simplified = {
      kind: 'call',
      type: bool,
      call: { ...comparison, kind: 'operator', signature, type: bool },
      operands,
      origins: [],
      facts: plainFacts,
    }
    // The equality's constant has no modifier and the distinct test's collation, a boolean's.
    const result = this.evaluate(equality, bool, plainFacts, origins)
    if (result.kind !== 'constant') return result
    const value = constantKnown(result)
    if (value === null || value.isNull) return result
    return this.made(bool, false, !value.truth, origins)
  }

  // NULLIF: a NULL constant argument makes the result the first argument; over constants alone
  // an immutable equality is executed.
  private nullif(node: Extract<EvalExpression, { kind: 'nullif' }>): Simplified {
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(node.type, 'binder-form', 'a NULLIF through a cast', [node])
    const signature = comparison.signature
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(node.type, 'catalog-fact', `no builtin ${signature}`, [node])
    const metadata = routine.metadata
    const operands = this.compared(comparison, node.operands)
    let nonConstant = false
    for (const operand of operands) {
      if (operand.kind === 'unknown')
        return this.unknown(
          node.type,
          'undecided-child',
          'whether a NULLIF argument is a constant',
          [node],
        )
      if (operand.kind !== 'constant') {
        nonConstant = true
        continue
      }
      const known = constantKnown(operand)
      if (known === null)
        return this.unknown(node.type, 'constant-value', 'whether a NULLIF argument is NULL', [
          node,
        ])
      if (known.isNull) return withOrigins(operands[0], [node])
    }
    const build: Simplified = {
      kind: 'nullif',
      type: node.type,
      comparison: { ...comparison, signature },
      operands,
      origins: [node],
      facts: {
        typmod: operands[0].facts.typmod,
        collation: bubbledCollation(node.type, operands),
      },
    }
    if (!nonConstant && metadata.volatility === 'i')
      return this.evaluate(build, node.type, build.facts, [node])
    return build
  }

  // = ANY and = ALL over an array: executed when both sides are constants and the operator is
  // immutable.
  private scalarArrayOp(
    comparison: SqlCallableExpression,
    any: boolean,
    left: () => Simplified,
    right: () => Simplified,
    origins: Origins,
  ): Simplified {
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'an array comparison through a cast', origins)
    const signature = comparison.signature
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(bool, 'catalog-fact', `no builtin ${signature}`, origins)
    const metadata = routine.metadata
    const operands = [left(), right()] as const
    const build: Simplified = {
      kind: 'scalar-array-op',
      type: bool,
      comparison: { ...comparison, signature },
      any,
      operands,
      origins,
      facts: plainFacts,
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', origins)
    if (nonConstant === 'no' && metadata.volatility === 'i')
      return this.evaluate(build, bool, plainFacts, origins)
    return build
  }

  // The parser's form of IN over a list: the members without columns, when more than one, are
  // compared as one array; each other member by its own comparison; the parts joined by OR (by
  // AND for NOT IN), each part reading its own copy of the left side.
  private membership(node: Extract<EvalExpression, { kind: 'membership' }>): Simplified {
    if (node.groupComparisons)
      return this.unknown(bool, 'binder-form', 'an IN list compared under several collations', [
        node,
      ])
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'an IN list through a cast', [node])
    const signature = comparison.signature
    const memberType = irType(node.groups[0]?.[0] ?? node.subject)
    const arrayType = memberType === null ? null : `array:${memberType}`
    const parts = node.groups.map((group): Simplified | (() => Simplified) => {
      if (group.length > 1)
        return () =>
          this.scalarArrayOp(
            comparison,
            node.operation === 'or',
            () => this.simplify(node.subject),
            () =>
              this.generic(
                group.map((member) => this.simplify(member)),
                (operands) => ({
                  kind: 'array',
                  type: arrayType ?? 'array',
                  operands,
                  origins: [node],
                  facts: {
                    typmod: memberType === null ? null : sharedTypmod(memberType, operands),
                    collation: fixedCollation(arrayType),
                  },
                }),
                arrayType,
                [node],
              ),
            [node],
          )
      return () =>
        this.routineCall(
          comparison,
          signature,
          () => [this.simplify(node.subject), this.simplify(group[0]!)],
          [node],
          (operands) => ({ typmod: -1, collation: bubbledCollation(comparison.type, operands) }),
        )
    })
    const run = (part: Simplified | (() => Simplified)): Simplified =>
      typeof part === 'function' ? part() : part
    if (parts.length === 1) return run(parts[0]!)
    return this.andOr(
      node.operation,
      parts.map((part): Source => ({ kind: 'done', node: run(part) })),
      [node],
    )
  }

  private subscript(node: Extract<EvalExpression, { kind: 'array-subscript' }>): Simplified {
    // Index lists are visited before the subscripted value.
    const upper = node.upper.map((index) => (index === null ? null : this.simplify(index)))
    const lower = node.lower.map((index) => (index === null ? null : this.simplify(index)))
    const operand = this.simplify(node.operand)
    return this.generic(
      [operand],
      ([value]) => ({
        kind: 'subscript',
        type: node.type,
        operand: value!,
        upper,
        lower,
        origins: [node],
        // A subscript has the container's modifier.
        facts: { typmod: value!.facts.typmod, collation: fixedCollation(node.type) },
      }),
      node.type,
      [node],
      [...upper, ...lower],
    )
  }

  // A field of a row constructor is that field only when its type, modifier and collation match
  // the selection's, which the bound tree records only in part; a field of a constant is executed.
  private field(node: Extract<EvalExpression, { kind: 'composite-field' }>): Simplified {
    const operand = this.simplify(node.operand)
    const build: Simplified = {
      kind: 'field',
      type: node.type,
      index: node.index,
      operand,
      origins: [node],
      facts: { typmod: null, collation: fixedCollation(node.type) },
    }
    if (operand.kind === 'unknown')
      return this.unknown(node.type, 'undecided-child', 'the selected-from node', [node])
    if (operand.kind === 'row') {
      const field = operand.operands[node.index]
      if (field && field.type === node.type)
        return this.unknown(
          node.type,
          'typmod-or-collation',
          'whether a row field matches its selection',
          [node],
        )
      return build
    }
    if (operand.kind === 'constant') return this.evaluate(build, node.type, build.facts, [node])
    return build
  }

  private rowCompare(node: Extract<EvalExpression, { kind: 'row-compare' }>): Simplified {
    const left = node.pairs.map((pair) => this.simplify(pair.operands[0]))
    const right = node.pairs.map((pair) => this.simplify(pair.operands[1]))
    return { kind: 'row-compare', type: bool, left, right, origins: [node], facts: plainFacts }
  }

  // A domain cast stays a check unless the domain has no constraints, which the bound node shows
  // only when it lists one. The bound node has the base type; the parser's has the domain, and no
  // modifier.
  private domain(node: Extract<EvalExpression, { kind: 'domain-cast' }>): Simplified {
    const type = domainElementType(node, node.type as Exclude<ScalarType, DomainElementType>)
    const operand = this.simplify(node.operand)
    if (!node.notNull && node.checks.length === 0)
      return this.unknown(type, 'catalog-fact', 'whether the domain has constraints', [node])
    return {
      kind: 'coerce-domain',
      type,
      operand,
      origins: [node],
      facts: { typmod: -1, collation: fixedCollation(type) },
    }
  }

  // An array cast folds over a constant array where its element conversion, simplified with no
  // enclosing CASE value, is no domain check and calls no function that is not immutable. The
  // conversion reads each element through a placeholder with the array's modifier and no
  // collation; the cast has the conversion's modifier.
  private arrayCast(
    node: IrNode,
    type: string,
    operand: Simplified,
    element: (placeholder: Simplified) => Simplified,
    sourceElementType: string,
  ): Simplified {
    const saved = this.caseValue
    const savedTest = this.caseTest
    this.caseValue = null
    this.caseTest = null
    let converted: Simplified
    try {
      converted = element({
        kind: 'case-test',
        type: sourceElementType,
        origins: [],
        facts: { typmod: operand.facts.typmod, collation: noCollation },
      })
    } finally {
      this.caseValue = saved
      this.caseTest = savedTest
    }
    if (converted.kind === 'unknown')
      return this.unknown(type, converted.reason, converted.detail, [node])
    const build: Simplified = {
      kind: 'array-coerce',
      type,
      operand,
      element: converted,
      origins: [node],
      facts: { typmod: converted.facts.typmod, collation: bubbledCollation(type, [operand]) },
    }
    if (operand.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'whether the array is a constant', [node])
    if (operand.kind !== 'constant' || converted.kind === 'coerce-domain') return build
    const mutable = containsFunctions(converted, new Set(['s', 'v']))
    if (mutable === 'maybe')
      return this.unknown(type, 'undecided-child', 'whether an element conversion is immutable', [
        node,
      ])
    if (mutable === 'yes') return build
    return this.evaluate(build, type, build.facts, [node])
  }

  // An array cast whose element conversion is a function.
  private arrayCoerce(node: Extract<EvalExpression, { kind: 'array-coerce' }>): Simplified {
    const conversion = node.conversion
    if (conversion.signature === null || node.modifier !== -1)
      return this.unknown(
        node.type,
        'unported-node',
        'an array cast without a plain element function',
        [node],
      )
    const signature = conversion.signature
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(node.type, 'catalog-fact', `no builtin ${signature}`, [node])
    const operand = this.simplify(node.operand)
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) => {
        const facts = (operands: readonly Simplified[]): NodeFacts => ({
          typmod: -1,
          collation: bubbledCollation(node.elementType, operands),
        })
        const build = (args: readonly Simplified[]): Simplified => ({
          kind: 'call',
          type: node.elementType,
          call: { kind: 'function', signature, type: node.elementType },
          operands: args,
          origins: [node],
          facts: facts(args),
        })
        const outcome = this.simplifyFunction(
          routine,
          [placeholder],
          node.elementType,
          facts([placeholder]),
          true,
          build,
          [node],
        )
        if (outcome.kind === 'undecided')
          return this.unknown(node.type, outcome.reason, outcome.detail, [node])
        return outcome.kind === 'replaced' ? outcome.node : build([placeholder])
      },
      node.sourceElementType,
    )
  }

  // An array cast whose elements convert through their output and input functions. A cast that
  // also applies a modifier is not ported.
  private arrayIoCoerce(node: Extract<EvalExpression, { kind: 'array-io-coerce' }>): Simplified {
    if (node.modifier !== -1 || node.inputConversion || node.enum || node.sourceEnum)
      return this.unknown(
        node.type,
        'unported-node',
        'an array cast through text with a modifier',
        [node],
      )
    const operand = this.simplify(node.operand)
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) => this.ioConversion(node, placeholder, node.output, node.elementType, [node]),
      node.sourceElementType,
    )
  }

  // An array cast to an array of a domain over the source element type, which the parser converts
  // element by element with a domain check: kept where the domain has constraints, otherwise a
  // RelabelType. A placeholder with no modifier needs no other step between.
  private arrayDomainCoerce(
    node: Extract<EvalExpression, { kind: 'array-domain-coerce' }>,
  ): Simplified {
    const domain = domainElementDefinition(node.elementType)
    const conversion = node.conversion
    const element =
      conversion.kind === 'domain-cast' && (conversion.notNull || conversion.checks.length > 0)
        ? conversion.operand
        : conversion
    const omitted = 'omitted' in element ? (element.omitted ?? []) : []
    const checked = element !== conversion
    const shape =
      domain !== null &&
      domain.base === node.sourceElementType &&
      element.kind === 'input' &&
      omitted.length === (checked ? 1 : 2) &&
      omitted[0]!.form === 'unknown' &&
      (checked
        ? conversion.kind === 'domain-cast' &&
          domainElementType(conversion, domain.base) === node.elementType
        : omitted[1]!.form === 'domain' && omitted[1]!.domain === node.elementType)
    if (!shape)
      return this.unknown(
        node.type,
        'unported-node',
        'an array cast to a domain over another type',
        [node],
      )
    const operand = this.simplify(node.operand)
    if (operand.facts.typmod === null)
      return this.unknown(
        node.type,
        'typmod-or-collation',
        'the modifier of the elements an array cast converts',
        [node],
      )
    if (operand.facts.typmod !== -1)
      return this.unknown(node.type, 'unported-node', 'an array cast of elements with a modifier', [
        node,
      ])
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder): Simplified =>
        checked
          ? {
              kind: 'coerce-domain',
              type: node.elementType,
              operand: placeholder,
              origins: [node],
              facts: { typmod: -1, collation: fixedCollation(node.elementType) },
            }
          : this.applyRelabel(placeholder, node.elementType, -1, fixedCollation(node.elementType), [
              node,
            ]),
      node.sourceElementType,
    )
  }

  private sublink(node: Extract<EvalExpression, { kind: 'sublink' }>): Simplified {
    let comparison: Simplified | null = null
    if (node.combine) {
      const added = node.combine.inputs.filter((name) => !this.params.has(name))
      for (const name of added) this.params.add(name)
      try {
        comparison = this.simplify(node.combine.comparison)
      } finally {
        for (const name of added) this.params.delete(name)
      }
    }
    const result: Simplified = {
      kind: 'sublink',
      type: node.type,
      sublink: node,
      comparison,
      origins: [node],
      facts:
        node.sublink === 'expr' || node.sublink === 'array'
          ? { typmod: null, collation: fixedCollation(node.type) }
          : plainFacts,
    }
    this.sublinks.push(result)
    return result
  }

  // A cast through text over a bound operand: a COLLATE topmost on it is dropped when the target
  // has no collation.
  private coerceViaIo(
    node: IrNode,
    operandIr: IrNode,
    output: string | null,
    type: string,
  ): Simplified {
    if (output === null || (builtinTypeIO(type)?.input ?? null) === null)
      return this.unknown(
        type,
        'catalog-fact',
        'the input and output functions of a cast through text',
        [node],
      )
    return this.ioConversion(node, this.simplify(this.coerced(operandIr, type)), output, type, [
      node,
    ])
  }

  // A CoerceViaIO: the source's output function and the target's input function, each
  // simplified as a call; folded only when both fold. When only the output folds, PostgreSQL keeps
  // the cast over the folded text. It has no modifier, and the collation its operand gives.
  private ioConversion(
    node: IrNode,
    operand: Simplified,
    output: string,
    type: string,
    origins: Origins,
  ): Simplified {
    const input = builtinTypeIO(type)?.input ?? null
    const outputRoutine = routineOf(output)
    const inputRoutine = input === null ? null : routineOf(input)
    if (outputRoutine === null || inputRoutine === null)
      return this.unknown(
        type,
        'catalog-fact',
        'the input and output functions of a cast through text',
        origins,
      )
    const facts: NodeFacts = { typmod: -1, collation: bubbledCollation(type, [operand]) }
    const cstring: NodeFacts = { typmod: -1, collation: noCollation }
    // Each call is known by the cast it stands for, whose bound node names the conversion.
    const outputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type: 'pg_catalog.cstring',
      call: { kind: 'function', signature: output, type: 'pg_catalog.cstring' },
      operands: args,
      origins: [node],
      facts: cstring,
    })
    const first = this.simplifyFunction(
      outputRoutine,
      [operand],
      'pg_catalog.cstring',
      cstring,
      true,
      outputCall,
      origins,
    )
    if (first.kind === 'undecided') return this.unknown(type, first.reason, first.detail, origins)
    if (first.kind === 'kept') return { kind: 'coerce-io', type, operand, origins, facts }
    const text = first.node
    const inputArguments: Simplified[] = [
      text,
      this.made('pg_catalog.oid', false, null, []),
      this.made(int4, false, null, []),
    ]
    const inputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { kind: 'function', signature: input!, type },
      operands: args,
      origins: [node],
      facts,
    })
    const second = this.simplifyFunction(
      inputRoutine,
      inputArguments,
      type,
      facts,
      true,
      inputCall,
      origins,
    )
    if (second.kind === 'undecided')
      return this.unknown(type, second.reason, second.detail, origins)
    if (second.kind === 'replaced') return second.node
    return { kind: 'coerce-io', type, operand: text, origins, facts }
  }

  // A binary-compatible cast, as the parser recorded it: no node, a RelabelType, one CoerceViaIO
  // from the operand's own input, or one of these depending on a fact not recorded. Without the
  // record, the cast is a coercion the parser relabels with no modifier, and a cast to the
  // operand's own type cannot be told from no node, which the parser builds only to change the
  // type modifier.
  private relabel(
    node: Extract<EvalExpression, { kind: 'call' }>,
    operandIr: EvalExpression,
  ): Simplified {
    const type = node.call.type
    const parsed = node.parsed
    if (parsed?.form === 'none')
      return withOrigins(this.simplify(this.passThrough(node, operandIr)), [node])
    if (parsed?.form === 'coerce-via-io' && operandIr.kind === 'io-to-text')
      return withOrigins(this.coerceViaIo(operandIr, operandIr.operand, operandIr.output, type), [
        node,
      ])
    if (parsed !== undefined && parsed.form !== 'relabel')
      return this.unknown(type, 'typmod-or-collation', 'whether the parser built this cast', [node])
    const operand = this.simplify(
      this.asWritten(this.coerced(this.passThrough(node, operandIr), type)),
    )
    if (parsed) return this.applyRelabel(operand, type, parsed.typmod, parsed.collation, [node])
    let stripped = operand
    const origins: IrNode[] = [node]
    while (stripped.kind === 'relabel') {
      origins.push(...stripped.origins)
      stripped = stripped.operand
    }
    if (stripped.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'the relabelled node', origins)
    const facts: NodeFacts = { typmod: -1, collation: bubbledCollation(type, [operand]) }
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...origins, ...stripped.origins], facts }
    if (stripped.type === null || stripped.type === type)
      return this.unknown(type, 'typmod-or-collation', 'a cast to the type of its operand', origins)
    return { kind: 'relabel', type, operand: stripped, origins, facts }
  }

  // applyRelabelType: stacked RelabelTypes collapse to the new one; a constant takes the new type,
  // modifier and collation in place; a node whose type, modifier and collation already are the
  // new ones stands alone. A modifier or collation given as null is not known, which the decision
  // may not need.
  private applyRelabel(
    operand: Simplified,
    type: string | null,
    typmod: number | null,
    collation: CollationFact | null,
    origins: Origins,
  ): Simplified {
    let stripped = operand
    const passed: IrNode[] = [...origins]
    while (stripped.kind === 'relabel') {
      passed.push(...stripped.origins)
      stripped = stripped.operand
    }
    if (stripped.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'the relabelled node', passed)
    const facts: NodeFacts = { typmod, collation }
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...passed, ...stripped.origins], facts }
    if (type === null || stripped.type === null)
      return this.unknown(type, 'catalog-fact', 'the type a relabel gives', passed)
    const operandNode = stripped
    const relabelled = (): Simplified => ({
      kind: 'relabel',
      type,
      operand: operandNode,
      origins: passed,
      facts,
    })
    if (stripped.type !== type) return relabelled()
    const own = stripped.facts
    if (own.typmod === null || own.collation === null || typmod === null || collation === null)
      return this.unknown(
        type,
        'typmod-or-collation',
        'whether a relabel changes the type modifier or collation',
        passed,
      )
    if (own.typmod !== typmod) return relabelled()
    const same = sameCollation(own.collation, collation)
    if (same === null)
      return this.unknown(type, 'typmod-or-collation', 'whether two collations are one', passed)
    return same ? withOrigins(stripped, passed) : relabelled()
  }
}

// Whether a length coercion from the old modifier to the new one leaves every value as it is,
// as each support function decides; null where the decision reads an old modifier not known.
function lengthNoop(
  port: Exclude<SupportPort, 'range'>,
  old: number | null,
  target: number,
): boolean | null {
  const header = 4
  switch (port) {
    case 'varchar':
      if (target < 0) return true
      if (old === null) return null
      return old >= 0 && old - header <= target - header
    case 'varbit':
      if (target <= 0) return true
      if (old === null) return null
      return old > 0 && old <= target
    case 'time':
    case 'timestamp':
      if (target < 0 || target === 6) return true
      if (old === null) return null
      return old >= 0 && target >= old
    case 'numeric': {
      const valid = (typmod: number) => typmod >= header
      const scale = (typmod: number) => (((typmod - header) & 0x7ff) ^ 1024) - 1024
      const precision = (typmod: number) => ((typmod - header) >> 16) & 0xffff
      if (!valid(target)) return true
      if (old === null) return null
      return valid(old) && scale(target) === scale(old) && precision(target) >= precision(old)
    }
    case 'interval': {
      if (target < 0) return true
      if (old === null) return null
      const oldLeast = intervalLeastField(old)
      const newLeast = intervalLeastField(target)
      if (oldLeast === null || newLeast === null) return null
      const oldPrecision = old < 0 ? 0xffff : old & 0xffff
      const newPrecision = target & 0xffff
      return (
        newLeast <= oldLeast && (oldLeast > 0 || newPrecision >= 6 || newPrecision >= oldPrecision)
      )
    }
  }
}

// intervaltypmodleastfield: the least field an interval modifier keeps, SECOND being 0; null for a
// modifier that is not one.
function intervalLeastField(typmod: number): number | null {
  if (typmod < 0) return 0
  const mask = (bit: number) => 1 << bit
  const [month, year, day, hour, minute, second] = [1, 2, 3, 10, 11, 12].map(mask) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const fields = (typmod >> 16) & 0x7fff
  const least = new Map<number, number>([
    [year, 5],
    [month, 4],
    [day, 3],
    [hour, 2],
    [minute, 1],
    [second, 0],
    [year | month, 4],
    [day | hour, 2],
    [day | hour | minute, 1],
    [day | hour | minute | second, 0],
    [hour | minute, 1],
    [hour | minute | second, 0],
    [minute | second, 0],
    [0x7fff, 0],
  ])
  return least.get(fields) ?? null
}

// get_opfamily_member over the B-tree family of a range's subtype class: the family is the one
// whose order function for the subtype is the range's comparator, where exactly one has it; the
// operator is that family's member for the subtype on both sides at the strategy.
function rangeBoundOperator(
  comparator: string | null,
  subtype: string,
  strategy: 1 | 2 | 3 | 4 | 5,
): string | null {
  if (comparator === null) return null
  const suffix = `(${subtype},${subtype})`
  const rows = builtinBtreeComparisonRows().filter(
    (row) => row.comparator === comparator && row.operator.endsWith(suffix),
  )
  const families = new Set(rows.map((row) => row.family))
  if (families.size !== 1) return null
  const members = rows.filter((row) => row.strategy === strategy)
  return members.length === 1 ? members[0]!.operator : null
}

// Replays PostgreSQL's constant-folding pass over a bound expression, read as a target list entry
// reads it: a column of a domain type at its top is the column as it is.
export function simplifyExpression(
  root: IrNode,
  facts: SimplificationFacts,
  engine: ConstantEngine = noEngine,
): Simplification {
  const simplifier = new Simplifier(engine, facts)
  try {
    simplifier.asWritten(root.kind === 'eval-scalar' ? root.expression : root)
    const tree = simplifier.simplify(simplifier.inPlace(root))
    return {
      outcome: 'simplified',
      tree,
      evaluations: simplifier.evaluations,
      sublinks: simplifier.sublinks,
    }
  } catch (error) {
    if (!(error instanceof PlanningFailed)) throw error
    return { outcome: 'raises', error: error.failure, evaluations: simplifier.evaluations }
  }
}

// The children of a simplified node in visiting order, null for an absent one.
function simplifiedChildren(node: Simplified): (Simplified | null)[] {
  switch (node.kind) {
    case 'call':
    case 'array':
    case 'row':
    case 'minmax':
    case 'coalesce':
    case 'xml':
    case 'bool':
      return [...node.operands]
    case 'scalar-array-op':
    case 'distinct':
    case 'nullif':
      return [...node.operands]
    case 'relabel':
    case 'coerce-io':
    case 'coerce-domain':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      return [node.operand]
    case 'array-coerce':
      return [node.operand, node.element]
    case 'subscript':
      return [...node.upper, ...node.lower, node.operand]
    case 'row-compare':
      return [...node.left, ...node.right]
    case 'case': {
      const children: (Simplified | null)[] = [node.arg]
      for (const branch of node.branches) children.push(branch.condition, branch.result)
      children.push(node.otherwise)
      return children
    }
    case 'sublink':
      return [node.comparison]
    default:
      return []
  }
}

// Every node of a simplified tree, the tree first, children in visiting order.
export function* simplifiedNodes(node: Simplified): Generator<Simplified> {
  yield node
  for (const child of simplifiedChildren(node)) if (child !== null) yield* simplifiedNodes(child)
}

// The simplified nodes standing for each bound node that survives the pass.
export function simplifiedByOrigin(tree: Simplified): Map<IrNode, Simplified[]> {
  const map = new Map<IrNode, Simplified[]>()
  for (const node of simplifiedNodes(tree)) {
    for (const origin of node.origins) {
      const entries = map.get(origin) ?? []
      entries.push(node)
      map.set(origin, entries)
    }
  }
  return map
}
