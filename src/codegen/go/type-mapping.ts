import type { DescribedType } from '../../contract-gate.js'
import { reachedTypes } from '../shared/reached-types.js'
import type {
  CatalogSnapshot,
  ColumnInfo,
  DomainInfo,
  EnumInfo,
  RangeTypeInfo,
} from '../../catalog/types.js'
import type {
  Config,
  GoTargetTypeMapping,
  GoTypeImport,
  JsonSchemaDocument,
} from '../../config/schema.js'
import type { DatabaseColumn, ValueLineage } from '../../query/value-lineage.js'
import { directColumn, type ColumnCollation } from '../shared/column-collations.js'
import { resolveJsonSchemaLineage } from '../shared/json-schema-lineage.js'
import { goJsonSchemaBindings } from './json-schema-bindings.js'
import type { LiteralSet, SetColumn } from '../shared/literal-sets.js'
import { go, type GoExpression, type GoField } from './ast.js'
import {
  nullStruct,
  goNullsImportPath,
  hasNullStruct,
  goProjectAlias,
  goProjectImportPath,
} from './nulls.js'
import { goRuntimeModule } from './runtime-source.js'
import { goJsonSchemasImportPath } from './jsonschemas.js'
import { createGoJsonSchemaTypes } from './json-schema-types.js'
import { goName, goPackageName, goSchemaDirectory } from './names.js'
import { goCompositeNames, type GoCompositeNames } from './composite-types.js'
import {
  catalogComposite,
  catalogComposites,
  type CatalogComposite,
} from '../shared/catalog-composites.js'
import {
  arrayDimensionsMapping,
  assertArrayDimensions,
  resolveArrayDimensions,
} from '../shared/array-dimensions.js'
import {
  declaredExternalTypes,
  externalTypeReports,
  type ExternalType,
} from '../shared/external-types.js'
import { rangeSubtype } from '../shared/range-subtype.js'
import { printedTypeName, rangeSupport, type RangeSupport } from '../shared/range-support.js'
import { goBuiltinRange } from './range-types.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'

// A type of the value package, which a file generated without that package's import path cannot
// name.
export class GoValuePackageError extends Error {}

export interface GoTypeContext {
  importPath: string
  schema?: string
  aliases?: Readonly<Record<string, string>>
  directories?: Readonly<Record<string, string>>
  nullsImportPath?: string
  // Names catalog types as identifiers of the package being written, while value types still
  // come from the pgsid package.
  localNames?: boolean
  // The domains where a domain is written as the type beneath every domain it is over: where no
  // schema package declares the catalog's types, and for that type itself.
  baseDomains?: readonly DomainInfo[]
  // Where no schema package declares the catalog's types: its enums, composites, relations' row types and
  // range types, which the project's package declares.
  valueTypes?: GoValueTypes
  // Where a schema package declares them, the types of the columns with a list of values.
  columnSets?: GoColumnSets
}

/** The columns with a list of values, and the name of each one's type in the package of its schema. */
export interface GoColumnSets {
  columns: readonly SetColumn[]
  type: (column: SetColumn) => string
}

/** The type of a column with a list of values, where a value of it has the type `resolved` but for the list. */
export const goColumnSetType = (
  column: SetColumn | undefined,
  resolved: ResolvedGoType,
  context: GoTypeContext | undefined,
): ResolvedGoType =>
  column && context?.columnSets && goSetHolds(column.set, resolved)
    ? {
        ...goSchemaMember(context.columnSets.type(column), column.schema, context),
        domain: { base: resolved, column: true },
      }
    : resolved

/** Whether values of a type are those a list may be of. */
export const goSetHolds = ({ kind }: LiteralSet, { type }: ResolvedGoType): boolean =>
  type.kind === 'parsed' &&
  (kind === 'string' ? ['string'] : kind === 'bigint' ? ['int64'] : ['int16', 'int32']).includes(
    type.value,
  )

export const goColumnSet = (
  { schema, relation, column }: DatabaseColumn,
  context: GoTypeContext | undefined,
): SetColumn | undefined =>
  context?.columnSets?.columns.find(
    (item) => item.schema === schema && item.table === relation && item.column === column,
  )

// The catalog's enums, external types, composites with their names, and range types where the project's package
// declares them, and the ones a render has named, which that package must declare; a multirange type is of its range
// type.
export interface GoValueTypes {
  enums: readonly EnumInfo[]
  externals: readonly GoExternalType[]
  composites: ReadonlyMap<CatalogComposite, GoCompositeNames>
  ranges: readonly RangeTypeInfo[]
  named: Set<GoValueType>
}
export type GoValueType = EnumInfo | GoExternalType | CatalogComposite | RangeTypeInfo
/** A type that nothing is known of, as a package declares it. */
export type GoExternalType = ExternalType

