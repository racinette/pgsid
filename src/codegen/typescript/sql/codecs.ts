import { typescriptNumericDeclaration } from '../numeric-module.js'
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
  | 'Int'
  | 'Bigint'
  | 'Float'
  | 'Float4'
  | 'Numeric'
  | 'Text'
  | 'Bytea'
  | 'Json'
  | 'Date'
  | 'Timestamp'
  | 'Timestamptz'
  | 'Time'
  | 'Timetz'
  | 'Interval'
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
  Int: 'number',
  Bigint: 'bigint',
  Float: 'number',
  Float4: 'number',
  Numeric: '_PgsidNumeric',
  Text: 'string',
  Bytea: 'globalThis.Uint8Array',
  Json: '_PgsidJson<_PgsidJsonValue>',
  Date: 'string',
  Timestamp: '{ readonly localMicroseconds: bigint } | { readonly infinity: 1 | -1 }',
  Timestamptz: '{ readonly epochMicroseconds: bigint } | { readonly infinity: 1 | -1 }',
  Time: '{ readonly microseconds: number }',
  Timetz: '{ readonly microseconds: number; readonly offsetSeconds: number }',
  Interval:
    '{ readonly months: number; readonly days: number; readonly microseconds: bigint } | { readonly infinity: 1 | -1 }',
  Point: point,
  Line: '{ readonly a: number; readonly b: number; readonly c: number }',
  Lseg: `{ readonly start: ${point}; readonly end: ${point} }`,
  Box: `{ readonly high: ${point}; readonly low: ${point} }`,
  Path: `{ readonly closed: boolean; readonly points: ${point}[] }`,
  Polygon: `{ readonly points: ${point}[] }`,
  Circle: `{ readonly center: ${point}; readonly radius: number }`,
}

// JSON values recurse, so the generated declarations that use them carry this alias. The helpers a
// module declares for itself start with an underscore, which no name of a table, enum or domain
// does, and name the globals they use through `globalThis`, which those names may shadow.
export const typescriptJsonValueDeclaration =
  'type _PgsidJsonValue = null | boolean | number | string | _PgsidJsonValue[] | { [key: string]: _PgsidJsonValue }'

// A JSON value is kept as the server's text and parsed on demand, so a JSON null document is a
// container whose value is null, apart from SQL NULL, and a column's JSON Schema is checked when
// its value is read.
export const typescriptJsonDeclaration =
  'interface _PgsidJson<T = _PgsidJsonValue> { readonly text: string; value(): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: globalThis.Error } }'

// The helper types a module names: the JSON value and container, and the numeric.
export const typescriptHelperTypesUsed = (source: string) => {
  const container = /\b_PgsidJson\b/u.test(source)
  return {
    value: container || /\b_PgsidJsonValue\b/u.test(source),
    container,
    numeric: /\b_PgsidNumeric\b/u.test(source),
  }
}

// The helper types' declarations, each exported where a declaration file holds them: a type an
// exported declaration names must be nameable from another module, as a declaration build of a
// module inferring a type from it writes that name.
export const typescriptHelperTypeDeclarations = (
  used: { readonly value: boolean; readonly container: boolean; readonly numeric: boolean },
  exported: boolean,
): string => {
  const helpers = `${used.value ? `${typescriptJsonValueDeclaration};\n` : ''}${used.container ? `${typescriptJsonDeclaration}\n` : ''}${used.numeric ? `${typescriptNumericDeclaration}\n` : ''}`
  return exported ? helpers.replace(/^(interface|type) /gmu, 'export $1 ') : helpers
}

// The declarations go after the header a printed module opens with, which stays its first line,
// or first in fixed source without one. A declaration file exports them, and says `export {}` so
// nothing else it holds is exported unless it says so. A declaration file that a module re-exports
// wholesale beside another imports them instead from `helpersModule`, which exports them once, so
// the two never export one name twice.
export const withTypescriptJsonValue = (
  source: string,
  declarationFile = false,
  helpersModule?: string,
): string => {
  const used = typescriptHelperTypesUsed(source)
  if (!used.value && !used.numeric) return source
  const helpers = helpersModule
    ? `${printNode(
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            true,
            undefined,
            factory.createNamedImports(
              [
                ...(used.value ? ['_PgsidJsonValue'] : []),
                ...(used.container ? ['_PgsidJson'] : []),
                ...(used.numeric ? ['_PgsidNumeric'] : []),
              ].map((name) =>
                factory.createImportSpecifier(false, undefined, factory.createIdentifier(name)),
              ),
            ),
          ),
          factory.createStringLiteral(helpersModule),
        ),
      )}\n`
    : typescriptHelperTypeDeclarations(used, declarationFile)
  const declarations = declarationFile ? `${helpers}export {};\n` : helpers
  const header = `${generatedHeaderLine('typescript')}\n`
  return source.startsWith(header)
    ? `${header}${declarations}${source.slice(header.length)}`
    : `${declarations}${source}`
}

const builtinCodecs: Readonly<Record<string, TypescriptScalarCodec>> = {
  bool: 'Bool',
  int2: 'Int',
  int4: 'Int',
  oid: 'Int',
  xid: 'Int',
  cid: 'Int',
  int8: 'Bigint',
  xid8: 'Bigint',
  float4: 'Float4',
  float8: 'Float',
  numeric: 'Numeric',
  bytea: 'Bytea',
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
  point: 'Point',
  line: 'Line',
  lseg: 'Lseg',
  box: 'Box',
  path: 'Path',
  polygon: 'Polygon',
  circle: 'Circle',
}

// Long SQL spellings of the temporal types name the same built-in types.
const aliasNames: Readonly<Record<string, string>> = {
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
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
])

