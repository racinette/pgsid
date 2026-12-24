import { expect } from 'vitest'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result } from '../../packages/runtime/src/queryable.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

export type PublicNumeric = { toString(): string }
export type PublicJson = { toString(): string; value(): unknown }
export type PublicUuid = { toString(): string }
export type PublicDate = { toString(): string }
export type PublicTimestamp = { toString(): string }
export type PublicInterval = { toString(): string }
export type PublicMoney = { readonly units: bigint; toString(): string }
// The addresses, the bit strings and the geometric values, each printing its canonical text.
export type PublicText = { toString(): string }
export type PublicTime = { readonly microseconds: bigint; toString(): string }
export type PublicTimetz = {
  readonly microseconds: bigint
  readonly offsetSeconds: number
  toString(): string
}

// A row whose texts in the columns named, alone or in lists, are the values made of them; anything
// else is left as it is.
export function withValues(
  row: Record<string, unknown>,
  makers: Record<string, (text: string) => unknown>,
): Record<string, unknown> {
  const made = (value: unknown, make: (text: string) => unknown): unknown =>
    typeof value === 'string'
      ? make(value)
      : Array.isArray(value)
        ? value.map((item) => made(item, make))
        : value
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => {
      const make = Object.hasOwn(makers, name) ? makers[name] : undefined
      return [name, make === undefined ? value : made(value, make)]
    }),
  )
}

// The types whose values the runtime package makes of a text alone or of it and what a server of
// UTF8 on Linux reads with: the positions, the snapshots, the catalogs' vectors and names, paths
// and access privileges.
const systemConstructors = {
  '"char"': ['system', 'parseChar', true],
  pg_lsn: ['system', 'pgLsn', false],
  tid: ['system', 'parseTid', true],
  pg_snapshot: ['system', 'pgSnapshot', false],
  txid_snapshot: ['system', 'txidSnapshot', false],
  refcursor: ['system', 'refcursor', false],
  int2vector: ['system', 'parseInt2vector', false],
  oidvector: ['system', 'parseOidvector', true],
  jsonpath: ['jsonpath', 'jsonpath', true],
  aclitem: ['aclitem', 'aclitem', true],
} as const
const oidAliases = [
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
] as const
export type SystemType = keyof typeof systemConstructors | (typeof oidAliases)[number]

// The constructors of those types, by type. A text of digits makes an OID alias of that OID, and any
// other one of a name.
export async function publicSystemConstructors(): Promise<
  Record<SystemType, (text: string) => PublicText>
> {
  const setting = (await import(typescriptRuntimeModule('settings'))) as Record<
    'serverEncoding' | 'defaultCollation' | 'identifierInput' | 'maxIdentifierBytes',
    (value: unknown) => Result<unknown, unknown>
  >
  const { oid } = (await import(typescriptRuntimeModule('pg/identifiers'))) as {
    oid(value: number): Result<unknown, unknown>
  }
  const settings = {
    serverEncoding: must(setting.serverEncoding('UTF8')),
    defaultCollation: must(setting.defaultCollation('C')),
    identifierInput: must(
      setting.identifierInput({ binaryPrefix: true, bareHexPrefix: false, longBits: 64 }),
    ),
    maxIdentifierBytes: must(setting.maxIdentifierBytes(63)),
  }
  const made: Partial<Record<SystemType, (text: string) => PublicText>> = {}
  for (const [type, [file, name, reads]] of Object.entries(systemConstructors)) {
    const make = (
      (await import(typescriptRuntimeModule(`pg/${file}`))) as Record<
        string,
        (...given: unknown[]) => Result<PublicText, unknown> | PublicText
      >
    )[name]!
    made[type as SystemType] = (text) => {
      const value = reads ? make(settings, text) : make(text)
      return 'ok' in value ? must(value as Result<PublicText, unknown>) : value
    }
  }
  const aliases = (await import(typescriptRuntimeModule('pg/oid-aliases'))) as Record<
    string,
    (given: unknown) => PublicText
  >
  for (const type of oidAliases)
    made[type] = (text) =>
      /^[0-9]+$/u.test(text)
        ? aliases[`${type}FromOid`]!(must(oid(Number(text))))
        : aliases[`${type}FromName`]!(text)
  return made as Record<SystemType, (text: string) => PublicText>
}

// The value a text makes, and anything else as it is.
export const madeOf =
  (make: (text: string) => unknown) =>
  (given: unknown): unknown =>
    typeof given === 'string' ? make(given) : given

// The same of each text within a list or a record.
export const madeWithin =
  (make: (text: string) => unknown) =>
  (given: unknown): unknown =>
    Array.isArray(given)
      ? given.map(madeWithin(make))
      : typeof given === 'object' &&
          given !== null &&
          Object.getPrototypeOf(given) === Object.prototype
        ? Object.fromEntries(
            Object.entries(given).map(([name, part]) => [name, madeWithin(make)(part)]),
          )
        : madeOf(make)(given)

