import { bindCatalogValue, boundNull } from '../sql-semantics/catalog-check-binder.js'
import { parseFactKeys, parsedLiteral } from '../sql-semantics/parsed-literals.js'
import type { EvalBoolExpression, Wait } from '../sql-semantics/check-expressions.js'
import type { EvalExpression, FunctionRows, RowSet } from '../sql-semantics/eval-expressions.js'
import {
  arrayLikeElementType,
  arrayPhysicalType,
  domainElementDefinition,
  isCatalogVectorType,
  type ScalarType,
} from '../sql-semantics/expressions.js'
import {
  irType,
  pgCatalogTypeName,
  simplifiedNodes,
  type IrNode,
  type NotComputedReason,
  type CalledBody,
  type PlanHazard,
  type PlanPass,
  type CustomPlan,
  type PlanningError,
  type PlanPart,
  type PlannedFunctionRows,
  type PlannedRowSet,
  type Simplification,
  type Simplified,
  type SimplifiedConstant,
  sessionStateReasons,
} from '../sql-semantics/expression-simplification.js'
import { builtinCast, builtinTypeIO } from '../postgres/builtins/inventory.js'
import { canRelabelAnonymousRecords } from '../sql-semantics/anonymous-records.js'
import { textOutputs } from '../sql-semantics/sql-function-bodies.js'
import { rustExpressionCanFail } from '../codegen/shared/check-rust-validity.js' // espalier-debt: import_against_direction (planning asks whether a call can fail; that is a fact of the routine, not of generated code)

// What the server runs for a bound expression once its planner has simplified it, as a bound
// expression; that planning fails with an error; or what the server runs cannot be told here, for
// a reason that is the database's or one not supported.
export type PlannedExpression =
  | {
      readonly kind: 'run'
      readonly expression: EvalBoolExpression
      // Closed constant parts the server computes while planning this expression that were not
      // computed here: evaluates to true when every part succeeds and raises or defers as planning
      // does otherwise.
      readonly planningExpression?: EvalBoolExpression
      // What the server runs at verdict time once planningExpression has already succeeded.
      readonly verdictExpression?: EvalBoolExpression
    }
  | {
      readonly kind: 'raises'
      readonly error: PlanningError
      // The closed expression whose computation fails, where it can be built.
      readonly failing: IrNode | null
    }
  | {
      readonly kind: 'undecided'
      readonly reason: NotComputedReason
      readonly detail: string
      // For the database's reason: the closed expressions the server computes while it plans,
      // not computed here, and the states of the session, that leave it undecided, where nothing
      // else does.
      readonly waits?: readonly Wait[]
    }

class Unlowerable extends Error {}

const withoutLiteralOrder = (expression: EvalBoolExpression): EvalBoolExpression => {
  if (!('literals' in expression) || expression.kind === 'parse-error') return expression
  const { literals: _, ...rest } = expression
  return rest
}

// Each object of a tree bound with parse facts and the object the same binding without them
// gives in its place: the two differ only by the keys those facts add.
export function plainCounterparts(withFacts: unknown, plain: unknown): Map<object, object> {
  const map = new Map<object, object>()
  const visit = (rich: unknown, bare: unknown): void => {
    if (bare === null || typeof bare !== 'object') {
      if (rich !== bare) throw new Unlowerable('the bindings with and without parse facts differ')
      return
    }
    if (rich === null || typeof rich !== 'object' || Array.isArray(rich) !== Array.isArray(bare))
      throw new Unlowerable('the bindings with and without parse facts differ')
    // Where only the binding with parse facts resolves a call of a routine of the deployment's,
    // the other leaves the node, or the expression it stands in, to the database; the node is
    // then what the binding with parse facts has, without them.
    if (
      (bare as { kind?: unknown }).kind === 'uncertain' &&
      (rich as { kind?: unknown }).kind !== 'uncertain'
    )
      return
    const known = map.get(rich)
    if (known !== undefined) {
      if (known !== bare) throw new Unlowerable('the bindings with and without parse facts differ')
      return
    }
    map.set(rich, bare)
    const richFields = rich as Record<string, unknown>
    const bareFields = bare as Record<string, unknown>
    for (const key of Object.keys(richFields))
      if (!(key in bareFields) && !parseFactKeys.has(key) && richFields[key] !== undefined)
        throw new Unlowerable('the bindings with and without parse facts differ')
    for (const [key, item] of Object.entries(bareFields))
      // The literals the parser reads, in its order: the binding without parse facts reads that
      // order without the deployment's routines, so it may hold others.
      if (key !== 'literals' || !Array.isArray(item)) visit(richFields[key], item)
  }
  visit(withFacts, plain)
  return map
}

type Family = 'bool' | 'scalar'

const bool = 'pg_catalog.bool'

const booleanKinds: ReadonlySet<string> = new Set([
  'eval-scalar',
  'eval-boolean-logic',
  'eval-case',
  'eval-test',
])

// Whether a bound node is a boolean expression or a value; a literal is written alike in both.
function familyOf(node: IrNode): Family | null {
  if (booleanKinds.has(node.kind)) return 'bool'
  if (node.kind === 'certain') return null
  if (node.kind === 'uncertain') return 'type' in node ? 'scalar' : 'bool'
  return 'scalar'
}

// The node in the family its place takes: a wrapper of the other family is taken off, any other
// node wrapped.
export function fit(node: IrNode, family: Family): IrNode {
  const own = familyOf(node)
  if (own === null || own === family) return node
  if (family === 'scalar' && node.kind === 'eval-scalar') return node.expression
  if (family === 'bool' && node.kind === 'check') return node.expression
  return family === 'bool'
    ? { kind: 'eval-scalar', expression: node as EvalExpression }
    : { kind: 'check', type: bool, expression: node as EvalBoolExpression }
}

// A cast the parser built as one CoerceViaIO over a value of type unknown, which the bound tree
// holds as text and the cast leaves as it is: the output function and text's input function
// stand for no bound node of their own.
function unknownSourceCast(
  own: IrNode | undefined,
): Extract<EvalExpression, { kind: 'call' }> | null {
  if (
    own?.kind !== 'call' ||
    own.call.kind !== 'cast' ||
    own.parsed?.form !== 'coerce-via-io' ||
    own.operands[0] === undefined ||
    textOutputs.has(own.operands[0].kind)
  )
    return null
  return own
}

// A domain's values are its base type's in a bound tree.
function baseOf(type: string): string {
  const domain = domainElementDefinition(type)
  return domain ? baseOf(domain.base) : type
}

// The node with the bound type given, where the two types store a value alike, as the binder
// relabels it; a type no relabel reaches is not lowered.
function relabelled(node: IrNode, type: string | null): IrNode {
  if (type === null) return node
  const own = irType(node)
  if (own === null) throw new Unlowerable('a node of a type not known')
  const target = baseOf(type)
  if (own === target || own === type || baseOf(own) === target || own === 'pg_catalog.unknown')
    return node
  // Rows of record type, which the bound tree tells apart by their fields, the parser does not.
  // A vector type is stored as the array of its element type, which the binder relabels it to.
  const vector = isCatalogVectorType(own) && arrayPhysicalType(own) === target
  if (
    builtinCast(own, target)?.method !== 'b' &&
    !canRelabelAnonymousRecords(own, target) &&
    !vector
  )
    throw new Unlowerable(`a value of ${own} standing for one of ${target}`)
  // The binder binds the RelabelType from xml to text as its own node.
  if (own === 'pg_catalog.xml' && target === 'pg_catalog.text')
    return {
      kind: 'xml-operation',
      type: target,
      operation: 'text',
      operand: node as EvalExpression,
    }
  return {
    kind: 'call',
    call: { kind: 'cast', signature: null, type: target },
    operands: [node as EvalExpression],
  }
}

const nulls = new Map<string, EvalExpression | null>()

// The NULL of a type, a domain's being its base type's; null for one that names no type values
// have here.
export function typedNull(type: string): EvalExpression | null {
  let result = nulls.get(type)
  if (result === undefined) {
    result = boundNull(baseOf(type))
    nulls.set(type, result)
  }
  return result
}

// The output functions of text and varchar give the string the value stores.
const storedTextOutputs = new Set(
  ['pg_catalog.text', 'pg_catalog."varchar"'].map((type) => builtinTypeIO(type)?.output),
)

type CallNode = Extract<Simplified, { kind: 'call' }>

// Whether a simplified node stands for the bound node: it names it, or it is a RelabelType the
// parser adds over what does.
function standsFor(node: Simplified, bound: IrNode): boolean {
  if (node.origins.includes(bound)) return true
  return node.origins.length === 0 && node.kind === 'relabel' && standsFor(node.operand, bound)
}

const kindOf = <K extends IrNode['kind']>(
  node: IrNode | undefined,
  kind: K,
): Extract<IrNode, { kind: K }> | null =>
  node?.kind === kind ? (node as Extract<IrNode, { kind: K }>) : null

// The arguments of a bound AND or OR, through the nested ones of the same kind and the wrappers
// that are no node of PostgreSQL's, as the pass flattens them, each with the family its place
// takes.
function clauseLeaves(
  node: IrNode,
  operation: 'and' | 'or',
  family: Family = familyOf(node) ?? 'bool',
): { readonly node: IrNode; readonly family: Family }[] {
  if (node.kind === 'eval-scalar' || node.kind === 'check') {
    const inner = node.expression
    if (
      (inner.kind === 'boolean-logic' || inner.kind === 'eval-boolean-logic') &&
      inner.operation === operation
    )
      return clauseLeaves(inner, operation)
    return [{ node, family }]
  }
  if (
    (node.kind === 'boolean-logic' || node.kind === 'eval-boolean-logic') &&
    node.operation === operation
  ) {
    const inner: Family = node.kind === 'eval-boolean-logic' ? 'bool' : 'scalar'
    return node.operands.flatMap((operand) => clauseLeaves(operand, operation, inner))
  }
  return [{ node, family }]
}

// A SQL function's body as bound over its parameter columns, each read of a parameter the
// argument given for it.
function withArguments(body: EvalExpression, args: ReadonlyMap<string, EvalExpression>): IrNode {
  const replace = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(replace)
    const node = value as { readonly kind?: unknown; readonly name?: unknown }
    if (typeof node.name === 'string') {
      const arg = args.get(node.name)
      if (arg !== undefined && node.kind === 'input')
        return relabelled(arg, (node as { readonly type: string }).type)
      // A parameter is no composite, so its test reads it as a scalar.
      if (arg !== undefined && node.kind === 'input-null-test')
        return {
          kind: 'null-test',
          type: bool,
          negated: (node as { readonly negated: boolean }).negated,
          datum: true,
          operand: arg,
        }
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]))
  }
  return replace(body) as IrNode
}

// A simplified tree turned back into the bound tree evaluation reads. A part the pass left as it
// was is the very node the binding without parse facts made, so nothing keyed on the bound tree
// sees a difference there; a part the pass changed is built anew, in the shape of the node it
// replaces where it keeps that node's shape. With `closed`, every operand must be a constant.
export class Lowering {
  private readonly stripped = new WeakMap<object, unknown>()
  // Bound nodes whose image is being built without them as its template.
  private readonly fresh = new Set<IrNode>()
  // The test value a CASE placeholder reads, innermost CASE last.
  private readonly tested: IrNode[] = []
  // Simple CASEs lowered as the searched CASEs they run as, each WHEN comparing the test value.
  readonly searchedCases = new Set<Simplified>()

