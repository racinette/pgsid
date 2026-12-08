import { parseIfSql, parseSync } from '../sql-parser.js'
import type { FunctionInfo, NamespaceUsage } from '../catalog/types.js'
import {
  builtinCallables,
  builtinCast,
  builtinCallable,
  builtinCastLengthCoercion,
  builtinSqlFunction,
  builtinTypeIO,
} from '../postgres/builtins/inventory.js'
import type { EvalBoolExpression } from './check-expressions.js'
import type { EvalExpression } from './eval-expressions.js'
import { catalogScalarType, type ScalarType } from './expressions.js'
import { anonymousRecordProfile } from './anonymous-records.js'
import { compositeProfile } from './composite-profiles.js'
import { rangeTypeInput, rangeTypeOutput } from './range-profiles.js'
import { deploymentTypeName } from './expression-simplification.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'

type IrNode = EvalExpression | EvalBoolExpression
type Raw = Record<string, unknown>

// What the planner reads of a routine's pg_proc row.
export type RoutineFacts = {
  readonly kind: 'function' | 'aggregate' | 'window' | 'procedure'
  // The parameter types, as the builtin inventory names types.
  readonly args: readonly string[]
  readonly returnsRecord: boolean
  readonly strict: boolean
  readonly volatility: 'i' | 's' | 'v'
  readonly returnsSet: boolean
  readonly cost: number
  // The body of a LANGUAGE sql routine; null for another language, undefined where it is not read.
  readonly sql: SqlRoutine | null | undefined
}

export type SqlRoutine = {
  readonly name: string
  // The names of the input parameters, an empty string for one without a name.
  readonly argNames: readonly string[]
  // prosrc: the text parsed at each use, empty for a body stored as a parsed tree.
  readonly source: string
  // The definition as pg_get_functiondef renders it under an empty search path.
  readonly definition: string
  readonly securityDefiner: boolean
  // The role that owns the routine, which a SECURITY DEFINER one runs as; null where it is not
  // known.
  readonly owner: string | null
  readonly config: readonly string[] | null
  readonly acl: readonly string[] | null
  // The schemas of the database and who may use them; null where they are not read.
  readonly namespaces: readonly NamespaceUsage[] | null
}

// A routine of pg_catalog as the inventory holds it; null for one it does not hold. Its ACL is
// the inventory's, as every other fact of pg_catalog the pass reads is.
export function builtinRoutineFacts(identity: string): RoutineFacts | null {
  const metadata = builtinCallable(identity)
  if (metadata === null || metadata.kind === 'operator') return null
  const body = metadata.sqlBody ? builtinSqlFunction(identity) : null
  return {
    kind: metadata.kind,
    args: metadata.args,
    returnsRecord: metadata.result === 'pg_catalog.record',
    strict: metadata.strict,
    volatility: metadata.volatility,
    returnsSet: metadata.returnsSet,
    cost: metadata.cost,
    sql: !metadata.sqlBody
      ? null
      : body === null
        ? undefined
        : {
            name: metadata.name,
            argNames: metadata.args.map(() => ''),
            source: body.source,
            definition: body.definition,
            securityDefiner: body.securityDefiner,
            // The bootstrap superuser, whose name initdb takes from the installation.
            owner: null,
            config: body.config,
            acl: body.acl,
            namespaces: null,
          },
  }
}

const volatilities = { immutable: 'i', stable: 's', volatile: 'v' } as const

// The parameter types an identity lists, in the inventory's names.
function identityArguments(identity: string): readonly string[] | null {
  const open = identity.indexOf('](')
  if (open < 0 || !identity.endsWith(')')) return null
  const list = identity.slice(open + 2, -1)
  return list === '' ? [] : list.split(',')
}

// A routine of the deployment's catalog as the snapshot holds it.
export function userRoutineFacts(routine: FunctionInfo): RoutineFacts | null {
  const args = identityArguments(routine.identity)
  if (args === null) return null
  const inputs = routine.args.filter((arg) => arg.mode !== 'out' && arg.mode !== 'table')
  return {
    kind: routine.isProcedure
      ? 'procedure'
      : routine.isAggregate
        ? 'aggregate'
        : routine.isWindow
          ? 'window'
          : 'function',
    // A type of the deployment's by the name the catalog gives it, as a value's type names it.
    args: args.map((arg, at) =>
      arg.startsWith('pg_catalog.') || inputs[at] === undefined ? arg : inputs[at].typeName,
    ),
    returnsRecord: routine.returnTypeOid === recordOid,
    strict: routine.strict,
    volatility: volatilities[routine.volatile],
    returnsSet: routine.returnsSet,
    cost: routine.cost,
    sql:
      routine.language !== 'sql'
        ? null
        : {
            name: routine.name,
            argNames: inputs.map((arg) => arg.name),
            source: routine.body,
            definition: routine.definition,
            securityDefiner: routine.securityDefiner,
            owner: routine.owner,
            config: routine.config,
            acl: routine.acl,
            namespaces: routine.namespaces,
          },
  }
}

const recordOid = 2249

// The user routine a call names, where PostgreSQL's resolution can only pick it: a routine of the
// deployment, the only one of its name the searched schemas hold with as many parameters, none of
// them with defaults or variadic, whose parameter types equal the arguments' (an untyped literal
// takes any), with no routine of that name in pg_catalog, which is searched first, and with a
// result type of pg_catalog. A parameter of a type of the deployment's takes only a value of that
// type, which an untyped literal does not bind as.
export type UserRoutine = {
  readonly identity: string
  readonly args: readonly ScalarType[]
  readonly result: ScalarType
}

export type RoutineResolver = (
  names: readonly string[],
  argumentTypes: readonly (string | null)[],
) => UserRoutine | null

const builtinNames: ReadonlySet<string> = new Set(
  builtinCallables().flatMap((callable) => (callable.kind === 'operator' ? [] : [callable.name])),
)

