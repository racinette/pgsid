import ts from 'typescript'
import { typescriptValuesModule } from '../runtime-package.js'
import { factory, printNode } from '../ast.js'
import { generatedHeaderLine } from '../../generated-header.js'
import type { CatalogSnapshot, DomainInfo } from '../../../catalog/types.js'
import type { DescribedType } from '../../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../../postgres/builtins/inventory.js'
import {
  columnCollation,
  compositeFieldCollation,
  type ColumnCollation,
} from '../../shared/column-collations.js'
import { printedTypeName, rangeSupport, type RangeOrders } from '../../shared/range-support.js'
import { splitQualifiedName } from '../../../catalog/qualified-name.js'

// Generated queries exchange every value with the server as text the driver leaves untouched, so
// each PostgreSQL type has one public TypeScript shape and native conversions to and from it.
export type TypescriptCodec =
  | { kind: 'scalar'; name: TypescriptScalarCodec }
  | {
      kind: 'array'
      element: TypescriptCodec
      // The element type's SQL name.
      type: string
      // Whether the elements are text, whose encoding and collation the array carries, and the
      // collation of an output, where it is known.
      text: boolean
      collation?: ColumnCollation
      delimiter: string
      // The dimension counts the value may have, ascending, and where they were declared.
      dimensions: readonly number[]
      setting: string
    }
  | TypescriptRangeCodec
  | TypescriptCompositeCodec

export interface TypescriptCompositeCodec {
  kind: 'composite'
  // The type's SQL name, and whether it is the row type of a relation.
  type: string
  row: boolean
  fields: readonly {
    name: string
    // The SQL name of the field's type.
    type: string
    codec: TypescriptCodec
    // Whether the field is text, whose encoding the composite carries.
    text: boolean
  }[]
}

export interface TypescriptRangeCodec {
  kind: 'range' | 'multirange'
  element: TypescriptCodec
  // The SQL names of the type and of the range type, which a multirange type is of.
  type: string
  range: string
  // Whether only the server orders the bounds.
  unchecked: boolean
  // The collation the bounds are ordered under, where the subtype has one.
  collation: ColumnCollation | null
}

export type TypescriptScalarCodec =
  | 'Bool'
  | 'Int2'
  | 'Int4'
  | 'Int8'
  | 'Oid'
  | 'Xid'
  | 'Cid'
  | 'Xid8'
  | 'Float'
  | 'Float4'
  | 'Numeric'
  | 'Text'
  | 'Bytea'
  | 'Uuid'
  | 'Json'
  | 'Jsonb'
  | 'Date'
  | 'Timestamp'
  | 'Timestamptz'
  | 'Time'
  | 'Timetz'
  | 'Interval'
  | 'Inet'
  | 'Cidr'
  | 'Macaddr'
  | 'Macaddr8'
  | 'Money'
  | 'Bit'
  | 'Varbit'
  | 'Point'
  | 'Line'
  | 'Lseg'
  | 'Box'
  | 'Path'
  | 'Polygon'
  | 'Circle'
  | 'Tsvector'
  | 'Tsquery'
  | 'Xml'
  | 'Char'
  | 'PgLsn'
  | 'Tid'
  | 'PgSnapshot'
  | 'TxidSnapshot'
  | 'Jsonpath'
  | 'Refcursor'
  | 'Int2vector'
  | 'Oidvector'
  | 'Aclitem'
  | 'Regclass'
  | 'Regcollation'
  | 'Regconfig'
  | 'Regdictionary'
  | 'Regnamespace'
  | 'Regoper'
  | 'Regoperator'
  | 'Regproc'
  | 'Regprocedure'
  | 'Regrole'
  | 'Regtype'

