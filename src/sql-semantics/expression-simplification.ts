import type { EvalBoolExpression } from './check-expressions.js'
import type {
  CollationFact,
  EvalExpression,
  ModifierFacts,
  OmittedNode,
} from './eval-expressions.js'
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
  builtinCast,
  builtinMetadata,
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

export type ConstantValue =
  // A constant already written in the bound tree. Its nullness is null where the literal's form
  // is not read here.
  | { readonly kind: 'literal'; readonly literal: IrNode; readonly isNull: boolean | null }
  // A constant the pass makes itself: a boolean, or a typed NULL.
  | { readonly kind: 'made'; readonly isNull: boolean; readonly truth: boolean | null }
  // A value the engine computed.
  | { readonly kind: 'computed'; readonly value: ComputedValue }
  // PostgreSQL holds a constant here whose value is not computed.
  | { readonly kind: 'not-computed' }

// A value the engine computed: whether it is NULL, a boolean's truth, and a closed bound
// expression that computes it, a literal where the engine writes the value as one.
export type ComputedValue = {
  readonly isNull: boolean
  readonly truth: boolean | null
  readonly expression: IrNode
}

export type SimplifiedConstant = {
  readonly kind: 'constant'
  readonly type: string | null
  readonly value: ConstantValue
  readonly origins: Origins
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

export type Simplified =
  | SimplifiedConstant
  | {
      readonly kind: 'var'
      readonly type: string | null
      readonly name: string
      readonly facts?: ModifierFacts
      readonly origins: Origins
    }
  // A value the subquery of an ANY or ALL sublink supplies to its comparison.
  | {
      readonly kind: 'param'
      readonly type: string | null
      readonly name: string
      readonly origins: Origins
    }
  // The simple CASE's test value, where it did not fold to a constant.
  | { readonly kind: 'case-test'; readonly type: string | null; readonly origins: Origins }
  | {
      readonly kind: 'call'
      readonly type: string
      readonly call: SqlCallableExpression & { readonly signature: string }
      readonly facts?: ModifierFacts
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  // Type modifier and collation are given where known.
  | {
      readonly kind: 'relabel'
      readonly type: string
      readonly facts?: ModifierFacts
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'coerce-io'
      readonly type: string
      readonly facts?: ModifierFacts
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

// The error an execution raises: its SQLSTATE, and the engine's message for that condition.
export type PlanningError = { readonly sqlstate: string; readonly message: string }

// What the engine says of a node the pass would execute to get its constant value.
export type EngineAnswer =
  | { readonly kind: 'value'; readonly value: ComputedValue }
  | { readonly kind: 'raises'; readonly error: PlanningError }
  | { readonly kind: 'not-computed' }

// Asked only of a node whose operands are all constants, none of them left uncomputed.
export type ConstantEngine = (node: Simplified) => EngineAnswer

export const noEngine: ConstantEngine = () => ({ kind: 'not-computed' })

// One execution the pass performs while planning, in visiting order. `reached` is 'maybe' once
// an earlier node could have failed planning first: a node not told here, or an execution whose
// answer is not computed.
export type Evaluation = {
  readonly node: Simplified
  readonly answer: EngineAnswer
  readonly reached: 'certain' | 'maybe'
}

export type SimplificationFacts = {
  // The planner support function a builtin function names, null for none, undefined where the
  // fact is not known.
  readonly support: (identity: string) => string | null | undefined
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

// The support functions whose source answers a request to simplify a call; any other support
// function returns no rewrite for it.
const simplifyingSupport = new Set([
  'numeric_support',
  'varchar_support',
  'varbit_support',
  'time_support',
  'timestamp_support',
  'interval_support',
  'range_contains_elem_support',
  'elem_contained_by_range_support',
])

const booleanEqual = 'operator:["pg_catalog","="](pg_catalog.bool,pg_catalog.bool)'
const booleanNotEqual = 'operator:["pg_catalog","<>"](pg_catalog.bool,pg_catalog.bool)'
const bool = 'pg_catalog.bool'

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

class Simplifier {
  private caseValue: SimplifiedConstant | null = null
  // Bound nodes whose COLLATE stands where the bound tree has it: where the parser coerced the
  // collated expression, it moved the COLLATE above the coercion or dropped it.
  private readonly collateInPlace = new Set<IrNode>()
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
    return { kind: 'unknown', type, reason, detail, origins }
  }

  private made(
    type: string | null,
    isNull: boolean,
    truth: boolean | null,
    origins: Origins,
  ): Simplified {
    return { kind: 'constant', type, value: { kind: 'made', isNull, truth }, origins }
  }

  private pending(type: string | null, origins: Origins): Simplified {
    return { kind: 'constant', type, value: { kind: 'not-computed' }, origins }
  }

  // The pass executes the node to get its value; a failure there fails planning.
  private evaluate(node: Simplified, type: string | null, origins: Origins): Simplified {
    const computable = this.operandsOf(node).every(
      (operand) =>
        operand === null || (operand.kind === 'constant' && operand.value.kind !== 'not-computed'),
    )
    const answer: EngineAnswer = computable ? this.engine(node) : { kind: 'not-computed' }
    this.evaluations.push({ node, answer, reached: this.reached })
    if (answer.kind === 'raises') {
      if (this.reached === 'certain') throw new PlanningFailed(answer.error)
      return this.pending(type, origins)
    }
    if (answer.kind === 'value') {
      return { kind: 'constant', type, value: { kind: 'computed', value: answer.value }, origins }
    }
    this.reached = 'maybe'
    return this.pending(type, origins)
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

  // The node, then the nodes of the parse tree the bound tree leaves out above it.
  simplify(node: IrNode): Simplified {
    const omitted = 'omitted' in node ? (node.omitted ?? []) : []
    if (omitted.some((above) => above.form === 'collate') && !this.collateInPlace.has(node))
      return this.unknown(irType(node), 'binder-form', 'a COLLATE under a coercion', [node])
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
        return this.applyRelabel(
          operand,
          operand.type,
          this.modifiers(operand)?.typmod ?? null,
          above.collation,
          [node],
        )
      case 'relabel':
        return this.applyRelabel(operand, operand.type, above.typmod, above.collation, [node])
      case 'domain':
        return this.applyRelabel(operand, above.domain, -1, null, [node])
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
        return this.params.has(node.name)
          ? { kind: 'param', type: node.type, name: node.name, origins: [node] }
          : {
              kind: 'var',
              type: node.type,
              name: node.name,
              ...(node.facts ? { facts: node.facts } : {}),
              origins: [node],
            }
      case 'input-null-test':
        // Bound only for a column known not to be a composite, so the test reads it as a scalar.
        return this.nullTest(node, node.negated, false, () => ({
          kind: 'var',
          type: null,
          name: node.name,
          origins: [],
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
          () => this.simplify(this.inPlace(node.operand)),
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
          }),
          node.type,
          [node],
        )
      case 'array-constructor':
        return this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({ kind: 'array', type: node.type, operands, origins: [node] }),
          node.type,
          [node],
        )
      case 'composite-constructor':
        if (node.physical || node.wholeRow)
          return this.unknown(node.type, 'binder-form', 'a row constructor over stored fields', [
            node,
          ])
        return this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({ kind: 'row', type: node.type, operands, origins: [node] }),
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
        }
      case 'domain-cast':
        return this.domain(node)
      case 'array-coerce':
        return this.arrayCoerce(node)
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
      case 'interval-literal':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
        }
      default:
        return this.unknown(irType(node), 'unported-node', node.kind, [node])
    }
  }

  private certain(node: Extract<IrNode, { kind: 'certain' }>): Simplified {
    const expression = node.expression
    if (!literalKinds.has(expression.kind))
      return this.unknown(expression.type, 'binder-form', `a bound ${expression.kind}`, [node])
    return {
      kind: 'constant',
      type: irType(node),
      value: { kind: 'literal', literal: node, isNull: literalNullness(expression) },
      origins: [node],
    }
  }

  // A cast of an untyped literal, which the parser turns into a constant of the target type.
  private literalCoercion(node: EvalExpression & { operand: EvalExpression }): Simplified {
    const operand = node.operand
    const isNull =
      operand.kind === 'certain' && 'value' in operand.expression
        ? operand.expression.value === null
        : null
    return {
      kind: 'constant',
      type: irType(node),
      value: { kind: 'literal', literal: node, isNull },
      origins: [node],
    }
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
    if (node.parsed?.form === 'unknown')
      return this.unknown(call.type, 'typmod-or-collation', 'whether the parser built this call', [
        node,
      ])
    const signature = call.signature
    return this.routineCall(
      call,
      signature,
      () =>
        node.operands.map((operand, index) =>
          this.simplify(
            node.parsed === undefined && this.readsAsWritten(signature, index, operand)
              ? this.inPlace(operand)
              : operand,
          ),
        ),
      [node],
      node.facts,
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
    facts?: ModifierFacts,
  ): Simplified {
    const type = call.type
    const routine = routineOf(signature)
    if (routine === null)
      return this.unknown(type, 'catalog-fact', `no builtin ${signature}`, origins)
    const args = operands()
    const build = (built: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { ...call, signature } as SqlCallableExpression & { readonly signature: string },
      ...(facts ? { facts } : {}),
      operands: built,
      origins,
    })
    const outcome = this.simplifyFunction(routine, args, type, true, build, origins)
    if (outcome.kind === 'replaced') return outcome.node
    if (outcome.kind === 'undecided')
      return this.unknown(type, outcome.reason, outcome.detail, origins)
    if (call.kind === 'operator' && (signature === booleanEqual || signature === booleanNotEqual)) {
      const equality = this.booleanEquality(signature === booleanEqual, args, origins)
      if (equality) return equality
    }
    return build(args)
  }

  private simplifyFunction(
    routine: Routine,
    operands: readonly Simplified[],
    type: string | null,
    allowNonConst: boolean,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    const evaluated = this.evaluateFunction(routine.metadata, operands, type, build, origins)
    if (evaluated.kind !== 'kept' || !allowNonConst) return evaluated
    const identity = routine.identity
    const support = this.facts.support(identity)
    if (support === undefined)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `planner support of ${identity}` }
    if (support !== null && simplifyingSupport.has(support))
      return { kind: 'undecided', reason: 'support-function', detail: support }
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
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    if (metadata.returnsSet || metadata.result === 'pg_catalog.record') return { kind: 'kept' }
    const nullArgument = this.anyNullConstant(operands)
    const nonConstant = this.anyNonConstant(operands)
    if (metadata.strict && nullArgument === 'yes')
      return { kind: 'replaced', node: this.made(type, true, null, origins) }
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
        return { kind: 'replaced', node: this.evaluate(build(operands), type, origins) }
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
      return { kind: 'replaced', node: this.evaluate(build(operands), type, origins) }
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

  // A node PostgreSQL executes whenever every argument is a constant, with no volatility check.
  private generic(
    operands: readonly Simplified[],
    build: (operands: readonly Simplified[]) => Simplified,
    type: string | null,
    origins: Origins,
    others: readonly (Simplified | null)[] = [],
  ): Simplified {
    const all = this.anyNonConstant([...operands, ...others])
    if (all === 'yes') return build(operands)
    if (all === 'maybe')
      return this.unknown(type, 'undecided-child', 'whether every argument is a constant', origins)
    return this.evaluate(build(operands), type, origins)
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
        if (known === null) return this.pending(bool, all)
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
    return { kind: 'bool', type: bool, operation: 'not', operands: [node], origins: origins }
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
      // An argument that simplifies to the same kind of clause is spliced in and its arguments
      // processed again, which leaves an already simplified argument as it is.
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
    return { kind: 'bool', type: bool, operation, operands: kept, origins: all }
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
    return this.caseBranches(
      node,
      scrutinee ? scrutinee.expression : null,
      node.branches.map((branch) => ({
        condition: () =>
          scrutinee
            ? this.caseEquality(branch.equality!, branch.when, [branch.when])
            : this.simplify(branch.when),
        result: branch.then,
      })),
      node.otherwise,
      node.type,
    )
  }

  // The parser compares a simple CASE's test value through a placeholder, which the pass replaces
  // with the test value when that is a constant.
  private caseEquality(
    equality: SqlCallableExpression,
    when: IrNode,
    origins: Origins,
  ): Simplified {
    if (equality.signature === null)
      return this.unknown(bool, 'binder-form', 'a CASE equality that is a cast', origins)
    const placeholder: Simplified = this.caseValue ?? { kind: 'case-test', type: null, origins: [] }
    return this.routineCall(
      equality,
      equality.signature,
      () => [placeholder, this.simplify(when)],
      origins,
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
    let arg: Simplified | null = null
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
      return { kind: 'case', type, arg, branches: kept, otherwise: defaultResult, origins: [node] }
    } finally {
      this.caseValue = saved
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
    if (kept.length === 0) return this.made(node.type, true, null, [node])
    return { kind: 'coalesce', type: node.type, operands: kept, origins: [node] }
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
        })
      }
      if (tests.length === 0) return this.made(bool, false, true, [node])
      if (tests.length === 1) return tests[0]!
      return { kind: 'bool', type: bool, operation: 'and', operands: tests, origins: [node] }
    }
    if (row === null && (argument.kind === 'row' || argument.kind === 'constant'))
      return this.unknown(bool, 'catalog-fact', 'whether a NULL test reads a row', [node])
    if (row === false && argument.kind === 'unknown')
      return this.unknown(bool, 'undecided-child', 'whether a NULL test operand is a constant', [
        node,
      ])
    if (row === false && argument.kind === 'constant') {
      const known = constantKnown(argument)
      if (known === null) return this.pending(bool, [node])
      return this.made(bool, false, known.isNull !== negated, [node])
    }
    return { kind: 'null-test', type: bool, negated, row, operand: argument, origins: [node] }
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
      if (known === null) return this.pending(bool, [node])
      const holds =
        test === 'unknown' ? known.isNull : !known.isNull && known.truth === (test === 'true')
      return this.made(bool, false, holds !== negated, [node])
    }
    return { kind: 'boolean-test', type: bool, test, negated, operand: argument, origins: [node] }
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
    const operands = [this.simplify(node.operands[0]), this.simplify(node.operands[1])] as const
    const build: Simplified = {
      kind: 'distinct',
      type: bool,
      comparison: { ...comparison, signature },
      operands,
      origins,
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'yes') return build
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', [origin])
    const known = operands.map((operand) => constantKnown(operand as SimplifiedConstant))
    const immutable =
      metadata.volatility === 'i' && !metadata.returnsSet && metadata.result !== 'pg_catalog.record'
    if (known.some((value) => value === null)) {
      if (immutable) return this.pending(bool, origins)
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
    }
    const result = this.evaluate(equality, bool, origins)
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
    const operands = [this.simplify(node.operands[0]), this.simplify(node.operands[1])] as const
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
    }
    if (!nonConstant && metadata.volatility === 'i') return this.evaluate(build, node.type, [node])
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
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', origins)
    if (nonConstant === 'no' && metadata.volatility === 'i')
      return this.evaluate(build, bool, origins)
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
                  type: memberType === null ? 'array' : `array:${memberType}`,
                  operands,
                  origins: [node],
                }),
                memberType === null ? null : `array:${memberType}`,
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
    if (operand.kind === 'constant') return this.evaluate(build, node.type, [node])
    return build
  }

  private rowCompare(node: Extract<EvalExpression, { kind: 'row-compare' }>): Simplified {
    const left = node.pairs.map((pair) => this.simplify(pair.operands[0]))
    const right = node.pairs.map((pair) => this.simplify(pair.operands[1]))
    return { kind: 'row-compare', type: bool, left, right, origins: [node] }
  }

  // A domain cast stays a check unless the domain has no constraints, which the bound node shows
  // only when it lists one. The bound node has the base type; the parser's has the domain.
  private domain(node: Extract<EvalExpression, { kind: 'domain-cast' }>): Simplified {
    const type = domainElementType(node, node.type as Exclude<ScalarType, DomainElementType>)
    const operand = this.simplify(node.operand)
    if (!node.notNull && node.checks.length === 0)
      return this.unknown(type, 'catalog-fact', 'whether the domain has constraints', [node])
    return { kind: 'coerce-domain', type, operand, origins: [node] }
  }

  // An array cast whose element conversion is a function: folded over a constant array when the
  // conversion is immutable. The conversion reads each element through a placeholder no
  // enclosing CASE value reaches.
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
    const metadata = routine.metadata
    const operand = this.simplify(node.operand)
    const saved = this.caseValue
    this.caseValue = null
    let element: Simplified
    try {
      const placeholder: Simplified = {
        kind: 'case-test',
        type: node.sourceElementType,
        origins: [],
      }
      const build = (args: readonly Simplified[]): Simplified => ({
        kind: 'call',
        type: node.elementType,
        call: { kind: 'function', signature, type: node.elementType },
        operands: args,
        origins: [node],
      })
      const outcome = this.simplifyFunction(routine, [placeholder], node.elementType, true, build, [
        node,
      ])
      if (outcome.kind === 'undecided')
        return this.unknown(node.type, outcome.reason, outcome.detail, [node])
      element = outcome.kind === 'replaced' ? outcome.node : build([placeholder])
    } finally {
      this.caseValue = saved
    }
    const build: Simplified = {
      kind: 'array-coerce',
      type: node.type,
      operand,
      element,
      origins: [node],
    }
    if (operand.kind === 'unknown')
      return this.unknown(node.type, 'undecided-child', 'whether the array is a constant', [node])
    if (operand.kind === 'constant' && metadata.volatility === 'i')
      return this.evaluate(build, node.type, [node])
    return build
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
    }
    this.sublinks.push(result)
    return result
  }

  // A cast through text: the source's output function and the target's input function, each
  // simplified as a call; folded only when both fold. When only the output folds, PostgreSQL keeps
  // the cast over the folded text.
  private coerceViaIo(
    node: IrNode,
    operandIr: IrNode,
    output: string | null,
    type: string,
  ): Simplified {
    const facts = this.coerceViaIoFacts(parsedType(operandIr), type)
    const input = builtinTypeIO(type)?.input ?? null
    const outputRoutine = output === null ? null : routineOf(output)
    const inputRoutine = input === null ? null : routineOf(input)
    if (outputRoutine === null || inputRoutine === null)
      return this.unknown(
        type,
        'catalog-fact',
        'the input and output functions of a cast through text',
        [node],
      )
    const operand = this.simplify(operandIr)
    // Each call is known by the cast it stands for, whose bound node names the conversion.
    const outputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type: 'pg_catalog.cstring',
      call: { kind: 'function', signature: output!, type: 'pg_catalog.cstring' },
      operands: args,
      origins: [node],
    })
    const first = this.simplifyFunction(
      outputRoutine,
      [operand],
      'pg_catalog.cstring',
      true,
      outputCall,
      [node],
    )
    if (first.kind === 'undecided') return this.unknown(type, first.reason, first.detail, [node])
    if (first.kind === 'kept')
      return { kind: 'coerce-io', type, ...facts, operand, origins: [node] }
    const text = first.node
    const inputArguments: Simplified[] = [
      text,
      this.made('pg_catalog.oid', false, null, []),
      this.made('pg_catalog.int4', false, null, []),
    ]
    const inputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { kind: 'function', signature: input!, type },
      operands: args,
      origins: [node],
    })
    const second = this.simplifyFunction(inputRoutine, inputArguments, type, true, inputCall, [
      node,
    ])
    if (second.kind === 'undecided') return this.unknown(type, second.reason, second.detail, [node])
    if (second.kind === 'replaced') return second.node
    return { kind: 'coerce-io', type, ...facts, operand: text, origins: [node] }
  }

  // A CoerceViaIO has no type modifier. Its collation, from an input without one, is its type's;
  // from a collatable input it is that input's, which is not recorded.
  private coerceViaIoFacts(input: string | null, type: string): { readonly facts?: ModifierFacts } {
    const inputCollation = typeCollation(input)
    const collation = typeCollation(type)
    return inputCollation?.form === 'none' && collation !== null
      ? { facts: { typmod: -1, collation } }
      : {}
  }

  // A binary-compatible cast, as the parser recorded it: no node, a RelabelType, or one of these
  // depending on a fact not recorded. Without the record, a cast to the operand's own type cannot
  // be told from no node, which the parser builds only to change the type modifier.
  private relabel(
    node: Extract<EvalExpression, { kind: 'call' }>,
    operandIr: EvalExpression,
  ): Simplified {
    const type = node.call.type
    const parsed = node.parsed
    if (parsed?.form === 'none')
      return withOrigins(this.simplify(this.passThrough(node, operandIr)), [node])
    if (parsed !== undefined && parsed.form !== 'relabel')
      return this.unknown(type, 'typmod-or-collation', 'whether the parser built this cast', [node])
    const operand = this.simplify(this.passThrough(node, operandIr))
    if (parsed) return this.applyRelabel(operand, type, parsed.typmod, parsed.collation, [node])
    let stripped = operand
    const origins: IrNode[] = [node]
    while (stripped.kind === 'relabel') {
      origins.push(...stripped.origins)
      stripped = stripped.operand
    }
    if (stripped.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'the relabelled node', origins)
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...origins, ...stripped.origins] }
    if (stripped.type === null || stripped.type === type)
      return this.unknown(type, 'typmod-or-collation', 'a cast to the type of its operand', origins)
    return { kind: 'relabel', type, operand: stripped, origins }
  }

  // applyRelabelType: stacked RelabelTypes collapse to the new one; a constant takes the new type
  // in place; a node whose type, modifier and collation already are the new ones stands alone.
  // A modifier or collation given as null is not known, which the decision may not need.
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
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...passed, ...stripped.origins] }
    if (type === null || stripped.type === null)
      return this.unknown(type, 'catalog-fact', 'the type a relabel gives', passed)
    const operandNode = stripped
    const relabelled = (): Simplified => ({
      kind: 'relabel',
      type,
      ...(typmod !== null && collation !== null ? { facts: { typmod, collation } } : {}),
      operand: operandNode,
      origins: passed,
    })
    if (stripped.type !== type) return relabelled()
    const facts = this.modifiers(stripped)
    if (facts === null || typmod === null || collation === null)
      return this.unknown(
        type,
        'typmod-or-collation',
        'whether a relabel changes the type modifier or collation',
        passed,
      )
    if (facts.typmod !== typmod) return relabelled()
    const same = sameCollation(facts.collation, collation)
    if (same === null)
      return this.unknown(type, 'typmod-or-collation', 'whether two collations are one', passed)
    return same ? withOrigins(stripped, passed) : relabelled()
  }

  // exprTypmod and exprCollation of a simplified node, where established.
  private modifiers(node: Simplified): ModifierFacts | null {
    switch (node.kind) {
      case 'var':
      case 'call':
      case 'relabel':
      case 'coerce-io':
        return node.facts ?? null
      default:
        return null
    }
  }
}

