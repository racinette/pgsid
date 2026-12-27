// The facts of a database and its sessions that a value's reading or a function's answer can turn
// on. Each is a type of its own, so that a setting cannot be given in another's place, and a function
// that reads any takes `Settings`, which holds those that are known. A connection keeps
// those its server reported and the application gave.

import { characterLibraries } from './character-libraries.js'

const made = /* @__PURE__ */ Symbol('pgsid.setting')

/** One setting's value. A setting's type differs from every other's by the setting's name. */
export class Setting<Name extends string, Value> {
  readonly name: Name
  readonly #value: Value
  /** Called by the setting's constructor alone. */
  constructor(key: typeof made, name: Name, value: Value) {
    if (key !== made) throw new TypeError(`pgsid: ${name} is made by its constructor`)
    this.name = name
    this.#value = value
    Object.freeze(this)
  }
  get value(): Value {
    return this.#value
  }
  toString(): string {
    return String(this.#value)
  }
}

/** Why a value is not one a setting can have. */
export interface SettingError extends globalThis.Error {
  readonly kind: 'setting'
  readonly setting: string
}
class RefusedSetting extends Error implements SettingError {
  readonly kind = 'setting'
  readonly setting: string
  constructor(setting: string, expected: string) {
    super(`pgsid: ${setting} must be ${expected}`)
    this.name = 'SettingError'
    this.setting = setting
  }
}

export type SettingResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SettingError }

/** A setting's constructor: it refuses a value the setting cannot have. */
export type SettingConstructor<Name extends string, Input, Value> = (
  value: Input,
) => SettingResult<Setting<Name, Value>>

// A constructor from what reads an input: the value held, or nothing where the input is refused.
const constructor =
  <Name extends string, Input, Value>(
    name: Name,
    expected: string,
    read: (value: Input) => Value | undefined,
  ): SettingConstructor<Name, Input, Value> =>
  (value) => {
    const held = read(value)
    return held === undefined
      ? { ok: false, error: new RefusedSetting(name, expected) }
      : { ok: true, value: new Setting(made, name, held) }
  }

const listed = (values: readonly string[]): string =>
  values.length === 1
    ? JSON.stringify(values[0])
    : `${values
        .slice(0, -1)
        .map((value) => JSON.stringify(value))
        .join(', ')} or ${JSON.stringify(values.at(-1))}`
const among = <const Values extends readonly string[]>(
  values: Values,
  value: unknown,
): Values[number] | undefined => values.find((item) => item === value)
const oneOf = <Name extends string, const Values extends readonly string[]>(
  name: Name,
  values: Values,
): SettingConstructor<Name, string, Values[number]> =>
  constructor(name, listed(values), (value: string) => among(values, value))
const truth = <Name extends string>(name: Name): SettingConstructor<Name, boolean, boolean> =>
  constructor(name, 'true or false', (value: boolean) =>
    typeof value === 'boolean' ? value : undefined,
  )
const integer = <Name extends string>(
  name: Name,
  least: number,
  most: number,
): SettingConstructor<Name, number, number> =>
  constructor(name, `an integer from ${least} to ${most}`, (value: number) =>
    Number.isInteger(value) && value >= least && value <= most ? value : undefined,
  )

const int4Max = 2147483647
const lastCodePoint = 0x10ffff

const locale = <Name extends string>(name: Name): SettingConstructor<Name, string, string> =>
  constructor(
    name,
    'a locale\'s name of 1 to 255 ASCII letters, digits and _ . @ -, "C.UTF-8 (builtin)" or "PG_UNICODE_FAST (builtin)"',
    (value: string) =>
      typeof value === 'string' &&
      (/^[\w.@-]{1,255}$/.test(value) || /^(C\.UTF-8|PG_UNICODE_FAST) \(builtin\)$/.test(value))
        ? value === 'POSIX'
          ? 'C'
          : value.replace(/\.utf-?8(?=@|$)/i, '.UTF-8')
        : undefined,
  )