export const typescriptScalarTypes: Readonly<Record<TypescriptScalarCodec, string>> = {
  Bool: 'boolean',
  Int2: '_PgsidPg.Int2',
  Int4: '_PgsidPg.Int4',
  Int8: '_PgsidPg.Int8',
  Oid: '_PgsidPg.Oid',
  Xid: '_PgsidPg.Xid',
  Cid: '_PgsidPg.Cid',
  Xid8: '_PgsidPg.Xid8',
  Float: 'number',
  Float4: '_PgsidPg.Float4',
  Numeric: '_PgsidPg.Numeric',
  Text: 'string',
  Bytea: 'globalThis.Uint8Array',
  Uuid: '_PgsidPg.Uuid',
  Json: '_PgsidPg.Json',
  Jsonb: '_PgsidPg.Jsonb',
  Date: '_PgsidPg.Date',
  Timestamp: '_PgsidPg.Timestamp',
  Timestamptz: '_PgsidPg.Timestamptz',
  Time: '_PgsidPg.Time',
  Timetz: '_PgsidPg.Timetz',
  Interval: '_PgsidPg.Interval',
  Inet: '_PgsidPg.Inet',
  Cidr: '_PgsidPg.Cidr',
  Macaddr: '_PgsidPg.Macaddr',
  Macaddr8: '_PgsidPg.Macaddr8',
  Money: '_PgsidPg.Money',
  Bit: '_PgsidPg.Bit',
  Varbit: '_PgsidPg.Varbit',
  Point: '_PgsidPg.Point',
  Line: '_PgsidPg.Line',
  Lseg: '_PgsidPg.Lseg',
  Box: '_PgsidPg.Box',
  Path: '_PgsidPg.Path',
  Polygon: '_PgsidPg.Polygon',
  Circle: '_PgsidPg.Circle',
  Tsvector: '_PgsidPg.Tsvector',
  Tsquery: '_PgsidPg.Tsquery',
  Xml: '_PgsidPg.Xml',
  Char: '_PgsidPg.Char',
  PgLsn: '_PgsidPg.PgLsn',
  Tid: '_PgsidPg.Tid',
  PgSnapshot: '_PgsidPg.PgSnapshot',
  TxidSnapshot: '_PgsidPg.TxidSnapshot',
  Jsonpath: '_PgsidPg.Jsonpath',
  Refcursor: '_PgsidPg.Refcursor',
  Int2vector: '_PgsidPg.Int2vector',
  Oidvector: '_PgsidPg.Oidvector',
  Aclitem: '_PgsidPg.Aclitem',
  Regclass: '_PgsidPg.Regclass',
  Regcollation: '_PgsidPg.Regcollation',
  Regconfig: '_PgsidPg.Regconfig',
  Regdictionary: '_PgsidPg.Regdictionary',
  Regnamespace: '_PgsidPg.Regnamespace',
  Regoper: '_PgsidPg.Regoper',
  Regoperator: '_PgsidPg.Regoperator',
  Regproc: '_PgsidPg.Regproc',
  Regprocedure: '_PgsidPg.Regprocedure',
  Regrole: '_PgsidPg.Regrole',
  Regtype: '_PgsidPg.Regtype',
}

// The value types generated declarations name are the runtime package's, through the namespace of their
// module, whose name starts with an underscore, which no name of a table, enum or domain does. It is
// imported for its types alone, so that it loads nothing.
const valuesNamespace = '_PgsidPg'

// The name a json or jsonb scalar's class is written by, or null for any other codec.
export const typescriptJsonClass = (codec: TypescriptCodec | null): 'Json' | 'Jsonb' | null =>
  codec?.kind === 'scalar' && (codec.name === 'Json' || codec.name === 'Jsonb') ? codec.name : null

// The class of json or jsonb over a schema's type.
export const typescriptJsonContainer = (
  name: 'Json' | 'Jsonb',
  type: ts.TypeNode,
): ts.TypeReferenceNode =>
  factory.createTypeReferenceNode(
    factory.createQualifiedName(factory.createIdentifier(valuesNamespace), name),
    [type],
  )

// Whether a type is one of the two, and the name of its class.
export const typescriptJsonContainerClass = (type: ts.TypeNode): 'Json' | 'Jsonb' | null =>
  ts.isTypeReferenceNode(type) &&
  ts.isQualifiedName(type.typeName) &&
  ts.isIdentifier(type.typeName.left) &&
  type.typeName.left.text === valuesNamespace &&
  (type.typeName.right.text === 'Json' || type.typeName.right.text === 'Jsonb') &&
  type.typeArguments?.length === 1
    ? type.typeName.right.text
    : null

// The import of the value types a printed module names, which goes after the header the module opens
// with, or first in source without one.
export const withTypescriptValueTypes = (source: string): string => {
  if (!new RegExp(`\\b${valuesNamespace}\\b`, 'u').test(source)) return source
  const imports = `${printNode(
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        true,
        undefined,
        factory.createNamespaceImport(factory.createIdentifier(valuesNamespace)),
      ),
      factory.createStringLiteral(typescriptValuesModule),
    ),
  )}\n`
  const header = `${generatedHeaderLine('typescript')}\n`
  return source.startsWith(header)
    ? `${header}${imports}${source.slice(header.length)}`
    : `${imports}${source}`
}