// No server sends these texts, which are no value of the type at all: its constructor refuses each
// with the error the server's input raises.
export async function expectRefusedAsServer(
  pg: { query(sql: string, parameters: unknown[]): Promise<unknown> },
  type: 'tsvector' | 'tsquery' | 'json' | 'jsonb' | SystemType,
  make: (text: string) => unknown,
  texts: readonly string[],
): Promise<void> {
  const code = (error: unknown) => (error as { code?: string }).code
  for (const text of texts) {
    const server = await pg.query(`SELECT $1::${type}`, [text]).then(() => 'taken', code)
    let made: string | undefined = 'taken'
    try {
      make(text)
    } catch (error) {
      made = code(error)
    }
    expect({ text, code: made }).toEqual({ text, code: server })
    expect(server, text).toMatch(/^[0-9A-Z]{5}$/u)
  }
}

// The constructors of the public values that are not plain data: numerics, uuids, dates, times,
// timestamps, intervals, network addresses, money amounts, bit strings, geometric, text search and
// xml, json and jsonb values, from the runtime package generated code imports, for suites that call
// the generated CHECK API without building a project.
export async function publicValueConstructors(): Promise<{
  numeric(value: string | bigint): PublicNumeric
  // Of a JavaScript value and of a text, for a server whose encoding is UTF8.
  json(value: unknown): PublicJson
  jsonb(value: unknown): PublicJson
  jsonText(text: string): PublicJson
  jsonbText(text: string): PublicJson
  uuid(text: string): PublicUuid
  date(text: string): PublicDate
  time(microseconds: bigint): PublicTime
  timetz(microseconds: bigint, offsetSeconds: number): PublicTimetz
  // Both by their count of microseconds since 1970-01-01 00:00:00, at no zone and at UTC.
  timestamp(microseconds: bigint | 'infinity' | '-infinity'): PublicTimestamp
  timestamptz(microseconds: bigint | 'infinity' | '-infinity'): PublicTimestamp
  interval(months: number, days: number, microseconds: bigint): PublicInterval
  inet(text: string): PublicText
  cidr(text: string): PublicText
  macaddr(text: string): PublicText
  macaddr8(text: string): PublicText
  money(units: bigint): PublicMoney
  bit(text: string): PublicText
  varbit(text: string): PublicText
  point(text: string): PublicText
  line(text: string): PublicText
  lseg(text: string): PublicText
  box(text: string): PublicText
  path(text: string): PublicText
  polygon(text: string): PublicText
  // A circle the server sent, whose radius may be negative.
  circle(text: string): PublicText
  // Of a server whose encoding is UTF8.
  tsvector(text: string): PublicText
  tsquery(text: string): PublicText
  // The values such a server sent as the texts given, which their input functions may refuse.
  tsvectorRead(text: string): PublicText
  tsqueryRead(text: string): PublicText
  // Whether a text is one such a server may send, whether or not its input takes it.
  tsvectorSendable(text: string): boolean
  tsquerySendable(text: string): boolean
  // The content of a text, of such a server too.
  xml(text: string): PublicText
  // The value a server of UTF8 sent as the text given.
  xmlRead(text: string): PublicText
}> {
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric(value: string | bigint): Result<PublicNumeric, unknown>
  }
  type Document = (settings: object, value: unknown) => Result<PublicJson, unknown>
  const documents = (await import(typescriptRuntimeModule('pg/json'))) as Record<
    'json' | 'jsonb' | 'parseJson' | 'parseJsonb',
    Document
  >
  const { uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as {
    uuid(text: string): Result<PublicUuid, unknown>
  }
  const { parseDate } = (await import(typescriptRuntimeModule('pg/date'))) as {
    parseDate(text: string): Result<PublicDate, unknown>
  }
  const { timeFromMicroseconds } = (await import(typescriptRuntimeModule('pg/time'))) as {
    timeFromMicroseconds(microseconds: bigint): Result<PublicTime, unknown>
  }
  const { timetzOf } = (await import(typescriptRuntimeModule('pg/timetz'))) as {
    timetzOf(time: PublicTime, offsetSeconds: number): Result<PublicTimetz, unknown>
  }
  const { unwrapTimestamp } = (await import(typescriptRuntimeModule('timestamp-codec'))) as {
    unwrapTimestamp(count: bigint): PublicTimestamp
  }
  const { unwrapTimestamptz } = (await import(typescriptRuntimeModule('timestamptz-codec'))) as {
    unwrapTimestamptz(count: bigint): PublicTimestamp
  }
  const { intervalOf } = (await import(typescriptRuntimeModule('pg/interval'))) as {
    intervalOf(months: number, days: number, microseconds: bigint): Result<PublicInterval, unknown>
  }
  type FromText = (text: string) => Result<PublicText, unknown>
  const { inet, cidr } = (await import(typescriptRuntimeModule('pg/network'))) as {
    inet: FromText
    cidr: FromText
  }
  const { macaddr, macaddr8 } = (await import(typescriptRuntimeModule('pg/macaddr'))) as {
    macaddr: FromText
    macaddr8: FromText
  }
  const { money } = (await import(typescriptRuntimeModule('pg/money'))) as {
    money(units: bigint): Result<PublicMoney, unknown>
  }
  const { bit, varbit } = (await import(typescriptRuntimeModule('pg/bits'))) as {
    bit: FromText
    varbit: FromText
  }
  const geometry = (await import(typescriptRuntimeModule('pg/geometry'))) as Record<
    'parsePoint' | 'parseLine' | 'parseLseg' | 'parseBox' | 'parsePath' | 'parsePolygon',
    FromText
  >
  const { decodeCircle } = (await import(typescriptRuntimeModule('geometry-codec'))) as {
    decodeCircle(text: string): PublicText
  }
  type FromSettings = (settings: object, text: string) => Result<PublicText, unknown>
  const { parseTsvector, parseTsquery } = (await import(
    typescriptRuntimeModule('pg/text-search')
  )) as { parseTsvector: FromSettings; parseTsquery: FromSettings }
  const { decodeTsvector, decodeTsquery } = (await import(
    typescriptRuntimeModule('text-search-codec')
  )) as Record<
    'decodeTsvector' | 'decodeTsquery',
    (text: string, settings: object) => PublicText & { lexemes(): unknown; root(): unknown }
  >
  const { xmlContent } = (await import(typescriptRuntimeModule('pg/xml'))) as {
    xmlContent: FromSettings
  }
  const { decodeXml } = (await import(typescriptRuntimeModule('xml-codec'))) as {
    decodeXml(text: string, settings: object): PublicText
  }
  const { serverEncoding } = (await import(typescriptRuntimeModule('settings'))) as {
    serverEncoding(name: string): Result<unknown, unknown>
  }
  const utf8 = { serverEncoding: must(serverEncoding('UTF8')) }
  // The server's count, from 2000-01-01, whose ends are the infinities.
  const stored = (microseconds: bigint | 'infinity' | '-infinity'): bigint =>
    microseconds === 'infinity'
      ? 9223372036854775807n
      : microseconds === '-infinity'
        ? -9223372036854775808n
        : microseconds - 946684800000000n
  const reads = (read: () => unknown): boolean => {
    try {
      read()
      return true
    } catch (error) {
      if (/^The server sent text that is no /u.test((error as Error).message)) return false
      throw error
    }
  }
  // Suites build these from what PostgreSQL already accepted, so a rejected value is a
  // defect of the suite rather than an outcome it asserts.
  return {
    numeric: (value) => must(generated.numeric(value)),
    json: (value) => must(documents.json(utf8, value)),
    jsonb: (value) => must(documents.jsonb(utf8, value)),
    jsonText: (text) => must(documents.parseJson(utf8, text)),
    jsonbText: (text) => must(documents.parseJsonb(utf8, text)),
    uuid: (text) => must(uuid(text)),
    date: (text) => must(parseDate(text)),
    time: (microseconds) => must(timeFromMicroseconds(microseconds)),
    timetz: (microseconds, offsetSeconds) =>
      must(timetzOf(must(timeFromMicroseconds(microseconds)), offsetSeconds)),
    timestamp: (microseconds) => unwrapTimestamp(stored(microseconds)),
    timestamptz: (microseconds) => unwrapTimestamptz(stored(microseconds)),
    interval: (months, days, microseconds) => must(intervalOf(months, days, microseconds)),
    inet: (text) => must(inet(text)),
    cidr: (text) => must(cidr(text)),
    macaddr: (text) => must(macaddr(text)),
    macaddr8: (text) => must(macaddr8(text)),
    money: (units) => must(money(units)),
    bit: (text) => must(bit(text)),
    varbit: (text) => must(varbit(text)),
    point: (text) => must(geometry.parsePoint(text)),
    line: (text) => must(geometry.parseLine(text)),
    lseg: (text) => must(geometry.parseLseg(text)),
    box: (text) => must(geometry.parseBox(text)),
    path: (text) => must(geometry.parsePath(text)),
    polygon: (text) => must(geometry.parsePolygon(text)),
    circle: (text) => decodeCircle(text),
    tsvector: (text) => must(parseTsvector(utf8, text)),
    tsquery: (text) => must(parseTsquery(utf8, text)),
    tsvectorRead: (text) => decodeTsvector(text, utf8),
    tsqueryRead: (text) => decodeTsquery(text, utf8),
    tsvectorSendable: (text) => reads(() => decodeTsvector(text, utf8).lexemes()),
    tsquerySendable: (text) => reads(() => decodeTsquery(text, utf8).root()),
    xml: (text) => must(xmlContent(utf8, text)),
    xmlRead: (text) => decodeXml(text, utf8),
  }
}
