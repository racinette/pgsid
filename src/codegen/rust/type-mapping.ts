import type { CatalogSnapshot, DomainInfo, TableInfo, ViewInfo } from '../../catalog/types.js'
import { rangeSubtype } from '../shared/range-subtype.js'
import { printedTypeName, rangeSupport } from '../shared/range-support.js'
import {
  builtinTypeName,
  builtinTypeOperators,
  domainChain,
  parsingReadsSettings,
  typeModifiers,
  typeOperators,
  type TypeRules,
} from '../shared/type-operators.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import {
  isRustStd,
  printRustType,
  rust,
  type RustAttribute,
  type RustExpression,
  type RustType,
} from './ast.js'
import { externalType, parsesHere } from '../shared/external-types.js'
import { domainSet, type LiteralSet } from '../shared/literal-sets.js'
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
 * Whether a type the schema modules declare derives `Copy`: an enum's, and a domain's that is
 * one of the values its CHECKs admit, or is over a type that does.
 */
export const rustDeclaredCopy =
  (catalog: CatalogSnapshot, context: RustTypeContext) =>
  (type: RustType): boolean => {
    const printed = printRustType(type)
    const named = (item: { schema: string; name: string }) =>
      printRustType(rustDeclaredType(item.schema, item.name, context)) === printed
    if (catalog.enums.some(named)) return true
    const domain = catalog.domains.find(named)
    return domain !== undefined && rustDomainIsCopy(domain, catalog)
  }

const rustDomainIsCopy = (domain: DomainInfo, catalog: CatalogSnapshot): boolean => {
  const chain = domainChain(domain, catalog)
  if (domainSet(domain, catalog)) return true
  const { baseTypeName, baseTypeOid } = chain.at(-1)!
  return (
    !baseTypeName.endsWith('[]') &&
    (namedType(baseTypeName, catalog, baseTypeOid).enumeration !== undefined ||
      rustTypeIsCopy(
        resolveRustType(baseTypeName, catalog, { depth: 0 }, baseTypeOid),
        rustRuntime,
        () => false,
      ))
  )
}

// The built-in types whose Rust types have equality alone of Rust's comparisons, and are not serialized.
const equalAlone: ReadonlySet<string> = new Set(['uuid', 'oid', 'xid', 'cid', 'xid8'])

