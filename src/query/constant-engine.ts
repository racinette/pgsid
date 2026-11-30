import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
import {
  irType,
  parsedLiteral,
  simplifyExpression,
  type ComputedValue,
  type ConstantEngine,
  type EngineAnswer,
  type IrNode,
  type NotComputedReason,
  type RootContext,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../sql-semantics/expression-simplification.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'
import { builtinMetadata } from '../postgres/builtins/inventory.js'
import { rustExpressionCanFail } from '../codegen/shared/check-rust-validity.js'
import { functionNullability, operatorNullability } from '../sql-semantics/nullability.js'
import {
  evaluateBound,
  evaluateRequirements,
  evaluatorError,
  mergedRequirement,
  type EvaluatedResult,
} from './expression-evaluation.js'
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
  // The requirement code of the closed expressions together, as the evaluator's diagnostics code
  // what each leaves unknown: what a boolean's value turns on, and whether another is NULL.
  requirement(parts: readonly IrNode[]): number
}

type Question = { readonly expression: EvalExpression; readonly type: string }

// What the engine has answered for a closed part: computed without failing, and then whether it
// is known not to be NULL; or nothing known of it.
type Settled = 'present' | 'computed' | null

const unsupported: EngineAnswer = { kind: 'not-computed', reason: 'unsupported' }
const databaseDependent: EngineAnswer = { kind: 'not-computed', reason: 'database' }

// The states of a value, or of a part of one, that leave it short of a certain value, as the
// runtime ranks them: a part not implemented outranks one the database decides, and a value
// known only to be present is one the database decides.
const unresolved: Readonly<Record<string, number>> = {
  Unknown: 1,
  NonNull: 1,
  // Bytes of a known length whose contents the platform decides, as those of a NaN.
  Unspecified: 1,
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

// A value not told that is computed without failing and is not NULL, for the reason given.
function present(reason: NotComputedReason): EngineAnswer {
  return { kind: 'not-computed', reason, present: true }
}

function holdsError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if ((value as { kind?: unknown }).kind === 'Error') return true
  return (Array.isArray(value) ? value : Object.values(value)).some(holdsError)
}

// Whether the closed expression, where it is computed without failing, is not NULL: it is a part
// already known to be present, a strict builtin that gives a value for any arguments that are
// values called with arguments that are, or one the evaluator computes as present.
function presentWithout(
  expression: EvalExpression,
  present: (part: EvalExpression) => boolean,
  settled: (part: EvalExpression) => Settled,
): boolean {
  if (settled(expression) === 'present') return true
  // A type's output function returns a string for any value; it never returns NULL.
  if (expression.kind === 'io-to-text') return presentWithout(expression.operand, present, settled)
  if (expression.kind === 'call' && expression.call.signature !== null) {
    let classification
    try {
      classification =
        expression.call.kind === 'operator'
          ? operatorNullability(expression.call.signature)
          : functionNullability(expression.call.signature)
    } catch {
      classification = null
    }
    if (
      classification !== null &&
      classification.strict &&
      classification.nonNullInputs === 'total' &&
      expression.operands.every((operand) => presentWithout(operand, present, settled))
    )
      return true
  }
  return present(expression)
}

// Whether the runtime's result is a value that is there, computed without failing, though not all
// of it may be told: one some part of which is not told, text or XML known only to be there, an
// ACL item whose roles the catalog names, or bytes or a NaN whose bits the platform decides.
function presentResult(result: EvaluatedResult | undefined): boolean {
  return (
    result !== undefined &&
    (result.kind === 'NonNull' ||
      result.kind === 'Catalog' ||
      result.kind === 'Unspecified' ||
      result.kind === 'UnspecifiedNan' ||
      result.kind === 'Value') &&
    !holdsError(result.value)
  )
}

