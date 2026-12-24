import type { CatalogSnapshot, DomainInfo, TableInfo, ViewInfo } from '../../catalog/types.js'
import { rangeSubtype } from '../shared/range-subtype.js'
import { rangeSupport } from '../shared/range-support.js'
import { parsedUnderSettings } from '../shared/settings-read.js'
import { oidAliasTypes } from '../../catalog/oid-alias-constant-storage.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import { isRustStd, printRustType, rust, type RustAttribute, type RustType } from './ast.js'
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
  text: rust.std('String'),
  varchar: rust.std('String'),
  bpchar: rust.std('String'),
  name: rust.std('String'),
  bytea: rust.vec(rust.path('u8')),
}
const values: Readonly<Record<string, string>> = {
  numeric: 'Numeric',
  time: 'Time',
  timetz: 'Timetz',
  point: 'Point',
  line: 'Line',
  lseg: 'Lseg',
  box: 'Box',
  path: 'Path',
  polygon: 'Polygon',
  circle: 'Circle',
  uuid: 'Uuid',
  oid: 'Oid',
  xid: 'Xid',
  cid: 'Cid',
  xid8: 'Xid8',
  money: 'Money',
  char: 'Char',
  tid: 'Tid',
  pg_lsn: 'PgLsn',
  pg_snapshot: 'PgSnapshot',
  txid_snapshot: 'TxidSnapshot',
  int2vector: 'Int2vector',
  oidvector: 'Oidvector',
  inet: 'Inet',
  cidr: 'Cidr',
  macaddr: 'Macaddr',
  macaddr8: 'Macaddr8',
  bit: 'Bit',
  varbit: 'Varbit',
  xml: 'Xml',
  json: 'Json',
  jsonb: 'Jsonb',
  jsonpath: 'Jsonpath',
  tsvector: 'Tsvector',
  tsquery: 'Tsquery',
  aclitem: 'Aclitem',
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
  'Oid',
  'Xid',
  'Cid',
  'Xid8',
  'Money',
  'Char',
  'Tid',
  'PgLsn',
  'Point',
  'Line',
  'Lseg',
  'Box',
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
  if (isRustStd(type, 'Option') && type.generics?.length === 1)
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

// The runtime crate, by its global path, which no module of the project's own shadows.
export const rustRuntime: readonly string[] = ['', 'pgsid']

/** What an array type of any dimension counts over an element type is, as a function takes it. */
export const rustArrayBound = (element: RustType): RustType => ({
  kind: 'impl',
  bounds: [
    {
      kind: 'path',
      path: [...rustRuntime, 'array', 'AnyArray'],
      generics: [{ kind: 'binding', name: 'Item', type: element }],
    },
  ],
})

// The dimension counts a union of arrays is named by, `Array1Or2` for one or two; none for a name
// of another type.
export const rustDimensionCounts = (name: string): number[] | null => {
  const counts = name.startsWith('Array') ? name.slice('Array'.length).split('Or') : []
  return counts.length > 1 && counts.every((count) => /^\d$/u.test(count))
    ? counts.map(Number)
    : null
}

// What is generated for the project beside the runtime crate's values, from the code's place.
export const rustProjectPath = (context: RustTypeContext, ...names: string[]): string[] => [
  ...rootPath(context),
  'pgsid',
  ...names,
]

// A value's type: the runtime crate's, or the project's own where it is generated for the project.
export const rustValues = (
  context: RustTypeContext,
  name: string,
  ...generics: RustType[]
): RustType => ({
  kind: 'path',
  path:
    rustDimensionCounts(name) || name === 'parameters'
      ? rustProjectPath(context, name)
      : [...rustRuntime, name],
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

// The module that declares the markers of range types: the crate's holds those of PostgreSQL's own types, and
// one inside a schema's module those of the schema's.
export const rustRangeTypeModule = 'range_types'

// The names the crate has for PostgreSQL's own range and multirange types.
const builtinRanges: Readonly<Record<string, string>> = {
  int4range: 'Int4Range',
  int8range: 'Int8Range',
  numrange: 'NumRange',
  daterange: 'DateRange',
  tsrange: 'TsRange',
  tstzrange: 'TstzRange',
  int4multirange: 'Int4Multirange',
  int8multirange: 'Int8Multirange',
  nummultirange: 'NumMultirange',
  datemultirange: 'DateMultirange',
  tsmultirange: 'TsMultirange',
  tstzmultirange: 'TstzMultirange',
}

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

// The values without a `PartialEq`: the server has no equality of a geometric type that is the
// values' own, it calls two queries equal that differ, and has none of xml, json, a jsonpath, a snapshot
// or a refcursor. That of an object's alias and of an aclitem compares identifiers the values may lack.
const unequalValues: ReadonlySet<string> = new Set([
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
  'tsquery',
  'xml',
  'json',
  'jsonpath',
  'pg_snapshot',
  'txid_snapshot',
  'refcursor',
  'aclitem',
  ...oidAliasTypes.map((type) => type.slice('pg_catalog.'.length)),
])

/** The derive attribute of a generated type, without `PartialEq` where a type it holds has none. */
export function rustValueDerive(
  held: readonly RustType[],
  ...names: readonly string[]
): RustAttribute {
  const unequal = (type: RustType): boolean =>
    type.kind === 'path' && (type.unequal === true || (type.generics ?? []).some(unequal))
  return rust.derive(...names.filter((name) => name !== 'PartialEq' || !held.some(unequal)))
}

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
    return rustArray(pgType.slice(0, -2), 1, catalog, context)
  }
  const {
    schema,
    name,
    builtin: isBuiltin,
    domain,
    enumeration,
    composite,
    relation,
  } = namedType(pgType, catalog, typeOid)
  // A declared type has no equality where a value of it holds one of a type that has none.
  const held = (type: RustType): RustType =>
    type.kind === 'path' && unequalReached(pgType, catalog, typeOid)
      ? { ...type, unequal: true }
      : type
  if (domain) return held(rustDeclaredType(domain.schema, domain.name, context))
  if (enumeration) return rustDeclaredType(enumeration.schema, enumeration.name, context)
  if (composite) return held(rustDeclaredType(composite.schema, composite.name, context))
  const rowType = (found: TableInfo | ViewInfo): RustType => {
    if (!rustRowTypeDeclared(found, catalog))
      throw new UnsupportedRustTypeError(`Rust has no mapping for PostgreSQL type ${pgType}`)
    return held(rustRowType(found.schema, found.name, context))
  }
  if (relation) return rowType(relation)
  const range = rangeSupport(schema, name, catalog)
  if (range) {
    // A range type over one that has no mapping has none either.
    resolveRustType(range.subtype, catalog, context)
    const type = isBuiltin
      ? rustValues(context, builtinRanges[name]!)
      : rustDeclaredType(schema!, name, context)
    return range.unchecked !== null && type.kind === 'path' ? { ...type, unequal: true } : type
  }
  const alias = isBuiltin ? builtinName(name) : ''
  if (values[alias])
    return {
      ...rustValues(context, values[alias]),
      ...(unequalValues.has(alias) ? { unequal: true } : {}),
    }
  const type = builtin[alias]
  if (type) return type
  throw new UnsupportedRustTypeError(`Rust has no mapping for PostgreSQL type ${pgType}`)
}

export class UnsupportedRustTypeError extends Error {}

/** An array type of a dimension count, or of the enum's of several, over an element type. */
function rustArray(
  element: string,
  dimensions: number | readonly number[],
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType {
  const item = resolveRustType(element, catalog, context)
  const type =
    typeof dimensions === 'number'
      ? rustValues(context, 'PgArray', item, { kind: 'number', value: dimensions })
      : rustValues(context, `Array${dimensions.join('Or')}`, item)
  return type.kind === 'path' && unequalElement(element, catalog)
    ? { ...type, unequal: true }
    : type
}

// Whether an array of a type has no equality: where the type has none, and of a composite, whose fields the
// values do not compare.
function unequalElement(
  pgType: string,
  catalog: CatalogSnapshot,
  seen: ReadonlySet<DomainInfo> = new Set(),
): boolean {
  if (pgType.endsWith('[]')) return unequalElement(pgType.slice(0, -2), catalog, seen)
  const { schema, name, domain, composite, relation, builtin } = namedType(pgType, catalog)
  if (domain)
    return (
      !seen.has(domain) && unequalElement(domain.baseTypeName, catalog, new Set([...seen, domain]))
    )
  return (
    composite !== undefined ||
    relation !== undefined ||
    uncheckedRange({ schema, name }, catalog) ||
    (builtin && unequalValues.has(builtinName(name)))
  )
}

// Whether a type is a range or multirange type whose values have no operators.
const uncheckedRange = (
  { schema, name }: { schema?: string | undefined; name: string },
  catalog: CatalogSnapshot,
): boolean => (rangeSupport(schema, name, catalog)?.unchecked ?? null) !== null

const textTypes: ReadonlySet<string> = new Set(['text', 'varchar', 'bpchar', 'name'])

/** The text type a type is, or is a domain over; null for any other. */
export function rustTextType(
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): string | null {
  const seen = new Set<DomainInfo>()
  for (;;) {
    if (pgType.endsWith('[]')) return null
    const { name, domain, builtin } = namedType(pgType, catalog, typeOid)
    if (!domain) {
      const spelled = builtinName(name)
      return builtin && textTypes.has(spelled) ? spelled : null
    }
    if (seen.has(domain)) return null
    seen.add(domain)
    pgType = domain.baseTypeName
    typeOid = domain.baseTypeOid
  }
}

/** Whether a type is an array of text, or a domain over one, whose values have one collation. */
export const rustTextArray = (
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): boolean => rustArrayText(pgType, catalog, typeOid) !== null

// The text type an array type, or a domain over one, has elements of; null for any other.
function rustArrayText(pgType: string, catalog: CatalogSnapshot, typeOid?: number): string | null {
  const seen = new Set<DomainInfo>()
  for (;;) {
    if (pgType.endsWith('[]')) return rustTextType(pgType.slice(0, -2), catalog)
    const { domain } = namedType(pgType, catalog, typeOid)
    if (!domain || seen.has(domain)) return null
    seen.add(domain)
    pgType = domain.baseTypeName
    typeOid = domain.baseTypeOid
  }
}

// The type a name not of an array names: a domain, an enum, a composite type or a relation's row
// type the catalog holds, its schema if the name gives one, and its name. A name is read as the
// snapshot prints it: a type of the deployment qualified by its schema, an unqualified one
// pg_catalog's, whatever a schema of the deployment holds of that name.
function namedType(pgType: string, catalog: CatalogSnapshot, typeOid?: number) {
  const { schema, name } = splitQualifiedName(pgType.replace(/\([^)]*\)$/u, ''))
  const matches = (item: { schema: string; name: string; oid?: number }) =>
    (typeOid !== undefined && item.oid === typeOid) ||
    (item.name === name && item.schema === schema)
  return {
    schema,
    name,
    builtin: schema === undefined || schema === 'pg_catalog',
    domain: catalog.domains.find(matches),
    enumeration: catalog.enums.find(matches),
    composite: catalog.compositeTypes.find(matches),
    relation: rustRowTypeRelations(catalog).find(
      (item) => item.name === name && item.schema === schema,
    ),
  }
}

// The type a type reaches that `found` tells: the type itself, an array's element, a domain's base,
// a range's subtype, or a field of a composite or a relation's row type.
function typeReached(
  pgType: string,
  catalog: CatalogSnapshot,
  found: (named: ReturnType<typeof namedType>) => boolean,
  typeOid?: number,
  // Whether an array of an element type is one the caller asks for.
  array: (element: string) => boolean = () => false,
  seen: Set<string> = new Set(),
): boolean {
  if (pgType.endsWith('[]'))
    return (
      array(pgType.slice(0, -2)) ||
      typeReached(pgType.slice(0, -2), catalog, found, undefined, array, seen)
    )
  const key = `${typeOid ?? ''} ${pgType}`
  if (seen.has(key)) return false
  seen.add(key)
  const reached = (type: string, oid?: number) =>
    typeReached(type, catalog, found, oid, array, seen)
  const named = namedType(pgType, catalog, typeOid)
  const { schema, name, domain, enumeration, composite, relation } = named
  if (domain) return reached(domain.baseTypeName, domain.baseTypeOid)
  if (enumeration) return false
  if (composite)
    return composite.attributes.some((attribute) => reached(attribute.typeName, attribute.typeOid))
  if (relation) return relation.columns.some((column) => reached(column.typeName, column.typeOid))
  if (found(named)) return true
  const range = rangeSubtype(schema, name, catalog)
  return range !== null && range !== undefined && reached(range.subtype)
}

/**
 * Whether a type is built from a multirange type a schema declares, which tokio-postgres knows only
 * by its name, so that a value of it is read through a client's types.
 */
export const rustDeclaredMultirangeReached = (
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): boolean =>
  typeReached(
    pgType,
    catalog,
    ({ schema, name }) =>
      catalog.rangeTypes.some(
        (item) => item.multirangeName === name && item.multirangeSchema === schema,
      ),
    typeOid,
  )

// The text type the bounds of a range type or a multirange type are, or are arrays of; null for any other.
export function rustTextRange(
  schema: string | undefined,
  name: string,
  catalog: CatalogSnapshot,
): string | null {
  const subtype = rangeSubtype(schema, name, catalog)?.subtype
  return subtype === undefined
    ? null
    : (rustTextType(subtype, catalog) ?? rustArrayText(subtype, catalog))
}

/** Whether no setting changes how the text of a value of a type is read, as far as its type tells. */
export function rustTextSettled(
  pgType: string,
  catalog: CatalogSnapshot,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  // Whether NULL without quotes is a NULL element is a setting's.
  if (pgType.endsWith('[]')) return false
  if (seen.has(pgType)) return true
  const inner = new Set([...seen, pgType])
  const { schema, name, builtin, domain, enumeration, composite, relation } = namedType(
    pgType,
    catalog,
  )
  if (enumeration) return true
  if (domain) return !domain.checks.length && rustTextSettled(domain.baseTypeName, catalog, inner)
  if (composite || relation) return false
  const range = rangeSubtype(schema, name, catalog)
  if (range) return rustTextSettled(range.subtype, catalog, inner)
  return builtin && !parsedUnderSettings.has(builtinName(name))
}

// The values that carry settings of the server, which the client gives as it reads them; an array of
// text does too, and a range of either.
const carryingValues: ReadonlySet<string> = new Set([
  'tsvector',
  'tsquery',
  'xml',
  'json',
  'jsonb',
  'jsonpath',
  'aclitem',
])

/** Whether a value of the type is or holds one that carries settings of the server. */
export const rustEncodedReached = (
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): boolean =>
  typeReached(
    pgType,
    catalog,
    ({ schema, name, builtin }) =>
      (builtin && carryingValues.has(builtinName(name))) ||
      rustTextRange(schema, name, catalog) !== null,
    typeOid,
    (element) => rustTextType(element, catalog) !== null,
  )

/** Whether a value of the type is or holds xml. */
export const rustXmlReached = (
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): boolean =>
  typeReached(
    pgType,
    catalog,
    ({ name, builtin }) => builtin && builtinName(name) === 'xml',
    typeOid,
  )

const unequalReached = (pgType: string, catalog: CatalogSnapshot, typeOid?: number): boolean =>
  typeReached(
    pgType,
    catalog,
    ({ schema, name, builtin }) =>
      (builtin && unequalValues.has(builtinName(name))) ||
      uncheckedRange({ schema, name }, catalog),
    typeOid,
    (element) => unequalElement(element, catalog),
  )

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
 * mapping declares, one unless it declares others, several of them as the enum of those counts.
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
  return rustArray(
    column.typeName.slice(0, -2),
    counts.length > 1 ? counts : counts[0]!,
    catalog,
    context,
  )
}