export function snapshotRoutineResolver(
  functions: readonly FunctionInfo[],
  searchPath: readonly string[],
): RoutineResolver {
  return (names, argumentTypes) => {
    const name = names.at(-1)
    if (name === undefined || names.length > 2) return null
    const schemas = names.length === 2 ? [names[0]!] : searchPath
    if (schemas.includes('pg_catalog') || (names.length === 1 && builtinNames.has(name)))
      return null
    const named = functions.filter(
      (routine) => schemas.includes(routine.schema) && routine.name === name,
    )
    if (
      named.some((routine) => routine.args.some((arg) => arg.hasDefault || arg.mode === 'variadic'))
    )
      return null
    const candidates = named.filter(
      (routine) =>
        routine.args.filter((arg) => arg.mode !== 'out' && arg.mode !== 'table').length ===
        argumentTypes.length,
    )
    if (candidates.length !== 1) return null
    const routine = candidates[0]!
    if (routine.isProcedure || routine.isAggregate || routine.isWindow || routine.returnsSet)
      return null
    const declared = identityArguments(routine.identity)
    if (declared === null) return null
    // anyelement and anynonarray take the one type their arguments have.
    const polymorphic = new Set(['pg_catalog.anyelement', 'pg_catalog.anynonarray'])
    const resolved = new Set(
      argumentTypes.filter((type, index) => type !== null && polymorphic.has(declared[index]!)),
    )
    if (resolved.size > 1) return null
    const actual = (resolved.size === 1 ? [...resolved][0] : null) as ScalarType | null
    const typeOf = (name: string): ScalarType | null =>
      polymorphic.has(name) || ['anyelement', 'anynonarray'].includes(name)
        ? actual !== null && !actual.startsWith('array:')
          ? actual
          : null
        : name.startsWith('pg_catalog.') || !name.includes('.')
          ? catalogScalarType(name)
          : null
    const inputs = routine.args.filter((arg) => arg.mode !== 'out' && arg.mode !== 'table')
    // A parameter of a type of the deployment's takes an argument of that very type.
    const args = declared.map((name, at) => {
      if (name.startsWith('pg_catalog.') || !name.includes('.')) return typeOf(name)
      const given = argumentTypes[at]
      return given !== null &&
        given !== undefined &&
        deploymentTypeName(given)?.name === inputs[at]?.typeName
        ? (given as ScalarType)
        : null
    })
    const result = typeOf(routine.returnType)
    if (args.some((arg) => arg === null) || result === null) return null
    if (argumentTypes.some((type, index) => type !== null && type !== args[index])) return null
    return { identity: routine.identity, args: args as ScalarType[], result }
  }
}

// Whether every role may execute the routine: the default privileges of a function grant EXECUTE
// to PUBLIC, and an ACL that lists PUBLIC (an empty grantee) with EXECUTE grants it too. Otherwise
// the answer is the current user's, which the session decides.
export function executableByEveryone(acl: readonly string[] | null): boolean {
  if (acl === null) return true
  return acl.some((item) => {
    if (!item.startsWith('=')) return false
    const slash = item.indexOf('/')
    return item.slice(1, slash < 0 ? undefined : slash).includes('X')
  })
}

const fieldsOf = (value: unknown): Raw | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null

const stringsOf = (value: unknown): string[] | null =>
  Array.isArray(value)
    ? value.map((item) => String(fieldsOf(fieldsOf(item)?.['String'])?.['sval'] ?? ''))
    : null

// Visits every raw node under the value, objects before their children.
function* rawNodes(value: unknown): Generator<Raw> {
  if (Array.isArray(value)) {
    for (const item of value) yield* rawNodes(item)
    return
  }
  const node = fieldsOf(value)
  if (node === null) return
  yield node
  for (const child of Object.values(node)) yield* rawNodes(child)
}

// The parse of a SQL body as inline_function obtains its Query: the stored tree's query, or the
// text parsed into exactly one statement.
export type BodyQuery =
  // The body is no single plain SELECT of one expression, so the call stays.
  | { readonly kind: 'kept'; readonly detail: string }
  | {
      readonly kind: 'undecided'
      readonly reason: PathState | 'unbound'
      readonly detail: string
    }
  | {
      readonly kind: 'select'
      readonly target: unknown
      readonly text: boolean
      // For a body parsed from text whose names a search path resolves, the schemas that path
      // keeps; null where it resolves none.
      readonly path: readonly string[] | null
    }

// The SELECT clauses whose presence keeps the call: each fills a Query field inline_function
// rejects.
const rejectedClauses = [
  'intoClause',
  'fromClause',
  'whereClause',
  'groupClause',
  'havingClause',
  'windowClause',
  'distinctClause',
  'sortClause',
  'limitOffset',
  'limitCount',
  'withClause',
  'valuesLists',
] as const

const present = (value: unknown): boolean =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)

// What plan_cache_mode lets choose_custom_plan pick.
export type PlanCacheMode = 'auto' | 'force_generic_plan' | 'force_custom_plan'

// guc_name_compare: names match whatever the case of their ASCII letters.
const gucName = (name: string): string => name.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())

// The settings a SQL function's SET clauses give it (pg_proc.proconfig, each "name=value"),
// which fmgr_security_definer applies around each call: the search path, null where none is set,
// its schemas null where a bare name's case turns on the server's encoding, and $user standing
// for the schema named as the current user; the plan cache mode, null where none is set; the
// entries the evaluator applies over the settings the call is computed under; and the first
// other setting with why the evaluator does not apply it, null where there is none.
export function routineSettings(config: readonly string[] | null): {
  readonly searchPath: { readonly schemas: readonly string[] | null } | null
  readonly planCacheMode: PlanCacheMode | null
  readonly evaluated: readonly string[]
  readonly other: string | null
} {
  let searchPath: { readonly schemas: readonly string[] | null } | null = null
  let planCacheMode: PlanCacheMode | null = null
  const evaluated: string[] = []
  let other: string | null = null
  for (const item of config ?? []) {
    const at = item.indexOf('=')
    const name = at < 0 ? item : item.slice(0, at)
    const value = at < 0 ? '' : item.slice(at + 1)
    const lowered = gucName(name)
    if (lowered === 'search_path') {
      const schemas = identifierList(value)
      searchPath = { schemas }
      continue
    }
    if (lowered === 'plan_cache_mode') {
      const mode = enumOption(value, planCacheModes)
      if (mode !== null) planCacheMode = mode
      else other ??= `${name} to ${JSON.stringify(value)}, which names no plan cache mode`
      continue
    }
    if (settingApplies(lowered, value)) evaluated.push(item)
    else other ??= settingRefusal(lowered, name, value)
  }
  return { searchPath, planCacheMode, evaluated, other }
}

// plan_cache_mode_options.
const planCacheModes = ['auto', 'force_generic_plan', 'force_custom_plan'] as const

// config_enum_lookup_by_name: the option of that name, whatever the case of its ASCII letters.
function enumOption<T extends string>(value: string, options: readonly T[]): T | null {
  return options.find((option) => gucName(value) === option) ?? null
}

// The evaluator's settings a SET clause entry of each name gives, from the value as the GUC's
// parse and check hook read it over the settings in force: null where the value is one the
// evaluator does not model.
const settingParsers: Readonly<
  Record<
    string,
    (value: string, current: CheckExecutionContext) => Partial<CheckExecutionContext> | null
  >
