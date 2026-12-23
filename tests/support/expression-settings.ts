import { readFile } from 'node:fs/promises'
import type { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result } from '../../packages/runtime/src/queryable.js'
import { captureRegexCharacterProfile } from '../../tools/check-rust/regex-profile.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// Every setting as it is written in a project, by its key.
export type ServerSettings = {
  readonly serverEncoding: 'UTF8'
  readonly clientEncoding: 'UTF8'
  readonly defaultCollation: 'C'
  readonly defaultCtype: 'C' | 'C.UTF-8'
  readonly regexCharacterProfile: {
    readonly ranges: readonly number[]
    readonly cases: readonly number[]
  }
  readonly nativeByteOrder: 'little'
  readonly maxIdentifierBytes: number
  readonly trigonometry: 'fdlibm'
  readonly mathLibrary: 'musl'
  readonly identifierInput: {
    readonly binaryPrefix: boolean
    readonly bareHexPrefix: boolean
    readonly longBits: 32 | 64
  }
  readonly arrayNulls: boolean
  readonly quoteAllIdentifiers: boolean
  readonly byteaOutput: 'hex' | 'escape'
  readonly timeZoneAbbreviations: 'Default'
  readonly timeZone: string
  readonly intervalStyle: 'postgres'
  readonly dateStyle: { readonly format: 'ISO'; readonly order: 'MDY' | 'DMY' }
  readonly xmlOption: 'content' | 'document'
  readonly xmlBinary: 'base64' | 'hex'
  readonly timeLocale: 'C'
  readonly moneyLocale: 'C'
  readonly numericLocale: 'C'
  readonly moneyFractionDigits: number
  readonly extraFloatDigits: number
  readonly xpathRecursionLimit: number
  readonly xpathPowerOfTenBits: readonly string[]
}

// The settings of a PGlite database as it starts, which orders text by C and classifies it by
// C.UTF-8.
export async function pgliteSettings(pg: PGlite): Promise<ServerSettings> {
  const powers = await pg.exec(await readFile('tools/check-rust/xpath-power-context.sql', 'utf8'))
  return {
    serverEncoding: 'UTF8',
    clientEncoding: 'UTF8',
    defaultCollation: 'C',
    defaultCtype: 'C.UTF-8',
    regexCharacterProfile: await captureRegexCharacterProfile(pg),
    nativeByteOrder: 'little',
    maxIdentifierBytes: 63,
    trigonometry: 'fdlibm',
    mathLibrary: 'musl',
    identifierInput: { binaryPrefix: false, bareHexPrefix: true, longBits: 32 },
    arrayNulls: true,
    quoteAllIdentifiers: false,
    byteaOutput: 'hex',
    timeZoneAbbreviations: 'Default',
    timeZone: 'UTC',
    intervalStyle: 'postgres',
    dateStyle: { format: 'ISO', order: 'MDY' },
    xmlOption: 'content',
    xmlBinary: 'base64',
    timeLocale: 'C',
    moneyLocale: 'C',
    numericLocale: 'C',
    moneyFractionDigits: 2,
    extraFloatDigits: 1,
    xpathRecursionLimit: 5000,
    xpathPowerOfTenBits: powers
      .flatMap((result) => result.rows)
      .find((row) => 'xpathPowerOfTenBits' in row)!['xpathPowerOfTenBits'] as string[],
  }
}

// The settings as a TypeScript program makes them.
export async function typescriptSettings(
  settings: Partial<ServerSettings>,
): Promise<Record<string, unknown>> {
  const constructors = (await import(typescriptRuntimeModule('settings'))) as Record<
    string,
    (value: unknown) => Result<unknown, unknown>
  >
  return Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [
      name,
      must(
        constructors[name]!(
          name === 'xpathPowerOfTenBits'
            ? (value as readonly string[]).map((word) => BigInt(`0x${word}`))
            : value,
        ),
      ),
    ]),
  )
}

