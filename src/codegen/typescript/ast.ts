import ts from 'typescript'
import type { TypeImport } from '../../config/schema.js'
import { generatedHeader } from '../generated-header.js'
import { withTypescriptEvaluatorModules } from './evaluator-modules.js'

export const factory = ts.factory

const sourceFile = ts.createSourceFile(
  'generated.ts',
  '',
  ts.ScriptTarget.Latest,
  false,
  ts.ScriptKind.TS,
)
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed })

export const printNode = (node: ts.Node): string =>
  printer.printNode(ts.EmitHint.Unspecified, node, sourceFile)

// A generated module, opening with pgsid's header; no statements make no module. Where it names the
// evaluator, it names the modules of the package that hold what it uses.
export const printFile = (statements: readonly ts.Statement[]): string => {
  if (statements.length === 0) return ''
  const file = factory.updateSourceFile(
    sourceFile,
    factory.createNodeArray([generatedHeaderStatement(), ...statements]),
  )
  return withTypescriptEvaluatorModules(`${printer.printFile(file).trimEnd()}\n`)
}

const generatedHeaderStatement = (): ts.Statement =>
  ts.addSyntheticLeadingComment(
    factory.createNotEmittedStatement(factory.createEmptyStatement()),
    ts.SyntaxKind.SingleLineCommentTrivia,
    ` ${generatedHeader.typescript}`,
    true,
  )

// The statements of a source text, without their places in it, so that they print among others.
export const synthesizedStatements = (source: string): ts.Statement[] => {
  if (!source) return []
  const parsed = ts.createSourceFile('checks.ts', source, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

export const parseType = (source: string): ts.TypeNode => {
  const file = ts.createSourceFile(
    'configured-type.ts',
    `type ConfiguredType = ${source}`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  )
  const declaration = file.statements[0]
  const diagnostics = (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] })
    .parseDiagnostics
  if (
    !declaration ||
    !ts.isTypeAliasDeclaration(declaration) ||
    file.statements.length !== 1 ||
    diagnostics.length > 0
  ) {
    throw new Error(`Invalid TypeScript type: ${source}`)
  }
  return declaration.type
}

export const exportModifier = factory.createModifier(ts.SyntaxKind.ExportKeyword)
export const asyncModifier = factory.createModifier(ts.SyntaxKind.AsyncKeyword)

export const identifier = (name: string): ts.Identifier => {
  if (!/^[$A-Z_a-z][$\w]*$/u.test(name)) {
    throw new Error(`Invalid TypeScript identifier: ${name}`)
  }
  return factory.createIdentifier(name)
}

// A global type, named through `globalThis`: a generated module declares types named for the user's
// objects, and one of them may take a global's name, which a bare reference would then reach.
export const globalType = (
  name: string,
  typeArguments?: readonly ts.TypeNode[],
): ts.TypeReferenceNode =>
  factory.createTypeReferenceNode(
    factory.createQualifiedName(factory.createIdentifier('globalThis'), identifier(name)),
    typeArguments,
  )

// A global value, named through `globalThis` as a global type is.
export const globalValue = (name: string): ts.Expression =>
  factory.createPropertyAccessExpression(factory.createIdentifier('globalThis'), identifier(name))

export const propertyName = (name: string): ts.PropertyName => factory.createStringLiteral(name)

export const unionType = (members: readonly ts.TypeNode[]): ts.TypeNode => {
  const flattened = members.flatMap((member) =>
    ts.isUnionTypeNode(member) ? member.types : [member],
  )
  const useful = uniqueTypes(flattened).filter(
    (member) => member.kind !== ts.SyntaxKind.NeverKeyword,
  )
  if (
    useful.some((member) => member.kind === ts.SyntaxKind.UnknownKeyword) ||
    useful.length === 0
  ) {
    return useful.length
      ? factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
      : factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
  }
  return useful.length === 1 ? useful[0]! : factory.createUnionTypeNode(useful)
}

