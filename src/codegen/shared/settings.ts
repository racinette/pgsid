import type { Config } from '../../config/schema.js'

// The settings a project declares under `sql.codegen.checks`, as the runtime packages' settings
// type holds them: one field for each, by the same name in each target's case.
export type DeclaredSettings = NonNullable<NonNullable<Config['sql']['codegen']>['checks']>
export type SettingName = keyof DeclaredSettings

// How a field's value is written: a text, a truth value, an integer, a list of texts, or a record
// of named parts, each a text or a list of integers.
type SettingShape =
  | 'text'
  | 'boolean'
  | 'integer'
  | 'texts'
  | { readonly record: string; readonly fields: Readonly<Record<string, 'text' | 'integers'>> }

export interface SettingField {
  readonly name: SettingName
  readonly go: string
  readonly rust: string
  readonly shape: SettingShape
}

const fields = {
  defaultCollation: { go: 'DefaultCollation', rust: 'default_collation', shape: 'text' },
  defaultCtype: { go: 'DefaultCtype', rust: 'default_ctype', shape: 'text' },
  regexCharacterProfile: {
    go: 'RegexCharacterProfile',
    rust: 'regex_character_profile',
    shape: { record: 'RegexCharacterProfile', fields: { ranges: 'integers', cases: 'integers' } },
  },
  serverEncoding: { go: 'ServerEncoding', rust: 'server_encoding', shape: 'text' },
  nativeByteOrder: { go: 'NativeByteOrder', rust: 'native_byte_order', shape: 'text' },
  maxIdentifierBytes: { go: 'MaxIdentifierBytes', rust: 'max_identifier_bytes', shape: 'integer' },
  trigonometry: { go: 'Trigonometry', rust: 'trigonometry', shape: 'text' },
  mathLibrary: { go: 'MathLibrary', rust: 'math_library', shape: 'text' },
  arrayNulls: { go: 'ArrayNulls', rust: 'array_nulls', shape: 'boolean' },
  quoteAllIdentifiers: {
    go: 'QuoteAllIdentifiers',
    rust: 'quote_all_identifiers',
    shape: 'boolean',
  },
  byteaOutput: { go: 'ByteaOutput', rust: 'bytea_output', shape: 'text' },
  timeZoneAbbreviations: {
    go: 'TimeZoneAbbreviations',
    rust: 'time_zone_abbreviations',
    shape: 'text',
  },
  timeZone: { go: 'TimeZone', rust: 'time_zone', shape: 'text' },
  intervalStyle: { go: 'IntervalStyle', rust: 'interval_style', shape: 'text' },
  dateStyle: {
    go: 'DateStyle',
    rust: 'date_style',
    shape: { record: 'DateStyle', fields: { format: 'text', order: 'text' } },
  },
  xmlOption: { go: 'XMLOption', rust: 'xml_option', shape: 'text' },
  xmlBinary: { go: 'XMLBinary', rust: 'xml_binary', shape: 'text' },
  timeLocale: { go: 'TimeLocale', rust: 'time_locale', shape: 'text' },
  moneyLocale: { go: 'MoneyLocale', rust: 'money_locale', shape: 'text' },
  numericLocale: { go: 'NumericLocale', rust: 'numeric_locale', shape: 'text' },
  moneyFractionDigits: {
    go: 'MoneyFractionDigits',
    rust: 'money_fraction_digits',
    shape: 'integer',
  },
  extraFloatDigits: { go: 'ExtraFloatDigits', rust: 'extra_float_digits', shape: 'integer' },
  xpathRecursionLimit: {
    go: 'XPathRecursionLimit',
    rust: 'xpath_recursion_limit',
    shape: 'integer',
  },
  xpathPowerOfTenBits: {
    go: 'XPathPowerOfTenBits',
    rust: 'xpath_power_of_ten_bits',
    shape: 'texts',
  },
  clientEncoding: { go: 'ClientEncoding', rust: 'client_encoding', shape: 'text' },
} as const satisfies Record<SettingName, Omit<SettingField, 'name'>>

// The fields in the order every target declares them.
export const settingFields: readonly SettingField[] = Object.entries(fields).map(
  ([name, field]) => ({ name: name as SettingName, ...field }),
)

export const settingField = (name: SettingName): SettingField => ({ name, ...fields[name] })

// A record part's name as each target's record declares it.
export const settingPartName = (part: string, target: 'go' | 'rust'): string =>
  target === 'go' ? `${part[0]!.toUpperCase()}${part.slice(1)}` : part

// The settings a project declares, each present field with its value, in the fields' order.
export const declaredSettings = (
  config: Config,
): readonly { field: SettingField; value: unknown }[] => {
  const declared: Readonly<Record<string, unknown>> = config.sql.codegen?.checks ?? {}
  return settingFields.flatMap((field) =>
    declared[field.name] === undefined ? [] : [{ field, value: declared[field.name] }],
  )
}