const builtinCodecs: Readonly<Record<string, TypescriptScalarCodec>> = {
  bool: 'Bool',
  int2: 'Int2',
  int4: 'Int4',
  oid: 'Oid',
  xid: 'Xid',
  cid: 'Cid',
  int8: 'Int8',
  xid8: 'Xid8',
  float4: 'Float4',
  float8: 'Float',
  numeric: 'Numeric',
  bytea: 'Bytea',
  uuid: 'Uuid',
  json: 'Json',
  jsonb: 'Jsonb',
  date: 'Date',
  timestamp: 'Timestamp',
  'timestamp without time zone': 'Timestamp',
  timestamptz: 'Timestamptz',
  'timestamp with time zone': 'Timestamptz',
  time: 'Time',
  'time without time zone': 'Time',
  timetz: 'Timetz',
  'time with time zone': 'Timetz',
  interval: 'Interval',
  inet: 'Inet',
  cidr: 'Cidr',
  macaddr: 'Macaddr',
  macaddr8: 'Macaddr8',
  money: 'Money',
  bit: 'Bit',
  varbit: 'Varbit',
  'bit varying': 'Varbit',
  point: 'Point',
  line: 'Line',
  lseg: 'Lseg',
  box: 'Box',
  path: 'Path',
  polygon: 'Polygon',
  circle: 'Circle',
  tsvector: 'Tsvector',
  tsquery: 'Tsquery',
  xml: 'Xml',
  char: 'Char',
  pg_lsn: 'PgLsn',
  tid: 'Tid',
  pg_snapshot: 'PgSnapshot',
  txid_snapshot: 'TxidSnapshot',
  jsonpath: 'Jsonpath',
  refcursor: 'Refcursor',
  int2vector: 'Int2vector',
  oidvector: 'Oidvector',
  aclitem: 'Aclitem',
  regclass: 'Regclass',
  regcollation: 'Regcollation',
  regconfig: 'Regconfig',
  regdictionary: 'Regdictionary',
  regnamespace: 'Regnamespace',
  regoper: 'Regoper',
  regoperator: 'Regoperator',
  regproc: 'Regproc',
  regprocedure: 'Regprocedure',
  regrole: 'Regrole',
  regtype: 'Regtype',
}

// Long SQL spellings of the temporal types and of varbit name the same built-in types.
const aliasNames: Readonly<Record<string, string>> = {
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
  'bit varying': 'varbit',
}

const aliases: Readonly<Record<string, string>> = {
  bigint: 'int8',
  boolean: 'bool',
  'double precision': 'float8',
  integer: 'int4',
  real: 'float4',
  smallint: 'int2',
  decimal: 'numeric',
}

// Type modifiers can sit inside a name, as in timestamp(3) with time zone, and an interval can
// carry its fields; neither changes the wire value.
export const typescriptBuiltinName = (type: string): string => {
  const unmodified = type
    .replace(/\([^)]*\)/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  // A type a schema of the deployment holds is no built-in type, whatever its name.
  const { schema, name: unqualified } = splitQualifiedName(unmodified)
  if (schema !== undefined && schema !== 'pg_catalog') return unmodified
  if (/^interval(?: |$)/u.test(unqualified)) return 'interval'
  return aliases[unqualified] ?? unqualified
}

// Types whose CHECK adapters read the public shape, so CHECK inputs and query prevalidation pass it.
const publicCheckTypes = new Set([
  'date',
  'timestamp',
  'timestamptz',
  'time',
  'timetz',
  'interval',
  'inet',
  'cidr',
  'macaddr',
  'macaddr8',
  'money',
  'bit',
  'varbit',
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
  'numeric',
  'float4',
  'float8',
  'tsvector',
  'tsquery',
  'xml',
  'json',
  'jsonb',
  'aclitem',
  'refcursor',
  'pg_lsn',
  'tid',
  'pg_snapshot',
  'txid_snapshot',
  'jsonpath',
  'int2vector',
  'oidvector',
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
  // Numeric identifiers and the one-byte "char" convert natively.
  'oid',
  'xid',
  'cid',
  'xid8',
  'char',
  'uuid',
])