/** The catalog's types where the project's package declares them, none of them named yet. */
export const goValueTypes = (catalog: CatalogSnapshot): GoValueTypes => {
  const ranges = goProjectRanges(catalog)
  const externals = declaredExternalTypes(catalog)
  return {
    enums: catalog.enums,
    externals,
    composites: goCompositeNames(goComposites(catalog), [
      ...[...catalog.enums, ...externals].map(({ name }) => goName(name)),
      ...ranges.flatMap((range) => [goName(range.name), goName(range.multirangeName)]),
    ]),
    ranges,
    named: new Set(),
  }
}

/** The composite types a project declares, and the row types of its relations. */
export const goComposites = (catalog: CatalogSnapshot): readonly CatalogComposite[] =>
  [...catalogComposites(catalog).values()].filter(
    ({ schema, name, row }) =>
      !row ||
      !catalog.tables.some(
        (table) => table.relkind === 'S' && table.schema === schema && table.name === name,
      ),
  )

const namesOf = new WeakMap<
  CatalogSnapshot,
  WeakMap<Config, ReadonlyMap<CatalogComposite, GoCompositeNames>>
>()

/** The names of each composite type and row type in the package of its schema. */
export const goSchemaCompositeNames = (
  catalog: CatalogSnapshot,
  config: Config,
): ReadonlyMap<CatalogComposite, GoCompositeNames> => {
  const known = namesOf.get(catalog)?.get(config)
  if (known) return known
  const composites = goComposites(catalog)
  const ranges = goProjectRanges(catalog).map((range) => goRangeNames(range, config, catalog))
  const names = new Map(
    [...new Set(composites.map(({ schema }) => schema))].flatMap((schema) => {
      const within = (item: { schema: string }) => item.schema === schema
      return [
        ...goCompositeNames(composites.filter(within), [
          ...[
            ...catalog.enums,
            ...declaredExternalTypes(catalog),
            ...catalog.domains,
            ...catalog.tables,
            ...catalog.views,
            ...catalog.materializedViews,
          ]
            .filter(within)
            .map(({ name }) => goName(name)),
          ...ranges
            .filter(within)
            .flatMap(({ range, multirange }) => [goName(range), goName(multirange)]),
        ]),
      ]
    }),
  )
  const configured = namesOf.get(catalog) ?? new WeakMap()
  configured.set(config, names)
  namesOf.set(catalog, configured)
  return names
}

/** The range types a project declares, which are not PostgreSQL's own. */
export const goProjectRanges = ({
  rangeTypes = [],
}: Pick<CatalogSnapshot, 'rangeTypes'>): readonly RangeTypeInfo[] =>
  rangeTypes.filter(({ schema }) => schema !== 'pg_catalog')

// A context that reaches the pgsid package and nothing else.
export const localGoTypeContext = (context: GoTypeContext | undefined): GoTypeContext | undefined =>
  context && {
    importPath: context.importPath,
    nullsImportPath: context.nullsImportPath,
    localNames: true,
    ...(context.valueTypes ? { valueTypes: context.valueTypes } : {}),
  }

export interface ResolvedGoType {
  type: GoExpression
  imports: GoTypeImport[]
  // For an array, and a domain over one, the numbers of dimensions it may have; and for an array the
  // type of its elements.
  arrayDimensions?: readonly number[]
  arrayElementType?: GoExpression
  // Whether it is the type of an enum.
  enumeration?: boolean
  // For the type of a domain, and that of a column with a list of values, the type it is over.
  domain?: { base: ResolvedGoType; column?: boolean }
}

const defaultTypes: Readonly<Record<string, { type: string; imports?: GoTypeImport[] }>> = {
  bool: { type: 'bool' },
  bpchar: { type: 'string' },
  bytea: { type: '[]byte' },
  float4: { type: 'float32' },
  float8: { type: 'float64' },
  int2: { type: 'int16' },
  int4: { type: 'int32' },
  int8: { type: 'int64' },
  name: { type: 'string' },
  text: { type: 'string' },
  varchar: { type: 'string' },
}

// Types the pgsid package owns, so that every value PostgreSQL holds, infinities included, has
// one.
const pgsidTypes: Readonly<Record<string, string>> = {
  aclitem: 'ACLItem',
  bit: 'Bit',
  box: 'Box',
  char: 'Char',
  cid: 'CID',
  cidr: 'Cidr',
  circle: 'Circle',
  date: 'Date',
  inet: 'Inet',
  interval: 'Interval',
  jsonpath: 'JSONPath',
  line: 'Line',
  lseg: 'Lseg',
  macaddr: 'Macaddr',
  macaddr8: 'Macaddr8',
  money: 'Money',
  numeric: 'Numeric',
  oid: 'OID',
  oidvector: 'OIDVector',
  int2vector: 'Int2vector',
  path: 'Path',
  pg_lsn: 'LSN',
  pg_snapshot: 'PgSnapshot',
  point: 'Point',
  polygon: 'Polygon',
  refcursor: 'Refcursor',
  regproc: 'Regproc',
  regprocedure: 'Regprocedure',
  regoper: 'Regoper',
  regoperator: 'Regoperator',
  regclass: 'Regclass',
  regtype: 'Regtype',
  regconfig: 'Regconfig',
  regdictionary: 'Regdictionary',
  regnamespace: 'Regnamespace',
  regrole: 'Regrole',
  regcollation: 'Regcollation',
  tid: 'TID',
  time: 'Time',
  timestamp: 'Timestamp',
  timestamptz: 'Timestamptz',
  timetz: 'Timetz',
  tsquery: 'Tsquery',
  tsvector: 'Tsvector',
  txid_snapshot: 'TxidSnapshot',
  uuid: 'UUID',
  varbit: 'Varbit',
  xml: 'XML',
  xid: 'XID',
  xid8: 'XID8',
  // The server's own types that nothing is known of.
  gtsvector: 'Gtsvector',
  pg_brin_bloom_summary: 'PgBrinBloomSummary',
  pg_brin_minmax_multi_summary: 'PgBrinMinmaxMultiSummary',
  pg_dependencies: 'PgDependencies',
  pg_mcv_list: 'PgMcvList',
  pg_ndistinct: 'PgNdistinct',
  pg_node_tree: 'PgNodeTree',
}