> = {
  datestyle: (value, current) => {
    const dateStyle = parsedDateStyle(value, current.dateStyle)
    return dateStyle === null
      ? null
      : { dateStyle: dateStyle === 'unknown' ? undefined : dateStyle }
  },
  intervalstyle: (value) => {
    // intervalstyle_options.
    const style = enumOption(value, [
      'postgres',
      'postgres_verbose',
      'sql_standard',
      'iso_8601',
    ] as const)
    return style === null ? null : { intervalStyle: style }
  },
  // check_timezone reads the zone as a declared one is read.
  timezone: (value) =>
    value.length === 0 || value.length > 255 || value.includes('\0') ? null : { timeZone: value },
  // The abbreviation file of that name; only the Default one is modelled.
  timezone_abbreviations: (value) =>
    value === 'Default' ? { timeZoneAbbreviations: 'Default' } : null,
  bytea_output: (value) => {
    // bytea_output_options.
    const output = enumOption(value, ['escape', 'hex'] as const)
    return output === null ? null : { byteaOutput: output }
  },
  xmloption: (value) => {
    // xmloption_options.
    const option = enumOption(value, ['content', 'document'] as const)
    return option === null ? null : { xmlOption: option }
  },
  xmlbinary: (value) => {
    // xmlbinary_options.
    const binary = enumOption(value, ['base64', 'hex'] as const)
    return binary === null ? null : { xmlBinary: binary }
  },
  // Within the setting's bounds, -15 to 3.
  extra_float_digits: (value) => {
    const digits = parsedInteger(value)
    return digits === null || digits < -15 || digits > 3 ? null : { extraFloatDigits: digits }
  },
  // check_client_encoding: the encoding pg_char_to_encoding names, which PrepareClientEncoding
  // needs no conversion for where it is the server's. The evaluator converts to UTF8 alone.
  client_encoding: (value, current) =>
    utf8EncodingNames.has(cleanEncodingName(value)) && current.serverEncoding === 'UTF8'
      ? { clientEncoding: 'UTF8' }
      : null,
  quote_all_identifiers: (value) => {
    const quote = parsedBool(value)
    return quote === null ? null : { quoteAllIdentifiers: quote }
  },
  array_nulls: (value) => {
    const nulls = parsedBool(value)
    return nulls === null ? null : { arrayNulls: nulls }
  },
  // check_locale: C and POSIX name the C locale on every platform; another name is a locale of
  // the platform's, which is not modelled.
  lc_time: (value) => (cLocale(value) ? { timeLocale: 'C' } : null),
  lc_monetary: (value) =>
    cLocale(value) ? { moneyLocale: 'C', moneyFractionDigits: undefined } : null,
  lc_numeric: (value) => (cLocale(value) ? { numericLocale: 'C' } : null),
}

const cLocale = (value: string): boolean => value === 'C' || value === 'POSIX'

// clean_encoding_name: the name's ASCII letters and digits, the letters in lower case.
const cleanEncodingName = (value: string): string =>
  [...value]
    .filter((char) => /^[A-Za-z0-9]$/u.test(char))
    .join('')
    .toLowerCase()

// The names pg_encname_tbl gives PG_UTF8.
const utf8EncodingNames: ReadonlySet<string> = new Set(['unicode', 'utf8'])

// Whether the evaluator applies an entry under some settings in force: one whose reading turns on
// those, as client_encoding's does on the server's encoding, is applied only under them.
function settingApplies(name: string, value: string): boolean {
  return (
    Object.hasOwn(settingParsers, name) &&
    settingParsers[name]!(value, { serverEncoding: 'UTF8' }) !== null
  )
}

// Why the evaluator does not apply a SET clause entry.
function settingRefusal(name: string, written: string, value: string): string {
  const quoted = JSON.stringify(value)
  switch (name) {
    case 'lc_time':
    case 'lc_monetary':
    case 'lc_numeric':
      return `${written} to ${quoted}, a locale of the platform's other than C`
    case 'timezone_abbreviations':
      return `${written} to ${quoted}, an abbreviation file the evaluator does not hold`
    case 'client_encoding':
      return `${written} to ${quoted}, which names no encoding the evaluator converts text to`
    case 'extra_float_digits':
      return `${written} to ${quoted}, which parse_int does not read within -15 to 3 alike on every platform`
  }
  return Object.hasOwn(settingParsers, name)
    ? `${written} to ${quoted}, a value the evaluator does not model`
    : written
}

// The settings a call is computed under once its SET clause entries are applied, in order, over
// those in force: null where an entry is one the evaluator does not model.
export function routineSettingsContext(
  current: CheckExecutionContext,
  entries: readonly string[],
): CheckExecutionContext | null {
  let context = current
  for (const item of entries) {
    const at = item.indexOf('=')
    if (at < 0) return null
    const name = gucName(item.slice(0, at))
    if (!Object.hasOwn(settingParsers, name)) return null
    const applied = settingParsers[name]!(item.slice(at + 1), context)
    if (applied === null) return null
    context = { ...context, ...applied }
  }
  return context
}

type DateStyle = NonNullable<CheckExecutionContext['dateStyle']>

// check_datestyle over the DateStyle in force, undefined where the session decides it: the style
// and the order the value gives, each kept from the one in force where the value names none;
// 'unknown' where either then turns on the session, and null for a value it refuses. DEFAULT
// takes the server's reset value for what is not named yet, which the session decides.
function parsedDateStyle(
  value: string,
  current: DateStyle | undefined,
): DateStyle | 'unknown' | null {
  const tokens = identifierList(value)
  if (tokens === null) return null
  let style: DateStyle['format'] | null = current?.format ?? null
  let order: DateStyle['order'] | null = current?.order ?? null
  let haveStyle = false
  let haveOrder = false
  let ok = true
  const setStyle = (next: DateStyle['format']): void => {
    if (haveStyle && style !== next) ok = false
    style = next
    haveStyle = true
  }
  const setOrder = (next: DateStyle['order']): void => {
    if (haveOrder && order !== next) ok = false
    order = next
    haveOrder = true
  }
  for (const token of tokens) {
    if (caseEqual(token, 'ISO')) setStyle('ISO')
    else if (caseEqual(token, 'SQL')) setStyle('SQL')
    else if (casePrefix(token, 'POSTGRES')) setStyle('Postgres')
    else if (caseEqual(token, 'GERMAN')) {
      setStyle('German')
      if (!haveOrder) order = 'DMY'
    } else if (caseEqual(token, 'YMD')) setOrder('YMD')
    else if (caseEqual(token, 'DMY') || casePrefix(token, 'EURO')) setOrder('DMY')
    else if (caseEqual(token, 'MDY') || caseEqual(token, 'US') || casePrefix(token, 'NONEURO'))
      setOrder('MDY')
    else if (caseEqual(token, 'DEFAULT')) {
      if (!haveStyle) style = null
      if (!haveOrder) order = null
    } else return null
  }
  if (!ok) return null
  return style === null || order === null ? 'unknown' : { format: style, order }
}

// pg_strcasecmp and pg_strncasecmp over the keyword's length, for an ASCII keyword.
const caseEqual = (token: string, keyword: string): boolean => gucName(token) === gucName(keyword)
const casePrefix = (token: string, keyword: string): boolean =>
  gucName(token).startsWith(gucName(keyword))

// parse_bool: a prefix of true, false, yes or no, at least its first letter, or on, off (two
// letters at least), 1 or 0, whatever the case of its ASCII letters.
function parsedBool(value: string): boolean | null {
  const lowered = gucName(value)
  const prefix = (word: string, least: number): boolean =>
    lowered.length >= least && word.startsWith(lowered)
  switch (lowered[0]) {
    case 't':
      return prefix('true', 1) ? true : null
    case 'f':
      return prefix('false', 1) ? false : null
    case 'y':
      return prefix('yes', 1) ? true : null
    case 'n':
      return prefix('no', 1) ? false : null
    case 'o':
      return prefix('on', 2) ? true : prefix('off', 2) ? false : null
    case '1':
      return lowered.length === 1 ? true : null
    case '0':
      return lowered.length === 1 ? false : null
    default:
      return null
  }
}

