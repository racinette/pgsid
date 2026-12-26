import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { settingFields, type SettingField } from '../../src/codegen/shared/settings.js'

// The values settings can have, and how each target's program writes one.

/** The settings a suite evaluates under, as the evaluator takes them. */
export type DeclaredSettings = Omit<CheckExecutionContext, 'rowOrder'>
type Name = SettingField['name']

// A value of an enumeration, by what each target's enumeration calls it: the variant in Rust, and
// in Go what follows the type's name in the constant's.
interface SettingMember {
  readonly go: string
  readonly rust: string
}
export type SettingMembers = Readonly<Record<string, SettingMember>>

const one = (go: string, rust: string): SettingMember => ({ go, rust })
const c = { C: one('C', 'C') }
const utf8 = one('UTF8', 'Utf8')

/** Each setting that is one of a few values, with those values. */
export const settingMembers: Readonly<Partial<Record<Name, SettingMembers>>> = {
  defaultCollation: c,
  serverEncoding: {
    UTF8: utf8,
    SQL_ASCII: one('SQLASCII', 'SqlAscii'),
    LATIN1: one('LATIN1', 'Latin1'),
  },
  nativeByteOrder: { little: one('Little', 'Little'), big: one('Big', 'Big') },
  trigonometry: { fdlibm: one('Fdlibm', 'Fdlibm') },
  mathLibrary: { musl: one('Musl', 'Musl') },
  byteaOutput: { hex: one('Hex', 'Hex'), escape: one('Escape', 'Escape') },
  timeZoneAbbreviations: { Default: one('Default', 'Default') },
  intervalStyle: {
    postgres: one('Postgres', 'Postgres'),
    postgres_verbose: one('PostgresVerbose', 'PostgresVerbose'),
    sql_standard: one('SQLStandard', 'SqlStandard'),
    iso_8601: one('ISO8601', 'Iso8601'),
  },
  xmlOption: { document: one('Document', 'Document'), content: one('Content', 'Content') },
  xmlBinary: { base64: one('Base64', 'Base64'), hex: one('Hex', 'Hex') },
  timeLocale: c,
  moneyLocale: c,
  numericLocale: c,
  clientEncoding: { UTF8: utf8 },
}

/** The values of a date style's two parts. */
export const dateStyleMembers = {
  format: {
    ISO: one('ISO', 'Iso'),
    SQL: one('SQL', 'Sql'),
    Postgres: one('Postgres', 'Postgres'),
    German: one('German', 'German'),
  },
  order: { MDY: one('MDY', 'Mdy'), DMY: one('DMY', 'Dmy'), YMD: one('YMD', 'Ymd') },
} as const satisfies Record<string, SettingMembers>

/** The settings given, each with its field, in the fields' order. */
export const declaredSettings = (
  declared: DeclaredSettings,
): readonly { field: SettingField; value: unknown }[] =>
  settingFields.flatMap((field) =>
    declared[field.name] === undefined ? [] : [{ field, value: declared[field.name] }],
  )

const member = (field: SettingField, value: unknown): SettingMember | undefined => {
  const members = settingMembers[field.name]
  if (!members) return undefined
  const found = members[value as string]
  if (!found) throw new Error(`${field.name} cannot be ${JSON.stringify(value)}`)
  return found
}
type DateStyle = NonNullable<DeclaredSettings['dateStyle']>
type IdentifierInput = NonNullable<DeclaredSettings['identifierInput']>
type Profile = NonNullable<DeclaredSettings['regexCharacterProfile']>
const words = (value: unknown): string =>
  (value as readonly string[]).map((word) => `0x${word}`).join(', ')

/** A setting's value as a TypeScript expression, over the runtime's settings module and `must`. */
export const typescriptSettingValue = (
  field: SettingField,
  value: unknown,
  settings: string,
  must = 'must',
): string =>
  `${must}(${settings}.${field.name}(${
    field.name === 'xpathPowerOfTenBits'
      ? `[${words(value).replace(/\w+/gu, '$&n')}]`
      : JSON.stringify(value)
  }))`

/** A setting's value as a Go expression of the module's type for it. */
export const goSettingValue = (field: SettingField, value: unknown): string => {
  const type = `pgsid.${field.go}`
  const found = member(field, value)
  if (found) return `${type}${found.go}`
  if (field.name === 'dateStyle') {
    const { format, order } = value as DateStyle
    return `${type}{Format: ${type}Format${dateStyleMembers.format[format].go}, Order: ${type}Order${dateStyleMembers.order[order].go}}`
  }
  if (field.name === 'identifierInput') {
    const { binaryPrefix, bareHexPrefix, longBits } = value as IdentifierInput
    return `${type}{BinaryPrefix: ${binaryPrefix}, BareHexPrefix: ${bareHexPrefix}, LongBits: ${longBits}}`
  }
  if (field.name === 'regexCharacterProfile') {
    if (typeof value === 'string') return `pgsid.MustParse${field.go}(${JSON.stringify(value)})`
    const { ranges, cases } = value as Exclude<Profile, string>
    return `pgsid.MustNew${field.go}([]int32{${ranges.join(', ')}}, []int32{${cases.join(', ')}})`
  }
  if (field.name === 'xpathPowerOfTenBits')
    return `pgsid.MustNew${field.go}([]uint64{${words(value)}})`
  return `${type}(${JSON.stringify(value)})`
}

/** A setting's value as a constant Rust expression of the crate's type for it. */
export const rustSettingValue = (field: SettingField, value: unknown): string => {
  const type = `::pgsid::${field.type}`
  const found = member(field, value)
  if (found) return `${type}::${found.rust}`
  if (field.name === 'dateStyle') {
    const { format, order } = value as DateStyle
    return `${type}::new(${type}Format::${dateStyleMembers.format[format].rust}, ${type}Order::${dateStyleMembers.order[order].rust})`
  }
  if (field.name === 'identifierInput') {
    const { binaryPrefix, bareHexPrefix, longBits } = value as IdentifierInput
    return `${type}::new(${binaryPrefix}, ${bareHexPrefix}, ::pgsid::LongBits::Bits${longBits})`
  }
  if (field.name === 'regexCharacterProfile') {
    if (typeof value === 'string') return `${type}::declared_library(${JSON.stringify(value)})`
    const { ranges, cases } = value as Exclude<Profile, string>
    return `${type}::declared(&[${ranges.join(', ')}], &[${cases.join(', ')}])`
  }
  if (field.name === 'xpathPowerOfTenBits') return `${type}::declared(&[${words(value)}])`
  return `${type}::${typeof value === 'boolean' ? 'new' : 'declared'}(${JSON.stringify(value)})`
}
