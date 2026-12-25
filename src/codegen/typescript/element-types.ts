import ts from 'typescript'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { domainMessageName } from '../shared/check-inputs.js'
import { domainChainTypeMod } from '../shared/check-type-modifiers.js'
import { domainCollation, type ColumnCollation } from '../shared/column-collations.js'
import { printedTypeName, rangeSupport, type RangeSupport } from '../shared/range-support.js'
import { parsedUnderSettings } from '../shared/settings-read.js'
import { exportModifier, factory, printFile } from './ast.js'
import { typescriptValuesModule } from './runtime-package.js'
import {
  typescriptBuiltinName,
  typescriptComposites,
  typescriptDomainBase,
  typescriptRangeOrders,
  type TypescriptComposite,
} from './sql/codecs.js'
import {
  resolveTypescriptPgType,
  typescriptCompositeType,
  typeName,
  type TypescriptTypeContext,
} from './type-mapping.js'

// A schema's module of element types: a constant of each of its enums, domains, composites and ranges,
// which a program makes an array of that type with, and the alias, the constructor, the parser and the
// operations of each of its composite types, range types and multirange types. The row types of its
// relations have a module of their own, as a relation's rows have a type of the same name.

// What a container can do with a type's elements, and what its constructor takes for one where it is not
// the element itself.
interface Abilities {
  readonly operators: 'none' | 'equality' | 'order' | 'text'
  readonly given?: 'number' | 'bigint' | 'string'
}
interface ElementTypeUse extends Abilities {
  readonly value: ts.Expression
}

const ordered: Abilities = { operators: 'order' }
const equal: Abilities = { operators: 'equality' }
const plain: Abilities = { operators: 'none' }

// The package's module of each built-in type's constant, and what its elements allow.
const builtinModules: Readonly<Record<string, Readonly<Record<string, Abilities>>>> = {
  aclitem: { aclitem: plain },
  bits: { bit: ordered, varbit: ordered },
  boolean: { bool: ordered },
  bytes: { bytea: ordered },
  date: { date: ordered },
  floats: { float4: { ...ordered, given: 'number' }, float8: ordered },
  geometry: {
    point: plain,
    line: plain,
    lseg: plain,
    box: plain,
    path: plain,
    polygon: plain,
    circle: plain,
  },
  identifiers: {
    oid: { ...ordered, given: 'number' },
    xid: { ...equal, given: 'number' },
    cid: { ...equal, given: 'number' },
    xid8: { ...ordered, given: 'bigint' },
  },
  integers: {
    int2: { ...ordered, given: 'number' },
    int4: { ...ordered, given: 'number' },
    int8: { ...ordered, given: 'bigint' },
  },
  interval: { interval: ordered },
  json: { json: plain, jsonb: equal },
  jsonpath: { jsonpath: plain },
  macaddr: { macaddr: ordered, macaddr8: ordered },
  money: { money: ordered },
  network: { cidr: ordered, inet: ordered },
  numeric: { numeric: ordered },
  'oid-aliases': Object.fromEntries(
    [
      'regclass',
      'regcollation',
      'regconfig',
      'regdictionary',
      'regnamespace',
      'regoper',
      'regoperator',
      'regproc',
      'regprocedure',
      'regrole',
      'regtype',
    ].map((name) => [name, plain]),
  ),
  system: {
    char: ordered,
    pg_lsn: ordered,
    tid: ordered,
    refcursor: plain,
    pg_snapshot: plain,
    txid_snapshot: plain,
    int2vector: ordered,
    oidvector: ordered,
  },
  text: Object.fromEntries(
    ['bpchar', 'name', 'text', 'varchar'].map((name) => [
      name,
      { operators: 'text', given: 'string' } as const,
    ]),
  ),
  'text-search': { tsvector: ordered, tsquery: plain },
  time: { time: ordered },
  timestamp: { timestamp: ordered },
  timestamptz: { timestamptz: ordered },
  timetz: { timetz: ordered },
  uuid: { uuid: ordered },
  xml: { xml: plain },
}

const rangeModule = (names: readonly string[]): Readonly<Record<string, Abilities>> =>
  Object.fromEntries(
    names.flatMap((name) => [
      [`${name}range`, ordered],
      [`${name}multirange`, ordered],
    ]),
  )