/**
 * The order of the database's default collation, by the name of its locale, such as `C` or
 * `en_US.UTF-8`. A name is the C library's, and one of PostgreSQL's builtin provider has
 * ` (builtin)` after it. `POSIX` is held as `C`, and the encoding UTF-8 as `.UTF-8` whichever way
 * it is spelled.
 */
export type DefaultCollation = Setting<'defaultCollation', string>
export const defaultCollation = /* @__PURE__ */ locale('defaultCollation')

/** The database's character type, by the name of its locale, which is written as the order's is. */
export type DefaultCtype = Setting<'defaultCtype', string>
export const defaultCtype = /* @__PURE__ */ locale('defaultCtype')

/** The server's version, as the number its `server_version_num` is, such as 180006. */
export type ServerVersion = Setting<'serverVersion', number>
export const serverVersion = /* @__PURE__ */ integer('serverVersion', 0, int4Max)

/** A C library, by its version where pgsid holds the character classes and case mappings of that. */
export type CharacterLibrary = (typeof characterLibraries)[number]
interface CharacterFacts {
  readonly ranges: readonly number[]
  readonly cases: readonly number[]
}

/**
 * The character classes and case mappings of the server's locales: the C library they are those of,
 * such as `glibc 2.41` or `musl 1.2`, or its name alone where the version is not known or not held, or the classes and
 * mappings of the database's own locale themselves, as code points. Those are, for
 * each run of characters, its first, its last and the classes it is in, the runs covering every
 * code point in order; and for each character with another case, the character, its lower case and
 * its upper case, in the characters' order.
 */
export type RegexCharacterProfile = Setting<
  'regexCharacterProfile',
  CharacterLibrary | CharacterFacts
>
export const regexCharacterProfile = /* @__PURE__ */ constructor(
  'regexCharacterProfile',
  `${/* @__PURE__ */ listed(characterLibraries)}, or class ranges that cover every code point in order and case mappings in order of their characters`,
  (value: string | CharacterFacts): CharacterLibrary | CharacterFacts | undefined => {
    if (typeof value === 'string') return among(characterLibraries, value)
    if (!value || !Array.isArray(value.ranges) || !Array.isArray(value.cases)) return undefined
    const ranges: readonly number[] = value.ranges
    const cases: readonly number[] = value.cases
    if (!ranges.length || ranges.length % 3 || cases.length % 3) return undefined
    let next = 0
    for (let index = 0; index < ranges.length; index += 3) {
      const first = ranges[index]!
      const last = ranges[index + 1]!
      const classes = ranges[index + 2]!
      if (
        !Number.isInteger(first) ||
        !Number.isInteger(last) ||
        !Number.isInteger(classes) ||
        first !== next ||
        last < first ||
        last > lastCodePoint ||
        classes < 0 ||
        classes >= 16384
      )
        return undefined
      next = last + 1
    }
    if (next !== lastCodePoint + 1) return undefined
    let previous = -1
    for (let index = 0; index < cases.length; index += 3) {
      const parts = [cases[index]!, cases[index + 1]!, cases[index + 2]!]
      if (
        !parts.every((part) => Number.isInteger(part) && part >= 0 && part <= lastCodePoint) ||
        parts[0]! <= previous
      )
        return undefined
      previous = parts[0]!
    }
    return Object.freeze({
      ranges: Object.freeze([...ranges]),
      cases: Object.freeze([...cases]),
    })
  },
)

export type ServerEncoding = Setting<'serverEncoding', 'UTF8' | 'SQL_ASCII' | 'LATIN1'>
export const serverEncoding = /* @__PURE__ */ oneOf('serverEncoding', [
  'UTF8',
  'SQL_ASCII',
  'LATIN1',
])

export type NativeByteOrder = Setting<'nativeByteOrder', 'little' | 'big'>
export const nativeByteOrder = /* @__PURE__ */ oneOf('nativeByteOrder', ['little', 'big'])

export type MaxIdentifierBytes = Setting<'maxIdentifierBytes', number>
export const maxIdentifierBytes = /* @__PURE__ */ integer('maxIdentifierBytes', 0, int4Max)

export type Trigonometry = Setting<'trigonometry', 'fdlibm'>
export const trigonometry = /* @__PURE__ */ oneOf('trigonometry', ['fdlibm'])