// isspace in the C locale.
const cSpace = (char: string | undefined): boolean =>
  char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v'

// parse_int for a setting without units: strtol in base 0 (leading space, a sign, then hex after
// 0x, octal after 0, or decimal); where it stops at a decimal point or an exponent, or overflows,
// strtod over the whole value instead; then only spaces, and the number rounded half to even
// (rint) within int's range. Null for a value it refuses, and for one strtod underflows in, where
// whether the platform's libc reports the underflow decides.
function parsedInteger(value: string): number | null {
  let at = 0
  while (cSpace(value[at])) at++
  let negative = false
  if (value[at] === '+' || value[at] === '-') negative = value[at++] === '-'
  let base = 10
  if (
    value[at] === '0' &&
    (value[at + 1] === 'x' || value[at + 1] === 'X') &&
    /^[0-9a-fA-F]$/u.test(value[at + 2] ?? '')
  ) {
    base = 16
    at += 2
  } else if (value[at] === '0') base = 8
  const start = at
  let digits = 0n
  for (; at < value.length; at++) {
    const digit = parseInt(value[at]!, base)
    if (Number.isNaN(digit)) break
    digits = digits * BigInt(base) + BigInt(digit)
  }
  // strtol leaves the end at the value's start where it reads no digit.
  const end = at === start ? 0 : at
  const signed = negative ? -digits : digits
  const overflow = signed > 0x7fffffffffffffffn || signed < -0x8000000000000000n
  let number: number
  let rest: number
  if (overflow || value[end] === '.' || value[end] === 'e' || value[end] === 'E') {
    const read = parsedDouble(value)
    if (read === null) return null
    ;[number, rest] = read
  } else {
    if (end === 0) return null
    number = Number(signed)
    rest = end
  }
  while (cSpace(value[rest])) rest++
  if (rest !== value.length) return null
  const rounded = roundHalfEven(number)
  return rounded > 2147483647 || rounded < -2147483648 ? null : rounded
}

// rint under the default rounding mode: to the nearest integer, a half to the even one.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor
  if (fraction < 0.5) return floor
  if (fraction > 0.5) return floor + 1
  return floor % 2 === 0 ? floor : floor + 1
}

// The smallest normal double: a value below it in magnitude underflows.
const minimumNormal = 2.2250738585072014e-308

// strtod over a value in the C locale, as far as it reads: leading space, a sign, then a decimal
// with an optional exponent or a hexadecimal with an optional binary exponent (a value strtol
// stopped at a point or an exponent in reads no infinity or NaN), and where it stops. Null where
// it reads nothing, overflows, underflows, or reads a hexadecimal mantissa of more bits than a
// double holds, whose rounding this does not port.
function parsedDouble(value: string): [number, number] | null {
  let at = 0
  while (cSpace(value[at])) at++
  let negative = false
  if (value[at] === '+' || value[at] === '-') negative = value[at++] === '-'
  const digitsFrom = (from: number, pattern: RegExp): number => {
    let index = from
    while (index < value.length && pattern.test(value[index]!)) index++
    return index
  }
  const hex =
    value[at] === '0' &&
    (value[at + 1] === 'x' || value[at + 1] === 'X') &&
    (/[0-9a-fA-F]/u.test(value[at + 2] ?? '') ||
      (value[at + 2] === '.' && /[0-9a-fA-F]/u.test(value[at + 3] ?? '')))
  const digit = hex ? /[0-9a-fA-F]/u : /[0-9]/u
  const mantissaStart = hex ? at + 2 : at
  const whole = digitsFrom(mantissaStart, digit)
  let end = whole
  let fraction = ''
  if (value[end] === '.') {
    const after = digitsFrom(end + 1, digit)
    fraction = value.slice(end + 1, after)
    end = after
  }
  const integer = value.slice(mantissaStart, whole)
  if (integer.length === 0 && fraction.length === 0) return null
  // An exponent is read only where digits follow its letter and sign.
  let exponent = 0
  const letter = value[end]
  if (hex ? letter === 'p' || letter === 'P' : letter === 'e' || letter === 'E') {
    let index = end + 1
    let exponentNegative = false
    if (value[index] === '+' || value[index] === '-') exponentNegative = value[index++] === '-'
    const after = digitsFrom(index, /[0-9]/u)
    if (after > index) {
      // An exponent past any double's range saturates; the mantissa decides what it comes to.
      const magnitude = Math.min(Number(value.slice(index, after)), 1e6)
      exponent = exponentNegative ? -magnitude : magnitude
      end = after
    }
  }
  let number: number
  if (hex) {
    const mantissa = BigInt('0x' + (integer + fraction || '0'))
    if (mantissa >= 2n ** 53n) return null
    const power = exponent - 4 * fraction.length
    number = mantissa === 0n ? 0 : Number(mantissa) * 2 ** power
    if (mantissa !== 0n && (number === 0 || !Number.isFinite(number))) return null
  } else {
    number = Number(`${integer || '0'}.${fraction || '0'}e${exponent}`)
    const zero = /^0*$/u.test(integer + fraction)
    if (!zero && number === 0) return null
  }
  if (!Number.isFinite(number) || (number !== 0 && Math.abs(number) < minimumNormal)) return null
  return [negative ? -number : number, end]
}

// SplitIdentifierString over a comma-separated list: each name quoted, with doubled quotes
// collapsed, or bare and downcased; null for a list that does not parse, or for a bare name with
// a letter beyond ASCII, which downcase_identifier folds only in a single-byte encoding. A name
// longer than any the catalog holds is kept whole, so it names no schema.
function identifierList(text: string): string[] | null {
  const space = (char: string | undefined) =>
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\r' ||
    char === '\f' ||
    char === '\v'
  const names: string[] = []
  let at = 0
  while (space(text[at])) at++
  if (at === text.length) return names
  for (;;) {
    let name: string
    if (text[at] === '"') {
      name = ''
      for (;;) {
        const end = text.indexOf('"', at + 1)
        if (end < 0) return null
        name += text.slice(at + 1, end)
        if (text[end + 1] !== '"') {
          at = end + 1
          break
        }
        name += '"'
        at = end + 1
      }
    } else {
      const start = at
      while (at < text.length && text[at] !== ',' && !space(text[at])) at++
      if (at === start) return null
      name = text.slice(start, at)
      if ([...name].some((char) => char.charCodeAt(0) > 0x7f)) return null
      name = name.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())
    }
    while (space(text[at])) at++
    names.push(name)
    if (at === text.length) return names
    if (text[at] !== ',') return null
    at++
    while (space(text[at])) at++
  }
}

// A state of the session that what a search path names turns on: the path itself, the session's
// temporary schema, which may not exist and may hold any type, or which schemas the session's
// current user may use.
export type PathState = 'search-path' | 'temporary-schema' | 'schema-privilege'

