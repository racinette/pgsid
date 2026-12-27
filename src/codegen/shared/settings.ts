import type { Setting } from './check-settings.js'

// Each setting of a server or session, by its name in the TypeScript runtime package, with the
// name of its type in the Go module.
const goTypes = {
  defaultCollation: 'DefaultCollation',
  defaultCtype: 'DefaultCtype',
  serverVersion: 'ServerVersion',
  regexCharacterProfile: 'RegexCharacterProfile',
  serverEncoding: 'ServerEncoding',
  nativeByteOrder: 'NativeByteOrder',
  maxIdentifierBytes: 'MaxIdentifierBytes',
  trigonometry: 'Trigonometry',
  mathLibrary: 'MathLibrary',
  identifierInput: 'IdentifierInput',
  arrayNulls: 'ArrayNulls',
  quoteAllIdentifiers: 'QuoteAllIdentifiers',
  byteaOutput: 'ByteaOutput',
  timeZoneAbbreviations: 'TimeZoneAbbreviations',
  timeZone: 'TimeZone',
  intervalStyle: 'IntervalStyle',
  dateStyle: 'DateStyle',
  xmlOption: 'XMLOption',
  xmlBinary: 'XMLBinary',
  timeLocale: 'TimeLocale',
  moneyLocale: 'MoneyLocale',
  numericLocale: 'NumericLocale',
  moneyFractionDigits: 'MoneyFractionDigits',
  extraFloatDigits: 'ExtraFloatDigits',
  xpathRecursionLimit: 'XPathRecursionLimit',
  xpathPowerOfTenBits: 'XPathPowerOfTenBits',
  clientEncoding: 'ClientEncoding',
} as const satisfies Record<Setting, string>

export interface SettingField {
  // The setting's name, which is its constructor's in the TypeScript package.
  readonly name: Setting
  // Its type in the TypeScript package and in the Rust crate.
  readonly type: string
  // Its type in the Go module, which is also its field in the module's settings object.
  readonly go: string
  // Its field in the Rust crate's settings object.
  readonly rust: string
}

export const settingFields: readonly SettingField[] = Object.entries(goTypes).map(([name, go]) => ({
  name: name as Setting,
  type: `${name[0]!.toUpperCase()}${name.slice(1)}`,
  go,
  rust: name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
}))
