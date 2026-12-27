import { settingCodepointOrder } from './evaluator/pg_catalog/ctype.js'
import type { Settings } from './settings.js'

// Each setting as the evaluator takes it: one that is absent as the value that stands for a setting
// not known, which leaves unanswered what turns on it.

// A setting's place among the values it can have, counted from one.
const place = (values: readonly string[], value: string | undefined): number =>
  value === undefined ? 0 : values.indexOf(value) + 1

const toggle = (value: boolean | undefined): number => (value === undefined ? -1 : value ? 1 : 0)

// A long setting's text, written once for each value of the setting.
const written = <Key extends object>(write: (setting: Key) => string) => {
  const texts = new WeakMap<Key, string>()
  return (setting: Key | undefined): string => {
    if (setting === undefined) return ''
    let text = texts.get(setting)
    if (text === undefined) texts.set(setting, (text = write(setting)))
    return text
  }
}
// A profile that names a library is given as the name.
const rangesText = written(({ value }: NonNullable<Settings['regexCharacterProfile']>) =>
  typeof value === 'string' ? value : value.ranges.join(','),
)
const casesText = written(({ value }: NonNullable<Settings['regexCharacterProfile']>) =>
  typeof value === 'string' ? '' : value.cases.join(','),
)
const powersText = written((setting: NonNullable<Settings['xpathPowerOfTenBits']>) =>
  setting.value.map((word) => word.toString(16).padStart(16, '0')).join(''),
)