export const typescriptPublicCheckInput = (type: string | undefined): boolean => {
  if (type === undefined) return false
  const name = typescriptBuiltinName(type)
  return publicCheckTypes.has(builtinCodecs[name] ? (aliasNames[name] ?? name) : name)
}

// The SQL name of the typed value a parameter of a native type also takes, beside its plain value,
// and the plain value it holds; none for a type with no typed value of its own in a parameter.
export function typescriptTypedParameter(
  type: string | undefined,
): { readonly name: string; readonly value: string } | null {
  if (type === undefined || type.endsWith('[]')) return null
  const name = typescriptBuiltinName(type)
  const codec = builtinCodecs[name]
  if (['text', 'varchar', 'bpchar', 'name'].includes(name)) return { name, value: 'string' }
  switch (codec) {
    case 'Bool':
      return { name: 'bool', value: 'boolean' }
    case 'Float':
      return { name: 'float8', value: 'number' }
    case 'Int2':
    case 'Int4':
    case 'Int8':
    case 'Oid':
    case 'Xid':
    case 'Cid':
    case 'Xid8':
    case 'Float4':
      return { name, value: typescriptScalarTypes[codec] }
    default:
      return null
  }
}

export function typescriptScalarCodec(type: string): TypescriptScalarCodec {
  return builtinCodecs[typescriptBuiltinName(type)] ?? 'Text'
}

export function typescriptDomainBase(type: string, catalog: CatalogSnapshot | undefined): string {
  const seen = new Set<string>()
  for (;;) {
    // A name is read as the snapshot prints it: unqualified for a type of pg_catalog alone.
    const { schema, name } = splitQualifiedName(type.replace(/\([^)]*\)$/u, ''))
    const domain = catalog?.domains.find((item) => item.name === name && item.schema === schema)
    if (!domain || seen.has(`${domain.schema}.${domain.name}`)) return type
    seen.add(`${domain.schema}.${domain.name}`)
    type = domain.baseTypeName
  }
}

/** What the runtime package orders of a range's bounds. */
export const typescriptRangeOrders: RangeOrders = { composites: true }

const textTypes = new Set(['text', 'varchar', 'character varying', 'bpchar', 'character', 'name'])

const arrayLeaf = (type: string, catalog: CatalogSnapshot | undefined): string => {
  const base = typescriptDomainBase(type, catalog)
  return base.endsWith('[]') ? arrayLeaf(base.slice(0, -2), catalog) : typescriptBuiltinName(base)
}

export interface TypescriptComposite {
  readonly schema: string
  readonly name: string
  // Whether it is the row type of a relation.
  readonly row: boolean
  readonly fields: readonly {
    readonly name: string
    readonly type: string
    // The type modifier the server applies reading the field, or -1.
    readonly typeMod: number
    readonly collation: ColumnCollation | null
  }[]
}

// The composite types of the project and the row types of its relations, by the catalog they are of, since a
// query's types are looked up one by one.
const compositesOf = new WeakMap<CatalogSnapshot, ReadonlyMap<string, TypescriptComposite>>()

/** The composite types of the project and its relations' row types, whose fields are in attribute order. */
export function typescriptComposites(
  catalog: CatalogSnapshot,
): ReadonlyMap<string, TypescriptComposite> {
  const found = compositesOf.get(catalog)
  if (found) return found
  const composites = [
    ...catalog.compositeTypes.map((item) => {
      const definition = catalog.compositeTypeGraph?.definitions.find(
        (type) => type.schema === item.schema && type.name === item.name,
      )
      return {
        schema: item.schema,
        name: item.name,
        row: false,
        fields: item.attributes.map((field) => ({
          name: field.name,
          type: field.typeName,
          typeMod: definition?.fields.find(({ name }) => name === field.name)?.typeMod ?? -1,
          collation: compositeFieldCollation(item, field, catalog),
        })),
      }
    }),
    ...[...catalog.tables, ...catalog.views, ...catalog.materializedViews].map((item) => ({
      schema: item.schema,
      name: item.name,
      row: true,
      fields: item.columns.map((column) => ({
        name: column.name,
        type: column.typeName,
        typeMod: column.typeMod ?? -1,
        collation: columnCollation(column, catalog),
      })),
    })),
  ]
  const named = new Map(composites.map((item) => [printedTypeName(item), item]))
  compositesOf.set(catalog, named)
  return named
}

