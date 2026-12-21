import { posix } from 'node:path'
import ts from 'typescript'
import {
  namesMember,
  type DescribedCheckTypescript,
  type DescribedStatement,
} from '../../../tools/check-transpiler/typescript/prune.js'
import { typescriptRuntimeName } from '../../../tools/check-transpiler/typescript/split.js'
import { withGeneratedHeader } from '../generated-header.js'
import { checkEvaluatorRuntime, readCheckEvaluatorTexts } from '../shared/check-evaluator-assets.js'
import { checkRustAsset } from '../shared/check-rust-assets.js'
import type { CheckRustSource } from '../shared/check-rust-source.js'
import { fileNotices, sourceNotice } from '../shared/source-notices.js'
import { typescriptEvaluatorModule } from './runtime-package.js'

// The translation writes the evaluator as one file for each of its crates' modules. The runtime
// package holds it as one module for each Rust source file instead, so that a module naming one
// function loads the files that function reaches and no others. Source files that name each other
// in a cycle are one module, since modules that import each other in a cycle would run a constant's
// initializer before what it reads.

// The evaluator's TypeScript files as pruning reads them, described when the evaluator is built.
type Untexted<T> = T extends unknown ? Omit<T, 'text'> : never
export type TypescriptEvaluatorIndex = {
  path: string
  statements: Untexted<DescribedStatement>[]
}[]

type EvaluatorFile = Omit<DescribedCheckTypescript, 'header'>

let evaluator: readonly EvaluatorFile[] | undefined
export function typescriptEvaluator(): readonly EvaluatorFile[] {
  if (!evaluator) {
    const { index, text } = readCheckEvaluatorTexts<TypescriptEvaluatorIndex>('typescript')
    let position = 0
    evaluator = index.map((file) => ({
      path: file.path,
      statements: file.statements.map((statement): DescribedStatement => {
        const own = position++
        return {
          ...statement,
          get text() {
            return text(own)
          },
        }
      }),
    }))
  }
  return evaluator
}

// The translated file of each of the evaluator's Rust modules.
const translatedFiles: Readonly<Record<string, string>> = {
  regex_engine: 'regexengine/regex.ts',
  checkruntime: 'checkruntime/runtime.ts',
  pg_catalog: 'pg_catalog/operations.ts',
}

export interface TypescriptEvaluatorModule {
  // The module's path in the package's evaluator directory.
  readonly path: string
  // The translated file its declarations come from.
  readonly file: string
  // The Rust source files it holds, the one it is named after first.
  readonly sources: readonly string[]
  // The names it declares.
  readonly names: readonly string[]
}

export interface TypescriptEvaluatorSplit {
  // The translated files held as several modules. Any other is one module under its own path.
  readonly files: ReadonlySet<string>
  readonly modules: readonly TypescriptEvaluatorModule[]
  // The module of a name a divided file declares.
  readonly moduleOf: (file: string, name: string) => string | undefined
}

// Strongly connected components, each node's as a number; a component is numbered after every
// component it reaches.
function components(count: number, edges: (node: number) => readonly number[]): number[] {
  const index = new Array<number>(count).fill(-1)
  const low = new Array<number>(count).fill(0)
  const component = new Array<number>(count).fill(-1)
  const onStack = new Array<boolean>(count).fill(false)
  const stack: number[] = []
  let next = 0
  let found = 0
  for (let start = 0; start < count; start++) {
    if (index[start] !== -1) continue
    const work: [node: number, edge: number][] = [[start, 0]]
    index[start] = low[start] = next++
    stack.push(start)
    onStack[start] = true
    while (work.length) {
      const top = work.at(-1)!
      const [node, edge] = top
      const targets = edges(node)
      if (edge < targets.length) {
        top[1]++
        const target = targets[edge]!
        if (index[target] === -1) {
          index[target] = low[target] = next++
          stack.push(target)
          onStack[target] = true
          work.push([target, 0])
        } else if (onStack[target]) low[node] = Math.min(low[node]!, index[target]!)
        continue
      }
      work.pop()
      const parent = work.at(-1)?.[0]
      if (parent !== undefined) low[parent] = Math.min(low[parent]!, low[node]!)
      if (low[node] !== index[node]) continue
      for (;;) {
        const member = stack.pop()!
        onStack[member] = false
        component[member] = found
        if (member === node) break
      }
      found++
    }
  }
  return component
}

const sourceName = (source: string): string => posix.basename(source).replace(/\.rs$/u, '')

