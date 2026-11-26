import { assertUniqueCheckEntryNames, type CheckConstraintIdentity } from './check-rust-names.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import { checkRustAsset } from './check-rust-assets.js'
import {
  emitCheckRustEvaluator,
  UnsupportedCheckRustExpression,
  type CheckExecutionContext,
} from './check-rust-evaluator.js'
import { createCheckRustSourceCache, checkRustSourceCallables } from './check-rust-source-cache.js'
import { printItem, type RustFunction, type RustItem } from '../rust/ast.js'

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

export function assembleCheckRust(evaluator: {
  // The evaluators file.
  source: string
  callables: readonly string[]
  requiresRegex?: boolean
  sharedDeclarations?: readonly CheckRustSharedDeclaration[]
}): CheckRustSource {
  const maintained = maintainedSources.source()
  const timezoneCallables = checkRustCallableNames({
    ...maintained,
    modules: maintained.modules.map((module) => ({
      ...module,
      files: module.files.filter(
        (file) => module.name === 'pg_catalog' && /\/timezone(?:_|\.rs$)/u.test(file.path),
      ),
    })),
  })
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
    evaluator.callables.some((name) => timezoneCallables.has(name)) ||
    /\b(?:timestamptz_output_context|jsonb_input_from_timestamptz_context|format_accept_timezone|timestamptz_from_text_context|timetz_from_text_context|date_from_text_zone|timestamp_from_text_zone)\(/u.test(
      evaluator.source,
    )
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
          if (
            module.name === 'pg_catalog' &&
            !requiresTimezone &&
            /\/timezone(?:_|\.rs$)/u.test(file.path)
          )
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
          { path: 'evaluators.rs', source: evaluator.source },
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
      source: printCheckRustItems(evaluator.items),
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
        source: evaluatorSource,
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
  values: readonly { expression: EvalBoolExpression; type: string; entryName: string }[],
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
  const prepared = values.map(({ expression, type, entryName }) => {
    try {
      return {
        kind: 'supported' as const,
        type,
        evaluator: emitCheckRustEvaluator(expression, undefined, executionContext, false, {
          entryName,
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
          source: printCheckRustItems(parts.evaluatorItems),
          sharedDeclarations: parts.sharedDeclarations,
          callables: parts.callables,
          requiresRegex: parts.requiresRegex,
        })
      : null,
    parts,
  }
}
