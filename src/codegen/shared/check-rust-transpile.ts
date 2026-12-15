import { createHash } from 'node:crypto'
import { parseRust } from '../../../tools/check-transpiler/typescript/rust-wasm.js'
import {
  goDeclared,
  goReferences,
  transpileGo,
  transpileGoDocument,
} from '../../../tools/check-transpiler/typescript/go-wasm.js'
import {
  structUnknownName,
  transpile,
  transpileGrowth,
  transpileModule,
} from '../../../tools/check-transpiler/typescript/transpile.js'
export {
  checkTypescriptArtifacts,
  typescriptRuntimeName,
} from '../../../tools/check-transpiler/typescript/split.js'
import {
  checkTypescriptArtifacts,
  renderCheckTypescriptChecks,
  renderedText,
  splitCheckTypescript,
  splitCheckTypescriptRuntime,
  type CheckTypescriptFacts,
  type RenderedStatement,
} from '../../../tools/check-transpiler/typescript/split.js'
import {
  describeRenderedCheckTypescript,
  type DescribedCheckTypescript,
} from '../../../tools/check-transpiler/typescript/prune.js'
import { checkRustAsset } from './check-rust-assets.js'
import type { CheckRustSource } from './check-rust-source.js'
import { fileNotices, postgresqlModules, sourceNotice } from './source-notices.js'

// The notices a translation of the sources' files, or of one module's, begins with. A translation of
// an evaluator module begins with PostgreSQL's, whatever its sources say.
export function sourceNotices(source: string | CheckRustSource, module?: string): string {
  const modules =
    typeof source === 'string'
      ? [{ name: undefined, files: [{ source }] }]
      : source.modules.filter((item) => !module || item.name === module)
  const notices = modules.flatMap((item) => item.files.map((file) => sourceNotice(file.source)))
  const postgresql =
    modules.some((item) => item.name !== undefined && postgresqlModules.has(item.name)) ||
    notices.some((notice) => notice.postgresql)
  const header = fileNotices(
    postgresql,
    notices.map((notice) => notice.notice),
  )
  return header.length ? header.join('\n\n') + '\n' : ''
}

type RustType = {
  kind: string
  inner?: RustType
  segments?: string[]
  typeArguments?: RustType[]
}
type RustItem = {
  kind: string
  name: string
  module?: string
  visibility?: string
  derives?: string[]
  fields?: { type: RustType }[]
  variants?: { payload?: RustType }[]
  parameters?: { type: RustType }[]
  returnType?: RustType
}

