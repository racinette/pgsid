import ts from 'typescript'
import type { CheckLiterals } from '../../query/check-cases.js'
import { exportModifier, factory, globalType, identifier } from './ast.js'
import { encodeExpression } from './query.js'
import type { TypescriptCodec } from './sql/codecs.js'
import { labelSchema, literalSchema, method, nativeSchema, z } from './zod.js'

// zod v4 schemas of a query's parameters and rows. A field takes exactly the values the query's
// codec sends: a value of a list of literals, a boolean or text without a lone surrogate natively
// where the field's type is that plain type, and every other shape, a native number's brand and a
// parameter's typed value included, through the codec's own encoder, typed as the field of the
// generated parameters or row.

export interface QueryZodField {
  // The parameter's or column's key: a name, or a position in a parameter list.
  key: string | number
  codec: TypescriptCodec
  base: ts.TypeNode
  notNull: boolean
  alwaysNull?: boolean
  // A parameter that also takes the typed value of its native type, which no plain schema reads.
  typed?: boolean
  literals?: CheckLiterals | null | undefined
}

const native: Readonly<Record<string, { codec: string; kind: ts.SyntaxKind; schema: string }>> = {
  Bool: { codec: 'Bool', kind: ts.SyntaxKind.BooleanKeyword, schema: 'boolean' },
  Text: { codec: 'Text', kind: ts.SyntaxKind.StringKeyword, schema: 'string' },
}

// Whether a type is a union of literals alone, whose values are the plain ones.
const plainLiterals = (type: ts.TypeNode): boolean =>
  ts.isUnionTypeNode(type) ? type.types.every(plainLiterals) : ts.isLiteralTypeNode(type)

/** The schema of one parameter list or row. */
export function queryZodSchema(
  name: string,
  typeName: string,
  fields: readonly QueryZodField[],
  tuple: boolean,
): { statement: ts.Statement } {
  const field = (item: QueryZodField): ts.Expression => {
    if (item.alwaysNull) return z('null')
    let schema: ts.Expression
    const plain = item.codec.kind === 'scalar' ? native[item.codec.name as string] : undefined
    const fieldType = globalType('NonNullable', [
      factory.createIndexedAccessTypeNode(
        factory.createTypeReferenceNode(typeName),
        factory.createLiteralTypeNode(
          typeof item.key === 'number'
            ? factory.createNumericLiteral(item.key)
            : factory.createStringLiteral(item.key),
        ),
      ),
    ])
    if (item.literals && !plainLiterals(item.base)) schema = labelSchema(item.literals, fieldType)
    else if (item.literals) schema = literalSchema(item.literals)
    else if (plain && !item.typed && item.base.kind === plain.kind)
      schema = nativeSchema(plain.schema)
    else {
      const value = identifier('value')
      schema = factory.createCallExpression(
        factory.createPropertyAccessExpression(identifier('z'), 'custom'),
        [fieldType],
        [
          factory.createArrowFunction(
            undefined,
            undefined,
            [factory.createParameterDeclaration(undefined, undefined, value)],
            undefined,
            undefined,
            factory.createLogicalAnd(
              factory.createLogicalAnd(
                factory.createStrictInequality(value, factory.createNull()),
                factory.createStrictInequality(value, identifier('undefined')),
              ),
              factory.createCallExpression(identifier('pgsidAccepts'), undefined, [
                factory.createArrowFunction(
                  undefined,
                  undefined,
                  [],
                  undefined,
                  undefined,
                  encodeExpression(
                    item.codec,
                    value,
                    factory.createStringLiteral(String(item.key)),
                  ),
                ),
              ]),
            ),
          ),
          factory.createObjectLiteralExpression([
            factory.createPropertyAssignment(
              'error',
              factory.createStringLiteral(`Expected a value for ${item.key}`),
            ),
          ]),
        ],
      )
    }
    return item.notNull ? schema : method(schema, 'nullable')
  }
  // A parameter list is a readonly tuple, as the generated parameter type is.
  const schema = tuple
    ? method(z('tuple', [factory.createArrayLiteralExpression(fields.map(field))]), 'readonly')
    : z('object', [
        factory.createObjectLiteralExpression(
          fields.map((item) =>
            factory.createPropertyAssignment(
              factory.createStringLiteral(String(item.key)),
              field(item),
            ),
          ),
          true,
        ),
      ])
  return {
    statement: factory.createVariableStatement(
      [exportModifier],
      factory.createVariableDeclarationList(
        [factory.createVariableDeclaration(name, undefined, undefined, schema)],
        ts.NodeFlags.Const,
      ),
    ),
  }
}
