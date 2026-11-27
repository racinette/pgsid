import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
import {
  irType,
  simplifyExpression,
  type ComputedValue,
  type ConstantEngine,
  type EngineAnswer,
  type IrNode,
  type RootContext,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../sql-semantics/expression-simplification.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'
import { builtinMetadata } from '../postgres/builtins/inventory.js'
import { evaluateBound, evaluatorError, type EvaluatedResult } from './expression-evaluation.js'
import { closedBound, Lowering } from './planned-expression.js'

// Constants the planner's simplification computes, computed by the CHECK evaluator: each node the
// pass would execute becomes one closed bound expression, and the evaluator's answer for it is
// the engine's. A value the evaluator does not tell for certain is not computed here either, for
// the evaluator's reason: the value depends on the database, or computing it is not supported.
export type EvaluatorEngine = {
  // Answers each node when it is asked, running the evaluator for one not answered before.
  readonly engine: ConstantEngine
  // What simplifying each root with `engine` gives, with the evaluator run once per round for
  // every node a round asks that is not answered yet.
  simplifyAll(
    roots: readonly IrNode[],
    facts: SimplificationFacts,
    context?: RootContext,
    parsed?: boolean,
  ): Simplification[]
  // How many times the evaluator has been run.
  readonly runs: () => number
  // What the evaluator returned for a node it was asked about, in the runtime's own form.
  result(node: Simplified): EvaluatedResult | undefined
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
  // A NaN whose sign and payload bits the runtime does not keep is a value, which is computed
  // again from the expression that asked for it.
  if (result.kind === 'UnspecifiedNan')
    return {
      kind: 'value',
      value: { isNull: false, truth: null, expression: question.expression },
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

function builtinCall(signature: string): boolean {
  try {
    builtinMetadata(signature)
    return true
  } catch {
    return false
  }
}

export function createEvaluatorEngine(context: CheckExecutionContext = {}): EvaluatorEngine {
  // An answer is a fact of the closed expression alone, so one learned for any statement serves
  // every later one.
  const answers = new Map<string, EngineAnswer>()
  const results = new Map<string, EvaluatedResult | undefined>()
  const closed = new Lowering(new Map(), true)
  let runs = 0

  const keyOf = (question: Question): string =>
    JSON.stringify([question.expression, question.type], (_, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )

  // The closed bound expression the evaluator computes for a node the pass executes. A routine
  // of the deployment's catalog is not computed here, but for the constructors a range type's
  // creation makes, which the evaluator implements.
  const question = (node: Simplified): Question | null => {
    if (
      node.kind === 'call' &&
      !builtinCall(node.call.signature) &&
      node.origins[0]?.kind !== 'captured-range-call'
    )
      return null
    const expression = closedBound(node, closed) as EvalExpression | null
    if (expression === null) return null
    const type = irType(expression)
    return type === null ? null : { expression, type }
  }

  // Runs the evaluator over the questions; a module that cannot be built for several says
  // nothing of each, which is then run alone.
  const run = (questions: readonly Question[]): (EvaluatedResult | undefined)[] => {
    runs++
    const computed = evaluateBound(
      questions.map((item) => ({
        expression: { kind: 'eval-scalar', expression: item.expression },
        type: item.type,
      })),
      context,
    )
    if (computed !== null) return computed
    if (questions.length === 1) return []
    return questions.map((item) => run([item])[0])
  }

  const learn = (keyed: ReadonlyMap<string, Question>): void => {
    const questions = [...keyed.values()]
    const computed = run(questions)
    ;[...keyed.keys()].forEach((key, index) => {
      results.set(key, computed[index])
      answers.set(key, engineAnswer(questions[index]!, computed[index]))
    })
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
    simplifyAll(roots, facts, context = 'target', parsed = true) {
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
        const simplified = roots.map((root) =>
          simplifyExpression(root, facts, recording, context, parsed),
        )
        if (missing.size === 0) return simplified
        learn(missing)
      }
    },
    runs: () => runs,
    result(node) {
      const asked = question(node)
      return asked === null ? undefined : results.get(keyOf(asked))
    },
  }
}
