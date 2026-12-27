import ts from 'typescript'
import type {
  CheckCaseLiteralKind,
  CheckColumnCase,
  CheckLiterals,
  OutputCheckCases,
} from '../../query/check-cases.js'
import { factory, propertyName, unionType } from './ast.js'
import { labelsUnion, type LabelsType } from './enum-types.js'

// CHECK-derived narrowing of row types: a column whose CHECKs admit only some
// literals takes their union, and CHECKs that tie columns together add one
// local union per group, intersected with the flat row type the way presence
// groups are, so testing a discriminant narrows its own group only.

/** A column's type, and for an enum's labels the type of all of them. */
export interface CheckNarrowedType {
  readonly type: ts.TypeNode
  readonly labels?: LabelsType
  /** The values of a domain that holds one of a list, which its type has already. */
  readonly values?: readonly string[]
}

// The runtime's integer types a CHECK's integer literals narrow (`_PgsidPg.Int4`), by the kind of
// literal that stands for their values.
const integerTypes: Readonly<Record<string, CheckCaseLiteralKind>> = {
  Int2: 'number',
  Int4: 'number',
  Int8: 'bigint',
}
const integerType = (type: ts.TypeNode): CheckCaseLiteralKind | undefined =>
  ts.isTypeReferenceNode(type) &&
  ts.isQualifiedName(type.typeName) &&
  ts.isIdentifier(type.typeName.left) &&
  type.typeName.left.text === '_PgsidPg'
    ? integerTypes[type.typeName.right.text]
    : undefined

/** The runtime's type of a domain's values, over the type of its base's and its name. */
export const typescriptDomainClass = 'Domain'

const isDomainType = (type: ts.TypeNode): type is ts.TypeReferenceNode =>
  ts.isTypeReferenceNode(type) &&
  ts.isQualifiedName(type.typeName) &&
  ts.isIdentifier(type.typeName.left) &&
  type.typeName.left.text === '_PgsidPg' &&
  type.typeName.right.text === typescriptDomainClass

/**
 * Whether literals of `kind` may stand for values of `type`: only the plain
 * representation a CHECK's literal compares with, or the runtime's integer type
 * the literals then brand, never another mapped type.
 */
const narrowable = (type: ts.TypeNode, kind: CheckCaseLiteralKind): boolean => {
  switch (kind) {
    case 'string':
      return (
        type.kind === ts.SyntaxKind.StringKeyword ||
        // A domain's name.
        (ts.isTypeReferenceNode(type) && !isDomainType(type)) ||
        ts.isImportTypeNode(type)
      )
    case 'number':
      return type.kind === ts.SyntaxKind.NumberKeyword || integerType(type) === 'number'
    case 'bigint':
      return type.kind === ts.SyntaxKind.BigIntKeyword || integerType(type) === 'bigint'
    case 'boolean':
      return type.kind === ts.SyntaxKind.BooleanKeyword
  }
}

export const literalType = (kind: CheckCaseLiteralKind, value: string): ts.TypeNode => {
  const negative = value.startsWith('-')
  const magnitude = negative ? value.slice(1) : value
  const signed = (literal: ts.LiteralExpression): ts.TypeNode =>
    factory.createLiteralTypeNode(
      negative
        ? factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal)
        : (literal as ts.NumericLiteral),
    )
  switch (kind) {
    case 'string':
      return factory.createLiteralTypeNode(factory.createStringLiteral(value))
    case 'boolean':
      return factory.createLiteralTypeNode(
        value === 'true' ? factory.createTrue() : factory.createFalse(),
      )
    case 'number':
      return signed(factory.createNumericLiteral(magnitude))
    case 'bigint':
      return signed(factory.createBigIntLiteral(`${magnitude}n`))
  }
}