  constructor(
    private readonly counterparts: ReadonlyMap<object, object> = new Map(),
    private readonly closed = false,
  ) {}

  // The node as the binding without parse facts has it.
  plain<T>(node: T): T {
    if (node === null || typeof node !== 'object') return node
    const mapped = this.counterparts.get(node)
    if (mapped !== undefined) return mapped as T
    return this.strip(node)
  }

  private strip<T>(node: T): T {
    if (node === null || typeof node !== 'object') return node
    const known = this.stripped.get(node)
    if (known !== undefined) return known as T
    // A part the other binding has, such as the arguments of the call a CASE records as its
    // other form, is that binding's own node.
    const result = Array.isArray(node)
      ? node.map((item: unknown) => this.plain(item))
      : Object.fromEntries(
          Object.entries(node)
            .filter(([key]) => !parseFactKeys.has(key))
            .map(([key, item]) => [key, this.plain(item)]),
        )
    this.stripped.set(node, result)
    return result as T
  }

  // The bound expression for a node the pass executes, over constants alone.
  closedRoot(node: Simplified): IrNode {
    const at = node.origins.length === 0 ? undefined : node.origins
    return fit(
      at === undefined ? this.build(node, undefined, 'scalar') : this.chain(node, at, 'scalar'),
      'scalar',
    )
  }

  // What a caller puts in place of a simplified node's image, given that image.
  readonly replaced = new Map<Simplified, (image: IrNode) => IrNode>()

  // The bound expression for a simplified node, standing where the bound node `slot` stood.
  lower(node: Simplified, slot: IrNode | undefined, family: Family): IrNode {
    const image = this.image(node, slot, family)
    const replace = this.replaced.get(node)
    return replace === undefined ? image : fit(replace(image), family)
  }

  private image(node: Simplified, slot: IrNode | undefined, family: Family): IrNode {
    if (this.closed && node.kind !== 'constant') throw new Unlowerable('an operand not constant')
    const at = slot === undefined ? -1 : node.origins.indexOf(slot)
    if (at >= 0) return fit(this.chain(node, node.origins.slice(at), family), family)
    if (node.origins.length === 0) return fit(this.build(node, slot, family), family)
    return fit(this.chain(node, node.origins, family), family)
  }

  // The bound nodes a simplified node stands for, outermost first: wrappers of the binder's are
  // kept around what the innermost becomes, and a node the pass replaced gives way to it.
  private chain(node: Simplified, chain: readonly IrNode[], family: Family): IrNode {
    const outer = chain[0]!
    if (chain.length === 1) return this.build(node, outer, family)
    const rest = chain.slice(1)
    const next = rest[0]!
    const plain = this.plain(outer)
    if ((outer.kind === 'eval-scalar' || outer.kind === 'check') && outer.expression === next) {
      const inner = this.chain(node, rest, outer.kind === 'check' ? 'bool' : 'scalar')
      return inner === this.plain(next) ? plain : ({ ...plain, expression: inner } as IrNode)
    }
    if (node.kind === 'constant' && node.value.kind !== 'literal') return this.constant(node, outer)
    if (
      outer.kind === 'call' &&
      outer.operands.length === 1 &&
      outer.operands[0] === next &&
      (outer.call.signature === null || outer.parsed?.form === 'none')
    ) {
      const inner = this.chain(node, rest, 'scalar')
      return inner === this.plain(next)
        ? plain
        : ({ ...plain, operands: [inner as EvalExpression] } as IrNode)
    }
    // A length coercion of an array that already has the modifier, and a conversion to text a
    // CoerceViaIO reads through, are no node of the parser's; the bound one is kept over what its
    // operand becomes.
    if ((outer.kind === 'array-typmod' || outer.kind === 'io-to-text') && outer.operand === next) {
      const inner = this.chain(node, rest, 'scalar')
      return inner === this.plain(next)
        ? plain
        : ({ ...plain, operand: inner as EvalExpression } as IrNode)
    }
    const inner = this.chain(node, rest, family)
    // The call a CASE stands for, recorded among parse facts, is that CASE's other form. Where the
    // pass simplified only the argument it reads as its test value, the CASE reads that instead.
    if ('parsedCall' in outer && outer.parsedCall === next) {
      if (inner === this.plain(next)) return plain
      if (
        outer.kind === 'case' &&
        plain.kind === 'case' &&
        plain.scrutinee !== undefined &&
        next.kind === 'call' &&
        inner.kind === 'call' &&
        inner.call.signature === next.call.signature &&
        next.operands.length === 1 &&
        inner.operands.length === 1 &&
        outer.scrutinee?.expression === next.operands[0]
      )
        return { ...plain, scrutinee: { ...plain.scrutinee, expression: inner.operands[0]! } }
    }
    return relabelled(fit(inner, familyOf(plain) ?? family), irType(plain))
  }

  // The constant standing in place of the bound node.
  constant(node: SimplifiedConstant, slot: IrNode | undefined): IrNode {
    const type = slot === undefined ? node.type : irType(this.plain(slot))
    const value = node.value
    switch (value.kind) {
      case 'literal':
        return relabelled(this.plain(value.literal), type)
      case 'computed':
        return relabelled(value.value.expression, type)
      case 'made': {
        if (value.isNull) {
          const none = type === null ? null : typedNull(baseOf(type))
          if (none === null) throw new Unlowerable(`a NULL of ${type}`)
          return none
        }
        if (value.truth === null) throw new Unlowerable('a made constant that is no boolean')
        return relabelled(
          { kind: 'certain', expression: { kind: 'boolean', type: bool, value: value.truth } },
          type,
        )
      }
      case 'not-computed':
        if (node.from === undefined) {
          // A constant the server holds whose value only the database has stays as it is bound.
          const held = node.origins[0]
          if (held?.kind === 'uncertain' && 'literal' in held && held.literal === true)
            return relabelled(this.plain(held), type)
          throw new Unlowerable('a constant not computed')
        }
        // Over constants alone, the execution the constant stands for.
        return relabelled(
          this.closed ? this.closedRoot(node.from) : this.lower(node.from, slot, 'scalar'),
          type,
        )
    }
  }

  private build(node: Simplified, slot: IrNode | undefined, family: Family): IrNode {
    // The array an IN list compares its members as stands for no bound node of its own.
    const own = slot?.kind === 'membership' && node.type !== bool ? undefined : slot
    if (own?.kind === 'membership' && !this.fresh.has(own) && node.kind !== 'array')
      return this.membership(node, own, family)
    switch (node.kind) {
      case 'constant':
        return node.value.kind === 'literal'
          ? own === undefined || own === node.value.literal
            ? this.plain(node.value.literal)
            : relabelled(this.plain(node.value.literal), irType(this.plain(own)))
          : this.constant(node, own)
      case 'var':
      case 'param':
        // A whole row the table's Var stands for is bound as a row of its columns.
        if (own?.kind === 'composite-constructor' && own.wholeRow) return this.plain(own)
        if (own?.kind === 'session-value') return this.plain(own)
        if (own?.kind === 'certain' && 'executed' in own && own.executed) return this.plain(own)
        if (own?.kind === 'uncertain' && 'preparation' in own && own.preparation === 'runtime')
          return this.plain(own)
        if (own?.kind !== 'input') throw new Unlowerable('a column without its bound node')
        return this.plain(own)
      case 'sublink':
        return this.sublink(node, own)
      case 'call':
        return this.call(node, own)
      case 'relabel': {
        const cast = kindOf(own, 'call')
        if (
          cast !== null &&
          cast.operands.length === 1 &&
          (cast.call.signature === null || cast.parsed?.form === 'none')
        ) {
          const plain = this.plain(cast)
          const inner = this.lower(node.operand, cast.operands[0], 'scalar')
          return inner === plain.operands[0]
            ? plain
            : { ...plain, operands: [inner as EvalExpression] }
        }
        // A bound conversion the parser builds as a RelabelType over its operand.
        const conversion = kindOf(own, 'xml-operation') ?? kindOf(own, 'array-typmod')
        if (
          conversion !== null &&
          node.origins.includes(conversion) &&
          !standsFor(node.operand, conversion)
        )
          return this.withOperand(conversion, node.operand)
        // A node of the parser's the bound tree has none of: its operand stands where it stood.
        return relabelled(this.lower(node.operand, own, family), node.type)
      }
      case 'coerce-io':
        return this.coerceViaIo(node, own)
      case 'coerce-domain': {
        const cast = kindOf(own, 'domain-cast')
        if (cast === null) throw new Unlowerable('a domain check without its bound node')
        return this.withOperand(cast, node.operand)
      }
      case 'convert-row': {
        const conversion = kindOf(own, 'composite-coerce')
        if (conversion === null)
          throw new Unlowerable('a row type conversion without its bound node')
        if (node.through === undefined) return this.withOperand(conversion, node.operand)
        // Converted directly from the innermost row: each field read through every mapping.
        let mapping = this.plain(conversion).mapping
        for (const step of node.through) {
          if (step.kind !== 'composite-coerce') continue
          const inner = this.plain(step).mapping
          mapping =
            mapping === null || inner === null ? null : mapping.map((index) => inner[index]!)
        }
        return {
          ...this.plain(conversion),
          mapping,
          operand: this.lower(node.operand, undefined, 'scalar') as EvalExpression,
        }
      }
      case 'array-coerce': {
        const cast =
          kindOf(own, 'array-coerce') ??
          kindOf(own, 'array-io-coerce') ??
          kindOf(own, 'array-domain-coerce') ??
          kindOf(own, 'array-typmod')
        if (cast === null) throw new Unlowerable('an array cast without its bound node')
        return this.withOperand(cast, node.operand)
      }
      case 'bool':
        return this.boolean(node, own, family)
      case 'case':
        return this.conditional(node, own)
      case 'coalesce': {
        const bound = kindOf(own, 'coalesce')
        if (bound === null) throw new Unlowerable('a COALESCE without its bound node')
        return this.subsequence(bound, node.operands)
      }
      case 'minmax': {
        const bound = kindOf(own, 'minmax')
        if (bound === null || bound.operands.length !== node.operands.length)
          throw new Unlowerable('GREATEST or LEAST without its bound node')
        return this.withOperands(bound, node.operands)
      }
      case 'array': {
        const bound = kindOf(own, 'array-constructor')
        if (bound !== null && bound.operands.length === node.operands.length)
          return this.withOperands(bound, node.operands)
        const elementType = arrayLikeElementType(node.type)
        if (elementType === null) throw new Unlowerable('an array of a type not known')
        return {
          kind: 'array-constructor',
          type: node.type as Extract<EvalExpression, { kind: 'array-constructor' }>['type'],
          elementType,
          multidimensional: false,
          operands: node.operands.map(
            (operand) => this.lower(operand, undefined, 'scalar') as EvalExpression,
          ),
        }
      }
      case 'row': {
        const bound = kindOf(own, 'composite-constructor')
        if (bound?.physical !== undefined) return this.storedRow(bound, node.operands)
        // The NULLs of dropped attributes stand for no bound field.
        const fields = node.columns?.map((position) => node.operands[position]!) ?? node.operands
        if (bound === null || bound.operands.length !== fields.length)
          throw new Unlowerable('a row constructor without its bound node')
        return this.withOperands(bound, fields)
      }
      case 'null-test':
        return this.nullTest(node, own)
      case 'boolean-test': {
        const bound = kindOf(own, 'eval-test')
        if (bound === null) throw new Unlowerable('a boolean test without its bound node')
        const plain = this.plain(bound)
        const operand = this.lower(node.operand, bound.operand, 'bool') as EvalBoolExpression
        return operand === plain.operand &&
          node.test === plain.test &&
          node.negated === plain.negated
          ? plain
          : { ...plain, test: node.test, negated: node.negated, operand }
      }
      case 'distinct': {
        const bound = kindOf(own, 'distinct')
        if (bound === null || bound.negated)
          throw new Unlowerable('a distinct test without its bound node')
        return this.withOperands(bound, node.operands)
      }
      case 'nullif': {
        const bound = kindOf(own, 'nullif')
        if (bound === null) throw new Unlowerable('a NULLIF without its bound node')
        return this.withOperands(bound, node.operands)
      }
      case 'scalar-array-op':
        return this.arrayComparison(node, own)
      case 'subscript': {
        const bound = kindOf(own, 'array-subscript')
        if (
          bound === null ||
          bound.upper.length !== node.upper.length ||
          bound.lower.length !== node.lower.length
        )
          throw new Unlowerable('a subscript without its bound node')
        const plain = this.plain(bound)
        const index = (items: readonly (Simplified | null)[], slots: readonly (IrNode | null)[]) =>
          items.map((item, at) =>
            item === null
              ? null
              : (this.lower(item, slots[at] ?? undefined, 'scalar') as EvalExpression),
          )
        const operand = this.lower(node.operand, bound.operand, 'scalar') as EvalExpression
        const upper = index(node.upper, bound.upper)
        const lower = index(node.lower, bound.lower)
        return operand === plain.operand &&
          upper.every((item, at) => item === plain.upper[at]) &&
          lower.every((item, at) => item === plain.lower[at])
          ? plain
          : { ...plain, operand, upper, lower }
      }
      case 'field': {
        const bound = kindOf(own, 'composite-field')
        if (bound === null) throw new Unlowerable('a field selection without its bound node')
        return this.withOperand(bound, node.operand)
      }
      case 'row-compare': {
        const bound = kindOf(own, 'row-compare')
        if (bound === null || bound.pairs.length !== node.left.length)
          throw new Unlowerable('a row comparison without its bound node')
        const plain = this.plain(bound)
        let changed = false
        const pairs = bound.pairs.map((pair, at) => {
          const operands = [
            this.lower(node.left[at]!, pair.operands[0], 'scalar'),
            this.lower(node.right[at]!, pair.operands[1], 'scalar'),
          ] as const
          const kept = plain.pairs[at]!
          if (operands[0] === kept.operands[0] && operands[1] === kept.operands[1]) return kept
          changed = true
          return { ...kept, operands: operands as unknown as typeof kept.operands }
        })
        return changed ? { ...plain, pairs } : plain
      }
      case 'xml': {
        const operation = kindOf(own, 'xml-operation')
        if (operation !== null && node.operands.length === 1)
          return this.withOperand(operation, node.operands[0]!)
        const bound = kindOf(own, 'xml-constructor')
        if (bound === null || bound.operands.length !== node.operands.length)
          throw new Unlowerable('an XML constructor without its bound node')
        return this.withOperands(bound, node.operands)
      }
      case 'case-test': {
        const value = this.tested.at(-1)
        if (value === undefined) throw new Unlowerable('a CASE placeholder outside its CASE')
        return value
      }
      case 'unknown':
        throw new Unlowerable(`a ${node.kind} node`)
    }
  }

