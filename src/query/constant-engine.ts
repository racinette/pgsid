import { bindCatalogValue } from '../sql-semantics/catalog-check-binder.js'
import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
import {
  irType,
  simplifyExpression,
  type ComputedValue,
  type ConstantEngine,
  type EngineAnswer,
  type IrNode,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
  type SimplifiedConstant,
} from '../sql-semantics/expression-simplification.js'
import { arrayLikeElementType, domainElementDefinition } from '../sql-semantics/expressions.js'
import { builtinMetadata, builtinTypeIO } from '../postgres/builtins/inventory.js'
import { evaluateBound, evaluatorError, type EvaluatedResult } from './expression-evaluation.js'

// Constants the planner's simplification computes, computed by the CHECK evaluator: each node the
// pass would execute becomes one closed bound expression, and the evaluator's answer for it is
// the engine's. A value the evaluator does not tell for certain is not computed here either, for
// the evaluator's reason: the value depends on the database, or computing it is not supported.
export type EvaluatorEngine = {
  // Answers each node when it is asked, running the evaluator for one not answered before.
  readonly engine: ConstantEngine
  // What simplifying each root with `engine` gives, with the evaluator run once per round for
  // every node a round asks that is not answered yet.
  simplifyAll(roots: readonly IrNode[], facts: SimplificationFacts): Simplification[]
  // How many times the evaluator has been run.
  readonly runs: () => number
}

type Question = { readonly expression: EvalExpression; readonly type: string }

const unsupported: EngineAnswer = { kind: 'not-computed', reason: 'unsupported' }
const databaseDependent: EngineAnswer = { kind: 'not-computed', reason: 'database' }

// The states of a value, or of a part of one, that leave it short of a certain value, as the
// runtime ranks them: a part not implemented outranks one the database decides, and a value
// known only to be present is one the database decides.
const unresolved: Readonly<Record<string, number>> = {
  Unknown: 1,
  NonNull: 1,
  Unimplemented: 2,
  Error: 2,
}

function shortfall(value: unknown): number {
  if (!value || typeof value !== 'object') return 0
  const parts = Array.isArray(value) ? value : Object.values(value)
  const kind = (value as { kind?: unknown }).kind
  const own = typeof kind === 'string' ? (unresolved[kind] ?? 0) : 0
  return parts.reduce((worst: number, part) => Math.max(worst, shortfall(part)), own)
}

// The output functions of text and varchar give the string the value stores.
const storedTextOutputs = new Set(
  ['pg_catalog.text', 'pg_catalog."varchar"'].map((type) => builtinTypeIO(type)?.output),
)

const integerTypes = new Set(['pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8'])

// The value as a literal where the runtime's form of it is the literal's: booleans, integers and
// text; any other value is computed again from the expression that asked for it.
function literal(type: string, value: unknown): EvalExpression | null {
  if (type === 'pg_catalog.bool' && typeof value === 'boolean')
    return { kind: 'certain', expression: { kind: 'boolean', type, value } }
  if (
    integerTypes.has(type) &&
    (typeof value === 'bigint' || (typeof value === 'number' && Number.isInteger(value)))
  )
    return {
      kind: 'certain',
      expression: {
        kind: 'integer',
        type: type as 'pg_catalog.int4',
        value: value.toString(),
      },
    }
  if (type === 'pg_catalog.text' && typeof value === 'string')
    return { kind: 'certain', expression: { kind: 'text', type, value } }
  return null
}

function engineAnswer(question: Question, result: EvaluatedResult | undefined): EngineAnswer {
  if (result === undefined) return unsupported
  if (result.kind === 'Error') {
    const error = evaluatorError(result.value)
    return error === null ? unsupported : { kind: 'raises', error }
  }
  if (result.kind === 'Null')
    return {
      kind: 'value',
      value: { isNull: true, truth: null, expression: question.expression },
    }
  const missing = result.kind === 'Value' ? shortfall(result.value) : shortfall(result)
  if (result.kind !== 'Value' && missing === 0) return unsupported
  if (missing > 0) return missing === 1 ? databaseDependent : unsupported
  const value: ComputedValue = {
    isNull: false,
    truth: typeof result.value === 'boolean' ? result.value : null,
    expression: literal(question.type, result.value) ?? question.expression,
  }
  return { kind: 'value', value }
}

