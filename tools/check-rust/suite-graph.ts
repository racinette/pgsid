import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

// The module graph of the repository as the TypeScript compiler resolves it, with the names each
// import takes at run time. A suite's result can depend on a module's code only if the module is in
// the suite's import closure or the suite loaded it; the closure is read from this graph.

// A run-time dependency of one module on another. `names` lists the bindings the import takes;
// 'all' stands for a namespace, default, side-effect, `export *` or dynamic import, which can reach
// any binding.
export type ImportEdge = { target: string; names: readonly string[] | 'all' }

export type ModuleInfo = {
  edges: ImportEdge[]
  // Whether the module reads the environment or writes a global: state no argument carries.
  global: boolean
  // Dynamic imports whose specifier is not a literal, which the graph cannot follow.
  opaqueImports: number
  // Relative imports that resolve to no file of the tree: the module fails to load.
  unresolved: string[]
}

export type ModuleGraph = Map<string, ModuleInfo>

const moduleExtensions = /\.(?:ts|mts|cts|tsx|js|mjs|cjs|json)$/u
// Directories that hold no module a suite imports by a relative path: packages come from the lockfile,
// and the rest is build or tool output.
const skippedDirectories = new Set([
  'node_modules',
  '.git',
  'artifacts',
  'dist',
  'release',
  'target',
  'coverage',
  '.pgsid',
])

// Every module file of the tree, as paths relative to the root.
export function moduleFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) walk(path)
      } else if (entry.isFile() && moduleExtensions.test(entry.name)) files.push(path)
    }
  }
  walk('')
  return files.sort()
}

const compilerOptions: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  resolveJsonModule: true,
  allowJs: true,
  target: ts.ScriptTarget.ES2022,
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.json')) return ts.ScriptKind.JSON
  if (/\.[mc]?js$/u.test(path)) return ts.ScriptKind.JS
  return path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
}

// The run-time imports of one module's source. Type-only imports and type-only elements are
// erased before the module runs, so they are no dependency.
export function moduleImports(
  path: string,
  text: string,
): {
  imports: { specifier: string; names: readonly string[] | 'all' }[]
  global: boolean
  opaqueImports: number
} {
  const imports: { specifier: string; names: readonly string[] | 'all' }[] = []
  let global = false
  let opaqueImports = 0
  if (path.endsWith('.json')) return { imports, global, opaqueImports }
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path))
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (!clause) imports.push({ specifier: node.moduleSpecifier.text, names: 'all' })
      else if (!clause.isTypeOnly) {
        const bindings = clause.namedBindings
        if (clause.name || (bindings && ts.isNamespaceImport(bindings)))
          imports.push({ specifier: node.moduleSpecifier.text, names: 'all' })
        else if (bindings) {
          const values = bindings.elements.filter((element) => !element.isTypeOnly)
          if (values.length || !bindings.elements.length)
            imports.push({
              specifier: node.moduleSpecifier.text,
              names: values.map((element) => (element.propertyName ?? element.name).text),
            })
        }
      }
      return
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!node.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.exportClause
        if (!clause || ts.isNamespaceExport(clause))
          imports.push({ specifier: node.moduleSpecifier.text, names: 'all' })
        else {
          const values = clause.elements.filter((element) => !element.isTypeOnly)
          if (values.length)
            imports.push({
              specifier: node.moduleSpecifier.text,
              names: values.map((element) => (element.propertyName ?? element.name).text),
            })
        }
      }
      return
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.push({ specifier: node.moduleReference.expression.text, names: 'all' })
      return
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments
      if (argument && ts.isStringLiteralLike(argument))
        imports.push({ specifier: argument.text, names: 'all' })
      else opaqueImports++
    }
    // A type annotation names no value, so `typeof process` there reads nothing.
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return
    if (writesGlobal(node) || readsGlobal(node)) global = true
    ts.forEachChild(node, visit)
  }
  visit(file)
  return { imports, global, opaqueImports }
}

const globalNames = new Set(['process', 'globalThis'])

const unwrap = (node: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression)
    : node

const rootName = (node: ts.Node): string | undefined => {
  const inner = unwrap(node)
  if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner))
    return rootName(inner.expression)
  return ts.isIdentifier(inner) ? inner.text : undefined
}

// An assignment, update or deletion through `process` or `globalThis`.
function writesGlobal(node: ts.Node): boolean {
  const target =
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ? node.left
      : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          (node.operator === ts.SyntaxKind.PlusPlusToken ||
            node.operator === ts.SyntaxKind.MinusMinusToken)
        ? node.operand
        : ts.isDeleteExpression(node)
          ? node.expression
          : undefined
  return target !== undefined && globalNames.has(rootName(target) ?? '')
}