let split: TypescriptEvaluatorSplit | undefined
/**
 * The modules the package holds the evaluator as: each Rust source file's declarations, with the
 * files that name each other in a cycle together, named after the file of the cycle that declares
 * the most.
 */
export function typescriptEvaluatorSplit(): TypescriptEvaluatorSplit {
  if (split) return split
  const runtime = checkEvaluatorRuntime() as unknown as {
    items: readonly { module: string; name: string; sourceFile?: string }[]
    typescriptFacts: { declarers: Readonly<Record<string, string>> }
  }
  const files = typescriptEvaluator()
  const sourceOfItem = new Map<string, string | undefined>(
    runtime.items.map((item) => [`${item.module}::${item.name}`, item.sourceFile]),
  )
  // Each declared name's Rust source file, by translated file.
  const sources = new Map<string, Map<string, string>>(files.map((file) => [file.path, new Map()]))
  const declared = new Map(
    files.map((file) => [
      file.path,
      new Set(
        file.statements.flatMap((statement) =>
          statement.kind === 'declaration' ? [statement.name] : [],
        ),
      ),
    ]),
  )
  for (const [declaredName, item] of Object.entries(runtime.typescriptFacts.declarers)) {
    const name = declaredName.startsWith('sqlPgCatalog')
      ? typescriptRuntimeName(declaredName)
      : declaredName
    const source = sourceOfItem.get(item)
    if (source === undefined) continue
    const own = translatedFiles[item.split('::')[0]!]
    const path =
      own !== undefined && declared.get(own)?.has(name)
        ? own
        : Object.values(translatedFiles).find((file) => declared.get(file)?.has(name))
    if (path === undefined) continue
    const known = sources.get(path)!
    if (!known.has(name)) known.set(name, source)
  }
  // A file is divided where its declarations come from several source files. A file whose
  // declarations have no source file is written by hand for the target, and stays whole.
  const divided = new Set<string>()
  for (const file of files) {
    const known = sources.get(file.path)!
    const names = declared.get(file.path)!
    if (new Set(known.values()).size < 2) continue
    const unplaced = [...names].filter((name) => !known.has(name))
    if (unplaced.length)
      throw new Error(
        `${file.path} declares ${unplaced.slice(0, 5).join(', ')}, which no Rust source file is known to hold`,
      )
    divided.add(file.path)
  }
  // The source files of the divided files, and which of them each one's declarations name.
  const groups: { file: string; source: string; names: string[] }[] = []
  const groupOf = new Map<string, number>()
  const groupKey = (file: string, source: string) => `${file}\0${source}`
  for (const file of files) {
    if (!divided.has(file.path)) continue
    for (const statement of file.statements) {
      if (statement.kind !== 'declaration') continue
      const source = sources.get(file.path)!.get(statement.name)!
      let group = groupOf.get(groupKey(file.path, source))
      if (group === undefined) {
        group = groups.length
        groupOf.set(groupKey(file.path, source), group)
        groups.push({ file: file.path, source, names: [] })
      }
      if (!groups[group]!.names.includes(statement.name)) groups[group]!.names.push(statement.name)
    }
  }
  const groupOfName = (file: string, name: string): number | undefined => {
    const source = sources.get(file)?.get(name)
    return source === undefined ? undefined : groupOf.get(groupKey(file, source))
  }
  const edges = groups.map(() => new Set<number>())
  for (const file of files) {
    if (!divided.has(file.path)) continue
    for (const statement of file.statements) {
      if (statement.kind === 'export')
        throw new Error(`${file.path} re-exports names, which the evaluator's modules do not hold`)
      if (statement.kind !== 'declaration') continue
      const from = groupOfName(file.path, statement.name)!
      for (const [path, name] of statement.references) {
        if (!divided.has(path)) continue
        if (name === '*')
          throw new Error(`${file.path} uses ${path} as a whole, so no module of it can be named`)
        const to = groupOfName(path, name)
        if (to === undefined) throw new Error(`The TypeScript evaluator has no ${name} in ${path}`)
        if (to !== from) edges[from]!.add(to)
      }
    }
  }
  const targets = edges.map((set) => [...set])
  const component = components(groups.length, (node) => targets[node]!)
  const members = new Map<number, number[]>()
  component.forEach((id, group) => members.set(id, [...(members.get(id) ?? []), group]))
  const modules: TypescriptEvaluatorModule[] = []
  const moduleOfGroup = new Map<number, string>()
  const taken = new Set(files.map((file) => file.path))
  for (const joined of members.values()) {
    const file = groups[joined[0]!]!.file
    if (joined.some((group) => groups[group]!.file !== file))
      throw new Error('Source files of two translated files name each other in a cycle')
    const ordered = [...joined].sort(
      (left, right) =>
        groups[right]!.names.length - groups[left]!.names.length ||
        (groups[left]!.source < groups[right]!.source ? -1 : 1),
    )
    const path = `${posix.dirname(file)}/${sourceName(groups[ordered[0]!]!.source)}.ts`
    if (taken.has(path)) throw new Error(`Two modules of the evaluator would be ${path}`)
    taken.add(path)
    for (const group of joined) moduleOfGroup.set(group, path)
    modules.push({
      path,
      file,
      sources: ordered.map((group) => groups[group]!.source),
      names: joined.flatMap((group) => groups[group]!.names),
    })
  }
  modules.sort((left, right) => (left.path < right.path ? -1 : 1))
  split = {
    files: divided,
    modules,
    moduleOf: (file, name) => {
      const group = groupOfName(file, name)
      return group === undefined ? undefined : moduleOfGroup.get(group)
    },
  }
  return split
}

