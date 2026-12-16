import type { CatalogSnapshot, DomainInfo, TableInfo, ViewInfo } from '../../catalog/types.js'
import { rangeSubtype } from '../shared/range-subtype.js'
import { printRustType, rust, type RustType } from './ast.js'
import { rustFieldName, rustTypeName } from './names.js'

// Where generated code stands relative to the generated module root, so that a type of another
// module is named by a relative path and the tree can be mounted anywhere in a crate.
export interface RustTypeContext {
  // The number of module levels between the code and the generated root.
  depth: number
  // The schema whose module the code is in, whose own types it names unqualified.
  schema?: string
  // The generated root's path from the crate, for code outside the generated tree.
  root?: readonly string[]
  // Module names given to schemas in place of their own.
  modules?: Readonly<Record<string, string>>
  // The schemas an unqualified type name is looked up in, in order.
  searchPath?: readonly string[]
}

// The module a schema's types are declared in.
export const rustSchemaModule = (
  schema: string,
  context: Pick<RustTypeContext, 'modules'>,
): string => context.modules?.[schema] ?? rustFieldName(schema)

const rootPath = (context: RustTypeContext): string[] =>
  context.root ? [...context.root] : Array.from({ length: context.depth }, () => 'super')

const builtin: Readonly<Record<string, RustType>> = {
  bool: rust.path('bool'),
  int2: rust.path('i16'),
  int4: rust.path('i32'),
  int8: rust.path('i64'),
  float4: rust.path('f32'),
  float8: rust.path('f64'),
  text: rust.path('String'),
  varchar: rust.path('String'),
  bpchar: rust.path('String'),
  name: rust.path('String'),
  bytea: rust.vec(rust.path('u8')),
  oid: rust.path('u32'),
  int2vector: rust.vec(rust.path('i16')),
  oidvector: rust.vec(rust.path('u32')),
}
const values: Readonly<Record<string, string>> = {
  numeric: 'Numeric',
  time: 'Time',
  timetz: 'Timetz',
  point: 'Point',
  line: 'Line',
  lseg: 'Lseg',
  box: 'PgBox',
  path: 'Path',
  polygon: 'Polygon',
  circle: 'Circle',
  uuid: 'Uuid',
  xid: 'Xid',
  cid: 'Cid',
  xid8: 'Xid8',
  money: 'Money',
  char: 'Char',
  tid: 'Tid',
  pg_lsn: 'PgLsn',
  pg_snapshot: 'Snapshot',
  txid_snapshot: 'Snapshot',
  inet: 'Inet',
  cidr: 'Cidr',
  macaddr: 'Macaddr',
  macaddr8: 'Macaddr8',
  bit: 'BitString',
  varbit: 'BitString',
  xml: 'Xml',
  jsonpath: 'Jsonpath',
  tsvector: 'Tsvector',
  tsquery: 'Tsquery',
  aclitem: 'Aclitem',
  refcursor: 'Refcursor',
  regproc: 'OidAlias',
  regprocedure: 'OidAlias',
  regoper: 'OidAlias',
  regoperator: 'OidAlias',
  regclass: 'OidAlias',
  regtype: 'OidAlias',
  regconfig: 'OidAlias',
  regdictionary: 'OidAlias',
  regnamespace: 'OidAlias',
  regrole: 'OidAlias',
  regcollation: 'OidAlias',
  date: 'Date',
  timestamp: 'Timestamp',
  timestamptz: 'Timestamptz',
  interval: 'Interval',
}
// The values module's types that derive `Copy`.
export const rustCopyValues: ReadonlySet<string> = new Set([
  'Time',
  'Timetz',
  'Inet',
  'Cidr',
  'Macaddr',
  'Macaddr8',
  'Timestamptz',
  'Timestamp',
  'Date',
  'Interval',
  'Uuid',
  'Xid',
  'Cid',
  'Xid8',
  'Money',
  'Char',
  'Tid',
  'PgLsn',
  'OidAlias',
  'Point',
  'Line',
  'Lseg',
  'PgBox',
  'Circle',
])
const copyPrimitives: ReadonlySet<string> = new Set([
  'bool',
  'i16',
  'i32',
  'i64',
  'f32',
  'f64',
  'u32',
])