function valueOptions(items: RustItem[]): {
  immutableValueTypes: string[]
  readonlyValueTypes: string[]
} {
  const declarations = new Map(items.map((item) => [item.name, item]))
  const readonlyValueTypes = new Set<string>()
  const roots: RustType[] = []
  const visit = (type: RustType): void => {
    if (type.kind === 'reference') {
      if (type.inner) visit(type.inner)
      return
    }
    if (type.segments?.[0] === 'Vec') {
      for (const argument of type.typeArguments ?? []) {
        visit(argument)
      }
      return
    }
    const name = type.segments?.length === 1 ? type.segments[0] : undefined
    if (!name || readonlyValueTypes.has(name)) return
    const declaration = declarations.get(name)
    if (!declaration || !['struct', 'enum'].includes(declaration.kind)) return
    readonlyValueTypes.add(name)
    for (const field of declaration.fields ?? []) visit(field.type)
    for (const variant of declaration.variants ?? []) if (variant.payload) visit(variant.payload)
  }
  for (const item of items) {
    if (
      item.kind !== 'function' ||
      item.visibility !== 'public' ||
      !(
        item.module === 'checks' ||
        item.name === 'evaluate_check' ||
        item.name.startsWith('evaluate_check_') ||
        // Diagnostic checks return the runtime's evaluation result, so the runtime's own
        // contract has to cover it even when no check in the group is diagnostic.
        item.name === 'make_check_evaluation_result' ||
        item.name.startsWith('sql__')
      )
    )
      continue
    for (const parameter of item.parameters ?? []) {
      roots.push(parameter.type)
      visit(parameter.type)
    }
    if (item.returnType) {
      roots.push(item.returnType)
      visit(item.returnType)
    }
  }
  const immutableValueTypes = new Set<string>()
  const immutable = (type: RustType, visiting: Set<string>): boolean => {
    if (type.kind === 'reference') return type.inner ? immutable(type.inner, visiting) : false
    if (type.segments?.length !== 1) return false
    const name = type.segments[0]!
    if (name === 'Vec') return false
    const declaration = declarations.get(name)
    if (!declaration) return true
    if (visiting.has(name)) return false
    const next = new Set(visiting).add(name)
    return [
      ...(declaration.fields ?? []).map((field) => field.type),
      ...(declaration.variants ?? []).flatMap((variant) =>
        variant.payload ? [variant.payload] : [],
      ),
    ].every((field) => immutable(field, next))
  }
  // Thousands of signatures name the same few types.
  for (const type of new Map(roots.map((type) => [JSON.stringify(type), type])).values()) {
    if (immutable(type, new Set())) continue
    const declaration =
      type.segments?.length === 1 ? declarations.get(type.segments[0]!) : undefined
    if (
      declaration?.kind !== 'enum' ||
      declaration.visibility !== 'public' ||
      !declaration.derives?.includes('Clone')
    ) {
      throw new Error('Owned CHECK inputs and results require a public Clone value enum')
    }
  }
  for (const name of readonlyValueTypes)
    if (immutable({ kind: 'path', segments: [name] }, new Set())) immutableValueTypes.add(name)
  return {
    immutableValueTypes: [...immutableValueTypes],
    readonlyValueTypes: [...readonlyValueTypes],
  }
}

// The value contract shapes how the runtime itself is emitted, so it is decided by the runtime
// modules alone and the checks must stay within it; otherwise one runtime could not serve
// every check.
export function checkValueOptions(items: RustItem[]): ReturnType<typeof valueOptions> {
  const options = valueOptions(items)
  if (!items.some((item) => item.module === 'checks')) return options
  const runtime = valueOptions(items.filter((item) => item.module !== 'checks'))
  for (const key of ['immutableValueTypes', 'readonlyValueTypes'] as const) {
    const outside = options[key].filter((name) => !runtime[key].includes(name))
    if (outside.length)
      throw new Error(
        `CHECK evaluators expose value types outside the runtime: ${outside.join(', ')}`,
      )
  }
  return options
}

export function transpileCheckRust(source: string | CheckRustSource): {
  typescript: string
  go: string
} {
  const ast = parseRust(
    typeof source === 'string' ? source : JSON.stringify(source),
    checkRustAsset('check-rust-parser.wasm'),
  )
  const document = JSON.parse(ast) as Parameters<typeof transpile>[0]
  const options = checkValueOptions(document.items)
  const notices = sourceNotices(source)
  return {
    typescript:
      notices +
      transpile(document, options, checkRustAsset('check-ts-prelude.ts').toString('utf8')),
    go:
      notices +
      transpileGo(Buffer.from(ast, 'utf8'), checkRustAsset('check-go-transpiler.wasm'), options),
  }
}

export type CheckRustFileParts = {
  regex: string
  operations: string
  runtime: string
  language: string
  checks: string
}
function parseCheckRustDocument(source: CheckRustSource, schemaImportPath: string) {
  const ast = parseRust(JSON.stringify(source), checkRustAsset('check-rust-parser.wasm'))
  const document = JSON.parse(ast) as Parameters<typeof transpile>[0]
  return {
    ast,
    document,
    options: { ...checkValueOptions(document.items), split: true, schemaImportPath },
  }
}

function withSourceNotices(source: CheckRustSource, parts: CheckRustFileParts): CheckRustFileParts {
  const noticed = { ...parts }
  for (const [part, module] of [
    ['regex', 'regex_engine'],
    ['operations', 'pg_catalog'],
    ['runtime', 'checkruntime'],
    ['checks', 'checks'],
  ] as const)
    noticed[part] = sourceNotices(source, module) + noticed[part]
  return noticed
}