const aliases: Readonly<Record<string, string>> = {
  bigint: 'int8',
  'bit varying': 'varbit',
  boolean: 'bool',
  character: 'bpchar',
  'character varying': 'varchar',
  'double precision': 'float8',
  decimal: 'numeric',
  integer: 'int4',
  real: 'float4',
  smallint: 'int2',
  'timestamp with time zone': 'timestamptz',
  'timestamp without time zone': 'timestamp',
  'time with time zone': 'timetz',
  'time without time zone': 'time',
}

export function resolveGoColumnType(
  schema: string,
  relation: string,
  column: ColumnInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context?: GoTypeContext,
): ResolvedGoType {
  const mapping = config.sql.codegen?.go?.mappings.column[`${schema}.${relation}.${column.name}`]
  if (mapping) {
    const dimensions = arrayDimensionsMapping(mapping)
    if (dimensions) {
      assertArrayDimensions(column.typeName, `${schema}.${relation}.${column.name}`)
      return resolveGoPgType(
        column.typeName,
        config,
        catalog,
        column.typeOid,
        context,
        dimensions.dimensions,
      )
    }
    if (typeof mapping === 'object' && 'jsonSchema' in mapping) {
      return jsonContainer(
        jsonTypeOf(column.typeName, config, catalog.domains),
        namedType(mapping.jsonSchema, undefined, context),
        context,
      )
    }
    return mapped(mapping as GoTargetTypeMapping)
  }
  return goColumnSetType(
    goColumnSet({ schema, relation, column: column.name }, context),
    resolveGoPgType(column.typeName, config, catalog, column.typeOid, context),
    context,
  )
}

// How the config maps a type, and the parts of the type's name it is looked up by.
function goMappingOf(pgType: string, config: Config) {
  const base = pgType.endsWith('[]') ? pgType.slice(0, -2) : pgType
  const mappings = config.sql.codegen?.go?.mappings.pgType ?? {}
  const unmodified = base.replace(/\([^)]*\)$/u, '')
  // A name is read as the snapshot prints it: a type of the deployment qualified by its schema,
  // an unqualified one pg_catalog's, whatever a schema of the deployment holds of that name.
  const { schema, name: unqualified } = splitQualifiedName(unmodified)
  const pgCatalog = schema === undefined || schema === 'pg_catalog'
  // Type modifiers can sit inside a name, as in timestamp(3) with time zone, and an interval can
  // carry its fields; neither changes the value.
  const builtin = unqualified
    .replace(/\([^)]*\)/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  const alias = !pgCatalog
    ? unmodified
    : /^interval(?: |$)/u.test(builtin)
      ? 'interval'
      : (aliases[builtin] ?? builtin)
  const mapping =
    mappings[pgType] ??
    mappings[base] ??
    mappings[unmodified] ??
    (pgCatalog ? mappings[`pg_catalog.${alias}`] : undefined)
  return { mappings, unmodified, schema, unqualified, alias, mapping }
}

// The OIDs of the types whose values carry the encoding of the server they were read from: json, xml,
// tsvector, tsquery and jsonb, which carries the database's default collation too.
const encodedOids: ReadonlySet<number> = new Set([114, 142, 3614, 3615, 3802])
// Those of text, varchar, bpchar and name, whose arrays, ranges and composites carry the two for their values.
const textOids: ReadonlySet<number> = new Set([19, 25, 1042, 1043])

/** Whether a value of a described type is or holds one that carries its server's encoding. */
export const goEncodedReached = (
  types: readonly DescribedType[] | undefined,
  oid: number | undefined,
): boolean => {
  if (oid === undefined) return false
  const reached = reachedTypes(types ?? [], [oid])
  const baseOf = (typeOid: number): number => {
    const type = reached.find((item) => item.oid === typeOid)
    return type?.kind === 'domain' ? baseOf(type.base) : typeOid
  }
  return reached.some(
    (type) =>
      encodedOids.has(type.oid) ||
      (type.kind === 'array' && textOids.has(baseOf(type.element))) ||
      (type.kind === 'range' && textOids.has(baseOf(type.subtype))) ||
      (type.kind === 'composite' && type.fields.some((field) => textOids.has(baseOf(field.type)))),
  )
}

