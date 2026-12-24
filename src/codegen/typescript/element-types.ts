import ts from 'typescript'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { columnCollation, type ColumnCollation } from '../shared/column-collations.js'
import { rangeSubtype } from '../shared/range-subtype.js'
import { exportModifier, factory, printFile, propertyName } from './ast.js'
import { typescriptValuesModule } from './runtime-package.js'
import { typescriptBuiltinName, typescriptDomainBase } from './sql/codecs.js'
import { resolveTypescriptPgType, typeName, type TypescriptTypeContext } from './type-mapping.js'

// A schema's module of element types: a constant of each of its enums, domains, composites and ranges,
// which a program makes an array of that type with.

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
  ranges: Object.fromEntries(
    ['int4', 'int8', 'num', 'date', 'ts', 'tstz'].flatMap((name) => [
      [`${name}range`, plain],
      [`${name}multirange`, plain],
    ]),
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

const builtinTypes = new Map(
  Object.entries(builtinModules).flatMap(([module, types]) =>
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

/** The constant of a type, by the name of the type. */
export const elementTypeName = (type: string): string => {
  const name = typeName(type)
  return `${name[0]!.toLowerCase()}${name.slice(1)}Type`
}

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
      readonly fields: readonly { readonly name: string; readonly type: string }[]
    }
  | { readonly kind: 'range' | 'multirange'; readonly subtype: string }
export interface DeclaredElementType {
  readonly schema: string
  readonly name: string
  readonly type: Declared
}

/** The types of a project an element type is made of, with the relations' row types its types are of. */
export function declaredElementTypes(catalog: CatalogSnapshot): readonly DeclaredElementType[] {
  const relations = [...catalog.tables, ...catalog.views, ...catalog.materializedViews]
  const declared: DeclaredElementType[] = [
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
        collation: columnCollation(
          {
            typeName: domain.baseTypeName,
            collation: domain.collation,
            collationDeterministic: domain.collationDeterministic ?? null,
          } as Parameters<typeof columnCollation>[0],
          catalog,
        ),
      } as const,
    })),
    ...catalog.compositeTypes.map(({ schema, name, attributes }) => ({
      schema,
      name,
      type: {
        kind: 'composite',
        fields: attributes.map((field) => ({ name: field.name, type: field.typeName })),
      } as const,
    })),
    ...(catalog.rangeTypes ?? []).flatMap((range) =>
      [
        { schema: range.schema, name: range.name },
        { schema: range.multirangeSchema, name: range.multirangeName },
      ].flatMap(({ schema, name }) => {
        const found = rangeSubtype(schema, name, catalog)
        return found && schema !== 'pg_catalog'
          ? [{ schema, name, type: { kind: found.kind, subtype: found.subtype } as const }]
          : []
      }),
    ),
  ]
  const named = new Set(declared.map(({ schema, name }) => JSON.stringify([schema, name])))
  const pending = [
    ...relations.flatMap(({ columns }) => columns.map((column) => column.typeName)),
    ...declared.flatMap(({ type }) => partsOf(type)),
  ]
  for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
    const { schema, name } = splitQualifiedName(unmodified(type).replace(/(\[\])+$/u, ''))
    const relation = relations.find((item) => item.schema === schema && item.name === name)
    const key = JSON.stringify([schema, name])
    if (!relation || named.has(key)) continue
    named.add(key)
    const fields = relation.columns.map((column) => ({ name: column.name, type: column.typeName }))
    declared.push({ schema: relation.schema, name, type: { kind: 'composite', fields } })
    pending.push(...fields.map((field) => field.type))
  }
  return declared
}

const partsOf = (type: Declared): readonly string[] =>
  type.kind === 'composite'
    ? type.fields.map((field) => field.type)
    : type.kind === 'domain'
      ? [type.base]
      : type.kind === 'enum'
        ? []
        : [type.subtype]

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

