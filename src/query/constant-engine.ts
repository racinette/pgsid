import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
import type { ScalarType } from '../sql-semantics/expressions.js'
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
import type { LoweringChoices } from '../codegen/shared/check-settings.js' // espalier-debt: import_against_direction (an engine is made for one choice of settings, whose type lowering declares)
import { builtinCallable } from '../postgres/builtins/inventory.js'
import { rustExpressionCanFail } from '../codegen/shared/check-rust-validity.js' // espalier-debt: import_against_direction (folding asks whether the evaluator's call can fail; that is a fact of the routine, not of generated code)
import { functionNullability, operatorNullability } from '../sql-semantics/nullability.js'
import {
  evaluateBound,
  evaluateRequirements,
  evaluatorError,
  mergedRequirement,
  type EvaluatedResult,
} from './expression-evaluation.js'
import { closedBound, Lowering, typedNull } from './planned-expression.js'

// Constants the planner's simplification computes, computed by the CHECK evaluator: each node the
// pass would execute becomes one closed bound expression, and the evaluator's answer for it is
// the engine's. A value the evaluator does not tell for certain is not computed here either, for
// the evaluator's reason: the value depends on the database, or computing it is not supported.
export type EvaluatorEngine = {
  // Answers each node when it is asked, running the evaluator for one not answered before.
  readonly engine: ConstantEngine
  // What simplifying each root with `engine` gives, with the evaluator run once per round for
  // every node a round asks that is not answered yet.
  // `assumed` gives what a closed part `refused` names comes to, by its key, where the pass asks it;
  // the keys of those whose NULL-ness or truth the pass reads are added to `read`.
  simplifyAll(
    roots: readonly IrNode[],
    facts: SimplificationFacts,
    context?: RootContext,
    parsed?: boolean,
    assumed?: ReadonlyMap<string, Supposed>,
    read?: Set<string>,
  ): Simplification[]
  // The closed part a node the pass executes stands for, where it is not computed for the settings
  // it reads or for a text longer than the generator's JavaScript engine holds: its key, and the
  // bound expression a target computes it by, of its type. Null for any other node.
  refused(node: Simplified): RefusedPart | null
  // How many times the evaluator has been run.
  readonly runs: () => number
  // What the evaluator returned for a node it was asked about, in the runtime's own form.
  result(node: Simplified): EvaluatedResult | undefined
  // The requirement code of the closed expressions together, as the evaluator's diagnostics code
  // what each leaves unknown: what a boolean's value turns on, and whether another is NULL.
  requirement(parts: readonly IrNode[]): number
}

type Question = { readonly expression: EvalExpression; readonly type: string }

export type RefusedPart = {
  readonly key: string
  readonly expression: EvalExpression
  readonly type: string
}

// What a closed part is supposed to come to where it is computed without failing: NULL, or a
// value, a boolean's truth apart.
export type Supposed = 'null' | 'value' | 'true' | 'false'

// The engine's answer for a part supposed to come to the value given. A value other than a
// boolean is computed again by the target from its expression.
function supposedAnswer(supposed: Supposed, question: Question): KeptAnswer {
  if (supposed === 'null')
    return {
      kind: 'value',
      value: { isNull: true, truth: null },
      literal: typedNull(question.type),
    }
  if (supposed === 'value')
    return { kind: 'value', value: { isNull: false, truth: null }, literal: null }
  const truth = supposed === 'true'
  return { kind: 'value', value: { isNull: false, truth }, literal: literal(question.type, truth) }
}

// What computing a closed part gives: it does not fail, and then whether it is known not to be
// NULL; or neither is known.
type Settled = 'present' | 'computed' | null

// An answer as it is kept for every later question of the same expression: a value by its literal
// where it has one, and otherwise without the expression that asked, since that one belongs to its
// own statement.
type KeptAnswer =
  | Exclude<EngineAnswer, { kind: 'value' }>
  | {
      readonly kind: 'value'
      readonly value: Omit<ComputedValue, 'expression'>
      readonly literal: EvalExpression | null
    }

const given = (answer: KeptAnswer, question: Question): EngineAnswer =>
  answer.kind === 'value'
    ? {
        kind: 'value',
        value: { ...answer.value, expression: answer.literal ?? question.expression },
      }
    : answer