const textTypes: ReadonlySet<string> = new Set(['text', 'varchar', 'bpchar', 'name'])

/** Which of the text types a type is. */
export const goTextType = (pgType: string, config: Config): string | null => {
  const { alias, schema } = goMappingOf(pgType, config)
  return (schema === undefined || schema === 'pg_catalog') && textTypes.has(alias) ? alias : null
}

// Whether the config maps the type, or for an array its elements, to a Go type of its choice.
export const goTypeIsMapped = (pgType: string, config: Config): boolean =>
  goMappingOf(pgType, config).mapping !== undefined

/** The reports on the types that nothing is known of, but for those the config maps to a type of its choice. */
export const goExternalTypeReports = (types: readonly ExternalType[], config: Config) =>
  externalTypeReports(types.filter((type) => !goTypeIsMapped(printedTypeName(type), config)))

/** Whether a value of a type is, or holds in a composite or an array, one of a Go type the config maps. */
export const goHoldsMapped = (
  pgType: string,
  config: Config,
  catalog: CatalogSnapshot,
): boolean => {
  if (goTypeIsMapped(pgType, config)) return true
  const { schema, unqualified } = goMappingOf(pgType, config)
  const domain = domainOf(pgType, config, catalog)
  if (domain) return goHoldsMapped(domain.baseTypeName, config, catalog)
  return (
    catalogComposite(schema, unqualified, catalog)?.fields.some(({ type }) =>
      goHoldsMapped(type, config, catalog),
    ) ?? false
  )
}

export function resolveGoPgType(
  pgType: string,
  config: Config,
  catalog?: CatalogSnapshot,
  typeOid?: number,
  context?: GoTypeContext,
  dimensions?: number | readonly number[],
): ResolvedGoType {
  const array = pgType.endsWith('[]')
  const { mappings, unmodified, schema, unqualified, alias, mapping } = goMappingOf(pgType, config)
  if (array && dimensions !== undefined && mappings[pgType])
    throw new InvalidTypeMappingError(
      `Array dimensions cannot accompany a complete ${pgType} type mapping; map the element type instead`,
    )
  if (mapping) {
    const resolved = mapped(mapping)
    return array ? arrayType(resolved, dimensions ?? 1, context) : resolved
  }
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === unqualified
  // An extension may be put in pg_catalog, whose types are printed without a schema.
  const namedExternal = (item: { schema: string; name: string }) =>
    item.schema === (schema ?? 'pg_catalog') && item.name === unqualified
  const domain = findDomain(named, context?.baseDomains ?? catalog?.domains ?? [], typeOid)
  const valueType =
    catalog || !context?.valueTypes
      ? undefined
      : (findEnum(named, context.valueTypes.enums, typeOid) ??
        context.valueTypes.externals.find(namedExternal) ??
        [...context.valueTypes.composites.keys()].find(named))
  const enumeration = catalog ? findEnum(named, catalog.enums) : undefined
  const external = catalog && declaredExternalTypes(catalog).find(namedExternal)
  const composite = catalogComposite(schema, unqualified, catalog)
  const range = rangeSubtype(
    schema,
    unqualified,
    catalog ?? { rangeTypes: [...(context?.valueTypes?.ranges ?? [])] },
  )
  const projectRange =
    range &&
    (catalog?.rangeTypes ?? context?.valueTypes?.ranges ?? []).find((item) =>
      range.kind === 'range'
        ? item.schema === schema && item.name === unqualified
        : item.multirangeSchema === schema && item.multirangeName === unqualified,
    )
  let resolved: ResolvedGoType
  if (domain) {
    const base = resolveGoDomainBase(domain, catalog, config, context)
    resolved = context?.baseDomains
      ? base
      : {
          ...namedType(domain.name, domain.schema, context),
          ...(base.arrayDimensions ? { arrayDimensions: base.arrayDimensions } : {}),
          domain: { base },
        }
  } else if (valueType) {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(`Go ${valueType.name} values require an import path context`)
    context.valueTypes!.named.add(valueType)
    resolved = {
      ...projectType(
        'fields' in valueType
          ? context.valueTypes!.composites.get(valueType)!.type
          : goName(valueType.name),
        context.nullsImportPath,
      ),
      enumeration: 'values' in valueType,
    }
  } else if (enumeration) {
    resolved = { ...namedType(enumeration.name, enumeration.schema, context), enumeration: true }
  } else if (external) {
    resolved = namedType(external.name, external.schema, context)
  } else if (composite) {
    const names = goSchemaCompositeNames(catalog!, config).get(composite)
    // A sequence's row type is the only one with no names.
    resolved = names
      ? goSchemaMember(names.type, composite.schema, context)
      : { type: go.any(), imports: [] }
  } else if (projectRange) {
    if (catalog) {
      const {
        schema: declaring,
        range: name,
        multirange,
      } = goRangeNames(projectRange, config, catalog)
      resolved = namedType(range.kind === 'range' ? name : multirange, declaring, context)
    } else {
      if (!context?.nullsImportPath)
        throw new GoValuePackageError(`Go ${unqualified} values require an import path context`)
      context.valueTypes!.named.add(projectRange)
      resolved = projectType(goName(unqualified), context.nullsImportPath)
    }
  } else if (range) {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(`Go ${unqualified} values require an import path context`)
    resolved = {
      type: go.selector(go.ident('pgsid'), goBuiltinRange(unqualified)),
      imports: [{ path: goRuntimeModule, as: 'pgsid' }],
    }
  } else if (alias === 'json' || alias === 'jsonb') {
    resolved = jsonContainer(alias, { type: go.ident('any'), imports: [] }, context)
  } else if (Object.hasOwn(pgsidTypes, alias)) {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(`Go ${alias} values require an import path context`)
    resolved = {
      type: go.selector(go.ident('pgsid'), pgsidTypes[alias]!),
      imports: [{ path: goRuntimeModule, as: 'pgsid' }],
    }
  } else {
    resolved = mapped(defaultTypes[alias] ?? defaultTypes[unmodified] ?? { type: 'any' })
  }
  return array ? arrayType(resolved, dimensions ?? 1, context) : resolved
}

