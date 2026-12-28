import ts from 'typescript'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { catalogComposites, type CatalogComposite } from '../shared/catalog-composites.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { domainCollation, type ColumnCollation } from '../shared/column-collations.js'
import {
  domainConstructor,
  domainModifier,
  domainPlanningMayFail,
  type RenderedDomainChecks,
} from '../shared/domain-constructors.js'
import { declaredExternalTypes, externalType, parsesHere } from '../shared/external-types.js'
import { printedTypeName, rangeSupport, type RangeSupport } from '../shared/range-support.js'
import {
  builtinTypeName,
  domainChain,
  fieldChecking,
  parsingReadsSettings,
  typeModifiers,
  typeOperators,
  type TypeOperators,
  type TypeRules,
} from '../shared/type-operators.js'
import {
  domainSet,
  setChecks,
  type LiteralKind,
  type ListRefusals,
  type LiteralSet,
  type RefusingCheck,
} from '../shared/literal-sets.js'
import { exportModifier, factory, printFile, unionType } from './ast.js'
import { literalType } from './check-case-types.js'
import { labelsUnion } from './enum-types.js'
import { typescriptValuesModule } from './runtime-package.js'
import { typescriptDomainBase } from './sql/codecs.js'
import {
  resolveTypescriptPgType,
  textSet,
  typescriptCompositeType,
  typeName,
  type TypescriptTypeContext,
} from './type-mapping.js'

// A schema's module of element types: a constant of each of its enums, domains, composites and ranges,
// which a program makes an array of that type with, the constants, the parser and the order of each of its
// enums, the constructor of each of its domains, or the constants and the reader of one that is a list of values, the alias of
// each type pgsid knows nothing of, and the alias, the constructor, the parser and the operations of each of its composite types, range
// types and multirange types. The row types of its
// relations have a module of their own, as a relation's rows have a type of the same name.

type Given = 'number' | 'bigint' | 'string'
interface ElementTypeUse {
  readonly operators: TypeOperators
  // What an array's constructor takes for an element where it is not the element itself.
  readonly given?: Given | undefined
  readonly value: ts.Expression
}

// The built-in types each module of the package has a constant of.
const builtinModules: Readonly<Record<string, string>> = {
  aclitem: 'aclitem',
  bits: 'bit varbit',
  boolean: 'bool',
  bytes: 'bytea',
  date: 'date',
  floats: 'float4 float8',
  geometry: 'point line lseg box path polygon circle',
  identifiers: 'oid xid cid xid8',
  integers: 'int2 int4 int8',
  interval: 'interval',
  json: 'json jsonb',
  jsonpath: 'jsonpath',
  macaddr: 'macaddr macaddr8',
  money: 'money',
  network: 'cidr inet',
  numeric: 'numeric',
  'oid-aliases':
    'regclass regcollation regconfig regdictionary regnamespace regoper regoperator regproc ' +
    'regprocedure regrole regtype',
  system: 'char pg_lsn tid refcursor pg_snapshot txid_snapshot int2vector oidvector',
  text: 'bpchar name text varchar',
  'text-search': 'tsvector tsquery',
  time: 'time',
  timestamp: 'timestamp',
  timestamptz: 'timestamptz',
  timetz: 'timetz',
  uuid: 'uuid',
  xml: 'xml',
  'integer-ranges': 'int4range int4multirange int8range int8multirange',
  'numeric-ranges': 'numrange nummultirange',
  'date-ranges': 'daterange datemultirange',
  'timestamp-ranges': 'tsrange tsmultirange',
  'timestamptz-ranges': 'tstzrange tstzmultirange',
}
const givenTypes: Readonly<Record<string, Given>> = {
  float4: 'number',
  oid: 'number',
  xid: 'number',
  cid: 'number',
  xid8: 'bigint',
  int2: 'number',
  int4: 'number',
  int8: 'bigint',
  bpchar: 'string',
  name: 'string',
  text: 'string',
  varchar: 'string',
}
const moduleOfBuiltin = new Map(
  Object.entries(builtinModules).flatMap(([module, names]) =>
    names.split(' ').map((name) => [name, module] as const),
  ),
)

// The constant of a type, by the name of the type.
const elementTypeName = (type: string): string => {
  const name = typeName(type)
  return `${name[0]!.toLowerCase()}${name.slice(1)}Type`
}

// The words a program names no constant by.
const reserved = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum eval export ' +
    'extends false finally for function if implements import in instanceof interface let new null package ' +
    'private protected public return static super switch this throw true try typeof undefined var void while ' +
    'with yield'
  ).split(' '),
)

/** The names of what a type's module declares of it. An enum's constructor is the object of its labels. */
export interface ElementTypeNames {
  readonly constant: string
  readonly alias?: string
  readonly make?: string
  readonly empty?: string
  readonly parse?: string
  readonly equals?: string
  readonly compare?: string
  readonly key?: string
  readonly isIdentical?: string
  readonly print?: string
}

