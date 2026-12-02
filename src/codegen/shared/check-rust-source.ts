import {
  assertUniqueCheckEntryNames,
  type CheckConstraintIdentity,
  type CheckRustValueEntryNames,
} from './check-rust-names.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import { checkRustAsset } from './check-rust-assets.js'
import { emitCheckRustEvaluator, type CheckExecutionContext } from './check-rust-evaluator.js'
import { UnsupportedCheckRustExpression } from './check-rust-unsupported.js'
import {
  createCheckRustSourceCache,
  checkRustSourceCallables,
  checkRustSourceFunctions,
} from './check-rust-source-cache.js'
import {
  printItem,
  rustBareExpressionNames,
  type RustFunction,
  type RustItem,
} from '../rust/ast.js'

export type CheckRustSource = {
  schemaVersion: 1
  modules: {
    name: string
    dependencies: string[]
    files: { path: string; source: string }[]
  }[]
}

// Items several evaluators share, such as a regex profile's data, declared once under their name.
export type CheckRustSharedDeclaration = { name: string; items: readonly RustItem[] }

// What an evaluators file is assembled from, kept as items so that groups can be combined.
export type CheckRustParts = {
  evaluatorItems: readonly RustFunction[]
  sharedDeclarations: readonly CheckRustSharedDeclaration[]
  callables: readonly string[]
  requiresRegex: boolean
}

// Generated items as the text of one file of the checks module.
export const printCheckRustItems = (items: readonly RustItem[]): string =>
  items.map((item) => printItem(item)).join('\n\n')

const maintainedSources = createCheckRustSourceCache(() =>
  checkRustAsset('check-rust-sources.json'),
)

export function checkRustCallableNames(source?: CheckRustSource): Set<string> {
  return source ? checkRustSourceCallables(source) : maintainedSources.callables()
}

// What assembly takes beside the evaluators file: the runtime callables the evaluators and their
// inputs call, whether a lowering needs the regular expression engine without calling a regex
// callable, and the declarations evaluators share.
type CheckRustAssemblyOptions = {
  callables: readonly string[]
  requiresRegex?: boolean
  sharedDeclarations?: readonly CheckRustSharedDeclaration[]
}

// The timezone family of the maintained sources: all of it is kept or dropped together.
const timezoneFile = /\/timezone(?:_|\.rs$)/u

// The functions the timezone family defines; an evaluator calling one by name needs the family.
function timezoneFunctions(): Set<string> {
  const maintained = maintainedSources.source()
  return checkRustSourceFunctions({
    ...maintained,
    modules: maintained.modules.map((module) => ({
      ...module,
      files: module.files.filter(
        (file) => module.name === 'pg_catalog' && timezoneFile.test(file.path),
      ),
    })),
  })
}

// Whether items call or pass, by name, one of the functions. Read from the tree, so a call is found
// wherever the emitter placed it.
const callsAny = (items: readonly RustItem[], functions: ReadonlySet<string>): boolean =>
  [...rustBareExpressionNames(items)].some((name) => functions.has(name))

const sharedItems = (declarations: readonly CheckRustSharedDeclaration[] = []): RustItem[] =>
  declarations.flatMap((declaration) => declaration.items)

// Generated evaluators with the runtime sources they need. Which sources those are is read from the
// items themselves, so nothing is inferred from printed text.
export function assembleCheckRust(
  evaluators: { items: readonly RustItem[] } & CheckRustAssemblyOptions,
): CheckRustSource {
  return assemble(
    printCheckRustItems(evaluators.items),
    { items: [...evaluators.items, ...sharedItems(evaluators.sharedDeclarations)], stated: false },
    evaluators,
  )
}

// Evaluators written as text, such as a test's probe entries, or generated evaluators of several
// groups joined as text. Text is not read for its calls, so the caller states whether it calls a
// function of the timezone family by name.
export function assembleWrittenCheckRust(
  evaluators: { source: string; callsTimezone: boolean } & CheckRustAssemblyOptions,
): CheckRustSource {
  return assemble(
    evaluators.source,
    { items: sharedItems(evaluators.sharedDeclarations), stated: evaluators.callsTimezone },
    evaluators,
  )
}

