import { typescriptQueryableModule, typescriptValuesModule } from '../runtime-package.js'
import { factory, printNode } from '../ast.js'
import { generatedHeaderLine } from '../../generated-header.js'
import type { CatalogSnapshot, DomainInfo } from '../../../catalog/types.js'
import type { DescribedType } from '../../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../../postgres/builtins/inventory.js'
import { rangeSubtype } from '../../shared/range-subtype.js'
import { splitQualifiedName } from '../../../catalog/qualified-name.js'

// Generated queries exchange every value with the server as text the driver leaves untouched, so
// each PostgreSQL type has one public TypeScript shape and native conversions to and from it.
export type TypescriptCodec =
  | { kind: 'scalar'; name: TypescriptScalarCodec }
  | {
      kind: 'array'
      element: TypescriptCodec
      delimiter: string
      // The dimension counts the value may have, ascending, and where they were declared.
      dimensions: readonly number[]
      setting: string
    }
  | { kind: 'range'; element: TypescriptCodec }
  | { kind: 'multirange'; element: TypescriptCodec }
  | { kind: 'composite'; fields: readonly { name: string; codec: TypescriptCodec }[] }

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
  | 'Bit'
  | 'Varbit'
  | 'Point'
  | 'Line'
  | 'Lseg'
  | 'Box'
  | 'Path'
  | 'Polygon'
  | 'Circle'

const point = '{ readonly x: number; readonly y: number }'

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
  Json: '_PgsidJson<_PgsidJsonValue>',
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
  Bit: '_PgsidPg.Bit',
  Varbit: '_PgsidPg.Varbit',
  Point: point,
  Line: '{ readonly a: number; readonly b: number; readonly c: number }',
  Lseg: `{ readonly start: ${point}; readonly end: ${point} }`,
  Box: `{ readonly high: ${point}; readonly low: ${point} }`,
  Path: `{ readonly closed: boolean; readonly points: ${point}[] }`,
  Polygon: `{ readonly points: ${point}[] }`,
  Circle: `{ readonly center: ${point}; readonly radius: number }`,
}

// The value types generated declarations name are the runtime package's, imported under names that
// start with an underscore, which no name of a table, enum or domain does: the JSON value, the
// JSON container, which keeps the server's text and parses it on demand, and the namespace of the
// value types' module. They are imported for their types alone, so that they load nothing.
const valuesNamespace = '_PgsidPg'
const helperTypes = [
  { local: '_PgsidJsonValue', name: 'PgsidJsonValue' },
  { local: '_PgsidJson', name: 'PgsidJson' },
] as const