/** A column that holds one of the values its table's CHECKs admit, and the name of its reader. */
export interface ColumnValues {
  readonly table: string
  readonly column: string
  readonly type: string
  readonly set: LiteralSet
  /** The type of the column's values. */
  readonly value: ts.TypeNode
  readonly parse: string
}

/** The name a schema's index has the module of its relations' row types under. */
export const rowTypesName = 'rowTypes'

const lowered = (name: string): string => `${name[0]!.toLowerCase()}${name.slice(1)}`

/**
 * The names of the declarations of every type, by the type. A type and its constructor are named after it.
 * Another of its declarations may take the name of another type's constructor, as the key of `api` and the
 * type `api_key` do, and then it is the one an underscore ends.
 */
export function elementTypeNames(
  declared: readonly DeclaredElementType[],
  // The domains that hold one of a list of values, by their names.
  sets: { has(name: string): boolean } = new Set<string>(),
): ReadonlyMap<DeclaredElementType, ElementTypeNames> {
  const names = new Map<DeclaredElementType, ElementTypeNames>()
  const modules = new Map<string, DeclaredElementType[]>()
  for (const item of declared) {
    const module = JSON.stringify([item.schema, isRow(item)])
    modules.set(module, [...(modules.get(module) ?? []), item])
  }
  for (const items of modules.values()) {
    const constructed = new Set(items.map(({ name }) => lowered(typeName(name))))
    // The schema's index has the module of the row types under this name.
    const taken = new Set([...constructed, rowTypesName])
    const derived = (name: string): string => {
      while (taken.has(name)) name += '_'
      taken.add(name)
      return name
    }
    for (const item of [...items].sort((left, right) => compareText(left.name, right.name))) {
      const { type } = item
      const alias = typeName(item.name)
      const make = lowered(alias)
      const constant = derived(elementTypeName(item.name))
      const own = reserved.has(make) || (make === rowTypesName && !isRow(item)) ? `${make}_` : make
      if (type.kind === 'domain') {
        names.set(item, {
          constant,
          make: own,
          ...(sets.has(printedTypeName(item)) ? { parse: derived(`parse${alias}`) } : {}),
        })
        continue
      }
      if (type.kind === 'external') {
        names.set(item, { constant, alias })
        continue
      }
      if (type.kind === 'enum') {
        names.set(item, {
          constant,
          make: own,
          parse: derived(`parse${alias}`),
          compare: derived(`${make}Compare`),
        })
        continue
      }
      names.set(item, {
        constant,
        alias,
        make: own,
        parse: derived(`parse${alias}`),
        ...(type.kind === 'composite'
          ? {
              equals: derived(`${make}Equals`),
              compare: derived(`${make}Compare`),
              key: derived(`${make}Key`),
              isIdentical: derived(`${make}IsIdentical`),
              print: derived(`${make}ToString`),
            }
          : { empty: derived(`${make}Empty`) }),
      })
    }
  }
  return names
}

/** The names of the readers of columns' values, by the column, beside the declarations of a schema's types. */
export function columnParserNames(
  columns: readonly { readonly table: string; readonly column: string }[],
  types: readonly ElementTypeNames[],
): readonly string[] {
  const taken = new Set<string>([rowTypesName, ...types.flatMap((names) => Object.values(names))])
  return columns.map(({ table, column }) => {
    let name = `parse${typeName(table)}${typeName(column)}`
    while (taken.has(name)) name += '_'
    taken.add(name)
    return name
  })
}

const isRow = ({ type }: DeclaredElementType): boolean =>
  type.kind === 'composite' && type.composite.row

const isMultirange = ({ type }: DeclaredElementType): boolean => type.kind === 'multirange'

const builtinConstant = (name: string): string =>
  `${name.replace(/_([a-z])/gu, (_, letter: string) => letter.toUpperCase())}Type`

const unmodified = (type: string): string => type.replace(/\([^)]*\)/gu, '').trim()
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

type Declared =
  | { readonly kind: 'enum'; readonly labels: readonly string[] }
  | { readonly kind: 'external'; readonly delimiter: string }
  | {
      readonly kind: 'domain'
      readonly base: string
      readonly collation: ColumnCollation | null
    }
  | {
      readonly kind: 'composite'
      readonly composite: CatalogComposite
    }
  | {
      readonly kind: 'range' | 'multirange'
      readonly subtype: string
      readonly support: RangeSupport
    }
export interface DeclaredElementType {
  readonly schema: string
  readonly name: string
  readonly type: Declared
}