// The schemas a search path makes active for the role a body runs as, as recomputeNamespacePath
// makes them, or why that is not known.
export type ActivePath =
  | {
      readonly kind: 'path'
      // What preprocessNamespacePath keeps, in order, each once: a schema that exists and that the
      // role may use, $user naming the schema called as the role, under the same tests, and
      // pg_temp for the session's temporary schema, which it keeps where that exists, or where
      // nothing precedes it, as the schema the session creates when it is needed.
      readonly explicit: readonly string[]
    }
  | { readonly kind: 'session'; readonly state: PathState; readonly detail: string }
  | { readonly kind: 'unbound'; readonly detail: string }

const temporaryPrefixes = ['pg_temp_', 'pg_toast_temp_']

// Whether the role may use the schema (object_aclcheck for USAGE): every role may where PUBLIC
// holds the privilege; null where the role is the session's current user and PUBLIC does not.
function usable(schema: NamespaceUsage, role: string | null): boolean | null {
  if (schema.everyone) return true
  return role === null ? null : schema.roles.includes(role)
}

// preprocessNamespacePath over a search path's names for the role a body runs as, null for the
// session's current user; the names null for the session's own search path.
export function activePath(
  names: readonly string[] | null,
  role: string | null,
  namespaces: readonly NamespaceUsage[] | null,
): ActivePath {
  if (names === null)
    return { kind: 'session', state: 'search-path', detail: "the session's search path" }
  if (namespaces === null) return { kind: 'unbound', detail: 'the schemas of the database' }
  const explicit: string[] = []
  const keep = (name: string) => {
    if (!explicit.includes(name)) explicit.push(name)
  }
  for (const name of names) {
    if (name === 'pg_temp') {
      keep(name)
      continue
    }
    if (name === '$user' && role === null)
      return {
        kind: 'session',
        state: 'search-path',
        detail: "a search path's $user entry, the session's current user's schema",
      }
    const schema = name === '$user' ? role! : name
    if (temporaryPrefixes.some((prefix) => schema.startsWith(prefix)))
      return { kind: 'session', state: 'temporary-schema', detail: `the schema ${schema}` }
    const found = namespaces.find((item) => item.name === schema)
    // A schema that does not exist is left out.
    if (found === undefined) continue
    const may = usable(found, role)
    if (may === null)
      return {
        kind: 'session',
        state: 'schema-privilege',
        detail: `whether the session's current user may use the schema ${schema}`,
      }
    if (may) keep(schema)
  }
  return { kind: 'path', explicit }
}

// The schemas the path searches for a function or an operator, which never look in the temporary
// schema: pg_catalog first where finalNamespacePath puts it first, then the others; null where
// pg_catalog is searched after another.
export function routinePath(path: readonly string[]): readonly string[] | null {
  const searched = path.filter((schema) => schema !== 'pg_temp')
  const at = searched.indexOf('pg_catalog')
  return at > 0 ? null : searched.filter((schema) => schema !== 'pg_catalog')
}

// The schemas the path searches for a type, in order, as finalNamespacePath gives them: the
// session's temporary schema first where the path does not name it, then pg_catalog where it does
// not name that.
export function typePath(path: readonly string[]): readonly string[] {
  return [
    ...(path.includes('pg_temp') ? [] : ['pg_temp']),
    ...(path.includes('pg_catalog') ? [] : ['pg_catalog']),
    ...path,
  ]
}

// What current_schema gives under the path: the first schema it keeps, NULL for none, null where
// that is the session's temporary schema, whose name the session gives.
export function pathSchema(path: readonly string[]): { readonly name: string | null } | null {
  const first = path[0]
  return first === 'pg_temp' ? null : { name: first ?? null }
}

// The type names a statement spells: those of one name, which the search path resolves, and the
// schemas those of two names are qualified by.
export function spelledTypeNames(statement: unknown): {
  readonly unqualified: readonly string[]
} {
  const unqualified: string[] = []
  for (const node of rawNodes(statement)) {
    for (const type of [
      fieldsOf(node['TypeName']),
      fieldsOf(fieldsOf(node['TypeCast'])?.['typeName']),
    ]) {
      const names = type === null ? null : stringsOf(type['names'])
      if (names?.length === 1 && !unqualified.includes(names[0]!)) unqualified.push(names[0]!)
    }
  }
  return { unqualified }
}

// The statement with each type name of one name that `schemaOf` places qualified by that schema,
// as LookupTypeName takes the type the search path finds: the names spelledTypeNames reads. Each
// keeps the names as written, which the parser's messages print.
export function withTypeSchemas(
  statement: unknown,
  schemaOf: (name: string) => string | null,
): unknown {
  const qualified = (type: unknown): unknown => {
    const fields = fieldsOf(type)
    const names = fields === null ? null : stringsOf(fields['names'])
    const schema = names?.length === 1 ? schemaOf(names[0]!) : null
    return schema === null
      ? type
      : {
          ...fields,
          names: [{ String: { sval: schema } }, ...(fields!['names'] as unknown[])],
          __pgsid_written_names: fields!['names'],
        }
  }
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite)
    const node = fieldsOf(value)
    if (node === null) return value
    const rewritten = Object.fromEntries(
      Object.entries(node).map(([key, child]) => [key, rewrite(child)]),
    )
    if ('TypeName' in rewritten) rewritten['TypeName'] = qualified(rewritten['TypeName'])
    const cast = fieldsOf(rewritten['TypeCast'])
    if (cast !== null) rewritten['TypeCast'] = { ...cast, typeName: qualified(cast['typeName']) }
    return rewritten
  }
  return rewrite(statement)
}

// The schemas a statement names explicitly, each of which LookupExplicitNamespace finds and
// checks USAGE on as it parses: those qualifying a function, an operator, a type or a relation.
function qualifyingSchemas(statement: unknown): readonly string[] {
  const schemas = new Set<string>()
  const qualified = (names: readonly string[] | null) => {
    if (names !== null && names.length >= 2) schemas.add(names.at(-2)!)
  }
  for (const node of rawNodes(statement)) {
    qualified(stringsOf(fieldsOf(node['FuncCall'])?.['funcname']))
    qualified(stringsOf(fieldsOf(node['A_Expr'])?.['name']))
    const sublink = fieldsOf(node['SubLink'])
    if (sublink && present(sublink['operName'])) qualified(stringsOf(sublink['operName']))
    qualified(stringsOf(fieldsOf(node['TypeName'])?.['names']))
    qualified(stringsOf(fieldsOf(fieldsOf(node['TypeCast'])?.['typeName'])?.['names']))
    const range = fieldsOf(node['RangeVar'])
    if (range && typeof range['schemaname'] === 'string') schemas.add(range['schemaname'])
  }
  return [...schemas]
}

