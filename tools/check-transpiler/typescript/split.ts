import { posix } from 'node:path'
import ts from 'typescript'
import { namesMember, pruneCheckTypescript, type CheckTypescriptConsumer } from './prune.js'

type Item = { kind: string; name: string; visibility: string; module?: string; sourceFile?: string }
type Group = 'regex' | 'operations' | 'runtime' | 'language' | 'checks'

const filePaths: Record<Group, string> = {
  checks: 'checks.ts',
  operations: 'pg_catalog/operations.ts',
  runtime: 'checkruntime/runtime.ts',
  language: 'langruntime/runtime.ts',
  regex: 'regexengine/regex.ts',
}

// The runtime files of a check group. Given the modules importing them, they are pruned to what
// those modules use; without, they are whole, for callers that drive the evaluator directly.
export function checkTypescriptArtifacts(
  files: Partial<Record<Group, string>>,
  consumers?: readonly CheckTypescriptConsumer[],
): { path: string; content: string }[] {
  const artifacts = (Object.keys(filePaths) as Group[]).flatMap((group) =>
    files[group] ? [{ path: filePaths[group], content: files[group]! }] : [],
  )
  return consumers ? pruneCheckTypescript(artifacts, consumers) : artifacts
}

function moduleSpecifier(from: Group, to: Group): string {
  const relative = posix
    .relative(posix.dirname(filePaths[from]), filePaths[to])
    .replace(/\.ts$/u, '.js')
  return relative.startsWith('.') ? relative : `./${relative}`
}

const upper = (name: string): string =>
  name
    .split('_')
    .filter(Boolean)
    .map((part) => {
      const word = part.toUpperCase() === part ? part.toLowerCase() : part
      return word[0]!.toUpperCase() + word.slice(1)
    })
    .join('')

const lower = (name: string): string => {
  const value = upper(name)
  return value[0]!.toLowerCase() + value.slice(1)
}

function declaredName(statement: ts.Statement): string | null {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isClassDeclaration(statement)
  )
    return statement.name?.text ?? null
  if (ts.isVariableStatement(statement)) {
    const name = statement.declarationList.declarations[0]?.name
    return name && ts.isIdentifier(name) ? name.text : null
  }
  return null
}

// The top-level names the statements' identifiers resolve to.
function namesUsed(statements: readonly ts.Statement[], nameOf: Resolve): Set<string> {
  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const resolved = nameOf(node)
      if (resolved) found.add(resolved)
    }
    ts.forEachChild(node, visit)
  }
  for (const statement of statements) visit(statement)
  return found
}

type Resolve = (node: ts.Identifier) => string | undefined

// A group's rendering reads each identifier's top-level name both to find its imports and to
// rewrite it, and the checker gives the same answer each time, so the first is kept.
function resolver(checker: ts.TypeChecker, symbols: ReadonlyMap<ts.Symbol, string>): Resolve {
  const names = new Map<ts.Identifier, string | undefined>()
  return (node) => {
    if (names.has(node)) return names.get(node)
    const symbol = checker.getSymbolAtLocation(node)
    const name = symbol ? symbols.get(symbol) : undefined
    names.set(node, name)
    return name
  }
}

// What splitting a check against an already split runtime needs from it: the top-level names
// of each runtime group with their exports, the item behind each generated name, and the
// runtime values the checks entry re-exports.
export type CheckTypescriptFacts = {
  names: Record<Exclude<Group, 'checks'>, string[]>
  exports: Record<Exclude<Group, 'checks'>, string[]>
  declarers: Record<string, string>
  publicTypes: string[]
  publicValues: string[]
}

const runtimeGroups = ['regex', 'operations', 'runtime', 'language'] as const
const allGroups = [...runtimeGroups, 'checks'] as const

const moduleGroups: Record<string, Group> = {
  regex_engine: 'regex',
  pg_catalog: 'operations',
  checkruntime: 'runtime',
  checks: 'checks',
}

const namespaces: Record<Group, string> = {
  regex: 'regexengine',
  operations: 'pg_catalog',
  runtime: 'checkruntime',
  language: 'langruntime',
  checks: 'checks',
}

const shortName = (name: string): string =>
  name.startsWith('sqlPgCatalog')
    ? name.slice('sqlPgCatalog'.length).replace(/^./u, (letter) => letter.toLowerCase())
    : name

// The name a Rust function of the runtime is exported under in TypeScript.
export const typescriptRuntimeName = (rustName: string): string => shortName(lower(rustName))

const groupSets = (): Record<Group, Set<string>> => ({
  regex: new Set(),
  operations: new Set(),
  runtime: new Set(),
  language: new Set(),
  checks: new Set(),
})