// A type the project's package declares.
const projectType = (name: string, nullsImportPath: string): ResolvedGoType => ({
  type: go.selector(go.ident(goProjectAlias), name),
  imports: [{ path: goProjectImportPath(nullsImportPath), as: goProjectAlias }],
})

const domainOf = (
  pgType: string,
  config: Config,
  { domains }: Pick<CatalogSnapshot, 'domains'>,
) => {
  const { schema, unqualified } = goMappingOf(pgType, config)
  return domains.find((item) => item.schema === schema && item.name === unqualified)
}

/** Whether the config maps a type a domain is declared over, at whatever depth. */
export const goDomainIsMapped = (
  { baseTypeName }: DomainInfo,
  config: Config,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): boolean => {
  const nested = domainOf(baseTypeName, config, catalog)
  return (
    goTypeIsMapped(baseTypeName, config) ||
    (nested !== undefined && goDomainIsMapped(nested, config, catalog))
  )
}

/**
 * The schema whose package declares a range type and its multirange type, and the name each has there. They are
 * beside the type of their bounds, whose package a use of either imports already: a package of their own schema
 * could import that one and be imported by it, which Go refuses. A type of another schema has its schema's name
 * before its own.
 */
export const goRangeNames = (
  range: RangeTypeInfo,
  config: Config,
  catalog: CatalogSnapshot,
): { schema: string; range: string; multirange: string } => {
  const schemaOf = (type: string): string | null => {
    const { schema, unqualified } = goMappingOf(type, config)
    const domain = domainOf(type, config, catalog)
    if (domain && goDomainIsMapped(domain, config, catalog)) return schemaOf(domain.baseTypeName)
    if (
      domain ||
      [...catalog.enums, ...declaredExternalTypes(catalog)].some(
        (item) => item.schema === schema && item.name === unqualified,
      ) ||
      catalogComposite(schema, unqualified, catalog)
    )
      return schema!
    const nested = goProjectRanges(catalog).find(
      (item) =>
        (item.schema === schema && item.name === unqualified) ||
        (item.multirangeSchema === schema && item.multirangeName === unqualified),
    )
    return nested ? declaring(nested) : null
  }
  const declaring = (item: RangeTypeInfo): string =>
    schemaOf(rangeSubtype(item.schema, item.name, catalog)!.subtype) ?? item.schema
  const schema = declaring(range)
  const named = (owner: string, name: string) => (owner === schema ? name : `${owner}_${name}`)
  return {
    schema,
    range: named(range.schema, range.name),
    multirange: named(range.multirangeSchema, range.multirangeName),
  }
}

/** What is known of a range type or a multirange type, whose bounds only the server orders where a composite of them holds a mapped type. */
export const goRangeSupport = (
  schema: string | undefined,
  name: string,
  config: Config,
  catalog: CatalogSnapshot,
): RangeSupport | null => {
  const support = rangeSupport(schema, name, catalog)
  return support && support.unchecked === null && boundHoldsMapped(support.subtype, config, catalog)
    ? {
        ...support,
        unchecked: `the order of its subtype ${support.subtype}, which holds a mapped type, is not implemented`,
      }
    : support
}
const boundHoldsMapped = (type: string, config: Config, catalog: CatalogSnapshot): boolean => {
  const { schema, unqualified } = goMappingOf(type, config)
  const domain = domainOf(type, config, catalog)
  if (domain) return boundHoldsMapped(domain.baseTypeName, config, catalog)
  if (catalogComposite(schema, unqualified, catalog))
    return goHoldsMapped(printedTypeName({ schema: schema!, name: unqualified }), config, catalog)
  const range = rangeSubtype(schema, unqualified, catalog)
  return range !== null && boundHoldsMapped(range.subtype, config, catalog)
}

