import { createHash } from 'node:crypto'
import {
  assertUniqueCheckEntryNames,
  type CheckConstraintIdentity,
  type CheckRustValueEntryNames,
} from './check-rust-names.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import { checkRustAsset } from './check-rust-assets.js'
import { emitCheckRustEvaluator, type CheckExecutionContext } from './check-rust-evaluator.js'
import { loweringChoices, type LoweringChoices, type SettingName } from './check-settings.js'
import { UnsupportedCheckRustExpression } from './check-rust-unsupported.js'
import { checkRustSourceCallables, checkRustSourceFunctions } from './check-rust-source-cache.js'
import {
  printItem,
  rustBareExpressionNames,
  type RustFunction,
  type RustItem,
} from '../rust/ast.js' // espalier-debt: import_against_direction (every target's checks are printed as Rust first, by the Rust target's printer)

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
  // The items as printed into an evaluators file, where they already were.
  evaluatorSource?: string
  sharedDeclarations: readonly CheckRustSharedDeclaration[]
  callables: readonly string[]
  requiresRegex: boolean
}

// Generated items as the text of one file of the checks module.
export const printCheckRustItems = (items: readonly RustItem[]): string =>
  items.map((item) => printItem(item)).join('\n\n')

type CheckRustFile = CheckRustSource['modules'][number]['files'][number]

// What the last source seen at each path defines. Every evaluator's assembly asks this of every
// maintained file, so a file is scanned again only when its source is another.
const definitions = new Map<
  string,
  { source: string; callables: ReadonlySet<string>; functions: ReadonlySet<string> }
>()
function definedIn(file: CheckRustFile) {
  const known = definitions.get(file.path)
  if (known?.source === file.source) return known
  const alone: CheckRustSource = {
    schemaVersion: 1,
    modules: [{ name: '', dependencies: [], files: [file] }],
  }
  const defined = {
    source: file.source,
    callables: checkRustSourceCallables(alone),
    functions: checkRustSourceFunctions(alone),
  }
  definitions.set(file.path, defined)
  return defined
}

const filesOf = (source: Pick<CheckRustSource, 'modules'>): CheckRustFile[] =>
  source.modules.flatMap((module) => module.files)

const defines = (
  files: readonly CheckRustFile[],
  kind: 'callables' | 'functions',
  name: string,
): boolean => files.some((file) => definedIn(file)[kind].has(name))

const callablesOf = (source: CheckRustSource): Set<string> =>
  new Set(filesOf(source).flatMap((file) => [...definedIn(file).callables]))

// The maintained sources, read once.
let read: { source: CheckRustSource; callables: ReadonlySet<string> } | undefined
function maintained(): NonNullable<typeof read> {
  if (!read) {
    const source = JSON.parse(
      checkRustAsset('check-rust-sources.json').toString('utf8'),
    ) as CheckRustSource
    read = { source, callables: callablesOf(source) }
  }
  return read
}

