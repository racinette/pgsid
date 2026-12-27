import type { CheckHintPart, SettingCondition } from '../shared/check-diagnostics.js'
import {
  settingsWaitedOn,
  type SettingArgument,
  type SettingName,
} from '../shared/check-settings.js'
import { go, type GoDeclaration, type GoExpression, type GoField } from './ast.js'

// The settings generated code reads when it runs. In a check file, each function that reads one, or calls
// one that does, takes them as its first parameter.

const parameterName = 'settings'

/** The settings, as the functions of a check file name them. */
export const goSettings = (): GoExpression => go.ident(parameterName)

/** The parameter that gives a function the settings. */
export const goSettingsParameter = (): GoField => ({
  names: [parameterName],
  type: go.selector(go.ident('pgsid'), 'Settings'),
})

const readers: Readonly<Record<SettingName, string>> = {
  server_utf8: 'ServerUTF8',
  server_known: 'ServerKnown',
  client_utf8: 'ClientUTF8',
  default_order_codepoint: 'DefaultOrderCodepoint',
  default_ctype: 'DefaultCtype',
  server_version: 'ServerVersion',
  regex_ranges: 'RegexRanges',
  regex_cases: 'RegexCases',
  native_byte_order: 'NativeByteOrder',
  identifier_limit: 'IdentifierLimit',
  fdlibm: 'Fdlibm',
  musl: 'Musl',
  identifier_input: 'IdentifierInput',
  array_nulls: 'ArrayNulls',
  quote_identifiers: 'QuoteIdentifiers',
  bytea_output: 'ByteaOutput',
  zone_abbreviations: 'ZoneAbbreviations',
  time_zone: 'TimeZone',
  interval_style: 'IntervalStyle',
  date_order: 'DateOrder',
  date_output: 'DateOutput',
  xml_option: 'XMLOption',
  xml_binary: 'XMLBinary',
  time_locale_c: 'TimeLocaleC',
  money_locale_c: 'MoneyLocaleC',
  numeric_locale_c: 'NumericLocaleC',
  money_digits: 'MoneyDigits',
  float_digits: 'FloatDigits',
  float_digits_known: 'FloatDigitsKnown',
  xpath_recursion: 'XPathRecursion',
  xpath_power_bits: 'XPathPowerBits',
}

const pgsid = (name: string, args: GoExpression[]): GoExpression =>
  go.call(go.selector(go.ident('pgsid'), name), args)

/** A setting as the evaluator takes it. */
export const goSettingArgument = (name: SettingName): GoExpression =>
  pgsid(`${readers[name]}Argument`, [goSettings()])

/** A name as the server's messages write it. */
export const goMessageName = (
  plain: string,
  quoted: string,
  settings: GoExpression = goSettings(),
): GoExpression =>
  plain === quoted
    ? go.string(plain)
    : pgsid('CheckMessageName', [settings, go.string(plain), go.string(quoted)])

const literalOf = (value: SettingArgument): GoExpression =>
  typeof value === 'string'
    ? go.string(value)
    : typeof value === 'number'
      ? go.number(value)
      : go.ident(String(value))

const holds = (condition: SettingCondition): GoExpression =>
  condition
    .map((tests) =>
      tests
        .map(({ name, value, not }): GoExpression =>
          typeof value === 'boolean'
            ? value !== (not === true)
              ? goSettingArgument(name)
              : go.not(goSettingArgument(name))
            : {
                kind: 'binary',
                operator: not ? '!=' : '==',
                left: goSettingArgument(name),
                right: literalOf(value),
              },
        )
        .reduce((left, right) => go.and(left, right)),
    )
    .reduce((left, right): GoExpression => ({ kind: 'binary', operator: '||', left, right }))

/** Whether a locale that is not the database's own orders text by its characters' code points. */
export const goOrdered = (locale: string): GoExpression =>
  pgsid('CodepointOrderArgument', [goSettings(), go.string(locale)])

/** A check's hint, of the sentences its settings leave to say. */
export const goHint = (parts: readonly CheckHintPart[]): GoExpression =>
  parts.every(({ when }) => when === null)
    ? go.string(parts.map(({ text }) => text).join(' '))
    : pgsid(
        'CheckHint',
        parts.map(({ text, when }) =>
          when === null ? go.string(text) : pgsid('CheckHintWhen', [holds(when), go.string(text)]),
        ),
      )

/** The absent ones of the settings an evaluation reads, as a function; nil where it reads none. */
export const goAbsentSettings = (names: readonly SettingName[]): GoExpression =>
  names.length === 0
    ? go.ident('nil')
    : {
        kind: 'function-literal',
        parameters: [],
        results: [{ type: go.slice(go.ident('string')) }],
        body: [
          go.return(
            pgsid('AbsentSettings', [goSettings(), ...settingsWaitedOn(names).map(go.string)]),
          ),
        ],
      }

type Node = { readonly kind: string } & Record<string, unknown>

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && 'kind' in value

const isIdent = (value: unknown): value is { kind: 'ident'; name: string } =>
  isNode(value) && value.kind === 'ident'

const visit = (value: unknown, see: (name: string) => void): void => {
  if (Array.isArray(value)) for (const item of value) visit(item, see)
  else if (isIdent(value)) see(value.name)
  else if (typeof value === 'object' && value !== null)
    for (const item of Object.values(value)) visit(item, see)
}

/**
 * A check file's declarations, each function that reads a setting or calls one that does taking
 * the settings first, and passing them on. A function `always` says takes them, whether it reads
 * one or not.
 */
export function withGoSettingsParameter(
  declarations: readonly GoDeclaration[],
  always: (name: string) => boolean = () => false,
): GoDeclaration[] {
  const functions = new Map(
    declarations.flatMap((item) =>
      item.kind === 'function' && !item.receiver ? [[item.name, item] as const] : [],
    ),
  )
  const takes = new Set([...functions.keys()].filter(always))
  const names = new Map(
    [...functions].map(([name, { body }]) => {
      const seen = new Set<string>()
      visit(body, (item) => seen.add(item))
      if (seen.has(parameterName)) takes.add(name)
      return [name, seen] as const
    }),
  )
  for (let grown = true; grown;) {
    grown = false
    for (const [name, seen] of names)
      if (!takes.has(name) && [...seen].some((item) => takes.has(item))) {
        takes.add(name)
        grown = true
      }
  }
  // A function given as a value is called without the settings.
  const closure = (name: string): GoExpression => {
    const { parameters, results } = functions.get(name)!
    return {
      kind: 'function-literal',
      parameters,
      results,
      body: [
        go.return(
          go.call(go.ident(name), [
            goSettings(),
            ...parameters.flatMap((parameter) =>
              (parameter.names ?? []).map((item) => go.ident(item)),
            ),
          ]),
        ),
      ],
    }
  }
  const pass = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(pass)
    if (isIdent(value)) return takes.has(value.name) ? closure(value.name) : value
    if (isNode(value) && value.kind === 'call' && isIdent(value['expression'])) {
      const { name } = value['expression']
      const given = (value['arguments'] as unknown[]).map(pass)
      return { ...value, arguments: takes.has(name) ? [goSettings(), ...given] : given }
    }
    if (typeof value !== 'object' || value === null) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pass(item)]))
  }
  return declarations.map((item) => {
    if (item.kind !== 'function' || item.receiver) return item
    return {
      ...item,
      parameters: takes.has(item.name)
        ? [goSettingsParameter(), ...item.parameters]
        : item.parameters,
      body: pass(item.body) as typeof item.body,
    }
  })
}