// The notices each TypeScript file of the evaluator's sources begins with.
export const checkTypescriptNotices = (source: CheckRustSource): ReadonlyMap<string, string> =>
  new Map(
    checkTypescriptArtifacts(
      withSourceNotices(source, {
        regex: '',
        operations: '',
        runtime: '',
        language: '',
        checks: '',
      }),
    ).map((file) => [file.path, file.content.trim()]),
  )

// Each target translates separately so that TypeScript generation, which places every schema in
// one group, never pays for a Go translation of the whole corpus that it would discard.
type ParsedCheckRust = ReturnType<typeof parseCheckRustDocument>

const typescriptFiles = ({ document, options }: ParsedCheckRust) =>
  splitCheckTypescript(
    transpile(document, options, checkRustAsset('check-ts-prelude.ts').toString('utf8')),
    document.items,
  )

const goFiles = ({ ast, options }: ParsedCheckRust) =>
  JSON.parse(
    transpileGo(Buffer.from(ast, 'utf8'), checkRustAsset('check-go-transpiler.wasm'), options),
  ) as CheckRustFileParts

// The runtime is translated once per runtime variant and kept for later groups, whose checks
// alone are translated against it; translating the runtime dominates a group's cost.
export function transpileCheckRustTypescriptFiles(
  source: CheckRustSource,
  schemaImportPath = 'checkrust/pg_catalog',
): CheckRustFileParts {
  return typescriptChecks(source, typescriptRuntime(source, schemaImportPath), schemaImportPath)
}

export function transpileCheckRustGoFiles(
  source: CheckRustSource,
  schemaImportPath = 'checkrust/pg_catalog',
): CheckRustFileParts {
  return goChecks(source, goRuntime(source, schemaImportPath), schemaImportPath)
}

export function transpileCheckRustFiles(
  source: CheckRustSource,
  schemaImportPath = 'checkrust/pg_catalog',
): { typescript: CheckRustFileParts; go: CheckRustFileParts } {
  const parsed = parseCheckRustDocument(source, schemaImportPath)
  return {
    typescript: withSourceNotices(source, typescriptFiles(parsed)),
    go: withSourceNotices(source, goFiles(parsed)),
  }
}

// A runtime translated once serves every check built on the same runtime modules: the checks are
// then parsed, validated and emitted alone, against facts each stage recorded for the runtime.
// Both target emitters derive the runtime's output from the runtime alone, so appending the
// checks reproduces translating the combined source.
type DocumentItem = Parameters<typeof transpile>[0]['items'][number]

export type CheckRustRuntimeTranslation = {
  modules: { name: string; dependencies: string[] }[]
  items: DocumentItem[]
  declarations: string
  parserFacts: unknown
  typescriptFacts: CheckTypescriptFacts
  // The runtime's functions that grow a text in TypeScript, which a check calling one guards.
  typescriptGrowing?: readonly string[]
  goFacts: unknown
  typescript: CheckRustFileParts
  go: CheckRustFileParts
}

// The runtime's declarations as the Go emitter reads them; decoding the bodies too would cost as
// much as translating them.
const goDeclarations = (items: readonly DocumentItem[]): string =>
  JSON.stringify(
    items.map((item) =>
      item.kind === 'function'
        ? { ...item, body: [] }
        : item.kind === 'constant'
          ? { ...item, value: { kind: 'integer', digits: '0' } }
          : item,
    ),
  )

function parseCheckRustRuntime(source: CheckRustSource, schemaImportPath: string) {
  const modules = source.modules.filter((module) => module.name !== 'checks')
  const ast = parseRust(
    JSON.stringify({ schemaVersion: 1, modules, emitFacts: true }),
    checkRustAsset('check-rust-parser.wasm'),
  )
  const { facts: parserFacts, ...document } = JSON.parse(ast) as Parameters<typeof transpile>[0] & {
    facts: unknown
  }
  const options = { ...checkValueOptions(document.items), split: true, schemaImportPath }
  return { modules, document, parserFacts, options }
}