export type MathLibrary = Setting<'mathLibrary', 'musl'>
export const mathLibrary = /* @__PURE__ */ oneOf('mathLibrary', ['musl'])

const longWidths = [64, 32] as const
/**
 * How the server's C library reads the text of an oid, xid, cid or xid8, by its strtoul: whether
 * it takes a `0b` prefix as binary, whether it takes a `0x` prefix with no digit after it as
 * zero, and how many bits its long has, which decides what out of 32 bits is refused.
 */
export type IdentifierInput = Setting<
  'identifierInput',
  {
    readonly binaryPrefix: boolean
    readonly bareHexPrefix: boolean
    readonly longBits: (typeof longWidths)[number]
  }
>
export const identifierInput = /* @__PURE__ */ constructor(
  'identifierInput',
  'whether a binary prefix is read, whether a hexadecimal prefix alone is, and a long of 64 or 32 bits',
  (value: {
    readonly binaryPrefix: boolean
    readonly bareHexPrefix: boolean
    readonly longBits: number
  }) => {
    const longBits = longWidths.find((width) => width === value?.longBits)
    if (
      typeof value?.binaryPrefix !== 'boolean' ||
      typeof value.bareHexPrefix !== 'boolean' ||
      longBits === undefined
    )
      return undefined
    const { binaryPrefix, bareHexPrefix } = value
    return Object.freeze({ binaryPrefix, bareHexPrefix, longBits })
  },
)

export type ArrayNulls = Setting<'arrayNulls', boolean>
export const arrayNulls = /* @__PURE__ */ truth('arrayNulls')

export type QuoteAllIdentifiers = Setting<'quoteAllIdentifiers', boolean>
export const quoteAllIdentifiers = /* @__PURE__ */ truth('quoteAllIdentifiers')

export type ByteaOutput = Setting<'byteaOutput', 'hex' | 'escape'>
export const byteaOutput = /* @__PURE__ */ oneOf('byteaOutput', ['hex', 'escape'])

export type TimeZoneAbbreviations = Setting<'timeZoneAbbreviations', 'Default'>
export const timeZoneAbbreviations = /* @__PURE__ */ oneOf('timeZoneAbbreviations', ['Default'])

/** A time zone's name, of 1 to 255 UTF-16 code units and without a NUL. */
export type TimeZone = Setting<'timeZone', string>
export const timeZone = /* @__PURE__ */ constructor(
  'timeZone',
  'a name of 1 to 255 UTF-16 code units without a NUL',
  (value: string) =>
    typeof value === 'string' && value.length >= 1 && value.length <= 255 && !value.includes('\0')
      ? value
      : undefined,
)

export type IntervalStyle = Setting<
  'intervalStyle',
  'postgres' | 'postgres_verbose' | 'sql_standard' | 'iso_8601'
>
export const intervalStyle = /* @__PURE__ */ oneOf('intervalStyle', [
  'postgres',
  'postgres_verbose',
  'sql_standard',
  'iso_8601',
])

const dateStyleFormats = ['ISO', 'SQL', 'Postgres', 'German'] as const
const dateStyleOrders = ['MDY', 'DMY', 'YMD'] as const
export type DateStyle = Setting<
  'dateStyle',
  {
    readonly format: (typeof dateStyleFormats)[number]
    readonly order: (typeof dateStyleOrders)[number]
  }
>
export const dateStyle = /* @__PURE__ */ constructor(
  'dateStyle',
  `a format, ${/* @__PURE__ */ listed(dateStyleFormats)}, and an order, ${/* @__PURE__ */ listed(dateStyleOrders)}`,
  (value: { readonly format: string; readonly order: string }) => {
    const format = among(dateStyleFormats, value?.format)
    const order = among(dateStyleOrders, value?.order)
    return format === undefined || order === undefined
      ? undefined
      : Object.freeze({ format, order })
  },
)

export type XmlOption = Setting<'xmlOption', 'document' | 'content'>
export const xmlOption = /* @__PURE__ */ oneOf('xmlOption', ['document', 'content'])