// Replays PostgreSQL's constant-folding pass over a bound expression.
export function simplifyExpression(
  root: IrNode,
  facts: SimplificationFacts,
  engine: ConstantEngine = noEngine,
): Simplification {
  const simplifier = new Simplifier(engine, facts)
  try {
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

// Every node of a simplified tree, the tree first, children in visiting order.
export function* simplifiedNodes(node: Simplified): Generator<Simplified> {
  yield node
  const children: (Simplified | null)[] = []
  switch (node.kind) {
    case 'call':
    case 'array':
    case 'row':
    case 'minmax':
    case 'coalesce':
    case 'xml':
    case 'bool':
      children.push(...node.operands)
      break
    case 'scalar-array-op':
    case 'distinct':
    case 'nullif':
      children.push(...node.operands)
      break
    case 'relabel':
    case 'coerce-io':
    case 'coerce-domain':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      children.push(node.operand)
      break
    case 'array-coerce':
      children.push(node.operand, node.element)
      break
    case 'subscript':
      children.push(...node.upper, ...node.lower, node.operand)
      break
    case 'row-compare':
      children.push(...node.left, ...node.right)
      break
    case 'case':
      children.push(node.arg)
      for (const branch of node.branches) children.push(branch.condition, branch.result)
      children.push(node.otherwise)
      break
    case 'sublink':
      children.push(node.comparison)
      break
  }
  for (const child of children) if (child !== null) yield* simplifiedNodes(child)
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