/**
 * The type of a range type's bounds. It is the project's or the runtime's own whatever the config maps
 * the subtype to, since a range orders its bounds and writes them itself; a domain over a type the config
 * maps, whose Go type is over the mapped one, gives way to its base.
 */
export function resolveGoRangeBound(
  subtype: string,
  config: Config,
  // The whole catalog, and the one the types are declared by, where a schema package declares them.
  catalog: CatalogSnapshot,
  declaring: CatalogSnapshot | undefined,
  context: GoTypeContext,
): ResolvedGoType {
  const suffix = subtype.endsWith('[]') ? '[]' : ''
  let item = subtype.slice(0, subtype.length - suffix.length)
  for (
    let domain = domainOf(item, config, catalog);
    domain && goDomainIsMapped(domain, config, catalog);
    domain = domainOf(item, config, catalog)
  )
    item = domain.baseTypeName
  const target = config.sql.codegen!.go!
  const unmapped: Config = {
    ...config,
    sql: {
      ...config.sql,
      codegen: {
        ...config.sql.codegen,
        go: { ...target, mappings: { ...target.mappings, pgType: {} } },
      },
    },
  }
  return resolveGoPgType(`${item}${suffix}`, unmapped, declaring, undefined, context)
}

/** The text type the bounds of a range type over a subtype are, or are arrays of; null for any other. */
export const goBoundText = (
  subtype: string,
  config: Config,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): string | null => {
  const item = subtype.replace(/(\[\])+$/u, '')
  const domain = domainOf(item, config, catalog)
  return domain ? goBoundText(domain.baseTypeName, config, catalog) : goTextType(item, config)
}

function arrayType(
  resolved: ResolvedGoType,
  dimensions: number | readonly number[],
  context: GoTypeContext | undefined,
): ResolvedGoType {
  if (!context?.nullsImportPath)
    throw new GoValuePackageError('Go arrays require an import path context')
  const counts =
    typeof dimensions === 'number' ? [dimensions] : [...dimensions].sort((a, b) => a - b)
  return {
    type: go.index(go.selector(go.ident('pgsid'), goArrayName(counts)), resolved.type),
    imports: [...resolved.imports, { path: goRuntimeModule, as: 'pgsid' }],
    arrayDimensions: counts,
    arrayElementType: resolved.type,
  }
}

/** What an array column is read with, given the names an error has and what declares its dimensions. */
export const goArrayColumn = (
  { type, arrayDimensions = [], arrayElementType }: ResolvedGoType,
  names: { query: string; column: string; setting: string },
  collation: ColumnCollation | null,
): NonNullable<GoField['arrayColumn']> => ({
  ...names,
  ...(collation ? { collation: goCollation(collation) } : {}),
  ...(arrayDimensions.length > 1
    ? {
        choice: {
          type,
          members: arrayDimensions.map((count) =>
            go.index(go.selector(go.ident('pgsid'), goArrayName([count])), arrayElementType!),
          ),
        },
      }
    : {}),
})

/** A collation, as the runtime package makes it. */
export const goCollation = (collation: ColumnCollation): GoExpression => {
  const member = (name: string) => go.selector(go.ident('pgsid'), name)
  if (typeof collation === 'string')
    return go.call(member(collation === 'default' ? 'CollationDefault' : `Collation${collation}`))
  return go.call(member('MustNewCollation'), [
    go.composite(member('CollationParts'), [
      go.keyValue('Name', go.string(collation.name)),
      ...(collation.deterministic ? [go.keyValue('Deterministic', go.ident('true'))] : []),
      ...(collation.order === undefined
        ? []
        : [
            go.keyValue(
              'Order',
              go.composite(go.index(member('Null'), member('DefaultCollation')), [
                go.keyValue('V', go.string(collation.order)),
                go.keyValue('Valid', go.ident('true')),
              ]),
            ),
          ]),
    ]),
  ])
}

/** The type a domain is over, which is another domain's where that is one. */
export const resolveGoDomainBase = (
  domain: DomainInfo,
  catalog: CatalogSnapshot | undefined,
  config: Config,
  context?: GoTypeContext,
): ResolvedGoType =>
  resolveGoPgType(domain.baseTypeName, config, catalog, domain.baseTypeOid, context)

/** The type beneath every domain a type is of. */
export const goBeneathDomains = (type: ResolvedGoType): ResolvedGoType =>
  type.domain ? goBeneathDomains(type.domain.base) : type