type Ownership = {
  owners: Map<string, Group>
  declarers: Map<string, string>
  declared: Record<Group, Set<string>>
  publicTypes: string[]
  publicValues: string[]
}

// Every generated name has exactly one owner; a second claim is an error rather than a silent
// replacement. Exports follow declared visibility, never use.
function own(items: readonly Item[], ownership: Ownership): void {
  const claim = (name: string, owner: Group, item: Item, exported: boolean) => {
    const previous = ownership.declarers.get(name)
    if (previous)
      throw new Error(
        `TypeScript name ${name} is generated for both ${previous} and ${item.module}::${item.name}`,
      )
    ownership.declarers.set(name, `${item.module}::${item.name}`)
    ownership.owners.set(name, owner)
    if (exported) ownership.declared[owner].add(name)
  }
  for (const item of items) {
    const owner = moduleGroups[item.module ?? '']
    if (!owner) throw new Error(`CHECK item has no supported module: ${item.name}`)
    const exported = item.visibility === 'public' || item.visibility === 'crate'
    if (item.kind === 'struct' || item.kind === 'enum') {
      const name = upper(item.name)
      claim(name, owner, item, exported)
      claim(`copy${name}`, owner, item, exported)
      claim(`equal${name}`, owner, item, exported)
      if (owner === 'runtime' && item.visibility === 'public') ownership.publicTypes.push(name)
    } else {
      const name = lower(item.name)
      claim(name, owner, item, exported)
      if (
        owner === 'runtime' &&
        item.visibility === 'public' &&
        [
          '/values.rs',
          '/array.rs',
          '/array_elements.rs',
          '/range.rs',
          '/multirange.rs',
          '/composite.rs',
        ].some((file) => item.sourceFile?.endsWith(file))
      )
        ownership.publicValues.push(name)
    }
  }
}

type Resolved = {
  source: ts.SourceFile
  // The top-level name each identifier resolves to, and whether it stands in a type reference.
  nameOf: Resolve
  inTypeReference: (node: ts.Identifier) => boolean
  owners: Map<string, Group>
  names: Record<Group, Set<string>>
  exports: Record<Group, Set<string>>
  publicTypes: readonly string[]
  publicValues: readonly string[]
}

// A statement of a rendered module: its text, and for a declaration the identifiers it mentions
// outside member names, each with the member it selects where it is the object of one.
export type RenderedStatement =
  | { kind: 'import'; text: string; alias: string; specifier: string }
  | { kind: 'export'; text: string; typeOnly: boolean; specifier: string; names: string[] }
  | {
      kind: 'declaration'
      text: string
      name: string
      mentions: readonly { name: string; member?: string }[]
    }

export const renderedText = (statements: readonly RenderedStatement[]): string => {
  const at = statements.findIndex((statement) => statement.kind === 'declaration')
  if (at < 0) return ''
  const text = (part: readonly RenderedStatement[]) => part.map((item) => item.text).join('\n')
  return text(statements.slice(0, at)) + '\n' + text(statements.slice(at)) + '\n'
}

// Every identifier a statement mentions outside member names, as a description of its printed
// text reads it.
function mentions(statement: ts.Statement): { name: string; member?: string }[] {
  const found: { name: string; member?: string }[] = []
  const visit = (node: ts.Node, parent: ts.Node): void => {
    if (ts.isIdentifier(node) && !namesMember(node, parent))
      found.push(
        ts.isPropertyAccessExpression(parent) && parent.expression === node
          ? { name: node.text, member: parent.name.text }
          : ts.isQualifiedName(parent) && parent.left === node
            ? { name: node.text, member: parent.right.text }
            : { name: node.text },
      )
    ts.forEachChild(node, (child) => visit(child, node))
  }
  ts.forEachChild(statement, (child) => visit(child, statement))
  return found
}

function render(resolved: Resolved, group: Group, statements: readonly ts.Statement[]): string {
  return renderedText(renderStatements(resolved, group, statements))
}