const unsupported = {
  kind: 'not-computed',
  reason: 'unsupported',
} as const satisfies KeptAnswer
const databaseDependent: KeptAnswer = { kind: 'not-computed', reason: 'database' }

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
function present(reason: NotComputedReason): KeptAnswer {
  return { kind: 'not-computed', reason, present: true }
}

function holdsError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if ((value as { kind?: unknown }).kind === 'Error') return true
  return (Array.isArray(value) ? value : Object.values(value)).some(holdsError)
}

// Whether the closed expression, where it is computed without failing, is not NULL: it is a strict
// builtin that gives a value for any arguments that are values called with arguments that are, or
// one whose own computation shows it.
function presentWithout(
  expression: EvalExpression,
  settled: (part: EvalExpression) => Settled,
): boolean {
  // A type's output function returns a string for any value; it never returns NULL.
  if (expression.kind === 'io-to-text' && presentWithout(expression.operand, settled)) return true
  if (expression.kind === 'call' && expression.call.signature !== null) {
    // A routine of the deployment has no builtin's classification; its own computation decides.
    const classification = !builtinCall(expression.call.signature)
      ? null
      : expression.call.kind === 'operator'
        ? operatorNullability(expression.call.signature)
        : functionNullability(expression.call.signature)
    if (
      classification !== null &&
      classification.strict &&
      classification.nonNullInputs === 'total' &&
      expression.operands.every((operand) => presentWithout(operand, settled))
    )
      return true
  }
  return settled(expression) === 'present'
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
): KeptAnswer {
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
      value: { isNull: false, truth: null },
      literal: null,
    }
  if (result.kind === 'Null')
    return {
      kind: 'value',
      value: { isNull: true, truth: null },
      literal: null,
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
  return {
    kind: 'value',
    value: { isNull: false, truth: typeof result.value === 'boolean' ? result.value : null },
    literal: literal(question.type, result.value),
  }
}

function builtinCall(signature: string): boolean {
  return builtinCallable(signature) !== null
}

function callsOtherThanBuiltins(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const signature = (value as { signature?: unknown }).signature
  if (typeof signature === 'string' && !builtinCall(signature)) return true
  return Object.values(value).some(callsOtherThanBuiltins)
}