function translateTypescriptRuntime({
  modules,
  document,
  parserFacts,
  options,
}: ReturnType<typeof parseCheckRustRuntime>): TypescriptRuntimeTranslation {
  const translated = transpileGrowth(
    document,
    options,
    checkRustAsset('check-ts-prelude.ts').toString('utf8'),
  )
  const typescript = splitCheckTypescriptRuntime(translated.typescript, document.items)
  return {
    modules: document.modules!,
    items: document.items,
    parserFacts,
    typescriptFacts: typescript.facts,
    typescriptGrowing: translated.growing,
    typescript: withSourceNotices({ schemaVersion: 1, modules }, typescript.files),
  }
}

type TypescriptRuntimeTranslation = Pick<
  CheckRustRuntimeTranslation,
  'modules' | 'items' | 'parserFacts' | 'typescriptFacts' | 'typescriptGrowing' | 'typescript'
>

// Runtime variants differ only by the optional modules and files a group needs, so a run sees
// few of them; the most recent of each target are kept.
const keptRuntimes = 2
const typescriptRuntimes = new Map<string, TypescriptRuntimeTranslation>()

function keptRuntime<T>(
  kept: Map<string, T>,
  source: CheckRustSource,
  schemaImportPath: string,
  translate: (parsed: ReturnType<typeof parseCheckRustRuntime>) => T,
): T {
  const key = createHash('sha256')
    .update(schemaImportPath)
    .update('\0')
    .update(JSON.stringify(source.modules.filter((module) => module.name !== 'checks')))
    .digest('hex')
  const found = kept.get(key)
  if (found) {
    kept.delete(key)
    kept.set(key, found)
    return found
  }
  const translated = translate(parseCheckRustRuntime(source, schemaImportPath))
  kept.set(key, translated)
  while (kept.size > keptRuntimes) kept.delete(kept.keys().next().value!)
  return translated
}

function typescriptRuntime(
  source: CheckRustSource,
  schemaImportPath: string,
): TypescriptRuntimeTranslation {
  return keptRuntime(typescriptRuntimes, source, schemaImportPath, (parsed) =>
    translateTypescriptRuntime(parsed),
  )
}

// The runtime items a checks module reaches: everything it names, then everything those name,
// so a module translated against declarations alone carries only the ones it uses.
function reachedItems<T extends object>(items: readonly T[], roots: readonly unknown[]): T[] {
  const named = new Map<string, T[]>()
  for (const item of items) {
    const name = (item as { name?: unknown }).name
    if (typeof name !== 'string') continue
    const group = named.get(name)
    if (group) group.push(item)
    else named.set(name, [item])
  }
  const reached = new Set<T>()
  const queue: unknown[] = [...roots]
  while (queue.length) {
    const value = queue.pop()
    if (typeof value === 'string') {
      for (const item of named.get(value) ?? [])
        if (!reached.has(item)) {
          reached.add(item)
          queue.push(item)
        }
    } else if (Array.isArray(value)) queue.push(...value)
    else if (value && typeof value === 'object') queue.push(...Object.values(value))
  }
  return items.filter((item) => reached.has(item))
}

// Checks' Rust as parsed, by a digest of the text parsed: translations given the same parses parse
// each text once.
export type CheckRustParses = Map<string, string>

const parsesByOwner = new WeakMap<object, CheckRustParses>()

// The parses kept for as long as `owner` is.
export function checkRustParses(owner: object): CheckRustParses {
  let parses = parsesByOwner.get(owner)
  if (!parses) parsesByOwner.set(owner, (parses = new Map()))
  return parses
}

// A runtime's parser facts as JSON, written once for every checks module parsed against them.
const writtenFacts = new WeakMap<object, string>()
function factsText(parserFacts: object): string {
  let text = writtenFacts.get(parserFacts)
  if (text === undefined) writtenFacts.set(parserFacts, (text = JSON.stringify(parserFacts)))
  return text
}

