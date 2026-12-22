import { settingArguments } from '../../src/codegen/shared/check-settings.js'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { checkEvaluatorRuntime } from '../../src/codegen/shared/check-evaluator-assets.js'
import { checkRustAssetUrl } from '../../src/codegen/shared/check-rust-assets.js'
import { checkRustValueEntryNames } from '../../src/codegen/shared/check-rust-names.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { prepareCheckRustValueGroup } from '../../src/codegen/shared/check-rust-source.js'
import {
  translateCheckRustTypescriptChecks,
  typescriptRuntimeName,
} from '../../src/codegen/shared/check-rust-transpile.js'
import {
  evaluatorError,
  evaluatorModule,
  type EvaluatedResult,
} from '../../src/query/expression-evaluation.js'
import type { EvalBoolExpression } from '../../src/sql-semantics/check-expressions.js'

// What our side gave for an expression over values: a value as text or as a truth, NULL, the
// SQLSTATE it raised, a value known only not to be NULL, one the database decides, or none.
export type Outcome =
  | { readonly kind: 'value'; readonly text: string }
  | { readonly kind: 'null' }
  | { readonly kind: 'error'; readonly code: string }
  | { readonly kind: 'present' }
  // `named` where the evaluation itself tells why: it met a text past the engine's length.
  | { readonly kind: 'unknown'; readonly named?: string }
  | { readonly kind: 'unimplemented' }
  // The generator or the generated code threw something that is no result.
  | { readonly kind: 'threw'; readonly message: string }

export type Entry = { readonly expression: EvalBoolExpression; readonly type: string }

// The values of the columns an entry reads, by name.
export type Arguments = ReadonlyMap<string, EvaluatedResult>

// An entry compiled, to be run over one value for each column it reads.
export type Compiled =
  | {
      readonly kind: 'entry'
      readonly inputs: readonly { readonly name: string; readonly nullness: boolean }[]
      readonly run: (args: Arguments) => Outcome
      // Which call of the runtime first gave a result of the kind the entry gives over the values,
      // reading none of that kind: its name, or null where a value read is of that kind already.
      readonly cause: (args: Arguments) => string | null
    }
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'threw'; readonly message: string }

const runtimeModule = <T>(path: string): T =>
  createRequire(import.meta.url)(fileURLToPath(checkRustAssetUrl(path))) as T

// How many times the runtime has answered unknown for a text the engine refused, and why such an
// unknown is so, as a check's caller tells it.
const lengthRefusals = (): number =>
  runtimeModule<{ engineLengthRefused(): number }>(
    'check-evaluation/langruntime/runtime.js',
  ).engineLengthRefused()
function lengthReason(): string {
  const runtime = runtimeModule<{
    checkEngineLengthRequirement(): number
    checkRequirementMessage(reason: number): { kind: string; value?: string }
  }>('check-evaluation/checkruntime/runtime.js')
  return runtime.checkRequirementMessage(runtime.checkEngineLengthRequirement()).value!.trimEnd()
}

export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? `${cause.name}: ${cause.message.split('\n')[0]}` : String(cause)

export function outcomeOf(result: EvaluatedResult): Outcome {
  switch (result.kind) {
    case 'Null':
      return { kind: 'null' }
    case 'Value':
      return { kind: 'value', text: String(result.value) }
    case 'Error': {
      const error = evaluatorError(result.value)
      return error === null
        ? { kind: 'threw', message: `an error with no SQLSTATE: ${JSON.stringify(result)}` }
        : { kind: 'error', code: error.code }
    }
    case 'Unknown':
      return { kind: 'unknown' }
    case 'Unimplemented':
      return { kind: 'unimplemented' }
    default:
      return { kind: 'present' }
  }
}

// The kind of result traced in the run going on, and the call that first gave it, where one is
// traced.
let tracing: { readonly kind: string; cause: string | null } | null = null

// Whether a value holds one of the kind traced, looked for as deep as a value's parts are few.
function holds(value: unknown, kind: string, budget = { left: 400 }): boolean {
  if (value === null || typeof value !== 'object' || --budget.left < 0) return false
  if ((value as { kind?: unknown }).kind === kind) return true
  return Object.values(value).some((part) => holds(part, kind, budget))
}

// A runtime module whose functions tell the run traced which of them first gave its kind.
function traced(module: Record<string, unknown>): Record<string, unknown> {
  const wrapped = new Map<string, unknown>()
  return new Proxy(module, {
    get(target, key) {
      const value = target[key as string]
      if (typeof value !== 'function' || typeof key !== 'string') return value
      if (!wrapped.has(key))
        wrapped.set(key, (...args: unknown[]) => {
          const result = (value as (...args: unknown[]) => unknown)(...args)
          const trace = tracing
          if (
            trace !== null &&
            trace.cause === null &&
            (result as { kind?: unknown } | null)?.kind === trace.kind &&
            !args.some((arg) => holds(arg, trace.kind))
          )
            trace.cause = key
          return result
        })
      return wrapped.get(key)
    },
  })
}

// The entries of one module, each supported or not on its own; one that cannot be built for all
// of them is built for each half, so that only the entry it cannot be built for is lost.
export function compileEntries(
  entries: readonly Entry[],
  context: CheckExecutionContext,
): Compiled[] {
  if (entries.length === 0) return []
  const halves = (cause: unknown): Compiled[] => {
    if (entries.length === 1) return [{ kind: 'threw', message: messageOf(cause) }]
    const middle = entries.length >> 1
    return [
      ...compileEntries(entries.slice(0, middle), context),
      ...compileEntries(entries.slice(middle), context),
    ]
  }
  let group: ReturnType<typeof prepareCheckRustValueGroup>
  let module: Record<string, unknown> = {}
  try {
    group = prepareCheckRustValueGroup(
      entries.map((entry, index) => ({
        ...entry,
        ...checkRustValueEntryNames('combination', String(index)),
      })),
      context,
    )
    if (group.source)
      module = evaluatorModule(
        translateCheckRustTypescriptChecks(group.source, checkEvaluatorRuntime()),
        traced,
      )
  } catch (cause) {
    return halves(cause)
  }
  return group.values.map((value): Compiled => {
    if (value.kind === 'unsupported') return value
    const entry = module[typescriptRuntimeName(value.entryName)]
    if (typeof entry !== 'function') return { kind: 'threw', message: 'no entry of its name' }
    // An input only tested for NULL is given as the test's own result.
    const called = (args: Arguments): EvaluatedResult =>
      (entry as (...values: unknown[]) => EvaluatedResult)(
        ...value.inputs.map((input) => {
          const given = args.get(input.name)!
          return input.nullness ? { kind: 'Value', value: given.kind === 'Null' } : given
        }),
        ...settingArguments(value.settings, context),
      )
    return {
      kind: 'entry',
      inputs: value.inputs.map((input) => ({
        name: input.name,
        nullness: input.nullness === true,
      })),
      run: (args) => {
        try {
          const refused = lengthRefusals()
          const outcome = outcomeOf(called(args))
          return outcome.kind === 'unknown' && lengthRefusals() !== refused
            ? { kind: 'unknown', named: lengthReason() }
            : outcome
        } catch (cause) {
          return { kind: 'threw', message: messageOf(cause) }
        }
      },
      cause: (args) => {
        const kind = called(args).kind
        tracing = { kind, cause: null }
        try {
          called(args)
          return tracing.cause
        } finally {
          tracing = null
        }
      },
    }
  })
}