// The body's query, parsed as the role given runs it, null for the session's current user, under
// the search path's names, null for the session's search path.
export function bodyQuery(
  sql: SqlRoutine,
  searchPath: readonly string[] | null = null,
  user: string | null = null,
): BodyQuery {
  const text = sql.source !== ''
  let statements: unknown[]
  if (text) {
    // The server keeps a body it never parsed where function bodies go unchecked.
    const parsed = parseIfSql(sql.source)
    if (parsed === null)
      return { kind: 'undecided', reason: 'unbound', detail: 'a SQL body that does not parse' }
    statements = (parsed.stmts ?? []).map((statement: { stmt?: unknown }) => statement.stmt)
  } else {
    const created = fieldsOf(
      fieldsOf(parseSync(sql.definition).stmts?.[0]?.stmt)?.['CreateFunctionStmt'],
    )
    const body = fieldsOf(created?.['sql_body'])
    // RETURN is stored as the Query of a SELECT of its expression; BEGIN ATOMIC as a list of
    // the statements' Queries.
    const returned = fieldsOf(body?.['ReturnStmt'])
    const outer = fieldsOf(body?.['List'])?.['items']
    const inner =
      Array.isArray(outer) && outer.length === 1 ? fieldsOf(fieldsOf(outer[0])?.['List']) : null
    if (returned)
      statements = [{ SelectStmt: { targetList: [{ ResTarget: { val: returned['returnval'] } }] } }]
    else if (inner) statements = Array.isArray(inner['items']) ? inner['items'] : []
    else return { kind: 'undecided', reason: 'unbound', detail: 'a rendered SQL body not read' }
  }
  // A body parsed at each use looks up each schema a name is qualified by, which must exist and
  // which the role must be allowed to use (LookupExplicitNamespace); pg_temp is the session's
  // temporary schema.
  if (text && sql.namespaces !== null)
    for (const schema of statements.flatMap(qualifyingSchemas)) {
      if (schema === 'pg_temp' || temporaryPrefixes.some((prefix) => schema.startsWith(prefix)))
        return {
          kind: 'undecided',
          reason: 'temporary-schema',
          detail: 'a SQL body that names a temporary schema',
        }
      const found = sql.namespaces.find((item) => item.name === schema)
      const may = found === undefined ? false : usable(found, user)
      if (may === null)
        return {
          kind: 'undecided',
          reason: 'schema-privilege',
          detail: `whether the session's current user may use the schema ${schema}`,
        }
      // The parser fails on a schema that is missing or that the role may not use.
      if (!may)
        return {
          kind: 'undecided',
          reason: 'unbound',
          detail: 'a SQL body naming a schema it may not use',
        }
    }
  // It resolves its other names through the search path then: the session's, or the one the
  // function's SET clause gives.
  let path: readonly string[] | null = null
  if (text && statements.some((statement) => searchedName(statement))) {
    const active = activePath(searchPath, user, sql.namespaces)
    if (active.kind === 'session')
      return {
        kind: 'undecided',
        reason: active.state,
        detail: `a SQL body whose names the search path resolves: ${active.detail}`,
      }
    if (active.kind === 'unbound')
      return { kind: 'undecided', reason: 'unbound', detail: active.detail }
    // The binder resolves a name as the parser does where pg_catalog is searched first.
    if (routinePath(active.explicit) === null)
      return {
        kind: 'undecided',
        reason: 'unbound',
        detail: 'a SQL body whose search path puts a schema before pg_catalog',
      }
    path = active.explicit
  }
  const kept = (detail: string): BodyQuery =>
    !text || statements.every(namesOnlyPgCatalog)
      ? { kind: 'kept', detail }
      : // Parsing a body that names other objects fails while planning if one is gone.
        { kind: 'undecided', reason: 'unbound', detail: `${detail}, if it parses` }
  if (statements.length !== 1) return kept('a SQL body of other than one statement')
  const select = fieldsOf(fieldsOf(statements[0])?.['SelectStmt'])
  if (select === null) return kept('a SQL body that is not a SELECT')
  if (rejectedClauses.some((clause) => present(select[clause])))
    return kept('a SQL body with a clause besides its target')
  if (present(select['op']) && select['op'] !== 'SETOP_NONE')
    return kept('a SQL body with a set operation')
  if (present(select['lockingClause']))
    return { kind: 'undecided', reason: 'unbound', detail: 'a SQL body with a locking clause' }
  const targets = Array.isArray(select['targetList']) ? select['targetList'] : []
  if (targets.length !== 1) return kept('a SQL body of other than one target')
  const target = fieldsOf(fieldsOf(targets[0])?.['ResTarget'])?.['val']
  const rejected = rejectedTarget(target)
  return rejected === null ? { kind: 'select', target, text, path } : kept(rejected)
}

// Whether the statement spells a name the search path resolves: an unqualified function,
// operator, type or relation.
function searchedName(statement: unknown): boolean {
  for (const node of rawNodes(statement)) {
    const call = fieldsOf(node['FuncCall'])
    if (call && (stringsOf(call['funcname'])?.length ?? 0) < 2) return true
    const operation = fieldsOf(node['A_Expr'])
    if (operation && (stringsOf(operation['name'])?.length ?? 2) < 2) return true
    const sublink = fieldsOf(node['SubLink'])
    if (
      sublink &&
      present(sublink['operName']) &&
      (stringsOf(sublink['operName'])?.length ?? 0) < 2
    )
      return true
    const type = fieldsOf(node['TypeName'])
    if (type && (stringsOf(type['names'])?.length ?? 0) < 2) return true
    const cast = fieldsOf(node['TypeCast'])
    if (cast && (stringsOf(fieldsOf(cast['typeName'])?.['names'])?.length ?? 0) < 2) return true
    const range = fieldsOf(node['RangeVar'])
    if (range && !present(range['schemaname'])) return true
  }
  return false
}

// Whether every name the statement spells is pg_catalog's, whose objects are fixed.
function namesOnlyPgCatalog(statement: unknown): boolean {
  for (const node of rawNodes(statement)) {
    if (node['RangeVar']) return false
    for (const names of [
      stringsOf(fieldsOf(node['FuncCall'])?.['funcname']),
      stringsOf(fieldsOf(node['A_Expr'])?.['name']),
      stringsOf(fieldsOf(node['TypeName'])?.['names']),
      stringsOf(fieldsOf(fieldsOf(node['TypeCast'])?.['typeName'])?.['names']),
    ])
      if (names !== null && names[0] !== 'pg_catalog') return false
  }
  return true
}

// What fills a Query flag inline_function rejects, read from the target before it is bound:
// a subquery, a window, an aggregate, or a call of a name that has only aggregates or only
// set-returning functions.
function rejectedTarget(target: unknown): string | null {
  for (const node of rawNodes(target)) {
    if (node['SubLink']) return 'a SQL body with a subquery'
    const call = fieldsOf(node['FuncCall'])
    if (!call) continue
    if (present(call['over'])) return 'a SQL body with a window function'
    if (
      ['agg_star', 'agg_distinct', 'agg_order', 'agg_filter', 'agg_within_group'].some(
        (key) => present(call[key]) && call[key] !== false,
      )
    )
      return 'a SQL body with an aggregate'
    const names = stringsOf(call['funcname']) ?? []
    if (names.length === 2 && names[0] !== 'pg_catalog') continue
    const candidates = builtinCallables().filter(
      (callable) => callable.kind !== 'operator' && callable.name === names.at(-1),
    )
    if (candidates.length === 0) continue
    if (candidates.every((callable) => callable.kind === 'aggregate' || callable.kind === 'window'))
      return 'a SQL body with an aggregate'
    if (candidates.every((callable) => callable.returnsSet))
      return 'a SQL body with a set-returning call'
  }
  return null
}

