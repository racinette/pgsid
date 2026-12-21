import { posix } from 'node:path'
import ts from 'typescript'
import type { RenderedStatement } from './split.js'

// The generated CHECK runtime is a translation of the whole evaluator, while a project's checks
// call a small part of it. Pruning keeps the top-level declarations reachable from what the
// consumers of the runtime use, so a project ships, and Node loads, only that part.
//
// Reachability is read from syntax: a declaration reaches every top-level name of its own file
// that it mentions, and every `namespace.name` of a file it imports. A mention is counted
// whatever scope it resolves in, so a local that shadows a top-level name keeps that name too;
// pruning can keep too much but never too little. A namespace used other than through a member
// keeps every export of its file.

export type CheckTypescriptConsumer = {
  // A module that imports the runtime.
  source: string
} & (
  | {
      // The specifier prefix under which the consumer reaches the runtime files, such as
      // `./checks-rust/`.
      prefix: string
    }
  | {
      // The runtime file each specifier the consumer reaches the runtime by names.
      modules: ReadonlyMap<string, string>
    }
)

type File = { path: string; content: string }
type Key = string
const key = (path: string, name: string): Key => `${path}\0${name}`

// Identifiers in these positions name a member or property, not a top-level declaration. A tree
// made by the factory has no parents, so its walker passes each.
export function namesMember(node: ts.Identifier, parent: ts.Node = node.parent): boolean {
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
      parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node)
  )
}

// A namespace's uses: the member names it is accessed through, or `null` when it is used as a
// whole value.
function namespaceUses(root: ts.Node, alias: string): Set<string> | null {
  const members = new Set<string>()
  let whole = false
  const visit = (node: ts.Node): void => {
    if (whole) return
    if (ts.isIdentifier(node) && node.text === alias && !namesMember(node)) {
      const parent = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node)
        members.add(parent.name.text)
      else if (ts.isQualifiedName(parent) && parent.left === node) members.add(parent.right.text)
      else if (!ts.isNamespaceImport(parent)) whole = true
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return whole ? null : members
}

// A runtime file as pruning reads it: plain data, so a file described once can be pruned by runs
// that never parse it.
export type DescribedCheckTypescript = {
  path: string
  // What precedes the first statement, such as the file's license notices.
  header: string
  statements: readonly DescribedStatement[]
}

export type DescribedStatement =
  | { kind: 'import'; text: string; namespace?: { alias: string; path: string } }
  // Names re-exported from another runtime file.
  | {
      kind: 'export'
      text: string
      typeOnly: boolean
      specifier: string
      elements: readonly { name: string; typeOnly: boolean; target: readonly [string, string] }[]
    }
  // A top-level declaration, and every name it mentions, as a file and a name in it. Overloads and
  // merged declarations share a name.
  | {
      kind: 'declaration'
      name: string
      text: string
      references: readonly (readonly [path: string, name: string])[]
    }

function declaredNames(statement: ts.Statement): string[] {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement)
  )
    return statement.name ? [statement.name.text] : []
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    )
  return []
}

function resolve(from: string, specifier: string, paths: ReadonlySet<string>): string | null {
  if (!specifier.startsWith('.')) return null
  const path = posix.join(posix.dirname(from), specifier).replace(/\.js$/u, '.ts')
  return paths.has(path) ? path : null
}

// Every name a declaration mentions, in its own file or through a namespace, in the order it
// first mentions them.
function references(
  path: string,
  statement: ts.Statement,
  namespaces: ReadonlyMap<string, string>,
  declared: ReadonlySet<string>,
): [string, string][] {
  const found = new Map<Key, [string, string]>()
  const add = (target: string, name: string) => {
    found.set(key(target, name), [target, name])
  }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !namesMember(node)) {
      const target = namespaces.get(node.text)
      if (target) {
        const parent = node.parent
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node)
          add(target, parent.name.text)
        else if (ts.isQualifiedName(parent) && parent.left === node) add(target, parent.right.text)
        else add(target, '*')
      } else if (declared.has(node.text)) add(path, node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(statement)
  return [...found.values()]
}

// The files as pruning reads them. `paths` names every file of the runtime the files may import.
export function describeCheckTypescript(
  files: readonly File[],
  paths: ReadonlySet<string> = new Set(files.map((file) => file.path)),
): DescribedCheckTypescript[] {
  return files.map((file) => describeFile(file, paths))
}