export function resolveGoValueType(
  value: ValueLineage | undefined,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  catalog?: CatalogSnapshot,
  context?: GoTypeContext,
): ResolvedGoType | null {
  if (!value) return null
  const dimensions = resolveArrayDimensions(value, config.sql.codegen?.go?.mappings.column ?? {})
  if (dimensions && value.resolvedType)
    return resolveGoPgType(
      value.resolvedType,
      config,
      catalog,
      undefined,
      context,
      dimensions.dimensions,
    )
  const bindings = goJsonSchemaBindings(config, schemas)
  const lineage = resolveJsonSchemaLineage(value, bindings)
  const root = lineage.alternatives[0]
  if (
    lineage.complete &&
    root &&
    lineage.alternatives.every(
      (alternative) =>
        alternative.representation === 'json' &&
        alternative.path.length === 0 &&
        alternative.schemaName === root.schemaName,
    )
  ) {
    return jsonContainer(
      jsonTypeOf(value.resolvedType, config, catalog?.domains ?? context?.baseDomains ?? []),
      namedType(root.schemaName, undefined, context),
      context,
    )
  }
  if (
    lineage.complete &&
    root &&
    lineage.alternatives.every((alternative) => alternative.schemaName === root.schemaName)
  ) {
    if (lineage.alternatives.every((alternative) => alternative.representation === 'text'))
      return { type: go.ident('string'), imports: [] }
    const types = createGoJsonSchemaTypes(root.document, goName(root.schemaName))
    const imports: GoTypeImport[] = []
    const candidates = lineage.alternatives.map((alternative) => {
      if (alternative.representation === 'text') return go.ident('string')
      const container = jsonContainer(
        jsonTypeOf(value.resolvedType, config, catalog?.domains ?? context?.baseDomains ?? []),
        {
          type: types.resolve(alternative.schema, (name) => {
            const resolved = namedType(name, undefined, context)
            imports.push(...resolved.imports)
            return resolved.type
          }),
          imports: [],
        },
        context,
      )
      imports.push(...container.imports)
      return container.type
    })
    const type = candidates[0]!
    if (candidates.every((candidate) => JSON.stringify(candidate) === JSON.stringify(type)))
      return { type, imports }
  }
  const column = directColumn(value)
  const mapping = column && config.sql.codegen?.go?.mappings.column[columnKey(column)]
  if (mapping && !(typeof mapping === 'object' && 'jsonSchema' in mapping)) {
    if (!(typeof mapping === 'object' && 'dimensions' in mapping)) return mapped(mapping)
  }
  return value.resolvedType
    ? resolveGoPgType(value.resolvedType, config, catalog, undefined, context)
    : null
}

export const nullableGoType = (type: GoExpression, notNull: boolean): GoExpression =>
  notNull ? type : nullStruct('Null', type)

// A value of a type as the value of that type made nullable, as nullableGoType makes it.
export const nullableGoValue = (value: GoExpression, type: GoExpression): GoExpression =>
  go.composite(nullStruct('Null', type), [
    go.keyValue('V', value),
    go.keyValue('Valid', go.ident('true')),
  ])

// Whether each value written to a column is held not to be NULL, by the column in every relation of
// the tree or by its domain, which checks a value of any other type. A row read may hold a NULL
// under such a domain all the same: one that was of the domain already is stored unchecked.
export const writtenGoColumnNotNull = (column: ColumnInfo, catalog: CatalogSnapshot): boolean => {
  if (column.notNullWrittenTree) return true
  let oid = column.typeOid
  const seen = new Set<number>()
  while (!seen.has(oid)) {
    seen.add(oid)
    const domain = catalog.domains.find((item) => item.oid === oid)
    if (!domain) return false
    if (domain.notNull) return true
    oid = domain.baseTypeOid
  }
  return false
}

export const storedGoDomainNotNull = (domain: DomainInfo, catalog: CatalogSnapshot): boolean => {
  let current: DomainInfo | undefined = domain
  const seen = new Set<number>()
  while (current && !seen.has(current.oid)) {
    if (current.notNull) return true
    seen.add(current.oid)
    current = catalog.domains.find((item) => item.oid === current?.baseTypeOid)
  }
  return false
}

export const addGoNullImport = (
  imports: GoTypeImport[],
  context?: GoTypeContext,
  type?: GoExpression,
): void => {
  if (type && !hasNullStruct(type)) return
  if (!context?.nullsImportPath)
    throw new GoValuePackageError('Go struct nulls require an import path context')
  imports.push({ path: goRuntimeModule, as: 'pgsid' })
}

const mapped = (
  mapping: GoTargetTypeMapping | { type: string; imports?: GoTypeImport[] },
): ResolvedGoType =>
  typeof mapping === 'string'
    ? { type: go.parsed(mapping), imports: [] }
    : { type: go.parsed(mapping.type), imports: [...(mapping.imports ?? [])] }

const findDomain = (
  named: (item: DomainInfo) => boolean,
  domains: readonly DomainInfo[],
  oid?: number,
): DomainInfo | undefined =>
  (oid === undefined ? undefined : domains.find((item) => item.oid === oid)) ?? domains.find(named)

const findEnum = (
  named: (item: EnumInfo) => boolean,
  enums: readonly EnumInfo[],
  oid?: number,
): EnumInfo | undefined =>
  (oid === undefined ? undefined : enums.find((item) => item.oid === oid)) ?? enums.find(named)

const columnKey = (column: DatabaseColumn): string =>
  `${column.schema}.${column.relation}.${column.column}`

// The name of the pgsid type of an array of these numbers of dimensions, in order: the array of one
// number, or the interface the arrays of several share.
export const goArrayName = (dimensions: readonly number[]): string =>
  `Array${dimensions.join('Or')}`