function renderStatements(
  resolved: Resolved,
  group: Group,
  statements: readonly ts.Statement[],
  described = false,
): RenderedStatement[] {
  if (!statements.length) return []
  const { source, nameOf, inTypeReference, owners, names, exports } = resolved
  const used = [...namesUsed(statements, nameOf)].sort()
  const dependencies: Group[] = []
  for (const owner of allGroups) {
    if (owner === group) continue
    const references = used.filter((candidate) => names[owner].has(candidate))
    if (references.length) dependencies.push(owner)
    for (const name of references)
      if (!exports[owner].has(name))
        throw new Error(`${name} is referenced from ${group} but not declared public in ${owner}`)
  }
  const transformed = ts.transform(
    [...statements],
    [
      (context) => (statement) => {
        const visit: ts.Visitor = (node) => {
          if (ts.isIdentifier(node)) {
            const resolved = nameOf(node)
            const owner = resolved ? (owners.get(resolved) ?? 'language') : undefined
            if (resolved && owner) {
              const target = owner === 'operations' ? shortName(resolved) : resolved
              if (owner !== group) {
                if (inTypeReference(node))
                  return ts.factory.createQualifiedName(
                    ts.factory.createIdentifier(namespaces[owner]),
                    target,
                  )
                return ts.factory.createPropertyAccessExpression(
                  ts.factory.createIdentifier(namespaces[owner]),
                  target,
                )
              }
              if (target !== resolved) return ts.factory.createIdentifier(target)
            }
          }
          return ts.visitEachChild(node, visit, context)
        }
        return ts.visitNode(statement, visit) as ts.Statement
      },
    ],
  )
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed })
  const body = statements.map((statement, index): RenderedStatement => {
    const node = transformed.transformed[index]!
    const text = printer.printNode(ts.EmitHint.Unspecified, node, source)
    const name = declaredName(statement)
    return {
      kind: 'declaration',
      text: name && exports[group].has(name) && !/^export\s/u.test(text) ? `export ${text}` : text,
      name: name ?? '',
      mentions: described ? mentions(node) : [],
    }
  })
  transformed.dispose()
  const imports: RenderedStatement[] = []
  for (const owner of dependencies) {
    const specifier = moduleSpecifier(group, owner)
    imports.push({
      kind: 'import',
      text: `import * as ${namespaces[owner]} from ${JSON.stringify(specifier)};`,
      alias: namespaces[owner],
      specifier,
    })
  }
  if (group === 'checks') {
    const reexport = (typeOnly: boolean, names: string[], to: Group): RenderedStatement => {
      const specifier = moduleSpecifier('checks', to)
      return {
        kind: 'export',
        text: `export ${typeOnly ? 'type ' : ''}{ ${names.join(', ')} } from ${JSON.stringify(specifier)};`,
        typeOnly,
        specifier,
        names,
      }
    }
    if (resolved.publicTypes.length)
      imports.push(reexport(true, [...resolved.publicTypes], 'runtime'))
    if (resolved.publicValues.length)
      imports.push(reexport(false, [...resolved.publicValues], 'runtime'))
    // What a check's caller reads to tell an unknown its evaluation met at the engine's length.
    imports.push(reexport(false, ['engineLengthRefused'], 'language'))
  }
  return [...imports, ...body]
}

function program(files: readonly ts.SourceFile[]): ts.TypeChecker {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = (name) => files.find((file) => file.fileName === name)
  return ts
    .createProgram(
      files.map((file) => file.fileName),
      options,
      host,
    )
    .getTypeChecker()
}

function bindingSymbol(statement: ts.Statement, checker: ts.TypeChecker): ts.Symbol | undefined {
  const binding = ts.isVariableStatement(statement)
    ? statement.declarationList.declarations[0]?.name
    : 'name' in statement
      ? (statement.name as ts.Node | undefined)
      : undefined
  return binding ? checker.getSymbolAtLocation(binding) : undefined
}

export function splitCheckTypescript(
  generated: string,
  items: readonly Item[],
): { regex: string; operations: string; runtime: string; language: string; checks: string } {
  return splitCheckTypescriptRuntime(generated, items).files
}