function parseChecks(
  modules: CheckRustSource['modules'],
  parserFacts: CheckRustRuntimeTranslation['parserFacts'],
  parses?: CheckRustParses,
): Parameters<typeof transpile>[0] {
  const text =
    parserFacts !== null && typeof parserFacts === 'object'
      ? `{"schemaVersion":1,"modules":${JSON.stringify(modules)},"runtimeFacts":${factsText(parserFacts)}}`
      : JSON.stringify({ schemaVersion: 1, modules, runtimeFacts: parserFacts })
  const key = parses && createHash('sha256').update(text).digest('hex')
  let ast = key === undefined ? undefined : parses!.get(key)
  if (ast === undefined) {
    ast = parseRust(text, checkRustAsset('check-rust-parser.wasm'))
    if (key !== undefined) parses!.set(key, ast)
  }
  return JSON.parse(ast) as Parameters<typeof transpile>[0]
}

// The checks module's rendered statements, each declaration with what it mentions where
// `described`.
function typescriptCheckStatements(
  source: CheckRustSource,
  runtime: Pick<
    TypescriptRuntimeTranslation,
    'items' | 'parserFacts' | 'typescriptFacts' | 'typescriptGrowing'
  >,
  schemaImportPath: string,
  reachedOnly: boolean,
  parses: CheckRustParses | undefined,
  described: boolean,
): { modules: CheckRustSource['modules']; rendered: RenderedStatement[] } {
  const modules = source.modules.filter((module) => module.name === 'checks')
  const checks = parseChecks(modules, runtime.parserFacts, parses)
  const all = [...runtime.items, ...checks.items]
  const options = { ...checkValueOptions(all), split: true, schemaImportPath }
  // The option lists name runtime types the transpiler checks, so they are reached too, as is
  // the function that makes the unknown of a struct a check returns.
  const unknowns = checks.items.map((item) =>
    item.kind === 'function' && item.returnType.kind === 'path'
      ? structUnknownName(item.returnType.segments.join('::'))
      : null,
  )
  const items = reachedOnly
    ? [...reachedItems(runtime.items, [...checks.items, options, unknowns]), ...checks.items]
    : all
  const rendered = renderCheckTypescriptChecks(
    transpileModule(
      { schemaVersion: 1, items },
      {
        ...options,
        module: 'checks',
        ...(runtime.typescriptGrowing ? { growing: runtime.typescriptGrowing } : {}),
      },
      checkRustAsset('check-ts-prelude.ts').toString('utf8'),
    ),
    checks.items,
    runtime.typescriptFacts,
    described,
  )
  return { modules, rendered }
}

function typescriptChecks(
  source: CheckRustSource,
  runtime: TypescriptRuntimeTranslation,
  schemaImportPath: string,
  reachedOnly = false,
  parses?: CheckRustParses,
): CheckRustFileParts {
  const { modules, rendered } = typescriptCheckStatements(
    source,
    runtime,
    schemaImportPath,
    reachedOnly,
    parses,
    false,
  )
  return {
    ...runtime.typescript,
    checks: sourceNotices({ schemaVersion: 1, modules }, 'checks') + renderedText(rendered),
  }
}

function translateGoRuntime({
  modules,
  document,
  parserFacts,
  options,
}: ReturnType<typeof parseCheckRustRuntime>): GoRuntimeTranslation {
  const { facts: goFacts, ...go } = JSON.parse(
    transpileGo(
      Buffer.from(JSON.stringify(document), 'utf8'),
      checkRustAsset('check-go-transpiler.wasm'),
      { ...options, emitFacts: true },
    ),
  ) as CheckRustFileParts & { facts: string }
  return {
    modules: document.modules!,
    items: document.items,
    declarations: goDeclarations(document.items),
    parserFacts,
    goFacts: JSON.parse(goFacts) as unknown,
    go: withSourceNotices({ schemaVersion: 1, modules }, go),
  }
}

type GoRuntimeTranslation = Pick<
  CheckRustRuntimeTranslation,
  'modules' | 'items' | 'declarations' | 'parserFacts' | 'goFacts' | 'go'
>

const goRuntimes = new Map<string, GoRuntimeTranslation>()

function goRuntime(source: CheckRustSource, schemaImportPath: string): GoRuntimeTranslation {
  return keptRuntime(goRuntimes, source, schemaImportPath, (parsed) => translateGoRuntime(parsed))
}