  // A stored row constructor whose fields, a dropped column's included, the pass simplified: each
  // field of a column stands where the same physical field stood.
  private storedRow(
    bound: Extract<IrNode, { kind: 'composite-constructor' }>,
    fields: readonly Simplified[],
  ): IrNode {
    const physical = bound.physical!
    if (physical.operands.length !== fields.length)
      throw new Unlowerable('a stored row constructor without its bound node')
    const plain = this.plain(bound)
    const lowered = fields.map(
      (field, at) => this.lower(field, physical.operands[at], 'scalar') as EvalExpression,
    )
    if (lowered.every((item, at) => item === plain.physical!.operands[at])) return plain
    return {
      ...plain,
      operands: bound.operands.map((operand, at) => {
        const position = physical.operands.indexOf(operand)
        return position < 0 ? plain.operands[at]! : lowered[position]!
      }),
      physical: { ...plain.physical!, operands: lowered },
    }
  }

  private withOperand<T extends IrNode & { readonly operand: EvalExpression }>(
    bound: T,
    operand: Simplified,
  ): IrNode {
    const plain = this.plain(bound)
    const lowered = this.lower(operand, bound.operand, 'scalar')
    return lowered === plain.operand ? plain : ({ ...plain, operand: lowered } as IrNode)
  }

  private withOperands<T extends IrNode & { readonly operands: readonly EvalExpression[] }>(
    bound: T,
    operands: readonly Simplified[],
  ): IrNode {
    const plain = this.plain(bound)
    const lowered = operands.map((operand, at) => this.lower(operand, bound.operands[at], 'scalar'))
    return lowered.every((item, at) => item === plain.operands[at])
      ? plain
      : ({ ...plain, operands: lowered } as IrNode)
  }

  // The arguments the pass kept of a bound node's, in their order.
  private subsequence<T extends IrNode & { readonly operands: readonly EvalExpression[] }>(
    bound: T,
    operands: readonly Simplified[],
  ): IrNode {
    const plain = this.plain(bound)
    let next = 0
    const lowered = operands.map((operand) => {
      let at = next
      while (at < bound.operands.length && !standsFor(operand, bound.operands[at]!)) at++
      if (at === bound.operands.length) throw new Unlowerable('an argument without its bound node')
      next = at + 1
      return this.lower(operand, bound.operands[at], 'scalar')
    })
    return lowered.length === plain.operands.length &&
      lowered.every((item, at) => item === plain.operands[at])
      ? plain
      : ({ ...plain, operands: lowered } as IrNode)
  }

  private lowerFunctionRows(source: PlannedFunctionRows): FunctionRows {
    if (source.kind === 'series') {
      return {
        kind: 'series',
        type: source.type,
        start: this.lower(source.start.simplified, source.start.bound, 'scalar') as EvalExpression,
        finish: this.lower(
          source.finish.simplified,
          source.finish.bound,
          'scalar',
        ) as EvalExpression,
        step: this.lower(source.step.simplified, source.step.bound, 'scalar') as EvalExpression,
      }
    }
    return {
      kind: 'unnest',
      elementType: source.elementType,
      array: this.lower(source.array.simplified, source.array.bound, 'scalar') as EvalExpression,
    }
  }

  private lowerRowSet(planned: PlannedRowSet): RowSet {
    const source: RowSet['source'] =
      planned.source.kind === 'rows'
        ? {
            kind: 'rows',
            rows: planned.source.rows.map((row) =>
              row.map(
                (cell) => this.lower(cell.simplified, cell.bound, 'scalar') as EvalExpression,
              ),
            ),
          }
        : this.lowerFunctionRows(planned.source)
    const lowerFilter = (
      clauses: readonly { readonly simplified: Simplified; readonly bound?: EvalExpression }[],
    ): EvalExpression | null => {
      if (clauses.length === 0) return null
      if (clauses.length === 1) {
        const only = clauses[0]!
        return this.lower(only.simplified, only.bound, 'scalar') as EvalExpression
      }
      const operands = clauses.map(
        (clause) => this.lower(clause.simplified, clause.bound, 'bool') as EvalBoolExpression,
      )
      return {
        kind: 'check',
        type: bool,
        expression: { kind: 'eval-boolean-logic', operation: 'and', operands },
      }
    }
    const oneTimeFilter = planned.oneTimeFilter
      ? (this.lower(
          planned.oneTimeFilter.simplified,
          planned.oneTimeFilter.bound,
          'scalar',
        ) as EvalExpression)
      : undefined
    const filter = lowerFilter(planned.filters)
    const expand = planned.expand
      ? {
          column: planned.expand.column,
          source: this.lowerFunctionRows(planned.expand.source),
        }
      : undefined
    const aggregates = planned.aggregates?.map((agg) => ({
      name: agg.name,
      type: agg.type,
      state: agg.state,
      transition: this.plain(agg.transition),
      initial: agg.initial ? this.plain(agg.initial) : null,
      final: agg.final ? this.plain(agg.final) : null,
      arguments: agg.arguments.map(
        (arg) => this.lower(arg.simplified, arg.bound, 'scalar') as EvalExpression,
      ),
    }))
    const limit = planned.limit
      ? {
          offset: planned.limit.offset
            ? (this.lower(
                planned.limit.offset.simplified,
                planned.limit.offset.bound,
                'scalar',
              ) as EvalExpression)
            : null,
          count: planned.limit.count
            ? (this.lower(
                planned.limit.count.simplified,
                planned.limit.count.bound,
                'scalar',
              ) as EvalExpression)
            : null,
        }
      : undefined
    const union = planned.union?.map((arm) => this.lowerRowSet(arm))
    const setOperation = planned.setOperation
      ? {
          operation: planned.setOperation.operation,
          all: planned.setOperation.all,
          arms: planned.setOperation.arms.map((arm) => this.lowerRowSet(arm)) as [RowSet, RowSet],
          keys: planned.setOperation.keys.map((key) => this.plain(key)),
        }
      : undefined
    const order = planned.order
      ? {
          extras: planned.order.extras.map(
            (extra) => this.lower(extra.simplified, extra.bound, 'scalar') as EvalExpression,
          ),
          keys: planned.order.keys.map((key) => this.plain(key)),
          ...(planned.order.distinct ? { distinct: planned.order.distinct } : {}),
        }
      : undefined
    const junk = planned.junk?.map(
      (item) => this.lower(item.simplified, item.bound, 'scalar') as EvalExpression,
    )
    const targets = planned.targets.map(
      (target) => this.lower(target.simplified, target.bound, 'scalar') as EvalExpression,
    )
    return {
      columns: planned.columns,
      source,
      ...(oneTimeFilter ? { oneTimeFilter } : {}),
      filter,
      ...(expand ? { expand } : {}),
      ...(aggregates ? { aggregates } : {}),
      ...(limit ? { limit } : {}),
      ...(union ? { union } : {}),
      ...(setOperation ? { setOperation } : {}),
      ...(order ? { order } : {}),
      ...(planned.lazy ? { lazy: planned.lazy } : {}),
      ...(planned.firstOnly ? { firstOnly: planned.firstOnly } : {}),
      ...(planned.postponed ? { postponed: planned.postponed } : {}),
      ...(planned.expandAfterSort ? { expandAfterSort: planned.expandAfterSort } : {}),
      ...(junk ? { junk } : {}),
      targets,
    }
  }