/** A column's type narrowed to the literals its CHECKs admit, or the type itself. */
export function checkLiteralType(
  { type, labels, values }: CheckNarrowedType,
  literals: CheckLiterals | null | undefined,
): ts.TypeNode {
  if (!literals || values?.every((value) => literals.values.includes(value))) return type
  // A domain's type is narrowed beneath its mark.
  if (isDomainType(type)) {
    const [base, name] = type.typeArguments!
    return factory.updateTypeReferenceNode(
      type,
      type.typeName,
      factory.createNodeArray([
        checkLiteralType({ type: base!, ...(labels ? { labels } : {}) }, literals),
        name!,
      ]),
    )
  }
  if (labels) return labelsUnion(labels, literals.values)
  const union = unionType(literals.values.map((value) => literalType(literals.kind, value)))
  if (values) return factory.createIntersectionTypeNode([type, parenthesized(union)])
  // The texts or numbers the type is narrowed to already, of which these are some.
  if (literals.kind === 'string' && (ts.isUnionTypeNode(type) || ts.isLiteralTypeNode(type)))
    return union
  const [listed, integer] = ts.isIntersectionTypeNode(type) ? type.types : []
  if (
    listed &&
    integer &&
    (ts.isParenthesizedTypeNode(listed) || ts.isLiteralTypeNode(listed)) &&
    narrowable(integer, literals.kind)
  )
    return factory.updateIntersectionTypeNode(
      type as ts.IntersectionTypeNode,
      factory.createNodeArray([parenthesized(union), integer]),
    )
  if (!narrowable(type, literals.kind)) return type
  return literalUnion(type, literals.kind, literals.values)
}

// The literals' union; over the runtime's integer type, intersected with it, so that a narrowed
// value stays that type: `(1 | 2) & _PgsidPg.Int4`.
const literalUnion = (
  type: ts.TypeNode,
  kind: CheckCaseLiteralKind,
  values: readonly string[],
): ts.TypeNode => {
  const union = unionType(values.map((value) => literalType(kind, value)))
  return integerType(type)
    ? factory.createIntersectionTypeNode([parenthesized(union), type])
    : union
}

const parenthesized = (type: ts.TypeNode): ts.TypeNode =>
  ts.isUnionTypeNode(type) ? factory.createParenthesizedType(type) : type

const caseType = (
  type: CheckNarrowedType,
  kind: CheckCaseLiteralKind | null,
  item: CheckColumnCase,
): ts.TypeNode =>
  unionType([
    ...(item.values?.length === 0
      ? []
      : [
          item.values && (kind || type.labels)
            ? checkLiteralType(type, { kind: kind ?? 'string', values: item.values })
            : type.type,
        ]),
    ...(item.null ? [factory.createLiteralTypeNode(factory.createNull())] : []),
  ])

// TypeScript distributes an intersection of unions into the union of its combinations, and refuses
// one of a hundred thousand; the time and the memory it takes grow with them well before.
const maximumCombinations = 32_768

/**
 * The groups whose unions one row type may intersect, beside unions of `others` combinations. The
 * widest are left out first, until the rest is within what TypeScript takes, and reported.
 */
export function intersectableGroups(
  typeName: string,
  names: readonly string[],
  groups: OutputCheckCases['groups'],
  others: number,
  report: (message: string) => void,
): OutputCheckCases['groups'] {
  let kept = [...groups]
  for (;;) {
    const combinations = kept.reduce((product, group) => product * group.cases.length, others)
    if (combinations <= maximumCombinations || kept.length === 0) return kept
    const widest = kept.reduce((left, right) =>
      right.cases.length > left.cases.length ? right : left,
    )
    kept = kept.filter((group) => group !== widest)
    const columns = widest.columns.map((index) => names[index]!).join(', ')
    report(
      `The unions of ${typeName} have more combinations than TypeScript takes. It leaves out the one over ${columns}, each of which has its own nullability alone.`,
    )
  }
}

/**
 * One union per CHECK case group over the named columns, each member an
 * object of the group's columns; `types` are the columns' non-NULL types.
 */
export function checkCaseRefinements(
  names: readonly string[],
  types: readonly CheckNarrowedType[],
  groups: OutputCheckCases['groups'],
  // Whether a member may leave the column out, as an insert may.
  optional: (index: number, item: CheckColumnCase) => boolean = () => false,
): ts.TypeNode[] {
  return groups.map((group) =>
    unionType(
      group.cases.map((member) =>
        factory.createTypeLiteralNode(
          group.columns.map((index, position) =>
            factory.createPropertySignature(
              undefined,
              propertyName(names[index]!),
              optional(index, member[position]!)
                ? factory.createToken(ts.SyntaxKind.QuestionToken)
                : undefined,
              caseType(types[index]!, group.kinds[position]!, member[position]!),
            ),
          ),
        ),
      ),
    ),
  )
}