// The imports of the helper types a printed module names, which go after the header the module
// opens with, or first in source without one.
export const withTypescriptJsonValue = (source: string): string => {
  const names = (local: string) => new RegExp(`\\b${local}\\b`, 'u').test(source)
  const used = helperTypes.filter(({ local }) => names(local))
  const imported = [
    ...(names(valuesNamespace)
      ? [
          {
            module: typescriptValuesModule,
            bindings: factory.createNamespaceImport(factory.createIdentifier(valuesNamespace)),
          },
        ]
      : []),
    ...(used.length
      ? [
          {
            module: typescriptQueryableModule,
            bindings: factory.createNamedImports(
              used.map((type) =>
                factory.createImportSpecifier(
                  false,
                  factory.createIdentifier(type.name),
                  factory.createIdentifier(type.local),
                ),
              ),
            ),
          },
        ]
      : []),
  ]
  if (!imported.length) return source
  const imports = imported
    .map(
      ({ module, bindings }) =>
        `${printNode(
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(true, undefined, bindings),
            factory.createStringLiteral(module),
          ),
        )}\n`,
    )
    .join('')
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
  jsonb: 'Json',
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

export const isTypescriptInt8Range = (type: string | undefined): boolean =>
  type !== undefined && typescriptBuiltinName(type) === 'int8range'

// Types whose CHECK adapters read the public shape, so CHECK inputs and query prevalidation pass it.
const publicCheckTypes = new Set([
  'int8range',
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
  // Types whose public value is the server's text (JSON values as their JSON text): their CHECK
  // inputs read that text through the type's own input function.
  'money',
  'tsvector',
  'tsquery',
  'aclitem',
  'pg_lsn',
  'tid',
  'pg_snapshot',
  'txid_snapshot',
  'json',
  'jsonb',
  'jsonpath',
  'xml',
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

// The wire value follows the type the server reports, which for a domain is its base type and for
// an enum is its label.
export function typescriptCodec(
  type: string,
  catalog: CatalogSnapshot | undefined,
  seen: ReadonlySet<string> = new Set(),
): TypescriptCodec {
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2)
    return {
      kind: 'array',
      element: typescriptCodec(element, catalog, seen),
      delimiter: typescriptBuiltinName(element) === 'box' ? ';' : ',',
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
  const range = rangeSubtype(schema, plain, catalog)
  if (range) return { kind: range.kind, element: typescriptCodec(range.subtype, catalog, seen) }
  // A composite type and every relation's row type carry their fields in attribute order.
  const composite = [
    ...(catalog?.compositeTypes ?? []).map((item) => ({
      schema: item.schema,
      name: item.name,
      fields: item.attributes.map((field) => ({ name: field.name, type: field.typeName })),
    })),
    ...[
      ...(catalog?.tables ?? []),
      ...(catalog?.views ?? []),
      ...(catalog?.materializedViews ?? []),
    ].map((item) => ({
      schema: item.schema,
      name: item.name,
      fields: item.columns.map((field) => ({ name: field.name, type: field.typeName })),
    })),
  ].find((item) => item.name === plain && item.schema === schema)
  if (composite && !seen.has(`${composite.schema}.${composite.name}`)) {
    const inner = new Set([...seen, `${composite.schema}.${composite.name}`])
    return {
      kind: 'composite',
      fields: composite.fields.map((field) => ({
        name: field.name,
        codec: typescriptCodec(field.type, catalog, inner),
      })),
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

// An empty range is a value without points, unlike SQL NULL, and a null bound is unbounded.
const grouped = (type: string): string => (/[|&]/u.test(type) ? `(${type})` : type)

// One declared dimension count is a plain nested list; several are told apart by their count.
export function typescriptArrayType(element: string, dimensions: readonly number[]): string {
  const nested = (depth: number) => {
    let type = `${grouped(element)} | null`
    for (let index = 0; index < depth; index++) type = `(${type})[]`
    return type
  }
  return dimensions.length === 1
    ? nested(dimensions[0]!)
    : dimensions
        .map((depth) => `{ readonly dimensions: ${depth}; readonly elements: ${nested(depth)} }`)
        .join(' | ')
}

export function typescriptCodecType(codec: TypescriptCodec): string {
  if (codec.kind === 'scalar') return typescriptScalarTypes[codec.name]
  if (codec.kind === 'composite')
    return `{ ${codec.fields
      .map(
        (field) =>
          `readonly ${JSON.stringify(field.name)}: ${grouped(typescriptCodecType(field.codec))} | null`,
      )
      .join('; ')} }`
  const element = typescriptCodecType(codec.element)
  if (codec.kind === 'array') return typescriptArrayType(element, codec.dimensions)
  // A bound is absent when unbounded; only a present bound is inclusive or not.
  const bound = `{ readonly value: ${element}; readonly inclusive: boolean } | null`
  const range = `{ readonly empty: true } | { readonly empty: false; readonly lower: ${bound}; readonly upper: ${bound} }`
  return codec.kind === 'range' ? range : `(${range})[]`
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
  | { readonly kind: 'line' }
  | { readonly kind: 'circle' }
  | { readonly kind: 'path' }
  | { readonly kind: 'polygon' }
  | { readonly kind: 'json'; readonly binary: boolean }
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
  point_in: { kind: 'accepts' },
  lseg_in: { kind: 'accepts' },
  box_in: { kind: 'accepts' },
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
  // A uuid, a numeric, a clock, an address and a bit string are made by their constructors, which
  // read them as the server does, and any three counts are an interval.
  uuid_in: { kind: 'accepts' },
  numeric_in: { kind: 'accepts' },
  time_in: { kind: 'accepts' },
  timetz_in: { kind: 'accepts' },
  interval_in: { kind: 'accepts' },
  inet_in: { kind: 'accepts' },
  cidr_in: { kind: 'accepts' },
  macaddr_in: { kind: 'accepts' },
  macaddr8_in: { kind: 'accepts' },
  bit_in: { kind: 'accepts' },
  varbit_in: { kind: 'accepts' },
  date_in: { kind: 'date' },
  timestamp_in: { kind: 'timestamp', type: 'timestamp' },
  timestamptz_in: { kind: 'timestamp', type: 'timestamptz' },
  line_in: { kind: 'line' },
  circle_in: { kind: 'circle' },
  path_in: { kind: 'path' },
  poly_in: { kind: 'polygon' },
  json_in: { kind: 'json', binary: false },
  jsonb_in: { kind: 'json', binary: true },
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