/** The types of a project an element type is made of, with the row types of its relations. */
export function declaredElementTypes(catalog: CatalogSnapshot): readonly DeclaredElementType[] {
  const sequences = new Set(
    catalog.tables.filter(({ relkind }) => relkind === 'S').map((item) => printedTypeName(item)),
  )
  return [
    ...catalog.enums.map(({ schema, name, values }) => ({
      schema,
      name,
      type: { kind: 'enum', labels: values } as const,
    })),
    ...declaredExternalTypes(catalog).map(({ schema, name, delimiter }) => ({
      schema,
      name,
      type: { kind: 'external', delimiter } as const,
    })),
    ...catalog.domains.map((domain) => ({
      schema: domain.schema,
      name: domain.name,
      type: {
        kind: 'domain',
        base: domain.baseTypeName,
        collation: domainCollation(domain, catalog),
      } as const,
    })),
    ...[...catalogComposites(catalog)]
      .filter(([name]) => !sequences.has(name))
      .map(([, composite]) => ({
        schema: composite.schema,
        name: composite.name,
        type: { kind: 'composite', composite } as const,
      })),
    ...(catalog.rangeTypes ?? []).flatMap((range) =>
      [
        { schema: range.schema, name: range.name },
        { schema: range.multirangeSchema, name: range.multirangeName },
      ].flatMap(({ schema, name }) => {
        const support = rangeSupport(schema, name, catalog)
        return support && schema !== 'pg_catalog'
          ? [
              {
                schema,
                name,
                type: { kind: support.kind, subtype: support.subtype, support } as const,
              },
            ]
          : []
      }),
    ),
  ]
}

const string = (text: string) => factory.createStringLiteral(text)
const literalValue = (kind: LiteralKind, value: string): ts.Expression => {
  if (kind === 'string') return string(value)
  const digits = value.replace('-', '')
  const number =
    kind === 'bigint'
      ? factory.createBigIntLiteral(`${digits}n`)
      : factory.createNumericLiteral(digits)
  return digits === value
    ? number
    : factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, number)
}
const thunk = (body: ts.Expression): ts.ArrowFunction =>
  factory.createArrowFunction(
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    ts.isObjectLiteralExpression(body) ? factory.createParenthesizedExpression(body) : body,
  )