function describeFile(file: File, paths: ReadonlySet<string>): DescribedCheckTypescript {
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.ES2022, true)
  const first = source.statements[0]
  const text = (statement: ts.Statement): string =>
    source.text
      .slice(
        statement === first ? statement.getStart() : statement.getFullStart(),
        statement.getEnd(),
      )
      .replace(/^\n+/u, '')
  const namespaces = new Map<string, string>()
  const declared = new Set<string>()
  const described: (DescribedStatement | { kind: 'pending'; name: string; node: ts.Statement })[] =
    []
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const path = resolve(file.path, (statement.moduleSpecifier as ts.StringLiteral).text, paths)
      const bindings = statement.importClause?.namedBindings
      if (path && (!bindings || !ts.isNamespaceImport(bindings) || statement.importClause?.name))
        throw new Error(`${file.path} imports the CHECK runtime other than as a namespace`)
      const alias = path && (bindings as ts.NamespaceImport).name.text
      if (alias) namespaces.set(alias, path)
      described.push({
        kind: 'import',
        text: text(statement),
        ...(alias ? { namespace: { alias, path } } : {}),
      })
      continue
    }
    if (ts.isExportDeclaration(statement)) {
      const specifier = (statement.moduleSpecifier as ts.StringLiteral | undefined)?.text
      const target = specifier && resolve(file.path, specifier, paths)
      if (
        !target ||
        !statement.exportClause ||
        !ts.isNamedExports(statement.exportClause) ||
        statement.attributes
      )
        throw new Error(`${file.path} has an export the CHECK runtime pruner cannot follow`)
      const elements = statement.exportClause.elements.map((element) => ({
        name: element.name.text,
        typeOnly: element.isTypeOnly,
        target: [target, (element.propertyName ?? element.name).text] as const,
      }))
      for (const element of elements) declared.add(element.name)
      described.push({
        kind: 'export',
        text: text(statement),
        typeOnly: statement.isTypeOnly,
        specifier,
        elements,
      })
      continue
    }
    const names = declaredNames(statement)
    // A statement without a name, such as one run for its effect, has no place in the
    // generated runtime; failing keeps pruning from dropping it unnoticed.
    if (names.length !== 1)
      throw new Error(`${file.path} has a top-level statement the CHECK runtime pruner cannot name`)
    declared.add(names[0]!)
    described.push({ kind: 'pending', name: names[0]!, node: statement })
  }
  return {
    path: file.path,
    header: first ? source.text.slice(0, first.getStart()).trim() : '',
    statements: described.map((item) =>
      item.kind === 'pending'
        ? {
            kind: 'declaration',
            name: item.name,
            text: text(item.node),
            references: references(file.path, item.node, namespaces, declared),
          }
        : item,
    ),
  }
}

// A module as describing its printed text finds it, from the statements it was printed from: the
// text `header` and then those statements, each import a namespace import and each export one of
// names.
export function describeRenderedCheckTypescript(
  path: string,
  header: string,
  rendered: readonly RenderedStatement[],
  paths: ReadonlySet<string>,
): DescribedCheckTypescript {
  const namespaces = new Map<string, string>()
  const declared = new Set<string>()
  const described: (DescribedStatement | Extract<RenderedStatement, { kind: 'declaration' }>)[] = []
  for (const statement of rendered) {
    if (statement.kind === 'import') {
      const target = resolve(path, statement.specifier, paths)
      if (target) namespaces.set(statement.alias, target)
      described.push({
        kind: 'import',
        text: statement.text,
        ...(target ? { namespace: { alias: statement.alias, path: target } } : {}),
      })
    } else if (statement.kind === 'export') {
      const target = resolve(path, statement.specifier, paths)
      if (!target) throw new Error(`${path} has an export the CHECK runtime pruner cannot follow`)
      for (const name of statement.names) declared.add(name)
      described.push({
        kind: 'export',
        text: statement.text,
        typeOnly: statement.typeOnly,
        specifier: statement.specifier,
        elements: statement.names.map((name) => ({
          name,
          typeOnly: false,
          target: [target, name] as const,
        })),
      })
    } else {
      declared.add(statement.name)
      described.push(statement)
    }
  }
  return {
    path,
    header: rendered.length ? header.trim() : '',
    statements: described.map((item) => {
      if (item.kind !== 'declaration' || !('mentions' in item)) return item
      const found = new Map<Key, readonly [string, string]>()
      for (const { name, member } of item.mentions) {
        const target = namespaces.get(name)
        const reference = target
          ? ([target, member ?? '*'] as const)
          : declared.has(name)
            ? ([path, name] as const)
            : undefined
        if (reference) found.set(key(...reference), reference)
      }
      return {
        kind: 'declaration',
        name: item.name,
        text: item.text,
        references: [...found.values()],
      }
    }),
  }
}

// A kept statement keeps its own text; only a re-export that loses names is printed anew.
function printed(
  file: DescribedCheckTypescript,
  kept: ReadonlySet<Key>,
  usedPaths: ReadonlySet<string>,
): string {
  const statements: string[] = []
  let declarations = 0
  for (const statement of file.statements) {
    if (statement.kind === 'import') {
      if (!statement.namespace || usedPaths.has(statement.namespace.path))
        statements.push(statement.text)
      continue
    }
    if (statement.kind === 'export') {
      const elements = statement.elements.filter((element) =>
        kept.has(key(file.path, element.name)),
      )
      if (!elements.length) continue
      declarations++
      statements.push(
        elements.length === statement.elements.length
          ? statement.text
          : printedExport(statement, elements),
      )
      continue
    }
    if (kept.has(key(file.path, statement.name))) {
      declarations++
      statements.push(statement.text)
    }
  }
  if (!declarations) return ''
  return (file.header ? file.header + '\n' : '') + statements.join('\n') + '\n'
}