const moduleName = (path: string): string => posix.basename(path).replace(/\.ts$/u, '')

// A module's namespace beside the namespace its file was imported as.
const moduleAlias = (alias: string, path: string): string => `${alias}_${moduleName(path)}`

type Edit = { start: number; end: number; text: string }
// The text with each edit's range replaced, in one pass: a module of many checks has an edit for
// each of its calls.
const edited = (text: string, edits: readonly Edit[]): string => {
  const parts: string[] = []
  let position = 0
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    parts.push(text.slice(position, edit.start), edit.text)
    position = edit.end
  }
  parts.push(text.slice(position))
  return parts.join('')
}

// Each place a namespace of the given names is used, with the member it is used through; `null`
// where it is used as a whole value.
function namespaceUses(
  root: ts.Node,
  aliases: ReadonlySet<string>,
): { node: ts.Identifier; member: string | null }[] {
  const uses: { node: ts.Identifier; member: string | null }[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isIdentifier(node) && aliases.has(node.text) && !namesMember(node)) {
      const parent = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node)
        uses.push({ node, member: parent.name.text })
      else if (ts.isQualifiedName(parent) && parent.left === node)
        uses.push({ node, member: parent.right.text })
      else uses.push({ node, member: null })
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return uses
}

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed })
const blank = ts.createSourceFile('module.ts', '', ts.ScriptTarget.ES2022)
const printed = (node: ts.Node): string => printer.printNode(ts.EmitHint.Unspecified, node, blank)

const namespaceImportOf = (alias: string, specifier: string): string =>
  printed(
    ts.factory.createImportDeclaration(
      undefined,
      ts.factory.createImportClause(
        false,
        undefined,
        ts.factory.createNamespaceImport(ts.factory.createIdentifier(alias)),
      ),
      ts.factory.createStringLiteral(specifier),
    ),
  )

const namedExportOf = (
  names: readonly { name: string; from?: string; typeOnly?: boolean }[],
  specifier: string,
  typeOnly: boolean,
): string =>
  printed(
    ts.factory.createExportDeclaration(
      undefined,
      typeOnly,
      ts.factory.createNamedExports(
        names.map((item) =>
          ts.factory.createExportSpecifier(
            item.typeOnly ?? false,
            item.from === undefined || item.from === item.name ? undefined : item.from,
            item.name,
          ),
        ),
      ),
      ts.factory.createStringLiteral(specifier),
    ),
  )

const relativeSpecifier = (from: string, to: string): string => {
  const relative = posix.relative(posix.dirname(from), to).replace(/\.ts$/u, '.js')
  return relative.startsWith('.') ? relative : `./${relative}`
}

// The notices a module of the given Rust source files begins with.
let texts: Map<string, string> | undefined
function moduleNotices(sources: readonly string[]): string {
  texts ??= new Map(
    (
      JSON.parse(checkRustAsset('check-rust-sources.json').toString('utf8')) as CheckRustSource
    ).modules.flatMap((module) => module.files.map((file) => [file.path, file.source])),
  )
  return fileNotices(
    true,
    sources.map((source) => sourceNotice(texts!.get(source) ?? '').notice),
  ).join('\n\n')
}

/**
 * The whole evaluator as the runtime package holds it. A file of the translation that several Rust
 * source files make up is written as their modules, and under its own path as a module that
 * exports what the file exported, each name from the module that declares it.
 */