function goChecks(
  source: CheckRustSource,
  runtime: GoRuntimeTranslation,
  schemaImportPath: string,
): CheckRustFileParts {
  const { checks } = translateGoChecks(
    source,
    runtime,
    schemaImportPath,
    () => runtime.declarations,
  )
  return { ...runtime.go, checks }
}

// The checks' Go file, and the runtime names it uses. `declarations` gives the runtime's, which the
// checks and the value types named by the options are translated against.
function translateGoChecks(
  source: CheckRustSource,
  runtime: Omit<GoRuntimeTranslation, 'go' | 'declarations'>,
  schemaImportPath: string,
  declarations: (roots: readonly unknown[]) => string,
  checksPackage?: string,
  parses?: CheckRustParses,
): { checks: string; references: readonly string[] } {
  const modules = source.modules.filter((module) => module.name === 'checks')
  const checks = parseChecks(modules, runtime.parserFacts, parses)
  const options = {
    ...checkValueOptions([...runtime.items, ...checks.items]),
    split: true,
    schemaImportPath,
  }
  const items = [declarations([...checks.items, options]), JSON.stringify(checks.items)]
    .map((list) => list.slice(1, -1))
    .filter(Boolean)
  const ast =
    `{"schemaVersion":1,"modules":${JSON.stringify([...runtime.modules, ...checks.modules!])},` +
    `"items":[${items.join(',')}]}`
  const go = JSON.parse(
    transpileGoDocument(ast, checkRustAsset('check-go-transpiler.wasm'), {
      ...options,
      runtimeFacts: runtime.goFacts,
      ...(checksPackage ? { checksPackage } : {}),
    }),
  ) as { checks: string; references: string[] }
  return {
    checks: sourceNotices({ schemaVersion: 1, modules }, 'checks') + go.checks,
    references: go.references,
  }
}

// One top-level declaration of the translated evaluator: the evaluator names it uses, which are
// unique over its packages, the packages it imports, and the maintained source it comes from.
export type GoEvaluatorDeclaration = {
  package: string
  file?: string
  names: readonly string[]
  references: readonly string[]
  imports: readonly string[]
  source: string
}

// The evaluator translated alone, as plain data: its declarations, each named source's copyright
// notice, and what translating checks against it needs.
export type GoEvaluatorTranslation = Omit<GoRuntimeTranslation, 'go' | 'declarations'> & {
  evaluator: readonly GoEvaluatorDeclaration[]
  notices: Readonly<Record<string, string>>
}

// No declaration holds an import path, so the translation serves every place the evaluator is
// written to.
const evaluatorImportPath = 'evaluator/pg_catalog'

function translateGoDeclarations({
  modules,
  document,
  parserFacts,
  options,
}: ReturnType<typeof parseCheckRustRuntime>): GoEvaluatorTranslation {
  const go = JSON.parse(
    transpileGo(
      Buffer.from(JSON.stringify(document), 'utf8'),
      checkRustAsset('check-go-transpiler.wasm'),
      { ...options, emitFacts: true, emitDeclarations: true },
    ),
  ) as { declarations: GoEvaluatorDeclaration[]; facts: string }
  return {
    modules: document.modules!,
    items: document.items,
    parserFacts,
    goFacts: JSON.parse(go.facts) as unknown,
    evaluator: go.declarations,
    notices: Object.fromEntries(
      modules.flatMap((module) =>
        module.files.flatMap((file) => {
          const { notice } = sourceNotice(file.source)
          return notice ? [[file.path, notice] as const] : []
        }),
      ),
    ),
  }
}

const goEvaluators = new Map<string, GoEvaluatorTranslation>()

export function goEvaluator(source: CheckRustSource): GoEvaluatorTranslation {
  return keptRuntime(goEvaluators, source, evaluatorImportPath, translateGoDeclarations)
}

