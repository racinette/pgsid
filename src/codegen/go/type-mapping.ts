import type { DescribedType } from '../../contract-gate.js'
import { reachedTypes } from '../shared/reached-types.js'
import type {
  CatalogSnapshot,
  ColumnInfo,
  CompositeTypeInfo,
  DomainInfo,
  EnumInfo,
} from '../../catalog/types.js'
import type {
  Config,
  GoTargetTypeMapping,
  GoTypeImport,
  JsonSchemaDocument,
} from '../../config/schema.js'
import type { DatabaseColumn, ValueLineage } from '../../query/value-lineage.js'
import { resolveJsonSchemaLineage } from '../shared/json-schema-lineage.js'
import { goJsonSchemaBindings } from './json-schema-bindings.js'
import { go, type GoExpression } from './ast.js'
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
import {
  arrayDimensionsMapping,
  assertArrayDimensions,
  resolveArrayDimensions,
} from '../shared/array-dimensions.js'
import { rangeSubtype } from '../shared/range-subtype.js'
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
  // Where no schema package declares the catalog's types: the domains, each written as its base
  // type.
  baseDomains?: readonly DomainInfo[]
  // Where no schema package declares the catalog's types: its enums and composites, which the
  // project's package declares.
  valueTypes?: GoValueTypes
}

// The catalog's enums and composites where the project's package declares them, and the ones a
// render has named, which that package must declare.
export interface GoValueTypes {
  enums: readonly EnumInfo[]
  composites: readonly CompositeTypeInfo[]
  named: Set<EnumInfo | CompositeTypeInfo>
}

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
  arrayDimensions?: readonly number[]
  arrayElementType?: GoExpression
  dimensionUnion?: boolean
}

const defaultTypes: Readonly<Record<string, { type: string; imports?: GoTypeImport[] }>> = {
  bool: { type: 'bool' },
  bpchar: { type: 'string' },
  bytea: { type: '[]byte' },
  char: { type: 'string' },
  float4: { type: 'float32' },
  float8: { type: 'float64' },
  int2: { type: 'int16' },
  int4: { type: 'int32' },
  int8: { type: 'int64' },
  name: { type: 'string' },
  refcursor: { type: 'string' },
  text: { type: 'string' },
  varchar: { type: 'string' },
  // Types whose public value is their text, as the server writes it.
  aclitem: { type: 'string' },
  jsonpath: { type: 'string' },
  pg_lsn: { type: 'string' },
  pg_snapshot: { type: 'string' },
  tid: { type: 'string' },
  txid_snapshot: { type: 'string' },
  regclass: { type: 'string' },
  regcollation: { type: 'string' },
  regconfig: { type: 'string' },
  regdictionary: { type: 'string' },
  regnamespace: { type: 'string' },
  regoper: { type: 'string' },
  regoperator: { type: 'string' },
  regproc: { type: 'string' },
  regprocedure: { type: 'string' },
  regrole: { type: 'string' },
  regtype: { type: 'string' },
}

