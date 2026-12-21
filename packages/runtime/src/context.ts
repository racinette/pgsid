import type * as settings from './settings.js'

/**
 * Every setting. A function that reads settings names those it reads in its context parameter's
 * type, so a context with them and any others fits it.
 */
export interface PgContext {
  readonly serverEncoding: settings.ServerEncoding
  readonly clientEncoding: settings.ClientEncoding
  readonly defaultCollation: settings.DefaultCollation
  readonly defaultCtype: settings.DefaultCtype
  readonly regexCharacterProfile: settings.RegexCharacterProfile
  readonly nativeByteOrder: settings.NativeByteOrder
  readonly maxIdentifierBytes: settings.MaxIdentifierBytes
  readonly trigonometry: settings.Trigonometry
  readonly mathLibrary: settings.MathLibrary
  readonly arrayNulls: settings.ArrayNulls
  readonly quoteAllIdentifiers: settings.QuoteAllIdentifiers
  readonly byteaOutput: settings.ByteaOutput
  readonly timeZoneAbbreviations: settings.TimeZoneAbbreviations
  readonly timeZone: settings.TimeZone
  readonly intervalStyle: settings.IntervalStyle
  readonly dateStyle: settings.DateStyle
  readonly xmlOption: settings.XmlOption
  readonly xmlBinary: settings.XmlBinary
  readonly timeLocale: settings.TimeLocale
  readonly moneyLocale: settings.MoneyLocale
  readonly numericLocale: settings.NumericLocale
  readonly moneyFractionDigits: settings.MoneyFractionDigits
  readonly extraFloatDigits: settings.ExtraFloatDigits
  readonly xpathRecursionLimit: settings.XpathRecursionLimit
  readonly xpathPowerOfTenBits: settings.XpathPowerOfTenBits
}

/**
 * What an application assumes about a server: any of the settings, and whether one that neither it
 * nor the server gives fails the connection.
 */
export type Settings = {
  readonly [Name in keyof PgContext]?: PgContext[Name] | undefined
} & { readonly strict?: boolean | undefined }

/**
 * A context of the settings given, whose type has those and no other. A key that is no setting,
 * and one that may hold none, does not compile; unchecked code that gives one is refused by a
 * TypeError.
 */
export function context<Given extends object>(
  given: Given & {
    readonly [Name in keyof Given]-?: Name extends keyof PgContext ? PgContext[Name] : never
  },
): Readonly<Given> {
  const held: Given = { ...given }
  for (const [name, value] of Object.entries(held))
    if ((value as { readonly name?: unknown } | null | undefined)?.name !== name)
      throw new TypeError(`pgsid: a context's ${name} must be that setting's value`)
  return Object.freeze(held)
}