  private sublink(node: Extract<Simplified, { kind: 'sublink' }>, own: IrNode | undefined): IrNode {
    const bound = kindOf(own, 'sublink')
    if (bound === null) throw new Unlowerable('a subquery without its bound node')
    const plain = this.plain(bound)
    const rows = node.plannedRows ? this.lowerRowSet(node.plannedRows) : plain.rows
    // A subquery its own planning leaves uncorrelated runs as an initplan.
    const withRows = rows === plain.rows ? plain : { ...plain, rows }
    const kept =
      node.initPlan && !withRows.initPlan ? { ...withRows, initPlan: true as const } : withRows
    if (node.comparison === null) return kept
    if (bound.combine === undefined || kept.combine === undefined)
      throw new Unlowerable('a subquery comparison without its bound node')
    const comparison = this.lower(node.comparison, bound.combine.comparison, 'scalar')
    return comparison === kept.combine.comparison
      ? kept
      : { ...kept, combine: { ...kept.combine, comparison: comparison as EvalExpression } }
  }

  private call(node: CallNode, own: IrNode | undefined): IrNode {
    if (node.strict !== undefined) return this.userCall(node)
    const coercion = this.coercion(node, own)
    if (coercion !== null) return coercion
    const bound = kindOf(own, 'call')
    // A call whose bound operands convert the arguments the parser passes: kept as bound where
    // the pass left those arguments as they are.
    if (bound?.parsedOperands !== undefined && bound.call.signature === node.call.signature) {
      const written = bound.parsedOperands
      if (
        written.length === node.operands.length &&
        node.operands.every(
          (operand, at) => this.lower(operand, written[at], 'scalar') === this.plain(written[at]),
        )
      )
        return this.plain(bound)
      throw new Unlowerable('a call over arguments the bound call converts')
    }
    if (
      bound !== null &&
      bound.call.signature === node.call.signature &&
      bound.operands.length === node.operands.length
    )
      return this.withOperands(bound, node.operands)
    // A bound node of its own kind that the parser builds as this call: its arguments stand where
    // the bound node's operands stood.
    const xml = kindOf(own, 'xml-operation')
    if (xml !== null && node.origins.includes(xml) && node.operands.length === 1)
      return this.withOperand(xml, node.operands[0]!)
    const range = kindOf(own, 'captured-range-call')
    if (range !== null && node.origins.includes(range)) {
      if (range.expanded) {
        if (node.operands.length !== 1)
          throw new Unlowerable('a variadic range call without its ranges')
        const array = node.operands[0]!
        const members =
          array.kind === 'array'
            ? array.operands
            : array.kind === 'constant' && array.from?.kind === 'array'
              ? array.from.operands
              : null
        if (members === null || members.length !== range.operands.length)
          throw new Unlowerable('a variadic range call without its ranges')
        return this.withOperands(range, members)
      }
      if (range.operands.length !== node.operands.length)
        throw new Unlowerable('a range call without its arguments')
      return this.withOperands(range, node.operands)
    }
    // A call the pass made: each argument stands where its own bound node stood.
    return {
      kind: 'call',
      call: this.plain(node.call),
      operands: node.operands.map(
        (operand) => this.lower(operand, undefined, 'scalar') as EvalExpression,
      ),
    }
  }

  // A call of a SQL function of the deployment's that the server keeps: its arguments computed in
  // order, NULL for a NULL argument of a strict one without its body run, and otherwise its body
  // over them as its query's plan computes it, or the error planning it fails with. Where the plan
  // the plan cache runs the query with decides the value, or the body waits on the database, the
  // value is the database's.
  private userCall(node: CallNode): IrNode {
    const called = node.called
    if (called === undefined)
      throw new Unlowerable(`a call of ${node.call.signature}, which the server keeps`)
    if (called.kind === 'refused') throw new Unlowerable(called.detail)
    const args = node.operands.map(
      (operand) => fit(this.lower(operand, undefined, 'scalar'), 'scalar') as EvalExpression,
    )
    const unknown = (waits: readonly Wait[]): EvalExpression => ({
      kind: 'uncertain',
      type: node.type,
      reason: 'context',
      ...(waits.length > 0 ? { waits } : {}),
    })
    const planCache: Wait = { kind: 'session-state', state: 'plan-cache' }
    const planned = plannedExpression(called.plan, {
      withFacts: called.body as EvalBoolExpression,
      plain: null,
    })
    // Whether the custom plans can compute the call otherwise than the generic plan; null where
    // that is not told. plan_cache_mode forcing the generic plan leaves no custom one.
    const divergent =
      called.planCacheMode === 'force_generic_plan'
        ? false
        : called.custom === 'maybe'
          ? null
          : called.custom.some(diverges)
    // Forced to custom plans that may compute otherwise, or leave out what the generic plan's
    // run computes, each call computes what its custom plan computes while it is planned, then
    // runs the generic plan's tree with what that plan puts in place of its nodes.
    const custom =
      called.planCacheMode === 'force_custom_plan' &&
      (divergent !== false || called.customPass?.drops === true)
    const customFirst = custom ? customPlanFirst(called) : null
    if (custom && customFirst === null)
      throw new Unlowerable(`the custom plans of ${node.call.signature}`)
    // The body is computed under the function's SET clause entries, and each argument in it under
    // the caller's settings.
    const settings = called.settings
    const underSettings = (value: EvalExpression): EvalExpression =>
      settings.length === 0
        ? value
        : {
            kind: 'routine-settings',
            type: irType(value) as ScalarType,
            settings,
            operand: value,
          }
    const fromCaller = (arg: EvalExpression): EvalExpression =>
      settings.length === 0
        ? arg
        : { kind: 'caller-settings', type: irType(arg) as ScalarType, operand: arg }
    let value: EvalExpression
    const parsed =
      planned.kind === 'undecided' && planned.reason === 'database' && args[0] !== undefined
        ? parsedBeforeFailure(called.body, fromCaller(args[0]))
        : null
    const unparsed = parsed === null ? null : raising(underSettings(parsed), node.type)
    if (unparsed !== null) {
      value = (unparsed.kind === 'eval-scalar' ? unparsed.expression : unparsed) as EvalExpression
    } else if (planned.kind === 'undecided') {
      if (planned.reason !== 'database')
        throw new Unlowerable(`the body of ${node.call.signature}: ${planned.detail}`)
      value = unknown([
        ...(planned.waits ?? []),
        ...(divergent === true && customFirst === null ? [planCache] : []),
      ])
    } else if (divergent !== false && customFirst === null) value = unknown([planCache])
    else if (planned.kind === 'raises') {
      // The failure is the call's, computed where the call runs; an error the server raises
      // while it parses the body is raised there as it is.
      const part =
        planned.failing === null
          ? parseFailure(planned.error)
          : args[0] === undefined
            ? null
            : deferredFailure(planned.failing, fromCaller(args[0]))
      const failing =
        part === null ? null : raising(underSettings(part as EvalExpression), node.type)
      if (failing === null)
        throw new Unlowerable(`the failure planning the body of ${node.call.signature}`)
      value = (failing.kind === 'eval-scalar' ? failing.expression : failing) as EvalExpression
    } else {
      const body =
        customFirst === null ? (fit(planned.expression, 'scalar') as EvalExpression) : customFirst
      value = relabelled(
        underSettings(
          withArguments(
            body,
            new Map(called.parameters.map((name, at) => [name, fromCaller(args[at]!)])),
          ) as EvalExpression,
        ),
        node.type,
      ) as EvalExpression
    }
    if (node.strict && node.operands.length > 0) {
      const none = typedNull(baseOf(node.type))
      if (none === null) throw new Unlowerable(`a NULL of ${node.type}`)
      value = {
        kind: 'case',
        type: baseOf(node.type),
        branches: args.map((arg) => ({
          when: { kind: 'null-test', type: bool, negated: false, datum: true, operand: arg },
          then: none,
        })),
        otherwise: value,
      } as EvalExpression
    }
    // Every argument is computed before the call, whatever the body reads of it.
    const first = args.filter((arg) => arg.kind !== 'input' && arg.kind !== 'certain')
    if (first.length === 0) return value
    const ordered = computedFirst(first, { kind: 'eval-scalar', expression: value })
    if (ordered === null) throw new Unlowerable(`a NULL of ${node.type}`)
    return fit(ordered, 'scalar')
  }

  // A cast through text arrives as its output function, then its input function over the text.
  // The output is computed as the bound cast to text computes it; the input as the bound cast
  // computes it from that text, a cast to text taking the text itself.
  private coercion(node: CallNode, own: IrNode | undefined): IrNode | null {
    const unknownSource = unknownSourceCast(own)
    if (
      unknownSource !== null &&
      node.call.kind === 'function' &&
      (node.type === 'pg_catalog.cstring' || node.operands[0]?.type === 'pg_catalog.cstring')
    )
      return node.type === 'pg_catalog.cstring'
        ? this.lower(node.operands[0]!, unknownSource.operands[0], 'scalar')
        : this.text(node.operands[0]!)
    if (
      own === undefined ||
      !(
        own.kind.endsWith('-to-text') ||
        own.kind.startsWith('text-to-') ||
        own.kind === 'refcursor-text-coercion'
      ) ||
      node.call.kind !== 'function' ||
      !(node.type === 'pg_catalog.cstring' || node.operands[0]?.type === 'pg_catalog.cstring')
    )
      return null
    const cast = this.plain(own) as IrNode
    if (!('operand' in cast)) throw new Unlowerable('a cast through text without its operand')
    // The input function is called with no type modifier, which a bound cast that applies one in
    // its input does not compute.
    if ('inputModifier' in cast && cast.inputModifier !== undefined && cast.inputModifier !== -1)
      throw new Unlowerable('a cast through text applying a type modifier')
    if (node.type === 'pg_catalog.cstring') {
      const value = this.lower(node.operands[0]!, undefined, 'scalar') as EvalExpression
      // A type without a binary cast to text, such as refcursor, may share text's output
      // function; its value is no text to relabel.
      const type = irType(value)
      if (
        storedTextOutputs.has(node.call.signature) &&
        (type === 'pg_catalog.text' ||
          (type !== null && builtinCast(type, 'pg_catalog.text')?.method === 'b'))
      )
        return type === 'pg_catalog.text'
          ? value
          : {
              kind: 'call',
              call: { kind: 'cast', signature: null, type: 'pg_catalog.text' },
              operands: [value],
            }
      // The operand may stand for the bound conversion to text as well, which then is the text.
      if (textOutputs.has(value.kind)) return value
      // The bound conversion to text that calls this output function, its own or the one its
      // input conversion reads, is computed as it is over the lowered operand.
      if (textOutputs.has(cast.kind)) return { ...cast, operand: value } as IrNode
      const read = (cast as { readonly operand: EvalExpression }).operand
      if (textOutputs.has(read.kind) && 'operand' in read)
        return { ...this.plain(read), operand: value } as IrNode
      return {
        kind: 'io-to-text',
        type: 'pg_catalog.text',
        operand: value,
        output: node.call.signature,
      }
    }
    // A conversion to text is the text its input function reads.
    const text = this.text(node.operands[0]!)
    return irType(cast) === 'pg_catalog.text' ? text : ({ ...cast, operand: text } as IrNode)
  }