// Splits a whole generated program and records the facts a later checks-only split needs.
export function splitCheckTypescriptRuntime(
  generated: string,
  items: readonly Item[],
): {
  files: { regex: string; operations: string; runtime: string; language: string; checks: string }
  facts: CheckTypescriptFacts
} {
  const source = ts.createSourceFile('check.ts', generated, ts.ScriptTarget.ES2022, true)
  const checker = program([source])
  const symbols = new Map<ts.Symbol, string>()
  const ownership: Ownership = {
    owners: new Map(),
    declarers: new Map(),
    declared: groupSets(),
    publicTypes: [],
    publicValues: [],
  }
  own(items, ownership)
  const { owners, declared } = ownership
  const groups: Record<Group, ts.Statement[]> = {
    regex: [],
    operations: [],
    runtime: [],
    language: [],
    checks: [],
  }
  const names = groupSets()
  for (const statement of source.statements) {
    const name = declaredName(statement)
    const group = name ? (owners.get(name) ?? 'language') : 'language'
    groups[group].push(statement)
    if (name) names[group].add(name)
    // The language prelude is a fixed library whose declarations are all public.
    if (name && group === 'language') declared.language.add(name)
    const symbol = bindingSymbol(statement, checker)
    if (name && symbol) symbols.set(symbol, name)
  }
  const shortened = new Map<string, string>()
  for (const name of names.operations) {
    const short = shortName(name)
    const previous = shortened.get(short)
    if (previous && previous !== name)
      throw new Error(
        `TypeScript operation name ${short} is generated for both ${previous} and ${name}`,
      )
    shortened.set(short, name)
  }
  const resolved: Resolved = {
    source,
    nameOf: resolver(checker, symbols),
    inTypeReference: (node) => ts.isTypeReferenceNode(node.parent),
    owners,
    names,
    exports: declared,
    publicTypes: ownership.publicTypes,
    publicValues: ownership.publicValues,
  }
  const files = {} as Record<Group, string>
  for (const group of allGroups) files[group] = render(resolved, group, groups[group])
  const runtimeNames = (sets: Record<Group, Set<string>>) =>
    Object.fromEntries(runtimeGroups.map((group) => [group, [...sets[group]].sort()])) as Record<
      Exclude<Group, 'checks'>,
      string[]
    >
  return {
    files,
    facts: {
      names: runtimeNames(names),
      exports: runtimeNames(declared),
      declarers: Object.fromEntries(
        [...ownership.declarers].filter(([name]) => owners.get(name) !== 'checks').sort(),
      ),
      publicTypes: ownership.publicTypes,
      publicValues: ownership.publicValues,
    },
  }
}

// Splits generated checks alone, given as the nodes the translation made, against the facts of a
// runtime split. Each identifier resolves by scope as the checker resolves it in a program of the
// checks beside the runtime's top-level names declared as ambient stubs, a value and a type each,
// so the checks module renders identically to a split of the whole program.
export function splitCheckTypescriptChecks(
  generated: readonly ts.Statement[],
  items: readonly Item[],
  facts: CheckTypescriptFacts,
): string {
  return renderedText(renderCheckTypescriptChecks(generated, items, facts, false))
}

// The checks module's statements, each declaration with what it mentions where `described`.
export function renderCheckTypescriptChecks(
  generated: readonly ts.Statement[],
  items: readonly Item[],
  facts: CheckTypescriptFacts,
  described: boolean,
): RenderedStatement[] {
  const owners = new Map<string, Group>()
  const names = groupSets()
  const exports = groupSets()
  const runtimeNames = new Set<string>()
  for (const group of runtimeGroups) {
    for (const name of facts.names[group]) {
      owners.set(name, group)
      names[group].add(name)
      runtimeNames.add(name)
    }
    for (const name of facts.exports[group]) exports[group].add(name)
  }
  const ownership: Ownership = {
    owners: new Map(),
    declarers: new Map(Object.entries(facts.declarers)),
    declared: exports,
    publicTypes: [],
    publicValues: [],
  }
  // A check may not reuse a prelude name either, since the prelude owns no items.
  for (const name of facts.names.language)
    if (!ownership.declarers.has(name)) ownership.declarers.set(name, 'langruntime::prelude')
  if (items.some((item) => item.module !== 'checks'))
    throw new Error('A checks-only TypeScript split takes only checks items')
  own(items, ownership)
  for (const [name, owner] of ownership.owners) owners.set(name, owner)
  const statements: ts.Statement[] = []
  const values = new Set(runtimeNames)
  for (const statement of generated) {
    const name = declaredName(statement)
    if (!name || ownership.owners.get(name) !== 'checks')
      throw new Error(
        `Generated checks contain a statement no check item owns: ${name ?? 'unnamed'}`,
      )
    // A check item declares a function or a constant, which is a value; an ambient stub would
    // conflict with it, so none shares its name.
    if (!ts.isFunctionDeclaration(statement) && !ts.isVariableStatement(statement))
      throw new Error(`Generated check ${name} declares no function or constant`)
    statements.push(statement)
    names.checks.add(name)
    values.add(name)
  }
  const { nameOf, inTypeReference } = scopeResolution(statements, values, runtimeNames)
  return renderStatements(
    {
      source: ts.createSourceFile('check.ts', '', ts.ScriptTarget.ES2022, true),
      nameOf,
      inTypeReference,
      owners,
      names,
      exports,
      publicTypes: facts.publicTypes,
      publicValues: facts.publicValues,
    },
    'checks',
    statements,
    described,
  )
}

