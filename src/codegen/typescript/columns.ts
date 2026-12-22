import ts from 'typescript'
import type { CatalogSnapshot, ColumnInfo } from '../../catalog/types.js'
import { columnCollation, type ColumnCollation } from '../shared/column-collations.js'
import { exportModifier, factory, importDeclarations, printFile, propertyName } from './ast.js'
import { typescriptCollationModule } from './runtime-package.js'
import { typeName } from './type-mapping.js'

// Words no module may declare a constant as.
const reserved = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum ' +
    'eval export extends false finally for function if implements import in instanceof interface ' +
    'let new null package private protected public return static super switch this throw true try ' +
    'typeof undefined var void while with yield'
  ).split(' '),
)

/** The constant of a relation's columns: its type's name, in lower case at the start. */
const columnsName = (relation: string): string => {
  const type = typeName(relation)
  const name = type[0]!.toLowerCase() + type.slice(1)
  return reserved.has(name) ? `${name}_` : name
}

// The runtime's collations, imported under a name no relation's constant takes.
const collations = '_collation'

const collationValue = (collation: ColumnCollation): ts.Expression => {
  const module = factory.createIdentifier(collations)
  if (typeof collation === 'string')
    return factory.createPropertyAccessExpression(module, collation.toLowerCase())
  const boolean = (value: boolean) => (value ? factory.createTrue() : factory.createFalse())
  return factory.createCallExpression(module, undefined, [
    factory.createObjectLiteralExpression([
      factory.createPropertyAssignment('name', factory.createStringLiteral(collation.name)),
      factory.createPropertyAssignment('isDefault', boolean(false)),
      factory.createPropertyAssignment('deterministic', boolean(collation.deterministic)),
    ]),
  ])
}

/**
 * A schema's module of what its relations' columns are beside their types: a constant of each
 * relation that has a text column, with that column's collation. Each is the result of a call
 * marked pure, so that a bundler drops the ones a program does not name.
 */
export function renderTypescriptColumns(
  relations: readonly { name: string; columns: readonly ColumnInfo[] }[],
  catalog: CatalogSnapshot,
): string {
  const declarations = relations.flatMap((relation) => {
    const columns = relation.columns.flatMap((column) => {
      const collation = columnCollation(column, catalog)
      return collation ? [{ name: column.name, collation }] : []
    })
    if (columns.length === 0) return []
    const members = columns.map(({ name, collation }) =>
      factory.createPropertyAssignment(
        // Written plainly, this name would give the object a prototype.
        name === '__proto__'
          ? factory.createComputedPropertyName(factory.createStringLiteral(name))
          : propertyName(name),
        factory.createObjectLiteralExpression([
          factory.createPropertyAssignment('collation', collationValue(collation)),
        ]),
      ),
    )
    const made = factory.createCallExpression(
      factory.createParenthesizedExpression(
        factory.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          undefined,
          factory.createAsExpression(
            factory.createParenthesizedExpression(
              factory.createObjectLiteralExpression(members, true),
            ),
            factory.createTypeReferenceNode('const'),
          ),
        ),
      ),
      undefined,
      [],
    )
    return [
      factory.createVariableStatement(
        [exportModifier],
        factory.createVariableDeclarationList(
          [
            factory.createVariableDeclaration(
              columnsName(relation.name),
              undefined,
              undefined,
              ts.addSyntheticLeadingComment(
                made,
                ts.SyntaxKind.MultiLineCommentTrivia,
                ' @__PURE__ ',
              ),
            ),
          ],
          ts.NodeFlags.Const,
        ),
      ),
    ]
  })
  return declarations.length
    ? printFile([
        ...importDeclarations([
          { from: typescriptCollationModule, name: 'collation', as: collations },
        ]),
        ...declarations,
      ])
    : ''
}
