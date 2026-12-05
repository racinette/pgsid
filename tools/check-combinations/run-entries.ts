import { checkEvaluatorRuntime } from '../../src/codegen/shared/check-evaluator-assets.js'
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
  | { readonly kind: 'unknown' }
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
    }
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'threw'; readonly message: string }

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
      )
  } catch (cause) {
    return halves(cause)
  }
  return group.values.map((value): Compiled => {
    if (value.kind === 'unsupported') return value
    const entry = module[typescriptRuntimeName(value.entryName)]
    if (typeof entry !== 'function') return { kind: 'threw', message: 'no entry of its name' }
    return {
      kind: 'entry',
      inputs: value.inputs.map((input) => ({
        name: input.name,
        nullness: input.nullness === true,
      })),
      run: (args) => {
        // An input only tested for NULL is given as the test's own result.
        const values = value.inputs.map((input) => {
          const given = args.get(input.name)!
          return input.nullness ? { kind: 'Value', value: given.kind === 'Null' } : given
        })
        try {
          return outcomeOf((entry as (...values: unknown[]) => EvaluatedResult)(...values))
        } catch (cause) {
          return { kind: 'threw', message: messageOf(cause) }
        }
      },
    }
  })
}