// The target with each parameter reference made a column named $n, as sql_fn_post_column_ref and
// sql_fn_param_ref resolve one: $n, a parameter's name, or the routine's name and a parameter's.
// Null where a reference is not one of these.
export function withParameterColumns(target: unknown, sql: SqlRoutine): unknown | null {
  let failed = false
  const column = (number: number) => ({
    ColumnRef: { fields: [{ String: { sval: `$${number}` } }] },
  })
  const byName = (name: string): number => sql.argNames.indexOf(name) + 1
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite)
    const node = fieldsOf(value)
    if (node === null) return value
    const parameter = fieldsOf(node['ParamRef'])
    if (parameter) {
      const number = Number(parameter['number'])
      if (!(number >= 1 && number <= sql.argNames.length)) failed = true
      return column(number)
    }
    const reference = fieldsOf(node['ColumnRef'])
    if (reference) {
      const names = stringsOf(reference['fields'])
      const number =
        names?.length === 1
          ? byName(names[0]!)
          : names?.length === 2 && names[0] === sql.name
            ? byName(names[1]!)
            : 0
      if (number === 0 || names!.some((name) => name === '')) failed = true
      return column(number)
    }
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, rewrite(child)]))
  }
  const rewritten = rewrite(target)
  return failed ? null : rewritten
}

// The facts of a bound body's parse tree inline_function reads: the routines its nodes call,
// whether a node is one contain_nonstrict_functions rejects (before the routines' own
// strictness), how often each parameter is read, and the first node whose parse-tree form is not
// told here.
export type BodyParseFacts = {
  readonly routines: readonly string[]
  // The functions a CoerceViaIO or an array cast's element conversion calls, which its
  // volatility counts and its strictness does not: either is strict whatever they are.
  readonly conversions: readonly string[]
  readonly nonStrict: boolean | null
  readonly uses: ReadonlyMap<string, number>
  readonly untold: string | null
  // Whether a node reads the transaction's date or time, which contain_mutable_functions counts.
  readonly readsSession: boolean
}

export function bodyParseFacts(root: IrNode, parameters: ReadonlySet<string>): BodyParseFacts {
  const routines: string[] = []
  const conversions: string[] = []
  const uses = new Map<string, number>()
  let nonStrict: boolean | null = false
  let untold: string | null = null
  let readsSession = false
  const fail = (detail: string) => {
    untold ??= detail
  }
  const lenient = () => {
    nonStrict = true
  }
  const maybeLenient = () => {
    if (nonStrict === false) nonStrict = null
  }
  const callee = (signature: string | null): void => {
    if (signature === null) return fail('a call without a function')
    const item = builtinCallable(signature)
    routines.push(item?.kind === 'operator' ? item.implementation : signature)
  }
  const io = (
    operand: IrNode,
    type: string,
    input: string | null = typeIo(type).input,
    named: string | null = null,
  ): void => {
    const output = operandType(operand)
    const functions = [named ?? (output === null ? null : typeIo(output).output), input]
    if (functions.some((item) => !item)) return fail('the functions of a cast through text')
    conversions.push(...(functions as string[]))
    visit(operand)
  }
  const visit = (node: IrNode | null): void => {
    if (node === null) return
    const omitted = 'omitted' in node ? (node.omitted ?? []) : []
    if (omitted.some((above) => above.form === 'unknown'))
      return fail('a node the parser may have built above another')
    switch (node.kind) {
      case 'eval-scalar':
      case 'check':
        return visit(node.expression)
      case 'certain':
      case 'array-text-literal':
      case 'interval-literal':
        return
      case 'session-value':
        readsSession = true
        return
      case 'uncertain':
        return fail('an unbound node')
      case 'input':
        if (!parameters.has(node.name)) return fail('a column')
        uses.set(node.name, (uses.get(node.name) ?? 0) + 1)
        return
      case 'input-null-test':
        if (!parameters.has(node.name)) return fail('a column')
        uses.set(node.name, (uses.get(node.name) ?? 0) + 1)
        return lenient()
      case 'call': {
        if (node.inputConversion) return fail('a call reading its input through a conversion')
        const parsed = node.parsed
        if (parsed?.form === 'none') return visit(node.operands[0]!)
        if (parsed?.form === 'unknown') return fail('whether the parser built a call')
        if (node.call.signature === null) {
          if (parsed?.form === 'coerce-via-io') {
            const inner = node.operands[0]!
            if (!textOutputs.has(inner.kind) || !('operand' in inner))
              return fail('a cast through text')
            const named =
              'output' in inner && typeof inner.output === 'string' ? inner.output : null
            return io(inner.operand, node.call.type, undefined, named)
          }
          return visit(node.operands[0]!)
        }
        if (parsed?.form === 'coerce-via-io') return fail('a cast through text')
        callee(node.call.signature)
        return node.operands.forEach(visit)
      }
      case 'boolean-logic':
      case 'eval-boolean-logic':
        if (node.operation !== 'not') lenient()
        return (node.operands as readonly IrNode[]).forEach(visit)
      case 'case':
        if (node.parsedCall) return visit(node.parsedCall)
        lenient()
        if (node.scrutinee?.binding !== undefined) return fail('a CASE read through a binding')
        if (node.scrutinee) visit(node.scrutinee.expression)
        for (const branch of node.branches) {
          if (node.scrutinee) callee(branch.equality?.signature ?? null)
          visit(branch.when)
          visit(branch.then)
        }
        return visit(node.otherwise)
      case 'eval-case':
        lenient()
        for (const branch of node.branches) {
          visit(branch.when)
          visit(branch.then)
        }
        return visit(node.otherwise)
      case 'row-compare':
        lenient()
        for (const pair of node.pairs)
          callee(pair.comparison.kind === 'cast' ? null : pair.comparison.signature)
        break
      case 'eval-test':
      case 'null-test':
      case 'coalesce':
      case 'minmax':
      case 'array-constructor':
      case 'xml-constructor':
        lenient()
        break
      case 'composite-constructor':
        if (node.parsedNode === 'const') return
        if (node.parsedNode === 'var') return fail('a column')
        if (node.wholeRow) return fail('a whole row')
        lenient()
        return (node.physical?.operands ?? node.operands).forEach(visit)
      case 'distinct':
      case 'nullif':
        lenient()
        callee(node.comparison.kind === 'cast' ? null : node.comparison.signature)
        return node.operands.forEach(visit)
      case 'array-quantifier': {
        callee(node.comparison.kind === 'cast' ? null : node.comparison.signature)
        // is_strict_saop: besides a strict operator, the array must be a one-dimensional
        // constructor or a constant with elements.
        const array = node.operands[1]
        const elements =
          array.kind === 'array-constructor'
            ? !array.multidimensional && array.operands.length > 0
            : array.kind === 'certain' && array.expression.kind === 'array'
              ? (array.expression.elements?.length ?? 0) > 0
              : array.kind === 'array-text-literal'
                ? array.value.trim() === '{}'
                  ? false
                  : null
                : false
        if (elements === false) lenient()
        else if (elements === null) maybeLenient()
        return node.operands.forEach(visit)
      }
      case 'membership': {
        if (node.groupComparisons) return fail('an IN list under several collations')
        if (node.groups.length > 1) lenient()
        for (const group of node.groups) {
          callee(node.comparison.kind === 'cast' ? null : node.comparison.signature)
          visit(node.subject)
          group.forEach(visit)
        }
        return
      }
      case 'array-subscript':
      case 'composite-field':
      case 'domain-cast':
        break
      // An array cast is strict whatever its element conversion, which calls the functions
      // named here: the conversion's, and a length coercion of the element type's for a modifier.
      case 'array-coerce':
      case 'array-io-coerce':
      case 'array-typmod': {
        if (node.kind === 'array-coerce' && node.conversion.signature !== null)
          conversions.push(node.conversion.signature)
        if (node.kind === 'array-io-coerce') conversions.push(node.output, node.input)
        const length = builtinCastLengthCoercion(
          node.elementType,
          node.kind === 'array-coerce' ? node.conversion.signature : null,
          node.modifier,
        )
        if (length !== null) conversions.push(length)
        return visit(node.operand)
      }
      case 'composite-coerce':
        return visit(node.operand)
      case 'range-constant':
      case 'multirange-constant':
      case 'composite-null':
        return
      case 'array-domain-coerce':
        return visit(node.operand)
      case 'sublink':
        return fail('a subquery')
      case 'io-to-text': {
        const input = builtinTypeIO('pg_catalog.text')?.input
        if (!input) return fail('the functions of a cast through text')
        conversions.push(node.output, input)
        return visit(node.operand)
      }
      case 'text-to-integer':
      case 'text-to-numeric':
      case 'text-to-boolean':
        if (node.literal) return
        return io(node.operand, node.type)
      case 'text-to-enum':
        if (node.literal) return
        return io(node.operand, node.type, node.enum.inputFunction ?? null)
      case 'refcursor-text-coercion':
        return io(node.operand, node.type)
      case 'uuid-to-text':
      case 'bit-to-text':
      case 'mac-to-text':
      case 'clock-to-text':
      case 'composite-to-text':
        return io(node.operand, node.type)
      case 'array-to-text':
        return io(node.operand, node.type, undefined, node.output)
      case 'text-to-array':
      case 'text-to-composite':
      case 'text-to-range':
      case 'text-to-multirange':
      case 'text-to-vector':
      case 'text-to-float':
      case 'text-to-bytea':
      case 'text-to-bit':
      case 'text-to-date':
      case 'text-to-timestamp':
      case 'text-to-timestamptz':
      case 'text-to-json':
      case 'text-to-uuid':
      case 'text-to-network':
      case 'text-to-mac':
      case 'text-to-point':
      case 'text-to-line':
      case 'text-to-lseg':
      case 'text-to-money':
      case 'text-to-tsvector':
      case 'text-to-tsquery':
      case 'text-to-aclitem':
      case 'text-to-xid':
      case 'text-to-cid':
      case 'text-to-pg_lsn':
      case 'text-to-tid':
      case 'text-to-xid8':
      case 'text-to-snapshot':
      case 'text-to-oid':
      case 'text-to-polygon':
      case 'text-to-path':
      case 'text-to-circle':
      case 'text-to-box':
      case 'text-to-clock':
      case 'text-to-interval': {
        const parsed = 'parsed' in node ? node.parsed : undefined
        if (parsed === 'constant' || (parsed === undefined && 'literal' in node && node.literal))
          return
        if (parsed === 'operand-io' && textOutputs.has(node.operand.kind)) {
          const inner = node.operand as IrNode & { readonly operand: IrNode }
          const named = 'output' in inner && typeof inner.output === 'string' ? inner.output : null
          return io(inner.operand, node.type, typeIo(node.type).input, named)
        }
        if (parsed !== 'coerce-via-io') return fail(node.kind)
        return io(
          node.operand,
          node.type,
          node.kind === 'text-to-array' ? (node.parsedInput ?? null) : typeIo(node.type).input,
        )
      }
      case 'xml-operation':
        if (node.operation === 'cast') {
          const source = operandType(node.operand)
          const cast = source === null ? null : builtinCast(source, node.type)
          if (cast?.method !== 'f' || !cast.implementation) return fail('a cast to xml')
          callee(cast.implementation)
          return visit(node.operand)
        }
        if (node.operation !== 'text') lenient()
        return visit(node.operand)
      default:
        return fail(node.kind)
    }
    for (const child of childrenOf(node)) visit(child)
  }
  visit(root)
  const found = nonStrict as boolean | null
  return {
    routines,
    conversions,
    nonStrict: untold !== null && found !== true ? null : found,
    uses,
    untold,
    readsSession,
  }
}