export function printedExport(
  statement: Pick<Extract<DescribedStatement, { kind: 'export' }>, 'typeOnly' | 'specifier'>,
  elements: Extract<DescribedStatement, { kind: 'export' }>['elements'],
): string {
  const factory = ts.factory
  return ts
    .createPrinter({ newLine: ts.NewLineKind.LineFeed })
    .printNode(
      ts.EmitHint.Unspecified,
      factory.createExportDeclaration(
        undefined,
        statement.typeOnly,
        factory.createNamedExports(
          elements.map((element) =>
            factory.createExportSpecifier(
              element.typeOnly,
              element.target[1] === element.name ? undefined : element.target[1],
              element.name,
            ),
          ),
        ),
        factory.createStringLiteral(statement.specifier),
      ),
      ts.createSourceFile('export.ts', '', ts.ScriptTarget.ES2022),
    )
}

export function pruneCheckTypescript(
  files: readonly File[],
  consumers: readonly CheckTypescriptConsumer[],
): File[] {
  return pruneDescribedCheckTypescript(describeCheckTypescript(files), consumers)
}

export function pruneDescribedCheckTypescript(
  files: readonly DescribedCheckTypescript[],
  consumers: readonly CheckTypescriptConsumer[],
  // The files to write, where not every file reached is wanted: the others are still followed.
  written?: ReadonlySet<string>,
): File[] {
  const paths = new Set(files.map((file) => file.path))
  const named = new Map(
    files.map((file) => {
      const names = new Map<string, { references: (readonly [string, string])[]; own: boolean }>()
      for (const statement of file.statements)
        if (statement.kind === 'export')
          for (const element of statement.elements)
            names.set(element.name, { references: [element.target], own: false })
        else if (statement.kind === 'declaration') {
          const existing = names.get(statement.name)
          if (existing) existing.references.push(...statement.references)
          else names.set(statement.name, { references: [...statement.references], own: true })
        }
      return [file.path, names] as const
    }),
  )
  const pending: Key[] = consumers.flatMap((consumer) => consumed(consumer, paths))
  const kept = new Set<Key>()
  const usedPaths = new Map<string, Set<string>>(files.map((file) => [file.path, new Set()]))
  while (pending.length) {
    const next = pending.pop()!
    if (kept.has(next)) continue
    kept.add(next)
    const [path, name] = next.split('\0') as [string, string]
    const declared = named.get(path)!
    if (name === '*') {
      for (const name of declared.keys()) pending.push(key(path, name))
      continue
    }
    const declaration = declared.get(name)
    if (!declaration) throw new Error(`The CHECK runtime has no ${name} in ${path}`)
    for (const [target, name] of declaration.references) {
      // A re-export names its file itself, so it uses no namespace import.
      if (declaration.own) usedPaths.get(path)!.add(target)
      pending.push(key(target, name))
    }
  }
  return files.flatMap((file) => {
    if (written && !written.has(file.path)) return []
    const content = printed(file, kept, usedPaths.get(file.path)!)
    return content ? [{ path: file.path, content }] : []
  })
}

// What a module importing the runtime uses of it.
function consumed(consumer: CheckTypescriptConsumer, paths: ReadonlySet<string>): Key[] {
  const used: Key[] = []
  const source = ts.createSourceFile('consumer.ts', consumer.source, ts.ScriptTarget.ES2022, true)
  for (const statement of source.statements) {
    if (
      !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ||
      !statement.moduleSpecifier
    )
      continue
    const specifier = (statement.moduleSpecifier as ts.StringLiteral).text
    const path =
      'modules' in consumer
        ? consumer.modules.get(specifier)
        : specifier.startsWith(consumer.prefix)
          ? specifier.slice(consumer.prefix.length).replace(/\.js$/u, '.ts')
          : undefined
    if (path === undefined) continue
    if (!paths.has(path)) throw new Error(`${specifier} names no CHECK runtime file`)
    const bindings = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : statement.exportClause
    if (ts.isImportDeclaration(statement) && statement.importClause?.name)
      throw new Error(`${specifier} is imported by default, which the runtime has no export for`)
    if (!bindings) {
      used.push(key(path, '*'))
    } else if (ts.isNamespaceImport(bindings)) {
      const members = namespaceUses(source, bindings.name.text)
      if (members === null) used.push(key(path, '*'))
      else for (const name of members) used.push(key(path, name))
    } else if (ts.isNamespaceExport(bindings)) {
      used.push(key(path, '*'))
    } else {
      for (const element of bindings.elements)
        used.push(key(path, (element.propertyName ?? element.name).text))
    }
  }
  return used
}