export type XmlBinary = Setting<'xmlBinary', 'base64' | 'hex'>
export const xmlBinary = /* @__PURE__ */ oneOf('xmlBinary', ['base64', 'hex'])

export type TimeLocale = Setting<'timeLocale', 'C'>
export const timeLocale = /* @__PURE__ */ oneOf('timeLocale', ['C'])

export type MoneyLocale = Setting<'moneyLocale', 'C'>
export const moneyLocale = /* @__PURE__ */ oneOf('moneyLocale', ['C'])

export type NumericLocale = Setting<'numericLocale', 'C'>
export const numericLocale = /* @__PURE__ */ oneOf('numericLocale', ['C'])

export type MoneyFractionDigits = Setting<'moneyFractionDigits', number>
export const moneyFractionDigits = /* @__PURE__ */ integer('moneyFractionDigits', 0, 10)

export type ExtraFloatDigits = Setting<'extraFloatDigits', number>
export const extraFloatDigits = /* @__PURE__ */ integer('extraFloatDigits', -15, 3)

export type XpathRecursionLimit = Setting<'xpathRecursionLimit', number>
export const xpathRecursionLimit = /* @__PURE__ */ integer('xpathRecursionLimit', 1, int4Max)

/** The binary64 words of the decimal powers XPath's number reading multiplies by, in order. */
export type XpathPowerOfTenBits = Setting<'xpathPowerOfTenBits', readonly bigint[]>
export const xpathPowerOfTenBits = /* @__PURE__ */ constructor(
  'xpathPowerOfTenBits',
  '632 strictly increasing words of positive finite binary64 numbers',
  (value: readonly bigint[]) => {
    if (!Array.isArray(value) || value.length !== 632) return undefined
    const words: readonly bigint[] = value
    let previous = 0n
    for (const word of words) {
      if (typeof word !== 'bigint' || word <= previous || word >= 0x7ff0000000000000n)
        return undefined
      previous = word
    }
    return Object.freeze([...words])
  },
)

export type ClientEncoding = Setting<'clientEncoding', 'UTF8'>
export const clientEncoding = /* @__PURE__ */ oneOf('clientEncoding', ['UTF8'])

/**
 * What is known of a server: any of the settings, and whether one that neither the application nor
 * the server gives fails the connection, which only connecting reads. A setting that is absent is
 * not known, which leaves unanswered what turns on it.
 */
export interface Settings {
  readonly serverEncoding?: ServerEncoding | undefined
  readonly clientEncoding?: ClientEncoding | undefined
  readonly defaultCollation?: DefaultCollation | undefined
  readonly defaultCtype?: DefaultCtype | undefined
  readonly serverVersion?: ServerVersion | undefined
  readonly regexCharacterProfile?: RegexCharacterProfile | undefined
  readonly nativeByteOrder?: NativeByteOrder | undefined
  readonly maxIdentifierBytes?: MaxIdentifierBytes | undefined
  readonly trigonometry?: Trigonometry | undefined
  readonly mathLibrary?: MathLibrary | undefined
  readonly identifierInput?: IdentifierInput | undefined
  readonly arrayNulls?: ArrayNulls | undefined
  readonly quoteAllIdentifiers?: QuoteAllIdentifiers | undefined
  readonly byteaOutput?: ByteaOutput | undefined
  readonly timeZoneAbbreviations?: TimeZoneAbbreviations | undefined
  readonly timeZone?: TimeZone | undefined
  readonly intervalStyle?: IntervalStyle | undefined
  readonly dateStyle?: DateStyle | undefined
  readonly xmlOption?: XmlOption | undefined
  readonly xmlBinary?: XmlBinary | undefined
  readonly timeLocale?: TimeLocale | undefined
  readonly moneyLocale?: MoneyLocale | undefined
  readonly numericLocale?: NumericLocale | undefined
  readonly moneyFractionDigits?: MoneyFractionDigits | undefined
  readonly extraFloatDigits?: ExtraFloatDigits | undefined
  readonly xpathRecursionLimit?: XpathRecursionLimit | undefined
  readonly xpathPowerOfTenBits?: XpathPowerOfTenBits | undefined
  readonly strict?: boolean | undefined
}