/** What a domain's type derives, and what else of the traits of the type beneath it `domain_type!` gives it. */
export function rustDomainTraits(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
): { readonly derived: readonly string[]; readonly forwarded: readonly string[] } {
  const chain = domainChain(domain, catalog)
  const shown = ['Debug', 'Clone', ...(rustDomainIsCopy(domain, catalog) ? ['Copy'] : [])]
  const { baseTypeName, baseTypeOid } = chain.at(-1)!
  const named = baseTypeName.endsWith('[]') ? null : namedType(baseTypeName, catalog, baseTypeOid)
  const builtin = named?.builtin ? builtinTypeName(named.name) : null
  if (builtin && equalAlone.has(builtin))
    return { derived: [...shown, 'PartialEq'], forwarded: ['Display'] }
  if (builtin === 'float4' || builtin === 'float8')
    return { derived: [...shown, 'PartialEq', 'PartialOrd'], forwarded: ['Display', 'Serialize'] }
  const operators = typeOperators(baseTypeName, { catalog })
  return {
    derived: [
      ...shown,
      ...(operators === 'none' ? [] : ['PartialEq', 'Eq', 'Hash']),
      ...(operators === 'order' || operators === 'text' ? ['PartialOrd', 'Ord'] : []),
    ],
    // What holds a value of an external type has no text.
    forwarded: !parsesHere(baseTypeName, catalog)
      ? []
      : [
          ...(builtin === 'bytea' ? [] : ['Display']),
          'Serialize',
          ...(operators === 'text' ? ['Text'] : []),
        ],
  }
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

/** The rules of a project's types, whose domains' checks may read any setting. */
export const rustTypeRules = (catalog: CatalogSnapshot): TypeRules => ({
  catalog,
  textArrays: 'any',
  domainReadsSettings: (domain) =>
    domainChain(domain, catalog).some((layer) => layer.checks.length > 0),
})

// Whether the values of a type have no equality.
const unequalType = (pgType: string, catalog: CatalogSnapshot): boolean =>
  typeOperators(pgType, { catalog }) === 'none'

/** Whether the server reads a value of the type, or the elements of its arrays, under a type modifier. */
export const rustModifiedType = (pgType: string, typeMod: number): boolean => {
  const { schema, name } = splitQualifiedName(pgType.replace(/(\[\])+$/u, ''))
  return (
    typeMod >= 0 &&
    (schema === undefined || schema === 'pg_catalog') &&
    typeModifiers.has(builtinTypeName(name))
  )
}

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
  const held = (of: { schema: string; name: string }, type: RustType): RustType =>
    type.kind === 'path' && unequalType(printedTypeName(of), catalog)
      ? { ...type, unequal: true }
      : type
  if (domain) return held(domain, rustDeclaredType(domain.schema, domain.name, context))
  if (enumeration) return rustDeclaredType(enumeration.schema, enumeration.name, context)
  if (composite) return held(composite, rustDeclaredType(composite.schema, composite.name, context))
  const rowType = (found: TableInfo | ViewInfo): RustType => {
    if (!rustRowTypeDeclared(found, catalog))
      throw new UnsupportedRustTypeError(`Rust has no mapping for PostgreSQL type ${pgType}`)
    return held(found, rustRowType(found.schema, found.name, context))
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
  const alias = isBuiltin ? builtinTypeName(name) : ''
  if (values[alias])
    return {
      ...rustValues(context, values[alias]),
      ...(builtinTypeOperators.get(alias) === 'none' ? { unequal: true } : {}),
    }
  const type = builtin[alias]
  if (type) return type
  const external = externalType(pgType, catalog)
  if (external) {
    const found = external.builtin
      ? rustValues(context, rustTypeName(external.name))
      : rustDeclaredType(external.schema, external.name, context)
    return found.kind === 'path' ? { ...found, unequal: true } : found
  }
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
  return type.kind === 'path' && unequalType(element, catalog) ? { ...type, unequal: true } : type
}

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
      const spelled = builtinTypeName(name)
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

/** The text type an array type, or a domain over one, has elements of; null for any other. */
export function rustArrayText(
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): string | null {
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
  // Whether an array of an element type, or a composite with a field of a type, is one the caller asks for.
  holder: (part: string, typeOid?: number) => boolean = () => false,
  seen: Set<string> = new Set(),
): boolean {
  if (pgType.endsWith('[]'))
    return (
      holder(pgType.slice(0, -2)) ||
      typeReached(pgType.slice(0, -2), catalog, found, undefined, holder, seen)
    )
  const key = `${typeOid ?? ''} ${pgType}`
  if (seen.has(key)) return false
  seen.add(key)
  const reached = (type: string, oid?: number) =>
    typeReached(type, catalog, found, oid, holder, seen)
  const named = namedType(pgType, catalog, typeOid)
  const { schema, name, domain, enumeration, composite, relation } = named
  if (domain) return reached(domain.baseTypeName, domain.baseTypeOid)
  if (enumeration) return false
  const fields = composite?.attributes ?? relation?.columns
  if (fields)
    return fields.some(
      (field) => holder(field.typeName, field.typeOid) || reached(field.typeName, field.typeOid),
    )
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
export const rustTextSettled = (pgType: string, catalog: CatalogSnapshot): boolean =>
  !parsingReadsSettings(pgType, rustTypeRules(catalog))

/** The domain a name names, or an OID. */
export const rustDomain = (
  pgType: string,
  catalog: CatalogSnapshot,
  typeOid?: number,
): DomainInfo | undefined =>
  pgType.endsWith('[]') ? undefined : namedType(pgType, catalog, typeOid).domain

// The values that carry settings of the server, which the client gives as it reads them; an array of
// text does too, a composite with a field of text, and a range of any of them.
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
      (builtin && carryingValues.has(builtinTypeName(name))) ||
      rustTextRange(schema, name, catalog) !== null,
    typeOid,
    (part, oid) => rustTextType(part, catalog, oid) !== null,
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
    ({ name, builtin }) => builtin && builtinTypeName(name) === 'xml',
    typeOid,
  )

// A domain's base type, as the domain's newtype holds it.
export const rustDomainBase = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
): RustType =>
  resolveRustColumnType(
    { typeName: domain.baseTypeName, typeOid: domain.baseTypeOid },
    domain.arrayDimensions,
    catalog,
    context,
  )

/**
 * How a reference to a value of a domain gives one to the value beneath it: through the type of each domain it
 * is over, down to the base type of the last, or as the value a domain of a list of them gives.
 */
export const rustDomainAccess =
  (domain: DomainInfo, catalog: CatalogSnapshot): ((value: RustExpression) => RustExpression) =>
  (value) => {
    const set = domainSet(domain, catalog)
    if (set) return rustSetAccess(rustSetIsText(set, domain, catalog))(value)
    return domainChain(domain, catalog).reduce(
      (inner) =>
        rust.reference(rust.call(rust.expressionPath(...rustRuntime, 'element', 'beneath'), inner)),
      value,
    )
  }

/** How a reference to a value of a list gives the one beneath: a string is a reference already, any other a copy. */
export const rustSetAccess =
  (text: boolean): ((value: RustExpression) => RustExpression) =>
  (value) =>
    text ? rust.reference(rust.method(value, 'value')) : rust.method(value, 'value')

/** Whether the values of a domain's list are strings, not integers or an enum's labels. */
export const rustSetIsText = (
  set: LiteralSet,
  domain: DomainInfo,
  catalog: CatalogSnapshot,
): boolean =>
  set.kind === 'string' &&
  !namedType(domainChain(domain, catalog).at(-1)!.baseTypeName, catalog).enumeration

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