export function typescriptEvaluatorModules(
  header: (path: string) => string,
): { path: string; content: string }[] {
  const { files: divided, modules, moduleOf } = typescriptEvaluatorSplit()
  const files = typescriptEvaluator()
  const written: { path: string; content: string }[] = []
  for (const file of files) {
    if (!divided.has(file.path)) {
      written.push({
        path: file.path,
        content: `${header(file.path)}\n${file.statements.map((statement) => statement.text).join('\n')}\n`,
      })
      continue
    }
    const namespaces = new Map(
      file.statements.flatMap((statement) => {
        if (statement.kind !== 'import') return []
        if (!statement.namespace)
          throw new Error(`${file.path} imports other than a file of the evaluator`)
        return [[statement.namespace.alias, statement] as const]
      }),
    )
    const aliases = new Set(namespaces.keys())
    type Written = {
      statements: string[]
      // What it imports: a whole file's namespace, a module's namespace, or names of a module.
      whole: Set<string>
      namespaces: Map<string, string>
      named: Map<string, Set<string>>
    }
    const contents = new Map<string, Written>()
    // The names another module of the file names, which their module therefore exports.
    const shared = new Set<string>()
    for (const statement of file.statements)
      if (statement.kind === 'declaration')
        for (const [path, name] of statement.references)
          if (path === file.path && moduleOf(path, name) !== moduleOf(path, statement.name))
            shared.add(name)
    const exported = new Map<string, { module: string; type: boolean }>()
    for (const statement of file.statements) {
      if (statement.kind !== 'declaration') continue
      const module = moduleOf(file.path, statement.name)!
      let content = contents.get(module)
      if (!content) {
        content = { statements: [], whole: new Set(), namespaces: new Map(), named: new Map() }
        contents.set(module, content)
      }
      const source = ts.createSourceFile(
        'statement.ts',
        statement.text,
        ts.ScriptTarget.ES2022,
        true,
      )
      const node = source.statements[0]
      if (!node || source.statements.length !== 1)
        throw new Error(`${statement.name} of ${file.path} is not one statement`)
      const edits: Edit[] = []
      const exports = ts.canHaveModifiers(node)
        ? (ts.getModifiers(node)?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword) ??
          false)
        : false
      if (exports) {
        const type = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
        const known = exported.get(statement.name)
        exported.set(statement.name, { module, type: type && (known?.type ?? true) })
      } else if (shared.has(statement.name))
        edits.push({ start: node.getStart(), end: node.getStart(), text: 'export ' })
      for (const use of namespaceUses(source, aliases)) {
        const target = namespaces.get(use.node.text)!.namespace!.path
        if (!divided.has(target)) {
          content.whole.add(use.node.text)
          continue
        }
        if (use.member === null)
          throw new Error(`${statement.name} of ${file.path} uses ${target} as a whole`)
        const home = moduleOf(target, use.member)
        if (home === undefined)
          throw new Error(`The TypeScript evaluator has no ${use.member} in ${target}`)
        const alias = moduleAlias(use.node.text, home)
        content.namespaces.set(alias, home)
        edits.push({ start: use.node.getStart(), end: use.node.getEnd(), text: alias })
      }
      for (const [path, name] of statement.references) {
        if (path !== file.path) continue
        const home = moduleOf(path, name)!
        if (home === module) continue
        content.named.set(home, (content.named.get(home) ?? new Set()).add(name))
      }
      content.statements.push(edited(statement.text, edits))
    }
    for (const module of modules) {
      if (module.file !== file.path) continue
      const content = contents.get(module.path)!
      const imports = [
        ...file.statements.flatMap((statement) =>
          statement.kind === 'import' && content.whole.has(statement.namespace!.alias)
            ? [statement.text]
            : [],
        ),
        ...[...content.namespaces]
          .sort(([left], [right]) => (left < right ? -1 : 1))
          .map(([alias, path]) => namespaceImportOf(alias, relativeSpecifier(module.path, path))),
        ...[...content.named]
          .sort(([left], [right]) => (left < right ? -1 : 1))
          .map(([path, names]) =>
            printed(
              ts.factory.createImportDeclaration(
                undefined,
                ts.factory.createImportClause(
                  false,
                  undefined,
                  ts.factory.createNamedImports(
                    [...names]
                      .sort()
                      .map((name) =>
                        ts.factory.createImportSpecifier(
                          false,
                          undefined,
                          ts.factory.createIdentifier(name),
                        ),
                      ),
                  ),
                ),
                ts.factory.createStringLiteral(relativeSpecifier(module.path, path)),
              ),
            ),
          ),
      ]
      written.push({
        path: module.path,
        content: `${withGeneratedHeader('typescript', moduleNotices(module.sources)).trimEnd()}\n${[...imports, ...content.statements].join('\n')}\n`,
      })
    }
    const reexports = modules.flatMap((module) => {
      if (module.file !== file.path) return []
      const names = [...exported].filter(([, item]) => item.module === module.path)
      const specifier = relativeSpecifier(file.path, module.path)
      const values = names.filter(([, item]) => !item.type).map(([name]) => ({ name }))
      const types = names.filter(([, item]) => item.type).map(([name]) => ({ name }))
      return [
        ...(values.length ? [namedExportOf(values, specifier, false)] : []),
        ...(types.length ? [namedExportOf(types, specifier, true)] : []),
      ]
    })
    written.push({ path: file.path, content: `${header(file.path)}\n${reexports.join('\n')}\n` })
  }
  return written
}