// A pg_catalog type's identity as the parser's type name.
function typeName(type: string): unknown {
  const array = type.startsWith('array:')
  const element = array ? type.slice('array:'.length) : type
  const match = /^pg_catalog\.(?:"([^"]+)"|([a-z_0-9]+))$/u.exec(element)
  if (match === null) return null
  return {
    names: ['pg_catalog', match[1] ?? match[2]!].map((sval) => ({ String: { sval } })),
    typemod: -1,
    ...(array ? { arrayBounds: [{ Integer: { ival: -1 } }] } : {}),
  }
}

function builtinCall(signature: string): boolean {
  try {
    builtinMetadata(signature)
    return true
  } catch {
    return false
  }
}

export function createEvaluatorEngine(): EvaluatorEngine {
  // An answer is a fact of the closed expression alone, so one learned for any statement serves
  // every later one.
  const answers = new Map<string, EngineAnswer>()
  const nulls = new Map<string, EvalExpression | null>()
  let runs = 0

  const keyOf = (question: Question): string =>
    JSON.stringify([question.expression, question.type], (_, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )

  // The NULL of a type, as the binder binds a NULL cast to it.
  const typedNull = (type: string): EvalExpression | null => {
    const known = nulls.get(type)
    if (known !== undefined) return known
    let result: EvalExpression | null = null
    const name = typeName(type)
    if (name !== null) {
      const bound = bindCatalogValue({
        TypeCast: { arg: { A_Const: { isnull: true } }, typeName: name },
      })
      const expression = bound.expression
      if (bound.type === type && expression.kind === 'eval-scalar') result = expression.expression
    }
    nulls.set(type, result)
    return result
  }

  // A constant as a bound expression of its own type: a type the pass gave it in place is the
  // binder's relabelling cast to that type. A domain's values are its base type's.
  const constant = (node: SimplifiedConstant): EvalExpression | null => {
    if (node.type === null) return null
    const type = domainElementDefinition(node.type)?.base ?? node.type
    const expression = constantValue(node, type)
    if (expression === null) return null
    const own = irType(expression)
    if (own === null) return null
    if (own === type || own === 'pg_catalog.unknown') return expression
    return { kind: 'call', call: { kind: 'cast', signature: null, type }, operands: [expression] }
  }

  const constantValue = (node: SimplifiedConstant, type: string): EvalExpression | null => {
    const value = node.value
    let expression: EvalExpression | null
    switch (value.kind) {
      case 'literal':
        expression = value.literal as EvalExpression
        break
      case 'computed':
        expression = value.value.expression as EvalExpression
        break
      case 'made':
        expression = value.isNull
          ? typedNull(type)
          : value.truth === null
            ? null
            : {
                kind: 'certain',
                expression: { kind: 'boolean', type: 'pg_catalog.bool', value: value.truth },
              }
        break
      case 'not-computed':
        expression = null
    }
    return expression
  }

  const operand = (node: Simplified | null): EvalExpression | null =>
    node !== null && node.kind === 'constant' ? constant(node) : null

  const all = (nodes: readonly Simplified[]): EvalExpression[] | null => {
    const built = nodes.map(operand)
    return built.every((item) => item !== null) ? (built as EvalExpression[]) : null
  }

  // The bound node a built node stands for, where it is of the kind given.
  const origin = <K extends EvalExpression['kind']>(
    node: Simplified,
    kind: K,
  ): Extract<EvalExpression, { kind: K }> | null => {
    const first = node.origins[0] as EvalExpression | undefined
    return first?.kind === kind ? (first as Extract<EvalExpression, { kind: K }>) : null
  }

  // A cast through text arrives as its output function, then its input function over the text.
  // The output is computed as the bound cast to text computes it; the input as the bound cast
  // computes it from that text, a cast to text taking the text itself.
  const coercion = (node: Extract<Simplified, { kind: 'call' }>): EvalExpression | null => {
    const cast = node.origins[0] as EvalExpression | undefined
    if (cast === undefined || !('operand' in cast)) return null
    // The input function is called with no type modifier, which a bound cast that applies one in
    // its input does not compute.
    if ('inputModifier' in cast && cast.inputModifier !== undefined && cast.inputModifier !== -1)
      return null
    if (node.type === 'pg_catalog.cstring') {
      const value = operand(node.operands[0] ?? null)
      if (value === null) return null
      if (storedTextOutputs.has(node.call.signature))
        return irType(value) === 'pg_catalog.text'
          ? value
          : {
              kind: 'call',
              call: { kind: 'cast', signature: null, type: 'pg_catalog.text' },
              operands: [value],
            }
      return cast.kind === 'io-to-text'
        ? { ...cast, operand: value }
        : {
            kind: 'io-to-text',
            type: 'pg_catalog.text',
            operand: value,
            output: node.call.signature,
          }
    }
    // The text an output function computed stands as text, not as the cstring the pass types it.
    const output = node.operands[0]
    const text =
      output?.kind === 'constant' && output.value.kind === 'computed'
        ? (output.value.value.expression as EvalExpression)
        : null
    if (text === null) return null
    return cast.kind === 'io-to-text' ? text : ({ ...cast, operand: text } as EvalExpression)
  }

  const coercionCall = (node: Extract<Simplified, { kind: 'call' }>): boolean => {
    const cast = node.origins[0]
    return (
      cast !== undefined &&
      (cast.kind === 'io-to-text' || cast.kind.startsWith('text-to-')) &&
      node.call.kind === 'function' &&
      (node.type === 'pg_catalog.cstring' || node.operands[0]?.type === 'pg_catalog.cstring')
    )
  }

  // The closed bound expression the evaluator computes for a node the pass executes.
  const question = (node: Simplified): Question | null => {
    let expression: EvalExpression | null = null
    switch (node.kind) {
      case 'call': {
        // A routine of the deployment's catalog is not computed here.
        if (!builtinCall(node.call.signature)) break
        if (coercionCall(node)) {
          expression = coercion(node)
          break
        }
        const operands = all(node.operands)
        if (operands === null) break
        const bound = origin(node, 'call')
        expression =
          bound !== null &&
          JSON.stringify(bound.call) === JSON.stringify(node.call) &&
          bound.operands.length === operands.length
            ? { ...bound, operands }
            : { kind: 'call', call: node.call, operands }
        break
      }
      case 'nullif': {
        const operands = all(node.operands)
        if (operands === null || node.type === null) break
        expression = {
          kind: 'nullif',
          type: node.type as Extract<EvalExpression, { kind: 'nullif' }>['type'],
          operands: operands as [EvalExpression, EvalExpression],
          comparison: node.comparison,
        }
        break
      }
      case 'scalar-array-op': {
        const operands = all(node.operands)
        if (operands === null) break
        const bound = origin(node, 'array-quantifier')
        const elementType =
          bound?.elementType ?? arrayLikeElementType(node.operands[1].type ?? null)
        if (elementType === null) break
        expression = {
          kind: 'array-quantifier',
          type: 'pg_catalog.bool',
          elementType,
          operands: operands as [EvalExpression, EvalExpression],
          comparison: node.comparison,
          any: node.any,
        }
        break
      }
      case 'array': {
        const operands = all(node.operands)
        if (operands === null) break
        const bound = origin(node, 'array-constructor')
        if (bound !== null) {
          expression = { ...bound, operands }
          break
        }
        const elementType = arrayLikeElementType(node.type)
        if (elementType === null) break
        expression = {
          kind: 'array-constructor',
          type: node.type as Extract<EvalExpression, { kind: 'array-constructor' }>['type'],
          elementType,
          multidimensional: false,
          operands,
        }
        break
      }
      case 'row': {
        const operands = all(node.operands)
        const bound = origin(node, 'composite-constructor')
        if (operands !== null && bound !== null) expression = { ...bound, operands }
        break
      }
      case 'minmax': {
        const operands = all(node.operands)
        const bound = origin(node, 'minmax')
        if (operands !== null && bound !== null) expression = { ...bound, operands }
        break
      }
      case 'subscript': {
        const bound = origin(node, 'array-subscript')
        const value = operand(node.operand)
        const index = (items: readonly (Simplified | null)[]) =>
          items.map((item) => (item === null ? null : operand(item)))
        const upper = index(node.upper)
        const lower = index(node.lower)
        if (
          bound === null ||
          value === null ||
          upper.some((item, at) => item === null && node.upper[at] !== null) ||
          lower.some((item, at) => item === null && node.lower[at] !== null)
        )
          break
        expression = { ...bound, operand: value, upper, lower }
        break
      }
      case 'field': {
        const bound = origin(node, 'composite-field')
        const value = operand(node.operand)
        if (bound !== null && value !== null) expression = { ...bound, operand: value }
        break
      }
      case 'array-coerce': {
        const bound =
          origin(node, 'array-coerce') ??
          origin(node, 'array-io-coerce') ??
          origin(node, 'array-domain-coerce')
        const value = operand(node.operand)
        if (bound !== null && value !== null) expression = { ...bound, operand: value }
        break
      }
    }
    if (expression === null) return null
    const type = irType(expression)
    return type === null ? null : { expression, type }
  }

  // Runs the evaluator over the questions; a module that cannot be built for several says
  // nothing of each, which is then run alone.
  const run = (questions: readonly Question[]): (EvaluatedResult | undefined)[] => {
    runs++
    const results = evaluateBound(
      questions.map((item) => ({
        expression: { kind: 'eval-scalar', expression: item.expression },
        type: item.type,
      })),
    )
    if (results !== null) return results
    if (questions.length === 1) return []
    return questions.map((item) => run([item])[0])
  }

  const learn = (keyed: ReadonlyMap<string, Question>): void => {
    const questions = [...keyed.values()]
    const results = run(questions)
    ;[...keyed.keys()].forEach((key, index) =>
      answers.set(key, engineAnswer(questions[index]!, results[index])),
    )
  }

  const engine: ConstantEngine = (node) => {
    const asked = question(node)
    if (asked === null) return unsupported
    const key = keyOf(asked)
    if (!answers.has(key)) learn(new Map([[key, asked]]))
    return answers.get(key)!
  }

  return {
    engine,
    simplifyAll(roots, facts) {
      // Each round answers what is known and records the rest, which one run then answers. A node
      // not answered yet is taken for a value its own question computes, so the nodes above it
      // are asked in the same round; what that guess decides is never kept, since the round with
      // nothing left to record asked only answered nodes, and so is what node-by-node answering
      // gives.
      for (;;) {
        const missing = new Map<string, Question>()
        const recording: ConstantEngine = (node) => {
          const asked = question(node)
          if (asked === null) return unsupported
          const key = keyOf(asked)
          const known = answers.get(key)
          if (known !== undefined) return known
          missing.set(key, asked)
          return {
            kind: 'value',
            value: { isNull: false, truth: null, expression: asked.expression },
          }
        }
        const results = roots.map((root) => simplifyExpression(root, facts, recording))
        if (missing.size === 0) return results
        learn(missing)
      }
    },
    runs: () => runs,
  }
}