// pg_type.typinput and typoutput of a type, which a CoerceViaIO to it and from it calls, as the
// catalog facts the bound tree names hold them: a composite type's captured row, a range's or a
// multirange's, the builtin catalog's, and for an anonymous record the row of record; null where
// none of them gives the function.
export function typeIo(type: string): {
  readonly input: string | null
  readonly output: string | null
} {
  const composite = compositeProfile(type)
  if (composite) {
    const definition = composite.graph.definitions.find(
      (item) => item.identity === composite.identity,
    )
    return { input: definition?.input ?? null, output: definition?.output ?? null }
  }
  const io = builtinTypeIO(anonymousRecordProfile(type) ? 'pg_catalog.record' : type)
  return {
    input: rangeTypeInput(type) ?? io?.input ?? null,
    output: rangeTypeOutput(type) ?? io?.output ?? null,
  }
}

// The bound conversions to text that are a CoerceViaIO calling the operand type's output
// function.
export const textOutputs: ReadonlySet<string> = new Set([
  'io-to-text',
  'uuid-to-text',
  'bit-to-text',
  'mac-to-text',
  'clock-to-text',
  'composite-to-text',
  'array-to-text',
  'refcursor-text-coercion',
])

// The type a bound operand has as the parser built it: a cast the parser did not build is seen
// through.
function operandType(node: IrNode): string | null {
  if (node.kind === 'call' && node.parsed?.form === 'none') return operandType(node.operands[0]!)
  switch (node.kind) {
    case 'certain':
      return 'untyped' in node && node.untyped ? 'pg_catalog.unknown' : node.expression.type
    case 'call':
      return node.call.type
    case 'eval-scalar':
      return operandType(node.expression)
    default:
      return 'type' in node ? (node.type as string) : null
  }
}

function childrenOf(node: IrNode): readonly (IrNode | null)[] {
  switch (node.kind) {
    case 'eval-test':
    case 'null-test':
    case 'composite-field':
    case 'domain-cast':
      return [node.operand]
    case 'coalesce':
    case 'minmax':
    case 'array-constructor':
    case 'composite-constructor':
    case 'xml-constructor':
      return node.operands
    case 'row-compare':
      return node.pairs.flatMap((pair) => pair.operands)
    case 'array-subscript':
      return [...node.upper, ...node.lower, node.operand]
    default:
      return []
  }
}