/** The composite type or the relation's row type of a name, as the snapshot prints it. */
export const typescriptComposite = (
  schema: string | undefined,
  name: string,
  catalog: CatalogSnapshot | undefined,
): TypescriptComposite | undefined =>
  catalog && schema !== undefined
    ? typescriptComposites(catalog).get(printedTypeName({ schema, name }))
    : undefined

// The wire value follows the type the server reports, which for a domain is its base type and for
// an enum is its label.
export function typescriptCodec(
  type: string,
  catalog: CatalogSnapshot | undefined,
  seen: ReadonlySet<string> = new Set(),
): TypescriptCodec {
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2)
    const base = typescriptBuiltinName(typescriptDomainBase(element, catalog))
    return {
      kind: 'array',
      element: typescriptCodec(element, catalog, seen),
      type: typescriptBuiltinName(element),
      text: textTypes.has(base),
      // A domain, and an array type, has the delimiter of the type it is made of.
      delimiter: arrayLeaf(element, catalog) === 'box' ? ';' : ',',
      dimensions: [1],
      setting: 'the default of one array dimension',
    }
  }
  // A name is read as the snapshot prints it: unqualified for a type of pg_catalog alone, which
  // no domain, range or composite of the deployment is, whatever its name.
  const { schema, name: plain } = splitQualifiedName(type.replace(/\([^)]*\)$/u, ''))
  const domain = catalog?.domains.find((item) => item.name === plain && item.schema === schema)
  if (domain && !seen.has(`${domain.schema}.${domain.name}`))
    return typescriptCodec(
      domain.baseTypeName,
      catalog,
      new Set([...seen, `${domain.schema}.${domain.name}`]),
    )
  const range = rangeSupport(schema, plain, catalog, typescriptRangeOrders)
  if (range)
    return {
      kind: range.kind,
      element: typescriptCodec(range.subtype, catalog, seen),
      type: printedTypeName(range[range.kind]),
      range: printedTypeName(range.range),
      unchecked: range.unchecked !== null,
      collation: range.collation,
    }
  const composite = typescriptComposite(schema, plain, catalog)
  const identity = composite && `${composite.schema}.${composite.name}`
  if (identity && !seen.has(identity)) {
    const inner = new Set([...seen, identity])
    return {
      kind: 'composite',
      type: printedTypeName(composite),
      row: composite.row,
      fields: composite.fields.map(({ name, type: field, collation }) => {
        const codec = typescriptCodec(field, catalog, inner)
        return {
          name,
          type: field,
          codec:
            codec.kind === 'array' && codec.text && collation ? { ...codec, collation } : codec,
          text: textTypes.has(typescriptBuiltinName(typescriptDomainBase(field, catalog))),
        }
      }),
    }
  }
  return { kind: 'scalar', name: typescriptScalarCodec(type) }
}

// A column's declared array dimensions replace the default of one; a value is never read for them.
export function typescriptArrayDimensions(
  codec: TypescriptCodec,
  dimensions: number | readonly number[] | undefined,
  setting: string,
): TypescriptCodec {
  if (codec.kind !== 'array' || dimensions === undefined) return codec
  return {
    ...codec,
    dimensions: [...new Set(typeof dimensions === 'number' ? [dimensions] : dimensions)].sort(
      (left, right) => left - right,
    ),
    setting,
  }
}

// An array has one class for each declared dimension count, which its `dimensionCount` tells.
export const typescriptArrayType = (element: string, dimensions: readonly number[]): string =>
  dimensions.map((count) => `_PgsidPg.PgArray<${element}, ${count}>`).join(' | ')

/** The class of a range type's values or of its multirange type's. */
export const typescriptRangeClass = ({
  kind,
  unchecked,
}: Pick<TypescriptRangeCodec, 'kind' | 'unchecked'>): string =>
  `${unchecked ? 'Unchecked' : ''}${kind === 'range' ? 'Range' : 'Multirange'}`

export function typescriptCodecType(codec: TypescriptCodec): string {
  if (codec.kind === 'scalar') return typescriptScalarTypes[codec.name]
  if (codec.kind === 'composite')
    throw new Error(`The type of ${codec.type} is named by its module`)
  const element = typescriptCodecType(codec.element)
  if (codec.kind === 'array') return typescriptArrayType(element, codec.dimensions)
  return `_PgsidPg.${typescriptRangeClass(codec)}<${element}, ${JSON.stringify(codec.range)}>`
}

