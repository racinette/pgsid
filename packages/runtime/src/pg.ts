/**
 * The facts of a database and its sessions that a value's reading or a function's answer can turn
 * on, each as the project declares it. A field that is absent is not declared: a call that needs
 * it answers that the value is undecided and names the field, and never takes a default.
 */
export interface Settings {
  readonly defaultCollation?: 'C'
  readonly defaultCtype?: 'C' | 'C.UTF-8'
  readonly regexCharacterProfile?: {
    readonly ranges: readonly number[]
    readonly cases: readonly number[]
  }
  readonly serverEncoding?: 'UTF8' | 'SQL_ASCII' | 'LATIN1'
  readonly nativeByteOrder?: 'little' | 'big'
  readonly maxIdentifierBytes?: number
  readonly trigonometry?: 'fdlibm'
  readonly mathLibrary?: 'musl'
  readonly arrayNulls?: boolean
  readonly quoteAllIdentifiers?: boolean
  readonly byteaOutput?: 'hex' | 'escape'
  readonly timeZoneAbbreviations?: 'Default'
  readonly timeZone?: string
  readonly intervalStyle?: 'postgres' | 'postgres_verbose' | 'sql_standard' | 'iso_8601'
  readonly dateStyle?: {
    readonly format: 'ISO' | 'SQL' | 'Postgres' | 'German'
    readonly order: 'MDY' | 'DMY' | 'YMD'
  }
  readonly xmlOption?: 'document' | 'content'
  readonly xmlBinary?: 'base64' | 'hex'
  readonly timeLocale?: 'C'
  readonly moneyLocale?: 'C'
  readonly numericLocale?: 'C'
  readonly moneyFractionDigits?: number
  readonly extraFloatDigits?: number
  readonly xpathRecursionLimit?: number
  readonly xpathPowerOfTenBits?: readonly string[]
  readonly clientEncoding?: 'UTF8'
}