/**
 * Whether a column's or parameter's type is `Copy`, so that a value of it is copied rather than
 * cloned: a primitive, a values type that derives it, a declared type `declaredCopy` says derives
 * it, or an option of one. `values` is the values module's path from the code.
 */
export function rustTypeIsCopy(
  type: RustType,
  values: readonly string[],
  declaredCopy: (type: RustType) => boolean,
): boolean {
  if (type.kind !== 'path') return false
  const [only] = type.path
  if (type.path.length === 1 && only === 'Option' && type.generics?.length === 1)
    return rustTypeIsCopy(type.generics[0]!, values, declaredCopy)
  if (type.generics?.length) return false
  if (type.path.length === 1 && copyPrimitives.has(only!)) return true
  const last = type.path.at(-1)!
  if (rustCopyValues.has(last) && printRustType(type) === printRustType(rust.path(...values, last)))
    return true
  return declaredCopy(type)
}

/**
 * Whether a type the schema modules declare derives `Copy`: an enum's, and a domain's that is an
 * enum of the literals its CHECKs admit, which `literalDomain` says.
 */
export const rustDeclaredCopy =
  (
    catalog: CatalogSnapshot,
    context: RustTypeContext,
    literalDomain: (domain: DomainInfo) => boolean,
  ) =>
  (type: RustType): boolean => {
    const printed = printRustType(type)
    const named = (item: { schema: string; name: string }) =>
      printRustType(rustDeclaredType(item.schema, item.name, context)) === printed
    return (
      catalog.enums.some(named) ||
      catalog.domains.some((item) => named(item) && literalDomain(item))
    )
  }

// Long SQL spellings of built-in types.
const aliases: Readonly<Record<string, string>> = {
  bigint: 'int8',
  boolean: 'bool',
  'character varying': 'varchar',
  character: 'bpchar',
  'double precision': 'float8',
  integer: 'int4',
  real: 'float4',
  smallint: 'int2',
  decimal: 'numeric',
  'bit varying': 'varbit',
  '"char"': 'char',
  'timestamp with time zone': 'timestamptz',
  'timestamp without time zone': 'timestamp',
  'time with time zone': 'timetz',
  'time without time zone': 'time',
}

// The type modifiers inside a name, as in timestamp(3) with time zone, and an interval's fields
// do not change the value.
const builtinName = (name: string): string => {
  const plain = name
    .replace(/\([^)]*\)/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (/^interval(?: |$)/u.test(plain)) return 'interval'
  return aliases[plain] ?? plain
}

const relative = (context: RustTypeContext, ...path: string[]): RustType =>
  rust.path(...rootPath(context), ...path)

// The generated values module, from the code's place.
export const rustValues = (
  context: RustTypeContext,
  name: string,
  ...generics: RustType[]
): RustType => ({
  kind: 'path',
  path: [...rootPath(context), 'pgsid', name],
  ...(generics.length ? { generics } : {}),
})

// A type the generated schema modules declare: by name in its own module, else through its
// schema's module.
export const rustDeclaredType = (
  schema: string,
  name: string,
  context: RustTypeContext,
): RustType =>
  schema === context.schema
    ? rust.path(rustTypeName(name))
    : relative(context, rustSchemaModule(schema, context), rustTypeName(name))

// The module inside a schema's module that declares the row types of its relations, apart from the
// structs of their rows: a value of a row type holds what any row value does, so every field may be
// null and no constraint of the relation narrows it.
export const rustRowTypeModule = 'row_types'

// The relations whose row types the schema modules declare; a sequence's is left out.
export const rustRowTypeRelations = (catalog: CatalogSnapshot): (TableInfo | ViewInfo)[] => [
  ...catalog.tables.filter((table) => table.relkind !== 'S'),
  ...catalog.views,
  ...catalog.materializedViews,
]