export const intersectionType = (members: readonly ts.TypeNode[]): ts.TypeNode => {
  const flattened = members.flatMap((member) =>
    ts.isIntersectionTypeNode(member) ? member.types : [member],
  )
  if (flattened.some((member) => member.kind === ts.SyntaxKind.NeverKeyword)) {
    return factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
  }
  const useful = uniqueTypes(flattened).filter(
    (member) => member.kind !== ts.SyntaxKind.UnknownKeyword,
  )
  if (useful.length === 0) return factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  return useful.length === 1 ? useful[0]! : factory.createIntersectionTypeNode(useful)
}

export const nullableType = (type: ts.TypeNode, notNull: boolean): ts.TypeNode =>
  notNull ||
  (type.kind === ts.SyntaxKind.LiteralType &&
    ts.isLiteralTypeNode(type) &&
    type.literal.kind === ts.SyntaxKind.NullKeyword)
    ? type
    : unionType([type, factory.createLiteralTypeNode(factory.createNull())])

export const importDeclarations = (imports: readonly TypeImport[]): ts.ImportDeclaration[] => {
  const unique = new Map<string, TypeImport>()
  for (const value of imports) unique.set(JSON.stringify(value), value)
  return [...unique.values()]
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    .map((value) => {
      let clause: ts.ImportClause
      if ('default' in value) {
        clause = factory.createImportClause(false, identifier(value.default), undefined)
      } else if ('namespace' in value) {
        clause = factory.createImportClause(
          false,
          undefined,
          factory.createNamespaceImport(identifier(value.namespace)),
        )
      } else {
        clause = factory.createImportClause(
          false,
          undefined,
          factory.createNamedImports([
            factory.createImportSpecifier(
              false,
              value.as ? identifier(value.name) : undefined,
              identifier(value.as ?? value.name),
            ),
          ]),
        )
      }
      return factory.createImportDeclaration(
        undefined,
        clause,
        factory.createStringLiteral(value.from),
        undefined,
      )
    })
}

const uniqueTypes = (members: readonly ts.TypeNode[]): ts.TypeNode[] => {
  const unique = new Map<string, ts.TypeNode>()
  for (const member of members) unique.set(printNode(member), member)
  return [...unique.values()]
}

// The names a node mentions as values or types, leaving out the names of members and properties.
const mentionedNames = (node: ts.Node, found: (name: string) => void): void => {
  if (ts.isIdentifier(node)) return found(node.text)
  // Names exported from another module are that module's.
  if (ts.isExportDeclaration(node) && node.moduleSpecifier) return
  if (ts.isPropertyAccessExpression(node)) return mentionedNames(node.expression, found)
  if (ts.isQualifiedName(node)) return mentionedNames(node.left, found)
  const name =
    ts.isPropertyAssignment(node) ||
    ts.isPropertySignature(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
      ? node.name
      : undefined
  ts.forEachChild(node, (child) => {
    if (child !== name || ts.isComputedPropertyName(child)) mentionedNames(child, found)
  })
}

const exported = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement) &&
  (ts.getModifiers(statement) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
  )

// The names a statement declares that the module alone uses, or none where it declares something
// else or exports what it declares.
const privateNames = (statement: ts.Statement): string[] => {
  if (exported(statement)) return []
  if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)) &&
    statement.name
  )
    return [statement.name.text]
  if (
    ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.every((declaration) => ts.isIdentifier(declaration.name))
  )
    return statement.declarationList.declarations.map(
      (declaration) => (declaration.name as ts.Identifier).text,
    )
  return []
}