// Types the pgsid package owns, so that every value PostgreSQL holds, infinities included, has
// one.
const pgsidTypes: Readonly<Record<string, string>> = {
  bit: 'Bit',
  box: 'Box',
  cid: 'CID',
  cidr: 'Cidr',
  circle: 'Circle',
  date: 'Date',
  inet: 'Inet',
  interval: 'Interval',
  line: 'Line',
  lseg: 'Lseg',
  macaddr: 'Macaddr',
  macaddr8: 'Macaddr8',
  money: 'Money',
  numeric: 'Numeric',
  oid: 'OID',
  oidvector: 'Oidvector',
  int2vector: 'Int2vector',
  path: 'Path',
  point: 'Point',
  polygon: 'Polygon',
  time: 'Time',
  timestamp: 'Timestamp',
  timestamptz: 'Timestamptz',
  timetz: 'Timetz',
  tsquery: 'Tsquery',
  tsvector: 'Tsvector',
  uuid: 'UUID',
  varbit: 'Varbit',
  xml: 'XML',
  xid: 'XID',
  xid8: 'XID8',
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
  return resolveGoPgType(column.typeName, config, catalog, column.typeOid, context)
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

/** Whether a value of a described type is or holds one that carries its server's encoding. */
export const goEncodedReached = (
  types: readonly DescribedType[] | undefined,
  oid: number | undefined,
): boolean =>
  oid !== undefined && reachedTypes(types ?? [], [oid]).some((type) => encodedOids.has(type.oid))

// Whether the config maps the type, or for an array its elements, to a Go type of its choice.
export const goTypeIsMapped = (pgType: string, config: Config): boolean =>
  goMappingOf(pgType, config).mapping !== undefined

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
    return array
      ? arrayType(resolved, dimensions ?? 1, dimensions !== undefined, context)
      : resolved
  }
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === unqualified
  const domain = catalog
    ? findDomain(named, catalog.domains, typeOid)
    : context?.baseDomains
      ? findDomain(named, context.baseDomains, typeOid)
      : undefined
  const valueType =
    catalog || !context?.valueTypes
      ? undefined
      : (findEnum(named, context.valueTypes.enums, typeOid) ??
        context.valueTypes.composites.find(named))
  const enumeration = catalog ? findEnum(named, catalog.enums) : undefined
  const composite = catalog ? catalog.compositeTypes.find(named) : undefined
  const range = rangeSubtype(schema, unqualified, catalog)
  let resolved: ResolvedGoType
  if (domain && !catalog) {
    resolved = resolveGoPgType(domain.baseTypeName, config, undefined, domain.baseTypeOid, context)
  } else if (domain) {
    resolved = config.sql.codegen?.go?.domains
      ? namedType(domain.name, domain.schema, context)
      : resolveGoDomainBase(domain, catalog!, config, context)
  } else if (valueType) {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(`Go ${valueType.name} values require an import path context`)
    context.valueTypes!.named.add(valueType)
    resolved = {
      type: go.selector(go.ident(goProjectAlias), goName(valueType.name)),
      imports: [{ path: goProjectImportPath(context.nullsImportPath), as: goProjectAlias }],
    }
  } else if (enumeration) {
    resolved = namedType(enumeration.name, enumeration.schema, context)
  } else if (composite) {
    resolved = namedType(composite.name, composite.schema, context)
  } else if (range) {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(`Go ${unqualified} values require an import path context`)
    const subtype = resolveGoPgType(range.subtype, config, catalog, undefined, context)
    resolved = {
      type: go.index(
        go.selector(go.ident('pgsid'), range.kind === 'range' ? 'Range' : 'Multirange'),
        subtype.type,
      ),
      imports: [...subtype.imports, { path: goRuntimeModule, as: 'pgsid' }],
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
  return array ? arrayType(resolved, dimensions ?? 1, dimensions !== undefined, context) : resolved
}

function arrayType(
  resolved: ResolvedGoType,
  dimensions: number | readonly number[],
  explicit: boolean,
  context: GoTypeContext | undefined,
): ResolvedGoType {
  const element = nullStruct('Null', resolved.type)
  if (typeof dimensions !== 'number') {
    if (!context?.nullsImportPath)
      throw new GoValuePackageError(
        'Go arrays of several dimension counts require an import path context',
      )
    return {
      ...resolved,
      type: go.index(go.selector(go.ident('pgsid'), goArrayUnionName(dimensions)), element),
      imports: [...resolved.imports, { path: goRuntimeModule, as: 'pgsid' }],
      arrayDimensions: [...dimensions].sort((a, b) => a - b),
      arrayElementType: element,
      dimensionUnion: true,
    }
  }
  let type = element
  for (let index = 0; index < dimensions; index++) type = go.slice(type)
  return {
    ...resolved,
    type,
    ...(explicit ? { arrayDimensions: [dimensions], arrayElementType: element } : {}),
  }
}

export function resolveGoDomainBase(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context?: GoTypeContext,
): ResolvedGoType {
  const nested = catalog.domains.find((item) => item.oid === domain.baseTypeOid)
  if (nested) {
    return config.sql.codegen?.go?.domains
      ? namedType(nested.name, nested.schema, context)
      : resolveGoDomainBase(nested, catalog, config, context)
  }
  return resolveGoPgType(domain.baseTypeName, config, catalog, domain.baseTypeOid, context)
}

// Whether a domain's values are, under every domain it is declared over, a pgsid value type.
export function ownsGoValue(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context?: GoTypeContext,
): boolean {
  let base = domain
  for (
    let nested = catalog.domains.find((item) => item.oid === base.baseTypeOid);
    nested;
    nested = catalog.domains.find((item) => item.oid === base.baseTypeOid)
  )
    base = nested
  if (base.baseTypeName.endsWith('[]')) return false
  let type = resolveGoPgType(base.baseTypeName, config, catalog, base.baseTypeOid, context).type
  while (type.kind === 'index') type = type.left
  return type.kind === 'selector' && type.left.kind === 'ident' && type.left.name === 'pgsid'
}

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
  if (!column) return null
  const mapping = config.sql.codegen?.go?.mappings.column[columnKey(column)]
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

// A read of a table reads every row of its inheritance tree, which holds a column NOT NULL only
// where every relation of the tree does.
export const storedGoColumnNotNull = (column: ColumnInfo, catalog: CatalogSnapshot): boolean => {
  if (column.notNullTree) return true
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

const directColumn = (value: ValueLineage): DatabaseColumn | null =>
  value.kind === 'column'
    ? value.column
    : value.kind === 'row-absence'
      ? directColumn(value.origin)
      : null

const columnKey = (column: DatabaseColumn): string =>
  `${column.schema}.${column.relation}.${column.column}`

// The name of the pgsid interface an array of several declared dimension counts takes.
export const goArrayUnionName = (dimensions: readonly number[]): string =>
  `Array${[...dimensions].sort((a, b) => a - b).join('Or')}`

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
): ResolvedGoType => {
  if (!context || context.localNames || (schema !== undefined && schema === context.schema))
    return { type: go.ident(goName(name)), imports: [] }
  const directory =
    schema === undefined
      ? 'jsonschemas'
      : (context.directories?.[schema] ?? goSchemaDirectory(schema))
  const preferred = schema === undefined ? 'jsonschemas' : goPackageName(directory)
  const alias = context.aliases?.[schema ?? ''] ?? preferred
  return {
    type: go.selector(go.ident(alias), goName(name)),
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
    ...customImports.map((item) => item.as ?? item.path.split('/').at(-1)!),
  ])
  const names = [
    ...new Set(
      catalog
        ? [
            ...catalog.domains,
            ...catalog.enums,
            ...catalog.compositeTypes,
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
  }
}