// The Go file of checks written against an evaluator at the import path, and the evaluator names
// it uses.
export function translateGoEvaluatorChecks(
  source: CheckRustSource,
  evaluator: Omit<GoEvaluatorTranslation, 'evaluator' | 'notices'>,
  importPath: string,
  checksPackage: string,
  reachedOnly = true,
  parses?: CheckRustParses,
): { checks: string; references: readonly string[] } {
  return translateGoChecks(
    source,
    evaluator,
    `${importPath}/pg_catalog`,
    (roots) => goDeclarations(reachedOnly ? reachedItems(evaluator.items, roots) : evaluator.items),
    checksPackage,
    parses,
  )
}

// The names Go files select from the evaluator at the import path, each with its package.
export function goEvaluatorReferences(
  sources: readonly string[],
  importPath: string,
): { package: string; name: string }[] {
  return goReferences(sources, importPath, checkRustAsset('check-go-transpiler.wasm'))
}

// The names each Go file declares in its package's scope. A file's names are read once.
const declaredNames = new Map<string, readonly string[]>()
export function goDeclaredNames(sources: readonly string[]): (readonly string[])[] {
  const unread = [...new Set(sources.filter((source) => !declaredNames.has(source)))]
  if (unread.length)
    goDeclared(unread, checkRustAsset('check-go-transpiler.wasm')).forEach((names, index) =>
      declaredNames.set(unread[index]!, names),
    )
  return sources.map((source) => declaredNames.get(source)!)
}

// The TypeScript half alone: a runtime translated once, and checks translated against it.
export function translateCheckRustTypescriptRuntime(
  source: CheckRustSource,
  schemaImportPath = 'checkrust/pg_catalog',
): TypescriptRuntimeTranslation {
  return translateTypescriptRuntime(parseCheckRustRuntime(source, schemaImportPath))
}

// The checks module at `path` as pruning reads it, among the evaluator files at `paths`, described
// as it is rendered rather than from its text.
export function describeCheckRustTypescriptChecks(
  source: CheckRustSource,
  runtime: Pick<
    CheckRustRuntimeTranslation,
    'items' | 'parserFacts' | 'typescriptFacts' | 'typescriptGrowing'
  >,
  path: string,
  paths: ReadonlySet<string>,
  parses?: CheckRustParses,
): DescribedCheckTypescript {
  const { modules, rendered } = typescriptCheckStatements(
    source,
    runtime,
    'checkrust/pg_catalog',
    true,
    parses,
    true,
  )
  return describeRenderedCheckTypescript(
    path,
    sourceNotices({ schemaVersion: 1, modules }, 'checks'),
    rendered,
    paths,
  )
}

export function translateCheckRustTypescriptChecks(
  source: CheckRustSource,
  runtime: Pick<
    CheckRustRuntimeTranslation,
    'items' | 'parserFacts' | 'typescriptFacts' | 'typescriptGrowing'
  >,
  schemaImportPath = 'checkrust/pg_catalog',
  reachedOnly = true,
  parses?: CheckRustParses,
): string {
  return typescriptChecks(
    source,
    { ...runtime, modules: [], typescript: {} as CheckRustFileParts },
    schemaImportPath,
    reachedOnly,
    parses,
  ).checks
}

// The whole evaluator for both targets, as the package ships it.
export function translateCheckRustEvaluator(source: CheckRustSource): {
  typescript: TypescriptRuntimeTranslation
  go: GoEvaluatorTranslation
} {
  const parsed = parseCheckRustRuntime(source, evaluatorImportPath)
  return { typescript: translateTypescriptRuntime(parsed), go: translateGoDeclarations(parsed) }
}

export function translateCheckRustRuntime(
  source: CheckRustSource,
  schemaImportPath = 'checkrust/pg_catalog',
): CheckRustRuntimeTranslation {
  const parsed = parseCheckRustRuntime(source, schemaImportPath)
  return { ...translateTypescriptRuntime(parsed), ...translateGoRuntime(parsed) }
}

export function translateCheckRustChecks(
  source: CheckRustSource,
  runtime: CheckRustRuntimeTranslation,
  schemaImportPath = 'checkrust/pg_catalog',
): { typescript: CheckRustFileParts; go: CheckRustFileParts } {
  return {
    typescript: typescriptChecks(source, runtime, schemaImportPath),
    go: goChecks(source, runtime, schemaImportPath),
  }
}