export function renderTypescriptElementTypes(
  schema: string,
  declared: readonly DeclaredElementType[],
  catalog: CatalogSnapshot,
  config: Config,
  context: TypescriptTypeContext,
  // The module of another schema's element types.
  moduleOf: (schema: string) => string,
  // The domains of the schema whose checks its checks module has, and whether they take settings.
  checked: ReadonlyMap<string, boolean>,
): string {
  const imports = new Map<string, Set<string>>()
  const schemas = new Map<string, string>()
  const imported = (name: string, module: string): ts.Identifier => {
    const names = imports.get(module) ?? new Set<string>()
    imports.set(module, names.add(name))
    return factory.createIdentifier(`_${name}`)
  }
  const find = (type: string): DeclaredElementType | undefined => {
    const { schema: owner, name } = splitQualifiedName(type)
    return declared.find((item) => item.schema === owner && item.name === name)
  }
  const abilities = (type: string, seen: ReadonlySet<string> = new Set()): Abilities => {
    if (type.endsWith('[]')) {
      const { operators } = abilities(type.slice(0, -2), seen)
      return { operators: operators === 'text' ? 'order' : operators }
    }
    const bare = unmodified(type)
    const own = find(bare)
    if (!own) {
      const name = typescriptBuiltinName(bare)
      return builtinTypes.get(spelled[name] ?? name)?.abilities ?? plain
    }
    if (own.type.kind === 'enum') return ordered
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
      const constant = elementTypeName(own.name)
      if (own.schema === schema)
        return { ...abilities(type), value: factory.createIdentifier(constant) }
      const namespace = schemas.get(own.schema) ?? `_schema${schemas.size + 1}`
      schemas.set(own.schema, namespace)
      return {
        ...abilities(type),
        value: factory.createPropertyAccessExpression(
          factory.createIdentifier(namespace),
          constant,
        ),
      }
    }
    const name = typescriptBuiltinName(bare)
    const builtin = builtinTypes.get(spelled[name] ?? name)
    if (builtin)
      return {
        ...builtin.abilities,
        value: imported(
          builtinConstant(spelled[name] ?? name),
          `${typescriptValuesModule}/element-types/${builtin.module}`,
        ),
      }
    return {
      ...plain,
      value: factory.createCallExpression(maker('externalType'), undefined, [string(bare)]),
    }
  }
  const maker = (name: string): ts.Identifier =>
    imported(name, `${typescriptValuesModule}/element-types/project`)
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
  const constraints = (name: string): ts.Expression | undefined => {
    const settings = checked.get(name)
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
        return factory.createCallExpression(maker('domainType'), undefined, [
          factory.createObjectLiteralExpression(
            [
              factory.createPropertyAssignment('name', string(printed)),
              // The constraints of a domain are those of every domain it is over too.
              factory.createPropertyAssignment(
                'base',
                thunk(use(check ? typescriptDomainBase(type.base, catalog) : type.base).value),
              ),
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
        return factory.createCallExpression(maker('compositeType'), undefined, [
          string(printed),
          thunk(
            factory.createObjectLiteralExpression(
              type.fields.map((field) =>
                factory.createPropertyAssignment(
                  field.name === '__proto__'
                    ? factory.createComputedPropertyName(string(field.name))
                    : propertyName(field.name),
                  use(field.type).value,
                ),
              ),
              true,
            ),
          ),
        ])
      default:
        return factory.createCallExpression(maker(`${type.kind}Type`), undefined, [
          string(printed),
          thunk(use(type.subtype).value),
        ])
    }
  }
  const own = declared
    .filter((item) => item.schema === schema)
    .sort((left, right) => compareText(left.name, right.name))
  const quoted = (name: string): string =>
    /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`
  const declarations = own.map((item) => {
    const printed = `${quoted(schema)}.${quoted(item.name)}`
    const { operators, given } = abilities(printed)
    const value = resolveTypescriptPgType(printed, config, catalog, undefined, context).type
    const interfaceName = {
      none: 'ElementType',
      equality: 'EqualElementType',
      order: 'OrderedElementType',
      text: 'TextElementType',
    }[operators]
    return factory.createVariableStatement(
      [exportModifier],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            elementTypeName(item.name),
            undefined,
            factory.createTypeReferenceNode(
              factory.createQualifiedName(factory.createIdentifier('_PgsidPg'), interfaceName),
              [
                value,
                ...(given && operators !== 'text'
                  ? [
                      factory.createKeywordTypeNode(
                        given === 'number'
                          ? ts.SyntaxKind.NumberKeyword
                          : ts.SyntaxKind.BigIntKeyword,
                      ),
                    ]
                  : []),
              ],
            ),
            ts.addSyntheticLeadingComment(
              made(item, printed),
              ts.SyntaxKind.MultiLineCommentTrivia,
              ' @__PURE__ ',
            ),
          ),
        ],
        ts.NodeFlags.Const,
      ),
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
      .map(([other, namespace]) =>
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamespaceImport(factory.createIdentifier(namespace)),
          ),
          string(moduleOf(other)),
        ),
      ),
    ...declarations,
  ])
}
