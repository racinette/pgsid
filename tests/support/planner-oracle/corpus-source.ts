import { readFileSync } from 'node:fs'
import ts from 'typescript'

export type CorpusEntry = {
  readonly group: string
  readonly sql: string
  readonly params?: readonly unknown[]
  readonly generic?: boolean
  readonly raises?: { readonly while: 'planning' | 'executing'; readonly code: string }
}

// The oracle corpus as its test file writes it, read from that file's syntax tree so the corpus
// keeps one home: the statements of every group, and the setup they run against.
export function readOracleCorpus(path: string): {
  readonly setup: string
  readonly entries: readonly CorpusEntry[]
} {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const initializers = new Map<string, ts.Expression>()
  ts.forEachChild(source, (node) => {
    if (!ts.isVariableStatement(node)) return
    for (const declaration of node.declarationList.declarations)
      if (ts.isIdentifier(declaration.name) && declaration.initializer)
        initializers.set(declaration.name.text, declaration.initializer)
  })
  const setup = initializers.get('setup')
  const corpus = initializers.get('corpus')
  if (!setup || !corpus || !ts.isObjectLiteralExpression(corpus))
    throw new Error('the corpus file has no setup string and corpus object')
  const entries: CorpusEntry[] = []
  for (const group of corpus.properties) {
    if (!ts.isPropertyAssignment(group) || !ts.isArrayLiteralExpression(group.initializer))
      throw new Error('a corpus group is not an array')
    for (const element of group.initializer.elements)
      entries.push({
        group: propertyName(group.name),
        ...(literal(element) as Omit<CorpusEntry, 'group'>),
      })
  }
  return { setup: literal(setup) as string, entries }
}

function propertyName(name: ts.PropertyName): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text
  throw new Error('a computed property name')
}

function literal(node: ts.Expression): unknown {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node.kind === ts.SyntaxKind.NullKeyword) return null
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
    return -(literal(node.operand) as number)
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal)
  if (ts.isObjectLiteralExpression(node))
    return Object.fromEntries(
      node.properties.map((property) => {
        if (!ts.isPropertyAssignment(property))
          throw new Error('a corpus entry property is not plain')
        return [propertyName(property.name), literal(property.initializer)]
      }),
    )
  throw new Error(`a corpus value of kind ${ts.SyntaxKind[node.kind]}`)
}
