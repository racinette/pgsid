import type { PgContext } from './context.js'

// Each setting a function reads, as the evaluator takes it, from the function's context or from
// settings that may lack it: one that is absent is given as the value that stands for a setting
// not known, which leaves undecided what turns on it.

type Has<Name extends keyof PgContext> = { readonly [Key in Name]?: PgContext[Key] | undefined }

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
const rangesText = written((setting: PgContext['regexCharacterProfile']) =>
  setting.value.ranges.join(','),
)
const casesText = written((setting: PgContext['regexCharacterProfile']) =>
  setting.value.cases.join(','),
)
const powersText = written((setting: PgContext['xpathPowerOfTenBits']) =>
  setting.value.map((word) => word.toString(16).padStart(16, '0')).join(''),
)

export function serverUtf8Argument(ctx: Has<'serverEncoding'>): boolean {
  return ctx.serverEncoding?.value === 'UTF8'
}
export function serverKnownArgument(ctx: Has<'serverEncoding'>): boolean {
  return ctx.serverEncoding?.value !== undefined
}
export function clientUtf8Argument(ctx: Has<'clientEncoding'>): boolean {
  return ctx.clientEncoding?.value === 'UTF8'
}
export function defaultCollationCArgument(ctx: Has<'defaultCollation'>): boolean {
  return ctx.defaultCollation?.value === 'C'
}
export function defaultCtypeArgument(ctx: Has<'defaultCtype'>): number {
  return place(['C', 'C.UTF-8'], ctx.defaultCtype?.value)
}
export function regexRangesArgument(ctx: Has<'regexCharacterProfile'>): string {
  return rangesText(ctx.regexCharacterProfile)
}
export function regexCasesArgument(ctx: Has<'regexCharacterProfile'>): string {
  return casesText(ctx.regexCharacterProfile)
}
export function nativeByteOrderArgument(ctx: Has<'nativeByteOrder'>): number {
  return place(['little', 'big'], ctx.nativeByteOrder?.value)
}
export function identifierLimitArgument(ctx: Has<'maxIdentifierBytes'>): number {
  return ctx.maxIdentifierBytes?.value ?? -1
}
// musl's trigonometry is fdlibm's, so a server whose library is musl has it too.
export function fdlibmArgument(ctx: Has<'trigonometry' | 'mathLibrary'>): boolean {
  return ctx.trigonometry?.value === 'fdlibm' || ctx.mathLibrary?.value === 'musl'
}
export function muslArgument(ctx: Has<'mathLibrary'>): boolean {
  return ctx.mathLibrary?.value === 'musl'
}
export function arrayNullsArgument(ctx: Has<'arrayNulls'>): number {
  return toggle(ctx.arrayNulls?.value)
}
export function quoteIdentifiersArgument(ctx: Has<'quoteAllIdentifiers'>): number {
  return toggle(ctx.quoteAllIdentifiers?.value)
}
export function byteaOutputArgument(ctx: Has<'byteaOutput'>): number {
  return place(['hex', 'escape'], ctx.byteaOutput?.value)
}
export function zoneAbbreviationsArgument(ctx: Has<'timeZoneAbbreviations'>): boolean {
  return ctx.timeZoneAbbreviations?.value === 'Default'
}
export function timeZoneArgument(ctx: Has<'timeZone'>): string {
  return ctx.timeZone?.value ?? ''
}
export function intervalStyleArgument(ctx: Has<'intervalStyle'>): number {
  return place(
    ['postgres', 'postgres_verbose', 'sql_standard', 'iso_8601'],
    ctx.intervalStyle?.value,
  )
}
export function dateOrderArgument(ctx: Has<'dateStyle'>): number {
  return place(['MDY', 'DMY', 'YMD'], ctx.dateStyle?.value.order)
}
// 1 for ISO, 2 and 3 for SQL, 4 and 5 for Postgres, each by whether the day comes first, and 6 for
// German.
export function dateOutputArgument(ctx: Has<'dateStyle'>): number {
  if (ctx.dateStyle === undefined) return 0
  const { format, order } = ctx.dateStyle.value
  if (format === 'ISO') return 1
  if (format === 'German') return 6
  return (format === 'SQL' ? 2 : 4) + (order === 'DMY' ? 1 : 0)
}
export function xmlOptionArgument(ctx: Has<'xmlOption'>): number {
  return place(['document', 'content'], ctx.xmlOption?.value)
}
export function xmlBinaryArgument(ctx: Has<'xmlBinary'>): number {
  return place(['hex', 'base64'], ctx.xmlBinary?.value)
}
export function timeLocaleCArgument(ctx: Has<'timeLocale'>): boolean {
  return ctx.timeLocale?.value === 'C'
}
export function moneyLocaleCArgument(ctx: Has<'moneyLocale'>): boolean {
  return ctx.moneyLocale?.value === 'C'
}
export function numericLocaleCArgument(ctx: Has<'numericLocale'>): boolean {
  return ctx.numericLocale?.value === 'C'
}
export function moneyDigitsArgument(ctx: Has<'moneyFractionDigits'>): number {
  return ctx.moneyFractionDigits?.value ?? -1
}
export function floatDigitsArgument(ctx: Has<'extraFloatDigits'>): number {
  return ctx.extraFloatDigits?.value ?? 0
}
export function floatDigitsKnownArgument(ctx: Has<'extraFloatDigits'>): boolean {
  return ctx.extraFloatDigits?.value !== undefined
}
export function xpathRecursionArgument(ctx: Has<'xpathRecursionLimit'>): number {
  return ctx.xpathRecursionLimit?.value ?? 0
}
export function xpathPowerBitsArgument(ctx: Has<'xpathPowerOfTenBits'>): string {
  return powersText(ctx.xpathPowerOfTenBits)
}
// A CHECK takes the C locale's money for one of two fractional digits, which is what the server
// writes under it: with any other count given the locale is not that one, and neither is known.
export function checkMoneyLocaleCArgument(
  settings: Has<'moneyLocale' | 'moneyFractionDigits'>,
): boolean {
  return settings.moneyLocale?.value === 'C' && (settings.moneyFractionDigits?.value ?? 2) === 2
}
export function checkMoneyDigitsArgument(
  settings: Has<'moneyLocale' | 'moneyFractionDigits'>,
): number {
  const digits = settings.moneyFractionDigits?.value
  if (settings.moneyLocale?.value === 'C') return digits === undefined || digits === 2 ? 2 : -1
  return digits ?? -1
}
// The encoding text a driver sends is read by: true for UTF8, the name of another one known, and
// false for one that is not.
export function serverEncodingArgument(
  settings: Has<'serverEncoding'>,
): boolean | 'SQL_ASCII' | 'LATIN1' {
  const encoding = settings.serverEncoding?.value
  return encoding === 'UTF8' || (encoding ?? false)
}
// A name as the server's messages write it: quoted under quote_all_identifiers.
export function messageName(
  settings: Has<'quoteAllIdentifiers'>,
  plain: string,
  quoted: string,
): string {
  return settings.quoteAllIdentifiers?.value ? quoted : plain
}
// A check's hint: of its sentences, those its settings leave to say.
export function checkHint(sentences: readonly (string | false)[]): string {
  return sentences.filter((sentence) => sentence !== false).join(' ')
}
