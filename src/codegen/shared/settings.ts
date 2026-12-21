import type { Config } from '../../config/schema.js'

// The settings a project declares under `sql.codegen.checks`. Each runtime package has a type of
// its own for each, and a project's generated settings module holds a constant of that type for
// each one declared.
export type DeclaredSettings = NonNullable<NonNullable<Config['sql']['codegen']>['checks']>
export type SettingName = keyof DeclaredSettings

// A value of an enumeration, by what each target's enumeration calls it: the variant in Rust, and
// in Go what follows the type's name in the constant's.
export interface SettingMember {
  readonly go: string
  readonly rust: string
}
export type SettingMembers = Readonly<Record<string, SettingMember>>

// What a setting holds: one of an enumeration's values, a truth value, an integer of a range, a
// text, or one of the three settings of several parts.
export type SettingShape =
  | { readonly kind: 'enum'; readonly members: SettingMembers }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'integer' }
  | { readonly kind: 'text' }
  | { readonly kind: 'dateStyle'; readonly format: SettingMembers; readonly order: SettingMembers }
  | { readonly kind: 'regexCharacterProfile' }
  | { readonly kind: 'words' }

export interface SettingField {
  // The setting's name in the configuration, which is its constructor's in the TypeScript package
  // and its constant's in a generated TypeScript module.
  readonly name: SettingName
  // Its type in the TypeScript package and in the Rust crate.
  readonly type: string
  // Its type in the Go module, which is also its constant's name in a generated Go package.
  readonly go: string
  // Its constant in a generated Rust module.
  readonly rust: string
  readonly shape: SettingShape
}

const one = (go: string, rust: string): SettingMember => ({ go, rust })
const c = { C: one('C', 'C') }
const utf8 = one('UTF8', 'Utf8')
const boolean = { kind: 'boolean' } as const
const integer = { kind: 'integer' } as const
const members = (values: SettingMembers) => ({ kind: 'enum', members: values }) as const

const fields = {
  defaultCollation: { go: 'DefaultCollation', shape: members(c) },
  defaultCtype: {
    go: 'DefaultCtype',
    shape: members({ ...c, 'C.UTF-8': one('CUTF8', 'CUtf8') }),
  },
  regexCharacterProfile: {
    go: 'RegexCharacterProfile',
    shape: { kind: 'regexCharacterProfile' },
  },
  serverEncoding: {
    go: 'ServerEncoding',
    shape: members({
      UTF8: utf8,
      SQL_ASCII: one('SQLASCII', 'SqlAscii'),
      LATIN1: one('LATIN1', 'Latin1'),
    }),
  },
  nativeByteOrder: {
    go: 'NativeByteOrder',
    shape: members({ little: one('Little', 'Little'), big: one('Big', 'Big') }),
  },
  maxIdentifierBytes: { go: 'MaxIdentifierBytes', shape: integer },
  trigonometry: { go: 'Trigonometry', shape: members({ fdlibm: one('Fdlibm', 'Fdlibm') }) },
  mathLibrary: { go: 'MathLibrary', shape: members({ musl: one('Musl', 'Musl') }) },
  arrayNulls: { go: 'ArrayNulls', shape: boolean },
  quoteAllIdentifiers: { go: 'QuoteAllIdentifiers', shape: boolean },
  byteaOutput: {
    go: 'ByteaOutput',
    shape: members({ hex: one('Hex', 'Hex'), escape: one('Escape', 'Escape') }),
  },
  timeZoneAbbreviations: {
    go: 'TimeZoneAbbreviations',
    shape: members({ Default: one('Default', 'Default') }),
  },
  timeZone: { go: 'TimeZone', shape: { kind: 'text' } },
  intervalStyle: {
    go: 'IntervalStyle',
    shape: members({
      postgres: one('Postgres', 'Postgres'),
      postgres_verbose: one('PostgresVerbose', 'PostgresVerbose'),
      sql_standard: one('SQLStandard', 'SqlStandard'),
      iso_8601: one('ISO8601', 'Iso8601'),
    }),
  },
  dateStyle: {
    go: 'DateStyle',
    shape: {
      kind: 'dateStyle',
      format: {
        ISO: one('ISO', 'Iso'),
        SQL: one('SQL', 'Sql'),
        Postgres: one('Postgres', 'Postgres'),
        German: one('German', 'German'),
      },
      order: { MDY: one('MDY', 'Mdy'), DMY: one('DMY', 'Dmy'), YMD: one('YMD', 'Ymd') },
    },
  },
  xmlOption: {
    go: 'XMLOption',
    shape: members({ document: one('Document', 'Document'), content: one('Content', 'Content') }),
  },
  xmlBinary: {
    go: 'XMLBinary',
    shape: members({ base64: one('Base64', 'Base64'), hex: one('Hex', 'Hex') }),
  },
  timeLocale: { go: 'TimeLocale', shape: members(c) },
  moneyLocale: { go: 'MoneyLocale', shape: members(c) },
  numericLocale: { go: 'NumericLocale', shape: members(c) },
  moneyFractionDigits: { go: 'MoneyFractionDigits', shape: integer },
  extraFloatDigits: { go: 'ExtraFloatDigits', shape: integer },
  xpathRecursionLimit: { go: 'XPathRecursionLimit', shape: integer },
  xpathPowerOfTenBits: { go: 'XPathPowerOfTenBits', shape: { kind: 'words' } },
  clientEncoding: { go: 'ClientEncoding', shape: members({ UTF8: utf8 }) },
} as const satisfies Record<SettingName, { go: string; shape: SettingShape }>

// The fields in the order every target declares them.
export const settingFields: readonly SettingField[] = Object.entries(fields).map(
  ([name, field]) => ({
    name: name as SettingName,
    type: `${name[0]!.toUpperCase()}${name.slice(1)}`,
    rust: name.replace(/[A-Z]/gu, (letter) => `_${letter}`).toUpperCase(),
    ...field,
  }),
)

// The settings a project declares, each present field with its value, in the fields' order.
export const declaredSettings = (
  declared: DeclaredSettings,
): readonly { field: SettingField; value: unknown }[] => {
  const values: Readonly<Record<string, unknown>> = declared
  return settingFields.flatMap((field) =>
    values[field.name] === undefined ? [] : [{ field, value: values[field.name] }],
  )
}

// The value of an enumeration as a target's enumeration calls it.
export const settingMember = (
  field: SettingField,
  values: SettingMembers,
  value: unknown,
): SettingMember => {
  const found =
    typeof value === 'string' && Object.hasOwn(values, value) ? values[value] : undefined
  if (!found) throw new Error(`pgsid: ${field.name} holds ${JSON.stringify(value)}`)
  return found
}