// How the server's input reads the text the generated code sends for a parameter of a described
// type: refusing nothing that encoder sends; by the type's own rules where the generated code ports
// them, such as a date's; as an enum's label, of which a captured one is read and another may have
// been added since; or undecided. A domain's input reads its base type's under the domain's type
// modifier, which may refuse more.
export type ParameterInputReading =
  | { readonly kind: 'accepts' }
  | { readonly kind: 'date' }
  | { readonly kind: 'timestamp'; readonly type: 'timestamp' | 'timestamptz' }
  | { readonly kind: 'circle' }
  | { readonly kind: 'label'; readonly labels: readonly string[] }
  | { readonly kind: 'undecided' }

// The pg_catalog input functions whose reading of what the codecs send is ported, by name. Text
// types refuse nothing past their text's conversion, as no type modifier reaches a parameter.
const parameterInputReadings: Readonly<Record<string, ParameterInputReading>> = {
  boolin: { kind: 'accepts' },
  float8in: { kind: 'accepts' },
  textin: { kind: 'accepts' },
  varcharin: { kind: 'accepts' },
  bpcharin: { kind: 'accepts' },
  namein: { kind: 'accepts' },
  byteain: { kind: 'accepts' },
  // The numbers of a native type are in its range by their type, which its constructor checked,
  // so their text is not read again.
  int2in: { kind: 'accepts' },
  int4in: { kind: 'accepts' },
  int8in: { kind: 'accepts' },
  xid8in: { kind: 'accepts' },
  oidin: { kind: 'accepts' },
  xidin: { kind: 'accepts' },
  cidin: { kind: 'accepts' },
  float4in: { kind: 'accepts' },
  // A uuid, a numeric, a clock, an address, an amount, a bit string and a geometric value are made by their
  // constructors, which read them as the server does, and any three counts are an interval.
  uuid_in: { kind: 'accepts' },
  numeric_in: { kind: 'accepts' },
  time_in: { kind: 'accepts' },
  timetz_in: { kind: 'accepts' },
  interval_in: { kind: 'accepts' },
  inet_in: { kind: 'accepts' },
  cidr_in: { kind: 'accepts' },
  macaddr_in: { kind: 'accepts' },
  macaddr8_in: { kind: 'accepts' },
  cash_in: { kind: 'accepts' },
  bit_in: { kind: 'accepts' },
  varbit_in: { kind: 'accepts' },
  point_in: { kind: 'accepts' },
  line_in: { kind: 'accepts' },
  lseg_in: { kind: 'accepts' },
  box_in: { kind: 'accepts' },
  path_in: { kind: 'accepts' },
  poly_in: { kind: 'accepts' },
  date_in: { kind: 'date' },
  timestamp_in: { kind: 'timestamp', type: 'timestamp' },
  timestamptz_in: { kind: 'timestamp', type: 'timestamptz' },
  circle_in: { kind: 'circle' },
  // A document is made by its constructor, or is one the server sent.
  json_in: { kind: 'accepts' },
  jsonb_in: { kind: 'accepts' },
  // The same of the server's own types but the aliases and aclitem, whose names it alone resolves.
  charin: { kind: 'accepts' },
  pg_lsn_in: { kind: 'accepts' },
  tidin: { kind: 'accepts' },
  pg_snapshot_in: { kind: 'accepts' },
  txid_snapshot_in: { kind: 'accepts' },
  int2vectorin: { kind: 'accepts' },
  oidvectorin: { kind: 'accepts' },
  jsonpath_in: { kind: 'accepts' },
}

export function parameterInputReading(
  oid: number | undefined,
  types: readonly DescribedType[] | undefined,
  domains: readonly DomainInfo[],
): ParameterInputReading {
  const undecided = { kind: 'undecided' } as const
  let type = types?.find((item) => item.oid === oid)
  for (const seen = new Set<number>(); type?.kind === 'domain';) {
    const domain = domains.find((item) => item.oid === type!.oid)
    if (!domain || seen.has(domain.oid) || (domain.baseTypeMod ?? -1) >= 0) return undecided
    seen.add(domain.oid)
    const base = type.base
    type = types?.find((item) => item.oid === base)
  }
  if (type?.kind === 'enum') return { kind: 'label', labels: type.labels }
  if (type?.kind !== 'base') return undecided
  const input = builtinTypeIO(type.name)?.input
  const callable = input ? builtinCallable(input) : null
  if (callable?.kind !== 'function' || callable.schema !== 'pg_catalog') return undecided
  return parameterInputReadings[callable.name] ?? undecided
}
