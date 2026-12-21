import ts from 'typescript'
import { dirname, isAbsolute, resolve } from 'node:path'
import {
  factory,
  namespaceMembers,
  printNode,
  printSharedFile,
  printUsedFile,
  qualifiedThrough,
} from './ast.js'
import { typescriptModuleSpecifier } from './paths.js'

// The namespace a schema's checks module reaches the helpers every schema shares through.
const typescriptSchemaCheckNamespace = '_pgsidCheck'

// What a module imports under a local name: the module, a file resolved or a package's module by
// its specifier, and the name it holds there, or the whole module.
interface ImportedName {
  readonly target: string
  readonly imported: string | null
  readonly typeOnly: boolean
}

interface Declaration {
  readonly statement: ts.Statement
  readonly exported: boolean
  readonly text: string
  readonly references: ReadonlySet<string>
}

interface ParsedModule {
  readonly path: string
  readonly statements: readonly ts.Statement[]
  readonly imports: ReadonlyMap<string, ImportedName>
  readonly declarations: ReadonlyMap<string, Declaration>
  // Names the module declares more than once, as a function's overloads.
  readonly repeated: ReadonlySet<string>
}

// Printed source parsed into statements with no positions, which print as nodes made by the
// factory.
const parsedStatements = (source: string): ts.Statement[] => {
  const parsed = ts.createSourceFile('checks.ts', source, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

const declaredName = (statement: ts.Statement): string | undefined => {
  if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement)) &&
    statement.name
  )
    return statement.name.text
  if (
    ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.length === 1 &&
    ts.isIdentifier(statement.declarationList.declarations[0]!.name)
  )
    return statement.declarationList.declarations[0]!.name.text
  return undefined
}

// Every identifier a statement holds: more than it refers to, which only keeps a declaration from
// being shared.
const identifiers = (node: ts.Node, found = new Set<string>()): Set<string> => {
  if (ts.isIdentifier(node)) found.add(node.text)
  ts.forEachChild(node, (child) => void identifiers(child, found))
  return found
}

const parseModule = (path: string, source: string): ParsedModule => {
  const statements = parsedStatements(source)
  const imports = new Map<string, ImportedName>()
  const declarations = new Map<string, Declaration>()
  const repeated = new Set<string>()
  for (const statement of statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text
      const target = specifier.startsWith('.') ? resolve(dirname(path), specifier) : specifier
      const clause = statement.importClause
      const bindings = clause?.namedBindings
      if (clause?.name) repeated.add(clause.name.text)
      if (bindings && ts.isNamespaceImport(bindings))
        imports.set(bindings.name.text, { target, imported: null, typeOnly: clause!.isTypeOnly })
      else if (bindings)
        for (const element of bindings.elements)
          imports.set(element.name.text, {
            target,
            imported: (element.propertyName ?? element.name).text,
            typeOnly: clause!.isTypeOnly || element.isTypeOnly,
          })
      continue
    }
    const name = declaredName(statement)
    if (name === undefined) continue
    if (declarations.has(name)) repeated.add(name)
    declarations.set(name, {
      statement,
      exported: (ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : []).some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ),
      text: printNode(statement),
      references: identifiers(statement),
    })
  }
  return { path, statements, imports, declarations, repeated }
}

const sameImport = (left: ImportedName, right: ImportedName): boolean =>
  left.target === right.target &&
  left.imported === right.imported &&
  left.typeOnly === right.typeOnly