export const typescriptPublicCheckInput = (type: string | undefined): boolean => {
  if (type === undefined) return false
  const name = typescriptBuiltinName(type)
  return publicCheckTypes.has(builtinCodecs[name] ? (aliasNames[name] ?? name) : name)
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

export const typescriptCodecNames = (codec: TypescriptCodec, direction: 'decode' | 'encode') => {
  const names = new Set<string>()
  const visit = (item: TypescriptCodec) => {
    if (item.kind === 'scalar') names.add(`${direction}${item.name}`)
    else if (item.kind === 'composite') {
      names.add(`${direction}Composite`)
      for (const field of item.fields) visit(field.codec)
    } else {
      names.add(
        `${direction}${item.kind === 'array' ? 'Array' : item.kind === 'range' ? 'Range' : 'Multirange'}`,
      )
      visit(item.element)
    }
  }
  visit(codec)
  return names
}

// How the server's input reads the text the generated code sends for a parameter of a described
// type: refusing nothing that encoder sends; refusing an integer outside a range, with the type the
// message names; as an identifier, which uint32in_subr reads; as a float4 or a uuid; as an enum's
// label, of which a captured one is read and another may have been added since; or undecided. A
// domain's input reads its base type's under the domain's type modifier, which may refuse more.
export type ParameterInputReading =
  | { readonly kind: 'accepts' }
  | { readonly kind: 'integer'; readonly low: bigint; readonly high: bigint; readonly type: string }
  | { readonly kind: 'identifier'; readonly type: string }
  | { readonly kind: 'real' }
  | { readonly kind: 'uuid' }
  | { readonly kind: 'numeric' }
  | { readonly kind: 'date' }
  | { readonly kind: 'timestamp' }
  | { readonly kind: 'time' }
  | { readonly kind: 'timetz' }
  | { readonly kind: 'interval' }
  | { readonly kind: 'line' }
  | { readonly kind: 'circle' }
  | { readonly kind: 'path' }
  | { readonly kind: 'polygon' }
  | { readonly kind: 'json'; readonly binary: boolean }
  | { readonly kind: 'network'; readonly cidr: boolean }
  | { readonly kind: 'macaddr'; readonly eight: boolean }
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
  int2in: { kind: 'integer', low: -32768n, high: 32767n, type: 'smallint' },
  int4in: { kind: 'integer', low: -2147483648n, high: 2147483647n, type: 'integer' },
  int8in: { kind: 'integer', low: -(2n ** 63n), high: 2n ** 63n - 1n, type: 'bigint' },
  xid8in: { kind: 'integer', low: -(2n ** 64n - 1n), high: 2n ** 64n - 1n, type: 'xid8' },
  oidin: { kind: 'identifier', type: 'oid' },
  xidin: { kind: 'identifier', type: 'xid' },
  cidin: { kind: 'identifier', type: 'cid' },
  float4in: { kind: 'real' },
  uuid_in: { kind: 'uuid' },
  numeric_in: { kind: 'numeric' },
  date_in: { kind: 'date' },
  timestamp_in: { kind: 'timestamp' },
  timestamptz_in: { kind: 'timestamp' },
  time_in: { kind: 'time' },
  timetz_in: { kind: 'timetz' },
  interval_in: { kind: 'interval' },
  line_in: { kind: 'line' },
  circle_in: { kind: 'circle' },
  path_in: { kind: 'path' },
  poly_in: { kind: 'polygon' },
  json_in: { kind: 'json', binary: false },
  jsonb_in: { kind: 'json', binary: true },
  inet_in: { kind: 'network', cidr: false },
  cidr_in: { kind: 'network', cidr: true },
  macaddr_in: { kind: 'macaddr', eight: false },
  macaddr8_in: { kind: 'macaddr', eight: true },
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

// Values the generated code sends are chosen so the server reads them the same way under every
// session setting: hex bytea, shortest exact floats, quoted array elements.
export const typescriptCodecSource = `function encodeInvalid(name: string, type: string): never {
  throw new TypeError('Parameter ' + name + ' holds a malformed ' + type + ' value')
}
// A value its type allows that no driver sends, such as a fractional integer or a lone surrogate
// in text: nothing is sent, and the caller gets the reason.
function encodeRefused(name: string, type: string): { readonly refused: string } {
  return { refused: 'Parameter ' + name + ' holds a malformed ' + type + ' value' }
}
// The server converts a parameter's text from the client's encoding before its type's input reads
// it, and refuses a NUL byte or untranslatable character there: under a UTF8 client, the UTF-8 a
// driver makes of the string, with PostgreSQL's message; null where nothing is refused. Characters
// beyond ASCII ahead of any NUL convert to the server encoding: SQL_ASCII accepts valid UTF-8,
// LATIN1 accepts U+0001..U+00FF and refuses U+0100+ with 22P05, and an undeclared server encoding
// leaves it undecided (undefined).
function encodedBytesRefusal(text: string | null, clientUtf8: boolean, serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1'): string | { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  if (serverEncoding === 'SQL_ASCII' || serverEncoding === 'LATIN1') {
    const nul = text.indexOf(String.fromCharCode(0))
    if (!clientUtf8) return nul >= 0 || /[^\\u0000-\\u007f]/u.test(text) ? undefined : null
    if (serverEncoding === 'SQL_ASCII')
      return nul < 0 ? null : 'invalid byte sequence for encoding "UTF8": 0x00'
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i)!
      if (cp === 0) return 'invalid byte sequence for encoding "UTF8": 0x00'
      if (cp > 0xff) {
        const bytes =
          cp <= 0x7ff
            ? [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)]
            : cp <= 0xffff
              ? [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
              : [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
        return {
          code: '22P05',
          message:
            'character with byte sequence ' +
            bytes.map((b) => '0x' + b.toString(16).padStart(2, '0')).join(' ') +
            ' in encoding "UTF8" has no equivalent in encoding "LATIN1"',
        }
      }
      if (cp > 0xffff) i++
    }
    return null
  }
  const nul = text.indexOf(String.fromCharCode(0))
  if (!(clientUtf8 && serverEncoding) && /[^\\u0000-\\u007f]/u.test(nul < 0 ? text : text.slice(0, nul))) return undefined
  if (nul < 0) return null
  return clientUtf8 ? 'invalid byte sequence for encoding "UTF8": 0x00' : undefined
}
// The server's input reads a parameter's text, which it refuses by the type's own rules. An integer
// type's reads the decimal text a driver sends, refusing one outside the type's range with this
// message; null where it is read, undefined where the text is no integer a driver sends as one.
function encodedIntegerRefusal(text: string | null, low: bigint, high: bigint, type: string): string | null | undefined {
  if (text === null) return null
  if (!/^-?[0-9]+$/u.test(text)) return undefined
  const value = BigInt(text)
  return value < low || value > high ? 'value "' + text + '" is out of range for type ' + type : null
}
// An identifier's input reads the decimal text as uint32in_subr does: a number past 2^32 - 1 or
// below -(2^32 - 1) is out of range, and one between that and -2^31 wraps around where strtoul is
// 32 bits wide, which the platform decides: undefined.
function encodedIdentifierRefusal(text: string | null, type: string): string | null | undefined {
  const refused = encodedIntegerRefusal(text, -4294967295n, 4294967295n, type)
  if (refused !== null || text === null) return refused
  return BigInt(text) < -2147483648n ? undefined : null
}
// float4 input reads the shortest text of a double as strtof does, rounding it to the nearest
// float4: one that rounds to infinity, or to zero from a number that is not, is out of range. The
// text lies on the side of a bound the double does, unless the double is the bound, where the
// text decides: undefined.
function encodedRealRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const value = Math.abs(Number(text))
  if (Number.isNaN(value) || value === Infinity || value === 0) return null
  const overflow = 2 ** 128 - 2 ** 103, underflow = 2 ** -150
  if (value === overflow || value === underflow) return undefined
  return value > overflow || value < underflow ? '"' + text + '" is out of range for type real' : null
}
// uuid input reads 32 hex digits, a hyphen allowed after each group of four but the last, all in
// braces or none, as string_to_uuid does.
function encodedUuidRefusal(text: string | null): string | null {
  if (text === null) return null
  const hex = (at: number) => at < text.length && /[0-9A-Fa-f]/u.test(text[at]!)
  const braces = text.startsWith('{')
  let at = braces ? 1 : 0
  let refused = false
  for (let index = 0; index < 16 && !refused; index++) {
    if (!hex(at) || !hex(at + 1)) refused = true
    at += 2
    if (text[at] === '-' && index % 2 === 1 && index < 15) at++
  }
  if (!refused && braces) refused = text[at++] !== '}'
  return refused || at !== text.length ? 'invalid input syntax for type uuid: "' + text + '"' : null
}
// numeric input accepts NaN, Infinity, -Infinity, and finite decimals within PG's weight and dscale limits.
function encodedNumericRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'NaN' || text === 'Infinity' || text === '-Infinity') return null
  const match = /^-?([0-9]+)(?:\\.([0-9]+))?$/u.exec(text)
  if (!match) return undefined
  const intDigits = match[1]!.replace(/^0+/u, '').length
  const fracDigits = (match[2] ?? '').length
  return intDigits > 131072 || fracDigits > 16383 ? 'value overflows numeric format' : null
}
// date input reads ISO YYYY-MM-DD[ BC] identically under every DateStyle.
function encodedDateRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2})( BC)?$/u.exec(text)
  if (!match) return undefined
  const rawYear = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  if (!Number.isSafeInteger(rawYear) || rawYear > 2147483647) return 'date/time field value out of range: "' + text + '"'
  const year = match[4] ? 1 - rawYear : rawYear
  if (month < 1 || month > 12) return 'date/time field value out of range: "' + text + '"'
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const dim = month === 2 ? (leap ? 29 : 28) : [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]!
  if (day < 1 || day > dim) return 'date/time field value out of range: "' + text + '"'
  const days = civilDays(year, month, day) - 10957
  return days < -2451545 || days > 2145031948 ? 'date out of range: "' + text + '"' : null
}
// timestamp and timestamptz inputs check [MIN_TIMESTAMP, END_TIMESTAMP); encodeTimestamptz always sends +00.
function encodedTimestampRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})\\.([0-9]{6})(?:\\+00)?( BC)?$/u.exec(text)
  if (!match) return undefined
  const rawYear = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  if (!Number.isSafeInteger(rawYear) || rawYear > 2147483647) return 'date/time field value out of range: "' + text + '"'
  const year = match[8] ? 1 - rawYear : rawYear
  const micros = BigInt(civilDays(year, month, day) - 10957) * 86400000000n + BigInt(Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6])) * 1000000n + BigInt(match[7]!)
  return micros < -211813488000000000n || micros >= 9223371331200000000n ? 'timestamp out of range: "' + text + '"' : null
}
function encodedTimeRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^([0-9]{2,}):([0-9]{2}):([0-9]{2})\\.([0-9]{6})$/u.exec(text)
  if (!match) return undefined
  const h = Number(match[1]), mn = Number(match[2]), s = Number(match[3]), f = Number(match[4])
  return h < 24 || (h === 24 && mn === 0 && s === 0 && f === 0) ? null : 'date/time field value out of range: "' + text + '"'
}
function encodedTimetzRefusal(text: string | null): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  const match = /^([0-9]{2,}):([0-9]{2}):([0-9]{2})\\.([0-9]{6})([+-])([0-9]{2,}):([0-9]{2}):([0-9]{2})$/u.exec(text)
  if (!match) return undefined
  const h = Number(match[1]), mn = Number(match[2]), s = Number(match[3]), f = Number(match[4])
  const badClock = !(h < 24 || (h === 24 && mn === 0 && s === 0 && f === 0))
  const th = Number(match[6]), tm = Number(match[7]), ts = Number(match[8])
  const badTz = th > 15 || tm > 59 || ts > 59
  if (badClock && badTz) return undefined
  if (badClock) return { code: '22008', message: 'date/time field value out of range: "' + text + '"' }
  if (badTz) return { code: '22009', message: 'time zone displacement out of range: "' + text + '"' }
  return null
}
function encodedIntervalRefusal(text: string | null): string | null | undefined {
  if (text === null || text === 'infinity' || text === '-infinity') return null
  const match = /^([+-]?[0-9]+) mons ([+-]?[0-9]+) days ([+-]?[0-9]+) microseconds$/u.exec(text)
  if (!match) return undefined
  const mons = BigInt(match[1]!), days = BigInt(match[2]!), micros = BigInt(match[3]!)
  if (mons > -2147483648n && mons < 2147483647n && days > -2147483648n && days < 2147483647n && micros > -9223372036854775808n && micros < 9223372036854775807n) return null
  return undefined
}
function encodedLineRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^\\{([^,]+),([^,]+),([^}]+)\\}$/u.exec(text)
  if (!match) return undefined
  const a = Number(match[1]), b = Number(match[2])
  return Math.abs(a) <= 1e-6 && Math.abs(b) <= 1e-6 ? 'invalid line specification: A and B cannot both be zero' : null
}
function encodedCircleRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  const match = /^<\\([^,]+,[^)]+\\),([^>]+)>$/u.exec(text)
  if (!match) return undefined
  return Number(match[1]) < 0 ? 'invalid input syntax for type circle: "' + text + '"' : null
}
function encodedPathRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  return text === '()' || text === '[]' ? 'invalid input syntax for type path: "' + text + '"' : null
}
function encodedPolygonRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  return text === '()' ? 'invalid input syntax for type polygon: "' + text + '"' : null
}
function jsonNestingDepth(text: string): number {
  let depth = 0, max = 0, inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (ch === '\\\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '[' || ch === '{') { if (++depth > max) max = depth }
    else if (ch === ']' || ch === '}') depth--
  }
  return max
}
function encodedJsonRefusal(text: string | null): string | null | undefined {
  if (text === null) return null
  if (jsonNestingDepth(text) > 1000) return undefined
  try {
    JSON.parse(text)
    return null
  } catch {
    return 'invalid input syntax for type json'
  }
}
function encodedJsonbRefusal(text: string | null, serverUtf8: boolean): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  if (jsonNestingDepth(text) > 1000) return undefined
  try {
    JSON.parse(text)
  } catch {
    return /\\\\u0000/iu.test(text) ? undefined : { code: '22P02', message: 'invalid input syntax for type json' }
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\\\') {
          i++
          if (text[i] === 'u') {
            const code = parseInt(text.slice(i + 1, i + 5), 16)
            i += 4
            if (code === 0) return { code: '22P05', message: 'unsupported Unicode escape sequence' }
            if (code >= 0xd800 && code <= 0xdbff) {
              if (text[i + 1] !== '\\\\' || text[i + 2] !== 'u') return { code: '22P02', message: 'invalid input syntax for type json' }
              const low = parseInt(text.slice(i + 3, i + 7), 16)
              if (low < 0xdc00 || low > 0xdfff) return { code: '22P02', message: 'invalid input syntax for type json' }
              i += 6
              if (!serverUtf8) return undefined
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              return { code: '22P02', message: 'invalid input syntax for type json' }
            } else if (code >= 0x80 && !serverUtf8) {
              return undefined
            }
          }
        }
      }
    } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const start = i
      while (i < text.length && /[0-9eE.+-]/u.test(text[i]!)) i++
      const token = text.slice(start, i)
      i--
      const parts = /^-?([0-9]+)(?:\\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/u.exec(token)
      if (!parts) return undefined
      const intPart = parts[1]!.replace(/^0+/u, ''), fracPart = parts[2] ?? ''
      const exp = parts[3] ? Number(parts[3]) : 0
      if (!Number.isSafeInteger(exp) || Math.abs(exp) > 16000 || intPart.length > 131072 || fracPart.length > 16383) {
        const nonzero = intPart.length > 0 || /[1-9]/u.test(fracPart)
        if (!nonzero && Math.abs(exp) <= 16383) continue
        if (nonzero && (intPart.length > 0 ? intPart.length - 1 + exp : -(fracPart.search(/[1-9]/u) + 1) + exp) >= 131072)
          return { code: '22003', message: 'value overflows numeric format' }
        return undefined
      }
    }
  }
  return null
}
function encodedNetworkRefusal(text: string | null, cidr: boolean): string | null | undefined {
  if (text === null) return null
  const invalid = () => 'invalid input syntax for type ' + (cidr ? 'cidr' : 'inet') + ': "' + text + '"'
  if (text.length === 0) return invalid()
  const slash = text.indexOf('/')
  if (slash >= 0 && text.indexOf('/', slash + 1) >= 0) return invalid()
  const addrPart = slash >= 0 ? text.slice(0, slash) : text
  const family = text.includes(':') ? 6 : 4
  let prefix = family === 6 ? 128 : 32
  if (slash >= 0) {
    const mask = text.slice(slash + 1)
    if (!/^[0-9]+$/u.test(mask) || (family === 6 && mask.length > 1 && mask[0] === '0')) return invalid()
    prefix = Number(mask)
    if (prefix < 0 || prefix > (family === 6 ? 128 : 32)) return invalid()
  }
  const words: number[] = []
  if (family === 4) {
    const octets: number[] = []
    if (cidr && /^0[xX][0-9A-Fa-f]+$/u.test(addrPart)) {
      const hex = addrPart.slice(2)
      if (hex.length > 8) return invalid()
      for (let i = 0; i < hex.length; i += 2) octets.push(parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16))
    } else {
      const parts = addrPart.split('.')
      if (parts.length > 4 || parts.length === 0) return invalid()
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!
        if (part === '') {
          if (!cidr && i === parts.length - 1 && parts.length > 1 && slash >= 0) break
          return invalid()
        }
        if (!/^[0-9]+$/u.test(part)) return invalid()
        const n = Number(part)
        if (n > 255) return invalid()
        octets.push(n)
      }
    }
    if (octets.length === 0) return invalid()
    const count = octets.length
    if (slash < 0) {
      if (cidr) {
        prefix = octets[0]! >= 240 ? 32 : octets[0]! >= 224 ? 8 : octets[0]! >= 192 ? 24 : octets[0]! >= 128 ? 16 : 8
        if (prefix < count * 8) prefix = count * 8
        if (prefix === 8 && octets[0] === 224) prefix = 4
      } else if (count !== 4) return invalid()
    } else if (!cidr && Math.floor(prefix / 8) > count) return invalid()
    while (octets.length < 4) octets.push(0)
    words.push(octets[0]! * 256 + octets[1]!, octets[2]! * 256 + octets[3]!)
  } else {
    let compression = -1, index = 0
    if (addrPart.startsWith(':')) {
      if (!addrPart.startsWith('::')) return invalid()
      compression = 0
      index = 2
    }
    while (index < addrPart.length) {
      let stop = addrPart.indexOf(':', index)
      if (stop < 0) stop = addrPart.length
      const seg = addrPart.slice(index, stop)
      if (seg.includes('.')) {
        if (stop !== addrPart.length || words.length > 6) return invalid()
        const parts = seg.split('.')
        if (parts.length > 4) return invalid()
        const octets: number[] = []
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i]!
          if (p === '') {
            if (i === parts.length - 1 && slash >= 0 && octets.length < 4) { octets.push(0); break }
            return invalid()
          }
          if (!/^[0-9]+$/u.test(p) || (p.length > 1 && p[0] === '0')) return invalid()
          const n = Number(p)
          if (n > 255) return invalid()
          octets.push(n)
        }
        while (octets.length < 4) octets.push(0)
        words.push(octets[0]! * 256 + octets[1]!, octets[2]! * 256 + octets[3]!)
        index = stop
        break
      }
      if (seg.length === 0 || seg.length > 4 || words.length === 8 || !/^[0-9A-Fa-f]+$/u.test(seg)) return invalid()
      words.push(parseInt(seg, 16))
      index = stop
      if (index < addrPart.length) {
        index++
        if (index === addrPart.length) return invalid()
        if (addrPart[index] === ':') {
          if (compression >= 0) return invalid()
          compression = words.length
          index++
        }
      }
    }
    if (compression >= 0) {
      if (words.length >= 8) return invalid()
      words.splice(compression, 0, ...new Array<number>(8 - words.length).fill(0))
    } else if (words.length !== 8) return invalid()
  }
  if (cidr) {
    let rem = prefix
    for (const w of words) {
      const keep = Math.min(16, rem)
      rem -= keep
      if (keep < 16 && (w & ((1 << (16 - keep)) - 1)) !== 0) return 'invalid cidr value: "' + text + '"'
    }
  }
  return null
}
function encodedMacaddrRefusal(text: string | null, eight: boolean): string | null | undefined {
  if (text === null) return null
  const invalid = () => 'invalid input syntax for type ' + (eight ? 'macaddr8' : 'macaddr') + ': "' + text + '"'
  const trimmed = text.replace(/^[ \\t\\n\\r\\v\\f]+|[ \\t\\n\\r\\v\\f]+$/gu, '')
  if (eight) {
    let count = 0, spacer = '', i = 0
    while (i + 1 < trimmed.length) {
      if (!/[0-9A-Fa-f]{2}/u.test(trimmed.slice(i, i + 2))) return invalid()
      count++
      i += 2
      if (i < trimmed.length && (trimmed[i] === ':' || trimmed[i] === '-' || trimmed[i] === '.')) {
        if (spacer === '') spacer = trimmed[i]!
        else if (spacer !== trimmed[i]) return invalid()
        i++
      }
    }
    return i === trimmed.length && (count === 6 || count === 8) ? null : invalid()
  }
  if (/[+]|0[xX]|(?:^|[:.-])-/.test(trimmed)) return undefined
  const h = '[0-9A-Fa-f]'
  const ok =
    new RegExp('^' + h + '{1,2}(?::' + h + '{1,2}){5}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{1,2}(?:-' + h + '{1,2}){5}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{6}[:\\-]' + h + '{6}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{4}(?:\\.' + h + '{4}){2}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{4}(?:-' + h + '{4}){2}$', 'u').test(trimmed) ||
    new RegExp('^' + h + '{12}$', 'u').test(trimmed)
  return ok ? null : invalid()
}
function decodeBool(value: string | null): boolean | null {
  return value === null ? null : value === 't'
}
function encodeBool(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'boolean') return encodeInvalid(name, 'boolean')
  return value ? 't' : 'f'
}
function decodeInt(value: string | null): number | null {
  return value === null ? null : Number(value)
}
function encodeInt(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'integer')
  if (!Number.isSafeInteger(value)) return encodeRefused(name, 'integer')
  return String(value)
}
function decodeBigint(value: string | null): bigint | null {
  return value === null ? null : BigInt(value)
}
function encodeBigint(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'bigint') return encodeInvalid(name, 'bigint')
  return String(value)
}
function decodeFloat(value: string | null): number | null {
  return value === null ? null : Number(value)
}
function encodeFloat(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'floating-point')
  return Object.is(value, -0) ? '-0' : String(value)
}
function decodeFloat4(value: string | null): number | null {
  // The shortest real text names one float4; rounding it through a double cannot change it.
  return value === null ? null : Math.fround(Number(value))
}
function encodeFloat4(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number') return encodeInvalid(name, 'floating-point')
  return Object.is(value, -0) ? '-0' : String(value)
}
// A numeric is read into the numeric module's value, whose arithmetic is PostgreSQL's.
function decodeNumeric(value: string | null): _PgsidNumeric | null {
  return value === null ? null : _numeric.numericFromServer(value)
}
// Any copy of the numeric module makes a value this recognises; it is sent as its exact text.
function encodeNumeric(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || (value as Record<symbol, unknown>)[Symbol.for('pgsid.numeric')] !== true)
    return encodeInvalid(name, 'numeric')
  return String(value)
}
function decodeText(value: string | null): string | null {
  return value
}
// UTF-8, which drivers send text in, has no lone surrogate.
function encodeText(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return encodeInvalid(name, 'text')
  if (/[\\uD800-\\uDFFF]/u.test(value)) return encodeRefused(name, 'text')
  return value
}
function decodeBytea(value: string | null): Uint8Array | null {
  if (value === null) return null
  if (value.startsWith('\\\\x')) {
    const bytes = new Uint8Array((value.length - 2) / 2)
    for (let index = 0; index < bytes.length; index++) bytes[index] = parseInt(value.slice(2 + index * 2, 4 + index * 2), 16)
    return bytes
  }
  const bytes: number[] = []
  for (let index = 0; index < value.length; ) {
    if (value[index] !== '\\\\') bytes.push(value.charCodeAt(index++))
    else if (value[index + 1] === '\\\\') {
      bytes.push(92)
      index += 2
    } else {
      bytes.push(parseInt(value.slice(index + 1, index + 4), 8))
      index += 4
    }
  }
  return Uint8Array.from(bytes)
}
function encodeBytea(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!(value instanceof Uint8Array)) return encodeInvalid(name, 'bytea')
  let text = '\\\\x'
  for (const byte of value) text += byte.toString(16).padStart(2, '0')
  return text
}
function jsonContainer(text: string, validate?: (value: unknown) => Error | null): _PgsidJson<unknown> {
  let read: { value: unknown } | { error: Error } | undefined
  const parsed = () => {
    if (!read)
      try {
        const value: unknown = JSON.parse(text)
        const error = validate?.(value) ?? null
        read = error ? { error } : { value }
      } catch (error) {
        read = { error: error instanceof Error ? error : new Error(String(error)) }
      }
    return read
  }
  return Object.assign(Object.create(null), {
    [Symbol.for('pgsid.json')]: true,
    text,
    value() {
      const result = parsed()
      return 'error' in result ? { ok: false, error: result.error } : { ok: true, value: result.value }
    },
  }) as _PgsidJson<unknown>
}
function isJson(value: unknown): value is _PgsidJson<unknown> {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[Symbol.for('pgsid.json')] === true && typeof (value as { text?: unknown }).text === 'string'
}
function decodeJson(value: string | null): unknown {
  return value === null ? null : jsonContainer(value)
}
// A JSON value is sent as its container's text; a plain null is SQL NULL.
function encodeJson(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!isJson(value)) return encodeInvalid(name, 'JSON')
  if (/[\\uD800-\\uDFFF]/u.test(value.text)) return encodeRefused(name, 'JSON')
  return value.text
}
// A column's JSON Schema checks its value when it is read, not when the row is.
function checkedJson(value: unknown, validate: (value: unknown) => Error | null): unknown {
  return isJson(value) ? jsonContainer(value.text, validate) : value
}

function readRange(value: string, start: number, element: (item: string | null) => unknown): [unknown, number] {
  if (value.startsWith('empty', start)) return [{ empty: true }, start + 5]
  const lowerInclusive = value[start] === '['
  let index = start + 1
  const bound = (): unknown | undefined => {
    if (value[index] === ',' || value[index] === ']' || value[index] === ')') return undefined
    let text = ''
    let quoted = false
    while (index < value.length) {
      const character = value[index]!
      if (character === '"') {
        if (quoted && value[index + 1] === '"') {
          text += '"'
          index += 2
        } else {
          quoted = !quoted
          index++
        }
      } else if (character === '\\\\') {
        text += value[index + 1]
        index += 2
      } else if (!quoted && (character === ',' || character === ']' || character === ')')) break
      else {
        text += character
        index++
      }
    }
    return element(text)
  }
  const lower = bound()
  index++
  const upper = bound()
  const upperInclusive = value[index] === ']'
  return [{ empty: false, lower: lower === undefined ? null : { value: lower, inclusive: lowerInclusive }, upper: upper === undefined ? null : { value: upper, inclusive: upperInclusive } }, index + 1]
}
function decodeRange(value: string | null, element: (item: string | null) => unknown): unknown {
  return value === null ? null : readRange(value, 0, element)[0]
}
function writeRange(value: unknown, element: (item: unknown, name: string) => string | null | { readonly refused: string }, name: string): string | { readonly refused: string } {
  if (!value || typeof value !== 'object' || !('empty' in value) || typeof value.empty !== 'boolean') return encodeInvalid(name, 'range')
  if (value.empty) return 'empty'
  if (!('lower' in value) || !('upper' in value)) return encodeInvalid(name, 'range')
  // An unbounded side is open and empty; a bound is quoted after or before its bracket.
  const bound = (item: unknown, open: string, closed: string): [string, string] | { readonly refused: string } => {
    if (item === null) return [open, '']
    if (!item || typeof item !== 'object' || !('value' in item) || !('inclusive' in item) || typeof item.inclusive !== 'boolean' || item.value === null || item.value === undefined) return encodeInvalid(name, 'range')
    const text = element(item.value, name)
    if (text === null) return encodeInvalid(name, 'range')
    if (typeof text !== 'string') return text
    return [item.inclusive ? closed : open, '"' + text.replace(/["\\\\]/gu, '\\\\$&') + '"']
  }
  const lower = bound(value.lower, '(', '[')
  if (!Array.isArray(lower)) return lower
  const upper = bound(value.upper, ')', ']')
  if (!Array.isArray(upper)) return upper
  return lower[0] + lower[1] + ',' + upper[1] + upper[0]
}
function encodeRange(value: unknown, element: (item: unknown, name: string) => string | null | { readonly refused: string }, name: string): string | null | { readonly refused: string } {
  return value === null || value === undefined ? null : writeRange(value, element, name)
}
function decodeComposite(value: string | null, fields: readonly (readonly [string, (item: string | null) => unknown])[]): unknown {
  if (value === null) return null
  const row: Record<string, unknown> = {}
  let index = 1
  for (const [name, element] of fields) {
    if (value[index] === ',' || value[index] === ')') row[name] = element(null)
    else {
      let text = ''
      let quoted = false
      while (index < value.length) {
        const character = value[index]!
        if (character === '"') {
          if (quoted && value[index + 1] === '"') {
            text += '"'
            index += 2
          } else {
            quoted = !quoted
            index++
          }
        } else if (character === '\\\\') {
          text += value[index + 1]
          index += 2
        } else if (!quoted && (character === ',' || character === ')')) break
        else {
          text += character
          index++
        }
      }
      row[name] = element(text)
    }
    index++
  }
  return row
}
function encodeComposite(value: unknown, fields: readonly (readonly [string, (item: unknown, name: string) => string | null | { readonly refused: string }])[], name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return encodeInvalid(name, 'composite')
  const parts: string[] = []
  for (const [field, element] of fields) {
    const text = element((value as Record<string, unknown>)[field], name)
    if (text !== null && typeof text !== 'string') return text
    parts.push(text === null ? '' : '"' + text.replace(/["\\\\]/gu, '\\\\$&') + '"')
  }
  return '(' + parts.join(',') + ')'
}
function decodeMultirange(value: string | null, element: (item: string | null) => unknown): unknown {
  if (value === null) return null
  const ranges: unknown[] = []
  for (let index = 1; value[index] !== '}'; ) {
    const [range, next] = readRange(value, index, element)
    ranges.push(range)
    index = value[next] === ',' ? next + 1 : next
  }
  return ranges
}
function encodeMultirange(value: unknown, element: (item: unknown, name: string) => string | null | { readonly refused: string }, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value)) return encodeInvalid(name, 'multirange')
  const ranges: string[] = []
  for (const range of value) {
    const text = writeRange(range, element, name)
    if (typeof text !== 'string') return text
    ranges.push(text)
  }
  return '{' + ranges.join(',') + '}'
}
// Calendar arithmetic is proleptic Gregorian with astronomical years, as the server's is; output is
// read in the ISO date style that client libraries already assume.
function temporalOutput(type: string, value: string): never {
  throw new TypeError('Unexpected ' + type + ' output ' + JSON.stringify(value) + '; generated code reads the ISO DateStyle and the postgres or iso_8601 IntervalStyle')
}
function civilDays(year: number, month: number, day: number): number {
  const shifted = month <= 2 ? year - 1 : year
  const era = Math.floor(shifted / 400)
  const yearOfEra = shifted - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  return era * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear - 719468
}
function civilDate(days: number): [number, number, number] {
  const shifted = days + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365)
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153)
  const month = shiftedMonth + (shiftedMonth < 10 ? 3 : -9)
  return [yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1]
}
function serverDate(year: number, month: number, day: number): string {
  const pad = (part: number) => String(part).padStart(2, '0')
  return String(year <= 0 ? 1 - year : year).padStart(4, '0') + '-' + pad(month) + '-' + pad(day)
}
function serverClock(microseconds: bigint): string {
  const pad = (part: bigint) => String(part).padStart(2, '0')
  return pad(microseconds / 3600000000n) + ':' + pad((microseconds / 60000000n) % 60n) + ':' + pad((microseconds / 1000000n) % 60n) + '.' + String(microseconds % 1000000n).padStart(6, '0')
}
function serverTimestamp(value: unknown, field: string, name: string, type: string, zone: string): string | null {
  if (value === null || value === undefined) return null
  if (value && typeof value === 'object' && 'infinity' in value && (value.infinity === 1 || value.infinity === -1)) return value.infinity === 1 ? 'infinity' : '-infinity'
  if (!value || typeof value !== 'object' || !(field in value) || typeof (value as Record<string, unknown>)[field] !== 'bigint') return encodeInvalid(name, type)
  const microseconds = (value as Record<string, bigint>)[field]!
  let days = microseconds / 86400000000n
  if (days * 86400000000n > microseconds) days -= 1n
  const [year, month, day] = civilDate(Number(days))
  return serverDate(year, month, day) + ' ' + serverClock(microseconds - days * 86400000000n) + zone + (year <= 0 ? ' BC' : '')
}
function readTimestamp(value: string, type: string, zoned: boolean): bigint | { infinity: 1 | -1 } {
  if (value === 'infinity') return { infinity: 1 }
  if (value === '-infinity') return { infinity: -1 }
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\\.([0-9]{1,6}))?(?:([+-])([0-9]{2})(?::([0-9]{2}))?(?::([0-9]{2}))?)?( BC)?$/u.exec(value)
  if (!match || Boolean(match[8]) !== zoned) return temporalOutput(type, value)
  const year = match[12] ? 1 - Number(match[1]) : Number(match[1])
  const seconds = Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6])
  const offset = match[8] ? (match[8] === '-' ? -1 : 1) * (Number(match[9]) * 3600 + Number(match[10] ?? 0) * 60 + Number(match[11] ?? 0)) : 0
  return BigInt(civilDays(year, Number(match[2]), Number(match[3]))) * 86400000000n + BigInt(seconds - offset) * 1000000n + BigInt((match[7] ?? '').padEnd(6, '0'))
}
function decodeDate(value: string | null): string | null {
  if (value === null || value === 'infinity' || value === '-infinity') return value
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2})( BC)?$/u.exec(value)
  if (!match) return temporalOutput('date', value)
  const year = match[4] ? 1 - Number(match[1]) : Number(match[1])
  const text = year >= 0 && year <= 9999 ? String(year).padStart(4, '0') : (year < 0 ? '-' : '+') + String(Math.abs(year)).padStart(6, '0')
  return text + '-' + match[2] + '-' + match[3]
}
function encodeDate(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return encodeInvalid(name, 'date')
  if (value === 'infinity' || value === '-infinity') return value
  const match = /^(?:([0-9]{4})|([+-][0-9]{6,}))-([0-9]{2})-([0-9]{2})$/u.exec(value)
  if (!match || match[2] === '-000000') return encodeRefused(name, 'date')
  const year = Number(match[1] ?? match[2])
  return serverDate(year, Number(match[3]), Number(match[4])) + (year <= 0 ? ' BC' : '')
}
function decodeTimestamp(value: string | null): unknown {
  if (value === null) return null
  const read = readTimestamp(value, 'timestamp', false)
  return typeof read === 'bigint' ? { localMicroseconds: read } : read
}
function encodeTimestamp(value: unknown, name: string): string | null {
  return serverTimestamp(value, 'localMicroseconds', name, 'timestamp', '')
}
function decodeTimestamptz(value: string | null): unknown {
  if (value === null) return null
  const read = readTimestamp(value, 'timestamptz', true)
  return typeof read === 'bigint' ? { epochMicroseconds: read } : read
}
function encodeTimestamptz(value: unknown, name: string): string | null {
  return serverTimestamp(value, 'epochMicroseconds', name, 'timestamptz', '+00')
}
function readClock(value: string, type: string): [number, number] {
  const match = /^([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\\.([0-9]{1,6}))?(?:([+-])([0-9]{2})(?::([0-9]{2}))?(?::([0-9]{2}))?)?$/u.exec(value)
  if (!match || Boolean(match[5]) !== (type === 'timetz')) return temporalOutput(type, value)
  const microseconds = (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000000 + Number((match[4] ?? '').padEnd(6, '0'))
  return [microseconds, match[5] ? (match[5] === '-' ? -1 : 1) * (Number(match[6]) * 3600 + Number(match[7] ?? 0) * 60 + Number(match[8] ?? 0)) : 0]
}
function decodeTime(value: string | null): unknown {
  return value === null ? null : { microseconds: readClock(value, 'time')[0] }
}
function encodeTime(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('microseconds' in value) || typeof value.microseconds !== 'number') return encodeInvalid(name, 'time')
  if (!Number.isSafeInteger(value.microseconds) || value.microseconds < 0) return encodeRefused(name, 'time')
  return serverClock(BigInt(value.microseconds))
}
function decodeTimetz(value: string | null): unknown {
  if (value === null) return null
  const [microseconds, offsetSeconds] = readClock(value, 'timetz')
  return { microseconds, offsetSeconds }
}
function encodeTimetz(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('microseconds' in value) || !('offsetSeconds' in value) || typeof value.microseconds !== 'number' || typeof value.offsetSeconds !== 'number') return encodeInvalid(name, 'timetz')
  if (!Number.isSafeInteger(value.microseconds) || value.microseconds < 0 || !Number.isSafeInteger(value.offsetSeconds)) return encodeRefused(name, 'timetz')
  const offset = Math.abs(value.offsetSeconds)
  const pad = (part: number) => String(part).padStart(2, '0')
  return serverClock(BigInt(value.microseconds)) + (value.offsetSeconds < 0 ? '-' : '+') + pad(Math.floor(offset / 3600)) + ':' + pad(Math.floor(offset / 60) % 60) + ':' + pad(offset % 60)
}
function decodeInterval(value: string | null): unknown {
  if (value === null) return null
  if (value === 'infinity') return { infinity: 1 }
  if (value === '-infinity') return { infinity: -1 }
  const fraction = (sign: string | undefined, whole: string | undefined, part: string | undefined) => (sign === '-' ? -1n : 1n) * (BigInt(whole ?? 0) * 1000000n + BigInt((part ?? '').padEnd(6, '0')))
  const postgres = /^(?:([+-]?[0-9]+) years? ?)?(?:([+-]?[0-9]+) mons? ?)?(?:([+-]?[0-9]+) days? ?)?(?:([+-])?([0-9]+):([0-9]{2}):([0-9]{2})(?:\\.([0-9]{1,6}))?)?$/u.exec(value)
  if (postgres && value !== '')
    return {
      months: Number(postgres[1] ?? 0) * 12 + Number(postgres[2] ?? 0),
      days: Number(postgres[3] ?? 0),
      microseconds: (postgres[4] === '-' ? -1n : 1n) * ((BigInt(postgres[5] ?? 0) * 3600n + BigInt(postgres[6] ?? 0) * 60n) * 1000000n) + fraction(postgres[4], postgres[7], postgres[8]),
    }
  const iso = /^P(?:(-?[0-9]+)Y)?(?:(-?[0-9]+)M)?(?:(-?[0-9]+)D)?(?:T(?:(-?[0-9]+)H)?(?:(-?[0-9]+)M)?(?:(-?)([0-9]+)(?:\\.([0-9]{1,6}))?S)?)?$/u.exec(value)
  if (!iso) return temporalOutput('interval', value)
  return {
    months: Number(iso[1] ?? 0) * 12 + Number(iso[2] ?? 0),
    days: Number(iso[3] ?? 0),
    microseconds: (BigInt(iso[4] ?? 0) * 3600n + BigInt(iso[5] ?? 0) * 60n) * 1000000n + fraction(iso[6], iso[7], iso[8]),
  }
}
function encodeInterval(value: unknown, name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  if (value && typeof value === 'object' && 'infinity' in value && (value.infinity === 1 || value.infinity === -1)) return value.infinity === 1 ? 'infinity' : '-infinity'
  if (!value || typeof value !== 'object' || !('months' in value) || !('days' in value) || !('microseconds' in value) || typeof value.months !== 'number' || typeof value.days !== 'number' || typeof value.microseconds !== 'bigint') return encodeInvalid(name, 'interval')
  if (!Number.isSafeInteger(value.months) || !Number.isSafeInteger(value.days)) return encodeRefused(name, 'interval')
  // Under the SQL-standard style a leading minus also negates later unsigned fields.
  const signed = (part: number | bigint) => (part < 0 ? '' : '+') + part
  return signed(value.months) + ' mons ' + signed(value.days) + ' days ' + signed(value.microseconds) + ' microseconds'
}
// Geometric output prints each float the way float8 output does, so every coordinate reads back
// exactly; input is written in the same notation.
function geometryOutput(type: string, value: string): never {
  throw new TypeError('Unexpected ' + type + ' output ' + JSON.stringify(value))
}
function geometryPoints(value: string): { x: number; y: number }[] {
  return [...value.matchAll(/\\(([^,()]+),([^,()]+)\\)/gu)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }))
}
function geometryNumber(value: unknown): value is number {
  return typeof value === 'number'
}
function geometryText(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value)
}
function geometryPoint(value: unknown, name: string, type: string): string {
  if (!value || typeof value !== 'object' || !('x' in value) || !('y' in value) || !geometryNumber(value.x) || !geometryNumber(value.y)) return encodeInvalid(name, type)
  return '(' + geometryText(value.x) + ',' + geometryText(value.y) + ')'
}
function geometryPointList(value: unknown, name: string, type: string): string {
  if (!Array.isArray(value)) return encodeInvalid(name, type)
  return value.map((point) => geometryPoint(point, name, type)).join(',')
}
function decodePoint(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 1 ? points[0] : geometryOutput('point', value)
}
function encodePoint(value: unknown, name: string): string | null {
  return value === null || value === undefined ? null : geometryPoint(value, name, 'point')
}
function decodeLine(value: string | null): unknown {
  if (value === null) return null
  const match = /^\\{([^,]+),([^,]+),([^}]+)\\}$/u.exec(value)
  return match ? { a: Number(match[1]), b: Number(match[2]), c: Number(match[3]) } : geometryOutput('line', value)
}
function encodeLine(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('a' in value) || !('b' in value) || !('c' in value) || !geometryNumber(value.a) || !geometryNumber(value.b) || !geometryNumber(value.c)) return encodeInvalid(name, 'line')
  return '{' + geometryText(value.a) + ',' + geometryText(value.b) + ',' + geometryText(value.c) + '}'
}
function decodeLseg(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 2 ? { start: points[0], end: points[1] } : geometryOutput('lseg', value)
}
function encodeLseg(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('start' in value) || !('end' in value)) return encodeInvalid(name, 'lseg')
  return '[' + geometryPoint(value.start, name, 'lseg') + ',' + geometryPoint(value.end, name, 'lseg') + ']'
}
function decodeBox(value: string | null): unknown {
  if (value === null) return null
  const points = geometryPoints(value)
  return points.length === 2 ? { high: points[0], low: points[1] } : geometryOutput('box', value)
}
function encodeBox(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('high' in value) || !('low' in value)) return encodeInvalid(name, 'box')
  return geometryPoint(value.high, name, 'box') + ',' + geometryPoint(value.low, name, 'box')
}
function decodePath(value: string | null): unknown {
  if (value === null) return null
  if (value[0] !== '[' && value[0] !== '(') return geometryOutput('path', value)
  return { closed: value[0] === '(', points: geometryPoints(value) }
}
function encodePath(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('closed' in value) || !('points' in value) || typeof value.closed !== 'boolean') return encodeInvalid(name, 'path')
  const points = geometryPointList(value.points, name, 'path')
  return value.closed ? '(' + points + ')' : '[' + points + ']'
}
function decodePolygon(value: string | null): unknown {
  return value === null ? null : { points: geometryPoints(value) }
}
function encodePolygon(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('points' in value)) return encodeInvalid(name, 'polygon')
  return '(' + geometryPointList(value.points, name, 'polygon') + ')'
}
function decodeCircle(value: string | null): unknown {
  if (value === null) return null
  const match = /^<\\(([^,]+),([^)]+)\\),([^>]+)>$/u.exec(value)
  return match ? { center: { x: Number(match[1]), y: Number(match[2]) }, radius: Number(match[3]) } : geometryOutput('circle', value)
}
function encodeCircle(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== 'object' || !('center' in value) || !('radius' in value) || !geometryNumber(value.radius)) return encodeInvalid(name, 'circle')
  return '<' + geometryPoint(value.center, name, 'circle') + ',' + geometryText(value.radius) + '>'
}
// An array has the dimension counts its type declares, never ones inferred from nesting: each
// declared level is a list, and an element that is itself a list stays one element.
function arrayDimensionError(depth: number, dimensions: readonly number[], setting: string): never {
  throw new Error('The server returned an array of ' + depth + ' dimensions where ' + setting + ' allows ' + dimensions.join(' or '))
}
function decodeArray(value: string | null, element: (item: string | null) => unknown, delimiter: string, dimensions: readonly number[], setting: string): unknown {
  if (value === null) return null
  // The server's array output; anything else means the codec does not fit the column.
  const malformed = (): never => {
    throw new TypeError('Malformed array text: ' + JSON.stringify(value))
  }
  let index = value.startsWith('[') ? value.indexOf('=') + 1 : 0
  if (value[index] !== '{') malformed()
  let depth = 0
  while (value[index + depth] === '{') depth++
  if (value[index + depth] === '}' && depth === 1) depth = 0
  if (depth && !dimensions.includes(depth)) arrayDimensionError(depth, dimensions, setting)
  const list = (): unknown[] => {
    index++
    const items: unknown[] = []
    if (value[index] === '}') {
      index++
      return items
    }
    for (;;) {
      if (value[index] === '{') items.push(list())
      else if (value[index] === '"') {
        let text = ''
        for (index++; value[index] !== '"'; index++) {
          if (index >= value.length) malformed()
          text += value[index] === '\\\\' ? value[++index] : value[index]
        }
        index++
        items.push(element(text))
      } else {
        const start = index
        while (value[index] !== delimiter && value[index] !== '}') if (++index > value.length) malformed()
        const text = value.slice(start, index)
        items.push(element(text === 'NULL' ? null : text))
      }
      if (value[index] !== delimiter && value[index] !== '}') malformed()
      if (value[index++] === '}') return items
    }
  }
  const elements = list()
  return dimensions.length === 1 ? elements : { dimensions: depth || dimensions[0], elements }
}
function encodeArray(value: unknown, element: (item: unknown, name: string) => string | null | { readonly refused: string }, delimiter: string, dimensions: readonly number[], name: string): string | null | { readonly refused: string } {
  if (value === null || value === undefined) return null
  let depth = dimensions[0]!
  if (dimensions.length > 1) {
    if (!value || typeof value !== 'object' || !('dimensions' in value) || !('elements' in value) || typeof value.dimensions !== 'number' || !dimensions.includes(value.dimensions)) return encodeInvalid(name, 'array')
    depth = value.dimensions
    value = value.elements
  }
  const list = (items: unknown, level: number): string | { readonly refused: string } => {
    if (!Array.isArray(items)) return encodeInvalid(name, 'array')
    const parts: string[] = []
    for (const item of items) {
      const text = level > 1 ? list(item, level - 1) : item === null ? null : element(item, name)
      if (text !== null && typeof text !== 'string') return text
      parts.push(level > 1 ? text! : text === null ? 'NULL' : '"' + text.replace(/[\\\\"]/gu, '\\\\$&') + '"')
    }
    return '{' + parts.join(delimiter) + '}'
  }
  return list(value, depth)
}`

// Each driver is asked for the server's text unchanged; built-in type identifiers are fixed by
// PostgreSQL, and every user-defined type is already left as text.
export const typescriptQueryableSource = `export type PgsidJsonValue = null | boolean | number | string | PgsidJsonValue[] | { [key: string]: PgsidJsonValue }
export interface PgsidJson<T = PgsidJsonValue> {
  readonly text: string
  value(): Result<T, Error>
}
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }
// A JSON value to send: json(value) serializes it, jsonText(text) sends the text as written. A
// JSON null document is json(null); a plain null is SQL NULL.
export function json<T = PgsidJsonValue>(value: T): PgsidJson<T> {
  const text = JSON.stringify(value)
  if (typeof text !== 'string') throw new TypeError('A JSON value cannot be undefined, a function or a symbol')
  return jsonText<T>(text)
}
export function jsonText<T = PgsidJsonValue>(text: string): PgsidJson<T> {
  if (typeof text !== 'string') throw new TypeError('JSON text must be a string')
  let read: { value: T } | { error: Error } | undefined
  const parsed = () => {
    if (!read)
      try {
        read = { value: JSON.parse(text) as T }
      } catch (error) {
        read = { error: error instanceof Error ? error : new Error(String(error)) }
      }
    return read
  }
  return Object.assign(Object.create(null), {
    [Symbol.for('pgsid.json')]: true,
    text,
    value(): Result<T, Error> {
      const result = parsed()
      return 'error' in result ? { ok: false, error: result.error } : { ok: true, value: result.value }
    },
  }) as PgsidJson<T>
}
export interface Queryable {
  queryText(sql: string, values: readonly (string | null)[]): Promise<QueryText>
}
export type QueryText = { rows: readonly (readonly (string | null)[])[]; rowCount?: number | null }
// An error the server raised, or one the generated code raised in its place before sending: the
// SQLSTATE and message the server reports, and the table or domain and constraint it names.
export class SqlError<Code extends string = string> extends Error {
  readonly kind = 'sql'
  readonly code: Code
  readonly owner: string | undefined
  readonly constraint: string | undefined
  override readonly cause: unknown
  constructor(code: Code, message: string, owner?: string, constraint?: string, cause?: unknown) {
    super(message)
    this.name = 'SqlError'
    this.code = code
    this.owner = owner
    this.constraint = constraint
    this.cause = cause
  }
}
// A failure of the driver itself, such as a lost connection, which carries no SQLSTATE.
export class DriverError extends Error {
  readonly kind = 'driver'
  override readonly cause: unknown
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'DriverError'
    this.cause = cause
  }
}
export type QueryError = QueryValidationError | SqlError | DriverError | ConversionError
// A query's failure where the server refuses reading one of its parameters, returned before
// anything is sent: the parameter, as the query names it, and the error the server raises.
export type ParameterReadingFailure = { readonly ok: false; readonly error: SqlError; readonly parameter: string }
// A value only the database can compute, because it depends on the database or the session, such
// as the collation's order of texts: why, as the message, and the declarable settings it waits on.
export class UndecidedDatabaseError extends Error {
  readonly kind = 'database'
  readonly waits: readonly string[]
  constructor(reason: string, waits: readonly string[] = []) {
    super(reason)
    this.name = 'UndecidedDatabaseError'
    this.waits = waits
  }
}
// A value the evaluator does not support computing, saying what as the message. Only the database
// can then compute it.
export class UnsupportedError extends Error {
  readonly kind = 'unsupported'
  constructor(reason: string) {
    super(reason)
    this.name = 'UnsupportedError'
  }
}
// A value the generated code cannot read into its type, failing as reading the server's value into
// that type would, with the reader's own error as the cause where it raised one; or a parameter
// value its type allows that no driver sends, such as a fractional integer or a lone surrogate in
// text, with the CHECK input that holds it as the cause where a CHECK read it.
export class ConversionError extends Error {
  readonly kind = 'conversion'
  override readonly cause: unknown
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ConversionError'
    this.cause = cause
  }
}
export type ExpressionError = SqlError | UndecidedDatabaseError | UnsupportedError | ConversionError
export async function queryResult(db: Queryable, sql: string, values: readonly (string | null)[]): Promise<Result<QueryText, SqlError | DriverError>> {
  try {
    return { ok: true, value: await db.queryText(sql, values) }
  } catch (error) {
    return { ok: false, error: queryFailure(error) }
  }
}
// The rows of a query that returns columns, each holding the server's text of every column the
// query returns, which the row's type counts. A row holding other columns is output the query's
// decoders cannot read.
export async function queryRows<Row extends readonly (string | null)[]>(db: Queryable, sql: string, values: readonly (string | null)[], columns: Row['length']): Promise<Result<readonly Row[], SqlError | DriverError>> {
  const result = await queryResult(db, sql, values)
  if (!result.ok) return result
  for (const row of result.value.rows)
    if (row.length !== columns) throw new Error('The server returned ' + row.length + ' columns where the query returns ' + columns)
  return { ok: true, value: result.value.rows as readonly Row[] }
}
// Drivers report the server's error fields under these names; a code that is no SQLSTATE is the
// driver's own.
function queryFailure(error: unknown): SqlError | DriverError {
  if (typeof error !== 'object' || error === null) return new DriverError(error)
  const fields = error as { code?: unknown; message?: unknown; schema?: unknown; table?: unknown; dataType?: unknown; constraint?: unknown }
  if (typeof fields.code !== 'string' || !/^[0-9A-Z]{5}$/u.test(fields.code)) return new DriverError(error)
  const name = typeof fields.table === 'string' ? fields.table : typeof fields.dataType === 'string' ? fields.dataType : undefined
  const owner = name === undefined ? undefined : typeof fields.schema === 'string' ? fields.schema + '.' + name : name
  return new SqlError(fields.code, typeof fields.message === 'string' ? fields.message : 'SQL error ' + fields.code, owner, typeof fields.constraint === 'string' ? fields.constraint : undefined, error)
}
const textParser = (value: string): string => value
export function fromPg(client: { query(config: { text: string; values: (string | null)[]; rowMode: 'array'; types: { getTypeParser: (...args: never[]) => (value: string) => string } }): Promise<{ rows: unknown[]; rowCount: number | null }> }): Queryable {
  const types = { getTypeParser: () => textParser }
  return {
    async queryText(text, values) {
      const result = await client.query({ text, values: [...values], rowMode: 'array', types })
      return { rows: result.rows as (string | null)[][], rowCount: result.rowCount }
    },
  }
}
// PGlite copies the parsers a query is given into a new map every time, so the identities name only
// the types it converts: those the instance holds a parser or serializer for.
function pgliteText(converted: object): Record<string, (value: string) => string> {
  const text: Record<string, (value: string) => string> = {}
  for (const type of Object.keys(converted)) text[type] = textParser
  return text
}
// A transaction does not show the instance's maps. PGlite keys them by type and reads array types
// only outside a transaction, so a transaction's identities name every type the database holds
// when the adapter first queries in it, read in that transaction. A transaction that refuses the
// read refuses the query too, and the read's error is the query's.
type PgliteText = { parsers: Record<string, (value: string) => string>; serializers: Record<string, (value: string) => string> }
const pgliteTransactionText = new WeakMap<object, PgliteText>()
async function pgliteTypesText(db: Parameters<typeof fromPglite>[0]): Promise<PgliteText> {
  const known = pgliteTransactionText.get(db)
  if (known !== undefined) return known
  const types = await db.query('SELECT oid FROM pg_catalog.pg_type', [], { rowMode: 'array', parsers: { 26: textParser }, serializers: {} })
  const text: Record<string, (value: string) => string> = {}
  for (const row of types.rows as (string | null)[][]) text[row[0]!] = textParser
  const read = { parsers: text, serializers: text }
  pgliteTransactionText.set(db, read)
  return read
}
export function fromPglite(db: { readonly parsers?: object; readonly serializers?: object; query(sql: string, params: unknown[], options: { rowMode: 'array'; parsers: Record<number, (value: string) => string>; serializers: Record<number, (value: unknown) => string> }): Promise<{ rows: unknown[]; affectedRows?: number }> }): Queryable {
  return {
    async queryText(sql, values) {
      const { parsers, serializers } = db.parsers !== undefined && db.serializers !== undefined ? { parsers: pgliteText(db.parsers), serializers: pgliteText(db.serializers) } : await pgliteTypesText(db)
      const result = await db.query(sql, [...values], { rowMode: 'array', parsers, serializers: serializers as Record<number, (value: unknown) => string> })
      return { rows: result.rows as (string | null)[][], rowCount: result.affectedRows ?? null }
    },
  }
}`
