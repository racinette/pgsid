import type { CheckExecutionContext } from './check-rust-evaluator.js'
import { moneyContextFractionDigits, moneyTextCLocale } from './check-money-context.js'
import { validRegexCharacterProfile } from './check-regex-profile.js'
import { rust, type RustExpression } from '../rust/ast.js' // espalier-debt: import_against_direction (settings become Rust arguments for every target, built with the Rust target's tree)

// The settings a lowered expression reads, as the parameters its entry takes them by. A value of
// the parameter's type stands for a setting that is not known, which leaves undecided what turns
// on it.

// What an expression is planned and lowered by, beside itself. No setting is among it.
export type LoweringChoices = Pick<CheckExecutionContext, 'rowOrder'>

export const loweringChoices = ({ rowOrder }: CheckExecutionContext): LoweringChoices =>
  rowOrder === undefined ? {} : { rowOrder }

export type SettingArgument = boolean | number | string

export type Setting = Exclude<keyof CheckExecutionContext, 'rowOrder'>

type SettingParameter = {
  readonly type: 'bool' | 'i32' | '&str'
  // The settings whose values the argument is made from, its own first.
  readonly settings: readonly Setting[]
  readonly unknown: SettingArgument
  readonly argument: (settings: CheckExecutionContext) => SettingArgument
}

const flag = (
  settings: Setting | readonly Setting[],
  argument: (settings: CheckExecutionContext) => boolean,
): SettingParameter => ({ type: 'bool', settings: [settings].flat(), unknown: false, argument })

// The place of the setting's value among those it can have, counted from one.
const choice = (setting: Setting, values: readonly unknown[]): SettingParameter => ({
  type: 'i32',
  settings: [setting],
  unknown: 0,
  argument: (settings) => values.indexOf(settings[setting]) + 1,
})

const count = (
  settings: Setting | readonly Setting[],
  unknown: number,
  argument: (settings: CheckExecutionContext) => number | undefined,
): SettingParameter => ({
  type: 'i32',
  settings: [settings].flat(),
  unknown,
  argument: (settings) => argument(settings) ?? unknown,
})

const text = (
  setting: Setting,
  argument: (settings: CheckExecutionContext) => string | undefined,
): SettingParameter => ({
  type: '&str',
  settings: [setting],
  unknown: '',
  argument: (settings) => argument(settings) ?? '',
})

const toggle = (setting: 'arrayNulls' | 'quoteAllIdentifiers'): SettingParameter =>
  count(setting, -1, (settings) =>
    settings[setting] === undefined ? undefined : settings[setting] ? 1 : 0,
  )

// A profile that names a library is given as its name, and one that describes no characters as one
// that says so.
const profile = (part: 'ranges' | 'cases') => (settings: CheckExecutionContext) => {
  const facts = settings.regexCharacterProfile
  if (facts === undefined) return undefined
  if (typeof facts === 'string') return part === 'ranges' ? facts : ''
  if (!validRegexCharacterProfile(facts)) return part === 'ranges' ? '0' : ''
  return facts[part].join(',')
}

type DateStyle = NonNullable<CheckExecutionContext['dateStyle']>

export const dateOrderCode = (order: DateStyle['order'] | 'unknown'): number =>
  ['MDY', 'DMY', 'YMD'].indexOf(order) + 1

export const dateFormatCode = (format: DateStyle['format'] | 'kept' | 'unknown'): number =>
  ['ISO', 'SQL', 'Postgres', 'German'].indexOf(format) + 1

// Every locale of musl orders text by its characters' code points, and glibc's C.UTF-8 from 2.35 on.
const codePointOrder = (
  locale: string | undefined,
  profile: CheckExecutionContext['regexCharacterProfile'],
): boolean => {
  if (locale === undefined || locale === '') return false
  if (locale === 'C' || locale.endsWith(' (builtin)')) return true
  const [library, version = ''] = typeof profile === 'string' ? profile.split(' ') : []
  if (library === 'musl') return !locale.includes(' (')
  const [major, minor] = version.split('.').map(Number)
  return library === 'glibc' && locale === 'C.UTF-8' && major === 2 && minor! >= 35
}