function engineAnswer(
  question: Question,
  result: EvaluatedResult | undefined,
  // Whether no part of the expression can fail.
  cannotFail: () => boolean,
  // Whether a value not told at all is still known not to be NULL.
  presentAnyway: () => boolean,
): EngineAnswer {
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
  // A value the runtime computed whole, though not all of it is told, was computed without
  // failing and is not NULL, which is all the pass reads of a constant that is no boolean.
  const missing = result.kind === 'Value' ? shortfall(result.value) : shortfall(result)
  if (
    question.type !== 'pg_catalog.bool' &&
    presentResult(result) &&
    (result.kind !== 'Value' || missing > 0)
  )
    return present(missing === 2 ? 'unsupported' : 'database')
  // The server computes each part it simplifies to a constant before the node over it, so a node
  // whose own computation cannot fail over parts already computed without failing does not fail;
  // a boolean's truth is then not told, which the pass reads as no decision.
  if (result.kind === 'Unknown' && cannotFail())
    return presentAnyway()
      ? present('database')
      : { kind: 'not-computed', reason: 'database', noFailure: true }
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

function callsOtherThanBuiltins(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const signature = (value as { signature?: unknown }).signature
  if (typeof signature === 'string' && !builtinCall(signature)) return true
  return Object.values(value).some(callsOtherThanBuiltins)
}

export function createEvaluatorEngine(context: CheckExecutionContext = {}): EvaluatorEngine {
  const validity = {
    ...(context.serverEncoding === 'UTF8' ? { serverEncoding: 'UTF8' as const } : {}),
    ...(context.defaultCollation === 'C' ? { defaultCollation: 'C' as const } : {}),
  }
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

  // Whether the evaluator computes a closed expression as a value that is there.
  const presence = new Map<string, boolean>()
  const present = (part: EvalExpression): boolean => {
    const type = irType(part)
    if (type === null) return false
    const key = keyOf({ expression: part, type })
    let known = presence.get(key)
    if (known === undefined) {
      known = presentResult(
        evaluateBound(
          [{ expression: { kind: 'eval-scalar', expression: part }, type }],
          context,
        )?.[0],
      )
      presence.set(key, known)
    }
    return known
  }

  // Questions computed in the current run and not answered yet, which a part's answer may need.
  const unanswered = new Map<string, Question>()
  const answerOf = (key: string): EngineAnswer | undefined => {
    const known = answers.get(key)
    if (known !== undefined) return known
    const question = unanswered.get(key)
    if (question === undefined) return undefined
    unanswered.delete(key)
    const answer = engineAnswer(
      question,
      results.get(key),
      // A literal is a Const by the time the planner runs: the parser computed it first, or the
      // catalog holds it; and a part the evaluator computes as present computed without failing.
      // A literal asked of itself is the parser's computing it, which can fail.
      () =>
        !parsedLiteral(question.expression) &&
        !rustExpressionCanFail(
          question.expression,
          validity,
          (part) => settled(part) !== null || parsedLiteral(part) || present(part),
        ),
      () => presentWithout(question.expression, present, settled),
    )
    answers.set(key, answer)
    return answer
  }
  // A part the engine was asked about stands for the constant the server computed for it first.
  const settled = (part: EvalExpression): Settled => {
    const type = irType(part)
    if (type === null) return null
    const answer = answerOf(keyOf({ expression: part, type }))
    if (answer === undefined) return null
    if (answer.kind === 'value') return answer.value.isNull ? 'computed' : 'present'
    if (answer.kind !== 'not-computed') return null
    return answer.present ? 'present' : answer.noFailure ? 'computed' : null
  }

  const learn = (keyed: ReadonlyMap<string, Question>): void => {
    const questions = [...keyed.values()]
    const computed = run(questions)
    ;[...keyed.keys()].forEach((key, index) => {
      results.set(key, computed[index])
      unanswered.set(key, questions[index]!)
    })
    for (const key of keyed.keys()) answerOf(key)
  }

  const engine: ConstantEngine = (node) => {
    const asked = question(node)
    if (asked === null) return unsupported
    const key = keyOf(asked)
    if (!answers.has(key)) learn(new Map([[key, asked]]))
    return answers.get(key)!
  }

  // The CHECK each part's requirement is that of: a boolean as it is, any other value as the test
  // whether it is NULL. A part calling a routine of the deployment's has none the evaluator names.
  const requirementCheck = (part: IrNode): EvalBoolExpression | null => {
    const type = irType(part)
    if (type === null || callsOtherThanBuiltins(part)) return null
    const expression = part as EvalExpression
    return {
      kind: 'eval-scalar',
      expression:
        type === 'pg_catalog.bool'
          ? expression
          : { kind: 'null-test', type: 'pg_catalog.bool', negated: false, operand: expression },
    }
  }
  const requirements = new Map<string, number>()
  const requirement = (parts: readonly IrNode[]): number => {
    const checks = parts.map(requirementCheck)
    if (checks.some((check) => check === null)) return -1
    const keys = checks.map((check) =>
      JSON.stringify(check, (_, value: unknown) =>
        typeof value === 'bigint' ? `${value}n` : value,
      ),
    )
    const fresh = [...new Set(keys.filter((key) => !requirements.has(key)))]
    if (fresh.length > 0) {
      const asked = fresh.map((key) => checks[keys.indexOf(key)]!)
      // A module that cannot be built for several says nothing of each, which is then run alone.
      const computed =
        evaluateRequirements(asked, context) ??
        asked.map((check) => evaluateRequirements([check], context)?.[0])
      fresh.forEach((key, index) => requirements.set(key, computed[index] ?? -1))
    }
    return mergedRequirement(keys.map((key) => requirements.get(key)!))
  }

  return {
    engine,
    requirement,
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