export function serverUtf8Argument(settings: Settings): boolean {
  return settings.serverEncoding?.value === 'UTF8'
}
export function serverKnownArgument(settings: Settings): boolean {
  return settings.serverEncoding?.value !== undefined
}
export function clientUtf8Argument(settings: Settings): boolean {
  return settings.clientEncoding?.value === 'UTF8'
}
// Whether the database's default collation orders text by its characters' code points.
export function defaultOrderCodepointArgument(settings: Settings): boolean {
  return settingCodepointOrder(
    settings.defaultCollation?.value ?? '',
    typeof settings.regexCharacterProfile?.value === 'string'
      ? settings.regexCharacterProfile.value
      : '',
  )
}
/** Whether a locale that is not the database's own orders text so. */
export function codepointOrderArgument(settings: Settings, locale: string): boolean {
  return settingCodepointOrder(locale, regexRangesArgument(settings))
}
export function defaultCtypeArgument(settings: Settings): string {
  return settings.defaultCtype?.value ?? ''
}
export function serverVersionArgument(settings: Settings): number {
  return settings.serverVersion?.value ?? 0
}
export function regexRangesArgument(settings: Settings): string {
  return rangesText(settings.regexCharacterProfile)
}
export function regexCasesArgument(settings: Settings): string {
  return casesText(settings.regexCharacterProfile)
}
export function nativeByteOrderArgument(settings: Settings): number {
  return place(['little', 'big'], settings.nativeByteOrder?.value)
}
export function identifierLimitArgument(settings: Settings): number {
  return settings.maxIdentifierBytes?.value ?? -1
}
// musl's trigonometry is fdlibm's, so a server whose library is musl has it too.
export function fdlibmArgument(settings: Settings): boolean {
  return settings.trigonometry?.value === 'fdlibm' || settings.mathLibrary?.value === 'musl'
}
export function muslArgument(settings: Settings): boolean {
  return settings.mathLibrary?.value === 'musl'
}
// One more than the sum of 1 where the library takes a binary prefix, 2 where it takes a
// hexadecimal one alone, and 4 where its long is 32 bits wide.
export function identifierInputArgument(settings: Settings): number {
  if (settings.identifierInput === undefined) return 0
  const { binaryPrefix, bareHexPrefix, longBits } = settings.identifierInput.value
  return 1 + (binaryPrefix ? 1 : 0) + (bareHexPrefix ? 2 : 0) + (longBits === 32 ? 4 : 0)
}
export function arrayNullsArgument(settings: Settings): number {
  return toggle(settings.arrayNulls?.value)
}
export function quoteIdentifiersArgument(settings: Settings): number {
  return toggle(settings.quoteAllIdentifiers?.value)
}
export function byteaOutputArgument(settings: Settings): number {
  return place(['hex', 'escape'], settings.byteaOutput?.value)
}
export function zoneAbbreviationsArgument(settings: Settings): boolean {
  return settings.timeZoneAbbreviations?.value === 'Default'
}
export function timeZoneArgument(settings: Settings): string {
  return settings.timeZone?.value ?? ''
}
export function intervalStyleArgument(settings: Settings): number {
  return place(
    ['postgres', 'postgres_verbose', 'sql_standard', 'iso_8601'],
    settings.intervalStyle?.value,
  )
}
export function dateOrderArgument(settings: Settings): number {
  return place(['MDY', 'DMY', 'YMD'], settings.dateStyle?.value.order)
}
// 1 for ISO, 2 and 3 for SQL, 4 and 5 for Postgres, each by whether the day comes first, and 6 for
// German.
export function dateOutputArgument(settings: Settings): number {
  if (settings.dateStyle === undefined) return 0
  const { format, order } = settings.dateStyle.value
  if (format === 'ISO') return 1
  if (format === 'German') return 6
  return (format === 'SQL' ? 2 : 4) + (order === 'DMY' ? 1 : 0)
}
export function xmlOptionArgument(settings: Settings): number {
  return place(['document', 'content'], settings.xmlOption?.value)
}
export function xmlBinaryArgument(settings: Settings): number {
  return place(['hex', 'base64'], settings.xmlBinary?.value)
}
export function timeLocaleCArgument(settings: Settings): boolean {
  return settings.timeLocale?.value === 'C'
}
// The C locale's money is one of two fractional digits, which is what the server writes under it:
// with any other count given the locale is not that one, and neither is known.
export function moneyLocaleCArgument(settings: Settings): boolean {
  return settings.moneyLocale?.value === 'C' && (settings.moneyFractionDigits?.value ?? 2) === 2
}
export function numericLocaleCArgument(settings: Settings): boolean {
  return settings.numericLocale?.value === 'C'
}
export function moneyDigitsArgument(settings: Settings): number {
  const digits = settings.moneyFractionDigits?.value
  if (settings.moneyLocale?.value === 'C') return digits === undefined || digits === 2 ? 2 : -1
  return digits ?? -1
}
export function floatDigitsArgument(settings: Settings): number {
  return settings.extraFloatDigits?.value ?? 0
}
export function floatDigitsKnownArgument(settings: Settings): boolean {
  return settings.extraFloatDigits?.value !== undefined
}
export function xpathRecursionArgument(settings: Settings): number {
  return settings.xpathRecursionLimit?.value ?? 0
}
export function xpathPowerBitsArgument(settings: Settings): string {
  return powersText(settings.xpathPowerOfTenBits)
}
// The encoding text a driver sends is read by: true for UTF8, the name of another one known, and
// false for one that is not.
export function serverEncodingArgument(settings: Settings): boolean | 'SQL_ASCII' | 'LATIN1' {
  const encoding = settings.serverEncoding?.value
  return encoding === 'UTF8' || (encoding ?? false)
}
// A name as the server's messages write it: quoted under quote_all_identifiers.
export function messageName(settings: Settings, plain: string, quoted: string): string {
  return settings.quoteAllIdentifiers?.value ? quoted : plain
}
// A check's hint: of its sentences, those its settings leave to say.
export function checkHint(sentences: readonly (string | false)[]): string {
  return sentences.filter((sentence) => sentence !== false).join(' ')
}
/**
 * Those of the settings named that are not known. The server's trigonometry is also known from its
 * mathematics library, and its money's fractional digits from its locale; its version tells nothing
 * unless its character type is of the builtin provider.
 */
export function absentSettings(
  settings: Settings,
  names: readonly Exclude<keyof Settings, 'strict'>[],
): readonly string[] {
  return names.filter(
    (name) =>
      settings[name] === undefined &&
      !(name === 'trigonometry' && fdlibmArgument(settings)) &&
      !(name === 'moneyFractionDigits' && settings.moneyLocale !== undefined) &&
      !(name === 'serverVersion' && !settings.defaultCtype?.value.endsWith(' (builtin)')),
  )
}