const evaluatorSpecifiers = (): ReadonlyMap<string, string> =>
  new Map(
    [...typescriptEvaluatorSplit().files].map((file) => [typescriptEvaluatorModule(file), file]),
  )

/**
 * A generated module naming, where it named a divided file of the evaluator, the modules that
 * declare what it uses of the file: each namespace import of the file becomes one of each such
 * module, and each export of names from the file one from each.
 */
export function withTypescriptEvaluatorModules(source: string): string {
  if (!source.includes(typescriptEvaluatorModule(''))) return source
  const specifiers = evaluatorSpecifiers()
  const { moduleOf } = typescriptEvaluatorSplit()
  const file = ts.createSourceFile('module.ts', source, ts.ScriptTarget.ES2022, true)
  const home = (path: string, name: string): string => {
    const module = moduleOf(path, name)
    if (module === undefined) throw new Error(`The TypeScript evaluator has no ${name} in ${path}`)
    return module
  }
  const edits: Edit[] = []
  const imported = new Map<string, { path: string; statement: ts.ImportDeclaration }>()
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
    const specifier = statement.moduleSpecifier
    const path =
      specifier && ts.isStringLiteral(specifier) ? specifiers.get(specifier.text) : undefined
    if (path === undefined) continue
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings
      if (!bindings || !ts.isNamespaceImport(bindings) || statement.importClause?.name)
        throw new Error(`A generated module imports ${path} other than as a namespace`)
      imported.set(bindings.name.text, { path, statement })
      continue
    }
    const clause = statement.exportClause
    // Every name of the file is what its own module exports.
    if (!clause) continue
    if (!ts.isNamedExports(clause))
      throw new Error(`A generated module exports ${path} as a namespace`)
    const byModule = new Map<string, ts.ExportSpecifier[]>()
    for (const element of clause.elements) {
      const module = home(path, (element.propertyName ?? element.name).text)
      byModule.set(module, [...(byModule.get(module) ?? []), element])
    }
    edits.push({
      start: statement.getStart(),
      end: statement.getEnd(),
      text: [...byModule]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([module, elements]) =>
          namedExportOf(
            elements.map((element) => ({
              name: element.name.text,
              ...(element.propertyName ? { from: element.propertyName.text } : {}),
              typeOnly: element.isTypeOnly,
            })),
            typescriptEvaluatorModule(module),
            statement.isTypeOnly,
          ),
        )
        .join('\n'),
    })
  }
  const used = new Map<string, Map<string, string>>(
    [...imported.keys()].map((alias) => [alias, new Map()]),
  )
  for (const use of namespaceUses(file, new Set(imported.keys()))) {
    const { path } = imported.get(use.node.text)!
    if (use.member === null)
      throw new Error(`A generated module uses ${path} as a whole, so it names no module of it`)
    const module = home(path, use.member)
    const alias = moduleAlias(use.node.text, module)
    used.get(use.node.text)!.set(alias, module)
    edits.push({ start: use.node.getStart(), end: use.node.getEnd(), text: alias })
  }
  for (const [alias, { statement }] of imported)
    edits.push({
      start: statement.getStart(),
      end: statement.getEnd(),
      text: [...used.get(alias)!]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([name, module]) => namespaceImportOf(name, typescriptEvaluatorModule(module)))
        .join('\n'),
    })
  return edited(source, edits)
}