const parameters = {
  server_utf8: flag('serverEncoding', (settings) => settings.serverEncoding === 'UTF8'),
  server_known: flag('serverEncoding', (settings) => settings.serverEncoding !== undefined),
  client_utf8: flag('clientEncoding', (settings) => settings.clientEncoding === 'UTF8'),
  // Whether the database's default collation orders text by its characters' code points.
  default_order_codepoint: flag(['defaultCollation', 'regexCharacterProfile'], (settings) =>
    codePointOrder(settings.defaultCollation, settings.regexCharacterProfile),
  ),
  default_ctype: text('defaultCtype', (settings) => settings.defaultCtype),
  server_version: count('serverVersion', 0, (settings) => settings.serverVersion),
  regex_ranges: text('regexCharacterProfile', profile('ranges')),
  regex_cases: text('regexCharacterProfile', profile('cases')),
  native_byte_order: choice('nativeByteOrder', ['little', 'big']),
  identifier_limit: count('maxIdentifierBytes', -1, (settings) => settings.maxIdentifierBytes),
  // musl's trigonometry is fdlibm's, so a server whose library is musl has it too.
  fdlibm: flag(
    ['trigonometry', 'mathLibrary'],
    (settings) => settings.trigonometry === 'fdlibm' || settings.mathLibrary === 'musl',
  ),
  musl: flag('mathLibrary', (settings) => settings.mathLibrary === 'musl'),
  // One more than the sum of 1 where the library takes a binary prefix, 2 where it takes a
  // hexadecimal one alone, and 4 where its long is 32 bits wide.
  identifier_input: count('identifierInput', 0, ({ identifierInput: input }) =>
    input === undefined
      ? undefined
      : 1 +
        (input.binaryPrefix ? 1 : 0) +
        (input.bareHexPrefix ? 2 : 0) +
        (input.longBits === 32 ? 4 : 0),
  ),
  array_nulls: toggle('arrayNulls'),
  quote_identifiers: toggle('quoteAllIdentifiers'),
  bytea_output: choice('byteaOutput', ['hex', 'escape']),
  zone_abbreviations: flag(
    'timeZoneAbbreviations',
    (settings) => settings.timeZoneAbbreviations === 'Default',
  ),
  time_zone: text('timeZone', (settings) => settings.timeZone),
  interval_style: choice('intervalStyle', [
    'postgres',
    'postgres_verbose',
    'sql_standard',
    'iso_8601',
  ]),
  date_order: count('dateStyle', 0, (settings) =>
    settings.dateStyle === undefined ? undefined : dateOrderCode(settings.dateStyle.order),
  ),
  // 1 for ISO, 2 and 3 for SQL, 4 and 5 for Postgres, each by whether the day comes first, and 6
  // for German.
  date_output: count('dateStyle', 0, ({ dateStyle }) => {
    if (dateStyle === undefined) return undefined
    if (dateStyle.format === 'ISO') return 1
    if (dateStyle.format === 'German') return 6
    return (dateStyle.format === 'SQL' ? 2 : 4) + (dateStyle.order === 'DMY' ? 1 : 0)
  }),
  xml_option: choice('xmlOption', ['document', 'content']),
  xml_binary: choice('xmlBinary', ['hex', 'base64']),
  time_locale_c: flag('timeLocale', (settings) => settings.timeLocale === 'C'),
  money_locale_c: flag(['moneyLocale', 'moneyFractionDigits'], moneyTextCLocale),
  numeric_locale_c: flag('numericLocale', (settings) => settings.numericLocale === 'C'),
  money_digits: count(['moneyFractionDigits', 'moneyLocale'], -1, moneyContextFractionDigits),
  float_digits: count('extraFloatDigits', 0, (settings) => settings.extraFloatDigits),
  float_digits_known: flag(
    'extraFloatDigits',
    (settings) => settings.extraFloatDigits !== undefined,
  ),
  xpath_recursion: count('xpathRecursionLimit', 0, (settings) => settings.xpathRecursionLimit),
  xpath_power_bits: text('xpathPowerOfTenBits', (settings) =>
    settings.xpathPowerOfTenBits?.join(''),
  ),
} as const satisfies Record<string, SettingParameter>

export type SettingName = keyof typeof parameters

// Every parameter's name, in the order an entry takes them.
export const settingNames = Object.keys(parameters) as readonly SettingName[]

// The binding an entry gives a parameter.
export const settingBinding = (name: SettingName): string => `setting_${name}`

// The name a call site binds a parameter's argument by.
export const settingConstant = (name: SettingName): string =>
  settingBinding(name).replace(/_([a-z0-9])/gu, (_, part: string) => part.toUpperCase())

// What a range comparison that turns on a setting is resolved with.
export const rangeComparisonSettings = ['default_order_codepoint', 'server_utf8'] as const

export const settingParameter = (name: SettingName): SettingParameter => parameters[name]

// The setting of each parameter, each once: what an answer left open by the parameter waits on.
export const settingsWaitedOn = (names: readonly SettingName[]): readonly Setting[] => [
  ...new Set(
    settingNames.flatMap((name) =>
      names.includes(name) ? settingParameter(name).settings.slice(0, 1) : [],
    ),
  ),
]

// The settings that the parameters are made from, each once.
export const settingsReadBy = (names: readonly SettingName[]): readonly Setting[] => [
  ...new Set(
    settingNames.flatMap((name) => (names.includes(name) ? settingParameter(name).settings : [])),
  ),
]

// The arguments an entry takes for the settings it reads, from the values known of them; a
// setting absent there is passed as not known.
export const settingArguments = (
  names: readonly SettingName[],
  settings: CheckExecutionContext = {},
): SettingArgument[] => names.map((name) => parameters[name].argument(settings))

export const rustSettingArgument = (value: SettingArgument): RustExpression =>
  typeof value === 'boolean'
    ? rust.bool(value)
    : typeof value === 'string'
      ? rust.string(value)
      : value < 0
        ? { kind: 'unary', operator: '-', operand: rust.number(String(-value)) }
        : rust.number(String(value))