// The schemas' checks modules with the helpers they share moved into the module every schema's
// checks import, `shared`, beside the CHECK result types it declares. A helper is shared where every
// module declaring it declares it alike, none exports it, and what it names is shared too or is
// what every module imports alike; the rest, as a reader calling a domain's checks, which each
// schema declares and exports itself, stays each module's. The shared module holds what some
// module calls and what that reaches.
export function shareSchemaCheckHelpers(
  modules: readonly { readonly path: string; readonly content: string }[],
  shared: string,
  resultTypes: readonly ts.Statement[],
): { modules: { path: string; content: string }[]; shared: string } {
  const parsed = modules.map((module) => parseModule(module.path, module.content))
  const sharedTarget = shared.replace(/\.ts$/u, '.js')
  const resultNames = new Set(resultTypes.flatMap((statement) => declaredName(statement) ?? []))
  // The local names every module importing them imports alike.
  const imports = new Map<string, ImportedName | null>()
  for (const module of parsed)
    for (const [name, imported] of module.imports) {
      const known = imports.get(name)
      imports.set(
        name,
        known === undefined ? imported : known && sameImport(known, imported) ? known : null,
      )
    }
  const declaring = (name: string) => parsed.filter((module) => module.declarations.has(name))
  const shareable = new Set<string>()
  for (const module of parsed)
    for (const [name, declaration] of module.declarations) {
      const all = declaring(name)
      if (
        !declaration.exported &&
        all.every(
          (other) =>
            !other.repeated.has(name) &&
            !other.declarations.get(name)!.exported &&
            other.declarations.get(name)!.text === declaration.text,
        )
      )
        shareable.add(name)
    }
  // A helper naming one that stays a module's, or an import that differs between modules, stays.
  for (let changed = true; changed;) {
    changed = false
    for (const name of [...shareable]) {
      const blocked = declaring(name).some((module) =>
        [...module.declarations.get(name)!.references].some((reference) =>
          reference === name
            ? false
            : module.declarations.has(reference)
              ? !shareable.has(reference)
              : module.imports.has(reference)
                ? imports.get(reference) === null
                : false,
        ),
      )
      if (blocked) {
        shareable.delete(name)
        changed = true
      }
    }
  }
  const rewritten = parsed.map((module) => {
    const statements = module.statements.filter((statement) => {
      const name = declaredName(statement)
      return name === undefined || !shareable.has(name)
    })
    const lastImport = statements.reduce(
      (last, statement, index) => (ts.isImportDeclaration(statement) ? index : last),
      -1,
    )
    const content = printUsedFile([
      ...statements.slice(0, lastImport + 1),
      factory.createImportDeclaration(
        undefined,
        factory.createImportClause(
          false,
          undefined,
          factory.createNamespaceImport(factory.createIdentifier(typescriptSchemaCheckNamespace)),
        ),
        factory.createStringLiteral(typescriptModuleSpecifier(module.path, shared)),
      ),
      ...qualifiedThrough(
        statements.slice(lastImport + 1),
        shareable,
        typescriptSchemaCheckNamespace,
      ),
    ])
    return { path: module.path, content }
  })
  // The shared declarations in the order the modules first declare them, with the imports they
  // name, from beside the shared module.
  const declarations = new Map<string, ts.Statement>()
  for (const module of parsed)
    for (const [name, declaration] of module.declarations)
      if (shareable.has(name) && !declarations.has(name))
        declarations.set(name, declaration.statement)
  const referenced = new Set(
    [...declarations.values()].flatMap((statement) => [...identifiers(statement)]),
  )
  const importStatements = [...imports]
    .filter(
      (entry): entry is [string, ImportedName] =>
        entry[1] !== null &&
        referenced.has(entry[0]) &&
        !declarations.has(entry[0]) &&
        entry[1].target !== sharedTarget,
    )
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, imported]) =>
      factory.createImportDeclaration(
        undefined,
        factory.createImportClause(
          imported.typeOnly,
          undefined,
          imported.imported === null
            ? factory.createNamespaceImport(factory.createIdentifier(name))
            : factory.createNamedImports([
                factory.createImportSpecifier(
                  false,
                  imported.imported === name
                    ? undefined
                    : factory.createIdentifier(imported.imported),
                  factory.createIdentifier(name),
                ),
              ]),
        ),
        factory.createStringLiteral(
          isAbsolute(imported.target)
            ? typescriptModuleSpecifier(shared, imported.target.replace(/\.js$/u, '.ts'))
            : imported.target,
        ),
      ),
    )
  const used = new Set([
    ...resultNames,
    ...rewritten.flatMap((module) =>
      namespaceMembers(module.content, typescriptSchemaCheckNamespace),
    ),
  ])
  return {
    modules: rewritten,
    shared: printSharedFile([...importStatements, ...resultTypes, ...declarations.values()], used),
  }
}
