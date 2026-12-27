import ts from 'typescript'
import type { EnumInfo as CatalogEnum } from '../../catalog/types.js'
import { exportModifier, factory, globalType, unionType } from './ast.js'

// The type of an enum, and of a domain that holds one of a list of texts or labels, is an ambient TypeScript enum, which no code is emitted for: its members are unit types, by
// which a union of rows narrows, and no string is one of them.

/** What the type of an enum is declared of: an enum, or a domain and the values it holds. */
export type EnumInfo = Pick<CatalogEnum, 'schema' | 'name' | 'values'>

/** The enums a module declares the types of itself, by the names it declares them under. */
export type DeclaredEnums = Map<string, EnumInfo>

const isIdentifier = (text: string): boolean => /^[$A-Z_a-z][$\w]*$/u.test(text)

// Whether a character is a letter or a digit that every language version reads in an identifier.
const plain = (character: string): boolean =>
  character.length === 1 &&
  /^[\p{L}\p{N}]$/u.test(character) &&
  ts.isIdentifierPart(character.charCodeAt(0), ts.ScriptTarget.ES5) &&
  ts.isIdentifierPart(character.charCodeAt(0), ts.ScriptTarget.ES2022)

// A character an identifier may not hold, or not begin with, is written as its code point between two `$`.
const identifierText = (text: string, begins: boolean): string =>
  [...text]
    .map((character, index) =>
      character === '_' ||
      (plain(character) &&
        !(
          begins &&
          index === 0 &&
          !ts.isIdentifierStart(character.charCodeAt(0), ts.ScriptTarget.ES5)
        ))
        ? character
        : `$${character.codePointAt(0)!.toString(16)}$`,
    )
    .join('')

/**
 * The name an enum is declared under, in every module that declares it: two declarations are one type to the
 * compiler where their names and members agree, so the name has the schema and no two types have one. The first
 * underscore ends the schema, or `$_` where the schema has an underscore of its own.
 */
export const typescriptEnumName = ({ schema, name }: Pick<EnumInfo, 'schema' | 'name'>): string =>
  identifierText(schema, true) + (schema.includes('_') ? '$_' : '_') + identifierText(name, false)

// Whether a text is one a number prints as, which no member of an enum may be named.
const numeric = (text: string): boolean => String(Number(text)) === text

// The members' names: each its label, but for one a number prints as, which takes underscores until none has it.
const memberNames = (labels: readonly string[]): string[] => {
  const taken = new Set(labels)
  return labels.map((label) => {
    if (!numeric(label)) return label
    let name = `_${label}`
    while (taken.has(name)) name = `_${name}`
    taken.add(name)
    return name
  })
}

/** The declaration of an enum's type and its export under a name, or `never` for one without labels. */
export const enumDeclaration = (item: EnumInfo, exportedAs: string): ts.Statement[] => {
  if (!item.values.length)
    return [
      factory.createTypeAliasDeclaration(
        [exportModifier],
        exportedAs,
        undefined,
        factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
      ),
    ]
  const name = typescriptEnumName(item)
  const members = memberNames(item.values)
  return [
    factory.createEnumDeclaration(
      [factory.createModifier(ts.SyntaxKind.DeclareKeyword)],
      name,
      item.values.map((label, index) => {
        const member = members[index]!
        return factory.createEnumMember(
          isIdentifier(member) ? member : factory.createStringLiteral(member),
          factory.createStringLiteral(label),
        )
      }),
    ),
    // Exported as a type alone, since there is no value of the name.
    factory.createExportDeclaration(
      undefined,
      true,
      factory.createNamedExports([factory.createExportSpecifier(false, name, exportedAs)]),
    ),
  ]
}

/**
 * The declarations of the enums a module without a schema's names. Each is exported, so that the declarations of a
 * program that uses the module can name it, and under a name of the module's own, so that one module can export
 * all of several.
 */
export const enumDeclarations = (enums: DeclaredEnums, module: string): ts.Statement[] =>
  [...enums]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .flatMap(([name, item]) => enumDeclaration(item, `${module}_${name}`))

/** The type of an enum in a module that declares it itself. */
export const declaredEnumType = (item: EnumInfo, enums: DeclaredEnums): ts.TypeNode => {
  if (!item.values.length) return factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
  const name = typescriptEnumName(item)
  enums.set(name, item)
  return factory.createTypeReferenceNode(name)
}

/** The labels of an enum, or of a domain over one, as a type of which that of some of them is made. */
export interface LabelsType {
  readonly type: ts.TypeNode
  /** Whether the type is an enum's own, of which a label's type is a member. */
  readonly members: boolean
  readonly values: readonly string[]
}

// `Level.low`, where the label is an identifier and so its member's name.
const memberType = (type: ts.TypeNode, label: string): ts.TypeNode | undefined => {
  if (!isIdentifier(label) || numeric(label)) return undefined
  if (ts.isTypeReferenceNode(type))
    return factory.createTypeReferenceNode(factory.createQualifiedName(type.typeName, label))
  if (ts.isImportTypeNode(type) && type.qualifier)
    return factory.createImportTypeNode(
      type.argument,
      type.attributes,
      factory.createQualifiedName(type.qualifier, label),
      undefined,
      type.isTypeOf,
    )
  return undefined
}

/** The type of some of the labels. */
export const labelsUnion = (
  { type, members, values }: LabelsType,
  given: readonly string[],
): ts.TypeNode => {
  if (values.every((label) => given.includes(label))) return type
  const labels = given.filter((label) => values.includes(label))
  const named = labels.map((label) => (members ? memberType(type, label) : undefined))
  const others = labels.filter((_, index) => !named[index])
  return unionType([
    ...named.filter((member) => member !== undefined),
    ...(others.length
      ? [
          globalType('Extract', [
            type,
            unionType(
              others.map((label) =>
                factory.createLiteralTypeNode(factory.createStringLiteral(label)),
              ),
            ),
          ]),
        ]
      : []),
  ])
}