// Whether the schema modules declare a relation's row type: they do where each column has a type.
export const rustRowTypeDeclared = (
  relation: TableInfo | ViewInfo,
  catalog: CatalogSnapshot,
): boolean =>
  relation.columns.every((column) => {
    try {
      resolveRustType(column.typeName, catalog, { depth: 0 }, column.typeOid)
      return true
    } catch (cause) {
      if (cause instanceof UnsupportedRustTypeError) return false
      throw cause
    }
  })

// A relation's row type, as the generated schema modules declare it.
export const rustRowType = (schema: string, name: string, context: RustTypeContext): RustType =>
  schema === context.schema
    ? rust.path(rustRowTypeModule, rustTypeName(name))
    : relative(context, rustSchemaModule(schema, context), rustRowTypeModule, rustTypeName(name))

// A composite type: a declared one, or the row type of a relation.
export const rustCompositeType = (
  schema: string,
  name: string,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType =>
  catalog.compositeTypes.some((item) => item.schema === schema && item.name === name)
    ? rustDeclaredType(schema, name, context)
    : rustRowType(schema, name, context)

/**
 * The Rust type of a SQL type, not counting nullability. `pgType` is the catalog's spelling,
 * possibly schema-qualified and with `[]` for an array.
 */
export function resolveRustType(
  pgType: string,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  typeOid?: number,
): RustType {
  if (pgType.endsWith('[]')) {
    const element = resolveRustType(pgType.slice(0, -2), catalog, context)
    return rust.vec(rust.option(element))
  }
  const { schema, name, domain, enumeration, composite, relation, relationFirst } = namedType(
    pgType,
    catalog,
    context,
    typeOid,
  )
  if (domain) return rustDeclaredType(domain.schema, domain.name, context)
  if (enumeration) return rustDeclaredType(enumeration.schema, enumeration.name, context)
  if (composite) return rustDeclaredType(composite.schema, composite.name, context)
  const rowType = (found: TableInfo | ViewInfo): RustType => {
    if (!rustRowTypeDeclared(found, catalog))
      throw new UnsupportedRustTypeError(`Rust has no mapping for PostgreSQL type ${pgType}`)
    return rustRowType(found.schema, found.name, context)
  }
  if (relation && relationFirst) return rowType(relation)
  const range = rangeSubtype(schema, name, catalog)
  if (range) {
    const subtype = resolveRustType(range.subtype, catalog, context)
    return rustValues(context, range.kind === 'range' ? 'Range' : 'Multirange', subtype)
  }
  const alias = builtinName(name)
  if (alias === 'json' || alias === 'jsonb') return rustValues(context, 'Json')
  if (values[alias]) return rustValues(context, values[alias])
  const type = builtin[alias]
  if (type) return type
  if (relation) return rowType(relation)
  throw new UnsupportedRustTypeError(`Rust has no mapping for PostgreSQL type ${pgType}`)
}

export class UnsupportedRustTypeError extends Error {}

// The type a name not of an array names, as the server finds it: a domain, an enum, a composite
// type or a relation's row type the catalog holds, its schema if the name gives one, and its name.
// An unqualified name is the type of the first schema on the search path that has one, as the
// server names a type it would find there unqualified, and a built-in type's before a relation's,
// unless the search path places the relation's schema before pg_catalog, which the server
// otherwise searches first: `relationFirst` says the relation comes before a built-in type.
function namedType(
  pgType: string,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  typeOid?: number,
) {
  const unmodified = pgType.replace(/\([^)]*\)$/u, '')
  // The dots between names, outside the quotes a name with a dot is written in.
  const parts = (unmodified.match(/(?:"(?:[^"]|"")*"|[^."])+/gu) ?? []).map((part) =>
    part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part,
  )
  const [schema, name] =
    parts.length > 1 ? [parts[0], parts.slice(1).join('.')] : [undefined, parts[0]!]
  const visible =
    schema ??
    (context.searchPath ?? ['public']).find((item) =>
      [
        ...catalog.domains,
        ...catalog.enums,
        ...catalog.compositeTypes,
        ...rustRowTypeRelations(catalog),
      ].some((type) => type.schema === item && type.name === name),
    )
  const matches = (item: { schema: string; name: string; oid?: number }) =>
    (typeOid !== undefined && item.oid === typeOid) ||
    (item.name === name && item.schema === visible)
  const relation = rustRowTypeRelations(catalog).find(
    (item) => item.name === name && item.schema === visible,
  )
  const searchPath = context.searchPath ?? ['public']
  return {
    schema,
    name,
    domain: catalog.domains.find(matches),
    enumeration: catalog.enums.find(matches),
    composite: catalog.compositeTypes.find(matches),
    relation,
    relationFirst:
      !!relation &&
      (schema !== undefined ||
        searchPath.indexOf(relation.schema) < searchPath.indexOf('pg_catalog')),
  }
}