// Whether a type is json or jsonb, under every domain it is declared over.
const jsonTypeOf = (
  pgType: string | null | undefined,
  config: Config,
  domains: readonly DomainInfo[],
): 'json' | 'jsonb' => {
  let name = pgType ?? 'jsonb'
  const passed = new Set<DomainInfo>()
  for (;;) {
    const { schema, unqualified, alias } = goMappingOf(name, config)
    const domain = domains.find(
      (item) => item.name === unqualified && (schema === undefined || item.schema === schema),
    )
    if (!domain || passed.has(domain)) return alias === 'jsonb' ? 'jsonb' : 'json'
    passed.add(domain)
    name = domain.baseTypeName
  }
}

// A json or jsonb value is the pgsid package's of its type, with a document decoded as the type given.
const jsonContainer = (
  pgType: 'json' | 'jsonb',
  resolved: ResolvedGoType,
  context?: GoTypeContext,
): ResolvedGoType => {
  if (!context?.nullsImportPath)
    throw new GoValuePackageError('Go JSON values require an import path context')
  return {
    ...resolved,
    type: go.index(
      go.selector(go.ident('pgsid'), pgType === 'json' ? 'JSON' : 'JSONB'),
      resolved.type,
    ),
    imports: [...resolved.imports, { path: goRuntimeModule, as: 'pgsid' }],
  }
}

const namedType = (
  name: string,
  schema: string | undefined,
  context?: GoTypeContext,
): ResolvedGoType => goSchemaMember(goName(name), schema, context)

/** What a schema's package declares under a name of Go. */
export const goSchemaMember = (
  name: string,
  schema: string | undefined,
  context?: GoTypeContext,
): ResolvedGoType => {
  if (!context || context.localNames || (schema !== undefined && schema === context.schema))
    return { type: go.ident(name), imports: [] }
  const directory =
    schema === undefined
      ? 'jsonschemas'
      : (context.directories?.[schema] ?? goSchemaDirectory(schema))
  const preferred = schema === undefined ? 'jsonschemas' : goPackageName(directory)
  const alias = context.aliases?.[schema ?? ''] ?? preferred
  return {
    type: go.selector(go.ident(alias), name),
    imports: [
      {
        path:
          schema === undefined
            ? goJsonSchemasImportPath(context.importPath)
            : `${context.importPath.replace(/\/$/u, '')}/${directory}`,
        as: alias,
      },
    ],
  }
}

// The struct a table's or view's rows are, as the schema package declares it.
export const resolveGoRelationType = (
  schema: string,
  name: string,
  context: GoTypeContext,
): ResolvedGoType => namedType(name, schema, context)

export const createGoTypeContext = (
  importPath: string,
  config: Config,
  catalog?: CatalogSnapshot,
  schema?: string,
  columnSets?: GoColumnSets,
): GoTypeContext => {
  const customImports = [
    ...Object.values(config.sql.codegen?.go?.mappings.pgType ?? {}),
    ...Object.values(config.sql.codegen?.go?.mappings.column ?? {}),
  ].flatMap((mapping) =>
    typeof mapping === 'object' && 'imports' in mapping ? (mapping.imports ?? []) : [],
  )
  const occupied = new Set([
    'time',
    'json',
    'context',
    'pgx',
    'pgconn',
    'pgtype',
    'pgsid',
    goProjectAlias,
    'pgsidpgx',
    'pgsidcheck',
    // The parameters of functions that name the types and functions of other packages.
    'value',
    'base',
    'settings',
    ...customImports.map((item) => item.as ?? item.path.split('/').at(-1)!),
  ])
  const names = [
    ...new Set(
      catalog
        ? [
            ...catalog.domains,
            ...catalog.enums,
            ...declaredExternalTypes(catalog),
            ...catalog.compositeTypes,
            ...goProjectRanges(catalog).map((range) => goRangeNames(range, config, catalog)),
            ...catalog.tables,
            ...catalog.views,
            ...catalog.materializedViews,
          ].map((item) => item.schema)
        : [],
    ),
  ].sort(
    (left, right) =>
      Number(right === goPackageName(right)) - Number(left === goPackageName(left)) ||
      (left < right ? -1 : left > right ? 1 : 0),
  )
  const directories = Object.fromEntries(
    names.map((name) => [name, goSchemaDirectory(name, config.sql.codegen?.go?.schema?.names)]),
  )
  const aliases: Record<string, string> = Object.create(null) as Record<string, string>
  for (const name of [...names, '']) {
    const preferred = name === '' ? 'jsonschemas' : goPackageName(directories[name]!)
    let alias = preferred
    let suffix = 2
    while (occupied.has(alias)) alias = `${preferred}${suffix++}`
    occupied.add(alias)
    aliases[name] = alias
  }
  return {
    importPath,
    schema,
    aliases,
    directories,
    nullsImportPath: goNullsImportPath(importPath),
    ...(columnSets ? { columnSets } : {}),
  }
}