export function checkRustCallableNames(source?: CheckRustSource): Set<string> {
  return source ? callablesOf(source) : new Set(maintained().callables)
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

// The maintained catalog files whose path matches, which every evaluator's assembly asks for.
const catalogFileLists = new Map<string, CheckRustFile[]>()
const catalogFiles = (path: RegExp): CheckRustFile[] => {
  let files = catalogFileLists.get(path.source)
  if (!files) {
    files = maintained().source.modules.flatMap((module) =>
      module.name === 'pg_catalog' ? module.files.filter((file) => path.test(file.path)) : [],
    )
    catalogFileLists.set(path.source, files)
  }
  return files
}

// Whether items call or pass, by name, a function of the timezone family, which they then need. Read
// from the tree, so a call is found wherever the emitter placed it.
const callsTimezone = (items: readonly RustItem[]): boolean => {
  const files = catalogFiles(timezoneFile)
  return [...rustBareExpressionNames(items)].some((name) => defines(files, 'functions', name))
}

const sharedItems = (declarations: readonly CheckRustSharedDeclaration[] = []): RustItem[] =>
  declarations.flatMap((declaration) => declaration.items)

// Generated evaluators with the runtime sources they need. Which sources those are is read from the
// items themselves, so nothing is inferred from printed text.
export function assembleCheckRust(
  // `printed` is the items as printed, where a caller holds them so.
  evaluators: { items: readonly RustItem[]; printed?: string } & CheckRustAssemblyOptions,
): CheckRustSource {
  return assemble(
    evaluators.printed ?? printCheckRustItems(evaluators.items),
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

// What an assembly keeps of the maintained modules, by what its evaluators require, with the
// callables those modules define. Every evaluator of a run is assembled, and only a few
// combinations of requirements occur, so each combination is selected once.
type CheckRustRequirements = {
  regex: boolean
  unicode: boolean
  jsonpathExecution: boolean
  timezone: boolean
}
const selections = new Map<
  string,
  { modules: CheckRustSource['modules']; callables: ReadonlySet<string> }
>()
function selectedModules(requires: CheckRustRequirements) {
  const key = JSON.stringify([
    requires.regex,
    requires.unicode,
    requires.jsonpathExecution,
    requires.timezone,
  ])
  const known = selections.get(key)
  if (known) return known
  const executionFiles =
    /\/jsonpath_(?:execute|arithmetic|conversions|keyvalue|methods|predicates|regex|timezone|abbreviations)\.rs$/u
  const modules = maintained().source.modules.flatMap((module) => {
    if (module.name === 'regex_engine' && !requires.regex) return []
    return [
      {
        ...module,
        dependencies: module.dependencies.filter(
          (name) => requires.regex || name !== 'regex_engine',
        ),
        files: module.files.filter((file) => {
          if (
            module.name === 'pg_catalog' &&
            !requires.jsonpathExecution &&
            executionFiles.test(file.path)
          )
            return false
          if (
            module.name === 'checkruntime' &&
            !requires.unicode &&
            /\/unicode(?:_tables)?\.rs$/u.test(file.path)
          )
            return false
          if (
            module.name === 'pg_catalog' &&
            !requires.unicode &&
            /\/text_unicode\.rs$/u.test(file.path)
          )
            return false
          if (
            module.name === 'pg_catalog' &&
            !requires.regex &&
            (/\/regex(?:_|\.rs$)/u.test(file.path) || /\/jsonpath_input\.rs$/u.test(file.path))
          )
            return false
          if (module.name === 'pg_catalog' && !requires.timezone && timezoneFile.test(file.path))
            return false
          return true
        }),
      },
    ]
  })
  const selection = { modules, callables: callablesOf({ schemaVersion: 1, modules }) }
  selections.set(key, selection)
  return selection
}

// The maintained modules evaluators need, as kept for every assembly: a caller copies them.
function assembledModules(
  // The items whose calls decide which sources are kept, and whether text beside them was stated
  // to call the timezone family.
  calls: { items: readonly RustItem[]; stated: boolean },
  evaluator: CheckRustAssemblyOptions,
): CheckRustSource['modules'] {
  const callsCatalog = (path: RegExp, kind: 'callables' | 'functions' = 'callables') => {
    const files = catalogFiles(path)
    return evaluator.callables.some((name) => defines(files, kind, name))
  }
  const requiresUnicode = callsCatalog(/\/text_unicode\.rs$/u)
  const requiresJsonpathExecution = callsCatalog(/\/jsonpath_execute\.rs$/u)
  const requiresTimezone =
    requiresJsonpathExecution ||
    calls.stated ||
    callsTimezone(calls.items) ||
    callsCatalog(timezoneFile, 'functions')
  const requiresRegex =
    requiresJsonpathExecution ||
    evaluator.requiresRegex === true ||
    callsCatalog(/\/regex(?:_|\.rs$)/u)
  const { modules, callables } = selectedModules({
    regex: requiresRegex,
    unicode: requiresUnicode,
    jsonpathExecution: requiresJsonpathExecution,
    timezone: requiresTimezone,
  })
  for (const name of evaluator.callables)
    if (!callables.has(name))
      throw new UnsupportedCheckRustExpression(`Rust CHECK callable has no implementation: ${name}`)
  return modules
}

function assemble(
  // The evaluators file.
  source: string,
  calls: { items: readonly RustItem[]; stated: boolean },
  evaluator: CheckRustAssemblyOptions,
): CheckRustSource {
  const modules = assembledModules(calls, evaluator)
  return {
    schemaVersion: 1,
    modules: [
      // A caller may edit what it is given.
      ...modules.map((module) => ({
        ...module,
        dependencies: [...module.dependencies],
        files: module.files.map((file) => ({ ...file })),
      })),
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
  const prepared = preparedCheckRust(expression, identity, loweringChoices(executionContext))
  return prepared.kind === 'supported'
    ? {
        kind: 'supported',
        evaluator: prepared.evaluator,
        source: assembleCheckRust({
          items: prepared.evaluator.items,
          callables: prepared.evaluator.callables,
          requiresRegex: prepared.requiresRegex,
          sharedDeclarations: prepared.evaluator.sharedDeclarations,
        }),
      }
    : prepared
}

// A check's evaluator, and whether the sources it is assembled with hold the regular expression
// engine; a group assembles its checks' evaluators together, so it never assembles one alone.
function preparedCheckRust(
  expression: EvalBoolExpression,
  identity: CheckConstraintIdentity | undefined,
  choices: LoweringChoices,
):
  | {
      kind: 'supported'
      evaluator: ReturnType<typeof emitCheckRustEvaluator>
      requiresRegex: boolean | undefined
    }
  | { kind: 'unsupported'; reason: string } {
  try {
    const evaluator = emitCheckRustEvaluator(expression, identity, choices)
    const modules = assembledModules(
      { items: [...evaluator.items, ...sharedItems(evaluator.sharedDeclarations)], stated: false },
      {
        callables: evaluator.callables,
        requiresRegex: evaluator.requiresRegex,
        sharedDeclarations: evaluator.sharedDeclarations,
      },
    )
    return {
      kind: 'supported',
      evaluator: {
        ...evaluator,
        requiresRegex: modules.some((module) => module.name === 'regex_engine'),
      },
      requiresRegex: evaluator.requiresRegex,
    }
  } catch (error) {
    if (error instanceof UnsupportedCheckRustExpression)
      return { kind: 'unsupported', reason: error.message }
    throw error
  }
}

// The text of values as emitting an evaluator reads them: every own property in its order, one
// holding undefined included, and an object met again as a reference to where it was first met,
// since emission tells a shared object from an equal copy. Undefined where a value holds anything
// such a text would not tell apart, as a function, a symbol, or an object other than a plain one
// or an array.
function emissionText(values: readonly unknown[]): string | undefined {
  const met = new Map<object, number>()
  const parts: string[] = []
  const write = (value: unknown): boolean => {
    if (value === undefined) parts.push('u')
    else if (value === null || typeof value === 'boolean' || typeof value === 'number')
      parts.push(Object.is(value, -0) ? '-0' : String(value))
    else if (typeof value === 'string') parts.push(JSON.stringify(value))
    else if (typeof value === 'bigint') parts.push(`${value}n`)
    else if (typeof value !== 'object') return false
    else {
      const seen = met.get(value)
      if (seen !== undefined) {
        parts.push(`#${seen}`)
        return true
      }
      met.set(value, met.size)
      const prototype = Object.getPrototypeOf(value) as unknown
      if (Object.getOwnPropertySymbols(value).length) return false
      if (Array.isArray(value)) {
        if (prototype !== Array.prototype) return false
        parts.push('[')
        for (let index = 0; index < value.length; index++) {
          if (!(index in value)) return false
          if (!write(value[index])) return false
          parts.push(',')
        }
        parts.push(']')
      } else {
        if (prototype !== Object.prototype && prototype !== null) return false
        parts.push('{')
        for (const [key, item] of Object.entries(value)) {
          parts.push(JSON.stringify(key), ':')
          if (!write(item)) return false
          parts.push(',')
        }
        parts.push('}')
      }
    }
    return true
  }
  return values.every(write) ? parts.join('') : undefined
}

// A check's preparation, by a digest of what preparing it reads, so the targets of one run, which
// group and prepare the same checks, emit each evaluator once. A long run keeps at most this many.
const keptPreparations = 16384
const preparations = new Map<string, ReturnType<typeof preparedCheckRust>>()

function preparedCheckRustOnce(
  expression: EvalBoolExpression,
  identity: CheckConstraintIdentity,
  choices: LoweringChoices,
): ReturnType<typeof preparedCheckRust> {
  const text = emissionText([expression, identity, choices])
  if (text === undefined) return preparedCheckRust(expression, identity, choices)
  const key = createHash('sha256').update(text).digest('base64')
  let prepared = preparations.get(key)
  if (!prepared) {
    prepared = preparedCheckRust(expression, identity, choices)
    if (preparations.size >= keptPreparations) preparations.clear()
    preparations.set(key, prepared)
  }
  return prepared
}

type PreparedPlanningEntry =
  | {
      kind: 'supported'
      entryName: string
      settings: readonly SettingName[]
      diagnosticEntryName?: string
    }
  | { kind: 'unsupported'; reason: string }

type CheckRustGroup = {
  // What is declared of the settings, for a caller that passes the entries' arguments; no entry
  // is lowered by it.
  declared: CheckExecutionContext
  checks: readonly (
    | {
        kind: 'supported'
        entryName: string
        diagnosticEntryName?: string
        inputs: ReturnType<typeof emitCheckRustEvaluator>['inputs']
        // The settings the entries take after the inputs.
        settings: readonly SettingName[]
        planning?: PreparedPlanningEntry
      }
    | { kind: 'unsupported'; reason: string; planning?: PreparedPlanningEntry }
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

// A group as a caller running its checks holds it, which may be written by hand: its entries then
// take the settings they list, or none.
type SupportedCheck = Extract<CheckRustGroup['checks'][number], { kind: 'supported' }>
type WrittenCheckRustGroup = Omit<CheckRustGroup, 'checks' | 'declared'> & {
  declared?: CheckExecutionContext
  checks: readonly (
    | (Omit<SupportedCheck, 'settings'> & {
        settings?: readonly SettingName[]
        // What is declared of this check's settings, in place of what the group declares.
        declared?: CheckExecutionContext
      })
    | Exclude<CheckRustGroup['checks'][number], SupportedCheck>
  )[]
}

export function prepareCheckRustGroup(
  constraints: readonly {
    expression: EvalBoolExpression
    planningExpression?: EvalBoolExpression
    identity: CheckConstraintIdentity
  }[],
  executionContext: CheckExecutionContext = {},
  // Inputs may parse values whose input needs the regular expression engine, e.g. jsonpath.
  inputsRequireRegex = false,
  // Callables the inputs' reads call beyond those the checks do, e.g. a type modifier's coercion.
  inputCallables: readonly string[] = [],
): WrittenCheckRustGroup {
  const { group } = prepareCheckRustGroupParts(
    constraints,
    executionContext,
    inputsRequireRegex,
    inputCallables,
  )
  // Each check says what is declared, so that the checks of several groups can run together.
  return {
    ...group,
    checks: group.checks.map((check) =>
      check.kind === 'supported' ? { ...check, declared: executionContext } : check,
    ),
  }
}

// A group of checks with the items its evaluators file is printed from, for a caller that
// combines several groups' evaluators.
export function prepareCheckRustGroupParts(
  constraints: readonly {
    expression: EvalBoolExpression
    planningExpression?: EvalBoolExpression
    identity: CheckConstraintIdentity
  }[],
  executionContext: CheckExecutionContext = {},
  inputsRequireRegex = false,
  inputCallables: readonly string[] = [],
): { group: CheckRustGroup; parts: CheckRustParts | null } {
  assertUniqueCheckEntryNames(constraints.map((constraint) => constraint.identity))
  const prepared = constraints.map(({ expression, identity }) =>
    preparedCheckRustOnce(expression, identity, loweringChoices(executionContext)),
  )
  const preparedPlanning = constraints.map(({ planningExpression, identity }) =>
    planningExpression
      ? preparedCheckRustOnce(
          planningExpression,
          { ...identity, planning: true },
          loweringChoices(executionContext),
        )
      : undefined,
  )
  const supported = [
    ...prepared.flatMap((item) => (item.kind === 'supported' ? [item.evaluator] : [])),
    ...preparedPlanning.flatMap((item) =>
      item && item.kind === 'supported' ? [item.evaluator] : [],
    ),
  ]
  const declarations = new Map(
    supported.flatMap((item) => item.sharedDeclarations.map((d) => [d.name, d] as const)),
  )
  const evaluatorItems = supported.flatMap((item) => item.items)
  const evaluatorSource = supported.length ? printCheckRustItems(evaluatorItems) : null
  const callables = [
    ...new Set([...supported.flatMap((item) => item.callables), ...inputCallables]),
  ]
  const requiresRegex = inputsRequireRegex || supported.some((item) => item.requiresRegex)
  // The evaluators file is the one already printed.
  const source = evaluatorSource
    ? assemble(
        evaluatorSource,
        {
          items: [...evaluatorItems, ...sharedItems([...declarations.values()])],
          stated: false,
        },
        { sharedDeclarations: [...declarations.values()], callables, requiresRegex },
      )
    : null
  return {
    group: {
      declared: executionContext,
      callables,
      checks: prepared.map((item, index) => {
        const planItem = preparedPlanning[index]
        const planning: PreparedPlanningEntry | undefined = planItem
          ? planItem.kind === 'supported'
            ? {
                kind: 'supported',
                entryName: planItem.evaluator.entryName,
                settings: planItem.evaluator.settings,
                ...(planItem.evaluator.diagnosticEntryName
                  ? { diagnosticEntryName: planItem.evaluator.diagnosticEntryName }
                  : {}),
              }
            : planItem
          : undefined
        return item.kind === 'supported'
          ? {
              kind: 'supported',
              entryName: item.evaluator.entryName,
              inputs: item.evaluator.inputs,
              settings: item.evaluator.settings,
              ...(item.evaluator.diagnosticEntryName
                ? { diagnosticEntryName: item.evaluator.diagnosticEntryName }
                : {}),
              ...(planning ? { planning } : {}),
            }
          : { ...item, ...(planning ? { planning } : {}) }
      }),
      evaluatorSource,
      sharedDeclarations: [...declarations.values()],
      requiresRegex,
      callsTimezone: callsTimezone([...evaluatorItems, ...sharedItems([...declarations.values()])]),
      source,
    },
    parts:
      source && evaluatorSource
        ? {
            evaluatorItems,
            evaluatorSource,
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
  choices: LoweringChoices = {},
): {
  values: readonly (
    | {
        kind: 'supported'
        entryName: string
        // The entry giving the requirement code an unknown value waits on, where it names one.
        requirementEntryName?: string
        type: string
        inputs: ReturnType<typeof emitCheckRustEvaluator>['inputs']
        // The settings the entries take after the inputs.
        settings: readonly SettingName[]
      }
    | { kind: 'unsupported'; reason: string }
  )[]
  source: CheckRustSource | null
  // What the source is assembled from, for combining with other groups' entries.
  parts: CheckRustParts | null
} {
  const prepared = values.map(({ expression, type, ...names }) => {
    try {
      return {
        kind: 'supported' as const,
        type,
        evaluator: emitCheckRustEvaluator(expression, undefined, choices, false, {
          ...names,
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
            ...(item.evaluator.requirementEntryName
              ? { requirementEntryName: item.evaluator.requirementEntryName }
              : {}),
            type: item.type,
            inputs: item.evaluator.inputs,
            settings: item.evaluator.settings,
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