  // The text an output function computed, which stands as text, not as the cstring the pass
  // types it.
  private text(output: Simplified): EvalExpression {
    if (output.kind !== 'constant') throw new Unlowerable('an output function not executed')
    if (output.value.kind === 'computed') return output.value.value.expression as EvalExpression
    if (output.value.kind === 'not-computed' && output.from?.kind === 'call')
      return this.call(output.from, output.from.origins[0]) as EvalExpression
    throw new Unlowerable('an output function not computed')
  }

  private coerceViaIo(
    node: Extract<Simplified, { kind: 'coerce-io' }>,
    own: IrNode | undefined,
  ): IrNode {
    const unknownSource = unknownSourceCast(own)
    if (unknownSource !== null)
      return node.operand.type === 'pg_catalog.cstring'
        ? this.text(node.operand)
        : this.withOperands(unknownSource, [node.operand])
    if (own === undefined || !('operand' in own))
      throw new Unlowerable('a cast through text without its bound node')
    const bound = own as IrNode & { readonly operand: EvalExpression }
    if (node.operand.type !== 'pg_catalog.cstring') return this.withOperand(bound, node.operand)
    // The output function folded; the input function runs over its text.
    const text = this.text(node.operand)
    return irType(bound) === 'pg_catalog.text'
      ? text
      : ({ ...this.plain(bound), operand: text } as IrNode)
  }

  private boolean(
    node: Extract<Simplified, { kind: 'bool' }>,
    own: IrNode | undefined,
    family: Family,
  ): IrNode {
    const logic = kindOf(own, 'boolean-logic') ?? kindOf(own, 'eval-boolean-logic')
    if (
      logic !== null &&
      logic.operation === node.operation &&
      logic.operands.length === node.operands.length &&
      node.operands.every((operand, at) => standsFor(operand, logic.operands[at]!))
    ) {
      const inner: Family = logic.kind === 'eval-boolean-logic' ? 'bool' : 'scalar'
      const plain = this.plain(logic)
      const operands = node.operands.map((operand, at) =>
        this.lower(operand, logic.operands[at], inner),
      )
      return operands.every((item, at) => item === plain.operands[at])
        ? plain
        : ({ ...plain, operands } as IrNode)
    }
    // IS NOT DISTINCT FROM is the parser's NOT over IS DISTINCT FROM.
    const negated = kindOf(own, 'distinct')
    const operand = node.operands[0]
    if (
      node.operation === 'not' &&
      negated !== null &&
      negated.negated &&
      operand?.kind === 'distinct'
    ) {
      const plain = this.plain(negated)
      const operands = operand.operands.map((item, at) =>
        this.lower(item, negated.operands[at], 'scalar'),
      )
      return operands.every((item, at) => item === plain.operands[at])
        ? plain
        : { ...plain, operands: operands as unknown as typeof plain.operands }
    }
    // An AND or OR the pass flattened from nested ones of the bound tree: each argument stands
    // where its bound argument stood, inside the nesting the bound tree has.
    if (logic !== null && logic.operation === node.operation && node.operation !== 'not') {
      const leaves = clauseLeaves(logic, node.operation)
      if (
        leaves.length === node.operands.length &&
        node.operands.every((operand, at) => standsFor(operand, leaves[at]!.node))
      ) {
        const lowered = new Map(
          leaves.map((leaf, at) => [
            leaf.node,
            this.lower(node.operands[at]!, leaf.node, leaf.family),
          ]),
        )
        return this.nested(logic, node.operation, lowered)
      }
    }
    const inner: Family = own === undefined ? family : (familyOf(own) ?? family)
    const operands = node.operands.map((item) => this.lower(item, undefined, inner))
    if (node.operation === 'not')
      return inner === 'bool'
        ? {
            kind: 'eval-boolean-logic',
            operation: 'not',
            operands: operands as EvalBoolExpression[],
          }
        : {
            kind: 'boolean-logic',
            type: bool,
            operation: 'not',
            operands: operands as EvalExpression[],
          }
    // The bound tree joins its arguments two at a time.
    return operands.slice(1).reduce(
      (left, right): IrNode =>
        inner === 'bool'
          ? {
              kind: 'eval-boolean-logic',
              operation: node.operation,
              operands: [left as EvalBoolExpression, right as EvalBoolExpression],
            }
          : {
              kind: 'boolean-logic',
              type: bool,
              operation: node.operation,
              operands: [left as EvalExpression, right as EvalExpression],
            },
      operands[0]!,
    )
  }

  // A bound AND or OR chain with its arguments replaced by their images, the very chain where none
  // changed.
  private nested(
    node: IrNode,
    operation: 'and' | 'or',
    lowered: ReadonlyMap<IrNode, IrNode>,
  ): IrNode {
    const leaf = lowered.get(node)
    if (leaf !== undefined) return leaf
    const plain = this.plain(node)
    if (node.kind === 'eval-scalar' || node.kind === 'check') {
      const inner = this.nested(node.expression, operation, lowered)
      return inner === this.plain(node.expression)
        ? plain
        : ({ ...plain, expression: inner } as IrNode)
    }
    const logic = node as Extract<IrNode, { kind: 'boolean-logic' | 'eval-boolean-logic' }>
    const operands = logic.operands.map((operand) => this.nested(operand, operation, lowered))
    return operands.every((item, at) => item === this.plain(logic.operands[at]!))
      ? plain
      : ({ ...plain, operands } as IrNode)
  }

  private conditional(
    node: Extract<Simplified, { kind: 'case' }>,
    own: IrNode | undefined,
  ): IrNode {
    const bound = kindOf(own, 'case') ?? kindOf(own, 'eval-case')
    if (bound === null) throw new Unlowerable('a CASE without its bound node')
    const family: Family = bound.kind === 'eval-case' ? 'bool' : 'scalar'
    const plain = this.plain(bound)
    const scrutinee = bound.kind === 'case' ? bound.scrutinee : undefined
    let next = 0
    const positions = node.branches.map((branch) => {
      let at = next
      while (at < bound.branches.length && !standsFor(branch.condition, bound.branches[at]!.when))
        at++
      if (at === bound.branches.length) throw new Unlowerable('a WHEN without its bound node')
      next = at + 1
      return at
    })
    const selected = standsFor(node.otherwise, bound.otherwise)
      ? bound.otherwise
      : bound.branches.find((branch) => standsFor(node.otherwise, branch.then))?.then
    if (selected === undefined) throw new Unlowerable('a CASE result without its bound node')
    const otherwise = this.lower(node.otherwise, selected, family)
    const results = node.branches.map((branch, index) =>
      this.lower(branch.result, bound.branches[positions[index]!]!.then, family),
    )
    // Each WHEN of a simple CASE still compares the test value with the WHEN's value.
    const compared = node.branches.every((branch, index) => {
      const condition = branch.condition
      const equality = (
        bound.branches[positions[index]!] as { equality?: { signature: string | null } }
      ).equality
      return (
        condition.kind === 'call' &&
        condition.operands.length === 2 &&
        equality !== undefined &&
        condition.call.signature === equality.signature
      )
    })
    // A stored CASE keeps its test value bound once, each WHEN reading it by the binding's name.
    if (
      scrutinee?.binding !== undefined &&
      plain.kind === 'case' &&
      plain.scrutinee?.binding !== undefined &&
      node.arg !== null
    ) {
      const value = this.lower(node.arg, scrutinee.expression, 'scalar') as EvalExpression
      const type = irType(plain.scrutinee.expression)
      if (type === null) throw new Unlowerable('a CASE test value of a type not known')
      this.tested.push({ kind: 'input', type, name: plain.scrutinee.binding } as EvalExpression)
      try {
        return {
          ...plain,
          scrutinee: { ...plain.scrutinee, expression: value },
          branches: node.branches.map((branch, index) => ({
            when: this.lower(
              branch.condition,
              bound.branches[positions[index]!]!.when,
              'scalar',
            ) as EvalExpression,
            then: results[index] as EvalExpression,
          })),
          otherwise: otherwise as EvalExpression,
        }
      } finally {
        this.tested.pop()
      }
    }
    if (
      scrutinee !== undefined &&
      plain.kind === 'case' &&
      bound.kind === 'case' &&
      (!compared || this.searchedCases.has(node))
    )
      return this.searched(node, bound, plain, results, otherwise)
    let changed = false
    const branches = node.branches.map((branch, index) => {
      const at = positions[index]!
      const written = bound.branches[at]!
      const kept = plain.branches[at]!
      const when =
        scrutinee !== undefined
          ? this.lower(
              (branch.condition as Extract<Simplified, { kind: 'call' }>).operands[1]!,
              written.when,
              'scalar',
            )
          : this.lower(branch.condition, written.when, family)
      const then = results[index]!
      if (when === kept.when && then === kept.then) return kept
      changed = true
      return { ...kept, when, then }
    })
    let test = plain.kind === 'case' ? plain.scrutinee : undefined
    if (scrutinee !== undefined && bound.kind === 'case' && plain.kind === 'case') {
      const value = this.testValue(node, bound)
      if (value !== null && value.lowered !== this.plain(value.slot)) {
        if (value.slot !== scrutinee.expression)
          throw new Unlowerable('a CASE test value the pass changed')
        test = { ...plain.scrutinee!, expression: value.lowered as EvalExpression }
      }
    }
    if (
      !changed &&
      branches.length === plain.branches.length &&
      otherwise === plain.otherwise &&
      test === (plain.kind === 'case' ? plain.scrutinee : undefined)
    )
      return plain
    return {
      ...plain,
      ...(test !== undefined ? { scrutinee: test } : {}),
      branches,
      otherwise,
    } as IrNode
  }

  // What the run builds with a CASE placeholder reading the given test value.
  withTested<T>(value: IrNode, run: () => T): T {
    this.tested.push(value)
    try {
      return run()
    } finally {
      this.tested.pop()
    }
  }

  // The test value of a simple CASE as the pass left it, lowered at the bound node it stands for:
  // the written one, or the constant every comparison kept reads in its place.
  private testValue(
    node: Extract<Simplified, { kind: 'case' }>,
    bound: Extract<IrNode, { kind: 'case' }>,
  ): { readonly slot: IrNode; readonly lowered: IrNode } | null {
    const scrutinee = bound.scrutinee!
    const coerced = scrutinee.expression
    if (node.arg !== null) {
      const legacy =
        scrutinee.parsedOperand === undefined &&
        coerced.kind === 'call' &&
        coerced.call.signature === null &&
        coerced.parsed === undefined &&
        (coerced.omitted ?? []).length === 0
      const argument =
        scrutinee.parsedOperand ??
        (legacy
          ? (coerced as { readonly operands: readonly EvalExpression[] }).operands[0]!
          : coerced)
      return { slot: argument, lowered: this.lower(node.arg, argument, 'scalar') }
    }
    const first = node.branches[0]?.condition
    const value = first?.kind === 'call' ? first.operands[0] : undefined
    if (value === undefined) return null
    if (value.kind !== 'constant') throw new Unlowerable('a CASE test value not told')
    return { slot: coerced, lowered: this.lower(value, coerced, 'scalar') }
  }