// An expression whose value turns on a setting is not computed: no setting is known here.
export function createEvaluatorEngine(choices: LoweringChoices = {}): EvaluatorEngine {
  // An answer is a fact of the closed expression alone, so one learned for any statement serves
  // every later one: what it needs to know of the expression's parts is computed for them, whether
  // or not a statement has asked about them.
  const answers = new Map<string, KeptAnswer>()
  const results = new Map<string, EvaluatedResult | undefined>()
  // The questions a target may answer: it is given the settings they read, or holds the text
  // longer than the JavaScript engine holds that computing them builds.
  const refusals = new Set<string>()
  const keep = (key: string, result: EvaluatedResult | undefined): void => {
    results.set(key, result)
    if (result?.engineLength === true || result?.readsSettings === true) refusals.add(key)
  }
  const closed = new Lowering(new Map(), true)
  let runs = 0

  const keyOf = (question: Question): string =>
    JSON.stringify([question.expression, question.type], (_, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )

  // The closed bound expression the evaluator computes for a node the pass executes, under the SET
  // clause entries of the SQL functions it is computed in. A routine of the deployment's catalog
  // is not computed here, but for the constructors a range type's creation makes, which the
  // evaluator implements.
  const question = (
    node: Simplified,
    settings: readonly (readonly string[])[] = [],
  ): Question | null => {
    if (
      node.kind === 'call' &&
      !builtinCall(node.call.signature) &&
      node.origins[0]?.kind !== 'captured-range-call'
    )
      return null
    const expression = closedBound(node, closed) as EvalExpression | null
    if (expression === null) return null
    const type = irType(expression)
    if (type === null) return null
    return {
      expression: settings.reduceRight<EvalExpression>(
        (operand, entries) => ({
          kind: 'routine-settings',
          type: type as ScalarType,
          settings: entries,
          operand,
        }),
        expression,
      ),
      type,
    }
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
      choices,
    )
    if (computed !== null) return computed
    if (questions.length === 1) return []
    return questions.map((item) => run([item])[0])
  }

  const answerOf = (key: string, question: Question): KeptAnswer => {
    const known = answers.get(key)
    if (known !== undefined) return known
    if (!results.has(key)) keep(key, run([question])[0])
    // What the answer asks of the expression's parts asks of the expression itself first, of which
    // its result is then all that is known.
    const settledPart = (part: EvalExpression): Settled =>
      part === question.expression ? settledResult(key) : settled(part)
    const answer = engineAnswer(
      question,
      results.get(key),
      // A literal is a Const by the time the planner runs: the parser computed it first, or the
      // catalog holds it. A literal asked of itself is the parser's computing it, which can fail.
      () =>
        !parsedLiteral(question.expression) &&
        !rustExpressionCanFail(
          question.expression,
          {},
          (part) => parsedLiteral(part) || settledPart(part) !== null,
        ),
      () => presentWithout(question.expression, settledPart),
    )
    answers.set(key, answer)
    return answer
  }
  const settledResult = (key: string): Settled =>
    presentResult(results.get(key)) ? 'present' : null
  // The server computes a part before what stands over it, so one that does not fail on its own
  // does not fail there either.
  const settled = (part: EvalExpression): Settled => {
    const type = irType(part)
    if (type === null) return null
    const asked = { expression: part, type }
    const key = keyOf(asked)
    const answer = answerOf(key, asked)
    if (answer.kind === 'value') return answer.value.isNull ? 'computed' : 'present'
    if (answer.kind === 'not-computed') {
      if (answer.present) return 'present'
      if (answer.noFailure) return 'computed'
    }
    return settledResult(key)
  }

  const learn = (keyed: ReadonlyMap<string, Question>): void => {
    const questions = [...keyed.values()]
    const computed = run(questions)
    ;[...keyed.keys()].forEach((key, index) => keep(key, computed[index]))
    for (const [key, question] of keyed) answerOf(key, question)
  }

  const engine: ConstantEngine = (node, settings) => {
    const asked = question(node, settings)
    return asked === null ? unsupported : given(answerOf(keyOf(asked), asked), asked)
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
        evaluateRequirements(asked, choices) ??
        asked.map((check) => evaluateRequirements([check], choices)?.[0])
      fresh.forEach((key, index) => requirements.set(key, computed[index] ?? -1))
    }
    return mergedRequirement(keys.map((key) => requirements.get(key)!))
  }

  return {
    engine,
    requirement,
    refused(node) {
      if (refusals.size === 0) return null
      const asked = question(node)
      if (asked === null) return null
      const key = keyOf(asked)
      return refusals.has(key) ? { key, ...asked } : null
    },
    simplifyAll(roots, facts, context = 'target', parsed = true, assumed = new Map(), read) {
      // The pass reads a constant's state only through these two fields of its value, so a part
      // whose fields are never read while the pass runs is one it plans alike whatever its value.
      let reading: Set<string> | undefined = read
      const watched = (answer: EngineAnswer, key: string): EngineAnswer => {
        if (answer.kind !== 'value' || read === undefined) return answer
        const { isNull, truth, expression } = answer.value
        return {
          kind: 'value',
          value: {
            get isNull() {
              reading?.add(key)
              return isNull
            },
            get truth() {
              reading?.add(key)
              return truth
            },
            expression,
          },
        }
      }
      // Each round answers what is known and records the rest, which one run then answers. A node
      // not answered yet is taken for a value its own question computes, so the nodes above it
      // are asked in the same round; what that guess decides is never kept, since the round with
      // nothing left to record asked only answered nodes, and so is what node-by-node answering
      // gives.
      for (;;) {
        const missing = new Map<string, Question>()
        const recording: ConstantEngine = (node, settings) => {
          const asked = question(node, settings)
          if (asked === null) return unsupported
          const key = keyOf(asked)
          const supposed = assumed.get(key)
          if (supposed !== undefined)
            return watched(given(supposedAnswer(supposed, asked), asked), key)
          const known = answers.get(key)
          if (known !== undefined) return given(known, asked)
          missing.set(key, asked)
          return {
            kind: 'value',
            value: { isNull: false, truth: null, expression: asked.expression },
          }
        }
        const simplified = roots.map((root) =>
          simplifyExpression(root, facts, recording, context, parsed),
        )
        if (missing.size === 0) {
          // What reads the result afterwards is not the pass.
          reading = undefined
          return simplified
        }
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