export function renderTypescriptElementTypes(
  schema: string,
  // Whether the module is of the row types of the schema's relations, or of its other types.
  rows: boolean,
  declared: readonly DeclaredElementType[],
  catalog: CatalogSnapshot,
  config: Config,
  context: TypescriptTypeContext,
  names: ReadonlyMap<DeclaredElementType, ElementTypeNames>,
  // Another module of element types.
  moduleOf: (schema: string, rows: boolean) => string,
  // What the checks module of a domain's schema has of the domain's checks.
  renderedChecks: (domain: DomainInfo) => RenderedDomainChecks,
  columns: readonly ColumnValues[] = [],
): string {
  const domainChecks = (domain: DomainInfo) => setChecks(domain, catalog, renderedChecks(domain))
  const imports = new Map<string, Set<string>>()
  const schemas = new Map<string, string>()
  const imported = (name: string, module: string): ts.Identifier => {
    const names = imports.get(module) ?? new Set<string>()
    imports.set(module, names.add(name))
    return factory.createIdentifier(`_${name}`)
  }
  const byName = new Map(declared.map((item) => [printedTypeName(item), item]))
  const find = (type: string): DeclaredElementType | undefined => {
    const { schema: owner, name } = splitQualifiedName(type)
    return owner === undefined ? undefined : byName.get(printedTypeName({ schema: owner, name }))
  }
  const rules: TypeRules = {
    catalog,
    textArrays: 'own',
    domainReadsSettings: (domain) => domainChecks(domain).settings.length > 0,
  }
  // What is given for a value of a type: of a type of the project's, a value its constructor made.
  const givenFor = (type: string): Given | undefined =>
    type.endsWith('[]') || find(unmodified(type)) ? undefined : givenTypes[builtinTypeName(type)]
  const arrayMaker = (element: ts.Expression, dimensions?: readonly number[]): ts.Expression =>
    factory.createCallExpression(
      imported('arrayType', `${typescriptValuesModule}/array`),
      undefined,
      [
        element,
        ...(dimensions
          ? [
              factory.createArrayLiteralExpression(
                dimensions.map((count) => factory.createNumericLiteral(count)),
              ),
            ]
          : []),
      ],
    )
  const abilities = (type: string): Omit<ElementTypeUse, 'value'> => ({
    operators: typeOperators(type, rules),
    given: givenFor(type),
  })
  const use = (type: string, dimensions?: readonly number[]): ElementTypeUse => {
    if (type.endsWith('[]'))
      return {
        ...abilities(type),
        value: arrayMaker(use(type.slice(0, -2)).value, dimensions),
      }
    const bare = unmodified(type)
    const own = find(bare)
    if (own) {
      const { constant } = names.get(own)!
      if (own.schema === schema && isRow(own) === rows)
        return { ...abilities(type), value: factory.createIdentifier(constant) }
      const module = moduleOf(own.schema, isRow(own))
      const namespace = schemas.get(module) ?? `_schema${schemas.size + 1}`
      schemas.set(module, namespace)
      return {
        ...abilities(type),
        value: factory.createPropertyAccessExpression(
          factory.createIdentifier(namespace),
          constant,
        ),
      }
    }
    const name = builtinTypeName(bare)
    const module = moduleOfBuiltin.get(name)
    if (module)
      return {
        ...abilities(type),
        value: imported(builtinConstant(name), `${typescriptValuesModule}/element-types/${module}`),
      }
    return { operators: 'none', value: externalMaker(bare, externalType(bare, catalog)?.delimiter) }
  }
  const externalMaker = (name: string, delimiter = ','): ts.Expression =>
    factory.createCallExpression(maker('externalType'), undefined, [
      string(name),
      ...(delimiter === ',' ? [] : [string(delimiter)]),
    ])
  // The type of a value the server reads under a type modifier, which for an array's is its elements'.
  const modified = (
    type: string,
    typeMod: number,
    dimensions?: readonly number[],
  ): ts.Expression => {
    if (typeMod < 0) return use(type, dimensions).value
    if (type.endsWith('[]')) return arrayMaker(modified(type.slice(0, -2), typeMod), dimensions)
    const name = builtinTypeName(type)
    // A type pgsid knows nothing of is read by the server alone, its modifier with it.
    if (find(unmodified(type)) || (!typeModifiers.has(name) && name !== 'name'))
      return use(type).value
    return factory.createCallExpression(maker('modifiedType'), undefined, [
      use(type).value,
      imported(
        `${name}Modifier`,
        `${typescriptValuesModule}/element-types/${moduleOfBuiltin.get(name)!}`,
      ),
      factory.createNumericLiteral(typeMod),
    ])
  }
  const domainOf = (type: string): DomainInfo | undefined => {
    const own = find(unmodified(type))
    return own?.type.kind === 'domain'
      ? catalog.domains.find((item) => item.schema === own.schema && item.name === own.name)
      : undefined
  }
  const compositeMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/composite`)
  const domainMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/domain`)
  const enumMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/enum`)
  const literalMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/literals`)
  const maker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/element-types/project`)
  const rangeMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/range`)
  const collation = (given: ColumnCollation): ts.Expression => {
    const module = `${typescriptValuesModule}/collation`
    if (typeof given === 'string')
      return imported(
        { default: 'collationDefault', C: 'collationC', POSIX: 'collationPosix' }[given],
        module,
      )
    return factory.createCallExpression(imported('collation', module), undefined, [
      factory.createObjectLiteralExpression([
        factory.createPropertyAssignment('name', string(given.name)),
        factory.createPropertyAssignment('isDefault', factory.createFalse()),
        factory.createPropertyAssignment(
          'deterministic',
          given.deterministic ? factory.createTrue() : factory.createFalse(),
        ),
        ...(given.order === undefined
          ? []
          : [factory.createPropertyAssignment('order', string(given.order))]),
      ]),
    ])
  }
  // The collation of a field whose type has another, or none.
  const fieldCollation = (type: string, own: ColumnCollation | null): ColumnCollation | null => {
    const domain = domainOf(type)
    const usual = domain
      ? domainCollation(domain, catalog)
      : builtinTypeName(type) === 'name'
        ? 'C'
        : 'default'
    return own === null || JSON.stringify(own) === JSON.stringify(usual) ? null : own
  }
  const pure = (value: ts.Expression): ts.Expression =>
    ts.addSyntheticLeadingComment(value, ts.SyntaxKind.MultiLineCommentTrivia, ' @__PURE__ ')
  // What refuses the values that are none of a domain's list, where no check has to be evaluated to tell.
  const listName = (item: DeclaredElementType): ts.Identifier =>
    factory.createIdentifier(`_${names.get(item)!.constant.replace(/Type(_*)$/u, 'List$1')}`)
  const listDeclaration = (
    item: DeclaredElementType,
    domain: DomainInfo,
    { kind, members }: LiteralSet,
    { usual, named, null: ofNull }: ListRefusals,
  ): ts.Statement => {
    const array = (items: readonly ts.Expression[]) => factory.createArrayLiteralExpression(items)
    const check = ({ owner, constraint }: RefusingCheck) =>
      array([string(owner), string(constraint)])
    const property = (name: string, value: ts.Expression) =>
      factory.createPropertyAssignment(name, value)
    return factory.createVariableStatement(
      undefined,
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            listName(item),
            undefined,
            undefined,
            factory.createAsExpression(
              factory.createObjectLiteralExpression(
                [
                  property(
                    'name',
                    array([
                      string(domainMessageName(domain)),
                      string(domainMessageName(domain, true)),
                    ]),
                  ),
                  property('values', array(members.map(({ value }) => literalValue(kind, value)))),
                  property('usual', check(usual)),
                  ...(named.length
                    ? [
                        property(
                          'named',
                          array(
                            named.map((item) =>
                              array([literalValue(kind, item.value), check(item.check)]),
                            ),
                          ),
                        ),
                      ]
                    : []),
                  ...(ofNull ? [property('null', check(ofNull))] : []),
                ],
                true,
              ),
              factory.createTypeReferenceNode('const'),
            ),
          ),
        ],
        ts.NodeFlags.Const,
      ),
    )
  }
  const constraints = (
    item: DeclaredElementType,
    domain: DomainInfo,
  ): ts.Expression | undefined => {
    const { translated, untranslated, settings: read } = renderedChecks(domain)
    if (translated + untranslated.length === 0) return undefined
    const { name } = domain
    if (domainSet(domain, catalog)?.refusals)
      return pure(
        factory.createCallExpression(literalMaker('listedConstraints'), undefined, [
          listName(item),
        ]),
      )
    const settings = read.length > 0
    const evaluator = `evaluate${typeName(`${schema}_${name}`)}DomainConstraints`
    const parameter = (item: string) =>
      factory.createParameterDeclaration(undefined, undefined, item)
    return factory.createArrowFunction(
      undefined,
      undefined,
      [parameter(settings ? 'settings' : '_settings'), parameter('value')],
      undefined,
      undefined,
      factory.createCallExpression(imported(evaluator, './checks.js'), undefined, [
        ...(settings ? [factory.createIdentifier('settings')] : []),
        factory.createObjectLiteralExpression([factory.createShorthandPropertyAssignment('value')]),
      ]),
    )
  }
  const made = (item: DeclaredElementType, printed: string): ts.Expression => {
    const { type } = item
    switch (type.kind) {
      case 'external':
        return externalMaker(printed, type.delimiter)
      case 'enum':
        return factory.createCallExpression(
          enumMaker('enumType'),
          [resolveTypescriptPgType(printed, config, catalog, undefined, context).type],
          [string(printed), factory.createArrayLiteralExpression(type.labels.map(string))],
        )
      case 'domain': {
        const domain = domainOf(printed)!
        const check = constraints(item, domain)
        const base = typescriptDomainBase(type.base, catalog)
        const modifier = domainModifier(domain, catalog)
        const modifiedBase = modifier
          ? modified(base, modifier.typeMod, domain.arrayDimensions)
          : builtinTypeName(base) === 'name'
            ? modified(base, 0)
            : undefined
        return factory.createCallExpression(domainMaker('domainType'), undefined, [
          factory.createObjectLiteralExpression(
            [
              factory.createPropertyAssignment('name', string(printed)),
              factory.createPropertyAssignment(
                'base',
                thunk(use(base, domain.arrayDimensions).value),
              ),
              ...(modifiedBase
                ? [factory.createPropertyAssignment('modified', thunk(modifiedBase))]
                : []),
              ...(domainChain(domain, catalog).some((layer) => layer.notNull)
                ? [
                    factory.createPropertyAssignment(
                      'notNull',
                      factory.createArrayLiteralExpression([
                        string(domainMessageName(domain)),
                        string(domainMessageName(domain, true)),
                      ]),
                    ),
                  ]
                : []),
              ...(check ? [factory.createPropertyAssignment('constraints', check)] : []),
              ...(textSet(domain, catalog) &&
              !domainConstructor(domain, catalog, domainChecks(domain)).settings
                ? [factory.createPropertyAssignment('under', domainMaker('anyEncoding'))]
                : []),
              ...(check && domainPlanningMayFail(domain, catalog)
                ? [factory.createPropertyAssignment('plans', factory.createTrue())]
                : []),
              ...(type.collation && type.collation !== 'default'
                ? [factory.createPropertyAssignment('collation', collation(type.collation))]
                : []),
            ],
            true,
          ),
        ])
      }
      case 'composite':
        return factory.createCallExpression(compositeMaker('compositeType'), undefined, [
          string(printed),
          thunk(
            factory.createArrayLiteralExpression(
              type.composite.fields.map((field) => {
                const own = fieldCollation(field.type, field.collation)
                return factory.createArrayLiteralExpression([
                  string(field.name),
                  modified(field.type, field.typeMod),
                  ...(own ? [collation(own)] : []),
                ])
              }),
              true,
            ),
          ),
        ])
      default: {
        const { support } = type
        const parts = [
          factory.createPropertyAssignment('type', string(printed)),
          factory.createPropertyAssignment('identity', string(printed)),
        ]
        const base = `${support.unchecked === null ? '' : 'unchecked '}${type.kind} type`.replace(
          / ([a-z])/gu,
          (_, letter: string) => letter.toUpperCase(),
        )
        return factory.createCallExpression(rangeMaker(base), undefined, [
          factory.createObjectLiteralExpression(
            type.kind === 'multirange'
              ? [
                  ...parts,
                  factory.createPropertyAssignment(
                    'range',
                    use(printedTypeName(support.range)).value,
                  ),
                ]
              : [
                  ...parts,
                  factory.createPropertyAssignment('bound', thunk(use(type.subtype).value)),
                  ...(support.collation
                    ? [factory.createPropertyAssignment('collation', collation(support.collation))]
                    : []),
                ],
            true,
          ),
        ])
      }
    }
  }
  const own = declared
    .filter((item) => item.schema === schema && isRow(item) === rows)
    .sort((left, right) => compareText(left.name, right.name))
  // A multirange type is made of its range type's constant, so it comes after it.
  own.sort((left, right) => Number(isMultirange(left)) - Number(isMultirange(right)))
  const exported = (
    name: string,
    type: ts.TypeNode | undefined,
    value: ts.Expression,
  ): ts.Statement =>
    factory.createVariableStatement(
      [exportModifier],
      factory.createVariableDeclarationList(
        [factory.createVariableDeclaration(name, undefined, type, pure(value))],
        ts.NodeFlags.Const,
      ),
    )
  const givenType = (given: Given | undefined): ts.TypeNode[] =>
    given
      ? [
          factory.createKeywordTypeNode(
            {
              number: ts.SyntaxKind.NumberKeyword,
              bigint: ts.SyntaxKind.BigIntKeyword,
              string: ts.SyntaxKind.StringKeyword,
            }[given] as ts.KeywordTypeSyntaxKind,
          ),
        ]
      : []
  const pgType = (name: string, args: readonly ts.TypeNode[]): ts.TypeNode =>
    factory.createTypeReferenceNode(
      factory.createQualifiedName(factory.createIdentifier('_PgsidPg'), name),
      args,
    )
  // A range type's alias, constant, constructor and parser, and its empty range; or a multirange type's.
  const rangeDeclarations = (
    item: DeclaredElementType,
    { kind, subtype, support }: Extract<Declared, { support: RangeSupport }>,
    printed: string,
  ): ts.Statement[] => {
    const own = names.get(item)!
    const value = resolveTypescriptPgType(printed, config, catalog, undefined, context).type
    const bound = resolveTypescriptPgType(subtype, config, catalog, undefined, context).type
    const unchecked = support.unchecked !== null
    const [prefix, title] = unchecked ? ['unchecked', 'Unchecked'] : ['', '']
    const call = (name: string): ts.Expression =>
      factory.createCallExpression(
        rangeMaker(prefix ? `${prefix}${name}` : `${name[0]!.toLowerCase()}${name.slice(1)}`),
        undefined,
        [factory.createIdentifier(own.constant)],
      )
    const word = kind === 'range' ? 'Range' : 'Multirange'
    const parsing =
      support.collation !== null || parsingReadsSettings(subtype, rules) ? 'WithSettings' : ''
    const making = support.collation !== null || fieldChecking(subtype, -1, rules, 'own').settings
    return [
      factory.createTypeAliasDeclaration([exportModifier], own.alias!, undefined, value),
      exported(
        own.constant,
        pgType(`${title}${word}Type`, [
          bound,
          factory.createLiteralTypeNode(string(printedTypeName(support.range))),
          ...givenType(givenFor(subtype)),
        ]),
        made(item, printed),
      ),
      ...(kind === 'range'
        ? [
            exported(own.make!, undefined, call(making ? 'RangeWithSettings' : 'RangeConstructor')),
            exported(own.empty!, factory.createTypeReferenceNode(own.alias!), call('EmptyRange')),
          ]
        : [exported(own.make!, undefined, call('MultirangeConstructor'))]),
      ...(parsesHere(subtype, catalog)
        ? [exported(own.parse!, undefined, call(`${word}Parser${parsing}`))]
        : []),
    ]
  }
  // A composite type's alias, constant, constructor, parser and operations.
  const compositeDeclarations = (
    item: DeclaredElementType,
    composite: CatalogComposite,
    printed: string,
  ): ts.Statement[] => {
    const own = names.get(item)!
    const { operators } = abilities(printed)
    const call = (name: string): ts.Expression =>
      factory.createCallExpression(compositeMaker(name), undefined, [
        factory.createIdentifier(own.constant),
      ])
    const checks = composite.fields.map((field) =>
      fieldChecking(field.type, field.typeMod, rules, 'own'),
    )
    const parsed = parsingReadsSettings(printed, rules)
    return [
      factory.createTypeAliasDeclaration(
        [exportModifier],
        own.alias!,
        undefined,
        typescriptCompositeType(composite, config, catalog, context),
      ),
      exported(
        own.constant,
        pgType(
          operators === 'none'
            ? 'CompositeType'
            : operators === 'equality'
              ? 'EqualCompositeType'
              : 'OrderedCompositeType',
          [factory.createTypeReferenceNode(own.alias!)],
        ),
        made(item, printed),
      ),
      exported(
        own.make!,
        undefined,
        call(
          checks.some((check) => check.settings)
            ? 'compositeWithSettings'
            : checks.some((check) => check.refuses)
              ? 'compositeChecked'
              : 'compositeConstructor',
        ),
      ),
      ...(parsesHere(printed, catalog)
        ? [
            exported(
              own.parse!,
              undefined,
              call(parsed ? 'compositeParserWithSettings' : 'compositeParser'),
            ),
          ]
        : []),
      ...(operators === 'none'
        ? []
        : [
            exported(own.equals!, undefined, call('compositeEquals')),
            exported(own.key!, undefined, call('compositeKey')),
          ]),
      ...(operators === 'order'
        ? [exported(own.compare!, undefined, call('compositeCompare'))]
        : []),
      exported(own.isIdentical!, undefined, call('compositeIsIdentical')),
      exported(own.print!, undefined, call('compositeToString')),
    ]
  }
  // A domain's constant and its constructor, which takes what an array of the type beneath every domain it is over
  // takes. A plain number or bigint may be none of that type, and is then refused.
  const domainDeclarations = (
    item: DeclaredElementType,
    domain: DomainInfo,
    printed: string,
  ): ts.Statement[] => {
    const own = names.get(item)!
    const resolved = (type: string, dimensions?: readonly number[]): ts.TypeNode =>
      resolveTypescriptPgType(type, config, catalog, undefined, context, dimensions).type
    const set = domainSet(domain, catalog)
    if (set) return setDeclarations(item, domain, set, printed)
    const interfaceName = {
      none: 'DomainType',
      equality: 'EqualDomainType',
      order: 'OrderedDomainType',
      text: 'TextDomainType',
    }[abilities(printed).operators]
    const { refuses, settings, constructed } = domainConstructor(
      domain,
      catalog,
      domainChecks(domain),
    )
    const bottom = typescriptDomainBase(domain.baseTypeName, catalog)
    const given = givenFor(bottom)
    const maker = !(refuses || given === 'number' || given === 'bigint')
      ? 'domainConstructor'
      : settings
        ? 'domainWithSettings'
        : 'domainChecked'
    return [
      exported(
        own.constant,
        pgType(interfaceName, [
          resolved(printed),
          ...(given ? givenType(given) : [resolved(bottom, domain.arrayDimensions)]),
        ]),
        made(item, printed),
      ),
      ...(constructed
        ? [
            exported(
              own.make!,
              undefined,
              factory.createCallExpression(domainMaker(maker), undefined, [
                factory.createIdentifier(own.constant),
              ]),
            ),
          ]
        : []),
    ]
  }
  // The constant of a domain that holds one of a list of values, the object of those the server is certain to take,
  // and the reader of their texts.
  const setDeclarations = (
    item: DeclaredElementType,
    domain: DomainInfo,
    set: LiteralSet,
    printed: string,
  ): ts.Statement[] => {
    const { kind, members, refusals } = set
    const own = names.get(item)!
    const { type: value, labels } = resolveTypescriptPgType(
      printed,
      config,
      catalog,
      undefined,
      context,
    )
    const { settings, constructed } = domainConstructor(domain, catalog, domainChecks(domain))
    const constants = members.filter(({ constant }) => constant).map((member) => member.value)
    const interfaceName = {
      none: 'ElementType',
      equality: 'EqualElementType',
      order: 'OrderedElementType',
      text: 'TextElementType',
    }[abilities(printed).operators]
    const base = typescriptDomainBase(domain.baseTypeName, catalog)
    const text = ['text', 'varchar'].includes(builtinTypeName(base))
    // A list of numbers takes one as well as its text.
    const reader = (read: ts.Expression): ts.Expression =>
      kind === 'string'
        ? read
        : takingNumber(settings, kind, `${domain.schema}.${domain.name}`, read)
    const listed = refusals
      ? factory.createCallExpression(
          literalMaker(text ? 'listedTextParser' : 'listedParser'),
          [value],
          [...(text ? [] : [thunk(use(base).value)]), listName(item)],
        )
      : null
    return [
      ...(refusals ? [listDeclaration(item, domain, set, refusals)] : []),
      exported(
        own.constant,
        pgType(interfaceName, interfaceName === 'TextElementType' ? [value, value] : [value]),
        made(item, printed),
      ),
      ...(!constants.length
        ? []
        : [
            exported(
              own.make!,
              undefined,
              kind === 'string'
                ? factory.createCallExpression(
                    enumMaker('enumLabels'),
                    [labelsUnion(labels!, constants)],
                    [factory.createArrayLiteralExpression(constants.map(string))],
                  )
                : factory.createCallExpression(
                    literalMaker('numberConstants'),
                    [value, unionType(constants.map((literal) => literalType(kind, literal)))],
                    [
                      factory.createArrayLiteralExpression(
                        constants.map((literal) => literalValue(kind, literal)),
                      ),
                    ],
                  ),
            ),
          ]),
      ...(constructed
        ? [
            exported(
              own.parse!,
              undefined,
              reader(
                listed ??
                  factory.createCallExpression(
                    domainMaker(settings ? 'domainParserWithSettings' : 'domainParser'),
                    undefined,
                    [factory.createIdentifier(own.constant)],
                  ),
              ),
            ),
          ]
        : []),
    ]
  }
  const takingNumber = (
    settings: boolean,
    kind: Exclude<LiteralKind, 'string'>,
    name: string,
    read: ts.Expression,
  ): ts.Expression =>
    factory.createCallExpression(
      literalMaker(settings ? 'takingNumberWithSettings' : 'takingNumber'),
      undefined,
      [string(kind), string(name), read],
    )
  // The reader of a column's values.
  const columnDeclaration = ({
    table,
    column,
    type,
    set: { kind, members },
    value,
    parse,
  }: ColumnValues): ts.Statement => {
    const name = `${schema}.${table}.${column}`
    const read = factory.createCallExpression(
      literalMaker(kind === 'string' ? 'columnReader' : 'numberColumnReader'),
      [value],
      [
        ...(kind === 'string' ? [] : [use(type).value]),
        string(name),
        factory.createArrayLiteralExpression(
          members.map((member) => literalValue(kind, member.value)),
        ),
      ],
    )
    return exported(
      parse,
      undefined,
      kind === 'string' ? read : takingNumber(false, kind, name, read),
    )
  }
  // An enum's constant, the object of its labels, its parser and its order.
  const enumDeclarations = (
    item: DeclaredElementType,
    labels: readonly string[],
    printed: string,
  ): ts.Statement[] => {
    const own = names.get(item)!
    const value = resolveTypescriptPgType(printed, config, catalog, undefined, context).type
    const call = (name: string): ts.Expression =>
      factory.createCallExpression(enumMaker(name), undefined, [
        factory.createIdentifier(own.constant),
      ])
    return [
      exported(own.constant, pgType('EnumType', [value]), made(item, printed)),
      // The constants take the labels, not the type, which a program that names them alone does not load.
      exported(
        own.make!,
        undefined,
        factory.createCallExpression(
          enumMaker('enumLabels'),
          [value],
          [factory.createArrayLiteralExpression(labels.map(string))],
        ),
      ),
      exported(own.parse!, undefined, call('enumParser')),
      exported(own.compare!, undefined, call('enumCompare')),
    ]
  }
  // The alias and the constant of a type pgsid knows nothing of.
  const externalDeclarations = (item: DeclaredElementType, printed: string): ts.Statement[] => {
    const own = names.get(item)!
    return [
      factory.createTypeAliasDeclaration(
        [exportModifier],
        own.alias!,
        undefined,
        pgType('External', [factory.createLiteralTypeNode(string(printed))]),
      ),
      exported(
        own.constant,
        pgType('ElementType', [factory.createTypeReferenceNode(own.alias!)]),
        made(item, printed),
      ),
    ]
  }
  const declarations = own.flatMap((item) => {
    const printed = printedTypeName(item)
    if (item.type.kind === 'external') return externalDeclarations(item, printed)
    if (item.type.kind === 'enum') return enumDeclarations(item, item.type.labels, printed)
    if (item.type.kind === 'composite')
      return compositeDeclarations(item, item.type.composite, printed)
    if ('support' in item.type) return rangeDeclarations(item, item.type, printed)
    return domainDeclarations(item, domainOf(printed)!, printed)
  })
  declarations.push(...columns.map(columnDeclaration))
  if (!declarations.length) return ''
  return printFile([
    ...[...imports]
      .sort(([left], [right]) => compareText(left, right))
      .map(([module, names]) =>
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamedImports(
              [...names]
                .sort(compareText)
                .map((name) =>
                  factory.createImportSpecifier(
                    false,
                    factory.createIdentifier(name),
                    factory.createIdentifier(`_${name}`),
                  ),
                ),
            ),
          ),
          string(module),
        ),
      ),
    ...[...schemas]
      .sort(([left], [right]) => compareText(left, right))
      .map(([module, namespace]) =>
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamespaceImport(factory.createIdentifier(namespace)),
          ),
          string(module),
        ),
      ),
    ...declarations,
  ])
}