  // A simple CASE some of whose comparisons the pass rewrote, as the searched CASE it runs as:
  // each WHEN reads the test value where the placeholder stood.
  private searched(
    node: Extract<Simplified, { kind: 'case' }>,
    bound: Extract<IrNode, { kind: 'case' }>,
    plain: Extract<IrNode, { kind: 'case' }>,
    results: readonly IrNode[],
    otherwise: IrNode,
  ): IrNode {
    const value = this.testValue(node, bound)
    if (value !== null) this.tested.push(value.lowered)
    try {
      return {
        kind: 'case',
        type: plain.type,
        branches: node.branches.map((branch, index) => ({
          when: this.lower(branch.condition, undefined, 'scalar') as EvalExpression,
          then: results[index] as EvalExpression,
        })),
        otherwise: otherwise as EvalExpression,
      }
    } finally {
      if (value !== null) this.tested.pop()
    }
  }

  private nullTest(
    node: Extract<Simplified, { kind: 'null-test' }>,
    own: IrNode | undefined,
  ): IrNode {
    const column = kindOf(own, 'input-null-test')
    // A column the test reads, not an argument an expanded body's parameter stands for.
    if (column !== null && node.operand.kind === 'var' && node.operand.name === column.name) {
      const plain = this.plain(column)
      return node.negated === plain.negated ? plain : { ...plain, negated: node.negated }
    }
    const bound = kindOf(own, 'null-test')
    if (bound !== null && standsFor(node.operand, bound.operand)) {
      const plain = this.plain(bound)
      const operand = this.lower(node.operand, bound.operand, 'scalar') as EvalExpression
      return operand === plain.operand && node.negated === plain.negated
        ? plain
        : { ...plain, negated: node.negated, operand }
    }
    // A test of one field of a row constructor, which the pass split the row's test into. It
    // tests the field's datum, so a field that is itself a row is not read field by field.
    return {
      kind: 'null-test',
      type: bool,
      negated: node.negated,
      ...(node.row === false ? { datum: true as const } : {}),
      operand: this.lower(node.operand, undefined, 'scalar') as EvalExpression,
    }
  }

  private arrayComparison(
    node: Extract<Simplified, { kind: 'scalar-array-op' }>,
    own: IrNode | undefined,
  ): IrNode {
    const bound = kindOf(own, 'array-quantifier')
    if (bound !== null) {
      const plain = this.plain(bound)
      const operands = [
        this.lower(node.operands[0], bound.operands[0], 'scalar'),
        this.lower(node.operands[1], bound.operands[1], 'scalar'),
      ] as [EvalExpression, EvalExpression]
      const signature = node.comparison.signature
      if (
        operands[0] === plain.operands[0] &&
        operands[1] === plain.operands[1] &&
        signature === plain.comparison.signature &&
        node.any === plain.any
      )
        return plain
      return {
        ...plain,
        operands,
        any: node.any,
        comparison:
          signature === plain.comparison.signature
            ? plain.comparison
            : ({ ...plain.comparison, signature } as typeof plain.comparison),
      }
    }
    const elementType = arrayLikeElementType(node.operands[1].type ?? null)
    if (elementType === null) throw new Unlowerable('an array comparison over a type not known')
    return {
      kind: 'array-quantifier',
      type: bool,
      elementType,
      operands: node.operands.map(
        (operand) => this.lower(operand, undefined, 'scalar') as EvalExpression,
      ) as unknown as [EvalExpression, EvalExpression],
      comparison: this.plain(node.comparison),
      any: node.any,
    }
  }

  // An IN list as the binder binds it, where the pass kept every comparison over its members as
  // written, an array of written members computed into a constant aside; otherwise the
  // comparisons the pass made.
  private membership(
    node: Simplified,
    own: Extract<IrNode, { kind: 'membership' }>,
    family: Family,
  ): IrNode {
    const plain = this.plain(own)
    const parts =
      node.kind === 'bool' && node.operation === own.operation && node.origins[0] === own
        ? node.operands
        : [node]
    const same = (item: Simplified, slot: IrNode): boolean =>
      this.attempt(() => this.lower(item, slot, 'scalar')) === this.plain(slot)
    const members = (array: Simplified, group: readonly EvalExpression[]): boolean => {
      const source =
        array.kind === 'constant' && array.value.kind === 'computed' ? array.from : array
      return (
        source?.kind === 'array' &&
        source.operands.length === group.length &&
        source.operands.every(
          (member, at) =>
            (array === source || (member.kind === 'constant' && member.value.kind === 'literal')) &&
            same(member, group[at]!),
        )
      )
    }
    const unchanged =
      parts.length === own.groups.length &&
      own.groups.every((group, at) => {
        const part = parts[at]!
        if (group.length > 1)
          return (
            part.kind === 'scalar-array-op' &&
            part.comparison.signature === own.comparison.signature &&
            part.any === (own.operation === 'or') &&
            same(part.operands[0], own.subject) &&
            members(part.operands[1], group)
          )
        return (
          part.kind === 'call' &&
          part.call.signature === own.comparison.signature &&
          part.operands.length === 2 &&
          same(part.operands[0]!, own.subject) &&
          same(part.operands[1]!, group[0]!)
        )
      })
    if (unchanged) return plain
    this.fresh.add(own)
    try {
      return this.build(node, own, family)
    } finally {
      this.fresh.delete(own)
    }
  }

  private attempt(lower: () => IrNode): IrNode | null {
    try {
      return lower()
    } catch (error) {
      if (error instanceof Unlowerable) return null
      throw error
    }
  }
}

// The bound expression the evaluator computes for a node the pass executes, every operand a
// constant; null where it cannot be built.
export function closedBound(
  node: Simplified,
  lowering = new Lowering(new Map(), true),
): IrNode | null {
  try {
    return lowering.closedRoot(node)
  } catch (error) {
    if (error instanceof Unlowerable) return null
    throw error
  }
}

// Whether a custom plan and the generic plan of a SQL function's query can compute a call
// differently: the part the custom plan computes while planning fails, and a part the generic
// plan computes first fails or skips it.
function diverges(hazard: PlanHazard): boolean {
  return (
    partFails(hazard.early) && (hazard.skipped || hazard.before.some((part) => partFails(part)))
  )
}

// Whether computing a part of a SQL function's query can fail, the parts within it a custom plan
// computes while planning aside: a constant the planner computes fails only where its value is
// not computed and not known to be computed without failing.
function partFails(part: PlanPart): boolean {
  const node = part.node
  if (node.kind === 'constant')
    return node.value.kind === 'not-computed' && !node.value.present && !node.value.noFailure
  const lowering = new Lowering()
  const image = (item: Simplified): IrNode | null => {
    try {
      return lowering.lower(item, undefined, 'scalar')
    } catch (error) {
      if (error instanceof Unlowerable) return null
      throw error
    }
  }
  const lowered = image(node)
  if (lowered === null) return true
  const early = new Set<string>()
  for (const item of part.early) {
    const inner = image(item)
    if (inner !== null) early.add(keyOf(inner))
  }
  return rustExpressionCanFail(lowered, {}, (item) => early.has(keyOf(item)))
}