function assemble(
  // The evaluators file.
  source: string,
  // The items whose calls decide which sources are kept, and whether text beside them was stated
  // to call the timezone family.
  calls: { items: readonly RustItem[]; stated: boolean },
  evaluator: CheckRustAssemblyOptions,
): CheckRustSource {
  const maintained = maintainedSources.source()
  const timezoneDefinitions = timezoneFunctions()
  const unicodeCallables = checkRustCallableNames({
    ...maintained,
    modules: maintained.modules.map((module) => ({
      ...module,
      files: module.files.filter(
        (file) => module.name === 'pg_catalog' && /\/text_unicode\.rs$/u.test(file.path),
      ),
    })),
  })
  const requiresUnicode = evaluator.callables.some((name) => unicodeCallables.has(name))
  const executionSource = /\/jsonpath_execute\.rs$/u
  const executionFiles =
    /\/jsonpath_(?:execute|arithmetic|conversions|keyvalue|methods|predicates|regex|timezone|abbreviations)\.rs$/u
  const executionCallables = checkRustCallableNames({
    ...maintained,
    modules: maintained.modules.map((module) => ({
      ...module,
      files: module.files.filter(
        (file) => module.name === 'pg_catalog' && executionSource.test(file.path),
      ),
    })),
  })
  const requiresJsonpathExecution = evaluator.callables.some((name) => executionCallables.has(name))
  const requiresTimezone =
    requiresJsonpathExecution ||
    calls.stated ||
    callsAny(calls.items, timezoneDefinitions) ||
    evaluator.callables.some((name) => timezoneDefinitions.has(name))
  const regexCallables = checkRustCallableNames({
    ...maintained,
    modules: maintained.modules.map((module) => ({
      ...module,
      files: module.files.filter(
        (file) => module.name === 'pg_catalog' && /\/regex(?:_|\.rs$)/u.test(file.path),
      ),
    })),
  })
  const requiresRegex =
    requiresJsonpathExecution ||
    evaluator.requiresRegex === true ||
    evaluator.callables.some((name) => regexCallables.has(name))
  const modules = maintained.modules.flatMap((module) => {
    if (module.name === 'regex_engine' && !requiresRegex) return []
    return [
      {
        ...module,
        dependencies: module.dependencies.filter(
          (name) => requiresRegex || name !== 'regex_engine',
        ),
        files: module.files.filter((file) => {
          if (
            module.name === 'pg_catalog' &&
            !requiresJsonpathExecution &&
            executionFiles.test(file.path)
          )
            return false
          if (
            module.name === 'checkruntime' &&
            !requiresUnicode &&
            /\/unicode(?:_tables)?\.rs$/u.test(file.path)
          )
            return false
          if (
            module.name === 'pg_catalog' &&
            !requiresUnicode &&
            /\/text_unicode\.rs$/u.test(file.path)
          )
            return false
          if (
            module.name === 'pg_catalog' &&
            !requiresRegex &&
            (/\/regex(?:_|\.rs$)/u.test(file.path) || /\/jsonpath_input\.rs$/u.test(file.path))
          )
            return false
          if (module.name === 'pg_catalog' && !requiresTimezone && timezoneFile.test(file.path))
            return false
          return true
        }),
      },
    ]
  })
  const available = checkRustCallableNames({ schemaVersion: 1, modules })
  for (const name of evaluator.callables)
    if (!available.has(name))
      throw new UnsupportedCheckRustExpression(`Rust CHECK callable has no implementation: ${name}`)
  return {
    schemaVersion: 1,
    modules: [
      ...modules,
      {
        name: 'checks',
        dependencies: ['checkruntime', 'pg_catalog'],
        files: [
          { path: 'evaluators.rs', source },
          ...(evaluator.sharedDeclarations ?? []).map((declaration) => ({
            path: `profiles/${declaration.name}.rs`,
            source: printCheckRustItems(declaration.items),
          })),
        ],
      },
    ],
  }
}

export function prepareCheckRust(
  expression: EvalBoolExpression,
  identity?: CheckConstraintIdentity,
  executionContext: CheckExecutionContext = {},
):
  | {
      kind: 'supported'
      evaluator: ReturnType<typeof emitCheckRustEvaluator>
      source: CheckRustSource
    }
  | { kind: 'unsupported'; reason: string } {
  try {
    const evaluator = emitCheckRustEvaluator(expression, identity, executionContext)
    const source = assembleCheckRust({
      items: evaluator.items,
      callables: evaluator.callables,
      requiresRegex: evaluator.requiresRegex,
      sharedDeclarations: evaluator.sharedDeclarations,
    })
    return {
      kind: 'supported',
      evaluator: {
        ...evaluator,
        requiresRegex: source.modules.some((module) => module.name === 'regex_engine'),
      },
      source,
    }
  } catch (error) {
    if (error instanceof UnsupportedCheckRustExpression)
      return { kind: 'unsupported', reason: error.message }
    throw error
  }
}

type CheckRustGroup = {
  checks: readonly (
    | {
        kind: 'supported'
        entryName: string
        diagnosticEntryName?: string
        inputs: ReturnType<typeof emitCheckRustEvaluator>['inputs']
      }
    | { kind: 'unsupported'; reason: string }
  )[]
  // The evaluators file of `source`.
  evaluatorSource: string | null
  sharedDeclarations?: readonly CheckRustSharedDeclaration[]
  source: CheckRustSource | null
  requiresRegex: boolean
  // The runtime callables the checks and the inputs' reads call.
  callables?: readonly string[]
  // Whether the evaluators call a function of the timezone family by name, read from their items,
  // for a caller that assembles `evaluatorSource` with other text.
  callsTimezone?: boolean
}