const pascal = (name: string): string => name[0]!.toUpperCase() + name.slice(1)
const goSettingName = (name: string): string =>
  pascal(name).replace(/^(?:Xml|Xpath)/u, (word) => (word === 'Xml' ? 'XML' : 'XPath'))

function goSetting(name: string, value: unknown): string {
  const type = `pgsid.${goSettingName(name)}`
  if (name === 'dateStyle') {
    const { format, order } = value as ServerSettings['dateStyle']
    return `${type}{Format: pgsid.MustParseDateStyleFormat("${format}"), Order: pgsid.MustParseDateStyleOrder("${order}")}`
  }
  if (name === 'identifierInput') {
    const { binaryPrefix, bareHexPrefix, longBits } = value as ServerSettings['identifierInput']
    return `${type}{BinaryPrefix: ${binaryPrefix}, BareHexPrefix: ${bareHexPrefix}, LongBits: ${longBits}}`
  }
  if (name === 'regexCharacterProfile') {
    const { ranges, cases } = value as ServerSettings['regexCharacterProfile']
    return `pgsid.MustNewRegexCharacterProfile([]int32{${ranges.join(', ')}}, []int32{${cases.join(', ')}})`
  }
  if (name === 'xpathPowerOfTenBits')
    return `pgsid.MustNewXPathPowerOfTenBits([]uint64{${(value as readonly string[]).map((word) => `0x${word}`).join(', ')}})`
  if (typeof value === 'boolean') return `${type}(${value})`
  if (typeof value === 'number') return `pgsid.MustNew${goSettingName(name)}(${value})`
  return name === 'timeZone'
    ? `pgsid.MustNewTimeZone(${JSON.stringify(value)})`
    : `pgsid.MustParse${goSettingName(name)}(${JSON.stringify(value)})`
}

// The Go declaration of a function giving the settings.
export const goSettings = (name: string, settings: Partial<ServerSettings>): string =>
  `func ${name}() pgsid.Settings {
	return pgsid.Settings{
${Object.entries(settings)
  .map(
    ([key, value]) =>
      `\t\t${goSettingName(key)}: pgsid.Null[pgsid.${goSettingName(key)}]{V: ${goSetting(key, value)}, Valid: true},`,
  )
  .join('\n')}
	}
}
`

const snake = (name: string): string =>
  name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)

function rustSetting(name: string, value: unknown): string {
  const type = `pgsid::${pascal(name)}`
  if (name === 'dateStyle') {
    const { format, order } = value as ServerSettings['dateStyle']
    return `${type}::new("${format}".parse().unwrap(), "${order}".parse().unwrap())`
  }
  if (name === 'identifierInput') {
    const { binaryPrefix, bareHexPrefix, longBits } = value as ServerSettings['identifierInput']
    return `${type}::new(${binaryPrefix}, ${bareHexPrefix}, pgsid::LongBits::Bits${longBits})`
  }
  if (name === 'regexCharacterProfile') {
    const { ranges, cases } = value as ServerSettings['regexCharacterProfile']
    return `${type}::new(vec![${ranges.join(', ')}], vec![${cases.join(', ')}]).unwrap()`
  }
  if (name === 'xpathPowerOfTenBits')
    return `${type}::new(vec![${(value as readonly string[]).map((word) => `0x${word}`).join(', ')}]).unwrap()`
  if (typeof value === 'boolean') return `${type}::new(${value})`
  if (typeof value === 'number' || name === 'timeZone')
    return `${type}::new(${JSON.stringify(value)}).unwrap()`
  return `${JSON.stringify(value)}.parse::<${type}>().unwrap()`
}

// A Rust expression of the settings.
export const rustSettings = (settings: Partial<ServerSettings>): string =>
  `pgsid::Settings { ${Object.entries(settings)
    .map(([name, value]) => `${snake(name)}: Some(${rustSetting(name, value)}), `)
    .join('')}..Default::default() }`