const keyOf = (node: unknown): string =>
  JSON.stringify(node, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

// The body of a call forced to custom plans as each call computes it: what the custom plan
// computes while it is planned, in its order, and then the generic plan's tree, whose parts the
// pass computed it computes again without failing, with what the custom plan puts in place of its
// strict calls over a NULL, of its AND and OR nodes an argument decides, and of its simple CASEs
// whose every WHEN it drops. Null where the pass is not modelled or a part does not lower.
function customPlanFirst(called: Extract<CalledBody, { kind: 'run' }>): EvalExpression | null {
  const plan: CustomPlan | null = called.customPass
  if (plan === null || called.plan.outcome !== 'simplified' || !('tree' in called.plan)) return null
  const lowering = new Lowering()
  const done: EvalExpression = {
    kind: 'certain',
    expression: { kind: 'boolean', type: bool, value: true },
  }
  const notNull = (operand: EvalExpression): EvalExpression => ({
    kind: 'null-test',
    type: bool,
    negated: false,
    operand: { kind: 'null-test', type: bool, negated: false, datum: true, operand },
  })
  const isNull = (operand: EvalExpression): EvalExpression => ({
    kind: 'null-test',
    type: bool,
    negated: false,
    operand,
  })
  const not = (operand: EvalExpression): EvalExpression => ({
    kind: 'boolean-logic',
    type: bool,
    operation: 'not',
    operands: [operand],
  })
  const boolNull: EvalExpression = {
    kind: 'certain',
    expression: { kind: 'boolean', type: bool, value: null },
  }
  // The first computed for its failure alone, then the second.
  const then = (first: EvalExpression, second: EvalExpression): EvalExpression =>
    first === done
      ? second
      : second === done
        ? {
            kind: 'case',
            type: bool,
            branches: [{ when: notNull(first), then: boolNull }],
            otherwise: done,
          }
        : {
            kind: 'case',
            type: bool,
            branches: [{ when: notNull(first), then: boolNull }],
            otherwise: second,
          }
  const part = (node: Simplified): EvalExpression =>
    fit(lowering.lower(node, undefined, 'scalar'), 'scalar') as EvalExpression
  // Whether the custom plan replaces a strict call with NULL: one of its operands is a NULL
  // constant, a part the pass computes or a call replaced so itself.
  const nullFolded = (node: Simplified): EvalExpression => {
    const operands = plan.nulls.get(node)
    if (operands === undefined) return isNull(part(node))
    return operands.map(nullFolded).reduce((left, right) => ({
      kind: 'boolean-logic',
      type: bool,
      operation: 'or',
      operands: [left, right],
    }))
  }
  const lower = (item: PlanPass): EvalExpression => {
    switch (item.kind) {
      case 'fold':
        return then(part(item.node), done)
      case 'each':
        return item.passes.reduceRight<EvalExpression>(
          (rest, next) => then(lower(next), rest),
          done,
        )
      case 'when':
        return {
          kind: 'case',
          type: bool,
          branches: [{ when: part(item.test), then: lower(item.result) }],
          otherwise: lower(item.otherwise),
        }
      case 'until': {
        const value = part(item.node)
        const decided: EvalExpression =
          item.decides === 'value'
            ? not(isNull(value))
            : item.decides === 'true'
              ? value
              : not(value)
        return {
          kind: 'case',
          type: bool,
          branches: [{ when: decided, then: done }],
          otherwise: lower(item.rest),
        }
      }
      case 'kept':
        return {
          kind: 'case',
          type: bool,
          branches: [{ when: nullFolded(item.node), then: done }],
          otherwise: lower(item.rest),
        }
      case 'tested':
        return lowering.withTested(part(item.subject), () => lower(item.pass))
    }
  }
  try {
    const first = lower(plan.pass)
    for (const node of plan.searched) lowering.searchedCases.add(node)
    for (const [node] of plan.nulls) {
      const type = node.type === null ? null : baseOf(node.type)
      const none = type === null ? null : typedNull(type)
      if (none === null) return null
      lowering.replaced.set(node, (image) => ({
        kind: 'case',
        type: type as ScalarType,
        branches: [{ when: nullFolded(node), then: none }],
        otherwise: fit(image, 'scalar') as EvalExpression,
      }))
    }
    for (const [node, operands] of plan.decided) {
      const or = node.kind === 'bool' && node.operation === 'or'
      const constant: EvalExpression = {
        kind: 'certain',
        expression: { kind: 'boolean', type: bool, value: or },
      }
      lowering.replaced.set(node, (image) => ({
        kind: 'case',
        type: bool,
        branches: operands.map((operand) => ({
          when: or ? part(operand) : not(part(operand)),
          then: constant,
        })),
        otherwise: fit(image, 'scalar') as EvalExpression,
      }))
    }
    for (const node of plan.defaults) {
      if (node.kind !== 'case') return null
      lowering.replaced.set(node, (image) => ({
        kind: 'case',
        type: irType(image) as ScalarType,
        branches: [
          {
            when: node.branches
              .map((branch) => nullFolded(branch.condition))
              .reduce((left, right) => ({
                kind: 'boolean-logic',
                type: bool,
                operation: 'and',
                operands: [left, right],
              })),
            then: part(node.otherwise),
          },
        ],
        otherwise: fit(image, 'scalar') as EvalExpression,
      }))
    }
    const tree = fit(
      lowering.lower(called.plan.tree, called.body as EvalBoolExpression, 'bool'),
      'scalar',
    ) as EvalExpression
    const type = irType(tree)
    const none = type === null ? null : typedNull(baseOf(type))
    if (none === null) return null
    return first === done
      ? tree
      : ({
          kind: 'case',
          type: baseOf(type!),
          branches: [{ when: notNull(first), then: none }],
          otherwise: tree,
        } as EvalExpression)
  } catch (error) {
    if (error instanceof Unlowerable) return null
    throw error
  }
}

// The failing part of a kept call's body with one constant it reads chosen over the call's first
// argument, so that the generated function computes the part where the call runs, not while it
// prepares, as it does the constants of the expression the server plans: a call's first constant
// argument, or a conversion's constant operand. A conversion the parser computed from a literal,
// or a literal whose input fails, then converts the same text where the call runs, with the
// input function that fails.
function deferredFailure(part: IrNode, arg: EvalExpression | undefined): IrNode | null {
  if (arg === undefined) return null
  const chosen = (item: IrNode): IrNode =>
    ({
      kind: 'case',
      type: irType(item),
      branches: [
        {
          when: { kind: 'null-test', type: bool, negated: false, datum: true, operand: arg },
          then: item,
        },
      ],
      otherwise: item,
    }) as IrNode
  const text =
    part.kind === 'array-text-literal'
      ? part.value
      : part.kind === 'certain' && part.expression.kind === 'temporal'
        ? part.expression.value
        : null
  if (text !== null) {
    const type = irType(part)
    const name =
      type === null ? null : pgCatalogTypeName(type.startsWith('array:') ? type.slice(6) : type)
    if (type === null || name === null || typeof name !== 'object') return null
    const typeName = type.startsWith('array:')
      ? { ...name, arrayBounds: [{ Integer: { ival: -1 } }] }
      : name
    const column = 'pgsid_literal'
    const converted = bindCatalogValue(
      { TypeCast: { arg: { ColumnRef: { fields: [{ String: { sval: column } }] } }, typeName } },
      [{ name: column, typeName: 'text', collationByCodePoint: false, isRowType: false }],
    )
    if (converted.expression.kind !== 'eval-scalar' || converted.type !== type) return null
    const literal = {
      kind: 'certain',
      expression: { kind: 'text', type: 'pg_catalog.text', value: text },
    } as IrNode
    return withArguments(
      converted.expression.expression,
      new Map([[column, chosen(literal) as EvalExpression]]),
    )
  }
  if (part.kind === 'call') {
    const at = part.operands.findIndex((item) => item.kind === 'certain')
    if (at < 0) return null
    return {
      ...part,
      operands: part.operands.map((item, index) => (index === at ? chosen(item) : item)),
    } as IrNode
  }
  if (!('operand' in part) || part.operand === null || typeof part.operand !== 'object') return null
  const operand = part.operand as IrNode
  if (operand.kind !== 'certain' && operand.kind !== 'array-text-literal') return null
  const { literal: _literal, ...rest } = part as IrNode & { readonly literal?: unknown }
  return { ...rest, operand: chosen(operand) } as IrNode
}

// A value that raises the error the server raises while it parses, whatever the row.
function parseFailure(error: PlanningError): EvalExpression {
  return {
    kind: 'check',
    type: bool,
    expression: { kind: 'parse-error', state: error.code, message: error.message },
  }
}

// A kept call's body the server fails to parse, as the call runs it: each literal the parser reads
// before the failure is computed, for its own failure, and then the failure raised. Null for a
// body that parses, and where a literal cannot be computed where the call runs.
function parsedBeforeFailure(body: IrNode, arg: EvalExpression): EvalExpression | null {
  if (body.kind !== 'parse-error' || !body.literals?.length) return null
  const literals = body.literals.map((literal) => deferredFailure(literal, arg))
  if (literals.some((literal) => literal === null)) return null
  return {
    kind: 'check',
    type: bool,
    expression: { ...body, literals: literals as EvalExpression[] },
  }
}

// An expression of the given type whose evaluation fails as the given one does, before it reads
// anything: it computes the failing expression first, and nothing else.
export function raising(failing: IrNode, type: string | null): EvalBoolExpression | null {
  const test: EvalExpression = {
    kind: 'null-test',
    type: bool,
    negated: false,
    operand: failing as EvalExpression,
  }
  if (type === bool) return { kind: 'eval-scalar', expression: test }
  const none = type === null ? null : typedNull(baseOf(type))
  if (none === null) return null
  return {
    kind: 'eval-scalar',
    expression: {
      kind: 'case',
      type: baseOf(type!) as Extract<EvalExpression, { kind: 'case' }>['type'],
      branches: [{ when: test, then: none }],
      otherwise: none,
    },
  }
}

// What the server runs for a bound expression, given what the pass made of the same expression
// bound with parse facts, which differs from the plain binding only by those facts.
//
// The pass changes no value, only which parts are computed and when, so where it runs to the
// end and every node of its result is told here, its result, turned back into a bound tree, is
// what the server runs. Two things are not told:
// - A computation that may fail, reached only after something not told: whether the server
//   fails while planning turns on that earlier part.
// - A node not told: what the server makes of it, and so which of its parts it computes while
//   planning, which failures it raises there and which it avoids, is not known. Computing the
//   node as bound can fail where the server does not, or answer where it fails.
// Either leaves the result undecided, for the database's reason where every part not told turns
// on the database or its session alone, and as not supported otherwise.
//
// A constant the engine does not compute stays in the result as the closed expression the server
// computes for it while planning, computed with the settings the evaluation declares, or not
// known without them. It equals the server's constant wherever it is computed, and a failure in
// it is the server's failure while planning. So each is computed before the rest is evaluated, in
// the order the server computes them, even where the rest never reads it, as when a closed part
// the server does not fold decides the branch it stands in. A constant that decides which parts
// the server computes leaves the node it decides not told.
// `plain` is null for a tree only the binding with parse facts made, whose nodes are taken without
// those facts.
export function plannedExpression(
  simplification: Simplification,
  bound: { readonly withFacts: EvalBoolExpression; readonly plain: EvalBoolExpression | null },
  engineLowering?: Lowering,
): PlannedExpression {
  if (simplification.outcome === 'raises') {
    const failing = simplification.evaluations.at(-1)
    const expression =
      failing?.answer.kind === 'raises' ? closedBound(failing.node, engineLowering) : null
    return {
      kind: 'raises',
      error: simplification.error,
      failing: expression,
    }
  }
  for (const evaluation of simplification.evaluations)
    if (evaluation.answer.kind === 'raises' && evaluation.reached === 'maybe')
      return undecided(
        evaluation.cause ?? 'unsupported',
        'a computation that fails while planning, after a part not told',
        evaluation.after,
        engineLowering,
      )
  const untold = [...simplifiedNodes(simplification.tree)].filter((node) => node.kind === 'unknown')
  if (untold[0] !== undefined) {
    // The first node not told for a reason of its own is why.
    const first = simplification.untold[0] ?? untold[0]
    // Every node not told leaves the result so, the first or not.
    // A node not told for a state of the session waits on that state, which it names itself.
    const waits = untold.every((node) => node.waits !== undefined || ownWaits(node) !== null)
      ? untold.flatMap((node) => node.waits ?? [node])
      : undefined
    return undecided(untold[0].cause, `${first.reason}: ${first.detail}`, waits, engineLowering)
  }
  let counterparts: Map<object, object>
  try {
    counterparts =
      bound.plain === null ? new Map() : plainCounterparts(bound.withFacts, bound.plain)
  } catch (error) {
    if (!(error instanceof Unlowerable)) throw error
    return { kind: 'undecided', reason: 'unsupported', detail: error.message }
  }
  try {
    const lowering = new Lowering(counterparts)
    const expression = lowering.lower(
      simplification.tree,
      bound.withFacts,
      'bool',
    ) as EvalBoolExpression
    // The constants not computed here are computed by the server while it plans, in this order,
    // whether or not what it keeps of the expression reads them.
    // One the engine computed as part of a later execution failed there if it fails at all.
    const subsumed = new Set(
      simplification.evaluations
        .filter((evaluation) => evaluation.answer.kind !== 'not-computed')
        .flatMap((evaluation) => [...computedWithin(evaluation.node)]),
    )
    // A constant computed without failing is computed where it is read, not first.
    const planTime = neededFirst(
      simplification.evaluations.flatMap(({ node, answer }) =>
        answer.kind === 'not-computed' &&
        !answer.present &&
        !answer.noFailure &&
        !subsumed.has(node)
          ? [{ node, reason: answer.reason, expression: lowering.closedRoot(node) }]
          : [],
      ),
    )
    // The parser's literals were read as the plan was made, those not computed here among the
    // constants computed first.
    const verdict = withoutLiteralOrder(expression)
    const first = computedFirst(planTime, verdict)
    if (first === null) return { kind: 'undecided', reason: 'unsupported', detail: 'a typed NULL' }
    if (planTime.length === 0) return { kind: 'run', expression: first }
    const planningExpr = computedFirst(planTime, {
      kind: 'certain',
      expression: { kind: 'boolean', type: bool, value: true },
    })
    return {
      kind: 'run',
      expression: first,
      ...(planningExpr ? { planningExpression: planningExpr, verdictExpression: verdict } : {}),
    }
  } catch (error) {
    if (!(error instanceof Unlowerable)) throw error
    return { kind: 'undecided', reason: 'unsupported', detail: error.message }
  }
}

// Of constants computed in order for their failures alone, those that need computing: not one that
// cannot fail once the parts of it computed before it have not, nor one the next to be computed
// computes first.
function neededFirst(
  constants: readonly {
    readonly node: Simplified
    readonly reason: NotComputedReason
    readonly expression: IrNode
  }[],
): IrNode[] {
  const before = new Set<string>()
  const failing = constants.filter(({ reason, expression }) => {
    const fails =
      reason !== 'database' ||
      parsedLiteral(expression) ||
      rustExpressionCanFail(
        expression,
        {},
        (part) => part !== expression && (parsedLiteral(part) || before.has(keyOf(part))),
      )
    before.add(keyOf(expression))
    return fails
  })
  const needed: IrNode[] = []
  let next: ReadonlySet<Simplified> = new Set()
  for (const { node, expression } of [...failing].reverse()) {
    if (next.has(node)) continue
    needed.unshift(expression)
    next = computedWithin(node)
  }
  return needed
}

// The executions computing a node computes on the way to it.
function computedWithin(node: Simplified): ReadonlySet<Simplified> {
  const within = new Set<Simplified>()
  const absorb = (outer: Simplified): void => {
    for (const item of simplifiedNodes(outer))
      if (item.kind === 'constant' && item.from !== undefined && !within.has(item.from)) {
        within.add(item.from)
        absorb(item.from)
      }
  }
  absorb(node)
  return within
}

// What a node not told for its own reason waits on, where it names it: a state of the session,
// or what the binding named.
function ownWaits(node: Simplified): readonly Wait[] | null {
  if (node.kind !== 'unknown') return null
  if (sessionStateReasons.has(node.reason))
    return [
      {
        kind: 'session-state',
        state: node.reason as 'search-path' | 'temporary-schema',
      },
    ]
  return node.named ?? null
}

// A result undecided for the reason given, with the closed expressions of the executions that leave
// it so for the database's reason, where each can be built, and the states of the session it
// waits on. An execution computed as part of another is left out: computing the other computes
// it.
function undecided(
  reason: NotComputedReason,
  detail: string,
  executions: readonly Simplified[] | undefined,
  engineLowering?: Lowering,
): PlannedExpression {
  if (reason !== 'database' || executions === undefined)
    return { kind: 'undecided', reason, detail }
  const inner = new Set<Simplified>()
  const absorb = (node: Simplified): void => {
    for (const item of simplifiedNodes(node))
      if (item.kind === 'constant' && item.from !== undefined && !inner.has(item.from)) {
        inner.add(item.from)
        absorb(item.from)
      }
  }
  executions.forEach(absorb)
  const waits: Wait[] = []
  for (const execution of new Set(executions)) {
    if (inner.has(execution)) continue
    const named = ownWaits(execution)
    if (named !== null) {
      waits.push(...named)
      continue
    }
    const closed = closedBound(execution, engineLowering)
    if (closed === null) return { kind: 'undecided', reason, detail }
    waits.push(closed)
  }
  return { kind: 'undecided', reason, detail, waits }
}

// The expression evaluated after each of the given ones, in order, for its failure alone: a
// failure in one is the result, and a value the evaluator does not tell leaves the result untold.
// Null where the expression's type has no typed NULL to stand in the branches never taken.
export function computedFirst(
  first: readonly IrNode[],
  expression: EvalBoolExpression,
): EvalBoolExpression | null {
  if (first.length === 0) return expression
  const value = fit(expression, 'scalar') as EvalExpression
  const type = irType(value)
  const none = type === null ? null : typedNull(baseOf(type))
  if (none === null) return null
  const guarded: EvalExpression = {
    kind: 'case',
    type: baseOf(type!) as Extract<EvalExpression, { kind: 'case' }>['type'],
    // Whether a value is NULL is never NULL.
    branches: first.map((part) => ({
      when: {
        kind: 'null-test',
        type: bool,
        negated: false,
        operand: {
          kind: 'null-test',
          type: bool,
          negated: false,
          datum: true,
          operand: part as EvalExpression,
        },
      },
      then: none,
    })),
    otherwise: value,
  }
  return fit(guarded, familyOf(expression) ?? 'bool') as EvalBoolExpression
}

// The expression that computes the closed parts the server computes before a closed part, and the
// part, first, for their failures alone, and then evaluates what the server runs for what the
// part comes to: NULL, or a value, a boolean's true apart from its false; or, where no outcome is
// told apart, whatever it comes to. Null where the expression's type has no typed NULL.
export function computedByPart(
  before: readonly IrNode[],
  part: EvalExpression,
  outcomes: {
    readonly whenNull?: EvalBoolExpression
    readonly whenTrue?: EvalBoolExpression
    readonly otherwise: EvalBoolExpression
  },
): EvalBoolExpression | null {
  if (outcomes.whenNull === undefined) return computedFirst([...before, part], outcomes.otherwise)
  const otherwise = fit(outcomes.otherwise, 'scalar') as EvalExpression
  const type = irType(otherwise)
  if (type === null) return null
  const branches = [
    {
      when: {
        kind: 'null-test',
        type: bool,
        negated: false,
        datum: true,
        operand: part,
      } as EvalExpression,
      then: fit(outcomes.whenNull, 'scalar') as EvalExpression,
    },
    ...(outcomes.whenTrue === undefined
      ? []
      : [{ when: part, then: fit(outcomes.whenTrue, 'scalar') as EvalExpression }]),
  ]
  const chosen: EvalExpression = {
    kind: 'case',
    type: baseOf(type) as Extract<EvalExpression, { kind: 'case' }>['type'],
    branches,
    otherwise,
  }
  return computedFirst(
    [...before, part],
    fit(chosen, familyOf(outcomes.otherwise) ?? 'bool') as EvalBoolExpression,
  )
}

// The bound expression a generated function evaluates for a planned one of the given type: what
// the server runs; an expression failing as planning fails; or a value undecided for the reason
// given, the database's or one not supported. `requirement` names the execution settings whose
// declaration tells the closed expressions an undecided value waits on, as the evaluator's
// diagnostics code them, or -1.
export function evaluatedExpression(
  planned: PlannedExpression,
  type: string,
  requirement?: (waits: readonly IrNode[]) => number,
): EvalBoolExpression {
  if (planned.kind === 'run') return planned.expression
  // Planning precedes reading any row, so where it fails with no part of the expression that
  // computes the failure, as with an error the server raises while it parses, the error is every
  // row's.
  const failing =
    planned.kind === 'raises'
      ? planned.failing !== null
        ? raising(planned.failing, type)
        : type === bool
          ? {
              kind: 'parse-error' as const,
              state: planned.error.code,
              message: planned.error.message,
            }
          : raising(parseFailure(planned.error), type)
      : null
  if (failing !== null) return failing
  const context = planned.kind === 'undecided' && planned.reason === 'database'
  const waits =
    planned.kind === 'undecided' && planned.reason === 'database' ? planned.waits : undefined
  // What the result waits on is kept with it, so that what decides it can be named.
  const kept = waits !== undefined && waits.length > 0 ? { waits } : {}
  const closed = waits?.filter(
    (wait): wait is IrNode => wait.kind !== 'session-state' && wait.kind !== 'session-read',
  )
  const code =
    context && closed !== undefined && requirement !== undefined ? requirement(closed) : -1
  // A code naming no requirement explains no unknown, so it is not kept.
  const named = code > 0 ? { requirement: code } : {}
  if (type === bool)
    return context
      ? { kind: 'uncertain', reason: 'context', ...named, ...kept }
      : { kind: 'uncertain' }
  return {
    kind: 'eval-scalar',
    expression: {
      kind: 'uncertain',
      type,
      ...(context ? { reason: 'context' as const, ...named, ...kept } : {}),
    },
  }
}

const unknownBoolean = { kind: 'boolean', type: bool, value: null } as const

// A searched CASE of booleans as the binder binds it at a root, where it binds as an operand to
// a value CASE whose conditions and results, and ELSE where one is written, are each a boolean
// expression as a root binds it: the same arms as a boolean CASE, which takes an ELSE written
// NULL and none alike. Null for any other node, which binds alike in both places.
function asRoot(node: IrNode): EvalBoolExpression | null {
  if (
    node.kind !== 'case' ||
    node.type !== bool ||
    node.scrutinee !== undefined ||
    node.branches.some(
      (branch) =>
        branch.equality !== undefined ||
        branch.when.kind !== 'check' ||
        branch.then.kind !== 'check',
    )
  )
    return null
  const otherwise = node.otherwise
  const omitted =
    otherwise.kind === 'certain' &&
    otherwise.expression.kind === 'boolean' &&
    otherwise.expression.value === null
  if (otherwise.kind !== 'check' && !omitted) return null
  const inner = (arm: EvalExpression): EvalBoolExpression =>
    arm.kind === 'check' ? arm.expression : { kind: 'certain', expression: unknownBoolean }
  return {
    kind: 'eval-case',
    branches: node.branches.map((branch) => ({
      when: inner(branch.when),
      then: inner(branch.then),
    })),
    otherwise: inner(otherwise),
  }
}

// What a generated function evaluates for a value it renders, the rendering bound over the value
// as `rendered`: the server plans the value, and renders what it computes as it sends it, which
// no plan includes. `settings`, each "name=value", are those the rendering runs under over the
// ones the value is computed under. Null where the bound value is not found inside the rendering.
export function renderedExpression(
  planned: PlannedExpression,
  value: EvalBoolExpression,
  rendered: EvalBoolExpression,
  type: string,
  requirement?: (waits: readonly IrNode[]) => number,
  settings: readonly string[] = [],
): EvalBoolExpression | null {
  if (planned.kind !== 'run') return evaluatedExpression(planned, type, requirement)
  if (planned.expression === value && settings.length === 0) return rendered
  // Synthetic row-column names (__pgsid_row_N) depend on counter state when each tree was bound;
  // alpha-renaming them in traversal order lets the value match its occurrence inside `rendered`.
  const canonicalKeyOf = (node: unknown): string => {
    const renamed = new Map<string, string>()
    return keyOf(node).replace(/"__pgsid_row_\d+"/gu, (match) => {
      let alias = renamed.get(match)
      if (alias === undefined) {
        alias = `"__pgsid_row_${renamed.size}"`
        renamed.set(match, alias)
      }
      return alias
    })
  }
  // The value as the rendering holds it: as bound, or without its wrapper as a value. The order
  // the parser reads the literals in stands on the root of a tree bound from its text alone, so
  // the rendering holds it on its own root and not on the value inside it.
  const inside = withoutLiteralOrder(value)
  const wanted = new Set([
    canonicalKeyOf(inside),
    ...(inside.kind === 'eval-scalar' ? [canonicalKeyOf(inside.expression)] : []),
  ])
  let found = false
  const replace = (node: unknown): unknown => {
    if (found || node === null || typeof node !== 'object') return node
    const root = asRoot(node as IrNode)
    if (wanted.has(canonicalKeyOf(node)) || (root !== null && wanted.has(canonicalKeyOf(root)))) {
      found = true
      const family = familyOf(node as IrNode) ?? 'scalar'
      if (settings.length === 0) return fit(planned.expression, family)
      const operand = fit(planned.expression, 'scalar') as EvalExpression
      return fit({ kind: 'caller-settings', type: irType(operand) as ScalarType, operand }, family)
    }
    if (Array.isArray(node)) {
      const items = node.map(replace)
      return items.every((item, at) => item === node[at]) ? node : items
    }
    const entries = Object.entries(node).map(([key, item]) => [key, replace(item)] as const)
    return entries.every(([key, item]) => item === (node as Record<string, unknown>)[key])
      ? node
      : Object.fromEntries(entries)
  }
  const result = replace(rendered) as EvalBoolExpression
  if (!found) return null
  if (settings.length === 0) return result
  if (result.kind !== 'eval-scalar') return null
  return {
    ...result,
    expression: {
      kind: 'routine-settings',
      type: type as ScalarType,
      settings,
      operand: result.expression,
    },
  }
}