// A module's statements without the private declarations and imported names nothing it exports or
// runs reaches, nor the names its importers use, so a module assembled from shared parts declares
// only what it uses.
const usedStatements = (
  statements: readonly ts.Statement[],
  imported: ReadonlySet<string> = new Set(),
): ts.Statement[] => {
  const declaring = new Map<string, ts.Statement[]>()
  for (const statement of statements)
    for (const name of privateNames(statement))
      declaring.set(name, [...(declaring.get(name) ?? []), statement])
  const mentioned = new Set<string>()
  const kept = new Set<ts.Statement>()
  const pending: ts.Statement[] = []
  const keep = (statement: ts.Statement): void => {
    if (kept.has(statement)) return
    kept.add(statement)
    pending.push(statement)
  }
  for (const statement of statements)
    if (
      !ts.isImportDeclaration(statement) &&
      (privateNames(statement).length === 0 ||
        privateNames(statement).some((name) => imported.has(name)))
    )
      keep(statement)
  while (pending.length)
    mentionedNames(pending.pop()!, (name) => {
      mentioned.add(name)
      for (const statement of declaring.get(name) ?? []) keep(statement)
    })
  return statements.flatMap((statement): ts.Statement[] => {
    if (!ts.isImportDeclaration(statement)) return kept.has(statement) ? [statement] : []
    const clause = statement.importClause
    if (!clause) return [statement]
    const name = clause.name && mentioned.has(clause.name.text) ? clause.name : undefined
    const bindings = clause.namedBindings
    const used = !bindings
      ? undefined
      : ts.isNamespaceImport(bindings)
        ? mentioned.has(bindings.name.text)
          ? bindings
          : undefined
        : bindings.elements.some((element) => mentioned.has(element.name.text))
          ? factory.updateNamedImports(
              bindings,
              bindings.elements.filter((element) => mentioned.has(element.name.text)),
            )
          : undefined
    if (!name && !used) return []
    return [
      factory.updateImportDeclaration(
        statement,
        statement.modifiers,
        factory.updateImportClause(clause, clause.isTypeOnly, name, used),
        statement.moduleSpecifier,
        statement.attributes,
      ),
    ]
  })
}

// A generated module, as `printFile` prints it, declaring only what it uses.
export const printUsedFile = (statements: readonly ts.Statement[]): string =>
  printFile(usedStatements(statements))

// A statement with or without the export modifier.
const exportedAs = (statement: ts.Statement, exporting: boolean): ts.Statement => {
  if (!ts.canHaveModifiers(statement) || exported(statement) === exporting) return statement
  const others = (ts.getModifiers(statement) ?? []).filter(
    (modifier) => modifier.kind !== ts.SyntaxKind.ExportKeyword,
  )
  return factory.replaceModifiers(
    statement as ts.Statement & ts.HasModifiers,
    exporting ? [exportModifier, ...others] : others,
  )
}

// A module of shared parts that other modules import as a namespace: what they name of it, and
// what that reaches. It exports the names they use and every type it keeps, which the signatures
// of what it exports may name; nothing else of the parts is exported or kept. A name the importers
// use that no part declares is a generator defect.
export const printSharedFile = (
  statements: readonly ts.Statement[],
  imported: ReadonlySet<string>,
): string => {
  const declared = new Set(statements.flatMap((statement) => declaredNames(statement)))
  const missing = [...imported].filter((name) => !declared.has(name))
  if (missing.length)
    throw new Error(`A shared module declares no ${missing.sort().join(', ')} its importers use`)
  return printFile(
    usedStatements(
      statements.map((statement) => exportedAs(statement, false)),
      imported,
    ).map((statement) =>
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      declaredNames(statement).some((name) => imported.has(name))
        ? exportedAs(statement, true)
        : statement,
    ),
  )
}

// The names a declaration declares, exported or not.
const declaredNames = (statement: ts.Statement): string[] =>
  ts.isImportDeclaration(statement) ? [] : privateNames(exportedAs(statement, false))

// The statements a module keeps of shared parts it inlines: none of them is exported, so only what
// the module uses of them is kept.
export const inlinedStatements = (statements: readonly ts.Statement[]): ts.Statement[] =>
  statements.map((statement) => exportedAs(statement, false))

// The names a printed module reaches through one of its namespace imports.
export const namespaceMembers = (source: string, namespace: string): string[] => {
  const names = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === namespace
    )
      names.add(node.name.text)
    else if (ts.isQualifiedName(node) && ts.isIdentifier(node.left) && node.left.text === namespace)
      names.add(node.right.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('module.ts', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS))
  return [...names].sort()
}