const builtinTypes = new Map(
  Object.entries({
    ...builtinModules,
    'integer-ranges': rangeModule(['int4', 'int8']),
    'numeric-ranges': rangeModule(['num']),
    'date-ranges': rangeModule(['date']),
    'timestamp-ranges': rangeModule(['ts']),
    'timestamptz-ranges': rangeModule(['tstz']),
  }).flatMap(([module, types]) =>
    Object.entries(types).map(([name, abilities]) => [name, { module, abilities }] as const),
  ),
)
// The spellings of a built-in type whose constant has another name.
const spelled: Readonly<Record<string, string>> = {
  character: 'bpchar',
  'character varying': 'varchar',
  'bit varying': 'varbit',
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
}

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

/** The names of what a type's module declares of it. An enum and a domain have a constant alone. */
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
): ReadonlyMap<DeclaredElementType, ElementTypeNames> {
  const names = new Map<DeclaredElementType, ElementTypeNames>()
  const modules = new Map<string, DeclaredElementType[]>()
  for (const item of declared) {
    const module = JSON.stringify([item.schema, isRow(item)])
    modules.set(module, [...(modules.get(module) ?? []), item])
  }
  for (const items of modules.values()) {
    const constructed = new Set(
      items.flatMap(({ name, type }) =>
        type.kind === 'enum' || type.kind === 'domain' ? [] : [lowered(typeName(name))],
      ),
    )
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
      if (type.kind === 'enum' || type.kind === 'domain') {
        names.set(item, { constant })
        continue
      }
      names.set(item, {
        constant,
        alias,
        make: reserved.has(make) || (make === rowTypesName && !isRow(item)) ? `${make}_` : make,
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
  | {
      readonly kind: 'domain'
      readonly base: string
      readonly collation: ColumnCollation | null
    }
  | {
      readonly kind: 'composite'
      readonly composite: TypescriptComposite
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
    ...catalog.domains.map((domain) => ({
      schema: domain.schema,
      name: domain.name,
      type: {
        kind: 'domain',
        base: domain.baseTypeName,
        collation: domainCollation(domain, catalog),
      } as const,
    })),
    ...[...typescriptComposites(catalog)]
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
        const support = rangeSupport(schema, name, catalog, typescriptRangeOrders)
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
const thunk = (body: ts.Expression): ts.ArrowFunction =>
  factory.createArrowFunction(
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    ts.isObjectLiteralExpression(body) ? factory.createParenthesizedExpression(body) : body,
  )

// The built-in types the server applies a type modifier of, and whether the modifier may refuse a value.
const modifiers = new Map([
  ['bit', true],
  ['bpchar', true],
  ['interval', true],
  ['numeric', true],
  ['time', false],
  ['timestamp', true],
  ['timestamptz', true],
  ['timetz', false],
  ['varbit', true],
  ['varchar', true],
])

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
  // The domains of a schema whose checks its checks module has, and whether they take settings.
  checked: (schema: string) => ReadonlyMap<string, boolean>,
): string {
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
  // A built-in type's name, as its constant has it.
  const builtinName = (type: string): string => {
    const name = typescriptBuiltinName(type)
    return spelled[name] ?? name
  }
  const abilities = (type: string, seen: ReadonlySet<string> = new Set()): Abilities => {
    if (type.endsWith('[]')) {
      const { operators } = abilities(type.slice(0, -2), seen)
      return { operators: operators === 'text' ? 'order' : operators }
    }
    const bare = unmodified(type)
    const own = find(bare)
    if (!own) return builtinTypes.get(builtinName(bare))?.abilities ?? plain
    if (own.type.kind === 'enum') return ordered
    // A composite has the operators all of its fields have.
    if (own.type.kind === 'composite') {
      const fields = own.type.composite.fields.map((field) => abilities(field.type, seen).operators)
      return fields.includes('none') ? plain : fields.includes('equality') ? equal : ordered
    }
    if ('support' in own.type) return own.type.support.unchecked === null ? ordered : plain
    return own.type.kind === 'domain' && !seen.has(bare)
      ? abilities(own.type.base, new Set([...seen, bare]))
      : plain
  }
  const use = (type: string): ElementTypeUse => {
    if (type.endsWith('[]'))
      return {
        ...abilities(type),
        value: factory.createCallExpression(
          imported('arrayType', `${typescriptValuesModule}/array`),
          undefined,
          [use(type.slice(0, -2)).value],
        ),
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
    const name = builtinName(bare)
    const builtin = builtinTypes.get(name)
    if (builtin)
      return {
        ...builtin.abilities,
        value: imported(
          builtinConstant(name),
          `${typescriptValuesModule}/element-types/${builtin.module}`,
        ),
      }
    return {
      ...plain,
      value: factory.createCallExpression(maker('externalType'), undefined, [string(bare)]),
    }
  }
  // The type of a value the server reads under a type modifier, which for an array's is its elements'.
  const modified = (type: string, typeMod: number): ts.Expression => {
    if (typeMod < 0) return use(type).value
    if (type.endsWith('[]'))
      return factory.createCallExpression(
        imported('arrayType', `${typescriptValuesModule}/array`),
        undefined,
        [modified(type.slice(0, -2), typeMod)],
      )
    const name = builtinName(unmodified(type))
    // A type of an extension is read by the server alone, its modifier with it.
    if (find(unmodified(type)) || !modifiers.has(name)) return use(type).value
    return factory.createCallExpression(maker('modifiedType'), undefined, [
      use(type).value,
      imported(
        `${name}Modifier`,
        `${typescriptValuesModule}/element-types/${builtinTypes.get(name)!.module}`,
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
  // A domain, and each it is over.
  const domainChain = (domain: DomainInfo): readonly DomainInfo[] => {
    const chain: DomainInfo[] = []
    for (
      let layer: DomainInfo | undefined = domain;
      layer && !chain.includes(layer);
      layer = domainOf(layer.baseTypeName)
    )
      chain.push(layer)
    return chain
  }
  // Whether a composite's constructor may refuse a field given as a value of its type, and whether it reads
  // the settings for one: a plain string is read as text is, a domain's constraints are checked, and a
  // container was made by its own constructor.
  const checking = (
    type: string,
    typeMod: number,
  ): { readonly refuses: boolean; readonly settings: boolean } => {
    if (type.endsWith('[]')) {
      const element = builtinName(unmodified(type.slice(0, -2)))
      const applied = typeMod >= 0 && !find(unmodified(type.slice(0, -2)))
      return {
        refuses: applied && modifiers.get(element) === true,
        settings: applied && (element === 'varchar' || element === 'bpchar'),
      }
    }
    const domain = domainOf(type)
    if (domain) {
      const base = checking(domain.baseTypeName, domain.baseTypeMod ?? -1)
      return {
        refuses: base.refuses || domain.notNull || domain.checks.length > 0,
        settings: base.settings || checked(domain.schema).get(domain.name) === true,
      }
    }
    if (find(unmodified(type))) return { refuses: false, settings: false }
    const text = abilities(type).operators === 'text'
    return {
      refuses: text || (typeMod >= 0 && modifiers.get(builtinName(unmodified(type))) === true),
      settings: text,
    }
  }
  const compositeMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/composite`)
  const maker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/element-types/project`)
  const rangeMaker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/range`)
  // Whether a type's constructor of a value, or its reader of a text, reads the settings.
  const readsSettings = (
    type: string,
    reading: 'check' | 'parse',
    seen: ReadonlySet<string> = new Set(),
  ): boolean => {
    // An array given as a value was made under its own settings, and a setting tells whether the word NULL in
    // the text of one is a NULL element.
    if (type.endsWith('[]')) return reading === 'parse'
    const bare = unmodified(type)
    if (seen.has(bare)) return false
    const inner = new Set([...seen, bare])
    const item = find(bare)
    if (!item) return reading === 'parse' && parsedUnderSettings.has(builtinName(bare))
    switch (item.type.kind) {
      case 'enum':
        return false
      case 'domain':
        return (
          checked(item.schema).get(item.name) === true ||
          readsSettings(item.type.base, reading, inner)
        )
      case 'composite':
        return (
          reading === 'parse' &&
          item.type.composite.fields.some((field) => readsSettings(field.type, reading, inner))
        )
      default:
        return (
          reading === 'parse' &&
          (item.type.support.collation !== null || readsSettings(item.type.subtype, reading, inner))
        )
    }
  }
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
      ]),
    ])
  }
  // The collation of a field whose type has another, or none.
  const fieldCollation = (type: string, own: ColumnCollation | null): ColumnCollation | null => {
    const domain = domainOf(type)
    const usual = domain
      ? domainCollation(domain, catalog)
      : builtinName(unmodified(type)) === 'name'
        ? 'C'
        : 'default'
    return own === null || JSON.stringify(own) === JSON.stringify(usual) ? null : own
  }
  const constraints = (name: string): ts.Expression | undefined => {
    const settings = checked(schema).get(name)
    if (settings === undefined) return undefined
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
  const made = ({ name, type }: DeclaredElementType, printed: string): ts.Expression => {
    switch (type.kind) {
      case 'enum':
        return factory.createCallExpression(maker('enumType'), undefined, [
          string(printed),
          factory.createArrayLiteralExpression(type.labels.map(string)),
        ])
      case 'domain': {
        const check = constraints(name)
        const domain = domainOf(printed)!
        return factory.createCallExpression(maker('domainType'), undefined, [
          factory.createObjectLiteralExpression(
            [
              factory.createPropertyAssignment('name', string(printed)),
              // The constraints of a domain are those of every domain it is over too.
              factory.createPropertyAssignment(
                'base',
                thunk(
                  check
                    ? modified(
                        typescriptDomainBase(type.base, catalog),
                        domainChainTypeMod(domainChain(domain)) ?? -1,
                      )
                    : modified(type.base, domain.baseTypeMod ?? -1),
                ),
              ),
              ...(domainChain(domain).some((layer) => layer.notNull)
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
  const pure = (value: ts.Expression): ts.Expression =>
    ts.addSyntheticLeadingComment(value, ts.SyntaxKind.MultiLineCommentTrivia, ' @__PURE__ ')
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
  const givenType = (abilities: Abilities): ts.TypeNode[] =>
    abilities.given
      ? [
          factory.createKeywordTypeNode(
            {
              number: ts.SyntaxKind.NumberKeyword,
              bigint: ts.SyntaxKind.BigIntKeyword,
              string: ts.SyntaxKind.StringKeyword,
            }[abilities.given] as ts.KeywordTypeSyntaxKind,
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
      support.collation !== null || readsSettings(subtype, 'parse') ? 'WithSettings' : ''
    const making = support.collation !== null || readsSettings(subtype, 'check')
    return [
      factory.createTypeAliasDeclaration([exportModifier], own.alias!, undefined, value),
      exported(
        own.constant,
        pgType(`${title}${word}Type`, [
          bound,
          factory.createLiteralTypeNode(string(printedTypeName(support.range))),
          ...givenType(abilities(subtype)),
        ]),
        made(item, printed),
      ),
      ...(kind === 'range'
        ? [
            exported(own.make!, undefined, call(making ? 'RangeWithSettings' : 'RangeConstructor')),
            exported(own.empty!, factory.createTypeReferenceNode(own.alias!), call('EmptyRange')),
          ]
        : [exported(own.make!, undefined, call('MultirangeConstructor'))]),
      exported(own.parse!, undefined, call(`${word}Parser${parsing}`)),
    ]
  }
  // A composite type's alias, constant, constructor, parser and operations.
  const compositeDeclarations = (
    item: DeclaredElementType,
    composite: TypescriptComposite,
    printed: string,
  ): ts.Statement[] => {
    const own = names.get(item)!
    const { operators } = abilities(printed)
    const call = (name: string): ts.Expression =>
      factory.createCallExpression(compositeMaker(name), undefined, [
        factory.createIdentifier(own.constant),
      ])
    const checks = composite.fields.map((field) => checking(field.type, field.typeMod))
    const parsed = readsSettings(printed, 'parse')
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
      exported(
        own.parse!,
        undefined,
        call(parsed ? 'compositeParserWithSettings' : 'compositeParser'),
      ),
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
  const declarations = own.flatMap((item) => {
    const printed = printedTypeName(item)
    if (item.type.kind === 'composite')
      return compositeDeclarations(item, item.type.composite, printed)
    if ('support' in item.type) return rangeDeclarations(item, item.type, printed)
    const { operators, given } = abilities(printed)
    const value = resolveTypescriptPgType(printed, config, catalog, undefined, context).type
    const interfaceName = {
      none: 'ElementType',
      equality: 'EqualElementType',
      order: 'OrderedElementType',
      text: 'TextElementType',
    }[operators]
    return exported(
      names.get(item)!.constant,
      pgType(interfaceName, [
        value,
        ...(operators === 'text' ? [] : givenType(given ? { operators, given } : { operators })),
      ]),
      made(item, printed),
    )
  })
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