/**
 * Whether a type is built from a multirange type a schema declares, which tokio-postgres knows only
 * by its name, so that a value of it is read through a client's types: the type itself, an array's
 * element, a domain's base, a range's subtype, or a field of a composite or a relation's row type.
 */
export function rustDeclaredMultirangeReached(
  pgType: string,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  typeOid?: number,
  seen: Set<string> = new Set(),
): boolean {
  if (pgType.endsWith('[]'))
    return rustDeclaredMultirangeReached(pgType.slice(0, -2), catalog, context, undefined, seen)
  const key = `${typeOid ?? ''} ${pgType}`
  if (seen.has(key)) return false
  seen.add(key)
  const reached = (type: string, oid?: number) =>
    rustDeclaredMultirangeReached(type, catalog, context, oid, seen)
  const { schema, name, domain, enumeration, composite, relation, relationFirst } = namedType(
    pgType,
    catalog,
    context,
    typeOid,
  )
  if (domain) return reached(domain.baseTypeName, domain.baseTypeOid)
  if (enumeration) return false
  if (composite)
    return composite.attributes.some((attribute) => reached(attribute.typeName, attribute.typeOid))
  const row = (found: TableInfo | ViewInfo) =>
    found.columns.some((column) => reached(column.typeName, column.typeOid))
  if (relation && relationFirst) return row(relation)
  const range = rangeSubtype(schema, name, catalog)
  if (range)
    return range.kind === 'range'
      ? reached(range.subtype)
      : catalog.rangeTypes.some(
          (item) =>
            item.multirangeName === name &&
            item.multirangeSchema !== 'pg_catalog' &&
            (schema === undefined || item.multirangeSchema === schema),
        )
  return !!relation && row(relation)
}

// A domain's base type, as the domain's newtype holds it.
export const rustDomainBase = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType => resolveRustType(domain.baseTypeName, catalog, context, domain.baseTypeOid)

export const nullableRustType = (type: RustType, notNull: boolean): RustType =>
  notNull ? type : rust.option(type)

/**
 * A column's Rust type, not counting nullability: an array has the dimension counts its
 * mapping declares, one unless it declares others. One count is nested vectors of that depth,
 * several the dimension enum of those counts.
 */
export function resolveRustColumnType(
  column: { typeName: string; typeOid: number },
  dimensions: number | readonly number[] | undefined,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType {
  if (dimensions === undefined || !column.typeName.endsWith('[]'))
    return resolveRustType(column.typeName, catalog, context, column.typeOid)
  const counts = [...new Set(typeof dimensions === 'number' ? [dimensions] : dimensions)].sort(
    (left, right) => left - right,
  )
  const element = rust.option(resolveRustType(column.typeName.slice(0, -2), catalog, context))
  if (counts.length > 1) return rustValues(context, `Array${counts.join('Or')}`, element)
  if (counts[0] === 1) return rust.vec(element)
  return rustValues(context, `D${counts[0]}`, element)
}