// A module's statements naming each of the given names through a namespace, where another module
// declares them once: a value as a member of the namespace, a type as a name qualified by it. A
// name the statements declare at the top level keeps its declaration, which is the module's own,
// and nothing of the module names it; a name they bind within a declaration would hide the shared
// one, which is a generator defect.
export const qualifiedThrough = (
  statements: readonly ts.Statement[],
  names: ReadonlySet<string>,
  // The namespace, or the namespace of each name where several hold them.
  through: string | ((name: string) => string),
): ts.Statement[] => {
  const namespace = (name: string): string =>
    typeof through === 'string' ? through : through(name)
  const shadow = (node: ts.Node, topLevel: boolean): void => {
    const name =
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isTypeParameterDeclaration(node)
        ? node.name
        : undefined
    if (name && ts.isIdentifier(name) && names.has(name.text) && !topLevel)
      throw new Error(
        `A generated module binds ${name.text}, which it names through ${namespace(name.text)}`,
      )
    // A top-level variable statement declares top-level names.
    const passes = topLevel && (ts.isVariableStatement(node) || ts.isVariableDeclarationList(node))
    ts.forEachChild(node, (child) => shadow(child, passes))
  }
  const member = (name: ts.Identifier) =>
    factory.createPropertyAccessExpression(
      factory.createIdentifier(namespace(name.text)),
      name.text,
    )
  let context!: ts.TransformationContext
  const visit = (node: ts.Node): ts.Node => {
    if (ts.isIdentifier(node)) return names.has(node.text) ? member(node) : node
    if (ts.isPropertyAccessExpression(node))
      return factory.updatePropertyAccessExpression(
        node,
        ts.visitNode(node.expression, visit, ts.isExpression),
        node.name,
      )
    if (ts.isQualifiedName(node))
      return factory.updateQualifiedName(
        node,
        ts.visitNode(node.left, visit, ts.isEntityName),
        node.right,
      )
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
      return factory.updateTypeReferenceNode(
        node,
        names.has(node.typeName.text)
          ? factory.createQualifiedName(
              factory.createIdentifier(namespace(node.typeName.text)),
              node.typeName.text,
            )
          : node.typeName,
        node.typeArguments && ts.visitNodes(node.typeArguments, visit, ts.isTypeNode),
      )
    if (ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName))
      return names.has(node.exprName.text)
        ? factory.updateTypeQueryNode(
            node,
            factory.createQualifiedName(
              factory.createIdentifier(namespace(node.exprName.text)),
              node.exprName.text,
            ),
            node.typeArguments,
          )
        : node
    if (ts.isShorthandPropertyAssignment(node) && names.has(node.name.text))
      return factory.createPropertyAssignment(node.name.text, member(node.name))
    // Names of properties, labels and declarations are not references.
    if (
      ts.isPropertyAssignment(node) ||
      ts.isPropertySignature(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isEnumMember(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isTypeParameterDeclaration(node) ||
      ts.isLabeledStatement(node) ||
      ts.isBreakOrContinueStatement(node) ||
      ts.isTypePredicateNode(node)
    ) {
      const name = (node as { readonly name?: ts.Node }).name
      const label =
        ts.isLabeledStatement(node) || ts.isBreakOrContinueStatement(node) ? node.label : undefined
      const parameterName = ts.isTypePredicateNode(node)
        ? node.parameterName
        : ts.isBindingElement(node)
          ? node.propertyName
          : undefined
      return ts.visitEachChild(
        node,
        (child) =>
          child === label ||
          child === parameterName ||
          (child === name && !ts.isComputedPropertyName(child))
            ? child
            : visit(child),
        context,
      )
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node
    return ts.visitEachChild(node, visit, context)
  }
  for (const statement of statements) shadow(statement, true)
  const result = ts.transform(
    [...statements],
    [
      (transformation) => {
        context = transformation
        return (statement) => visit(statement) as ts.Statement
      },
    ],
  )
  const transformed = [...result.transformed]
  result.dispose()
  return transformed
}