// Nodes that bind a name in a way the resolution below does not model. The translation emits none
// of them; meeting one is a defect of this resolution, not of the checks.
const unmodelled = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.LabeledStatement,
  ts.SyntaxKind.ObjectBindingPattern,
  ts.SyntaxKind.ArrayBindingPattern,
  ts.SyntaxKind.ShorthandPropertyAssignment,
  ts.SyntaxKind.TypeQuery,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.MappedType,
  ts.SyntaxKind.InferType,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ImportDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.ExportAssignment,
  ts.SyntaxKind.ExpressionWithTypeArguments,
  ts.SyntaxKind.WithStatement,
  ts.SyntaxKind.QualifiedName,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
])

// The names `let` and `const` statements among these bind.
function blockNames(statements: readonly ts.Statement[]): string[] {
  const found: string[] = []
  for (const statement of statements) {
    if (!ts.isVariableStatement(statement)) continue
    if (!(statement.declarationList.flags & ts.NodeFlags.BlockScoped))
      throw new Error('Generated checks declare a function-scoped variable')
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name))
        throw new Error('Generated checks declare a variable through a pattern')
      found.push(declaration.name.text)
    }
  }
  return found
}

// Each identifier of top-level statements with the top-level name it resolves to by scope: a
// value reference to the innermost declaration of its name, a type reference to a top-level type,
// the name of a top-level declaration to itself; a property or member name and a local
// declaration resolve to none. A node placed twice in the trees must resolve alike in both places.
function scopeResolution(
  statements: readonly ts.Statement[],
  values: ReadonlySet<string>,
  types: ReadonlySet<string>,
): { nameOf: Resolve; inTypeReference: (node: ts.Identifier) => boolean } {
  const resolved = new Map<ts.Identifier, { name: string | undefined; type: boolean }>()
  const record = (node: ts.Identifier, name: string | undefined, type: boolean): void => {
    const previous = resolved.get(node)
    if (previous && (previous.name !== name || previous.type !== type))
      throw new Error(`Generated checks place ${node.text} where it resolves differently`)
    resolved.set(node, { name, type })
  }
  const scopes: Set<string>[] = []
  const local = (name: string): boolean => scopes.some((scope) => scope.has(name))
  const visit = (node: ts.Node, parent: ts.Node): void => {
    if (unmodelled.has(node.kind))
      throw new Error(`Generated checks hold a ${ts.SyntaxKind[node.kind]}, which binds names`)
    if (ts.isIdentifier(node)) {
      if (
        (ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent) ||
          ts.isPropertySignature(parent) ||
          ts.isParameter(parent)) &&
        parent.name === node
      )
        record(node, undefined, false)
      else if (
        (ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) &&
        parent.name === node
      )
        record(node, scopes.length ? undefined : node.text, false)
      else if (ts.isTypeReferenceNode(parent))
        record(node, types.has(node.text) ? node.text : undefined, true)
      else record(node, !local(node.text) && values.has(node.text) ? node.text : undefined, false)
      return
    }
    if (ts.isFunctionDeclaration(node)) {
      if (scopes.length) throw new Error('Generated checks declare a nested function')
      if (node.name) visit(node.name, node)
      const parameters = node.parameters.map((parameter) => {
        if (!ts.isIdentifier(parameter.name))
          throw new Error('Generated checks declare a parameter through a pattern')
        return parameter.name.text
      })
      scopes.push(new Set(parameters))
      ts.forEachChild(node, (child) => {
        if (child !== node.name) visit(child, node)
      })
      scopes.pop()
      return
    }
    if (
      ts.isVariableStatement(node) &&
      !(
        ts.isBlock(parent) ||
        ts.isCaseClause(parent) ||
        ts.isDefaultClause(parent) ||
        ts.isSourceFile(parent)
      )
    )
      throw new Error('Generated checks declare a variable outside a block')
    const scope = ts.isBlock(node)
      ? blockNames(node.statements)
      : ts.isCaseBlock(node)
        ? node.clauses.flatMap((clause) => blockNames(clause.statements))
        : ts.isCatchClause(node) && node.variableDeclaration
          ? [(node.variableDeclaration.name as ts.Identifier).text]
          : undefined
    if (scope) scopes.push(new Set(scope))
    ts.forEachChild(node, (child) => visit(child, node))
    if (scope) scopes.pop()
  }
  const file = ts.factory.createSourceFile(
    [],
    ts.factory.createToken(ts.SyntaxKind.EndOfFileToken),
    ts.NodeFlags.None,
  )
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) blockNames([statement])
    visit(statement, file)
  }
  return {
    nameOf: (node) => {
      const found = resolved.get(node)
      if (!found) throw new Error(`Generated checks hold ${node.text} where no scope was read`)
      return found.name
    },
    inTypeReference: (node) => resolved.get(node)?.type === true,
  }
}