// A read of the environment, or `process` or `globalThis` handed on as a value, where what is done
// with it cannot be followed. Reading a property of either, other than the environment, reads the
// process or the language's globals, which no change to the tree alters.
function readsGlobal(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || !globalNames.has(node.text)) return false
  const parent = node.parent
  if (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ((ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isBindingElement(parent)) &&
      parent.name === node) ||
    ts.isTypeReferenceNode(parent)
  )
    return false
  let holder: ts.Node = node
  while (
    ts.isParenthesizedExpression(holder.parent) ||
    ts.isAsExpression(holder.parent) ||
    ts.isNonNullExpression(holder.parent) ||
    ts.isSatisfiesExpression(holder.parent) ||
    ts.isTypeAssertionExpression(holder.parent)
  )
    holder = holder.parent
  const access = holder.parent
  if (ts.isPropertyAccessExpression(access) && access.expression === holder)
    return node.text === 'process' && access.name.text === 'env'
  return true
}

// Resolves a specifier from a module to a module file of the tree; packages and built-in modules
// resolve to nothing, because the lockfile and the runtime version stand for them.
// A relative specifier that resolves to nothing gives undefined.
export function resolveImport(
  root: string,
  from: string,
  specifier: string,
): string | null | undefined {
  if (specifier.startsWith('node:')) return null
  const resolved = ts.resolveModuleName(
    specifier,
    resolve(root, from),
    compilerOptions,
    ts.sys,
  ).resolvedModule
  if (!resolved) {
    if (specifier.startsWith('.') || specifier.startsWith('/')) return undefined
    return null
  }
  if (resolved.isExternalLibraryImport) return null
  const path = relative(root, resolved.resolvedFileName)
  if (path.startsWith('..') || path.split('/').some((part) => skippedDirectories.has(part)))
    return null
  return path
}

// The graph of every module reachable from the roots. `read` supplies a module's text, so a caller
// can build the graph of a tree other than the one on disk.
export function moduleGraph(
  root: string,
  roots: Iterable<string>,
  read: (path: string) => string = (path) => readFileSync(join(root, path), 'utf8'),
): ModuleGraph {
  const graph: ModuleGraph = new Map()
  const pending = [...roots]
  while (pending.length) {
    const path = pending.pop()!
    if (graph.has(path)) continue
    let text: string
    try {
      text = read(path)
    } catch {
      continue
    }
    const { imports, global, opaqueImports } = moduleImports(path, text)
    const edges: ImportEdge[] = []
    const unresolved: string[] = []
    for (const { specifier, names } of imports) {
      const target = resolveImport(root, path, specifier)
      if (target === null) continue
      if (target === undefined) {
        unresolved.push(specifier)
        continue
      }
      edges.push({ target, names })
      if (!graph.has(target)) pending.push(target)
    }
    graph.set(path, { edges, global, opaqueImports, unresolved })
  }
  return graph
}

// Functions whose calls are recorded: for each module, the exported functions every call of which,
// made from outside the recorded calls, has its inputs and output saved.
export type EntryPoints = ReadonlyMap<string, ReadonlySet<string>>

// Whether an import takes only recorded functions of a module that has them, so that code reached
// through it runs only inside recorded calls or when the module is first evaluated.
export const isEntryEdge = (edge: ImportEdge, entries: EntryPoints): boolean => {
  const names = entries.get(edge.target)
  return names !== undefined && edge.names !== 'all' && edge.names.every((name) => names.has(name))
}

export type SuiteBoundary = {
  // Every module the roots can load.
  closure: Set<string>
  // The modules whose code can run outside recorded calls, or which read state no recorded input
  // carries: a change to one of these selects the suite.
  outside: Set<string>
}

// Splits a suite's closure at the recorded functions. A module is outside when the roots reach it
// by an import that is not an entry edge, when it reads the environment or writes a global, when
// it has an import the graph cannot follow, when it is missing, or when a module outside imports
// it by such an edge.
// What remains is reached only through recorded functions.
export function suiteBoundary(
  graph: ModuleGraph,
  roots: Iterable<string>,
  entries: EntryPoints,
): SuiteBoundary {
  const closure = new Set<string>()
  const pending = [...roots]
  while (pending.length) {
    const path = pending.pop()!
    if (closure.has(path)) continue
    closure.add(path)
    for (const edge of graph.get(path)?.edges ?? []) pending.push(edge.target)
  }
  const outside = new Set<string>()
  const visit = [
    ...roots,
    ...[...closure].filter((path) => {
      const info = graph.get(path)
      return !info || info.global || info.opaqueImports > 0 || info.unresolved.length > 0
    }),
  ]
  while (visit.length) {
    const path = visit.pop()!
    if (outside.has(path)) continue
    outside.add(path)
    for (const edge of graph.get(path)?.edges ?? [])
      if (!isEntryEdge(edge, entries)) visit.push(edge.target)
  }
  return { closure, outside }
}

// The modules a function of an entry module can run: the module's closure.
export function moduleClosure(graph: ModuleGraph, path: string): Set<string> {
  const closure = new Set<string>()
  const pending = [path]
  while (pending.length) {
    const next = pending.pop()!
    if (closure.has(next)) continue
    closure.add(next)
    for (const edge of graph.get(next)?.edges ?? []) pending.push(edge.target)
  }
  return closure
}