export function prepareCheckRustGroup(
  constraints: readonly { expression: EvalBoolExpression; identity: CheckConstraintIdentity }[],
  executionContext: CheckExecutionContext = {},
  // Inputs may parse values whose input needs the regular expression engine, e.g. jsonpath.
  inputsRequireRegex = false,
  // Callables the inputs' reads call beyond those the checks do, e.g. a type modifier's coercion.
  inputCallables: readonly string[] = [],
): CheckRustGroup {
  return prepareCheckRustGroupParts(
    constraints,
    executionContext,
    inputsRequireRegex,
    inputCallables,
  ).group
}

// A group of checks with the items its evaluators file is printed from, for a caller that
// combines several groups' evaluators.
export function prepareCheckRustGroupParts(
  constraints: readonly { expression: EvalBoolExpression; identity: CheckConstraintIdentity }[],
  executionContext: CheckExecutionContext = {},
  inputsRequireRegex = false,
  inputCallables: readonly string[] = [],
): { group: CheckRustGroup; parts: CheckRustParts | null } {
  assertUniqueCheckEntryNames(constraints.map((constraint) => constraint.identity))
  const prepared = constraints.map(({ expression, identity }) =>
    prepareCheckRust(expression, identity, executionContext),
  )
  const supported = prepared.flatMap((item) => (item.kind === 'supported' ? [item.evaluator] : []))
  const declarations = new Map(
    supported.flatMap((item) => item.sharedDeclarations.map((d) => [d.name, d] as const)),
  )
  const evaluatorItems = supported.flatMap((item) => item.items)
  const evaluatorSource = supported.length ? printCheckRustItems(evaluatorItems) : null
  const callables = [
    ...new Set([...supported.flatMap((item) => item.callables), ...inputCallables]),
  ]
  const requiresRegex = inputsRequireRegex || supported.some((item) => item.requiresRegex)
  const source = evaluatorSource
    ? assembleCheckRust({
        items: evaluatorItems,
        sharedDeclarations: [...declarations.values()],
        callables,
        requiresRegex,
      })
    : null
  return {
    group: {
      callables,
      checks: prepared.map((item) =>
        item.kind === 'supported'
          ? {
              kind: 'supported',
              entryName: item.evaluator.entryName,
              inputs: item.evaluator.inputs,
              ...(item.evaluator.diagnosticEntryName
                ? { diagnosticEntryName: item.evaluator.diagnosticEntryName }
                : {}),
            }
          : item,
      ),
      evaluatorSource,
      sharedDeclarations: [...declarations.values()],
      requiresRegex,
      callsTimezone: callsAny(
        [...evaluatorItems, ...sharedItems([...declarations.values()])],
        timezoneFunctions(),
      ),
      source,
    },
    parts:
      source && evaluatorSource
        ? {
            evaluatorItems,
            sharedDeclarations: [...declarations.values()],
            callables,
            requiresRegex,
          }
        : null,
  }
}

// Expressions evaluated for their values: one entry per expression, of the type it bound to,
// assembled into one source like a group of checks.
export function prepareCheckRustValueGroup(
  values: readonly ({ expression: EvalBoolExpression; type: string } & CheckRustValueEntryNames)[],
  executionContext: CheckExecutionContext = {},
): {
  values: readonly (
    | {
        kind: 'supported'
        entryName: string
        type: string
        inputs: ReturnType<typeof emitCheckRustEvaluator>['inputs']
      }
    | { kind: 'unsupported'; reason: string }
  )[]
  source: CheckRustSource | null
  // What the source is assembled from, for combining with other groups' entries.
  parts: CheckRustParts | null
} {
  const prepared = values.map(({ expression, type, entryName, checkEntryNames }) => {
    try {
      return {
        kind: 'supported' as const,
        type,
        evaluator: emitCheckRustEvaluator(expression, undefined, executionContext, false, {
          entryName,
          checkEntryNames,
          type,
        }),
      }
    } catch (error) {
      if (error instanceof UnsupportedCheckRustExpression)
        return { kind: 'unsupported' as const, reason: error.message }
      throw error
    }
  })
  const supported = prepared.flatMap((item) => (item.kind === 'supported' ? [item.evaluator] : []))
  const declarations = new Map(
    supported.flatMap((item) => item.sharedDeclarations.map((d) => [d.name, d] as const)),
  )
  const parts = supported.length
    ? {
        evaluatorItems: supported.flatMap((item) => item.items),
        sharedDeclarations: [...declarations.values()],
        callables: [...new Set(supported.flatMap((item) => item.callables))],
        requiresRegex: supported.some((item) => item.requiresRegex),
      }
    : null
  return {
    values: prepared.map((item) =>
      item.kind === 'supported'
        ? {
            kind: 'supported',
            entryName: item.evaluator.entryName,
            type: item.type,
            inputs: item.evaluator.inputs,
          }
        : item,
    ),
    source: parts
      ? assembleCheckRust({
          items: parts.evaluatorItems,
          sharedDeclarations: parts.sharedDeclarations,
          callables: parts.callables,
          requiresRegex: parts.requiresRegex,
        })
      : null,
    parts,
  }
}
