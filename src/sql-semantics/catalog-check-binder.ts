import { isTextFormatCallable } from './text-format-callables.js'
import { PG18_TYPE_NAMES } from '../postgres/builtins/type-names.generated.js'
import { PG18_BTREE_IN_RANGE } from '../postgres/builtins/btree-in-range.generated.js'
import {
  parsedLiteral,
  parsedLiterals,
  templateFields,
  withoutParseFacts,
} from './parsed-literals.js'
import {
  catalogArrayType,
  catalogBaseScalarType,
  catalogEnumDefinition,
  catalogMultirangeType,
  catalogRangeDefinitions,
  catalogRangeType,
  catalogTypeNames,
  compositeDomainBaseType,
} from './catalog-types.js'
import type { RoutineResolver } from './sql-function-bodies.js'
import { isJsonPopulateCallable } from './json-populate-callables.js'
import { isCollationMetadataCallable } from './metadata-callables.js'
import { isTextConcatCallable } from './text-concat-callables.js'
import { validAclitemConstantKnowledge } from '../catalog/aclitem-constant-storage.js'
import { isNullCountCallable } from './null-count-callables.js'
import { isNullableQuote, isGenericLiteralQuote } from './literal-quote-callables.js'
import { validJsonpathConstantStorage } from '../catalog/jsonpath-constant-storage.js'
import type { TsqueryConstantStorage } from '../catalog/tsquery-constant-storage.js'
import { validTsqueryConstantStorage } from '../catalog/tsquery-constant-storage.js'
import { validStoredTsvectorValue } from '../catalog/tsvector-constant-storage.js'
import { validTextLikeConstantStorage } from '../catalog/text-like-constant-storage.js'
import { validSystemConstantStorage } from '../catalog/system-constant-storage.js'
import { validSnapshotConstantStorage } from '../catalog/snapshot-constant-storage.js'
import {
  isGeometryConstantType,
  validGeometryConstantStorage,
} from '../catalog/geometry-constant-storage.js'
import { restoreStoredTsqueryConstants } from './tsquery-constant-sites.js'
import type { ArrayConstantStorage } from '../catalog/array-constant-storage.js'
import { restoreStoredArrayConstants } from './array-constant-sites.js'
import type { TsvectorConstantStorage } from '../catalog/tsvector-constant-storage.js'
import { restoreStoredTsvectorConstants } from './tsvector-constant-sites.js'
import { isMoneyNumericConversion } from './money-callables.js'
import {
  isTemporalContextCast,
  isTemporalTimestampFormatting,
  isTemporalTemplateParsing,
} from './temporal-casts.js'
import {
  rangeSubtypeCarrierIdentity,
  rangeSubtypeIsDomain,
  rangeContainerKind,
  rangeTypeProfile,
  multirangeTypeProfile,
  rangeTypeOutput,
  rangeTypeInput,
  type RangeProfile,
} from './range-profiles.js'
import {
  catalogCompositeType,
  compositeProfile,
  compositeFieldType,
  compositePhysicalType,
  compositeAncestorMapping,
  compositeRowCoercion,
  compositeStructuralMapping,
} from './composite-profiles.js'
import {
  anonymousRecordType,
  anonymousRecordProfile,
  genericRecordType,
  anonymousComparisonContext,
  commonAnonymousRecordType,
  canRelabelAnonymousRecords,
  type AnonymousRecordField,
} from './anonymous-records.js'
import type { CompositeTypeGraph } from '../catalog/types.js'
import { alignStoredXmlConstants, restoreStoredXmlNames } from './xml-constant-sites.js'
import { alignStoredDomainCoercions } from './stored-coercions.js'
import {
  alignStoredRowCoercions,
  alignStoredRowConstructors,
  alignStoredRowScalars,
  type RowCoercionSites,
  type RowConstructorBindings,
} from './row-coercion-sites.js'
import {
  alignStoredArrayConstructors,
  type ArrayConstructorBindings,
} from './array-constructor-sites.js'
import {
  rangeConstructorImplementation,
  rangeCallTypeKey,
  resolveRangeCall,
} from './range-callables.js'
import { parseIfSql, parseSync } from '../sql-parser.js'
import type {
  ColumnInfo,
  DomainInfo,
  RangeTypeInfo,
  RangeCallInfo,
  EnumInfo,
  StoredDomainCoercionContext,
  StoredRowCoercionContext,
} from '../catalog/types.js'
import { PG18_BUILTIN_GROUPS } from '../postgres/builtins/groups.generated.js'
import {
  builtinCallable,
  builtinCast,
  builtinMetadata,
  builtinTypeResolution,
  builtinBtreeComparisons,
  builtinCallables,
  builtinBtreeInRange,
  builtinTypeIO,
  builtinTypeComparison,
} from '../postgres/builtins/inventory.js'
import { builtinDefaultArguments } from '../postgres/builtins/default-arguments.js'
import { figureColumnName } from '../query/column-names.js'
import type { BuiltinCallable } from '../postgres/builtins/taxonomy.js'
import type {
  Aggregation,
  CastForm,
  CollationFact,
  EvalExpression,
  InputForm,
  FunctionRows,
  ModifierFacts,
  OmittedNode,
  RowSet,
  RowSource,
} from './eval-expressions.js'
import type { EvalBoolExpression, Wait } from './check-expressions.js'
import { validTemporalConstantStorage } from '../catalog/temporal-constant-storage.js'
import { validBinaryConstantStorage } from '../catalog/binary-constant-storage.js'
import { validAddressBitConstantStorage } from '../catalog/address-bit-constant-storage.js'
import {
  combineCollations,
  defaultCollation,
  isRegexArrayCallable,
  raisesOnCollationConflict,
  raisesOnNondeterministicCollation,
  supportsBoundTextCallableCollation,
  isCtypeCallable,
  isTextOrderingCallable,
  type BoundCollation,
} from './collation.js'
import {
  enumType,
  capturedEnumSupport,
  catalogScalarType,
  arrayType,
  isCatalogVectorType,
  isArrayLikeType,
  arrayLikeElementType,
  type CatalogVectorType,
  domainElementType,
  domainElementDefinition,
  arrayElementBaseType,
  type ArrayType,
  type ArrayElementType,
  isOidType,
  isOidAliasType,
  isSnapshotType,
  isRangeType,
  isMultirangeType,
  type MultirangeType,
  isBinaryTextRelabel,
  isBinaryBitRelabel,
  type ScalarType,
  type SqlExpression,
} from './expressions.js'

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null
const strings = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null
  const names = value.map((entry) => fields(fields(entry)?.['String'])?.['sval'])
  return names.every((name): name is string => typeof name === 'string') ? names : null
}

export type CheckColumn = Pick<ColumnInfo, 'name' | 'typeName' | 'collationIsC' | 'isRowType'> &
  Partial<
    Pick<
      ColumnInfo,
      'typeOid' | 'typeMod' | 'collationDeterministic' | 'collationIsDefault' | 'collationOid'
    >
  > & {
    // A parameter of the statement, whose type the server resolved and which it binds before it
    // plans or runs anything.
    readonly parameter?: true
  }

export type RowFieldBinding =
  | { kind: 'field'; name: string }
  | { kind: 'function'; names: readonly string[] }
  | { kind: 'cast'; typeName: unknown }
  | { kind: 'expression'; expression: EvalBoolExpression; inputs: readonly string[] }
  | { kind: 'scalar'; expression: unknown }
  | { kind: 'call'; expression: unknown; args: readonly unknown[] }
  | { kind: 'coercion'; typeNames: readonly unknown[] }

function rangeSubtypeIdentity(profile: RangeProfile): ScalarType {
  if (
    profile.subtype === profile.elementType ||
    (rangeContainerKind(profile.elementType) && !rangeSubtypeIsDomain(profile))
  )
    return profile.elementType
  const names = catalogTypeNames(profile.subtype)
  if (
    profile.subtypeEnum &&
    names?.length === 2 &&
    names[0] === profile.subtypeEnum.schema &&
    names[1] === profile.subtypeEnum.name
  )
    return profile.elementType
  return names?.length === 2
    ? domainElementType({ schema: names[0]!, name: names[1]! }, profile.elementType)
    : profile.elementType
}

const callables = PG18_BUILTIN_GROUPS.flatMap(({ inventory }) =>
  Object.entries(inventory)
    .filter(([, item]) => !item.returnsSet)
    .map(([signature, item]) => ({ signature, item })),
)
// A pool's callables under their names, each name's in the pool's order.
const poolNames = new WeakMap<typeof callables, ReadonlyMap<string, typeof callables>>()
const callablesNamed = (pool: typeof callables, name: string): typeof callables => {
  let names = poolNames.get(pool)
  if (!names) {
    const built = new Map<string, typeof callables>()
    for (const entry of pool) {
      const named = built.get(entry.item.name)
      if (named) named.push(entry)
      else built.set(entry.item.name, [entry])
    }
    poolNames.set(pool, built)
    names = built
  }
  return names.get(name) ?? []
}
// The input function a cast through text to an array type calls, as the cast from one calls
// array_out: array_in, which reads the element type from the array type it is given.
const arrayInput = callables.find(
  ({ item }) =>
    item.kind === 'function' &&
    item.schema === 'pg_catalog' &&
    item.name === 'array_in' &&
    item.args.join(',') === 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4' &&
    item.result === 'pg_catalog.anyarray',
)?.signature
// Set-returning functions, selected among themselves only where a query's rows come from one.
const setReturningCallables = PG18_BUILTIN_GROUPS.flatMap(({ inventory }) =>
  Object.entries(inventory)
    .filter(([, item]) => item.returnsSet)
    .map(([signature, item]) => ({ signature, item })),
)

// The equalities whose hashing PostgreSQL decides from the compared type rather than the
// operator's catalog row (hash_ok_operator): ARRAY_EQ_OP, RECORD_EQ_OP, RANGE_EQ_OP and
// MULTIRANGE_EQ_OP.
const typeHashedEqualities = new Set([
  'operator:["pg_catalog","="](pg_catalog.anyarray,pg_catalog.anyarray)',
  'operator:["pg_catalog","="](pg_catalog.record,pg_catalog.record)',
  'operator:["pg_catalog","="](pg_catalog.anyrange,pg_catalog.anyrange)',
  'operator:["pg_catalog","="](pg_catalog.anymultirange,pg_catalog.anymultirange)',
])

// Whether an uncorrelated ANY over this comparison may be run as a hashed subplan: only a single
// operator that hashes and is strict qualifies (testexpr_is_hashable).
const anyHashing = (comparison: EvalExpression): 'plan' | 'unmodelled' | undefined => {
  // testexpr_is_hashable: an AND of comparisons hashes where each of them does.
  if (comparison.kind === 'boolean-logic' && comparison.operation === 'and') {
    const each = comparison.operands.map(anyHashing)
    return each.includes(undefined)
      ? undefined
      : each.includes('unmodelled')
        ? 'unmodelled'
        : 'plan'
  }
  if (comparison.kind !== 'call' || comparison.call.kind !== 'operator') return 'unmodelled'
  if (typeHashedEqualities.has(comparison.call.signature)) return 'unmodelled'
  const operator = builtinMetadata(comparison.call.signature)
  return operator.kind === 'operator' && operator.canHash && operator.strict ? 'plan' : undefined
}

type Literal = {
  kind: 'string' | 'integer' | 'null'
  value: string | null
  tsvectorStored?: boolean
  tsqueryStored?: boolean
  tsqueryStorage?: TsqueryConstantStorage
  tsvectorStorage?: TsvectorConstantStorage
  arrayConstantStorage?: readonly ArrayConstantStorage[]
  tsvectorContainerStorage?: readonly TsvectorConstantStorage[]
  tsqueryContainerStorage?: readonly TsqueryConstantStorage[]
  moneyUnits?: string
  xmlOrigin?: 'source' | 'stored'
  xmlStorage?: string
  xmlContainerStorage?: string
}
type Bound = {
  type: ScalarType | null
  value: EvalExpression | null
  literal?: Literal
  collation?: BoundCollation
  enum?: EnumInfo
  enumDomain?: number
  nominalDomain?: string
  unknownField?: true
  // A row's field of type unknown read by a cast to a string type, which is of that type to the
  // parser.
  unknownSource?: true
  // Parse nodes above a literal not yet given a type, which its value carries once it has one.
  pendingOmitted?: readonly OmittedNode[]
}

function storedCollation(value: unknown): BoundCollation | null | undefined {
  if (value === null || value === undefined) return null
  const identity = fields(value)
  if (
    !identity ||
    typeof identity['schema'] !== 'string' ||
    typeof identity['name'] !== 'string' ||
    typeof identity['deterministic'] !== 'boolean'
  )
    return undefined
  return identity['schema'] === 'pg_catalog' && identity['name'] === 'default'
    ? defaultCollation
    : identity['schema'] === 'pg_catalog' && identity['name'] === 'C'
      ? { kind: 'C', identity: 'C' }
      : {
          kind: identity['deterministic'] ? 'deterministic' : 'other',
          identity: JSON.stringify([identity['schema'], identity['name']]),
          ...(identity['deterministic'] ? {} : { nondeterministic: true as const }),
        }
}

const nominalScalarType = (arg: Bound): ScalarType | null => {
  const type = boundType(arg)
  if (!arg.nominalDomain || !type) return type
  const [schema, name] = JSON.parse(arg.nominalDomain) as [string, string]
  return domainElementType(
    { schema, name },
    arrayElementBaseType(type) as Exclude<ScalarType, `domain:${string}`>,
  )
}

const implicitTypeCast = (source: string, target: string): boolean => {
  if (source === target) return true
  if (isArrayLikeType(source) && target.startsWith('array:'))
    return implicitTypeCast(arrayLikeElementType(source)!, target.slice(6))
  const from = arrayElementBaseType(source),
    to = arrayElementBaseType(target)
  return (
    from === to ||
    compositeRowCoercion(from, to, 'i') !== null ||
    builtinCast(from, to)?.context === 'i'
  )
}

const commonNominalDomain = (args: readonly Bound[]): string | undefined => {
  const domain = args[0]?.nominalDomain
  return domain !== undefined && args.every((arg) => arg.nominalDomain === domain)
    ? domain
    : undefined
}
const commonEnumDomain = (args: readonly Bound[]): number | undefined => {
  const domain = args[0]?.enumDomain
  return domain !== undefined && args.every((arg) => arg.enumDomain === domain) ? domain : undefined
}
const unboundBinding: Bound = { type: null, value: null }
// Stable builtins that read only a declarable setting or a fixed table, so an unbound call is an
// implementation gap rather than a fact only the database holds.
const settingOnlyStableNames: ReadonlySet<string> = new Set([
  'to_number',
  'getdatabaseencoding',
  'pg_client_encoding',
  'pg_char_to_encoding',
  'pg_encoding_to_char',
  // Only the encoding-counting overload is stable.
  'length',
])
// What left the current lowering unbound: a missing or inconsistent database fact, or anything else,
// and the values of the session it reads that the database has.
let unboundObstacles: { context: boolean; other: boolean; waits: Wait[] } = {
  context: false,
  other: false,
  waits: [],
}
// Whether a nested binding of the node being bound came back unbound, so that an unbound result of
// the node only passes that obstacle on.
let unboundChild = false
// The longest value a type modifier of a length names: MaxAttrSize, ten megabytes, in characters
// for varchar and bpchar and in bits for bit and varbit.
const lengthModifierLimit = 10 * 1024 * 1024
const bitModifierLimit = lengthModifierLimit * 8
// An error the server raises while it parses, before it computes anything.
type ParseFailure = { readonly state: string; readonly message: string }
// The parse failures met while binding the current tree, each keyed by the type modifiers of the
// cast whose target's modifier input raises it.
let parseFailures = new Map<unknown, ParseFailure>()
// Whether the tree being bound is part of one whose literals' order is read.
let literalsOrdered = false
// The text typenameTypeMod hands a type's modifier input for a type modifier: an integer as
// written in decimal, a decimal or string constant as written, or a bare identifier; null for
// anything else, which it refuses.
const modifierText = (modifier: unknown): string | null => {
  const record = fields(modifier),
    constant = fields(record?.['A_Const'])
  if (constant) {
    const integer = fields(constant['ival'])
    if (integer) return String(integer['ival'] ?? 0)
    const decimal = fields(constant['fval'])
    if (decimal) return String(decimal['fval'] ?? '')
    const text = fields(constant['sval'])
    return text ? String(text['sval'] ?? '') : null
  }
  const reference = fields(record?.['ColumnRef'])?.['fields']
  const name = Array.isArray(reference) && reference.length === 1 ? fields(reference[0]) : null
  const identifier = fields(name?.['String'])
  return identifier ? String(identifier['sval'] ?? '') : null
}
// pg_strtoint32 over a modifier's text, as ArrayGetIntegerTypmods reads each: the integer, or the
// error it raises. Null for text with a byte beyond ASCII, which isspace classifies by the
// server's locale.
function modifierInteger(text: string): number | ParseFailure | null {
  if ([...text].some((char) => char.charCodeAt(0) > 0x7f)) return null
  const outOfRange: ParseFailure = {
    state: '22003',
    message: `value "${text}" is out of range for type integer`,
  }
  const invalid: ParseFailure = {
    state: '22P02',
    message: `invalid input syntax for type integer: "${text}"`,
  }
  const digit = (at: number, base: number): number => {
    const char = text[at]
    if (char === undefined) return -1
    const value = '0123456789abcdef'.indexOf(char.toLowerCase())
    return value >= 0 && value < base ? value : -1
  }
  const signed = (magnitude: number, negative: boolean): number | ParseFailure =>
    negative
      ? magnitude > 2147483648
        ? outOfRange
        : magnitude === 0
          ? 0
          : -magnitude
      : magnitude > 2147483647
        ? outOfRange
        : magnitude
  // The common form, decimal digits after an optional minus, is read first: it runs out of range
  // before it looks at what follows the digits.
  let at = 0,
    negative = false,
    magnitude = 0
  if (text[at] === '-') {
    at++
    negative = true
  }
  if (digit(at, 10) >= 0) {
    magnitude = digit(at++, 10)
    for (; digit(at, 10) >= 0; at++) {
      if (magnitude > 214748364) return outOfRange
      magnitude = magnitude * 10 + digit(at, 10)
    }
    if (at === text.length) return signed(magnitude, negative)
  }
  const space = (char: string | undefined) =>
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\v' ||
    char === '\f' ||
    char === '\r'
  at = 0
  magnitude = 0
  while (space(text[at])) at++
  if (text[at] === '-') {
    at++
    negative = true
  } else if (text[at] === '+') at++
  const prefix = text[at] === '0' ? text[at + 1]?.toLowerCase() : undefined
  const base = prefix === 'x' ? 16 : prefix === 'o' ? 8 : prefix === 'b' ? 2 : 10
  if (base !== 10) at += 2
  const first = at
  for (;;) {
    const value = digit(at, base)
    if (value >= 0) {
      if (magnitude > Math.floor(2147483648 / base)) return outOfRange
      magnitude = magnitude * base + value
      at++
    } else if (text[at] === '_') {
      // An underscore stands between digits.
      if (base === 10 && at === first) return invalid
      at++
      if (digit(at, base) < 0) return invalid
    } else break
  }
  if (at === first) return invalid
  while (space(text[at])) at++
  return at === text.length ? signed(magnitude, negative) : invalid
}
// pg_strtoint64 over a decimal constant's text: the integer, or null where it fails, out of range
// or not an integer. Its fast path, decimal digits after an optional minus, runs out of range
// before it looks past the digits.
function strtoint64(text: string): bigint | null {
  const limit = 9223372036854775808n
  const signed = (magnitude: bigint, negative: boolean): bigint | null =>
    negative ? -magnitude : magnitude < limit ? magnitude : null
  const digit = (at: number, base: number): number => {
    const char = text[at]
    if (char === undefined) return -1
    const value = '0123456789abcdef'.indexOf(char.toLowerCase())
    return value >= 0 && value < base ? value : -1
  }
  let at = 0,
    negative = false,
    magnitude = 0n
  if (text[at] === '-') {
    at++
    negative = true
  }
  if (digit(at, 10) >= 0) {
    magnitude = BigInt(digit(at++, 10))
    for (; digit(at, 10) >= 0; at++) {
      if (magnitude > limit / 10n) return null
      magnitude = magnitude * 10n + BigInt(digit(at, 10))
    }
    if (at === text.length) return magnitude > limit ? null : signed(magnitude, negative)
  }
  const space = (char: string | undefined) =>
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\v' ||
    char === '\f' ||
    char === '\r'
  at = 0
  magnitude = 0n
  while (space(text[at])) at++
  if (text[at] === '-') {
    at++
    negative = true
  } else if (text[at] === '+') at++
  const prefix = text[at] === '0' ? text[at + 1]?.toLowerCase() : undefined
  const base = prefix === 'x' ? 16 : prefix === 'o' ? 8 : prefix === 'b' ? 2 : 10
  if (base !== 10) at += 2
  const first = at
  for (;;) {
    const value = digit(at, base)
    if (value >= 0) {
      if (magnitude > limit / BigInt(base)) return null
      magnitude = magnitude * BigInt(base) + BigInt(value)
      at++
    } else if (text[at] === '_') {
      // An underscore stands between digits.
      if (base === 10 && at === first) return null
      at++
      if (digit(at, base) < 0) return null
    } else break
  }
  if (at === first) return null
  while (space(text[at])) at++
  if (at !== text.length || magnitude > limit) return null
  return signed(magnitude, negative)
}
// The integers a cast's type modifiers spell as the modifier input reads them, null where one
// fails to read or is no constant or identifier.
const modifierIntegers = (modifiers: readonly unknown[]): number[] | null => {
  const values = modifiers.map((modifier) => {
    const text = modifierText(modifier)
    return text === null ? null : modifierInteger(text)
  })
  return values.every((value): value is number => typeof value === 'number') ? values : null
}
// What anybit_typmodin and anychar_typmodin raise for integer modifiers: one is taken, of at least
// one and at most the limit.
const lengthModifierFailure = (
  values: readonly number[],
  typename: string,
  limit: number,
): ParseFailure | null =>
  values.length !== 1
    ? { state: '22023', message: 'invalid type modifier' }
    : values[0]! < 1
      ? { state: '22023', message: `length for type ${typename} must be at least 1` }
      : values[0]! > limit
        ? { state: '22023', message: `length for type ${typename} cannot exceed ${limit}` }
        : null
// What numerictypmodin raises: a precision, and a scale or none, within NUMERIC's bounds.
const numericModifierFailure = (values: readonly number[]): ParseFailure | null => {
  if (values.length > 2) return { state: '22023', message: 'invalid NUMERIC type modifier' }
  const precision = values[0]!,
    scale = values[1] ?? 0
  if (precision < 1 || precision > 1000)
    return {
      state: '22023',
      message: `NUMERIC precision ${precision} must be between 1 and 1000`,
    }
  if (scale < -1000 || scale > 1000)
    return { state: '22023', message: `NUMERIC scale ${scale} must be between -1000 and 1000` }
  return null
}
// What anytime_typmodin and anytimestamp_typmodin raise: one precision, not negative; a greater
// one than six is only warned of.
const precisionModifierFailure = (values: readonly number[], type: string): ParseFailure | null => {
  if (values.length !== 1) return { state: '22023', message: 'invalid type modifier' }
  if (values[0]! >= 0) return null
  const name = ['pg_catalog."time"', 'pg_catalog.timetz'].includes(type) ? 'TIME' : 'TIMESTAMP',
    zone = ['pg_catalog.timetz', 'pg_catalog.timestamptz'].includes(type) ? ' WITH TIME ZONE' : ''
  return { state: '22023', message: `${name}(${values[0]})${zone} precision must not be negative` }
}
// The fields an interval type modifier may restrict the value to, as intervaltypmodin lists them:
// each a mask of INTERVAL_MASK bits, YEAR 4, MONTH 2, DAY 8, HOUR 1024, MINUTE 2048 and SECOND
// 4096, with INTERVAL_FULL_RANGE 32767 for all of them.
const intervalFieldMasks: ReadonlySet<number> = new Set([
  4, 2, 8, 1024, 2048, 4096, 6, 1032, 3080, 7176, 3072, 7168, 6144, 32767,
])
// What intervaltypmodin raises: the fields, and a precision or none, not negative; a greater one
// than six is only warned of.
const intervalModifierFailure = (values: readonly number[]): ParseFailure | null => {
  if (!intervalFieldMasks.has(values[0]!) || values.length > 2)
    return { state: '22023', message: 'invalid INTERVAL type modifier' }
  if (values.length === 2 && values[1]! < 0)
    return { state: '22023', message: `INTERVAL(${values[1]}) precision must not be negative` }
  return null
}
// What a type's modifier input, as pg_type names it, raises for the integers it reads; undefined
// for one not ported here.
const modifierInputFailure = (
  input: string,
  values: readonly number[],
): ParseFailure | null | undefined => {
  const callable = builtinCallable(input)
  if (callable?.kind !== 'function' || callable.schema !== 'pg_catalog') return undefined
  switch (callable.name) {
    case 'bpchartypmodin':
      return lengthModifierFailure(values, 'char', lengthModifierLimit)
    case 'varchartypmodin':
      return lengthModifierFailure(values, 'varchar', lengthModifierLimit)
    case 'bittypmodin':
      return lengthModifierFailure(values, 'bit', bitModifierLimit)
    case 'varbittypmodin':
      return lengthModifierFailure(values, 'varbit', bitModifierLimit)
    case 'numerictypmodin':
      return numericModifierFailure(values)
    case 'timetypmodin':
      return precisionModifierFailure(values, 'pg_catalog."time"')
    case 'timetztypmodin':
      return precisionModifierFailure(values, 'pg_catalog.timetz')
    case 'timestamptypmodin':
      return precisionModifierFailure(values, 'pg_catalog."timestamp"')
    case 'timestamptztypmodin':
      return precisionModifierFailure(values, 'pg_catalog.timestamptz')
    case 'intervaltypmodin':
      return intervalModifierFailure(values)
  }
  return undefined
}
// What typenameTypeMod raises for a type name's modifiers, given the modifier input of the type it
// names (null for none): null where they are taken, undefined where this does not tell. The type
// must take modifiers, each must be a constant or a bare identifier, and the modifier input reads
// each as an integer, in order, before it checks them.
function typeModifierFailure(
  typeName: Fields,
  input: string | null,
): ParseFailure | null | undefined {
  const modifiers = typeName['typmods']
  if (!Array.isArray(modifiers) || modifiers.length === 0) return null
  if (input === null) {
    const names = strings(typeName['__pgsid_written_names'] ?? typeName['names'])
    if (names === null) return undefined
    const bounds = typeName['arrayBounds']
    // TypeNameToString: the names as written, and brackets once for any array bounds.
    const written = names.join('.') + (Array.isArray(bounds) && bounds.length ? '[]' : '')
    return { state: '42601', message: `type modifier is not allowed for type "${written}"` }
  }
  const texts = modifiers.map(modifierText)
  if (texts.includes(null))
    return { state: '42601', message: 'type modifiers must be simple constants or identifiers' }
  const values: number[] = []
  for (const text of texts) {
    const value = modifierInteger(text!)
    if (value === null) return undefined
    if (typeof value !== 'number') return value
    values.push(value)
  }
  return modifierInputFailure(input, values)
}

// The builtins that read a name of the session, by the read each is: the functions
// ExecEvalSQLValueFunction calls for CURRENT_USER, SESSION_USER, CURRENT_CATALOG and
// CURRENT_SCHEMA, and system_user, the identity the session authenticated as.
const sessionNameFunctions: ReadonlyMap<
  string,
  Extract<Wait, { kind: 'session-read' }>['operation']
> = new Map(
  (
    [
      ['current_user', 'current_user'],
      ['session_user', 'session_user'],
      ['current_database', 'current_catalog'],
      ['current_schema', 'current_schema'],
      ['system_user', 'system_user'],
    ] as const
  ).map(([name, operation]) => {
    const identity = `function:${JSON.stringify(['pg_catalog', name])}()`
    if (builtinCallable(identity) === null) throw new Error(`No builtin ${identity}.`)
    return [identity, operation]
  }),
)

// The current user's name where the role a body runs as is known: GetUserNameFromId of the
// running role, computed where the node runs, never while planning.
const runningUserName = (): Bound | null =>
  runningUser === null
    ? null
    : {
        type: 'pg_catalog.name',
        value: {
          kind: 'certain',
          expression: { kind: 'name', type: 'pg_catalog.name', value: runningUser },
          executed: true,
        },
      }

// current_schema where the search path a body runs under and the role it runs as are known: the
// first schema the path keeps, or NULL for none, computed where the node runs.
const runningSchemaName = (): Bound | null =>
  runningSchema === null
    ? null
    : {
        type: 'pg_catalog.name',
        value: {
          kind: 'certain',
          expression: { kind: 'name', type: 'pg_catalog.name', value: runningSchema.name },
          executed: true,
        },
      }

const unbound = (): Bound => {
  if (!unboundChild) unboundObstacles.other = true
  return unboundBinding
}
// The session values an unbound lowering read, kept with the result left to the database.
const waitsOf = ({ waits }: typeof unboundObstacles): { waits?: readonly Wait[] } =>
  waits.length > 0 ? { waits } : {}
const unboundContext = (wait?: Wait): Bound => {
  unboundObstacles.context = true
  if (wait !== undefined) unboundObstacles.waits.push(wait)
  return unboundBinding
}
// Set while classifying an unbound expression: text callables then bind under any collation, so a
// binding that succeeds shows the collation provider's behavior was the only obstacle.
let assumeCollationProvider = false
// Whether the assumption reached anything but a strict scalar call, which cannot be evaluated row by
// row and so keeps the whole expression waiting on the provider.
let collationAssumedBeyondStrictCalls = false
// Set while the caller asks for the parse facts evaluation does not read.
let parseFacts = false
// The deployment's routines a call may name, while parse facts are asked for.
let parseRoutines: RoutineResolver | undefined
// The role a SQL function body runs as where the catalog names it, as fmgr_security_definer runs a
// SECURITY DEFINER function as its owner; null for the session's current user.
let runningUser: string | null = null
// What current_schema gives where a SQL function body runs, where its search path and role tell
// it; null for the session's.
let runningSchema: { readonly name: string | null } | null = null

// The collation a type gives its values (typcollation), where that is known. An array type has its
// element's; ranges, multiranges, enums and composites have none. A domain may declare its own.
export const typeCollation = (type: string | null): CollationFact | null => {
  if (type === null || type.startsWith('domain:')) return null
  if (type.startsWith('array:')) return typeCollation(type.slice(6))
  if (
    type.startsWith('enum:') ||
    compositeProfile(type) ||
    anonymousRecordProfile(type) ||
    isRangeType(type) ||
    isMultirangeType(type)
  )
    return { form: 'none' }
  const collation = builtinTypeComparison(type)?.collation
  if (collation === undefined) return null
  if (collation === null) return { form: 'none' }
  // The catalog names it as quote_ident writes the schema and the name.
  const parts = /^("(?:[^"]|"")*"|[^."]+)\.("(?:[^"]|"")*"|[^."]+)$/u.exec(collation)
  return parts
    ? {
        form: 'named',
        names: [parts[1]!, parts[2]!].map((part) =>
          part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part,
        ),
      }
    : null
}
const typeCollatable = (type: string | null): boolean | null => {
  const collation = typeCollation(type)
  return collation === null ? null : collation.form !== 'none'
}

// The collation PostgreSQL assigns to a node of the type, given the one this binder derived for
// it; null where either is not known.
const collationFact = (
  type: string | null,
  collation: BoundCollation | undefined,
): CollationFact | null => {
  const collatable = typeCollatable(type)
  if (collatable === null) return null
  if (!collatable) return { form: 'none' }
  return collation ? identityFact(collation.identity) : null
}

// A collation by the identity this binder gives it: the C and default collations are pg_catalog's,
// as the binder resolves them, and a conflict leaves none.
const identityFact = (identity: string | number): CollationFact | null => {
  if (identity === 'conflict') return { form: 'none' }
  if (typeof identity === 'number') return { form: 'oid', oid: identity }
  if (identity === 'C' || identity === 'default')
    return { form: 'named', names: ['pg_catalog', identity] }
  if (identity.startsWith('column:')) return { form: 'column', column: identity.slice(7) }
  let names: unknown
  try {
    names = JSON.parse(
      identity.startsWith('explicit:') ? identity.slice('explicit:'.length) : identity,
    )
  } catch (error) {
    // A collation the catalog names in a form other than its name parts.
    if (error instanceof SyntaxError) return null
    throw error
  }
  return Array.isArray(names) &&
    names.length > 0 &&
    names.every((name): name is string => typeof name === 'string')
    ? { form: 'named', names }
    : null
}

// Whether the parser computes a cast through text itself, as it does for an untyped literal, or
// leaves it to run.
const inputForm = (operand: Bound): InputForm =>
  operand.type === null && operand.literal ? 'constant' : 'coerce-via-io'
// The input form of a cast through text, where parse facts are asked for.
const ioFacts = (operand: Bound): { parsed?: InputForm } =>
  parseFacts ? { parsed: inputForm(operand) } : {}

// The facts of a cast through text to an array type, where parse facts are asked for.
const arrayIoFacts = (operand: Bound): { parsed?: InputForm; parsedInput?: string } =>
  parseFacts
    ? {
        parsed: inputForm(operand),
        ...(arrayInput === undefined ? {} : { parsedInput: arrayInput }),
      }
    : {}
// A cast through text reads a string operand as it is: the bound tree's conversion of it to text
// is no node of the parser's.
const ioInput = (operand: Bound, text: EvalExpression): EvalExpression =>
  parseFacts &&
  text.kind === 'call' &&
  text.call.kind === 'cast' &&
  text.call.signature === null &&
  text.operands[0] === operand.value
    ? { ...text, parsed: { form: 'none' } }
    : text

// The bound value with a node of the parse tree above it that evaluation does not read; a literal
// not yet given a type has no value to carry it.
const withOmitted = (bound: Bound, node: OmittedNode): Bound =>
  bound.value
    ? { ...bound, value: { ...bound.value, omitted: [...(bound.value.omitted ?? []), node] } }
    : bound

// The bound value under a CollateExpr of the collation, which the CollateExpr gives it; a literal
// not yet given a type carries the node until it has a value.
const underCollate = (inner: Bound, collation: BoundCollation): Bound => {
  const fact = parseFacts ? identityFact(collation.identity) : null
  // The parser rejects COLLATE on a type without collations, which this binder does not.
  const omitted: OmittedNode | null =
    fact === null
      ? null
      : typeCollatable(inner.type) === false
        ? { form: 'unknown' }
        : { form: 'collate', collation: fact }
  if (omitted && !inner.value && inner.literal)
    return {
      ...inner,
      pendingOmitted: [...(inner.pendingOmitted ?? []), omitted],
      collation,
    }
  return { ...(omitted ? withOmitted(inner, omitted) : inner), collation }
}

// A column's type modifier and collation, recorded on its input where the catalog gives the
// modifier. A column of a domain type also records the domain: its Var has the domain's type, and
// the input has the base type. A parameter records that it is one, since the parser's node for it
// is a Param.
const columnFacts = (
  column: CheckColumn,
  type: ScalarType,
  domain: DomainInfo | undefined,
  collation: BoundCollation | undefined,
): { facts?: ModifierFacts; nominalType?: string; parameter?: true } => {
  if (!parseFacts) return {}
  const nominal = {
    ...(domain && !type.startsWith('domain:')
      ? {
          nominalType: domainElementType(domain, type as Exclude<ScalarType, `domain:${string}`>),
        }
      : {}),
    ...(column.parameter ? { parameter: true as const } : {}),
  }
  if (column.typeMod === undefined) return nominal
  const fact = collationFact(type, collation)
  return fact ? { facts: { typmod: column.typeMod ?? -1, collation: fact }, ...nominal } : nominal
}

// A function or operator call as written has no type modifier, and the collation of its collatable
// arguments where it has any, otherwise its type's.
const callFacts = (
  type: ScalarType,
  collation: BoundCollation | undefined,
): { facts?: ModifierFacts } => {
  const fact = collation ? collationFact(type, collation) : typeCollation(type)
  return fact ? { facts: { typmod: -1, collation: fact } } : {}
}

// exprTypmod of a bound node, where the node and its facts establish it: that of the topmost
// node the bound tree leaves out above it, if any.
export const parsedTypmod = (value: EvalExpression): number | null =>
  (value.omitted ?? []).reduce<number | null>(
    (typmod, node) =>
      node.form === 'unknown'
        ? null
        : node.form === 'relabel'
          ? node.typmod
          : node.form === 'domain'
            ? -1
            : typmod,
    nodeTypmod(value),
  )
const nodeTypmod = (value: EvalExpression): number | null => {
  switch (value.kind) {
    case 'input':
      return value.facts?.typmod ?? null
    // A literal the parser converts is a Const with no modifier, but for an interval.
    case 'certain':
    case 'array-text-literal':
    case 'composite-null':
      return -1
    case 'interval-literal':
      return value.modifier
    case 'io-to-text':
    case 'text-to-integer':
    case 'text-to-numeric':
    case 'text-to-boolean':
    case 'text-to-float':
    case 'text-to-bytea':
    case 'text-to-bit':
      return -1
    case 'call': {
      if (value.facts) return value.facts.typmod
      const parsed = value.parsed
      if (parsed?.form === 'none') return parsedTypmod(value.operands[0]!)
      if (parsed?.form === 'unknown') return null
      if (parsed?.form === 'coerce-via-io' || parsed?.form === 'function') return -1
      if (parsed) return parsed.typmod
      if (value.call.kind === 'operator') return -1
      if (value.call.signature === null) return null
      // A call in cast form with an int4 constant second argument reports that argument, and the
      // bound tree does not say whether a call was written as a cast.
      const second = value.operands[1]
      return value.operands.length >= 2 &&
        value.operands.length <= 3 &&
        second?.kind === 'certain' &&
        second.expression.type === 'pg_catalog.int4'
        ? null
        : -1
    }
    // exprTypmod of a CASE, COALESCE, GREATEST or LEAST and an array constructor: the modifier
    // every alternative has where each is of the node's own type, otherwise none.
    case 'case':
      return sharedTypmod(value.type, [
        value.otherwise,
        ...value.branches.map((branch) => branch.then),
      ])
    case 'coalesce':
    case 'minmax':
      return sharedTypmod(value.type, value.operands)
    case 'array-constructor':
      return sharedTypmod(value.multidimensional ? value.type : value.elementType, value.operands)
    // A NULLIF has its first argument's; a subscript the one the parser stores, its container's.
    case 'nullif':
      return parsedTypmod(value.operands[0])
    case 'array-subscript':
      return value.containerTypmod ?? null
    // A scalar or ARRAY subquery has its output's.
    case 'sublink':
      return value.sublink === 'expr' || value.sublink === 'array'
        ? value.rows.targets.length === 1
          ? parsedTypmod(value.rows.targets[0]!)
          : null
        : -1
    // A field selection has the modifier of the row type's attribute.
    case 'composite-field': {
      const profile = compositeProfile(nodeType(value.operand) ?? '')
      const definition = profile?.graph.definitions.find(
        (item) => item.identity === profile.identity,
      )
      return definition?.fields[value.index]?.typeMod ?? null
    }
    // An array cast has the modifier it casts to.
    case 'array-typmod':
    case 'array-coerce':
    case 'array-io-coerce':
      return value.modifier
    // Nodes whose modifier is always none; a CoerceToDomain's is none for every domain, and so is
    // a call of a range constructor's, a stored range's and a row type conversion's.
    case 'captured-range-call':
    case 'range-constant':
    case 'multirange-constant':
    case 'composite-coerce':
    case 'refcursor-text-coercion':
    case 'array-domain-coerce':
    case 'domain-cast':
    case 'boolean-logic':
    case 'null-test':
    case 'input-null-test':
    case 'distinct':
    case 'array-quantifier':
    case 'membership':
    case 'row-compare':
    case 'composite-constructor':
    case 'check':
    case 'xml-constructor':
    case 'xml-operation':
      return -1
    default:
      // A cast through text is a CoerceViaIO, or over an untyped literal the constant the parser
      // makes; neither has a modifier.
      return value.kind.startsWith('text-to-') || value.kind.endsWith('-to-text') ? -1 : null
  }
}
const sharedTypmod = (type: string, alternatives: readonly EvalExpression[]): number | null => {
  let typmod: number | null = null
  for (const [index, alternative] of alternatives.entries()) {
    const own = alternative.kind === 'certain' ? alternative.expression.type : nodeType(alternative)
    if (own === null) return null
    if (own !== type) return -1
    const known = parsedTypmod(alternative)
    if (known === null) return null
    if (index === 0) {
      if (known < 0) return -1
      typmod = known
    } else if (known !== typmod) return -1
  }
  return alternatives.length === 0 ? -1 : typmod
}
const nodeType = (value: EvalExpression): string | null =>
  value.kind === 'call' ? value.call.type : 'type' in value ? (value.type as string) : null
// Only provider-defined behavior needs the database: nondeterministic or foreign collations, and
// ordering or character classification under a non-C collation. A conflict raises 42P22 and a
// deterministic comparison is bytewise, so neither depends on the provider.
const providerCollationAssumed = (
  signature: string,
  collation?: BoundCollation | null,
  scalarCall = false,
): boolean => {
  const assumed =
    assumeCollationProvider &&
    !!collation &&
    collation.identity !== 'conflict' &&
    (collation.kind === 'other' ||
      (collation.kind !== 'C' && (isTextOrderingCallable(signature) || isCtypeCallable(signature))))
  if (assumed && !(scalarCall && strictScalarCall(signature)))
    collationAssumedBeyondStrictCalls = true
  return assumed
}
const strictScalarCall = (signature: string): boolean => {
  const metadata = builtinMetadata(signature)
  const called = metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  return called.kind === 'function' && called.strict && !called.sqlBody && !called.returnsSet
}

const literalValue = (literal: Literal, type: ScalarType): SqlExpression | null => {
  if (type === 'pg_catalog.xml' && (literal.kind === 'null' || literal.kind === 'string'))
    return {
      kind: 'xml',
      type,
      value: literal.value,
      origin: literal.xmlOrigin,
      ...(literal.xmlStorage !== undefined ? { storage: literal.xmlStorage } : {}),
    }
  if (isMultirangeType(type) && (literal.kind === 'null' || literal.kind === 'string'))
    return {
      kind: 'multirange',
      type,
      value: literal.value,
      ...(literal.arrayConstantStorage ? { arrayStorage: literal.arrayConstantStorage } : {}),
      ...(literal.tsvectorContainerStorage
        ? { tsvectorStorage: literal.tsvectorContainerStorage }
        : {}),
      ...(literal.tsqueryContainerStorage
        ? { tsqueryStorage: literal.tsqueryContainerStorage }
        : {}),
    }
  if (isRangeType(type) && (literal.kind === 'null' || literal.kind === 'string'))
    return {
      kind: 'range',
      type,
      value: literal.value,
      ...(literal.arrayConstantStorage ? { arrayStorage: literal.arrayConstantStorage } : {}),
      ...(literal.tsvectorContainerStorage
        ? { tsvectorStorage: literal.tsvectorContainerStorage }
        : {}),
      ...(literal.tsqueryContainerStorage
        ? { tsqueryStorage: literal.tsqueryContainerStorage }
        : {}),
    }
  if (type === 'pg_catalog.jsonpath' && (literal.kind === 'null' || literal.kind === 'string'))
    return { kind: 'jsonpath', type, value: literal.value }
  if (type === 'pg_catalog.jsonb' && (literal.kind === 'null' || literal.kind === 'string'))
    return { kind: 'jsonb', type, value: literal.value }
  if (type === 'pg_catalog."json"' && (literal.kind === 'null' || literal.kind === 'string'))
    return { kind: 'json', type, value: literal.value }
  if (
    (type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit') &&
    (literal.kind === 'string' || literal.kind === 'null')
  )
    return { kind: 'bit', type, value: literal.value }
  if ((type === 'pg_catalog.float4' || type === 'pg_catalog.float8') && literal.kind === 'null')
    return { kind: 'float', type, bits: null }
  if (type === 'pg_catalog.point' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'point', type, value: literal.value }
  if (type === 'pg_catalog.line' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'line', type, value: literal.value }
  if (type === 'pg_catalog.lseg' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'lseg', type, value: literal.value }
  if (type === 'pg_catalog.tsvector' && (literal.kind === 'string' || literal.kind === 'null'))
    return {
      kind: 'tsvector',
      type,
      value: literal.value,
      stored: literal.tsvectorStored,
      storage: literal.tsvectorStorage,
    }
  if (type === 'pg_catalog.tsquery' && (literal.kind === 'string' || literal.kind === 'null'))
    return {
      kind: 'tsquery',
      type,
      value: literal.value,
      stored: literal.tsqueryStored,
      storage: literal.tsqueryStorage,
    }
  if (type === 'pg_catalog.aclitem' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'aclitem', type, value: literal.value }
  if (type === 'pg_catalog.money' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'money', type, value: literal.value, units: literal.moneyUnits }
  if (type === 'pg_catalog.xid' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'xid', type, value: literal.value }
  if (type === 'pg_catalog.cid' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'cid', type, value: literal.value }
  if (type === 'pg_catalog.pg_lsn' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'pg_lsn', type, value: literal.value }
  if (type === 'pg_catalog.refcursor' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'refcursor', type, value: literal.value }
  if (type === 'pg_catalog.name' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'name', type, value: literal.value }
  if (type === 'pg_catalog."char"' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'internal-char', type, value: literal.value }
  if (type === 'pg_catalog.tid' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'tid', type, value: literal.value }
  if (type === 'pg_catalog.xid8' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'xid8', type, value: literal.value }
  if (isSnapshotType(type) && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'snapshot', type, value: literal.value }
  if (isOidAliasType(type) && (literal.kind === 'string' || literal.kind === 'null'))
    return {
      kind: 'oid',
      type,
      value: literal.value,
    }
  if (
    type === 'pg_catalog.oid' &&
    (literal.kind === 'string' || literal.kind === 'integer' || literal.kind === 'null')
  )
    return { kind: 'oid', type, value: literal.value }
  if (type === 'pg_catalog.polygon' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'polygon', type, value: literal.value }
  if (type === 'pg_catalog.path' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'path', type, value: literal.value }
  if (type === 'pg_catalog.circle' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'circle', type, value: literal.value }
  if (type === 'pg_catalog.box' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'box', type, value: literal.value }
  if (type === 'pg_catalog.uuid' && (literal.kind === 'string' || literal.kind === 'null'))
    return { kind: 'uuid', type, value: literal.value }
  if (type === 'pg_catalog.bytea') {
    if (literal.kind === 'null') return { kind: 'bytea', type, value: null }
    return null
  }
  if (
    (type === 'pg_catalog."time"' ||
      type === 'pg_catalog.timetz' ||
      type === 'pg_catalog."interval"' ||
      type === 'pg_catalog.date' ||
      type === 'pg_catalog."timestamp"' ||
      type === 'pg_catalog.timestamptz') &&
    (literal.kind === 'null' || literal.kind === 'string')
  ) {
    return { kind: 'temporal', type, value: literal.value }
  }
  if (
    (type === 'pg_catalog.inet' || type === 'pg_catalog.cidr') &&
    (literal.kind === 'string' || literal.kind === 'null')
  )
    return { kind: 'network', type, value: literal.value }
  if (
    (type === 'pg_catalog.macaddr' || type === 'pg_catalog.macaddr8') &&
    (literal.kind === 'string' || literal.kind === 'null')
  )
    return { kind: 'mac', type, value: literal.value }
  if (type === 'pg_catalog."numeric"') return { kind: 'decimal', type, value: literal.value }
  if (literal.kind === 'null') {
    if (type.startsWith('array:'))
      return {
        kind: 'array',
        type: type as ArrayType,
        elementType: type.slice(6) as Exclude<ScalarType, ArrayType>,
        dimensions: [],
        lowerBounds: [],
        elements: null,
      }
    if (type === 'pg_catalog.bool') return { kind: 'boolean', type, value: null }
    if (
      type === 'pg_catalog.text' ||
      type === 'pg_catalog."varchar"' ||
      type === 'pg_catalog.bpchar'
    )
      return { kind: 'text', type, value: null }
    if (/^pg_catalog\.int[248]$/u.test(type))
      return {
        kind: 'integer',
        type: type as 'pg_catalog.int2' | 'pg_catalog.int4' | 'pg_catalog.int8',
        value: null,
      }
    return null
  }
  if (
    literal.kind === 'string' &&
    (type === 'pg_catalog.text' || type === 'pg_catalog."varchar"' || type === 'pg_catalog.bpchar')
  )
    return { kind: 'text', type, value: literal.value }
  if (
    literal.kind === 'integer' &&
    (type === 'pg_catalog.int2' || type === 'pg_catalog.int4' || type === 'pg_catalog.int8')
  ) {
    const integer = BigInt(literal.value!)
    const limit =
      type === 'pg_catalog.int2'
        ? 32767n
        : type === 'pg_catalog.int4'
          ? 2147483647n
          : 9223372036854775807n
    return integer >= -limit - 1n && integer <= limit
      ? { kind: 'integer', type, value: literal.value }
      : null
  }
  return null
}
// The value of a bound operand as the type, with the parse nodes recorded above a literal that had
// none: a COLLATE the parser rejects on a type without collations is not told.
const materialize = (
  bound: Bound,
  type: ScalarType,
  definition = bound.enum,
): EvalExpression | null => {
  const value = materializeValue(bound, type, definition)
  const pending = bound.pendingOmitted
  if (!value || !pending?.length) return value
  const above = pending.map((node): OmittedNode =>
    node.form === 'collate' && typeCollatable(type) !== true ? { form: 'unknown' } : node,
  )
  return { ...value, omitted: [...(value.omitted ?? []), ...above] }
}
const materializeValue = (
  bound: Bound,
  type: ScalarType,
  definition = bound.enum,
): EvalExpression | null => {
  if ((compositeProfile(type) || anonymousRecordProfile(type)) && bound.literal?.kind === 'null')
    return { kind: 'composite-null', type }
  if (
    type === 'pg_catalog."numeric"' &&
    bound.value?.kind === 'certain' &&
    bound.value.expression.kind === 'integer'
  ) {
    const constant = bound.value.expression
    if (
      constant.type === 'pg_catalog.int2' ||
      constant.type === 'pg_catalog.int4' ||
      constant.type === 'pg_catalog.int8'
    ) {
      const checked = literalValue(
        { kind: constant.value === null ? 'null' : 'integer', value: constant.value },
        constant.type,
      )
      return checked
        ? { kind: 'certain', expression: { kind: 'decimal', type, value: constant.value } }
        : null
    }
  }
  if (bound.literal) {
    if (isCatalogVectorType(type) && ['string', 'null'].includes(bound.literal.kind))
      return {
        kind: 'text-to-vector',
        type,
        literal: true,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
      }
    if (type === 'pg_catalog.bool' && bound.literal.kind === 'string')
      return {
        kind: 'text-to-boolean',
        type,
        literal: true,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
      }
    if (isIntegerType(type) && bound.literal.kind === 'string')
      return {
        kind: 'text-to-integer',
        type,
        literal: true,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
      }
    if (type === 'pg_catalog."numeric"' && bound.literal.kind === 'string')
      return {
        kind: 'text-to-numeric',
        type,
        literal: true,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
      }
    if (
      type.startsWith('array:') &&
      bound.literal.kind === 'string' &&
      bound.literal.value !== null
    )
      return {
        kind: 'array-text-literal',
        ...(bound.literal.arrayConstantStorage
          ? { arrayStorage: bound.literal.arrayConstantStorage }
          : {}),
        ...(bound.literal.tsvectorContainerStorage
          ? { tsvectorStorage: bound.literal.tsvectorContainerStorage }
          : {}),
        ...(bound.literal.tsqueryContainerStorage
          ? { tsqueryStorage: bound.literal.tsqueryContainerStorage }
          : {}),
        type: type as ArrayType,
        elementType: type.slice(6) as ArrayElementType,
        value: bound.literal.value,
        ...(bound.literal.xmlContainerStorage !== undefined
          ? { value: bound.literal.xmlContainerStorage, xmlStorage: true as const }
          : {}),
        ...(definition ? { enum: definition } : {}),
      }
    if (
      (type === 'pg_catalog.float4' || type === 'pg_catalog.float8') &&
      bound.literal.kind !== 'null'
    )
      return {
        kind: 'text-to-float',
        type,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
        ...(parseFacts ? { parsed: 'constant' as const } : {}),
      }

    if (type === 'pg_catalog.bytea' && bound.literal.kind === 'string')
      return {
        kind: 'text-to-bytea',
        type,
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: bound.literal.value },
        },
        ...(parseFacts ? { parsed: 'constant' as const } : {}),
      }
    if (type.startsWith('enum:') && definition && enumType(definition) === type) {
      const value = bound.literal.value
      return bound.literal.kind === 'null' ||
        (bound.literal.kind === 'string' && value !== null && definition.values.includes(value))
        ? {
            kind: 'certain',
            expression: { kind: 'enum', type: enumType(definition), enum: definition, value },
          }
        : null
    }
    const expression = literalValue(bound.literal, type)
    return expression ? { kind: 'certain', expression } : null
  }
  if (
    bound.type !== null &&
    bound.type !== type &&
    bound.value &&
    isBinaryBitRelabel(bound.type, type)
  )
    return { kind: 'call', call: { kind: 'cast', signature: null, type }, operands: [bound.value] }
  if (
    bound.value &&
    ((bound.type === 'pg_catalog.int4' && isOidType(type)) ||
      (isOidType(bound.type) && type === 'pg_catalog.int4') ||
      (isOidType(bound.type) && isOidType(type))) &&
    builtinCast(bound.type, type)?.method === 'b'
  )
    return { kind: 'call', call: { kind: 'cast', signature: null, type }, operands: [bound.value] }
  if (
    bound.type === 'pg_catalog.cidr' &&
    type === 'pg_catalog.inet' &&
    bound.value &&
    builtinCast(bound.type, type)?.method === 'b'
  )
    return { kind: 'call', call: { kind: 'cast', signature: null, type }, operands: [bound.value] }
  if (
    bound.type !== null &&
    bound.type !== type &&
    bound.value &&
    ['pg_catalog.text', 'pg_catalog."varchar"'].includes(bound.type) &&
    ['pg_catalog.text', 'pg_catalog."varchar"'].includes(type) &&
    builtinCast(bound.type, type)?.context === 'i'
  )
    return { kind: 'call', call: { kind: 'cast', signature: null, type }, operands: [bound.value] }
  if (
    bound.type !== null &&
    bound.type !== type &&
    bound.value &&
    isMacType(bound.type) &&
    isMacType(type)
  ) {
    const cast = builtinCast(bound.type, type)
    if (cast?.context === 'i' && cast.method === 'f' && cast.implementation !== null)
      return {
        kind: 'call',
        call: { kind: 'cast', signature: cast.implementation, type },
        operands: [bound.value],
      }
  }
  return bound.type === type ? bound.value : null
}

type ResolvedCallable = {
  signature: string
  item: BuiltinCallable
  operands: EvalExpression[]
  collation?: BoundCollation
  enum?: EnumInfo
  resultType?: ScalarType
  resultNominalDomain?: string
  matchingArgs?: readonly string[]
}
const boundType = (arg: Bound): ScalarType | null =>
  arg.type ?? (arg.literal?.kind === 'integer' ? 'pg_catalog.int4' : null)
// An untyped literal passed to a parameter of type "any", which the parser leaves of type unknown.
const untypedLiteral = (arg: Bound, value: EvalExpression | null): EvalExpression | null =>
  parseFacts && value?.kind === 'certain' && boundType(arg) === null && arg.literal
    ? { ...value, untyped: true }
    : value
const isIntegerType = (
  type: string | null,
): type is 'pg_catalog.int2' | 'pg_catalog.int4' | 'pg_catalog.int8' =>
  type !== null && /^pg_catalog\.int[248]$/u.test(type)

const materializeInteger = (arg: Bound, target: ScalarType): EvalExpression | null => {
  const source = boundType(arg)
  const value = materialize(arg, source ?? target)
  if (!value || source === null || source === target) return value
  const cast = builtinCast(source, target)
  return cast?.context === 'i' && cast.method === 'f' && cast.implementation !== null
    ? {
        kind: 'call',
        call: { kind: 'cast', signature: cast.implementation, type: target },
        operands: [value],
      }
    : null
}

const isMacType = (type: string | null): boolean =>
  type === 'pg_catalog.macaddr' || type === 'pg_catalog.macaddr8'

const macCommonType = (arms: readonly Bound[]): ScalarType | undefined => {
  const types = arms.flatMap((arm) => (arm.type ? [arm.type] : []))
  return types.length && types.every(isMacType) ? types[0] : undefined
}

const bitCommonType = (arms: readonly Bound[]): ScalarType | undefined => {
  const types = arms.flatMap((arm) => (arm.type ? [arm.type] : []))
  return types.length && types.every((type) => isBinaryBitRelabel(type, type))
    ? types[0]
    : undefined
}

const networkCommonType = (arms: readonly Bound[]): ScalarType | undefined => {
  const types = arms.flatMap((arm) => (arm.type ? [arm.type] : []))
  if (
    !types.length ||
    types.some((type) => type !== 'pg_catalog.inet' && type !== 'pg_catalog.cidr')
  )
    return undefined
  return types.includes('pg_catalog.inet') ? 'pg_catalog.inet' : 'pg_catalog.cidr'
}

const integerCommonType = (arms: readonly Bound[]): ScalarType | undefined => {
  const types = arms.map(boundType)
  if (!types.some(isIntegerType)) return undefined
  if (types.some((type) => type !== null && !isIntegerType(type))) return undefined
  let selected: ScalarType | null = null
  for (const type of types) {
    if (type === null || type === selected) continue
    if (
      selected === null ||
      (builtinCast(selected, type)?.context === 'i' && builtinCast(type, selected)?.context !== 'i')
    )
      selected = type
  }
  return selected ?? undefined
}

const integerCandidate = (
  kind: 'operator' | 'function' | 'aggregate',
  name: string,
  args: readonly Bound[],
  pool: typeof callables = callables,
): ResolvedCallable | null | undefined => {
  const types = args.map(boundType)
  if (
    !types.some(isIntegerType) ||
    types.some((type) => type !== null && !isIntegerType(type)) ||
    args.some((arg, index) => types[index] === null && arg.literal?.kind !== 'null')
  )
    return undefined
  const matches = callablesNamed(pool, name).filter(
    ({ item }) =>
      item.kind === kind &&
      item.schema === 'pg_catalog' &&
      item.args.length === args.length &&
      item.args.every((target, index) => {
        const source = types[index]!
        return source === null || source === target || builtinCast(source, target)?.context === 'i'
      }),
  )
  let exactTypes = types
  if (kind === 'operator' && types.length === 2 && types.includes(null)) {
    const known = types.find((type) => type !== null)!
    exactTypes = types.map((type) => type ?? known)
  }
  const exact = matches.filter(({ item }) =>
    item.args.every((type, index) => type === exactTypes[index]),
  )
  const scores = matches.map(
    ({ item }) => item.args.filter((type, index) => type === types[index]).length,
  )
  const maximum = Math.max(-1, ...scores)
  const best = exact.length ? exact : matches.filter((_, index) => scores[index] === maximum)
  if (best.length !== 1) return null
  const selected = best[0]!
  if (
    !selected.item.args.every((type) => catalogScalarType(type)) ||
    !catalogScalarType(selected.item.result)
  )
    return null
  const operands = args.map((arg, index): EvalExpression | null => {
    const target = selected.item.args[index]! as ScalarType
    return isIntegerType(target) ? materializeInteger(arg, target) : implicitOperand(arg, target)
  })
  return operands.every((value): value is EvalExpression => value !== null)
    ? { ...selected, operands }
    : null
}

// FuncNameAsType: the type a function's name names, where it is a defined type and no relation's
// row type. The catalog spells a builtin type's name as quote_ident does, quoted or not.
const typeNamedBy = (name: string): ScalarType | null => {
  const identity = [`pg_catalog.${name}`, `pg_catalog."${name.replaceAll('"', '""')}"`].find(
    (spelled) => builtinTypeResolution(spelled) !== null,
  )
  if (identity === undefined || builtinTypeResolution(identity)!.category === 'C') return null
  return catalogScalarType(identity)
}

// TypeCategory: the catalog's category of a builtin type, and that of an array for any array.
const typeCategory = (type: string): string | null =>
  type.startsWith('array:') ? 'A' : (builtinTypeResolution(type)?.category ?? null)

// find_coercion_pathway in an explicit context, told as func_get_detail reads it: a relabelling,
// a conversion through the types' text, or another path or none. Domains are their base types.
const explicitPathway = (source: string, target: string): 'relabel' | 'io' | 'other' => {
  source = arrayElementBaseType(source)
  target = arrayElementBaseType(target)
  if (source === target) return 'relabel'
  const cast = builtinCast(source, target)
  if (cast) return cast.method === 'b' ? 'relabel' : cast.method === 'i' ? 'io' : 'other'
  if (source.startsWith('array:') && target.startsWith('array:')) return 'other'
  return typeCategory(target) === 'S' || typeCategory(source) === 'S' ? 'io' : 'other'
}

// The candidates FuncnameGetCandidates finds for one argument, a variadic one's expanded, of which
// func_get_detail takes one whose argument type is the argument's own.
const exactlyTakes = (name: string, argument: Bound): boolean => {
  const type = argument.nominalDomain ? null : boundType(argument)
  return (
    type !== null &&
    PG18_BUILTIN_GROUPS.some(({ inventory }) =>
      Object.values(inventory).some(
        (item) =>
          item.kind === 'function' &&
          item.schema === 'pg_catalog' &&
          item.name === name &&
          (item.variadic !== null && item.args.length === 1
            ? catalogScalarType(item.variadic) === type
            : item.args.length >= 1 &&
              item.args.length - item.numArgDefaults <= 1 &&
              catalogScalarType(item.args[0]!) === type),
      ),
    )
  )
}

// Whether any builtin function bears the name; a call of a name none bears is resolved among the
// deployment's functions, one of which may take the argument exactly.
const builtinFunctionNamed = (name: string): boolean =>
  PG18_BUILTIN_GROUPS.some(({ inventory }) =>
    Object.values(inventory).some(
      (item) => item.kind === 'function' && item.schema === 'pg_catalog' && item.name === name,
    ),
  )

// func_get_detail for a call of one positional argument whose name is a type's and which no
// function of the name takes exactly: a coercion where the argument is an untyped literal, or the
// conversion relabels or goes through text, but for a row's to a string type; otherwise a call of
// a candidate. Null where the name names no type, no builtin function bears it, or a function
// takes the argument exactly.
const typeNameCall = (name: string, argument: Bound): 'coercion' | 'call' | null => {
  const target = typeNamedBy(name)
  if (target === null || !builtinFunctionNamed(name) || exactlyTakes(name, argument)) return null
  const source = boundType(argument)
  if (source === null)
    return argument.literal?.kind === 'string' || argument.literal?.kind === 'null'
      ? 'coercion'
      : null
  switch (explicitPathway(source, target)) {
    case 'relabel':
      return 'coercion'
    case 'io': {
      const base = arrayElementBaseType(source)
      const row = compositeProfile(base) !== null || anonymousRecordProfile(base) !== null
      return row && typeCategory(target) === 'S' ? 'call' : 'coercion'
    }
    case 'other':
      return 'call'
  }
}

const candidate = (
  kind: 'operator' | 'function' | 'aggregate',
  name: string,
  args: readonly Bound[],
  bindDefault?: (node: unknown) => Bound,
  explicitVariadic = false,
  coerce: (
    arg: Bound,
    target: ScalarType,
    definition?: EnumInfo,
  ) => EvalExpression | null = implicitOperand,
  selectedSignature?: string,
  pool: typeof callables = callables,
): ResolvedCallable | null => {
  const named = callablesNamed(pool, name)
  const choices = selectedSignature ? named.filter((c) => c.signature === selectedSignature) : named
  if (
    kind !== 'aggregate' &&
    !selectedSignature &&
    args.length === 2 &&
    args.some((arg) => compositeProfile(boundType(arg) ?? '')) &&
    choices.some(
      ({ item }) =>
        item.kind === kind &&
        item.schema === 'pg_catalog' &&
        item.args.length === 2 &&
        item.args.every((type) => type === 'pg_catalog.record'),
    )
  )
    return comparisonCandidate(args, name, true, kind, false)
  const hasOmittedDefaults =
    kind === 'function' &&
    choices.some(
      ({ item }) =>
        item.kind === 'function' &&
        item.schema === 'pg_catalog' &&
        item.args.length > args.length &&
        item.args.length - args.length <= item.numArgDefaults,
    )
  const hasAnyElement = choices.some(
    ({ item }) =>
      item.kind === kind &&
      item.schema === 'pg_catalog' &&
      (item.args.includes('pg_catalog.anyelement') ||
        item.args.includes('pg_catalog."any"') ||
        (item.args.length === args.length &&
          item.args.some((type) =>
            ['pg_catalog.anycompatiblearray', 'pg_catalog.anycompatible'].includes(type),
          ))),
  )
  const hasVariadicAny = choices.some(
    ({ item }) =>
      item.kind === kind &&
      item.schema === 'pg_catalog' &&
      item.kind === 'function' &&
      item.variadic === 'pg_catalog."any"',
  )
  const hasTypedVariadic =
    explicitVariadic ||
    choices.some(
      ({ item }) =>
        item.kind === kind &&
        item.kind === 'function' &&
        item.variadic !== null &&
        item.variadic !== 'pg_catalog."any"',
    )
  if (
    kind !== 'aggregate' &&
    !selectedSignature &&
    !hasAnyElement &&
    !hasVariadicAny &&
    !hasTypedVariadic &&
    !hasOmittedDefaults &&
    ((kind === 'function' && name === 'char') ||
      args.some(
        (arg) =>
          (kind === 'operator' && arg.type === 'pg_catalog."varchar"') ||
          arg.type === 'pg_catalog.float4' ||
          arg.type === 'pg_catalog.float8' ||
          arg.type === 'pg_catalog."numeric"' ||
          isOidType(arg.type),
      ))
  )
    return comparisonCandidate(args, name, true, kind, false)
  const integer =
    selectedSignature || hasOmittedDefaults || hasAnyElement || hasVariadicAny || hasTypedVariadic
      ? undefined
      : integerCandidate(kind, name, args, pool)
  if (integer !== undefined) return integer
  const expandedMatches = choices.flatMap(({ signature, item }) => {
    const variadicAny =
      !explicitVariadic && item.kind === 'function' && item.variadic === 'pg_catalog."any"'
    const typedVariadic =
      !explicitVariadic &&
      item.kind === 'function' &&
      item.variadic !== null &&
      item.variadic !== 'pg_catalog."any"'
    const explicitAny =
      explicitVariadic && item.kind === 'function' && item.variadic === 'pg_catalog."any"'
    if (
      explicitVariadic &&
      (item.kind !== 'function' || (item.variadic !== null && item.args.length !== args.length))
    )
      return []
    if (
      item.kind !== kind ||
      item.schema !== 'pg_catalog' ||
      (variadicAny
        ? args.length < item.args.length
        : typedVariadic
          ? args.length < item.args.length
          : item.args.length < args.length) ||
      (!catalogScalarType(item.result) &&
        ![
          'pg_catalog.anyenum',
          'pg_catalog.anyarray',
          'pg_catalog.anycompatiblearray',
          'pg_catalog.anycompatible',
          'pg_catalog.anyrange',
          'pg_catalog.anymultirange',
          'pg_catalog.anyelement',
        ].includes(item.result))
    )
      return []
    let fullArgs = args
    if (typedVariadic && item.kind === 'function') {
      const array = catalogScalarType(item.args.at(-1)!)
      const element = catalogScalarType(item.variadic!)
      if (!array?.startsWith('array:') || !element || array !== `array:${element}`) return []
      const fixed = item.args.length - 1
      const tail = args.slice(fixed)
      const values = tail.map((arg) => implicitOperand(arg, element, arg.enum))
      if (!values.every((value): value is EvalExpression => value !== null)) return []
      fullArgs = [
        ...args.slice(0, fixed),
        {
          type: array as ArrayType,
          value: {
            kind: 'array-constructor',
            type: array as ArrayType,
            elementType: element as ArrayElementType,
            multidimensional: false,
            operands: values,
          },
          collation:
            combineCollations(tail.map((arg) => arg.collation)) ??
            arrayElementCollation(element as ArrayElementType),
        },
      ]
    }
    const matchingArgs =
      typedVariadic && item.kind === 'function'
        ? [...item.args.slice(0, -1), ...args.slice(item.args.length - 1).map(() => item.variadic!)]
        : item.args
    if (!variadicAny && item.args.length > args.length) {
      if (item.kind !== 'function' || !bindDefault) return []
      const missing = item.args.length - args.length
      if (missing > item.numArgDefaults) return []
      const defaults = builtinDefaultArguments(item)
      if (!defaults) return []
      const expanded = defaults.slice(defaults.length - missing).map((node, index) => {
        const bound = bindDefault(node)
        const type = catalogScalarType(item.args[args.length + index]!)
        const value = type ? implicitOperand(bound, type) : null
        return value && type ? { ...bound, type, value, literal: undefined } : bound
      })
      if (expanded.some((arg) => !arg.value && !arg.literal)) return []
      fullArgs = [...args, ...expanded]
    }
    const collation = item.args.some(
      (type) => type === 'pg_catalog.anyarray' || type === 'pg_catalog.anycompatiblearray',
    )
      ? arrayCollations(fullArgs.map((arg) => arg.collation))
      : combineCollations(fullArgs.map((arg) => arg.collation))
    if (collation?.explicit && collation.identity === 'conflict') return []
    if (
      item.args.some((type) =>
        [
          'pg_catalog.name',
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
        ].includes(type),
      ) &&
      !supportsBoundTextCallableCollation(signature, collation) &&
      !isRegexArrayCallable(signature) &&
      !providerCollationAssumed(signature, collation, true) &&
      !(collation?.identity === 'conflict' && raisesOnCollationConflict(signature)) &&
      !(
        collation?.nondeterministic &&
        collation.identity !== 'conflict' &&
        raisesOnNondeterministicCollation(signature)
      )
    )
      return []
    const multirangeTypes = fullArgs.flatMap((arg, index) =>
      item.args[index] === 'pg_catalog.anymultirange' && isMultirangeType(arg.type)
        ? [arg.type]
        : [],
    )
    const multirangeIdentity = multirangeTypes[0]
    if (
      item.args.includes('pg_catalog.anymultirange') &&
      (!multirangeIdentity || multirangeTypes.some((type) => type !== multirangeIdentity))
    )
      return []
    const rangeTypes = [
      ...multirangeTypes.map((type) => multirangeTypeProfile(type)!.rangeType),
      ...fullArgs.flatMap((arg, index) =>
        item.args[index] === 'pg_catalog.anyrange' && isRangeType(arg.type) ? [arg.type] : [],
      ),
    ]
    const rangeIdentity = rangeTypes[0]
    if (
      item.args.includes('pg_catalog.anyrange') &&
      (!rangeIdentity || rangeTypes.some((type) => type !== rangeIdentity))
    )
      return []
    const rangeElement = rangeIdentity
      ? rangeSubtypeIdentity(rangeTypeProfile(rangeIdentity)!)
      : null
    const elementTypes = [
      ...(rangeElement ? [rangeElement] : []),
      ...fullArgs.flatMap((arg, index) =>
        item.args[index] === 'pg_catalog.anyelement' ? [nominalScalarType(arg)] : [],
      ),
    ]
    const elementType = elementTypes[0]
    if (elementTypes.length && (!elementType || elementTypes.some((type) => type !== elementType)))
      return []
    const arrayTypes = fullArgs.flatMap((arg, index) =>
      item.args[index] === 'pg_catalog.anyarray' && isArrayLikeType(arg.type) ? [arg.type] : [],
    )
    const arrayIdentity = arrayTypes.every((type) => type === arrayTypes[0])
      ? arrayTypes[0]
      : commonAnonymousRecordType(arrayTypes)
    if (item.args.includes('pg_catalog.anyarray') && !arrayIdentity) return []
    if (arrayIdentity && elementType && arrayLikeElementType(arrayIdentity) !== elementType)
      return []
    const capturedEnum = capturedEnumSupport(item)
      ? fullArgs.find((arg) => arg.enum)?.enum
      : undefined
    const resultArray =
      item.result === 'pg_catalog.anyarray'
        ? (arrayIdentity ??
          (capturedEnum ? arrayType(enumType(capturedEnum)) : null) ??
          (elementType &&
          !elementType.startsWith('array:') &&
          fullArgs.every(
            (arg, index) =>
              item.args[index] !== 'pg_catalog.anyelement' ||
              !arg.type?.startsWith('array:') ||
              arg.nominalDomain !== undefined,
          )
            ? arrayType(elementType as ArrayElementType)
            : null))
        : null
    if (item.result === 'pg_catalog.anyarray' && !resultArray) return []
    const enumCall = item.args.includes('pg_catalog.anyenum')
    const compatible = item.args.some(
      (type) => type === 'pg_catalog.anycompatiblearray' || type === 'pg_catalog.anycompatible',
    )
    const compatibleArgs = fullArgs.flatMap((arg, index) => {
      const type = item.args[index]
      if (type === 'pg_catalog.anycompatible') return [{ ...arg, type: nominalScalarType(arg) }]
      if (type !== 'pg_catalog.anycompatiblearray') return []
      const source = boundType(arg)
      return [
        {
          ...arg,
          type: arrayLikeElementType(source),
        },
      ]
    })
    if (
      compatible &&
      fullArgs.some(
        (arg, index) =>
          item.args[index] === 'pg_catalog.anycompatiblearray' &&
          boundType(arg) !== null &&
          !isArrayLikeType(boundType(arg)),
      )
    )
      return []
    const compatibleType = compatible
      ? commonType(compatibleArgs.filter((arg) => boundType(arg) !== null))
      : null
    if (compatible && (!compatibleType || compatibleType.startsWith('array:'))) return []
    const compatibleArray = compatibleType ? arrayType(compatibleType as ArrayElementType) : null
    const definition = fullArgs.find(
      (arg, index) =>
        (['pg_catalog.anyenum', 'pg_catalog.anyelement', 'pg_catalog.anyarray'].includes(
          item.args[index]!,
        ) ||
          compatible) &&
        arg.enum,
    )?.enum
    if (
      (item.result === 'pg_catalog.anyenum' && !enumCall) ||
      (enumCall &&
        (!definition ||
          (!item.strict && !capturedEnumSupport(item)) ||
          (item.volatility !== 'i' && !capturedEnumSupport(item)) ||
          fullArgs.some(
            (arg, index) =>
              item.args[index] === 'pg_catalog.anyenum' && arg.enumDomain !== undefined,
          )))
    )
      return []
    const operands = fullArgs.map((arg, index) =>
      explicitAny && index === item.args.length - 1
        ? boundType(arg)?.startsWith('array:') ||
          ((isNullCountCallable(item) ||
            isTextConcatCallable(item) ||
            isTextFormatCallable(item)) &&
            isArrayLikeType(boundType(arg)))
          ? materialize(arg, boundType(arg)!, arg.enum)
          : null
        : variadicAny && index >= item.args.length - 1
          ? untypedLiteral(arg, materialize(arg, boundType(arg) ?? 'pg_catalog.text', arg.enum))
          : item.args[index] === 'pg_catalog.anycompatiblearray'
            ? coerce(arg, compatibleArray!, definition)
            : item.args[index] === 'pg_catalog.anycompatible'
              ? coerce(arg, compatibleType!, definition)
              : item.args[index] === 'pg_catalog.record' &&
                  (compositeProfile(boundType(arg) ?? '') ||
                    anonymousRecordProfile(boundType(arg) ?? ''))
                ? materialize(arg, boundType(arg)!)
                : item.args[index] === 'pg_catalog.anyarray'
                  ? coerce(arg, arrayIdentity!, definition)
                  : item.args[index] === 'pg_catalog.anymultirange'
                    ? materialize(arg, multirangeIdentity!)
                    : item.args[index] === 'pg_catalog.anyrange'
                      ? materialize(arg, rangeIdentity!)
                      : item.args[index] === 'pg_catalog.anyelement'
                        ? coerce(arg, elementType!, arg.enum)
                        : item.args[index] === 'pg_catalog."any"'
                          ? boundType(arg)
                            ? materialize(arg, boundType(arg)!, arg.enum)
                            : null
                          : catalogScalarType(item.args[index]!)?.startsWith('array:')
                            ? implicitOperand(
                                arg,
                                catalogScalarType(item.args[index]!)!,
                                definition,
                              )
                            : isIntegerType(item.args[index]!)
                              ? materializeInteger(arg, item.args[index]! as ScalarType)
                              : catalogScalarType(item.args[index]!)
                                ? implicitOperand(
                                    arg,
                                    catalogScalarType(item.args[index]!)!,
                                    definition,
                                  )
                                : materialize(
                                    arg,
                                    item.args[index] === 'pg_catalog.anyenum'
                                      ? enumType(definition!)
                                      : (item.args[index]! as ScalarType),
                                    definition,
                                  ),
    )
    return operands.every((value): value is EvalExpression => value !== null)
      ? [
          {
            signature,
            item,
            matchingArgs,
            operands: operands as EvalExpression[],
            collation,
            enum: definition,
            resultNominalDomain:
              item.result === 'pg_catalog.anyelement' && isJsonPopulateCallable(item)
                ? fullArgs[0]?.nominalDomain
                : item.result === 'pg_catalog.anyelement' &&
                    rangeElement &&
                    domainElementDefinition(rangeElement)
                  ? JSON.stringify([
                      domainElementDefinition(rangeElement)!.schema,
                      domainElementDefinition(rangeElement)!.name,
                    ])
                  : undefined,
            resultType:
              item.result === 'pg_catalog.anymultirange'
                ? multirangeIdentity
                : item.result === 'pg_catalog.anyrange'
                  ? rangeIdentity
                  : item.result === 'pg_catalog.anyelement'
                    ? rangeElement
                      ? (arrayElementBaseType(elementType!) as ScalarType)
                      : isJsonPopulateCallable(item)
                        ? (arrayElementBaseType(elementType!) as ScalarType)
                        : (elementType ?? undefined)
                    : item.result === 'pg_catalog.anycompatiblearray'
                      ? compatibleArray!
                      : item.result === 'pg_catalog.anycompatible'
                        ? compatibleType!
                        : (resultArray ?? undefined),
          },
        ]
      : []
  })
  let matches = expandedMatches.filter(
    ({ item, matchingArgs }) =>
      item.kind !== 'function' ||
      item.variadic === null ||
      explicitVariadic ||
      !expandedMatches.some(
        (other) =>
          other.item.kind === 'function' &&
          other.item.variadic === null &&
          other.item.schema === item.schema &&
          other.item.args.length === (matchingArgs ?? item.args).length &&
          other.item.args.every(
            (type, index) =>
              (catalogScalarType(type) ?? type) ===
              (catalogScalarType((matchingArgs ?? item.args)[index]!) ??
                (matchingArgs ?? item.args)[index]),
          ),
      ),
  )
  const types = args.map(boundType)
  const exact = matches.filter(({ item, matchingArgs }) =>
    (matchingArgs ?? item.args)
      .slice(0, args.length)
      .every((type, index) => (catalogScalarType(type) ?? type) === types[index]),
  )
  if (exact.length === 1) return exact[0]!
  if (matches.length < 2) return matches[0] ?? null
  for (const preferred of [false, true]) {
    const score = (candidate: (typeof matches)[number]): number =>
      types.reduce((count, source, index) => {
        if (source === null) return count
        const declared = (candidate.matchingArgs ?? candidate.item.args)[index]
        if (declared === undefined) return count
        const target = catalogScalarType(declared) ?? declared
        if (source === target) return count + 1
        const input = builtinTypeResolution(source),
          output = builtinTypeResolution(declared)
        return (
          count +
          Number(
            preferred && input !== null && output?.category === input.category && output.preferred,
          )
        )
      }, 0)
    const best = Math.max(0, ...matches.map(score))
    matches = matches.filter((candidate) => score(candidate) === best)
    if (matches.length === 1) return matches[0]!
  }
  if (kind === 'operator' && args.length === 2) {
    const known = types.filter((type) => type !== null)
    if (known.length === 1 && args.some((arg, index) => types[index] === null && arg.literal)) {
      const assumed = matches.filter(({ item }) =>
        item.args.every(
          (type) =>
            type === known[0] ||
            (isMultirangeType(known[0]) && type === 'pg_catalog.anymultirange'),
        ),
      )
      if (assumed.length === 1) return assumed[0]!
    }
  }
  if (
    kind === 'operator' &&
    types.includes('pg_catalog.varbit') &&
    types.every((type) => type !== null && isBinaryBitRelabel(type, type))
  ) {
    const preferred = matches.filter(({ item }) =>
      item.args.every((type) => type === 'pg_catalog.varbit'),
    )
    if (preferred.length === 1) return preferred[0]!
  }
  const unknownPositions = types.flatMap((type, index) =>
    type === null && args[index]!.literal ? [index] : [],
  )
  if (
    matches.length > 1 &&
    unknownPositions.length &&
    matches.every(({ item, matchingArgs }) =>
      args.every((_, index) => {
        const type = (matchingArgs ?? item.args)[index]
        return type === undefined
          ? false
          : types[index] === null
            ? builtinTypeResolution(type) !== null
            : (catalogScalarType(type) ?? type) === types[index]
      }),
    )
  ) {
    const preferences = unknownPositions.map((index) => {
      const resolutions = matches.map(({ item, matchingArgs }) =>
        builtinTypeResolution((matchingArgs ?? item.args)[index]!)!,
      )
      const categories = new Set(resolutions.map((resolution) => resolution.category))
      const category = categories.has('S') ? 'S' : categories.size === 1 ? [...categories][0] : null
      const hasPreferred = resolutions.some(
        (resolution) => resolution.category === category && resolution.preferred,
      )
      return { resolutions, category, hasPreferred }
    })
    if (preferences.some(({ category }) => category === null)) return null
    const preferred = matches.filter((_, position) =>
      preferences.every(({ resolutions, category, hasPreferred }) => {
        const resolution = resolutions[position]!
        return resolution.category === category && (!hasPreferred || resolution.preferred)
      }),
    )
    if (preferred.length === 1) return preferred[0]!
  }
  return matches.length === 1 ? matches[0]! : null
}

const commonType = (args: readonly Bound[]): ScalarType | null => {
  if (args.some((arg) => arg.unknownField)) return null
  let types = args.map(boundType).filter((type): type is ScalarType => type !== null)
  if (!types.length) return 'pg_catalog.text'
  if (types.every((type) => type === types[0])) return types[0]!
  const anonymous = commonAnonymousRecordType(types)
  if (anonymous) return anonymous
  types = types.map((type) => arrayElementBaseType(type) as ScalarType)
  const resolution = (type: ScalarType) =>
    type.startsWith('array:')
      ? { category: 'A', preferred: false }
      : compositeProfile(type)
        ? { category: 'C', preferred: false }
        : builtinTypeResolution(type)
  let selected = types[0]!
  for (const type of types.slice(1)) {
    if (type === selected) continue
    const current = resolution(selected)
    const next = resolution(type)
    if (!current || !next || current.category !== next.category) return null
    if (!current.preferred && implicitTypeCast(selected, type) && !implicitTypeCast(type, selected))
      selected = type
  }
  return types.every((type) => implicitTypeCast(type, selected)) ? selected : null
}

const implicitOperand = (
  arg: Bound,
  target: ScalarType,
  definition = arg.enum,
): EvalExpression | null => {
  const source = boundType(arg)
  const value = materialize(arg, source ?? target, definition)
  if (!value || source === null || source === target) return value
  const mapping = compositeAncestorMapping(source, target, 'i')
  if (mapping) return { kind: 'composite-coerce', type: target, operand: value, mapping }
  if (canRelabelAnonymousRecords(source, target))
    return {
      kind: 'call',
      call: { kind: 'cast', signature: null, type: target },
      operands: [value],
    }
  if (isArrayLikeType(source) && target.startsWith('array:'))
    return coerceArray(value, source, target as ArrayType, 'i')
  const conversion = builtinCast(source, target)
  if (conversion?.context !== 'i') return null
  if (conversion.method === 'b')
    return {
      kind: 'call',
      call: { kind: 'cast', signature: null, type: target },
      operands: [value],
    }
  if (conversion.method === 'f' && conversion.implementation) {
    const implementation = builtinMetadata(conversion.implementation)
    const result = catalogScalarType(implementation.result)
    if (!result || implementation.args.length !== 1 || implementation.args[0] !== source)
      return null
    if (result !== target) {
      if (builtinCast(result, target)?.method !== 'b') return null
      return {
        kind: 'call',
        call: { kind: 'cast', signature: null, type: target },
        operands: [
          {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type: result },
            operands: [value],
          },
        ],
      }
    }
    return {
      kind: 'call',
      call: { kind: 'cast', signature: conversion.implementation, type: target },
      operands: [value],
    }
  }
  return null
}

const coerceArray = (
  operand: EvalExpression,
  source: ArrayType | CatalogVectorType,
  target: ArrayType,
  context: 'i' | 'e',
  modifier = -1,
  enums: readonly EnumInfo[] = [],
): EvalExpression | null => {
  if (source === target) return operand
  const from = arrayLikeElementType(source)!,
    to = target.slice(6) as ArrayElementType,
    conversion = builtinCast(from, to)
  if (from === to)
    return {
      kind: 'call',
      call: { kind: 'cast', signature: null, type: target },
      operands: [operand],
    }
  const sourceBase = arrayElementBaseType(from)
  if (from.startsWith('domain:') && sourceBase !== from && !sourceBase.startsWith('array:')) {
    const definition = enums.find((item) => enumType(item) === sourceBase)
    if (sourceBase.startsWith('enum:') && !definition) return null
    const baseArray = arrayType(sourceBase as ArrayElementType)
    const stripped: EvalExpression = {
      kind: 'array-domain-coerce',
      type: baseArray,
      sourceElementType: from,
      elementType: sourceBase as ArrayElementType,
      operand,
      conversion: {
        kind: 'input',
        name: '__pgsid_domain_element',
        type: sourceBase as ScalarType,
        ...(definition ? { enum: definition } : {}),
      },
    }
    return sourceBase === to
      ? stripped
      : coerceArray(stripped, baseArray, target, context, modifier, enums)
  }
  if (
    context === 'e' &&
    (conversion?.method === 'i' ||
      (!conversion && [from, to].some((type) => builtinTypeResolution(type)?.category === 'S')))
  ) {
    const sourceEnum = enums.find((item) => enumType(item) === from)
    const definition = enums.find((item) => enumType(item) === to)
    const output =
      sourceEnum?.outputFunction ?? rangeTypeOutput(from) ?? builtinTypeIO(from)?.output
    const input = definition
      ? callables.find(
          ({ item }) =>
            item.kind === 'function' &&
            item.schema === 'pg_catalog' &&
            item.name === 'enum_in' &&
            item.args.join(',') === 'pg_catalog.cstring,pg_catalog.oid' &&
            item.result === 'pg_catalog.anyenum',
        )?.signature
      : (rangeTypeInput(to) ?? builtinTypeIO(to)?.input)
    if (!input || !output) return null
    return {
      kind: 'array-io-coerce',
      type: target,
      sourceElementType: from,
      elementType: to,
      input,
      output,
      sourceEnum,
      enum: definition,
      modifier,
      operand,
    }
  }
  if (!conversion || (context === 'i' && conversion.context !== 'i')) return null
  const signature =
    conversion.method === 'b'
      ? null
      : conversion.method === 'f'
        ? conversion.implementation
        : undefined
  if (signature === undefined) return null
  if (signature !== null) {
    const callable = builtinMetadata(signature)
    if (
      callable.kind !== 'function' ||
      !['', 'pg_catalog.int4', 'pg_catalog.int4,pg_catalog.bool'].includes(
        callable.args.slice(1).join(','),
      )
    )
      return null
    const argument = catalogScalarType(callable.args[0]!)
    const result = catalogScalarType(callable.result)
    if (!argument || !result || argument.startsWith('array:') || result.startsWith('array:'))
      return null
    // The element is passed to the cast's function as it is, as a value of its argument's type.
    if (result !== to) {
      if (builtinCast(result, to)?.method !== 'b') return null
      const resultArray = arrayType(result as ArrayElementType)
      const coerced = coerceArray(operand, source, resultArray, context, -1, enums)
      return coerced ? coerceArray(coerced, resultArray, target, context, modifier, enums) : null
    }
  }
  return {
    kind: 'array-coerce',
    type: target,
    sourceElementType: from,
    elementType: to,
    conversion: { kind: 'cast', signature, type: to },
    explicit: context === 'e',
    modifier,
    operand,
  }
}

const comparisonCandidate = (
  args: readonly Bound[],
  name = '=',
  requireCollation = true,
  kind: 'operator' | 'function' = 'operator',
  predicate = true,
): ResolvedCallable | null => {
  if (
    (predicate && args.length !== 2) ||
    args.some((arg) => arg.unknownField || (!arg.value && !arg.literal))
  )
    return null
  let types = args.map(boundType)
  if (types.every((type) => type === null)) {
    args = args.map((arg) => ({
      ...arg,
      type: 'pg_catalog.text',
      value: materialize(arg, 'pg_catalog.text'),
      literal: undefined,
      collation: arg.collation ?? defaultCollation,
    }))
    if (args.some((arg) => !arg.value)) return null
    types = args.map(boundType)
  }
  const definition = args.find((arg) => arg.enum)?.enum
  const enumIdentity = definition ? enumType(definition) : null
  const arrayTypes = types.filter(isArrayLikeType)
  const arrayIdentity = arrayTypes.length
    ? arrayTypes.every((type) => type === arrayTypes[0])
      ? arrayTypes[0]!
      : commonAnonymousRecordType(arrayTypes)
    : null
  const multirangeTypes = types.filter(isMultirangeType)
  const multirangeIdentity =
    multirangeTypes.length && multirangeTypes.every((type) => type === multirangeTypes[0])
      ? multirangeTypes[0]!
      : null
  const rangeTypes = [
    ...types.filter(isRangeType),
    ...(multirangeIdentity ? [multirangeTypeProfile(multirangeIdentity)!.rangeType] : []),
  ]
  const rangeIdentity =
    rangeTypes.length && rangeTypes.every((type) => type === rangeTypes[0]) ? rangeTypes[0]! : null
  const concrete = (type: string, index: number): string | null =>
    type === 'pg_catalog.record'
      ? compositeProfile(types[index] ?? '') || anonymousRecordProfile(types[index] ?? '')
        ? types[index]!
        : (types.find(
            (type) => compositeProfile(type ?? '') || anonymousRecordProfile(type ?? ''),
          ) ?? null)
      : type === 'pg_catalog.anyenum'
        ? enumIdentity
        : type === 'pg_catalog.anyarray'
          ? arrayIdentity
          : type === 'pg_catalog.anymultirange'
            ? multirangeIdentity
            : type === 'pg_catalog.anyelement' && rangeIdentity
              ? rangeSubtypeIdentity(rangeTypeProfile(rangeIdentity)!)
              : type === 'pg_catalog.anyrange'
                ? rangeIdentity
                : (catalogScalarType(type) ?? type)
  const viable = callablesNamed(callables, name).filter(
    ({ item }) =>
      item.kind === kind &&
      item.schema === 'pg_catalog' &&
      (!predicate || item.result === 'pg_catalog.bool') &&
      item.args.length === args.length &&
      item.args.every((type, index) => {
        const target = concrete(type, index)
        const source =
          type === 'pg_catalog.anyelement' && rangeIdentity
            ? nominalScalarType(args[index]!)
            : types[index]!
        if (!target || (type === 'pg_catalog.anyenum' && args[index]!.enumDomain !== undefined))
          return false
        if (
          type === 'pg_catalog.anyelement' &&
          rangeIdentity &&
          source !== null &&
          source !== target
        )
          return false
        return (
          source === null ||
          source === target ||
          canRelabelAnonymousRecords(source, target) ||
          builtinCast(source, target)?.context === 'i' ||
          (source.startsWith('array:') &&
            target.startsWith('array:') &&
            builtinCast(source.slice(6), target.slice(6))?.context === 'i')
        )
      }),
  )
  const assumed =
    kind === 'operator' && types.length === 2 && types.includes(null)
      ? types.map((type) => type ?? types.find((type) => type !== null)!)
      : types
  const exact = viable.filter(({ item }) =>
    item.args.every((type, index) => concrete(type, index) === assumed[index]),
  )
  const declaredExact = viable.filter(({ item }) =>
    item.args.every((type, index) => type === assumed[index]),
  )
  const scores = viable.map(
    ({ item }) => item.args.filter((type, index) => concrete(type, index) === types[index]).length,
  )
  const maximum = Math.max(-1, ...scores)
  let best = declaredExact.length
    ? declaredExact
    : exact.length
      ? exact
      : viable.filter((_, index) => scores[index] === maximum)
  if (best.length > 1) {
    const preferred = best.map(
      ({ item }) =>
        item.args.filter((type, index) => {
          const source = types[index]
          const target = builtinTypeResolution(type)
          return (
            source !== null &&
            source !== type &&
            target?.preferred &&
            builtinTypeResolution(source!)?.category === target.category
          )
        }).length,
    )
    const maximum = Math.max(...preferred)
    best = best.filter((_, index) => preferred[index] === maximum)
  }
  for (const index of types.keys()) {
    if (types[index] !== null || best.length < 2) continue
    const categories = best.map(({ item }) => builtinTypeResolution(item.args[index]!)?.category)
    const category = categories.includes('S')
      ? 'S'
      : categories.every((category) => category === categories[0])
        ? categories[0]
        : null
    if (!category) return null
    best = best.filter((_, index) => categories[index] === category)
    if (best.some(({ item }) => builtinTypeResolution(item.args[index]!)?.preferred))
      best = best.filter(({ item }) => builtinTypeResolution(item.args[index]!)?.preferred)
  }
  if (best.length !== 1) return null
  const selected = best[0]!
  if (!catalogScalarType(selected.item.result)) return null
  const collation = selected.item.args.some((type) => type === 'pg_catalog.anyarray')
    ? arrayCollations(args.map((arg) => arg.collation))
    : combineCollations(args.map((arg) => arg.collation))
  if (collation?.explicit && collation.identity === 'conflict') return null
  if (
    requireCollation &&
    selected.item.args.some((type) =>
      ['pg_catalog.name', 'pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(
        type,
      ),
    ) &&
    !providerCollationAssumed(selected.signature, collation) &&
    !supportsBoundTextCallableCollation(selected.signature, collation)
  )
    return null
  const operands = args.map((arg, index) =>
    selected.item.args[index] === 'pg_catalog.record' && arg.literal?.kind === 'string'
      ? {
          kind: 'text-to-composite' as const,
          type: concrete('pg_catalog.record', index)! as ScalarType,
          conversions: [],
          anonymous: true as const,
          literal: true as const,
          operand: {
            kind: 'certain' as const,
            expression: {
              kind: 'text' as const,
              type: 'pg_catalog.text' as const,
              value: arg.literal.value,
            },
          },
        }
      : implicitOperand(
          arg,
          arrayElementBaseType(concrete(selected.item.args[index]!, index)!) as ScalarType,
          definition,
        ),
  )
  return operands.every((value): value is EvalExpression => value !== null)
    ? { ...selected, operands, collation, enum: definition }
    : null
}

const callDefaultCollation = (
  signature: string,
  collation?: BoundCollation,
): {
  collationDefault?: true
  collationResolved?: true
  collationAbsent?: true
  collationConflict?: true
  collationNondeterministic?: true
} => {
  const metadata = builtinMetadata(signature)
  // Implicit collations that disagree leave the call without one, which the server reports only
  // once a call needs it; a nondeterministic collation is rejected the same way by calls that
  // cannot honor it.
  const conflict =
    collation?.identity === 'conflict' && !collation.explicit
      ? { collationConflict: true as const }
      : collation?.nondeterministic
        ? { collationNondeterministic: true as const }
        : {}
  if (isCollationMetadataCallable(metadata))
    return {
      ...(collation?.default ? { collationDefault: true as const } : {}),
      ...(collation && collation.identity !== 'conflict'
        ? { collationResolved: true as const }
        : {}),
      ...(collation?.identity === 'conflict' && !collation.explicit
        ? { collationAbsent: true as const }
        : {}),
    }
  return collation?.default &&
    (isTextOrderingCallable(signature) ||
      isCtypeCallable(signature) ||
      metadata.args.includes('pg_catalog.anyarray') ||
      metadata.args.includes('pg_catalog.anycompatiblearray') ||
      isRegexArrayCallable(signature) ||
      isTemporalTimestampFormatting(metadata) ||
      isTemporalTemplateParsing(metadata))
    ? { collationDefault: true, ...conflict }
    : conflict
}

const arrayCollations = (
  values: readonly (BoundCollation | undefined)[],
): BoundCollation | undefined => {
  const normalized = values.map((value) =>
    value?.default ? { ...value, identity: 'default' } : value,
  )
  const combined = combineCollations(normalized)
  return combined?.default &&
    combined.identity !== 'conflict' &&
    normalized.some((value) => value?.default && value.kind === 'C')
    ? { ...combined, kind: 'C' }
    : combined
}

const arrayElementCollation = (
  type: ArrayElementType,
  operand?: Bound,
): BoundCollation | undefined => {
  let base = arrayElementBaseType(type)
  while (base.startsWith('array:')) base = arrayElementBaseType(base.slice(6))
  const collation = builtinTypeComparison(
    base.startsWith('enum:') ? 'pg_catalog.anyenum' : base,
  )?.collation
  if (!collation) return undefined
  const inherited =
    operand?.type !== null || operand?.collation?.explicit ? operand?.collation : undefined
  if (inherited) return inherited
  return collation === 'pg_catalog."C"' ? { kind: 'C', identity: 'C' } : defaultCollation
}

// A NULL literal, as written or cast.
const nullConstant = (node: unknown): boolean => {
  const wrapper = fields(node)
  const cast = fields(wrapper?.['TypeCast'])
  if (cast) return nullConstant(cast['arg'])
  return fields(wrapper?.['A_Const'])?.['isnull'] === true
}

const containsSubLink = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(containsSubLink)
  const wrapper = fields(node)
  return (
    wrapper !== null &&
    (wrapper['SubLink'] !== undefined || Object.values(wrapper).some(containsSubLink))
  )
}

const containsColumn = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(containsColumn)
  const wrapper = fields(node)
  return (
    wrapper !== null &&
    (wrapper['ColumnRef'] !== undefined || Object.values(wrapper).some(containsColumn))
  )
}

// An expression as a value of whatever type it binds to, over the given columns. With parse facts,
// the tree also records what PostgreSQL's parser builds that evaluation does not read.
export function bindCatalogValue(
  root: unknown,
  columns: readonly CheckColumn[] = [],
  catalog: {
    enums?: readonly EnumInfo[]
    domains?: readonly DomainInfo[]
    rangeTypes?: readonly RangeTypeInfo[]
    compositeGraph?: CompositeTypeGraph
  } = {},
  // `routines` names the deployment's routines a call may resolve to, read only with parse facts;
  // `user` the role the value is computed as, where the catalog names it; `schema` what
  // current_schema gives where it is computed, where that is known.
  options: {
    parseFacts?: boolean
    routines?: RoutineResolver
    user?: string | null
    schema?: { readonly name: string | null } | null
  } = {},
): { expression: EvalBoolExpression; inputs: readonly string[]; type: ScalarType | null } {
  const outerParseFacts = parseFacts
  const outerRoutines = parseRoutines
  const outerUser = runningUser
  const outerSchema = runningSchema
  parseFacts = options.parseFacts === true
  parseRoutines = parseFacts ? options.routines : undefined
  runningUser = options.user ?? null
  runningSchema = options.schema ?? null
  try {
    return bindCatalogValueTree(root, columns, catalog)
  } finally {
    parseFacts = outerParseFacts
    parseRoutines = outerRoutines
    runningUser = outerUser
    runningSchema = outerSchema
  }
}

function bindCatalogValueTree(
  root: unknown,
  columns: readonly CheckColumn[],
  catalog: {
    enums?: readonly EnumInfo[]
    domains?: readonly DomainInfo[]
    rangeTypes?: readonly RangeTypeInfo[]
    compositeGraph?: CompositeTypeGraph
  },
): { expression: EvalBoolExpression; inputs: readonly string[]; type: ScalarType | null } {
  const bound = bindCatalogCheck(
    columns,
    root,
    [],
    catalog.enums,
    catalog.domains,
    [],
    'source',
    undefined,
    undefined,
    undefined,
    undefined,
    catalog.rangeTypes,
    catalog.compositeGraph,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'value',
  )
  return { ...bound, type: bound.type ?? null }
}

// A tree whose binding met errors the server raises while it parses: the one it raises first,
// after the literals the parser reads before it, where every part analysed before it binds and
// the order is told; otherwise not bound.
function parseFailed<T extends { expression: EvalBoolExpression; inputs: readonly string[] }>(
  root: unknown,
  failures: ReadonlyMap<unknown, ParseFailure>,
  bound: T,
  bindPart: (part: unknown) => EvalBoolExpression | null,
): T {
  const unbound = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(unbound)
    const record = fields(node)
    return (
      record !== null && (record['kind'] === 'uncertain' || Object.values(record).some(unbound))
    )
  }
  const order =
    parseOrder(root, failures, bound.expression, bindPart) ??
    (unbound(bound.expression) ? null : firstParseFailure(root, failures))
  const first = order?.failure ? { failure: order.failure, literals: order.literals } : null
  return {
    ...bound,
    expression: first
      ? {
          kind: 'parse-error',
          ...first.failure,
          ...(first.literals.length ? { literals: first.literals } : {}),
        }
      : { kind: 'uncertain' },
    inputs: [],
  }
}

// The literal fields of an A_Const the parser reads as a value of a type: a string, which the
// node it is an operand of coerces, and a decimal or bit string, which make_const reads.
const readLiteral = (constant: Fields): 'coerced' | 'made' | null =>
  'sval' in constant ? 'coerced' : 'fval' in constant || 'bsval' in constant ? 'made' : null

const items = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : (strictList(value) ?? [])
const strictList = (value: unknown): unknown[] | null => {
  const list = fields(fields(value)?.['List'])?.['items']
  return Array.isArray(list) ? list : null
}

const present = (value: unknown): boolean =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)

const operatorNode = (name: string, lexpr: unknown, rexpr: unknown): Fields => ({
  A_Expr: { kind: 'AEXPR_OP', name: [{ String: { sval: name } }], lexpr, rexpr },
})
const castTo = (type: string, arg: unknown): Fields => ({
  TypeCast: {
    arg,
    typeName: {
      names: [{ String: { sval: 'pg_catalog' } }, { String: { sval: type } }],
      typemod: -1,
    },
  },
})
const booleanCast = (arg: unknown): Fields => castTo('bool', arg)

// The type transformXmlExpr coerces an argument of an XML function to at once, by its position;
// null for one it leaves as it is.
function xmlArgumentType(op: string, index: number): string | null {
  switch (op) {
    case 'IS_XMLCONCAT':
    case 'IS_XMLFOREST':
    case 'IS_DOCUMENT':
      return 'xml'
    case 'IS_XMLPARSE':
      return index === 0 ? 'text' : 'bool'
    case 'IS_XMLPI':
      return 'text'
    case 'IS_XMLROOT':
      return index === 0 ? 'xml' : index === 1 ? 'text' : 'int4'
  }
  return null
}

// transformAExprBetween's rewriting of a range test into comparisons, each over the operand as
// written.
function betweenComparisons(kind: string, operand: unknown, bounds: unknown[]): Fields | null {
  if (bounds.length !== 2) return null
  const [low, high] = bounds as [unknown, unknown]
  const bool = (boolop: string, args: unknown[]): Fields => ({ BoolExpr: { boolop, args } })
  switch (kind) {
    case 'AEXPR_BETWEEN':
      return bool('AND_EXPR', [operatorNode('>=', operand, low), operatorNode('<=', operand, high)])
    case 'AEXPR_NOT_BETWEEN':
      return bool('OR_EXPR', [operatorNode('<', operand, low), operatorNode('>', operand, high)])
    case 'AEXPR_BETWEEN_SYM':
      return bool('OR_EXPR', [
        bool('AND_EXPR', [operatorNode('>=', operand, low), operatorNode('<=', operand, high)]),
        bool('AND_EXPR', [operatorNode('>=', operand, high), operatorNode('<=', operand, low)]),
      ])
    case 'AEXPR_NOT_BETWEEN_SYM':
      return bool('AND_EXPR', [
        bool('OR_EXPR', [operatorNode('<', operand, low), operatorNode('>', operand, high)]),
        bool('OR_EXPR', [operatorNode('<', operand, high), operatorNode('>', operand, low)]),
      ])
  }
  return null
}

// The name a FROM item gives a table it reads without a schema, which may be a WITH query's.
const unqualifiedRelation = (record: Fields): string | null =>
  typeof record['relname'] === 'string' && record['schemaname'] === undefined
    ? record['relname']
    : null

// The WITH queries a node references by name, where no WITH clause inside it holding the name
// captures the reference (`inner`, innermost first), as makeDependencyGraphWalker finds them: a
// recursive WITH clause's names are visible to all its queries and to its statement, a plain
// one's to the queries after each and to its statement. A WITH query is read through its query
// alone.
function withReferences(
  node: unknown,
  inner: readonly (readonly string[])[],
  found: (name: string) => void,
): void {
  if (Array.isArray(node)) return node.forEach((item) => withReferences(item, inner, found))
  const record = fields(node)
  if (!record) return
  const relation = unqualifiedRelation(record)
  if (relation !== null) {
    if (!inner.some((names) => names.includes(relation))) found(relation)
    return
  }
  if (typeof record['ctename'] === 'string') return withReferences(record['ctequery'], inner, found)
  const withClause = fields(record['withClause'])
  let within = inner
  if (withClause) {
    const ctes = items(withClause['ctes']).map((cte) => fields(fields(cte)?.['CommonTableExpr']))
    const names = ctes.map((cte) => String(cte?.['ctename']))
    const visible: string[] = present(withClause['recursive']) ? [...names] : []
    within = [visible, ...inner]
    for (const [at, cte] of ctes.entries()) {
      withReferences(cte?.['ctequery'], within, found)
      if (!present(withClause['recursive'])) visible.push(names[at]!)
    }
  }
  for (const [key, value] of Object.entries(record))
    if (key !== 'withClause') withReferences(value, within, found)
}

// Where a recursive reference stands, as checkWellFormedRecursionWalker tells it: only in the
// recursive term, outside a subquery, the nullable side of an outer join, INTERSECT ALL and
// EXCEPT, is it allowed; each other place has the message recursion_errormsgs gives it.
type RecursionContext = 'ok' | 'nonrecursive' | 'subquery' | 'outer join' | 'INTERSECT' | 'EXCEPT'

const invalidRecursion = (message: string): ParseFailure => ({ state: '42P19', message })
const notImplemented = (message: string): ParseFailure => ({ state: '0A000', message })

// The error checkWellFormedRecursionWalker raises over a node for the recursive query `name`,
// counting the references it allows in `count`; null where it raises none. `inner` are the names
// of the WITH clauses inside the query that capture a reference, innermost first.
function recursionFailure(
  node: unknown,
  name: string,
  context: RecursionContext,
  inner: readonly (readonly string[])[],
  count: { references: number },
): ParseFailure | null {
  const walk = (child: unknown, within = context, names = inner): ParseFailure | null =>
    recursionFailure(child, name, within, names, count)
  const each = (values: readonly unknown[], within = context, names = inner) => {
    for (const value of values) {
      const failure = walk(value, within, names)
      if (failure) return failure
    }
    return null
  }
  if (Array.isArray(node)) return each(node)
  const record = fields(node)
  if (!record) return null
  const relation = unqualifiedRelation(record)
  if (relation !== null) {
    if (inner.some((names) => names.includes(relation)) || relation !== name) return null
    if (context === 'ok')
      return ++count.references > 1
        ? invalidRecursion(`recursive reference to query "${name}" must not appear more than once`)
        : null
    return invalidRecursion(
      context === 'nonrecursive'
        ? `recursive reference to query "${name}" must not appear within its non-recursive term`
        : `recursive reference to query "${name}" must not appear within ${context === 'subquery' ? 'a subquery' : context === 'outer join' ? 'an outer join' : context}`,
    )
  }
  if (typeof record['ctename'] === 'string') return walk(record['ctequery'])
  const statement = fields(record['SelectStmt'])
  if (statement) return walk(statement)
  if (typeof record['op'] === 'string' && 'limitOption' in record) {
    // A SELECT: its WITH clause's queries under the names they make visible, then the rest.
    const withClause = fields(record['withClause'])
    let within = inner
    if (withClause) {
      const ctes = items(withClause['ctes']).map((cte) => fields(fields(cte)?.['CommonTableExpr']))
      const names = ctes.map((cte) => String(cte?.['ctename']))
      const visible: string[] = present(withClause['recursive']) ? [...names] : []
      within = [visible, ...inner]
      for (const [at, cte] of ctes.entries()) {
        const failure = walk(cte?.['ctequery'], context, within)
        if (failure) return failure
        if (!present(withClause['recursive'])) visible.push(names[at]!)
      }
    }
    // checkWellFormedSelectStmt.
    const rest = Object.entries(record).flatMap(([key, value]) =>
      key === 'withClause' ? [] : [value],
    )
    const op = record['op']
    if (context !== 'ok' || op === 'SETOP_NONE' || op === 'SETOP_UNION')
      return each(rest, context, within)
    const tail = () =>
      each(
        ['sortClause', 'limitOffset', 'limitCount', 'lockingClause'].map((key) => record[key]),
        context,
        within,
      )
    const all = record['all'] === true
    if (op === 'SETOP_INTERSECT')
      return each([record['larg'], record['rarg']], all ? 'INTERSECT' : context, within) ?? tail()
    return (
      walk(record['larg'], all ? 'EXCEPT' : context, within) ??
      walk(record['rarg'], 'EXCEPT', within) ??
      tail()
    )
  }
  const join = fields(record['JoinExpr'])
  if (join) {
    // The nullable side of an outer join may not hold the reference.
    const type = join['jointype']
    const outer = context === 'ok' ? 'outer join' : context
    const left = type === 'JOIN_FULL' || type === 'JOIN_RIGHT' ? outer : context
    const right = type === 'JOIN_FULL' || type === 'JOIN_LEFT' ? outer : context
    return walk(join['larg'], left) ?? walk(join['rarg'], right) ?? walk(join['quals'])
  }
  const subLink = fields(record['SubLink'])
  if (subLink) return walk(subLink['subselect'], 'subquery') ?? walk(subLink['testexpr'])
  return each(Object.values(record))
}

// The error transformWithClause raises before it analyses any of a WITH clause's queries: a name
// given twice; for a recursive one, two queries that reference each other (TopologicalSort) or a
// query that references itself not as checkWellFormedRecursion requires, met in the order the
// sort gives. Otherwise the order it analyses the queries in: as written, or for a recursive one,
// as makeDependencyGraph finds the queries each references and TopologicalSort brings forward, at
// each position, the first query whose references are all before it, swapping it with the one
// there.
function withClauseOrder(
  ctes: readonly unknown[],
  recursive: boolean,
): { readonly order: unknown[] } | { readonly failure: ParseFailure } {
  const expressions = ctes.map((cte) => fields(fields(cte)?.['CommonTableExpr']))
  const names = expressions.map((cte) => String(cte?.['ctename']))
  for (const [at, name] of names.entries())
    if (names.indexOf(name, at + 1) >= 0)
      return {
        failure: { state: '42712', message: `WITH query name "${name}" specified more than once` },
      }
  if (!recursive) return { order: [...ctes] }
  const self = names.map(() => false)
  const sorted = expressions.map((cte, id) => {
    const depends = new Set<number>()
    withReferences(cte?.['ctequery'], [], (name) => {
      const at = names.indexOf(name)
      if (at === id) self[id] = true
      else if (at >= 0) depends.add(at)
    })
    return { cte: ctes[id], id, depends }
  })
  for (let position = 0; position < sorted.length; position++) {
    const free = sorted.findIndex((item, at) => at >= position && item.depends.size === 0)
    if (free < 0)
      return { failure: notImplemented('mutual recursion between WITH items is not implemented') }
    ;[sorted[position], sorted[free]] = [sorted[free]!, sorted[position]!]
    for (const item of sorted.slice(position + 1)) item.depends.delete(sorted[position]!.id)
  }
  // checkWellFormedRecursion: a self-referencing query is a UNION, whose WITH clause does not
  // reference it, without ORDER BY, OFFSET, LIMIT or locking atop it, whose non-recursive term
  // does not reference it and whose recursive term references it once.
  for (const { id } of sorted) {
    if (!self[id]) continue
    const name = names[id]!
    const query = fields(expressions[id]?.['ctequery'])
    const statement = fields(query?.['SelectStmt'])
    if (!statement)
      return {
        failure: invalidRecursion(
          `recursive query "${name}" must not contain data-modifying statements`,
        ),
      }
    if (statement['op'] !== 'SETOP_UNION')
      return {
        failure: invalidRecursion(
          `recursive query "${name}" does not have the form non-recursive-term UNION [ALL] recursive-term`,
        ),
      }
    const count = { references: 0 }
    const withClause = fields(statement['withClause'])
    const inWith = withClause && recursionFailure(withClause['ctes'], name, 'subquery', [], count)
    if (inWith) return { failure: inWith }
    const decoration = (
      [
        ['sortClause', 'ORDER BY'],
        ['limitOffset', 'OFFSET'],
        ['limitCount', 'LIMIT'],
        ['lockingClause', 'FOR UPDATE/SHARE'],
      ] as const
    ).find(([key]) => present(statement[key]))
    if (decoration)
      return { failure: notImplemented(`${decoration[1]} in a recursive query is not implemented`) }
    const failure =
      recursionFailure(statement['larg'], name, 'nonrecursive', [], { references: 0 }) ??
      recursionFailure(statement['rarg'], name, 'ok', [], { references: 0 })
    if (failure) return { failure }
  }
  return { order: sorted.map((item) => item.cte) }
}

// FRAMEOPTION_RANGE, FRAMEOPTION_ROWS, FRAMEOPTION_GROUPS, FRAMEOPTION_START_OFFSET and
// FRAMEOPTION_END_OFFSET among a window definition's frame options, and FRAMEOPTION_DEFAULTS, a
// window without a frame clause.
const frameRange = 0x2,
  frameRows = 0x4,
  frameGroups = 0x8,
  frameStartOffset = 0x800 | 0x2000,
  frameEndOffset = 0x1000 | 0x4000,
  frameDefaults = 0x422

// The B-tree family and input type a RANGE frame's ORDER BY key is ordered by.
type RangeOrdering = { readonly family: string; readonly input: string }

// The in_range functions a B-tree family registers for an input type, in the order of their
// offset types' OIDs; null where no class of the family has that input type.
const builtinBtreeInRanges = (family: string, input: string) =>
  Object.values(PG18_BTREE_IN_RANGE).find(
    (entry) => entry.family === family && entry.input === input,
  )?.inRange ?? null

// A raw tree without the positions of its nodes in the text.
const withoutLocations = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(withoutLocations)
  const record = fields(node)
  return record
    ? Object.fromEntries(
        Object.entries(record)
          .filter(([key]) => key !== 'location')
          .map(([key, value]) => [key, withoutLocations(value)]),
      )
    : node
}

// Whether can_coerce_type coerces a value of one builtin scalar type to another in an implicit
// context: the same type, or an implicit cast of pg_cast; null for a type that is not a builtin
// scalar.
const implicitlyCoercible = (source: string, target: string): boolean | null => {
  if (source === target) return true
  if (!(source in PG18_TYPE_NAMES) || source.startsWith('array:')) return null
  return builtinCast(source, target)?.context === 'i'
}

// The operator forms transformExpr builds through make_op, or make_scalar_array_op and
// make_distinct_op, which coerce both operands once both are analysed.
const operatorKinds: ReadonlySet<string> = new Set([
  'AEXPR_OP',
  'AEXPR_OP_ANY',
  'AEXPR_OP_ALL',
  'AEXPR_DISTINCT',
  'AEXPR_NOT_DISTINCT',
  'AEXPR_NULLIF',
  'AEXPR_LIKE',
  'AEXPR_ILIKE',
  'AEXPR_SIMILAR',
])

// The order transformExpr reads the literals of the tree in, and the parse failure it raises
// first, if any: make_const reads a decimal or a bit string where it meets one; a string literal is
// read where the node it is an operand of is built, after all its operands (make_fn_arguments,
// coerce_to_common_type, coerce_to_boolean), and a cast's target type, with its modifiers, is
// resolved before its operand is analysed. Each point that reads literals is a part of the tree
// that binds on its own, whose literals are all read by then; a literal read before is not read
// again. The literals are those read before the failure, or every one where none fails. Null
// where the tree holds a node this does not order that holds a failure or a literal the parser
// reads, or where a part's literals do not stand in the binding of the whole.
function parseOrder(
  root: unknown,
  failures: ReadonlyMap<unknown, ParseFailure>,
  whole: EvalBoolExpression,
  bindPart: (part: unknown) => EvalBoolExpression | null,
): { failure: ParseFailure | null; literals: EvalExpression[] } | null {
  const failing = (node: unknown): ParseFailure | undefined => {
    const cast = fields(fields(node)?.['TypeCast'])
    return cast ? failures.get(fields(cast['typeName'])?.['typmods']) : undefined
  }
  // Whether a part holds a literal the parser reads or a failing modifier; a cast's type name is
  // no part of the expression.
  const holdsEvent = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(holdsEvent)
    const record = fields(node)
    if (!record) return false
    if (failing(node)) return true
    const constant = fields(record['A_Const'])
    if (constant) return readLiteral(constant) !== null
    return Object.entries(record).some(([key, value]) => key !== 'typeName' && holdsEvent(value))
  }
  // Every failure the binding met stands in the tree as written.
  const found = new Set<unknown>()
  const find = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(find)
    const record = fields(node)
    if (!record) return
    const modifiers = fields(fields(record['TypeCast'])?.['typeName'])?.['typmods']
    if (failures.has(modifiers)) found.add(modifiers)
    Object.values(record).forEach(find)
  }
  find(root)
  if (found.size !== failures.size) return null
  // A point, the parts of its binding whose literals it reads before the others, and the FROM
  // lists of the subqueries it stands in, innermost last.
  type Point = {
    node: unknown
    first?: (part: EvalBoolExpression) => unknown[] | null
    scope: readonly unknown[][]
  }
  const points: Point[] = []
  let scope: readonly unknown[][] = []
  const point = (node: unknown, first?: Point['first'], within = scope) =>
    points.push({ node, ...(first ? { first } : {}), scope: within })
  // The window definitions of each query the walk stands in, innermost last, which
  // transformWindowDefinitions analyses once the rest of its query is.
  const windows: unknown[][] = []
  let failure: ParseFailure | null = null
  let refused = false
  // The parts analysed whole before the failure, each with the FROM lists it stands in, and the
  // casts around it, whose target types transformTypeCast resolves before their operands; and
  // whether a relation was looked up before it.
  const completed: { node: unknown; scope: readonly unknown[][] }[] = []
  const casts: unknown[] = []
  let around: unknown[] = []
  let relations = false
  const fail = (raised: ParseFailure): void => {
    failure = raised
    around = [...casts]
  }
  // A part as the output of the FROM lists of the subqueries it stands in, innermost last.
  const inScope = (inner: unknown, within: readonly unknown[][]): unknown =>
    within.reduceRight<unknown>(
      (value, fromClause) => ({
        SubLink: {
          subLinkType: 'EXPR_SUBLINK',
          subselect: {
            SelectStmt: {
              targetList: [{ ResTarget: { val: value } }],
              fromClause,
              limitOption: 'LIMIT_OPTION_DEFAULT',
              op: 'SETOP_NONE',
            },
          },
        },
      }),
      inner,
    )
  // The literals the parser computes in a part, in the order its binding holds them: the part
  // bound on its own, or, where it reads the columns of the subqueries it stands in, bound as the
  // output of those subqueries' FROM lists, less what the same subqueries hold around a NULL.
  const partLiterals = (
    node: unknown,
    within: readonly unknown[][],
    first?: Point['first'],
  ): unknown[] | null => {
    const own = bindPart(node)
    const wrap = (inner: unknown): unknown => inScope(inner, within)
    const part = own ?? (within.length > 0 ? bindPart(wrap(node)) : null)
    if (part === null) return null
    const leading = first ? first(part) : []
    if (leading === null) return null
    const found = [...parsedLiterals(leading), ...parsedLiterals(part)]
    if (own !== null) return found
    const base = bindPart(wrap({ A_Const: { isnull: true } }))
    if (base === null) return null
    const around = new Map<string, number>()
    for (const literal of parsedLiterals(base))
      around.set(literalKey(literal), (around.get(literalKey(literal)) ?? 0) + 1)
    return found.filter((literal) => {
      const count = around.get(literalKey(literal)) ?? 0
      if (count === 0) return true
      around.set(literalKey(literal), count - 1)
      return false
    })
  }
  // A node that binds on its own without a literal the parser computes reads nothing that fails.
  const unordered = (node: unknown): boolean => {
    if (!holdsEvent(node)) return false
    const literals = partLiterals(node, scope)
    if (literals === null || literals.length > 0) refused = true
    return false
  }
  const stopped = () => failure !== null || refused
  // Analyses the node, giving whether its value is a string literal its parent coerces.
  const walk = (node: unknown): boolean => {
    if (stopped()) return false
    const mark = completed.length
    const coerced = analyse(node)
    if (!stopped()) completed.splice(mark, completed.length - mark, { node, scope })
    return coerced
  }
  const analyse = (node: unknown): boolean => {
    const wrapper = fields(node)
    if (!wrapper) return false
    const constant = fields(wrapper['A_Const'])
    if (constant) {
      const read = readLiteral(constant)
      if (read === 'made') point(node)
      return read === 'coerced'
    }
    if (wrapper['ColumnRef'] || wrapper['ParamRef'] || wrapper['SQLValueFunction']) return false
    const collate = fields(wrapper['CollateClause'])
    if (collate) return walk(collate['arg'])
    const cast = fields(wrapper['TypeCast'])
    if (cast) {
      const failed = failing(node)
      if (failed) {
        fail(failed)
        return false
      }
      const array = fields(fields(cast['arg'])?.['A_ArrayExpr'])
      const rowArg = fields(fields(cast['arg'])?.['RowExpr'])
      // transformArrayExpr coerces an ARRAY's elements as it completes, to the cast's element
      // type where the cast gives one; coerce_record_to_complex coerces a row's fields in turn.
      casts.push(node)
      const coerced = array
        ? walkArray(array, cast['typeName'])
        : rowArg
          ? walkFields(rowArg)
          : walk(cast['arg'])
      casts.pop()
      if (coerced && !stopped()) point(node)
      return false
    }
    const rowNode = fields(wrapper['RowExpr'])
    // transformRowExpr leaves a string field unknown for what the row stands in to coerce, which
    // coerce_record_to_complex does field by field where it is converted to a composite type.
    if (rowNode) return walkFields(rowNode)
    const subLink = fields(wrapper['SubLink'])
    if (subLink) {
      // transformSubLink analyses the subquery, then the operand it compares with each row,
      // through make_op, a row's fields in turn.
      walkSelect(subLink['subselect'])
      if (subLink['testexpr'] === undefined) return false
      if (walk(subLink['testexpr']) && !stopped()) point(node)
      return false
    }
    const array = fields(wrapper['A_ArrayExpr'])
    if (array) {
      if (walkArray(array) && !stopped()) point(node)
      return false
    }
    const expression = fields(wrapper['A_Expr'])
    if (expression) {
      const kind = String(expression['kind'])
      const between = betweenComparisons(kind, expression['lexpr'], items(expression['rexpr']))
      if (between) return walk(between)
      const row = (side: unknown) => fields(fields(side)?.['RowExpr'])
      // A row's fields analysed in turn, each with whether it is a string literal.
      const analysed = (rowNode: Fields) => {
        const nodes = items(rowNode['args'])
        return { nodes, strings: nodes.map(walk) }
      }
      // Each pair of two analysed rows' fields compared in turn; false where their lengths differ.
      const pairs = (
        lefts: ReturnType<typeof analysed>,
        rights: ReturnType<typeof analysed>,
        pairKind: string,
      ): boolean => {
        if (lefts.nodes.length !== rights.nodes.length) return false
        lefts.nodes.forEach((left, index) => {
          if (!stopped() && (lefts.strings[index] || rights.strings[index]))
            point({
              A_Expr: {
                kind: pairKind,
                name: expression['name'],
                lexpr: left,
                rexpr: rights.nodes[index],
              },
            })
        })
        return true
      }
      if (kind === 'AEXPR_IN') {
        // transformAExprIn analyses the operand, then each item. The items without a column, where
        // more than one has a common type with an array type, it puts in an array coerced to that
        // type before make_scalar_array_op coerces the operand; it compares each other item
        // through make_op, coercing the operand, then the item. A row operand it compares with a
        // row item through make_row_comparison_op, pair by pair, once every item is analysed.
        const operand = expression['lexpr']
        const operandRow = row(operand)
        if (operandRow) {
          const lefts = analysed(operandRow)
          const list = items(expression['rexpr'])
          const analyses = list.map((item) => {
            const itemRow = row(item)
            return itemRow ? analysed(itemRow) : walk(item)
          })
          for (const [at, item] of list.entries()) {
            if (stopped()) return false
            const analysis = analyses[at]!
            if (typeof analysis !== 'boolean') {
              if (!pairs(lefts, analysis, 'AEXPR_OP')) return unordered(node)
            } else if (lefts.strings.some(Boolean) || analysis)
              point({
                A_Expr: { kind: 'AEXPR_OP', name: expression['name'], lexpr: operand, rexpr: item },
              })
          }
          return false
        }
        const left = walk(operand)
        const list = items(expression['rexpr'])
        const strings = list.map(walk)
        if (stopped()) return false
        if (left || strings.some(Boolean)) point(node, arrayItems)
        return false
      }
      const leftRow = row(expression['lexpr']),
        rightRow = row(expression['rexpr'])
      if (
        (kind === 'AEXPR_OP' || kind === 'AEXPR_DISTINCT' || kind === 'AEXPR_NOT_DISTINCT') &&
        leftRow &&
        rightRow
      ) {
        // transformAExprOp and transformAExprDistinct analyse both rows' fields, then
        // make_row_comparison_op and make_row_distinct_op compare each pair in turn.
        const lefts = analysed(leftRow)
        const rights = analysed(rightRow)
        if (stopped()) return false
        if (!pairs(lefts, rights, kind === 'AEXPR_OP' ? kind : 'AEXPR_DISTINCT'))
          return unordered(node)
        return false
      }
      const scalarSubLink = fields(fields(expression['rexpr'])?.['SubLink'])
      if (kind === 'AEXPR_OP' && leftRow && scalarSubLink?.['subLinkType'] === 'EXPR_SUBLINK') {
        // transformAExprOp makes a row compared with a scalar subquery a ROWCOMPARE sublink,
        // which transformSubLink analyses as it does ANY: the subquery, then the row's fields,
        // compared with its columns pair by pair through make_row_comparison_op.
        walkSelect(scalarSubLink['subselect'])
        if (walkFields(leftRow) && !stopped()) point(node)
        return false
      }
      if (!operatorKinds.has(kind)) return unordered(node)
      const left = expression['lexpr'] === undefined ? false : walk(expression['lexpr'])
      const right = walk(expression['rexpr'])
      if ((left || right) && !stopped()) point(node)
      return false
    }
    const logic = fields(wrapper['BoolExpr'])
    if (logic) {
      for (const arg of items(logic['args'])) if (walk(arg) && !stopped()) point(booleanCast(arg))
      return false
    }
    const test = fields(wrapper['BooleanTest'])
    if (test) {
      if (walk(test['arg']) && !stopped()) point(booleanCast(test['arg']))
      return false
    }
    const nullTest = fields(wrapper['NullTest'])
    if (nullTest) {
      // The operand may be of any type, so a string literal stays unknown.
      walk(nullTest['arg'])
      return false
    }
    const call = fields(wrapper['FuncCall'])
    if (call) {
      const args = items(call['args'])
      if (
        ['agg_order', 'agg_filter', 'agg_within_group', 'agg_star', 'agg_distinct'].some((key) =>
          present(call[key]),
        )
      )
        return unordered(node)
      const over = fields(call['over'])
      if (call['over'] !== undefined) {
        // transformWindowFuncCall leaves a window of its own for transformWindowDefinitions; one
        // naming a window of the query adds nothing.
        if (!over || windows.length === 0) return unordered(node)
        if (windowParts(over) || over['refname'] !== undefined) windows.at(-1)!.push(over)
        let coerced = false
        for (const arg of args) coerced = walk(arg) || coerced
        if (stopped()) return false
        if (coerced) point({ FuncCall: { ...call, over: undefined } })
        // A call over a window of the query's WINDOW clause finds it there once its arguments
        // are analysed.
        const name = over['name']
        if (
          over['refname'] === undefined &&
          !windowParts(over) &&
          typeof name === 'string' &&
          !(windows.at(-1) as Fields[]).some((definition) => definition['name'] === name)
        )
          fail({ state: '42704', message: `window "${name}" does not exist` })
        return false
      }
      // make_fn_arguments coerces the arguments as written, a named one's value in its place and
      // a VARIADIC array as the last.
      let coerced = false
      for (const arg of args) {
        const named = fields(fields(arg)?.['NamedArgExpr'])
        coerced = walk(named ? named['arg'] : arg) || coerced
      }
      if (coerced && !stopped()) point(node)
      return false
    }
    const list = fields(wrapper['CoalesceExpr']) ?? fields(wrapper['MinMaxExpr'])
    if (list) {
      let coerced = false
      for (const arg of items(list['args'])) coerced = walk(arg) || coerced
      if (coerced && !stopped()) point(node)
      return false
    }
    const xml = fields(wrapper['XmlExpr'])
    if (xml) {
      const op = String(xml['op'])
      if (op === 'IS_XMLSERIALIZE') return unordered(node)
      // Its named arguments are analysed first, and left as they are.
      for (const named of items(xml['named_args']))
        walk(fields(fields(named)?.['ResTarget'])?.['val'])
      items(xml['args']).forEach((arg, index) => {
        const type = xmlArgumentType(op, index)
        if (walk(arg) && type !== null && !stopped()) point(castTo(type, arg))
      })
      return false
    }
    const conditional = fields(wrapper['CaseExpr'])
    if (conditional) {
      const subject = conditional['arg']
      // An untyped subject is coerced to text, which reads every string.
      if (subject !== undefined) walk(subject)
      const results: boolean[] = []
      for (const item of items(conditional['args'])) {
        const when = fields(fields(item)?.['CaseWhen'])
        if (!when) return unordered(node)
        // A simple CASE compares its subject with each value through make_op.
        if (walk(when['expr']) && !stopped())
          point(
            subject === undefined
              ? booleanCast(when['expr'])
              : operatorNode('=', subject, when['expr']),
          )
        results.push(walk(when['result']))
      }
      const otherwise =
        conditional['defresult'] === undefined ? false : walk(conditional['defresult'])
      if (stopped()) return false
      // coerce_to_common_type converts the default result before the others.
      if (otherwise && results.some(Boolean))
        point(node, (part) => {
          const value = part.kind === 'eval-scalar' ? part.expression : null
          return value?.kind === 'case' ? [value.otherwise] : null
        })
      else if (otherwise || results.some(Boolean)) point(node)
      return false
    }
    const indirection = fields(wrapper['A_Indirection'])
    if (indirection) {
      // transformIndirection analyses the value it subscripts, then each subscript in turn, the
      // lower bound first, as the subscript handler of the container's type transforms it:
      // array_subscript_transform, an array's and a fixed-length type's, coerces each to int4 as
      // it analyses it, and jsonb_subscript_transform a string to text, which reads it without
      // failing. A string has no type to subscript, and a field selection reads nothing.
      if (walk(indirection['arg'])) return unordered(node)
      const steps = items(indirection['indirection'])
      for (const [at, step] of steps.entries()) {
        const indices = fields(fields(step)?.['A_Indices'])
        if (!indices) continue
        for (const bound of [indices['lidx'], indices['uidx']]) {
          if (bound === undefined || !walk(bound) || stopped()) continue
          const container = partType(
            at === 0
              ? indirection['arg']
              : { A_Indirection: { arg: indirection['arg'], indirection: steps.slice(0, at) } },
          )
          const handler = container?.startsWith('array:')
            ? 'array_subscript_handler'
            : container
              ? builtinTypeResolution(container)?.subscript
              : null
          if (handler === 'array_subscript_handler' || handler === 'raw_array_subscript_handler')
            point(castTo('int4', bound))
          else if (handler !== 'jsonb_subscript_handler') return unordered(node)
        }
      }
      return false
    }
    return unordered(node)
  }
  // The type of a part's value, bound on its own; null where it does not bind.
  const partType = (node: unknown): string | null => {
    const part = bindPart(node)
    if (part?.kind !== 'eval-scalar') return null
    const value = part.expression
    return value.kind === 'certain' ? value.expression.type : nodeType(value)
  }
  // The fields of a row, giving whether one is a string literal.
  const walkFields = (row: Fields): boolean => {
    let coerced = false
    for (const field of items(row['args'])) coerced = walk(field) || coerced
    return coerced
  }
  // transformSelectStmt's clauses in its order: a WITH clause's queries, the FROM items, the
  // output list, WHERE, HAVING, ORDER BY, GROUP BY, DISTINCT ON, OFFSET and LIMIT, then the
  // window definitions; a qualification and a count coerced as each is analysed. A set operation
  // analyses its queries in turn, coercing a string output of one of them to the type it shares
  // with the other once both are, then its ORDER BY and counts. VALUES analyses its lists row by
  // row, then coerces each column in turn. A clause this does not order makes the query one it
  // does not order.
  const walkSelect = (node: unknown, setArm = false): void => {
    // A set operation's queries are held without their node's name.
    const select = setArm ? fields(node) : fields(fields(node)?.['SelectStmt'])
    const distinct = items(select?.['distinctClause'])
    if (!select || present(select['intoClause'])) {
      unordered(node)
      return
    }
    const outer = scope
    const withClause = fields(select['withClause'])
    if (withClause) {
      // transformWithClause analyses a plain WITH's queries as written and a recursive one's
      // in the order their references sort them, raising an error before any where it finds
      // none. analyzeCTE coerces a CYCLE clause's mark values to their common type before it
      // analyses the query.
      const analysis = withClauseOrder(items(withClause['ctes']), present(withClause['recursive']))
      if ('failure' in analysis) return fail(analysis.failure)
      for (const cte of analysis.order) {
        const expression = fields(fields(cte)?.['CommonTableExpr'])
        const cycle = fields(expression?.['cycle_clause'])
        if (cycle) {
          const marks = [cycle['cycle_mark_value'], cycle['cycle_mark_default']]
          const strings = marks.map(walk)
          if (strings.some(Boolean) && !stopped()) point({ CoalesceExpr: { args: marks } })
        }
        const query = expression?.['ctequery']
        if (fields(query)?.['SelectStmt'] === undefined) unordered(query)
        else walkSelect(query)
      }
    }
    windows.push([])
    if (select['op'] !== 'SETOP_NONE') walkSetOperation(select)
    else if (present(select['valuesLists'])) {
      // The lists' values, row by row, then each column coerced to its common type, as an ARRAY
      // of the column's values coerces them.
      const rows = items(select['valuesLists']).map(items)
      const strings = rows.map((row) => row.map(walk))
      const width = rows[0]?.length ?? 0
      for (let column = 0; column < width && !stopped(); column++)
        if (strings.some((row) => row[column]))
          point({ A_ArrayExpr: { elements: rows.map((row) => row[column]) } })
    } else {
      const from = items(select['fromClause'])
      from.forEach((item, at) => walkFrom(item, from.slice(0, at)))
      // The rest of the query reads the columns of its FROM items.
      if (from.length > 0) scope = [...outer, from]
      for (const item of items(select['windowClause'])) {
        const definition = fields(fields(item)?.['WindowDef'])
        if (definition) windows.at(-1)!.push(definition)
      }
      // An arm of a set operation leaves a string output unknown for the operation to coerce.
      for (const target of items(select['targetList']))
        walk(fields(fields(target)?.['ResTarget'])?.['val'])
      for (const key of ['whereClause', 'havingClause']) {
        const qualification = select[key]
        if (qualification !== undefined && walk(qualification) && !stopped())
          point(booleanCast(qualification))
      }
    }
    for (const sort of items(select['sortClause'])) walk(fields(fields(sort)?.['SortBy'])?.['node'])
    for (const group of items(select['groupClause'])) walkGroup(group)
    for (const item of distinct) if (fields(item) && Object.keys(item as object).length) walk(item)
    for (const key of ['limitOffset', 'limitCount']) {
      const count = select[key]
      if (count !== undefined && walk(count) && !stopped()) point(castTo('int8', count))
    }
    const definitions = windows.pop()! as Fields[]
    for (const definition of definitions) walkWindow(definition, definitions)
    // transformLockingClause reads no expression.
    scope = outer
  }
  // A GROUP BY item: flatten_grouping_sets spreads a grouping set's rows into their fields, and
  // transformGroupClause analyses each expression in turn.
  const walkGroup = (node: unknown): void => {
    const set = fields(fields(node)?.['GroupingSet'])
    if (!set) return void walk(node)
    for (const item of items(set['content'])) {
      const row = fields(fields(item)?.['RowExpr'])
      if (row) for (const field of items(row['args'])) walkGroup(field)
      else walkGroup(item)
    }
  }
  // Whether a window definition holds anything to analyse, beyond the name of another.
  const windowParts = (definition: Fields): boolean =>
    ['partitionClause', 'orderClause', 'startOffset', 'endOffset'].some((key) =>
      present(definition[key]),
    )
  // The window a definition copies: one of those before it of the name it names.
  const copiedWindow = (definition: Fields, before: readonly Fields[]): Fields | undefined =>
    before.find((other) => other['name'] === definition['refname'])
  // The ORDER BY a window has: its own, or that of the window it copies.
  const windowOrder = (definition: Fields, before: readonly Fields[]): unknown[] => {
    if (present(definition['orderClause'])) return items(definition['orderClause'])
    const copied =
      definition['refname'] === undefined ? undefined : copiedWindow(definition, before)
    return copied ? windowOrder(copied, before.slice(0, before.indexOf(copied))) : []
  }
  // transformWindowDefinitions, for each definition in turn: a name given before, or a window
  // named for copying that is not defined before, is an error; then the ORDER BY and PARTITION
  // BY are analysed; then a copy that overrides the copied window's PARTITION BY or ORDER BY, or
  // copies one with a frame clause, is an error, as is a RANGE offset without exactly one ORDER BY
  // key and GROUPS without an ORDER BY; then each offset is analysed, a ROWS or GROUPS one coerced
  // to int8, a RANGE one to the offset type of the in_range function transformFrameOffset
  // selects.
  const walkWindow = (definition: Fields, definitions: readonly Fields[]): void => {
    const before = definitions.slice(0, definitions.indexOf(definition))
    const windowing = (message: string): void => fail({ state: '42P20', message })
    const name = definition['name'],
      refname = definition['refname']
    if (typeof name === 'string' && before.some((other) => other['name'] === name))
      return windowing(`window "${name}" is already defined`)
    const copied = refname === undefined ? undefined : copiedWindow(definition, before)
    if (refname !== undefined && !copied)
      return fail({ state: '42704', message: `window "${String(refname)}" does not exist` })
    for (const sort of items(definition['orderClause']))
      walk(fields(fields(sort)?.['SortBy'])?.['node'])
    for (const item of items(definition['partitionClause'])) walk(item)
    if (stopped()) return
    if (copied) {
      const copiedBefore = before.slice(0, before.indexOf(copied))
      if (present(definition['partitionClause']))
        return windowing(`cannot override PARTITION BY clause of window "${String(refname)}"`)
      if (present(definition['orderClause']) && windowOrder(copied, copiedBefore).length > 0)
        return windowing(`cannot override ORDER BY clause of window "${String(refname)}"`)
      if (Number(copied['frameOptions'] ?? frameDefaults) !== frameDefaults)
        return windowing(`cannot copy window "${String(refname)}" because it has a frame clause`)
    }
    const options = Number(definition['frameOptions'] ?? frameDefaults)
    const order = windowOrder(definition, before)
    let range: RangeOrdering | null = null
    if (options & frameRange && options & (frameStartOffset | frameEndOffset)) {
      const keys = sortKeyCount(order)
      if (keys === null) return void (refused = true)
      if (keys !== 1)
        return windowing(
          'RANGE with offset PRECEDING/FOLLOWING requires exactly one ORDER BY column',
        )
      range = rangeOrdering(fields(fields(order[0])?.['SortBy'])!)
      if (range === null) return void (refused = true)
    }
    if (options & frameGroups && order.length === 0)
      return windowing('GROUPS mode requires an ORDER BY clause')
    for (const key of ['startOffset', 'endOffset']) {
      const offset = definition[key]
      if (offset === undefined || stopped()) continue
      const unknown = walk(offset)
      if (stopped()) return
      if (options & (frameRows | frameGroups)) {
        if (unknown) point(castTo('int8', offset))
        continue
      }
      if (range === null) return void (refused = true)
      const selected = inRangeOffset(range, unknown ? null : offset)
      if (selected === null) return void (refused = true)
      if ('failure' in selected) return fail(selected.failure)
      if (unknown)
        point({
          TypeCast: {
            arg: offset,
            typeName: { names: selected.name.map((sval) => ({ String: { sval } })), typemod: -1 },
          },
        })
    }
  }
  // How many keys transformSortClause leaves of an ORDER BY: addTargetToSortList drops a key
  // whose expression and ordering operator an earlier key has. Two keys alike as written are one;
  // an ascending and a descending one differ, as do two naming different columns or written as
  // different kinds of node, neither a cast or a COLLATE the analysis may drop. Null where whether
  // two are one is not told.
  const sortKeyCount = (order: readonly unknown[]): number | null => {
    const keys: { node: string; direction: string; tag: string | undefined; column?: string }[] = []
    for (const item of order) {
      const sort = fields(fields(item)?.['SortBy'])
      if (!sort) return null
      if (sort['sortby_dir'] === 'SORTBY_USING') return order.length === 1 ? 1 : null
      const tag = Object.keys(fields(sort['node']) ?? {})[0]
      const column = strings(fields(fields(sort['node'])?.['ColumnRef'])?.['fields'])?.at(-1)
      keys.push({
        node: literalKey(withoutLocations(sort['node'])),
        direction: sort['sortby_dir'] === 'SORTBY_DESC' ? 'desc' : 'asc',
        tag,
        ...(column === undefined ? {} : { column }),
      })
    }
    const kept = new Set(['TypeCast', 'CollateClause'])
    const differ = (left: (typeof keys)[number], right: (typeof keys)[number]): boolean =>
      left.direction !== right.direction ||
      (left.column !== undefined && right.column !== undefined && left.column !== right.column) ||
      (left.tag !== right.tag && !kept.has(left.tag ?? '') && !kept.has(right.tag ?? ''))
    const distinct: typeof keys = []
    for (const key of keys) {
      if (distinct.some((other) => other.node === key.node && other.direction === key.direction))
        continue
      if (!distinct.every((other) => differ(other, key))) return null
      distinct.push(key)
    }
    return distinct.length
  }
  // The B-tree family and input type the ORDER BY key's ordering operator gives, as
  // get_ordering_op_properties reads them: the default class of the key's type, or the class of
  // the operator USING names; null where that is not told.
  const rangeOrdering = (sort: Fields): RangeOrdering | null => {
    const key = sort['node']
    const type = partType(key) ?? (scope.length > 0 ? partType(inScope(key, scope)) : null)
    if (type === null) return null
    if (sort['sortby_dir'] !== 'SORTBY_USING') {
      const opclass = builtinTypeComparison(type)?.btreeClass
      const support = opclass ? builtinBtreeInRange(opclass) : null
      return support && { family: support.family, input: support.input }
    }
    const operator = strings(sort['useOp'])
    if (!operator || operator.length > 2 || (operator.length === 2 && operator[0] !== 'pg_catalog'))
      return null
    const ordering = builtinBtreeComparisons(
      `operator:${JSON.stringify(['pg_catalog', operator.at(-1)])}(${type},${type})`,
    ).filter((row) => row.strategy === 1 || row.strategy === 5)
    return ordering.length === 1 ? { family: ordering[0]!.family, input: type } : null
  }
  // The offset type transformFrameOffset coerces a RANGE offset to, or the error it raises: of
  // the in_range functions the family registers for the input type, those the offset's type
  // coerces to implicitly, an unknown one's to each, the one whose offset type is the offset's
  // own, or for an unknown one the input type, preferred. `offset` is null for an unknown one.
  // Null where that is not told.
  const inRangeOffset = (
    range: RangeOrdering,
    offset: unknown,
  ): { readonly name: readonly string[] } | { readonly failure: ParseFailure } | null => {
    const support = builtinBtreeInRanges(range.family, range.input)
    const column = PG18_TYPE_NAMES[range.input as keyof typeof PG18_TYPE_NAMES]
    if (support === null || column === undefined) return null
    const unsupported = (message: string): { failure: ParseFailure } => ({
      failure: { state: '0A000', message: `RANGE with offset PRECEDING/FOLLOWING ${message}` },
    })
    if (support.length === 0) return unsupported(`is not supported for column type ${column}`)
    const type =
      offset === null
        ? null
        : (partType(offset) ?? (scope.length > 0 ? partType(inScope(offset, scope)) : null))
    if (offset !== null && type === null) return null
    const preferred = type ?? range.input
    let selected: (typeof support)[number] | null = null
    let matches = 0
    for (const entry of support) {
      const coerces = type === null ? true : implicitlyCoercible(type, entry.right)
      if (coerces === null) return null
      if (!coerces) continue
      matches++
      if (selected?.right !== preferred) selected = entry
    }
    const offsetName = type === null ? null : PG18_TYPE_NAMES[type as keyof typeof PG18_TYPE_NAMES]
    if (selected === null || (matches !== 1 && selected.right !== preferred)) {
      if (offsetName === undefined || offsetName === null) return null
      return unsupported(
        selected === null
          ? `is not supported for column type ${column} and offset type ${offsetName}`
          : `has multiple interpretations for column type ${column} and offset type ${offsetName}`,
      )
    }
    return { name: selected.rightName }
  }
  // transformSetOperationTree: each query in turn, then each output column whose value in one of
  // them is a string, coerced to the type select_common_type gives the two, the left first.
  const walkSetOperation = (select: Fields): void => {
    const arms = [fields(select['larg']), fields(select['rarg'])]
    for (const arm of arms) walkSelect(arm, true)
    if (stopped()) return
    // An arm's output as written, where it is a query of its own; null for a set operation's.
    const outputs = arms.map((arm) =>
      arm && arm['op'] === 'SETOP_NONE' && !present(arm['valuesLists'])
        ? items(arm['targetList']).map((target) => fields(fields(target)?.['ResTarget'])?.['val'])
        : null,
    )
    const unknown = (value: unknown): boolean => {
      const constant = fields(fields(value)?.['A_Const'])
      return (
        constant !== null && (readLiteral(constant) === 'coerced' || constant['isnull'] === true)
      )
    }
    const width = Math.max(...outputs.map((list) => list?.length ?? 0))
    for (let column = 0; column < width && !stopped(); column++) {
      const values = outputs.map((list) => list?.[column])
      const strings = values.map(
        (value) => fields(fields(value)?.['A_Const'])?.['sval'] !== undefined,
      )
      if (!strings.some(Boolean)) continue
      // A string comes to text beside another unknown, otherwise to the other's type, as
      // COALESCE of the two coerces it, the other read over its own query's FROM items.
      const at = strings.indexOf(true)
      const other = 1 - at
      if (strings[other] || unknown(values[other])) continue
      const arm = arms[other]
      if (outputs[other] === null || !arm) return void unordered(values[at])
      point({ CoalesceExpr: { args: [values[at], values[other]] } }, undefined, [
        ...scope,
        ...(present(arm['fromClause']) ? [items(arm['fromClause'])] : []),
      ])
    }
  }
  // A FROM item, as transformFromClauseItem analyses it, in its place. A function, and a LATERAL
  // subquery, reads the columns of the items before it; a join's USING compares its columns,
  // which reads no literal.
  const walkFrom = (node: unknown, before: readonly unknown[] = []): void => {
    const item = fields(node)
    if (!item) return
    if (item['RangeVar']) {
      relations = true
      return
    }
    const outer = scope
    const lateral = (): void => {
      if (before.length > 0) scope = [...outer, [...before]]
    }
    const range = fields(item['RangeFunction'])
    if (range) {
      lateral()
      for (const pair of items(range['functions'])) walk(items(pair)[0])
      scope = outer
      return
    }
    const subquery = fields(item['RangeSubselect'])
    if (subquery) {
      if (present(subquery['lateral'])) lateral()
      walkSelect(subquery['subquery'])
      scope = outer
      return
    }
    const join = fields(item['JoinExpr'])
    if (join) {
      walkFrom(join['larg'])
      walkFrom(join['rarg'])
      const quals = join['quals']
      if (quals !== undefined && walk(quals) && !stopped()) point(booleanCast(quals))
      return
    }
    unordered(node)
  }
  // The elements of an ARRAY, giving whether one is a string literal the ARRAY coerces once
  // every element is analysed. transformArrayExpr analyses a nested ARRAY as an element, coercing
  // its own elements as it completes, to the type a cast gives the outer one (`target`) where it
  // does.
  const walkArray = (array: Fields, target?: unknown): boolean => {
    let coerced = false
    for (const element of items(array['elements'])) {
      const inner = fields(fields(element)?.['A_ArrayExpr'])
      if (inner) {
        if (walkArray(inner, target) && !stopped())
          point(target === undefined ? element : { TypeCast: { arg: element, typeName: target } })
        continue
      }
      coerced = walk(element) || coerced
    }
    return coerced
  }
  // The items of an IN the binding puts in one array, which transformAExprIn coerces first.
  const arrayItems = (part: EvalBoolExpression): unknown[] => {
    // An IN bound as the server's comparisons in turn has the array's comparison first.
    const top = part.kind === 'eval-scalar' ? part.expression : null
    const quantified =
      top?.kind === 'boolean-logic' && top.operands[0]?.kind === 'array-quantifier'
        ? top.operands[0]
        : top?.kind === 'array-quantifier'
          ? top
          : null
    if (quantified !== null) return [quantified.operands[1]]
    const visit = (value: unknown): readonly unknown[] | null => {
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = visit(item)
          if (found) return found
        }
        return null
      }
      const record = fields(value)
      if (!record) return null
      if (record['kind'] === 'membership')
        return (items(record['groups']).find((group) => items(group).length > 1) as unknown[]) ?? []
      for (const item of Object.values(record)) {
        const found = visit(item)
        if (found) return found
      }
      return null
    }
    return [...(visit(part) ?? [])]
  }
  walk(root)
  if (refused || (failures.size > 0 && failure === null)) return null
  // The server raises the failure only where nothing it analysed before fails: each part
  // analysed whole binds, no relation was looked up, and each cast around it names a type.
  if (failure !== null && holdsUnbound(whole)) {
    if (relations) return null
    const binds = (node: unknown, within: readonly unknown[][]) =>
      bindPart(node) ?? (within.length > 0 ? bindPart(inScope(node, within)) : null)
    for (const part of completed) {
      // A literal is read where its point stands, or left for its parent to coerce.
      if (fields(part.node)?.['A_Const'] || binds(part.node, part.scope) !== null) continue
      // A window function's call, which binds nowhere alone, is found by its name and its
      // arguments' types among the builtin aggregates and window functions.
      const call = fields(fields(part.node)?.['FuncCall'])
      const name = strings(call?.['funcname'])
      if (!call || call['over'] === undefined || !name) return null
      if (name.length > 2 || (name.length === 2 && name[0] !== 'pg_catalog')) return null
      const types: string[] = []
      for (const arg of items(call['args'])) {
        // make_const gives an integer that fits int4.
        const type = fields(fields(arg)?.['A_Const'])?.['ival']
          ? 'pg_catalog.int4'
          : (partType(arg) ?? (part.scope.length > 0 ? partType(inScope(arg, part.scope)) : null))
        if (typeof type !== 'string') return null
        types.push(type)
      }
      if (
        !builtinCallables().some(
          (callable) =>
            callable.kind !== 'operator' &&
            callable.kind !== 'function' &&
            callable.schema === 'pg_catalog' &&
            callable.name === name.at(-1) &&
            callable.variadic === null &&
            callable.args.length === types.length &&
            callable.args.every((type, at) => implicitlyCoercible(types[at]!, type) === true),
        )
      )
        return null
    }
    for (const cast of around) {
      const typeName = fields(fields(cast)?.['TypeCast'])?.['typeName']
      if (bindPart({ TypeCast: { arg: { A_Const: { isnull: true } }, typeName } }) === null)
        return null
    }
  }
  // Each literal a point reads, as the whole holds it: the one alike in every field, or else the
  // only one of its kind over the same text, which the binding of a part may type with less of
  // the context the whole has.
  const bound = parsedLiterals(whole) as EvalExpression[]
  const strict = new Map<string, EvalExpression>(),
    loose = new Map<string, Set<EvalExpression>>()
  for (const literal of bound) {
    const text = literalKey(literal)
    if (!strict.has(text)) strict.set(text, literal)
    const same = loose.get(looseLiteralKey(literal)) ?? new Set()
    if (![...same].some((other) => literalKey(other) === text)) same.add(literal)
    loose.set(looseLiteralKey(literal), same)
  }
  const inWhole = (literal: unknown): EvalExpression | null => {
    const same = strict.get(literalKey(literal))
    if (same) return same
    const alike = [...(loose.get(looseLiteralKey(literal)) ?? [])]
    if (alike.length === 1) return alike[0]!
    // Alike in kind and text, told apart by the type each is read as.
    const typed = alike.filter((other) => literalType(other) === literalType(literal))
    return typed.length === 1 ? typed[0]! : null
  }
  // A literal of a part the whole leaves unbound stands only in the order, which reads it for
  // its failure.
  const partial = holdsUnbound(whole)
  const hiddenLiterals = new Map<string, EvalExpression>()
  const hiddenLiteral = (literal: unknown): EvalExpression => {
    const key = literalKey(literal)
    const known = hiddenLiterals.get(key)
    if (known) return known
    hiddenLiterals.set(key, literal as EvalExpression)
    return literal as EvalExpression
  }
  const literals: EvalExpression[] = [],
    read = new Set<EvalExpression>()
  for (const point of points) {
    const found = partLiterals(point.node, point.scope, point.first)
    if (found === null) return null
    for (const literal of found) {
      const own = inWhole(literal) ?? (partial ? hiddenLiteral(literal) : null)
      if (own === null) return null
      if (read.has(own)) continue
      read.add(own)
      literals.push(own)
    }
  }
  if (failure !== null) return { failure, literals }
  // A constant of the whole no point reads is one the binder computed from a value the parser
  // leaves to the planner, which computes it after the parser's literals.
  for (const literal of strict.values())
    if (!read.has(literal)) {
      read.add(literal)
      literals.push(literal)
    }
  return { failure, literals }
}

// The type a literal is read as.
const literalType = (node: unknown): unknown => {
  const record = fields(node)
  return record?.['type'] ?? fields(record?.['expression'])?.['type']
}

// Whether a bound tree leaves a part unbound.
const holdsUnbound = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(holdsUnbound)
  const record = fields(node)
  return (
    record !== null && (record['kind'] === 'uncertain' || Object.values(record).some(holdsUnbound))
  )
}

// A literal's kind and the texts it holds, outside the conversions it carries for its parts.
const looseLiteralKey = (node: unknown): string => {
  const texts: string[] = []
  const visit = (value: unknown, key: string): void => {
    if (templateFields.has(key)) return
    if (typeof value === 'string' && key === 'value') texts.push(value)
    else if (Array.isArray(value)) value.forEach((item) => visit(item, ''))
    else if (value && typeof value === 'object')
      for (const [field, item] of Object.entries(value)) visit(item, field)
  }
  visit(node, '')
  return JSON.stringify([(node as { kind?: unknown }).kind, texts])
}

const literalKey = (node: unknown): string =>
  JSON.stringify(node, (_, value: unknown) => (typeof value === 'bigint' ? `${value}n` : value))

// A tree the parser reads literals of: the tree with the order it reads them in on its root,
// read from the binding with parse facts (`rich`), which tells every literal. Unbound where that
// order is not told and the parser reads more than one literal.
function orderedLiterals<T extends { expression: EvalBoolExpression; inputs: readonly string[] }>(
  root: unknown,
  bound: T,
  rich: { whole: EvalBoolExpression; bindPart: (part: unknown) => EvalBoolExpression | null },
): T {
  const expression = bound.expression
  // A part the binding leaves unbound may hold a literal the parser reads, which the order
  // tells, or an error the server raises while it parses, which is then the outcome.
  const hidden = holdsUnbound(rich.whole)
  const read = hidden ? parseOrder(root, new Map(), rich.whole, rich.bindPart) : undefined
  if (read?.failure)
    return {
      ...bound,
      expression: {
        kind: 'parse-error',
        ...read.failure,
        ...(read.literals.length
          ? { literals: read.literals.map((literal) => withoutParseFacts(literal)) }
          : {}),
      },
      inputs: [],
    }
  if (
    expression.kind !== 'eval-scalar' &&
    expression.kind !== 'eval-boolean-logic' &&
    expression.kind !== 'eval-case' &&
    expression.kind !== 'eval-test'
  )
    return bound
  const nodes = new Map<string, EvalExpression>()
  for (const literal of parsedLiterals(rich.whole).reverse())
    nodes.set(literalKey(literal), literal as EvalExpression)
  const order =
    read !== undefined
      ? read
      : nodes.size <= 1
        ? { literals: [...nodes.values()] }
        : parseOrder(root, new Map(), rich.whole, rich.bindPart)
  if (order === null) return { ...bound, expression: { kind: 'uncertain' }, inputs: [] }
  if (order.literals.length === 0) return bound
  // Each literal as this binding holds it where it stands in the tree, so that the tree reads the
  // value read first; one this binding leaves to the database stands only here.
  const own = new Map<unknown, unknown>()
  const align = (richNode: unknown, plainNode: unknown): void => {
    if (Array.isArray(richNode) && Array.isArray(plainNode))
      return plainNode.forEach((item, index) => align(richNode[index], item))
    const richFields = fields(richNode),
      plainFields = fields(plainNode)
    if (!richFields || !plainFields || plainFields['kind'] === 'uncertain') return
    if (typeof richFields['kind'] === 'string' && parsedLiteral(richNode as EvalExpression))
      own.set(richNode, plainNode)
    for (const [key, value] of Object.entries(plainFields)) align(richFields[key], value)
  }
  align(rich.whole, expression)
  return {
    ...bound,
    expression: {
      ...expression,
      literals: order.literals.map(
        (literal) => (own.get(literal) as EvalExpression | undefined) ?? withoutParseFacts(literal),
      ),
    },
  }
}

// The parse failure the server raises first where the parser reads no literal outside every
// failing cast's operand: a cast resolves its target type, running the type's modifier input,
// before it analyses its operand, so a failure outside every failing cast's operand comes first.
// Null where the parser may fail before on such a literal, or where failures that differ stand
// apart.
function firstParseFailure(
  root: unknown,
  failures: ReadonlyMap<unknown, ParseFailure>,
): { failure: ParseFailure; literals: EvalExpression[] } | null {
  const outermost: ParseFailure[] = [],
    found = new Set<unknown>()
  let literal = false
  const visit = (node: unknown, within: boolean): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, within)
      return
    }
    const record = fields(node)
    if (!record) return
    const cast = fields(record['TypeCast']),
      modifiers = fields(cast?.['typeName'])?.['typmods'],
      failure = cast ? failures.get(modifiers) : undefined
    if (failure) {
      found.add(modifiers)
      if (!within) outermost.push(failure)
      visit(cast!['arg'], true)
      return
    }
    // A cast's modifiers are text its target's modifier input reads, not values of a type.
    if (cast) {
      visit(cast['arg'], within)
      return
    }
    const constant = fields(record['A_Const'])
    if (constant && !within && readLiteral(constant) !== null) literal = true
    for (const value of Object.values(record)) visit(value, within)
  }
  visit(root, false)
  const first = outermost[0]
  return !literal &&
    first !== undefined &&
    found.size === failures.size &&
    outermost.every((item) => item.state === first.state && item.message === first.message)
    ? { failure: first, literals: [] }
    : null
}

// An expression as a CHECK binds it over the given columns. With parse facts, the tree also
// records what PostgreSQL's parser builds that evaluation does not read; without the option, a
// nested binding keeps the setting of the binding it is part of.
export function bindCatalogCheck(
  columns: readonly CheckColumn[],
  root: unknown,
  specialForms: readonly ((node: unknown) => {
    expression: EvalBoolExpression
    inputs: readonly string[]
  } | null)[],
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  moneyLiterals: readonly { text: string; units: string }[] = [],
  literalOrigin: 'source' | 'stored' = 'source',
  domainStack: ReadonlySet<string> = new Set(),
  domainInput?: boolean,
  coercionContext?: StoredDomainCoercionContext,
  preparedArrayDomainInput?: string,
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  rowOwner?: { schema: string; name: string },
  rowFieldBindings?: ReadonlyMap<unknown, RowFieldBinding>,
  rowCoercionContext?: StoredRowCoercionContext,
  rowCoercionSites?: RowCoercionSites,
  arrayConstructorBindings?: ArrayConstructorBindings,
  xmlConstantBindings?: ReadonlyMap<unknown, string | null>,
  rowConstructorBindings?: RowConstructorBindings,
  capturedExpressions?: Map<
    unknown,
    { expression: EvalBoolExpression; inputs: readonly string[] } | undefined
  >,
  // A value root keeps the type it binds to; a boolean one keeps the CHECK lowering, whose
  // three-valued logic covers forms a scalar binding does not.
  result: 'check' | 'value' = 'check',
  // `routines` names the deployment's routines a call may resolve to, read only with parse facts.
  options: { parseFacts?: boolean; routines?: RoutineResolver } = {},
): { expression: EvalBoolExpression; inputs: readonly string[]; type?: ScalarType | null } {
  const bindTree = (
    tree: unknown = root,
    captured: typeof capturedExpressions = capturedExpressions,
    form: typeof result = result,
  ) =>
    bindCatalogCheckTree(
      columns,
      tree,
      specialForms,
      enums,
      domains,
      moneyLiterals,
      literalOrigin,
      domainStack,
      domainInput,
      coercionContext,
      preparedArrayDomainInput,
      rangeTypes,
      compositeGraph,
      rowOwner,
      rowFieldBindings,
      rowCoercionContext,
      rowCoercionSites,
      arrayConstructorBindings,
      xmlConstantBindings,
      rowConstructorBindings,
      captured,
      form,
    )
  // A part of the tree that binds without a parse failure, as a value of its own.
  const bindPart = (part: unknown): EvalBoolExpression | null => {
    const outerFailures = parseFailures
    parseFailures = new Map()
    try {
      const bound = bindTree(part, undefined, 'value')
      return parseFailures.size || bound.expression.kind === 'uncertain' ? null : bound.expression
    } finally {
      parseFailures = outerFailures
    }
  }
  const bind = () => {
    const outerFailures = parseFailures
    const outerOrdering = literalsOrdered
    // The parser reads the literals of the text it parses; a nested binding is part of that
    // text, a stored tree's constants were read when it was stored, and a text bound beside the
    // tree the server stored for it was parsed without a failure.
    const ordering =
      !literalsOrdered &&
      literalOrigin === 'source' &&
      [
        coercionContext,
        rowCoercionContext,
        rowCoercionSites,
        rowConstructorBindings,
        rowFieldBindings,
        arrayConstructorBindings,
      ].every((context) => context === undefined)
    parseFailures = new Map()
    literalsOrdered = true
    try {
      const bound = bindTree()
      if (parseFailures.size) return parseFailed(root, parseFailures, bound, bindPart)
      if (!ordering) return bound
      if (parseFacts) return orderedLiterals(root, bound, { whole: bound.expression, bindPart })
      // Only parse facts tell some literals the parser reads from other values.
      const withFacts = <R>(run: () => R): R => {
        const outer = parseFacts
        parseFacts = true
        try {
          return run()
        } finally {
          parseFacts = outer
        }
      }
      const rich = withFacts(() => bindTree(root, undefined))
      if (parseFailures.size) return bound
      return orderedLiterals(root, bound, {
        whole: rich.expression,
        bindPart: (part) => withFacts(() => bindPart(part)),
      })
    } finally {
      parseFailures = outerFailures
      literalsOrdered = outerOrdering
    }
  }
  if (options.parseFacts === undefined) return bind()
  const outer = parseFacts
  const outerRoutines = parseRoutines
  parseFacts = options.parseFacts
  if (options.routines !== undefined) parseRoutines = parseFacts ? options.routines : undefined
  try {
    return bind()
  } finally {
    parseFacts = outer
    parseRoutines = outerRoutines
  }
}

function bindCatalogCheckTree(
  columns: readonly CheckColumn[],
  root: unknown,
  specialForms: readonly ((node: unknown) => {
    expression: EvalBoolExpression
    inputs: readonly string[]
  } | null)[],
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  moneyLiterals: readonly { text: string; units: string }[] = [],
  literalOrigin: 'source' | 'stored' = 'source',
  domainStack: ReadonlySet<string> = new Set(),
  domainInput?: boolean,
  coercionContext?: StoredDomainCoercionContext,
  preparedArrayDomainInput?: string,
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  rowOwner?: { schema: string; name: string },
  rowFieldBindings?: ReadonlyMap<unknown, RowFieldBinding>,
  rowCoercionContext?: StoredRowCoercionContext,
  rowCoercionSites?: RowCoercionSites,
  arrayConstructorBindings?: ArrayConstructorBindings,
  xmlConstantBindings?: ReadonlyMap<unknown, string | null>,
  rowConstructorBindings?: RowConstructorBindings,
  capturedExpressions?: Map<
    unknown,
    { expression: EvalBoolExpression; inputs: readonly string[] } | undefined
  >,
  // A value root keeps the type it binds to; a boolean one keeps the CHECK lowering, whose
  // three-valued logic covers forms a scalar binding does not.
  result: 'check' | 'value' = 'check',
): { expression: EvalBoolExpression; inputs: readonly string[]; type?: ScalarType | null } {
  if (rowCoercionContext && !rowCoercionContext.complete)
    return { expression: { kind: 'uncertain', reason: 'context' }, inputs: [] }
  rowCoercionSites ??= rowCoercionContext
    ? alignStoredRowCoercions(root, rowCoercionContext, compositeGraph)
    : undefined
  rowConstructorBindings ??= rowCoercionContext
    ? alignStoredRowConstructors(root, rowCoercionContext)
    : undefined
  const storedCoercions =
    literalOrigin === 'stored' && coercionContext
      ? alignStoredDomainCoercions(root, coercionContext, domains)
      : undefined
  // The domain coercions read from the stored tree that cannot be matched to those of its text
  // are the reader's to find, not the database's to decide.
  if (storedCoercions === null) return { expression: { kind: 'uncertain' }, inputs: [] }
  const modifierNeedsContext = (type: string): boolean => {
    const base = arrayElementBaseType(type.startsWith('array:') ? type.slice(6) : type)
    const conversion = builtinCast(base, base)
    return (
      conversion?.implementation !== null &&
      conversion?.implementation !== undefined &&
      builtinMetadata(conversion.implementation).args[2] === 'pg_catalog.bool'
    )
  }
  const domainNeedsContext = (domain: DomainInfo): boolean => {
    const seen = new Set<number>()
    let layer: DomainInfo | undefined = domain
    while (layer && !seen.has(layer.oid)) {
      seen.add(layer.oid)
      const carrier =
        catalogArrayType(
          layer.baseTypeName,
          layer.baseTypeOid,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ) ?? catalogBaseScalarType(layer.baseTypeName, layer.baseTypeOid, domains, rangeTypes)
      if (
        layer.baseTypeMod !== undefined &&
        layer.baseTypeMod !== -1 &&
        carrier &&
        modifierNeedsContext(carrier)
      )
        return true
      const baseOid: number = layer.baseTypeOid
      layer = domains.find((item) => item.oid === baseOid)
    }
    return false
  }
  const moneyUnits = new Map<string, string>()
  for (const literal of moneyLiterals) {
    if (!/^-?(?:0|[1-9]\d*)$/u.test(literal.units)) continue
    const value = BigInt(literal.units)
    if (value >= -9223372036854775808n && value <= 9223372036854775807n)
      moneyUnits.set(literal.text, value.toString())
  }
  const inputs = new Set<string>()
  const importedExpressions = new WeakSet<object>()
  const selectedRowCoercion = (
    source: string,
    target: string,
    context: 'i' | 'e',
    depth = 0,
    site?: unknown,
  ): { kind: 'io' } | { kind: 'row'; mapping: number[] } | { kind: 'context' } | null => {
    if (rowCoercionContext) {
      if (!rowCoercionContext.complete) return null
      const sourceIdentity = compositeProfile(source)?.identity,
        targetIdentity = compositeProfile(target)?.identity,
        observed = rowCoercionSites?.get(site),
        matches = (observed?.length ? observed : rowCoercionContext.casts).filter(
          (c) => c.source === sourceIdentity && c.target === targetIdentity && c.depth === depth,
        ),
        kinds = new Set(matches.map((c) => c.kind))
      // A cast through a function runs code the deployment's catalog defines.
      if (kinds.has('function')) return { kind: 'context' }
      if (kinds.size !== 1) return null
      if (kinds.has('io')) return { kind: 'io' }
      if (!kinds.has('row')) return null
      const mapping = compositeStructuralMapping(source, target)
      return mapping ? { kind: 'row', mapping } : null
    }
    const coercion = compositeRowCoercion(source, target, context)
    if (coercion?.kind === 'row') return coercion
    return coercion?.kind === 'cast' && coercion.cast.method === 'i' && literalOrigin === 'source'
      ? { kind: 'io' }
      : null
  }
  const elementTypeName = (type: ScalarType): Fields =>
    type.startsWith('array:')
      ? {
          ...elementTypeName(type.slice(6) as ArrayElementType),
          arrayBounds: [{ Integer: { ival: -1 } }],
        }
      : compositeProfile(type)
        ? (() => {
            const profile = compositeProfile(type)!
            const definition = profile.graph.definitions.find(
              (node) => node.identity === profile.identity,
            )!
            return {
              names: [definition.schema, definition.name].map((sval) => ({ String: { sval } })),
            }
          })()
        : anonymousRecordProfile(type)
          ? { names: ['pg_catalog', 'record'].map((sval) => ({ String: { sval } })) }
          : rangeTypeProfile(type)?.captured || multirangeTypeProfile(type)?.captured
            ? (() => {
                const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)!
                return {
                  names: (isRangeType(type)
                    ? [profile.schema, profile.name]
                    : [profile.multirangeSchema, profile.multirangeName]
                  ).map((sval) => ({ String: { sval } })),
                }
              })()
            : {
                names: type.startsWith('domain:')
                  ? (() => {
                      const domain = domainElementDefinition(type)!
                      return [domain.schema, domain.name].map((sval) => ({ String: { sval } }))
                    })()
                  : type.startsWith('enum:')
                    ? (JSON.parse(type.slice(5)) as string[]).map((sval) => ({ String: { sval } }))
                    : [
                        { String: { sval: 'pg_catalog' } },
                        { String: { sval: type.slice('pg_catalog.'.length).replaceAll('"', '') } },
                      ],
              }
  const bindArrayElementCoercion = (
    operand: Bound,
    type: ArrayType,
    element: ArrayElementType,
    targetName: Fields,
    inputContext = false,
    preparedInput?: string,
    site?: unknown,
    operandNode?: unknown,
  ): Bound => {
    if (!operand.type?.startsWith('array:') || !operand.value) return unbound()
    const sourceElementType = operand.type.slice(6) as ArrayElementType
    const sourceNames = strings(elementTypeName(sourceElementType)['names'])!
    const sourceDomain = domainElementDefinition(sourceElementType)
    const sourceDefinition = sourceDomain
      ? domains.find(
          (item) => item.schema === sourceDomain.schema && item.name === sourceDomain.name,
        )
      : undefined
    // The element the parser converts is a CaseTestExpr with the source array's modifier, which
    // decides whether a length coercion follows; a domain over the array would give its own.
    const ownTypmod = (value: EvalExpression): number | null =>
      value.kind === 'input' && value.nominalType !== undefined ? null : parsedTypmod(value)
    const parsedSourceTypmod = (): number | null => {
      if (parseFacts || operandNode === undefined) return ownTypmod(operand.value!)
      // The modifier is a parse fact, which a binding without them reads from one with them.
      parseFacts = true
      try {
        const again = bind(operandNode)
        return again.value ? ownTypmod(again.value) : null
      } finally {
        parseFacts = false
      }
    }
    const sourceTypmod = parsedSourceTypmod()
    const converted = bindCatalogCheck(
      [
        {
          name: '__pgsid_domain_element',
          typeName: sourceElementType.startsWith('array:')
            ? sourceNames
                .map((name, index) =>
                  index === 0 && name === 'pg_catalog'
                    ? name
                    : '"' + name.replaceAll('"', '""') + '"',
                )
                .join('.') + '[]'
            : sourceNames[0] === 'pg_catalog'
              ? arrayElementBaseType(sourceElementType)
              : sourceNames.map((name) => '"' + name.replaceAll('"', '""') + '"').join('.'),
          ...(sourceDefinition ? { typeOid: sourceDefinition.oid } : {}),
          ...(sourceTypmod !== null ? { typeMod: sourceTypmod } : {}),
          collationIsC: true,
          isRowType: false,
        },
      ],
      {
        NullTest: {
          nulltesttype: 'IS_NOT_NULL',
          arg: {
            TypeCast: {
              arg: {
                ColumnRef: { fields: [{ String: { sval: '__pgsid_domain_element' } }] },
              },
              typeName: { ...targetName, arrayBounds: [] },
            },
          },
        },
      },
      [],
      enums,
      domains,
      moneyLiterals,
      literalOrigin,
      domainStack,
      inputContext,
      undefined,
      preparedInput,
      rangeTypes,
      compositeGraph,
      undefined,
      undefined,
      rowCoercionContext
        ? {
            ...rowCoercionContext,
            casts: (rowCoercionSites?.get(site) ?? rowCoercionContext.casts)
              .filter((c) => c.depth > 0)
              .map((c) => ({ ...c, depth: c.depth - 1 })),
          }
        : undefined,
    ).expression
    if (converted.kind !== 'eval-scalar' || converted.expression.kind !== 'null-test')
      return unbound()
    const conversion = converted.expression.operand
    return {
      type,
      collation: operand.collation ?? arrayElementCollation(element as ArrayElementType),
      value: {
        kind: 'array-domain-coerce',
        type,
        sourceElementType,
        elementType: element,
        conversion,
        operand: operand.value,
      },
    }
  }
  const compositeIoOperand = (
    operand: EvalExpression,
    target: ScalarType,
  ): EvalExpression | null => {
    const parsed = bindCatalogCheck(
      [{ name: '__pgsid_composite_io_text', typeName: 'pg_catalog.text', collationIsC: true }],
      {
        NullTest: {
          nulltesttype: 'IS_NOT_NULL',
          arg: {
            TypeCast: {
              arg: { ColumnRef: { fields: [{ String: { sval: '__pgsid_composite_io_text' } }] } },
              typeName: elementTypeName(target),
            },
          },
        },
      },
      [],
      enums,
      domains,
      moneyLiterals,
      'source',
      domainStack,
      true,
      undefined,
      undefined,
      rangeTypes,
      compositeGraph,
    ).expression
    if (
      parsed.kind !== 'eval-scalar' ||
      parsed.expression.kind !== 'null-test' ||
      parsed.expression.operand.kind !== 'text-to-composite'
    )
      return null
    return {
      ...parsed.expression.operand,
      operand: { kind: 'composite-to-text', type: 'pg_catalog.text', operand },
    }
  }
  const coerceBound = (
    arg: Bound,
    target: ScalarType,
    node?: unknown,
    definition = arg.enum,
  ): EvalExpression | null => {
    if (compositeProfile(target) && arg.literal?.kind === 'string' && node !== undefined)
      return bind({ TypeCast: { arg: node, typeName: elementTypeName(target) } }).value
    const source = boundType(arg)
    if (source && arg.value && compositeProfile(target)) {
      const coercion = selectedRowCoercion(source, target, 'i', 0, node)
      if (coercion?.kind === 'io') return compositeIoOperand(arg.value, target)
      if (coercion?.kind === 'row')
        return {
          kind: 'composite-coerce',
          type: target,
          operand: arg.value,
          mapping: coercion.mapping,
        }
      if (source !== target && compositeProfile(source)) return null
    }
    if (source?.startsWith('array:') && target.startsWith('array:')) {
      const from = arrayElementBaseType(source.slice(6)),
        to = arrayElementBaseType(target.slice(6))
      if (from !== to && compositeProfile(from) && compositeProfile(to)) {
        const coercion = selectedRowCoercion(from, to, 'i', 1, node)
        return coercion?.kind === 'io'
          ? bindArrayElementCoercion(
              arg,
              target as ArrayType,
              target.slice(6) as ArrayElementType,
              elementTypeName(target.slice(6) as ScalarType),
              false,
              undefined,
              node,
            ).value
          : null
      }
    }
    const domain = domainElementDefinition(target)
    if (domain) {
      if (nominalScalarType(arg) === target) return implicitOperand(arg, domain.base, definition)
      if (node === undefined) return null
      return bind(
        { TypeCast: { arg: node, typeName: elementTypeName(target as ArrayElementType) } },
        undefined,
        true,
        node,
      ).value
    }
    if (
      target.startsWith('array:') &&
      arg.type !== target &&
      (domainElementDefinition(target.slice(6)) || arg.type?.startsWith('array:domain:'))
    ) {
      const element = target.slice(6) as ArrayElementType
      if (arg.type?.startsWith('array:'))
        return bindArrayElementCoercion(
          arg,
          target as ArrayType,
          element,
          elementTypeName(element),
          true,
          undefined,
          node,
        ).value
      if (node === undefined) return null
      return bind(
        {
          TypeCast: {
            arg: node,
            typeName: { ...elementTypeName(element), arrayBounds: [{ Integer: { ival: -1 } }] },
          },
        },
        undefined,
        true,
      ).value
    }
    return implicitOperand(arg, target, definition)
  }
  const modifyScalar = (
    operand: EvalExpression,
    type: ScalarType,
    modifier: number,
    explicit: boolean,
  ): EvalExpression | null => {
    if (!Number.isInteger(modifier) || modifier < 0 || modifier > 2147483647) return null
    const conversion = builtinCast(type, type)
    if (conversion?.method !== 'f' || !conversion.implementation) return null
    const callable = builtinMetadata(conversion.implementation)
    if (
      callable.kind !== 'function' ||
      ![2, 3].includes(callable.args.length) ||
      callable.args[1] !== 'pg_catalog.int4' ||
      (callable.args.length === 3 && callable.args[2] !== 'pg_catalog.bool')
    )
      return null
    return {
      kind: 'call',
      call: { kind: 'function', signature: conversion.implementation, type },
      operands: [
        operand,
        {
          kind: 'certain',
          expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(modifier) },
        },
        ...(callable.args.length === 3
          ? [
              {
                kind: 'certain' as const,
                expression: {
                  kind: 'boolean' as const,
                  type: 'pg_catalog.bool' as const,
                  value: explicit,
                },
              },
            ]
          : []),
      ],
    }
  }
  // A cast from another type whose function takes the target's modifier, bound without one, as the
  // parser calls the function: with the modifier, which a length coercion after a call without one
  // does not stand for. None where the cast's function takes no modifier.
  const castWithModifier = (
    value: EvalExpression,
    source: ScalarType | null,
    type: ScalarType,
    modifier: number,
  ): EvalExpression | null => {
    if (source === null || source === type) return null
    const taking = (signature: string | null): boolean =>
      signature !== null && builtinMetadata(signature).args.length > 1
    if (value.kind === 'array-coerce')
      return value.sourceElementType !== value.elementType && taking(value.conversion.signature)
        ? { ...value, modifier }
        : null
    // A constructor whose members were cast in place of the array it makes.
    if (value.kind === 'array-constructor' && source.startsWith('array:')) {
      const from = value.multidimensional ? source : arrayElementBaseType(source.slice(6))
      const to = value.multidimensional ? type : arrayElementBaseType(type.slice(6))
      const operands = value.operands.map((operand) =>
        castWithModifier(operand, from as ScalarType, to as ScalarType, modifier),
      )
      return operands.some((operand) => operand !== null)
        ? {
            ...value,
            operands: operands.map((operand, index) => operand ?? value.operands[index]!),
          }
        : null
    }
    if (value.kind !== 'call' || value.operands.length < 2) return null
    const cast = builtinCast(source, type)
    if (cast?.method !== 'f' || value.call.signature !== cast.implementation) return null
    return {
      ...value,
      ...(parseFacts ? { parsed: { form: 'length' as const, typmod: modifier } } : {}),
      operands: [
        value.operands[0]!,
        {
          kind: 'certain',
          expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(modifier) },
        },
        ...value.operands.slice(2),
      ],
    }
  }
  // What coerce_type_typmod leaves where a cast's target has a type modifier: nothing when the
  // operand already has it, otherwise the length-coercion call.
  const lengthForm = (operand: EvalExpression, typmod: number): CastForm => {
    const known = parsedTypmod(operand)
    if (known === null) return { form: 'unknown' }
    return known === typmod ? { form: 'none' } : { form: 'length', typmod }
  }
  // What coerce_type_typmod adds over a node of the target type where the target has no type
  // modifier: nothing when the node has none either, otherwise a RelabelType to none, which a
  // constant takes in place.
  const unmodifiedStep = (bound: Bound, value: EvalExpression): EvalExpression => {
    if (value.kind === 'certain') return value
    const known = parsedTypmod(value)
    if (known === -1) return value
    const collation = collationFact(bound.type, bound.collation)
    return withOmitted(
      { ...bound, value },
      known === null || collation === null
        ? { form: 'unknown' }
        : { form: 'relabel', typmod: -1, collation },
    ).value!
  }
  // The facts of a cast to a type without a modifier, over the operand as the cast read it. A
  // binary-compatible cast to another type is a RelabelType with the result's collation; to the
  // operand's own type the parser builds no node, and the modifier step follows unless the cast
  // is the inner step of a cast whose target has a modifier.
  const castFacts = (result: Bound, operand: Bound, modifierStep: boolean): Bound => {
    if (!parseFacts || !result.value || !operand.value) return result
    const value = result.value
    // A value of a domain has the domain's type in the parser's tree, which a cast to the base
    // type relabels; the bound tree gives it the base type.
    const domainValue = operand.nominalDomain !== undefined
    if (value === operand.value) {
      // A cast of a domain's value to the base type is a RelabelType with no modifier, which
      // the base type's own lack of one leaves alone.
      const collation = collationFact(result.type, result.collation)
      return domainValue
        ? withOmitted(
            result,
            collation ? { form: 'relabel', typmod: -1, collation } : { form: 'unknown' },
          )
        : modifierStep
          ? { ...result, value: unmodifiedStep(operand, value) }
          : result
    }
    if (
      value.kind !== 'call' ||
      value.call.kind !== 'cast' ||
      value.call.signature !== null ||
      value.operands[0] !== operand.value ||
      value.parsed
    )
      return result
    // The parser has no cast from type unknown: a cast to a string type is one CoerceViaIO.
    if (operand.unknownSource)
      return { ...result, value: { ...value, parsed: { form: 'coerce-via-io' } } }
    if (result.type !== operand.type) {
      const collation = collationFact(result.type, result.collation)
      return {
        ...result,
        value: {
          ...value,
          parsed: collation ? { form: 'relabel', typmod: -1, collation } : { form: 'unknown' },
        },
      }
    }
    const stepped = modifierStep ? unmodifiedStep(operand, operand.value) : operand.value
    const step = stepped.omitted?.at(-1)
    const domainCollation = domainValue ? collationFact(result.type, result.collation) : null
    return {
      ...result,
      value: {
        ...value,
        parsed: domainValue
          ? domainCollation
            ? { form: 'relabel', typmod: -1, collation: domainCollation }
            : { form: 'unknown' }
          : stepped === operand.value
            ? { form: 'none' }
            : step?.form === 'relabel'
              ? step
              : { form: 'unknown' },
      },
    }
  }
  const bindArray = (
    node: unknown,
    target?: {
      type: ArrayElementType
      name: Fields
      modifiers?: readonly number[]
      stored?: true
      // The type the context gives the array, which no cast writes.
      implied?: true
    },
  ): Bound => {
    const array = fields(fields(node)?.['A_ArrayExpr'])
    if (!array) return unbound()
    const selected = arrayConstructorBindings?.get(node)
    const genericRecord =
      selected?.type === 'array:anonymous-record:[]' || target?.type === 'anonymous-record:[]'
    // An array not cast explicitly coerces its elements to their common type without a modifier
    // step (coerce_to_common_type), where an explicit cast applies the cast's modifier to each.
    const common =
      (selected !== undefined && !genericRecord && target === undefined) ||
      target?.stored === true ||
      target?.implied === true
    if (selected && !genericRecord) {
      const element = arrayLikeElementType(selected.type)!
      if (target && target.type !== element) return unbound()
      target ??= { type: element, name: elementTypeName(element) }
    }
    const members = Array.isArray(array['elements']) ? array['elements'] : []
    if (members.length === 0 && !target && !genericRecord) return unbound()
    const args = members.map((member) =>
      fields(fields(member)?.['A_ArrayExpr'])
        ? bindArray(member, target)
        : genericRecord && target && compositeProfile(arrayElementBaseType(target.type))
          ? bind({ TypeCast: { arg: member, typeName: target.name } })
          : bind(member),
    )
    if (
      args.some((arg) => arg.unknownField) &&
      (!target ||
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(arrayElementBaseType(target.type)))
    )
      return unbound()
    const multidimensional =
      args.some((arg) => arg.nominalDomain === undefined && arg.type?.startsWith('array:')) ||
      members.some((member) => fields(fields(member)?.['A_ArrayExpr']))
    const candidates = multidimensional
      ? args.map((arg) => ({
          ...arg,
          type: arg.type?.startsWith('array:') ? (arg.type.slice(6) as ArrayElementType) : null,
        }))
      : args
    if (
      literalOrigin === 'stored' &&
      !selected &&
      !target?.stored &&
      !anonymousRecordProfile(target?.type ?? '') &&
      candidates.some((arg) => compositeProfile(arrayElementBaseType(arg.type ?? '')))
    )
      return unbound()
    if (multidimensional && !target && candidates.every((arg) => arg.type === null))
      return unbound()
    const genericMembers = genericRecord
      ? candidates.map((arg) =>
          arg.type
            ? genericRecordType(arrayElementBaseType(arg.type) as ScalarType)
            : arg.literal
              ? ('anonymous-record:[]' as const)
              : null,
        )
      : []
    const inferred =
      (genericRecord
        ? genericMembers.length === 0
          ? ('anonymous-record:[]' as const)
          : genericMembers.every((type) => type !== null)
            ? commonAnonymousRecordType(genericMembers as ScalarType[])
            : null
        : target?.type) ??
      (genericRecord
        ? null
        : multidimensional
          ? (commonType(args)?.slice(6) as ArrayElementType | undefined)
          : commonType(candidates))
    const nominal =
      !genericRecord && !target && !multidimensional ? commonNominalDomain(args) : undefined
    if (!inferred || (inferred.startsWith('array:') && !nominal)) return unbound()
    const identity = nominal ? (JSON.parse(nominal) as [string, string]) : null
    const element =
      identity && !inferred.startsWith('domain:')
        ? domainElementType(
            { schema: identity[0], name: identity[1] },
            inferred as Exclude<ScalarType, `domain:${string}`>,
          )
        : (inferred as ArrayElementType)
    const type = arrayType(element)
    const definition = element.startsWith('enum:')
      ? enums.find((item) => enumType(item) === element)
      : undefined
    const operands = members.map((member, index) => {
      let arg = args[index]!
      if (multidimensional) {
        if (target?.modifiers?.length) {
          if (fields(fields(member)?.['A_ArrayExpr'])) return arg.value
          let value = bind({
            TypeCast: {
              arg: member,
              typeName: { ...target.name, arrayBounds: [{ Integer: { ival: -1 } }] },
            },
          }).value
          for (const modifier of target.modifiers) {
            if (!value) return null
            value = {
              kind: 'array-typmod',
              type,
              elementType: element,
              modifier,
              operand: castWithModifier(value, boundType(args[index]!), type, modifier) ?? value,
            }
          }
          return value
        }
        if (!arg.value && fields(fields(member)?.['A_ArrayExpr']))
          arg = bindArray(member, { type: element, name: elementTypeName(element) })
        return target
          ? bind({
              TypeCast: {
                arg: member,
                typeName: { ...target.name, arrayBounds: [{ Integer: { ival: -1 } }] },
              },
            }).value
          : coerceBound(arg, type, member)
      }
      if (target)
        arg = bind(
          {
            TypeCast: {
              arg: member,
              typeName: target.name,
              ...(parseFacts && common ? { __pgsid_modifier_step: false } : {}),
            },
          },
          undefined,
          undefined,
          member,
        )
      if (arg.literal?.kind === 'string' && element !== 'pg_catalog.text')
        arg = bind({ TypeCast: { arg: member, typeName: elementTypeName(element) } })
      let value = coerceBound(arg, arrayElementBaseType(element) as ScalarType, member, definition)
      const base = arrayElementBaseType(element) as ScalarType
      for (const modifier of target?.modifiers ?? []) {
        if (!value) return null
        value =
          castWithModifier(value, boundType(args[index]!), base, modifier) ??
          modifyScalar(value, base, modifier, true)
      }
      return value
    })
    if (!operands.every((operand): operand is EvalExpression => operand !== null)) return unbound()
    if (
      selected &&
      (selected.multidimensional !== multidimensional ||
        (!genericRecord && arrayLikeElementType(selected.type) !== element))
    )
      return unbound()
    const resultType = genericRecord ? type : (selected?.type ?? type)
    return {
      type: resultType,
      collation:
        (multidimensional
          ? arrayCollations(args.map((arg) => arg.collation))
          : combineCollations(args.map((arg) => arg.collation))) ?? arrayElementCollation(element),
      value: {
        kind: 'array-constructor',
        type: resultType,
        elementType: element,
        multidimensional,
        operands,
      },
    }
  }
  const arrayOutputEnum = (type: string): EnumInfo | undefined => {
    type = arrayElementBaseType(type)
    while (type.startsWith('array:')) type = arrayElementBaseType(type.slice(6))
    return type.startsWith('enum:') ? enums.find((item) => enumType(item) === type) : undefined
  }
  const resultEnum = (type: ScalarType, args: readonly Bound[]): EnumInfo | undefined =>
    type.startsWith('array:enum:')
      ? enums.find((item) => enumType(item) === type.slice(6))
      : args.find((arg) => arg.enum)?.enum
  const ownerMatches = (names: readonly string[]): boolean =>
    !!rowOwner &&
    ((names.length === 1 && names[0] === rowOwner.name) ||
      (names.length === 2 && names[0] === rowOwner.schema && names[1] === rowOwner.name))
  const ownerRowReference = (node: unknown): boolean => {
    const items = fields(fields(node)?.['ColumnRef'])?.['fields']
    if (!Array.isArray(items)) return false
    if (fields(items.at(-1))?.['A_Star']) return ownerMatches(strings(items.slice(0, -1)) ?? [])
    const names = strings(items)
    return !!(
      names?.length === 1 &&
      ownerMatches(names) &&
      !['tableoid', 'ctid', 'xmin', 'cmin', 'xmax', 'cmax'].includes(names[0]!) &&
      !columns.some((c) => c.name === names[0])
    )
  }
  const bindOwnerRow = (): Bound => {
    if (!rowOwner) return unbound()
    const name = [rowOwner.schema, rowOwner.name]
        .map((s) => '"' + s.replaceAll('"', '""') + '"')
        .join('.'),
      type = catalogCompositeType(name, compositeGraph, rangeTypes),
      profile = type ? compositeProfile(type) : null,
      definition = profile?.graph.definitions.find((n) => n.identity === profile.identity)
    if (!type || !profile || !definition || definition.fields.length !== columns.length)
      return unbound()
    const operands: EvalExpression[] = []
    for (const [i, field] of definition.fields.entries()) {
      if (field.name !== columns[i]?.name) return unbound()
      const arg = bind({ ColumnRef: { fields: [{ String: { sval: field.name } }] } })
      if (!arg.value || arg.type !== compositeFieldType(profile, field.type)) return unbound()
      operands.push(arg.value)
    }
    return {
      type,
      value: {
        kind: 'composite-constructor',
        type,
        wholeRow: true,
        operands,
        projectable: operands.map(() => true),
        ...(parseFacts ? { parsedNode: 'var' as const } : {}),
      },
    }
  }
  const anonymousSourceRow = (node: unknown): Fields | null => {
    const wrapper = fields(node)
    if (wrapper?.['RowExpr']) return fields(wrapper['RowExpr'])
    const cast = fields(wrapper?.['TypeCast'])
    return cast ? anonymousSourceRow(cast['arg']) : null
  }
  const expandRowArguments = (args: readonly unknown[]): unknown[] | null => {
    const expanded: unknown[] = []
    for (const arg of args) {
      const wrapper = fields(arg),
        column = fields(wrapper?.['ColumnRef']),
        names = column?.['fields']
      if (Array.isArray(names) && fields(names.at(-1))?.['A_Star']) {
        const qualifier = strings(names.slice(0, -1))
        if (!qualifier || !ownerMatches(qualifier)) return null
        expanded.push(
          ...columns.map((c) => ({ ColumnRef: { fields: [{ String: { sval: c.name } }] } })),
        )
        continue
      }
      const indirect = fields(wrapper?.['A_Indirection']),
        items = indirect?.['indirection']
      if (!Array.isArray(items) || !fields(items.at(-1))?.['A_Star']) {
        expanded.push(arg)
        continue
      }
      const source =
          items.length === 1
            ? indirect!['arg']
            : { A_Indirection: { arg: indirect!['arg'], indirection: items.slice(0, -1) } },
        parent = bind(source),
        profile = parent.type ? compositeProfile(parent.type) : null,
        root = profile?.graph.definitions.find((n) => n.identity === profile.identity),
        anonymous = anonymousRecordProfile(parent.type ?? '')
      const fields0 =
        root?.fields.map((f) => f.name) ??
        (parent.value?.kind === 'composite-constructor' && anonymous?.length === 1
          ? anonymous[0]!.fields.map((_, i) => 'f' + (i + 1))
          : null)
      if (!fields0) return null
      expanded.push(
        ...fields0.map((name) => ({
          A_Indirection: { arg: source, indirection: [{ String: { sval: name } }] },
        })),
      )
    }
    return expanded
  }
  const projectField = (parent: Bound, name: string, source: unknown): Bound => {
    const anonymous = anonymousRecordProfile(parent.type ?? '')
    if (anonymous) {
      if (
        anonymous.length !== 1 ||
        parent.value?.kind !== 'composite-constructor' ||
        !/^f[1-9][0-9]*$/.test(name)
      )
        return unbound()
      const index = Number(name.slice(1)) - 1,
        descriptor = anonymous[0]!.fields[index],
        row = anonymousSourceRow(source),
        raw = row?.['args'] ?? [],
        args = Array.isArray(raw) ? expandRowArguments(raw) : null
      if (!descriptor || !args || index >= args.length) return unbound()
      const selected = bind(args[index]),
        type = arrayElementBaseType(descriptor.type) as ScalarType,
        domain = domainElementDefinition(descriptor.type)
      return {
        type,
        value: { kind: 'composite-field', type, operand: parent.value, index },
        ...(selected.collation ? { collation: selected.collation } : {}),
        ...(descriptor.enum
          ? { enum: { ...descriptor.enum, values: [...descriptor.enum.values] } }
          : {}),
        ...(domain ? { nominalDomain: JSON.stringify([domain.schema, domain.name]) } : {}),
        ...(selected.enumDomain !== undefined ? { enumDomain: selected.enumDomain } : {}),
        ...(descriptor.unknown ? { unknownField: true as const } : {}),
      }
    }
    const profile = parent.type ? compositeProfile(parent.type) : null
    const root = profile?.graph.definitions.find((n) => n.identity === profile.identity)
    const index = root?.fields.findIndex((f) => f.name === name) ?? -1,
      field = root?.fields[index]
    const type = profile && field ? compositeFieldType(profile, field.type) : null
    if (!parent.value || !type || !profile || !field) return unbound()
    const declared = profile.graph.definitions.find((n) => n.identity === field.type),
      physical = compositePhysicalType(profile, field.type)
    const definition =
      physical?.kind === 'e'
        ? {
            schema: physical.schema,
            name: physical.name,
            values: physical.enumLabels ?? [],
            inputFunction: physical.input ?? undefined,
            outputFunction: physical.output ?? undefined,
            jsonConversion: physical.jsonCast ? ('cast' as const) : ('label' as const),
          }
        : undefined
    return {
      type,
      value: { kind: 'composite-field', type, operand: parent.value, index },
      ...(definition ? { enum: definition } : {}),
      ...(declared?.kind === 'd'
        ? { nominalDomain: JSON.stringify([declared.schema, declared.name]) }
        : {}),
      ...(field.collation
        ? {
            collation: {
              kind: field.collationIsC
                ? 'C'
                : field.collationDeterministic
                  ? 'deterministic'
                  : 'other',
              ...(field.collationIsC !== true && field.collationDeterministic === false
                ? { nondeterministic: true as const }
                : {}),
              identity: field.collationIsC
                ? 'C'
                : field.collationIsDefault
                  ? 'default'
                  : field.collation,
              ...(field.collationIsDefault ? { default: true as const } : {}),
            },
          }
        : {}),
    }
  }
  const hasField = (parent: Bound, name: string): boolean => {
    const profile = parent.type ? compositeProfile(parent.type) : null,
      root = profile?.graph.definitions.find((n) => n.identity === profile.identity),
      anonymous = anonymousRecordProfile(parent.type ?? '')
    return (
      !!root?.fields.some((f) => f.name === name) ||
      !!(
        anonymous?.length === 1 &&
        /^f[1-9][0-9]*$/.test(name) &&
        anonymous[0]!.fields[Number(name.slice(1)) - 1]
      )
    )
  }
  const activeCoercions = new Set<unknown>()
  // Stored constants bound as written to learn their type, where the capture cannot express them.
  const opaqueConstants = new Set<unknown>()
  const storedType = (name: unknown): Omit<Bound, 'value'> | null => {
    if (typeof name !== 'string') return null
    const builtin = catalogScalarType(name)
    if (builtin) return { type: builtin }
    const parts = catalogTypeNames(name),
      domain =
        parts?.length === 2
          ? domains.find((d) => d.schema === parts[0] && d.name === parts[1])
          : undefined,
      definition = catalogEnumDefinition(name, enums, domain?.oid, domains),
      type =
        (definition ? enumType(definition) : null) ??
        catalogArrayType(
          name,
          domain?.oid,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ) ??
        catalogBaseScalarType(name, domain?.oid, domains, rangeTypes) ??
        catalogCompositeType(name, compositeGraph, rangeTypes) ??
        compositeDomainBaseType(domain, domains, compositeGraph, rangeTypes)
    if (!type) return null
    const member = type.startsWith('array:') ? arrayElementBaseType(type.slice(6)) : null,
      enumDefinition =
        definition ??
        (member?.startsWith('enum:') ? enums.find((e) => enumType(e) === member) : undefined)
    return {
      type,
      ...(enumDefinition ? { enum: enumDefinition } : {}),
      ...(domain
        ? {
            nominalDomain: JSON.stringify([domain.schema, domain.name]),
            ...(definition ? { enumDomain: domain.oid } : {}),
          }
        : {}),
    }
  }
  let storedArguments: ((index: number) => Bound) | undefined
  let storedCaseTest: Bound | undefined
  let nextCaseBinding = 0
  const quoteTextArgument = (raw: unknown, operand: Bound): Bound => {
    const source = boundType(operand)
    if (!source || !operand.value) return unbound()
    const native = elementTypeName(source as ScalarType),
      names = strings(native['names'])
    let definition = compositeGraph?.definitions.find(
      (d) => names?.length === 2 && d.schema === names[0] && d.name === names[1],
    )
    if (Array.isArray(native['arrayBounds']) && native['arrayBounds'].length)
      definition = compositeGraph?.definitions.find((d) => d.identity === definition?.array)
    const seen = new Set<string>()
    while (definition?.kind === 'd' && definition.base && !seen.has(definition.identity)) {
      seen.add(definition.identity)
      definition = compositeGraph?.definitions.find((d) => d.identity === definition?.base)
    }
    const selected = definition?.textCast
    const ordinary = builtinCast(source, 'pg_catalog.text')
    const unavailable =
      (selected === undefined &&
        !source.startsWith('pg_catalog.') &&
        !anonymousRecordProfile(source)) ||
      (selected &&
        ((selected.method === 'b' && ordinary?.method !== 'b') ||
          (selected.method === 'f' && selected.function !== ordinary?.implementation)))
    if (unavailable) {
      // The output runs a catalog-selected cast or a type the snapshot does not describe.
      const absent: EvalExpression = {
        kind: 'uncertain',
        type: 'pg_catalog.text',
        reason: 'context',
      }
      return {
        type: 'pg_catalog.text',
        collation: defaultCollation,
        value: {
          kind: 'case',
          type: 'pg_catalog.text',
          branches: [
            {
              when: {
                kind: 'null-test',
                type: 'pg_catalog.bool',
                operand: operand.value,
                negated: false,
                datum: true,
              },
              then:
                selected?.strict === true
                  ? {
                      kind: 'certain',
                      expression: { kind: 'text', type: 'pg_catalog.text', value: null },
                    }
                  : absent,
            },
          ],
          otherwise: absent,
        },
      }
    }
    return bind({
      TypeCast: {
        arg: raw,
        typeName: { names: ['pg_catalog', 'text'].map((sval) => ({ String: { sval } })) },
      },
    })
  }
  const strictQuotedCall = (result: Bound, operand: Bound): Bound => {
    const type = boundType(operand)
    if (!type || !operand.value || result.value?.kind !== 'call') return unbound()
    let binding: string
    do binding = `__pgsid_quote_operand_${nextCaseBinding++}`
    while (columns.some((column) => column.name === binding))
    const reference: Bound = {
      ...operand,
      type,
      literal: undefined,
      value: {
        kind: 'input',
        type: type as ScalarType,
        name: binding,
        ...(operand.enum ? { enum: operand.enum } : {}),
      },
    }
    const outer = storedArguments
    let converted: Bound
    storedArguments = (index) => (index === 0 ? reference : unbound())
    try {
      converted = quoteTextArgument({ PgsidStoredArgument: { index: 0 } }, reference)
    } finally {
      storedArguments = outer
    }
    if (!converted.value) return unbound()
    return {
      ...result,
      value: {
        kind: 'case',
        type: 'pg_catalog.text',
        scrutinee: { expression: operand.value, binding },
        branches: [
          {
            when: {
              kind: 'null-test',
              type: 'pg_catalog.bool',
              operand: reference.value!,
              negated: false,
              datum: true,
            },
            then: {
              kind: 'certain',
              expression: { kind: 'text', type: 'pg_catalog.text', value: null },
            },
          },
        ],
        otherwise: { ...result.value, operands: [converted.value] },
        ...(parseFacts ? { parsedCall: { ...result.value, operands: [operand.value] } } : {}),
      },
    }
  }
  // PostgreSQL's common type of expressions resolved together in order, as COALESCE and the
  // columns of VALUES resolve them, with each expression coerced to it.
  const unifyInOrder = (
    nodes: readonly unknown[],
    args: readonly Bound[],
  ): { type: ScalarType; values: EvalExpression[]; bound: Omit<Bound, 'value'> } | null => {
    if (args.some((arg) => arg.unknownField)) return null
    if (args.some((arg) => !arg.value && !arg.literal)) return null
    const coercedType = args.some(
      (arg) =>
        arg.type?.startsWith('array:') ||
        anonymousRecordProfile(arg.type ?? '') !== null ||
        compositeProfile(arg.type ?? '') !== null ||
        arg.type === 'pg_catalog.float4' ||
        arg.type === 'pg_catalog.float8' ||
        arg.type === 'pg_catalog."numeric"' ||
        isOidType(arg.type),
    )
      ? (commonType(args) ?? undefined)
      : undefined
    const integerType = integerCommonType(args)
    const typed = args.flatMap((arg) => (arg.type ? [arg.type] : []))
    const textTypes = ['pg_catalog.text', 'pg_catalog."varchar"']
    const networkType = networkCommonType(args)
    const bitType = bitCommonType(args)
    const macType = macCommonType(args)
    const type =
      coercedType ??
      integerType ??
      networkType ??
      macType ??
      bitType ??
      typed[0] ??
      'pg_catalog.text'
    if (
      coercedType === undefined &&
      integerType === undefined &&
      networkType === undefined &&
      macType === undefined &&
      bitType === undefined &&
      typed.some(
        (other) => other !== type && !(textTypes.includes(type) && textTypes.includes(other)),
      )
    )
      return null
    const definition = resultEnum(type, args)
    const operands = args.map((arg, index): EvalExpression | null =>
      type === 'pg_catalog.bool' && arg.type === 'pg_catalog.bool'
        ? // A value read back out of rows has no expression of its own to lower.
          nodes[index] === null || nodes[index] === undefined
          ? arg.value
          : { kind: 'check', type, expression: lower(nodes[index]) }
        : coercedType !== undefined
          ? coerceBound(arg, type, nodes[index], definition)
          : integerType === undefined
            ? materialize(arg, type, definition)
            : materializeInteger(arg, type),
    )
    if (!operands.every((value): value is EvalExpression => value !== null)) return null
    const bound = {
      type,
      ...(definition && type.startsWith('enum:') ? { enum: definition } : {}),
      enumDomain: commonEnumDomain(args),
      nominalDomain: commonNominalDomain(args),
      ...(type.startsWith('array:')
        ? { collation: arrayCollations(args.map((arg) => arg.collation)) }
        : [
              'pg_catalog.name',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
            ].includes(type)
          ? { collation: combineCollations(args.map((arg) => arg.collation)) }
          : {}),
    }
    return { type, values: operands, bound }
  }

  // The columns of the table-free rows a subquery reads, innermost last. A name resolves in the
  // innermost scope holding it before any outer column, as PostgreSQL resolves a subquery's names.
  const rowScopes: { alias: string | null; columns: ReadonlyMap<string, Bound> }[] = []
  let nextRowColumn = 0
  const rowColumnName = (): string => {
    let name: string
    do name = `__pgsid_row_${nextRowColumn++}`
    while (columns.some((column) => column.name === name))
    return name
  }
  const scopedRowColumn = (names: readonly string[]): Bound | undefined => {
    for (const scope of [...rowScopes].reverse()) {
      if (names.length === 1 && scope.columns.has(names[0]!)) return scope.columns.get(names[0]!)
      if (names.length === 2 && scope.alias === names[0])
        return scope.columns.get(names[1]!) ?? unbound()
    }
    return undefined
  }
  const withRowScope = <T>(
    alias: string | null,
    scoped: ReadonlyMap<string, Bound>,
    read: () => T,
  ): T => {
    rowScopes.push({ alias, columns: scoped })
    try {
      return read()
    } finally {
      rowScopes.pop()
    }
  }
  // What a value read back out of a row still says about it. The literal it was written as is
  // not among that: whoever reads the row reads a value of its resolved type.
  const rowDescription = ({
    literal: _literal,
    unknownField: _unknown,
    value: _value,
    ...rest
  }: Partial<Bound>): Omit<Bound, 'type' | 'value'> => rest
  // A row's column as the input its consumer reads, keeping what the bound value says about it.
  const rowColumn = (bound: Partial<Bound>, type: ScalarType): Bound => ({
    ...rowDescription(bound),
    type,
    value: {
      kind: 'input',
      type,
      name: rowColumnName(),
      ...(bound.enum && type.startsWith('enum:') ? { enum: bound.enum } : {}),
    },
  })
  // The inputs a subquery reads as columns of a query around it: the table's, and those of the
  // subqueries it stands in.
  const outerColumns = (): ReadonlySet<string> =>
    new Set([
      ...columns.map((column) => column.name),
      ...rowScopes.flatMap((scope) =>
        [...scope.columns.values()].flatMap((column) =>
          column.value?.kind === 'input' ? [column.value.name] : [],
        ),
      ),
    ])
  // Whether a bound value reads one of these inputs anywhere inside it.
  const readsInput = (node: unknown, names: ReadonlySet<string>): boolean => {
    if (!node || typeof node !== 'object') return false
    if (Array.isArray(node)) return node.some((item) => readsInput(item, names))
    const value = node as Record<string, unknown>
    if (
      (value['kind'] === 'input' || value['kind'] === 'input-null-test') &&
      typeof value['name'] === 'string' &&
      names.has(value['name'])
    )
      return true
    return Object.values(value).some((item) => readsInput(item, names))
  }
  // A literal a query yields takes its type: an integer one is int4 (larger ones are already
  // typed), and an unknown one becomes text, as PostgreSQL resolves an output column.
  const resolvedOutput = (bound: Bound): Bound | null => {
    if (bound.unknownField) return null
    if (bound.type && bound.value) return bound
    const type =
      bound.type ??
      (bound.literal?.kind === 'integer'
        ? 'pg_catalog.int4'
        : bound.literal
          ? 'pg_catalog.text'
          : null)
    const value = type && materialize(bound, type, bound.enum)
    return type && value ? { ...bound, type, value } : null
  }
  // The rows of VALUES, each column resolved to one type over every row.
  const bindValuesRows = (
    lists: unknown,
  ): { columns: { name: string; bound: Bound }[]; rows: EvalExpression[][] } | null => {
    if (!Array.isArray(lists) || !lists.length) return null
    const rows = lists.map((list) => fields(fields(list)?.['List'])?.['items'])
    if (!rows.every((row): row is unknown[] => Array.isArray(row) && row.length > 0)) return null
    const width = rows[0]!.length
    if (rows.some((row) => row.length !== width)) return null
    const columnsOut: { name: string; bound: Bound }[] = []
    const values: EvalExpression[][] = rows.map(() => [])
    for (let index = 0; index < width; index++) {
      const nodes = rows.map((row) => row[index])
      const unified = unifyInOrder(
        nodes,
        nodes.map((item) => bind(item)),
      )
      if (!unified) return null
      columnsOut.push({
        name: `column${index + 1}`,
        bound: rowColumn(unified.bound, unified.type),
      })
      unified.values.forEach((value, row) => values[row]!.push(value))
    }
    return { columns: columnsOut, rows: values }
  }
  // An output's aggregate calls, each replaced by a column its result is read through; null when an
  // aggregate is one this does not model, such as one with DISTINCT, ORDER BY, FILTER or a window.
  const aggregateOutputs = (
    targets: readonly unknown[],
  ): { targets: unknown[]; calls: { name: string; call: Fields }[] } | null => {
    const calls: { name: string; call: Fields }[] = []
    let refused = false
    const aggregateName = (node: unknown): Fields | null => {
      const call = fields(fields(node)?.['FuncCall'])
      const names = strings(call?.['funcname'])
      if (!call || !names || names.length > 2 || (names.length === 2 && names[0] !== 'pg_catalog'))
        return null
      return callables.some(
        ({ item }) =>
          item.kind === 'aggregate' && item.schema === 'pg_catalog' && item.name === names.at(-1),
      )
        ? call
        : null
    }
    const holdsAggregate = (node: unknown): boolean =>
      Array.isArray(node)
        ? node.some(holdsAggregate)
        : !!node &&
          typeof node === 'object' &&
          fields(node)?.['SubLink'] === undefined &&
          (aggregateName(node) !== null || Object.values(node).some(holdsAggregate))
    const replace = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(replace)
      if (!node || typeof node !== 'object' || fields(node)?.['SubLink'] !== undefined) return node
      const call = aggregateName(node)
      if (call) {
        if (
          call['agg_distinct'] === true ||
          call['agg_order'] !== undefined ||
          call['agg_filter'] !== undefined ||
          call['agg_within_group'] === true ||
          call['over'] !== undefined ||
          call['func_variadic'] === true ||
          holdsAggregate(call['args'])
        )
          refused = true
        const name = rowColumnName()
        calls.push({ name, call })
        return { ColumnRef: { fields: [{ String: { sval: name } }] } }
      }
      return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, replace(value)]))
    }
    const rewritten = targets.map(replace)
    return refused ? null : { targets: rewritten, calls }
  }
  // An aggregate as its catalog row advances it, with arguments bound over the query's rows.
  const bindAggregation = (call: Fields): Omit<Aggregation, 'name'> | null => {
    const name = strings(call['funcname'])!.at(-1)!
    const nodes = call['agg_star'] === true ? [] : Array.isArray(call['args']) ? call['args'] : []
    if (nodes.some((item) => fields(item)?.['NamedArgExpr'] !== undefined)) return null
    const args = nodes.map((item) => bind(item))
    if (args.some((arg) => arg.unknownField || (!arg.value && !arg.literal))) return null
    const resolved = candidate('aggregate', name, args, bind, false, (arg, target, definition) =>
      coerceBound(arg, target, nodes[args.indexOf(arg)], definition),
    )
    const item = resolved?.item
    if (!resolved || !item || item.kind !== 'aggregate' || item.schema !== 'pg_catalog') return null
    const support = item.aggregate
    // An internal state lives in memory the server alone describes, and a final function taking
    // the arguments too reads more than the state.
    if (
      item.aggKind !== 'n' ||
      !support ||
      support.transitionType === 'pg_catalog.internal' ||
      support.finalExtra
    )
      return null
    const state = catalogScalarType(support.transitionType)
    const type = resolved.resultType ?? catalogScalarType(item.result)
    if (!state || !type) return null
    const transition = builtinMetadata(support.transition)
    const final = support.final ? builtinMetadata(support.final) : null
    if (transition.kind !== 'function' || (final && final.kind !== 'function')) return null
    let initial: EvalExpression | null = null
    if (support.initialValue !== null) {
      const parts = support.transitionType.match(/(?:"(?:[^"]|"")*"|[^."])+/gu) ?? []
      const bound = bind({
        TypeCast: {
          arg: { A_Const: { sval: { sval: support.initialValue } } },
          typeName: {
            names: parts.map((part) => ({
              String: {
                sval: part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part,
              },
            })),
          },
        },
      })
      if (bound.type !== state || !bound.value) return null
      initial = bound.value
    }
    // A strict transition starting from no value takes the first argument as its state.
    if (
      transition.strict &&
      initial === null &&
      (resolved.operands.length !== 1 || boundType(args[0]!) === null)
    )
      return null
    return {
      type,
      state,
      initial,
      arguments: resolved.operands,
      transition: {
        call: { kind: 'function', signature: support.transition, type: state },
        strict: transition.strict,
      },
      final:
        final && support.final
          ? { call: { kind: 'function', signature: support.final, type }, strict: final.strict }
          : null,
    }
  }
  // The rows of a set-returning call, selected among the set-returning builtins as PostgreSQL
  // selects a function: an integer generate_series, or unnest of one array.
  const bindFunctionRows = (
    node: unknown,
  ): { source: FunctionRows; bound: Omit<Bound, 'value'>; type: ScalarType } | null => {
    const call = fields(fields(node)?.['FuncCall'])
    const names = strings(call?.['funcname'])
    if (!call || !names || names.length > 2 || (names.length === 2 && names[0] !== 'pg_catalog'))
      return null
    if (
      call['agg_star'] === true ||
      call['agg_distinct'] === true ||
      call['func_variadic'] === true ||
      call['over'] !== undefined ||
      call['agg_order'] !== undefined ||
      call['agg_filter'] !== undefined
    )
      return null
    const nodes = Array.isArray(call['args']) ? (call['args'] as unknown[]) : []
    if (nodes.some((item) => fields(item)?.['NamedArgExpr'] !== undefined)) return null
    const name = names.at(-1)!
    if (name !== 'generate_series' && name !== 'unnest') return null
    const args = nodes.map((item) => bind(item))
    if (args.some((arg) => arg.unknownField || (!arg.value && !arg.literal))) return null
    const resolved = candidate(
      'function',
      name,
      args,
      bind,
      false,
      (arg, target, definition) => coerceBound(arg, target, nodes[args.indexOf(arg)], definition),
      undefined,
      setReturningCallables,
    )
    if (!resolved || resolved.item.kind !== 'function' || resolved.item.schema !== 'pg_catalog')
      return null
    const signature = resolved.item.args.join(',')
    if (name === 'generate_series') {
      const type = resolved.item.args[0]
      if (
        (type !== 'pg_catalog.int4' && type !== 'pg_catalog.int8') ||
        !resolved.item.args.every((arg) => arg === type) ||
        resolved.operands.length !== resolved.item.args.length
      )
        return null
      const step: EvalExpression = resolved.operands[2] ?? {
        kind: 'certain',
        expression: { kind: 'integer', type, value: '1' },
      }
      return {
        source: {
          kind: 'series',
          type,
          start: resolved.operands[0]!,
          finish: resolved.operands[1]!,
          step,
        },
        bound: { type },
        type,
      }
    }
    if (signature !== 'pg_catalog.anyarray' || resolved.operands.length !== 1) return null
    const arrayType = boundType(args[0]!)
    if (!arrayType?.startsWith('array:')) return null
    const elementType = arrayType.slice(6) as ScalarType
    return {
      source: { kind: 'unnest', array: resolved.operands[0]!, elementType },
      bound: {
        type: elementType,
        ...(args[0]!.enum && elementType.startsWith('enum:') ? { enum: args[0]!.enum } : {}),
        ...(args[0]!.collation ? { collation: args[0]!.collation } : {}),
      },
      type: elementType,
    }
  }
  // One sort key: a cell of the row compared by the btree comparison its type defaults to, which
  // reads two rows' cells as its inputs.
  const sortKey = (
    key: Bound,
    cell: number,
    descending: boolean,
    nullsFirst: boolean,
  ): NonNullable<RowSet['order']>['keys'][number] | null => {
    const type = key.type!
    const comparator = builtinTypeComparison(
      type.startsWith('array:')
        ? 'pg_catalog.anyarray'
        : type.startsWith('enum:')
          ? 'pg_catalog.anyenum'
          : type,
    )?.comparator
    if (!comparator?.startsWith('function:')) return null
    const [schema, name] = JSON.parse(
      comparator.slice('function:'.length, comparator.indexOf('](') + 1),
    ) as [string, string]
    const left = rowColumn(key, type),
      right = rowColumn(key, type)
    const inputs = [left, right].map((column) => (column.value as { name: string }).name) as [
      string,
      string,
    ]
    const comparison = withRowScope(
      null,
      new Map([
        [inputs[0], left],
        [inputs[1], right],
      ]),
      () =>
        bind({
          FuncCall: {
            funcname: [{ String: { sval: schema } }, { String: { sval: name } }],
            args: inputs.map((input) => ({
              ColumnRef: { fields: [{ String: { sval: input } }] },
            })),
            funcformat: 'COERCE_EXPLICIT_CALL',
          },
        }),
    )
    if (comparison.type !== 'pg_catalog.int4' || !comparison.value) return null
    return { cell, type, descending, nullsFirst, inputs, comparison: comparison.value }
  }
  // ORDER BY. A bare name or a position names an output, as findTargetlistEntrySQL92 resolves
  // them; any other key is an expression over the row, where the query has one row source to
  // read. A key sorts by its type's default btree comparison, ascending with NULLs last unless
  // written otherwise; descending puts NULLs first unless written otherwise.
  //
  // Over a row source of its own, a key that reads none of the row's columns has one value
  // across the rows, so the planner drops it from the sort (pathkey_is_redundant, as
  // get_eclass_for_sort_expr marks an expression without Vars constant), and with every key
  // dropped the rows are not sorted at all. A dropped key's expression is still computed for
  // each row, as the projection computes it. The raw text of each key kept is collected, for a
  // WHERE that may equate it with a constant.
  const bindOrder = (
    clause: unknown,
    outputs: readonly { node: unknown; bound: Bound; name: string | null }[],
    expressions: boolean,
    distinct: boolean,
    row?: { columns: ReadonlySet<string>; junk: EvalExpression[]; kept: unknown[] },
  ): RowSet['order'] | null | undefined => {
    if (clause === undefined && !distinct) return undefined
    if (clause !== undefined && (!Array.isArray(clause) || !clause.length)) return null
    const extras: EvalExpression[] = []
    const keys: NonNullable<RowSet['order']>['keys'][number][] = []
    for (const item of (clause ?? []) as unknown[]) {
      const sortBy = fields(fields(item)?.['SortBy'])
      if (!sortBy || sortBy['useOp'] !== undefined) return null
      const direction = sortBy['sortby_dir'],
        nulls = sortBy['sortby_nulls']
      if (
        !['SORTBY_DEFAULT', 'SORTBY_ASC', 'SORTBY_DESC'].includes(String(direction)) ||
        !['SORTBY_NULLS_DEFAULT', 'SORTBY_NULLS_FIRST', 'SORTBY_NULLS_LAST'].includes(String(nulls))
      )
        return null
      const descending = direction === 'SORTBY_DESC'
      const nullsFirst =
        nulls === 'SORTBY_NULLS_DEFAULT' ? descending : nulls === 'SORTBY_NULLS_FIRST'
      const node = sortBy['node']
      let cell: number | null = null
      // A constant must be an integer naming an output's position; PostgreSQL rejects any other.
      const constant = fields(fields(node)?.['A_Const'])
      if (constant) {
        const integer = fields(constant['ival'])
        if (!integer) return null
        const position = Number(integer['ival'] ?? 0)
        if (!Number.isInteger(position) || position < 1 || position > outputs.length) return null
        cell = position - 1
      }
      const names = strings(fields(fields(node)?.['ColumnRef'])?.['fields'])
      if (cell === null && names?.length === 1) {
        // An output whose name is not known might be the one named.
        if (outputs.some((output) => output.name === null)) return null
        const matches = outputs.flatMap((output, index) =>
          output.name === names[0] ? [index] : [],
        )
        if (matches.length > 1) return null
        if (matches.length === 1) cell = matches[0]!
      }
      let key: Bound
      let written: unknown
      if (cell !== null) {
        key = outputs[cell]!.bound
        written = outputs[cell]!.node ?? {
          ColumnRef: { fields: [{ String: { sval: outputs[cell]!.name } }] },
        }
      } else {
        if (!expressions) return null
        // An aggregate here would make the query aggregate its rows.
        const aggregated = aggregateOutputs([{ ResTarget: { val: node } }])
        if (!aggregated || aggregated.calls.length) return null
        const bound = resolvedOutput(bind(node))
        if (!bound) return null
        cell = outputs.length + extras.length
        extras.push(bound.value!)
        key = bound
        written = node
      }
      // PostgreSQL finds the key's ordering operator before it knows the key is redundant.
      const sorted = sortKey(key, cell, descending, nullsFirst)
      if (!sorted) return null
      if (row && !readsInput(key.value, row.columns)) continue
      keys.push(sorted)
      row?.kept.push(written)
    }
    // DISTINCT sorts by every output after the keys written, so that equal rows meet.
    if (distinct) {
      const written = keys.length
      for (const [cell, output] of outputs.entries()) {
        const sorted = sortKey(output.bound, cell, false, false)
        if (!sorted) return null
        if (row && !readsInput(output.bound.value, row.columns)) continue
        keys.push(sorted)
      }
      // Without a key left every output is one value; without FROM that is one row, and over
      // FROM such a body is refused.
      if (!keys.length) return undefined
      return { extras, keys, distinct: { written } }
    }
    if (!keys.length) {
      row?.junk.push(...extras)
      return undefined
    }
    return { extras, keys }
  }
  // Whether a WHERE may equate each of these sort keys with a constant. The planner makes
  // equivalence classes from the top-level equalities of WHERE whose operator is a btree
  // equality (distribute_qual_to_rels, check_mergejoinable, process_equivalence); a class with
  // a member without Vars is constant (add_eq_member), and a key equal to one of its members is
  // redundant. Folding, negation and pulling up an IN subquery can bring an equality to the
  // top level from deeper in the clause, so every equality, inequality, IN list and IN subquery
  // anywhere in it counts. Sides and keys are compared as written, with casts transparent, a
  // part without the row's columns made one constant, and a form folding could reshape made to
  // match anything.
  const mayPin = (
    where: unknown,
    keys: readonly unknown[],
    alias: string | null,
    scoped: ReadonlyMap<string, Bound>,
  ): boolean => {
    const equalities = new Set(['=', '<>', '!=', '*=', '*<>'])
    // A part that is one value across the rows, and a part folding may make anything. A part
    // holding a subquery may be either, as an uncorrelated one becomes a parameter.
    const constant = { constant: true }
    const wild = { wild: true }
    type Normal = { form: unknown; row: boolean }
    const own = (names: readonly string[]): boolean =>
      scoped.has(names.at(-1)!) &&
      (names.length === 1 || (names.length === 2 && names[0] === alias))
    const scan = (node: unknown): { row: boolean; sublink: boolean } => {
      const found = { row: false, sublink: false }
      const walk = (item: unknown): void => {
        if (Array.isArray(item)) return item.forEach(walk)
        const value = fields(item)
        if (!value) return
        if (value['SubLink'] !== undefined) found.sublink = true
        const names = strings(fields(value['ColumnRef'])?.['fields'])
        if (names && own(names)) found.row = true
        Object.values(value).forEach(walk)
      }
      walk(node)
      return found
    }
    const normalize = (node: unknown): Normal => {
      const value = fields(node)
      const names = strings(fields(value?.['ColumnRef'])?.['fields'])
      if (names)
        return own(names)
          ? { form: { row: names.at(-1) }, row: true }
          : { form: constant, row: false }
      const cast = fields(value?.['TypeCast'])
      if (cast) return normalize(cast['arg'])
      const expression = fields(value?.['A_Expr'])
      if (expression?.['kind'] === 'AEXPR_OP') {
        const left = normalize(expression['lexpr']),
          right = normalize(expression['rexpr'])
        const row = left.row || right.row
        if (!row)
          return { form: left.form === wild || right.form === wild ? wild : constant, row: false }
        return {
          form: { operator: strings(expression['name']), left: left.form, right: right.form },
          row,
        }
      }
      if (node === undefined) return { form: undefined, row: false }
      const found = scan(node)
      if (found.sublink) return { form: wild, row: false }
      return found.row ? { form: wild, row: true } : { form: constant, row: false }
    }
    const matches = (left: unknown, right: unknown): boolean => {
      if (left === wild || right === wild) return true
      if (left && right && typeof left === 'object' && typeof right === 'object') {
        const leftKeys = Object.keys(left),
          rightKeys = Object.keys(right)
        return (
          leftKeys.length === rightKeys.length &&
          leftKeys.every((key) =>
            matches(
              (left as Record<string, unknown>)[key],
              (right as Record<string, unknown>)[key],
            ),
          )
        )
      }
      return left === right
    }
    const sides: Normal[] = []
    const links: [number, number][] = []
    const side = (node: unknown): number => sides.push(normalize(node)) - 1
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(visit)
      const value = fields(node)
      if (!value) return
      const expression = fields(value['A_Expr'])
      const name = strings(expression?.['name'])?.at(-1)
      if (expression && name && equalities.has(name)) {
        if (expression['kind'] === 'AEXPR_OP' && expression['lexpr'] !== undefined)
          links.push([side(expression['lexpr']), side(expression['rexpr'])])
        const listed = expression['rexpr']
        const items = Array.isArray(listed) ? listed : fields(fields(listed)?.['List'])?.['items']
        if (expression['kind'] === 'AEXPR_IN' && Array.isArray(items)) {
          const left = side(expression['lexpr'])
          for (const item of items) links.push([left, side(item)])
        }
      }
      const sublink = fields(value['SubLink'])
      const operator = strings(sublink?.['operName'])?.at(-1)
      if (
        sublink?.['subLinkType'] === 'ANY_SUBLINK' &&
        (operator === undefined || equalities.has(operator))
      )
        links.push([side(sublink['testexpr']), sides.push({ form: constant, row: false }) - 1])
      Object.values(value).forEach(visit)
    }
    visit(where)
    // The sides a constant reaches through the equalities, or through sides that may be equal.
    const reached = new Set(sides.flatMap((item, index) => (item.row ? [] : [index])))
    for (let grown = true; grown;) {
      grown = false
      for (let index = 0; index < sides.length; index++) {
        if (reached.has(index)) continue
        const linked = links.some(
          ([left, right]) =>
            (left === index && reached.has(right)) || (right === index && reached.has(left)),
        )
        const alike = [...reached].some(
          (other) => sides[other]!.row && matches(sides[index]!.form, sides[other]!.form),
        )
        if (linked || alike) {
          reached.add(index)
          grown = true
        }
      }
    }
    const pinned = [...reached].filter((index) => sides[index]!.row)
    return keys.every((key) => {
      const form = normalize(key).form
      return pinned.some((index) => matches(form, sides[index]!.form))
    })
  }
  // A query whose rows the text writes out or a set-returning call yields: VALUES, or a SELECT
  // over no relation, one VALUES list or one such call, whose outputs may hold one such call, with
  // no clause that groups rows. Each output carries the name PostgreSQL gives its column, or null
  // where that is not known.
  const bindRowSet = (
    select: Fields,
  ): {
    rows: RowSet
    outputs: { node: unknown; bound: Bound; name: string | null }[]
    pinned?: boolean
    fixed?: 'constant' | 'equated'
  } | null => {
    const shaping = [
      'intoClause',
      'groupClause',
      'havingClause',
      'windowClause',
      'lockingClause',
      'withClause',
    ]
    if (shaping.some((key) => select[key] !== undefined) || select['groupDistinct'] === true)
      return null
    // DISTINCT over every output; DISTINCT ON names keys this does not model.
    const distinctClause = select['distinctClause']
    if (
      distinctClause !== undefined &&
      !(
        Array.isArray(distinctClause) &&
        distinctClause.length === 1 &&
        Object.keys(fields(distinctClause[0]) ?? { on: true }).length === 0
      )
    )
      return null
    const distinct = distinctClause !== undefined
    if (
      select['limitOption'] !== 'LIMIT_OPTION_DEFAULT' &&
      select['limitOption'] !== 'LIMIT_OPTION_COUNT'
    )
      return null
    // LIMIT and OFFSET, as the int8 counts PostgreSQL coerces them to.
    let limit: RowSet['limit']
    if (select['limitOffset'] !== undefined || select['limitCount'] !== undefined) {
      const count = (node: unknown): EvalExpression | null | undefined => {
        if (node === undefined) return null
        const bound = bind(node)
        if (bound.unknownField) return undefined
        return coerceBound(bound, 'pg_catalog.int8', node) ?? undefined
      }
      const offset = count(select['limitOffset']),
        rows = count(select['limitCount'])
      if (offset === undefined || rows === undefined) return null
      limit = { offset, count: rows }
    }
    // UNION, whose arms the executor appends in order, and without ALL then deduplicates. Each
    // set operation resolves its columns' types from its two inputs, left to right, as
    // transformSetOperationTree does.
    if (select['op'] === 'SETOP_UNION') {
      const all = select['all'] === true
      if (
        select['targetList'] ||
        select['fromClause'] ||
        select['whereClause'] ||
        select['valuesLists']
      )
        return null
      const leaves: Fields[] = []
      const collect = (node: Fields | null): boolean => {
        if (!node) return false
        if (
          node['op'] === 'SETOP_UNION' &&
          (node['all'] === true) === all &&
          node['limitCount'] === undefined &&
          node['limitOffset'] === undefined &&
          node['sortClause'] === undefined
        )
          return collect(fields(node['larg'])) && collect(fields(node['rarg']))
        leaves.push(node)
        return true
      }
      if (!collect(fields(select['larg'])) || !collect(fields(select['rarg']))) return null
      const arms = leaves.map((leaf) => bindRowSet(leaf))
      if (
        arms.some(
          (arm) => !arm || arm.rows.limit || arm.rows.aggregates || arm.rows.order || arm.rows.junk,
        )
      )
        return null
      const bound = arms as NonNullable<(typeof arms)[number]>[]
      const width = bound[0]!.outputs.length
      if (bound.some((arm) => arm.outputs.length !== width)) return null
      let current = bound[0]!.outputs.map((output) => output.bound)
      for (const arm of bound.slice(1)) {
        const next: Bound[] = []
        for (let index = 0; index < width; index++) {
          const pair = [current[index]!, arm.outputs[index]!.bound]
          const unified = unifyInOrder([null, arm.outputs[index]!.node], pair)
          if (!unified) return null
          next.push({ ...unified.bound, type: unified.type, value: unified.values[0]! })
        }
        current = next
      }
      const union: RowSet[] = []
      // The merge needs every arm sorted as it is, so an arm read through a coercion leaves the
      // union only the plans that read every row (generate_union_paths).
      const coerced = bound.some((arm) =>
        arm.outputs.some((output, index) => output.bound.type !== current[index]!.type),
      )
      for (const arm of bound) {
        const targets: EvalExpression[] = []
        for (let index = 0; index < width; index++) {
          const output = arm.outputs[index]!
          const type = current[index]!.type!
          const value =
            output.bound.type === type
              ? arm.rows.targets[index]!
              : coerceBound(output.bound, type, output.node)
          if (!value) return null
          targets.push(value)
        }
        // An arm whose outputs are each one value across its rows counts as sorted for the
        // union's merge (build_setop_child_paths), which then reads it only as far as the
        // consumer asks; a hashed or sorted union reads it whole, and cost picks between them.
        // Outputs a WHERE may equate with constants may instead leave the arm one plan that
        // reads it whole.
        const lazy = !all && !coerced && arm.fixed
        union.push({
          ...arm.rows,
          targets,
          ...(lazy ? { lazy: lazy === 'constant' ? 'plan' : 'equated' } : {}),
        })
      }
      // The result's columns take the first arm's names, which ORDER BY reads.
      const outputs = current.map((output, index) => ({
        node: null,
        bound: output,
        name: bound[0]!.outputs[index]!.name,
      }))
      const order = bindOrder(select['sortClause'], outputs, false, !all)
      if (order === null) return null
      return {
        rows: {
          columns: [],
          source: { kind: 'rows', rows: [] },
          filter: null,
          union,
          ...(limit ? { limit } : {}),
          ...(order ? { order } : {}),
          targets: [],
        },
        outputs,
      }
    }
    if (select['op'] !== 'SETOP_NONE') return null
    const columnsOf = (columns: readonly { bound: Bound }[]) =>
      columns.map((column) => ({
        name: (column.bound.value as { name: string }).name,
        type: column.bound.type!,
      }))
    if (select['valuesLists'] !== undefined) {
      if (select['targetList'] || select['fromClause'] || select['whereClause']) return null
      const values = bindValuesRows(select['valuesLists'])
      if (!values) return null
      const outputs = values.columns.map((column, index) => ({
        node: null,
        bound: column.bound,
        name: `column${index + 1}`,
      }))
      const order = bindOrder(select['sortClause'], outputs, false, false)
      if (order === null) return null
      return {
        rows: {
          columns: columnsOf(values.columns),
          source: { kind: 'rows', rows: values.rows },
          filter: null,
          ...(limit ? { limit } : {}),
          ...(order ? { order } : {}),
          targets: values.columns.map((column) => column.bound.value!),
        },
        outputs,
      }
    }
    const targets = select['targetList']
    if (!Array.isArray(targets) || !targets.length) return null
    const from = select['fromClause']
    let alias: string | null = null
    let columns: { name: string; bound: Bound }[] = []
    let source: RowSource = { kind: 'rows', rows: [[]] }
    if (from !== undefined) {
      if (!Array.isArray(from) || from.length !== 1) return null
      const subselect = fields(fields(from[0])?.['RangeSubselect'])
      const range = fields(fields(from[0])?.['RangeFunction'])
      const aliasNode = fields((subselect ?? range)?.['alias'])
      if (aliasNode && aliasNode['colnames'] !== undefined && !strings(aliasNode['colnames']))
        return null
      const renamed = aliasNode ? (strings(aliasNode['colnames']) ?? []) : []
      alias = typeof aliasNode?.['aliasname'] === 'string' ? aliasNode['aliasname'] : null
      if (range) {
        // One call, with neither ordinality nor a column definition list.
        const functions = Array.isArray(range['functions']) ? range['functions'] : []
        const items = fields(fields(functions[0])?.['List'])?.['items']
        if (
          range['lateral'] === true ||
          range['ordinality'] === true ||
          range['is_rowsfrom'] === true ||
          functions.length !== 1 ||
          !Array.isArray(items) ||
          items.length < 1 ||
          (items[1] !== undefined && items[1] !== null && fields(items[1])?.['List'] !== undefined)
        )
          return null
        const rows = bindFunctionRows(items[0])
        if (!rows || renamed.length > 1) return null
        // A function's one column is named for the alias, or for the function itself.
        const callName = strings(fields(fields(items[0])?.['FuncCall'])?.['funcname'])!.at(-1)!
        columns = [
          { name: renamed[0] ?? alias ?? callName, bound: rowColumn(rows.bound, rows.type) },
        ]
        source = rows.source
      } else {
        const body = fields(fields(subselect?.['subquery'])?.['SelectStmt'])
        if (!subselect || subselect['lateral'] === true || !body) return null
        if (body['valuesLists'] === undefined) return null
        const values = bindRowSet(body)
        if (
          !values ||
          values.rows.filter !== null ||
          values.rows.limit ||
          values.rows.order ||
          values.rows.source.kind !== 'rows'
        )
          return null
        if (renamed.length > values.outputs.length) return null
        columns = values.outputs.map((output, index) => ({
          name: renamed[index] ?? `column${index + 1}`,
          bound: output.bound,
        }))
        source = values.rows.source
      }
    }
    const names = columns.map((column) => column.name)
    // A name two columns share is ambiguous to PostgreSQL wherever it is read.
    const scoped = new Map(
      columns
        .filter((column) => names.indexOf(column.name) === names.lastIndexOf(column.name))
        .map((column) => [column.name, column.bound]),
    )
    // An output calling an aggregate makes the query one row, read once all rows that pass the
    // filter have advanced the aggregates.
    const aggregated = aggregateOutputs(targets)
    if (aggregated === null) return null
    if (aggregated.calls.length) {
      if (limit || distinct || select['sortClause'] !== undefined) return null
      const inner = withRowScope(alias, scoped, () => {
        let filter: EvalExpression | null = null
        if (select['whereClause'] !== undefined) {
          const condition = lower(select['whereClause'])
          if (condition.kind === 'uncertain') return null
          filter = { kind: 'check', type: 'pg_catalog.bool', expression: condition }
        }
        const aggregations: Aggregation[] = []
        const results = new Map<string, Bound>()
        for (const { name, call } of aggregated.calls) {
          const aggregation = bindAggregation(call)
          if (!aggregation) return null
          const column = rowColumn({ type: aggregation.type }, aggregation.type)
          aggregations.push({ ...aggregation, name: (column.value as { name: string }).name })
          results.set(name, column)
        }
        return { filter, aggregations, results }
      })
      if (!inner) return null
      // The outputs read the aggregates' results, and no row's column, which PostgreSQL rejects
      // outside an aggregate.
      const outputs = withRowScope(null, inner.results, () => {
        const bound: { node: unknown; bound: Bound; name: string | null }[] = []
        for (const target of aggregated.targets) {
          const value = fields(fields(target)?.['ResTarget'])?.['val']
          const output = resolvedOutput(bind(value))
          if (!output) return null
          bound.push({ node: value, bound: output, name: null })
        }
        return bound
      })
      if (!outputs) return null
      return {
        rows: {
          columns: columnsOf(columns),
          source,
          filter: inner.filter,
          aggregates: inner.aggregations,
          targets: outputs.map((output) => output.bound.value!),
        },
        outputs,
      }
    }
    return withRowScope(alias, scoped, () => {
      const outputs: { node: unknown; bound: Bound; name: string | null }[] = []
      let expand: RowSet['expand']
      for (const target of targets) {
        const result = fields(fields(target)?.['ResTarget'])
        const value = result?.['val']
        const written = typeof result?.['name'] === 'string' ? result['name'] : null
        // A name figured from a subquery's star is not known before analysis.
        const figured = written ?? figureColumnName(value)
        const name = figured === '' ? null : figured
        const star = fields(value)?.['ColumnRef']
        const starFields = Array.isArray(fields(star)?.['fields'])
          ? (fields(star)!['fields'] as unknown[])
          : null
        if (starFields && fields(starFields.at(-1))?.['A_Star'] !== undefined) {
          const qualifier = strings(starFields.slice(0, -1))
          if (
            !qualifier ||
            qualifier.length > 1 ||
            (qualifier.length === 1 && qualifier[0] !== alias)
          )
            return null
          if (!columns.length || scoped.size !== columns.length) return null
          for (const column of columns)
            outputs.push({ node: null, bound: column.bound, name: column.name })
          continue
        }
        // A set-returning call as a whole output expands each row; one is all this models.
        const rows = bindFunctionRows(value)
        if (rows) {
          if (expand) return null
          const column = rowColumn(rows.bound, rows.type)
          expand = {
            column: { name: (column.value as { name: string }).name, type: rows.type },
            source: rows.source,
          }
          outputs.push({ node: value, bound: column, name })
          continue
        }
        const bound = resolvedOutput(bind(value))
        if (!bound) return null
        outputs.push({ node: value, bound, name })
      }
      let filter: EvalExpression | null = null
      if (select['whereClause'] !== undefined) {
        const condition = lower(select['whereClause'])
        if (condition.kind === 'uncertain') return null
        filter = { kind: 'check', type: 'pg_catalog.bool', expression: condition }
      }
      const read = new Set(columns.map((column) => (column.bound.value as { name: string }).name))
      if (expand) read.add(expand.column.name)
      const row = { columns: read, junk: [] as EvalExpression[], kept: [] as unknown[] }
      // Under DISTINCT, ORDER BY may only name outputs, which PostgreSQL requires.
      const order = bindOrder(select['sortClause'], outputs, !distinct, distinct, row)
      if (order === null) return null
      // A set-returning output no sort key names is expanded after the sort, row by row as the
      // consumer reads them (make_sort_input_target postpones it unconditionally).
      const expandAfterSort =
        !!order &&
        !!expand &&
        !order.keys.some(
          (key) =>
            (outputs[key.cell]?.bound.value as { name?: string } | undefined)?.name ===
            expand!.column.name,
        )
      // Whether every output is one value across the rows to the planner: it reads no column of
      // the row, or a WHERE may equate it with a constant. Without FROM there is one row, and a
      // set-returning output is never such a value.
      const reading = outputs.filter((output) => readsInput(output.bound.value, read))
      const fixed: 'constant' | 'equated' | null =
        from === undefined || expand
          ? null
          : !reading.length
            ? 'constant'
            : select['whereClause'] !== undefined &&
                mayPin(
                  select['whereClause'],
                  reading.map(
                    (output) =>
                      output.node ?? { ColumnRef: { fields: [{ String: { sval: output.name } }] } },
                  ),
                  alias,
                  scoped,
                )
              ? 'equated'
              : null
      // DISTINCT over such outputs leaves every key redundant: the planner may keep the first
      // row by a LIMIT 1 and compute none after it, or hash every row
      // (create_final_distinct_paths), as cost decides. With no key left at all the rows are
      // all one row, the first. Where only a WHERE may make them so, the one plan left
      // otherwise reads every row.
      const deduplication: Partial<RowSet> = !distinct
        ? {}
        : fixed === 'constant'
          ? { lazy: 'plan', firstOnly: true }
          : fixed === 'equated'
            ? { lazy: 'equated' }
            : {}
      const rows: RowSet = {
        columns: columnsOf(columns),
        source,
        filter,
        ...(expand ? { expand } : {}),
        ...(limit ? { limit } : {}),
        ...(order ? { order } : {}),
        ...(row.junk.length ? { junk: row.junk } : {}),
        ...(expandAfterSort ? { expandAfterSort } : {}),
        ...deduplication,
        targets: outputs.map((output) => output.bound.value!),
      }
      // A WHERE that may equate every key kept with a constant leaves the planner no key to
      // sort by, and then it reads the rows lazily; which equalities make classes with constants
      // is not modelled here, so the consumer marks the outcome it cannot tell apart.
      const pinned =
        !distinct &&
        !!order &&
        select['whereClause'] !== undefined &&
        mayPin(select['whereClause'], row.kept, alias, scoped)
      return { rows, outputs, ...(pinned ? { pinned } : {}), ...(fixed ? { fixed } : {}) }
    })
  }
  const subLinkKinds = {
    EXISTS_SUBLINK: 'exists',
    EXPR_SUBLINK: 'expr',
    ARRAY_SUBLINK: 'array',
    ANY_SUBLINK: 'any',
    ALL_SUBLINK: 'all',
    ROWCOMPARE_SUBLINK: 'rowcompare',
  } as const
  const bindSubLink = (subLink: Fields): Bound => {
    const sublink = subLinkKinds[subLink['subLinkType'] as keyof typeof subLinkKinds]
    const select = fields(fields(subLink['subselect'])?.['SelectStmt'])
    if (!sublink || !select) return unbound()
    const bound = bindRowSet(select)
    if (!bound) return unbound()
    const { outputs } = bound
    // A sort a WHERE may leave without keys reads every row here; the consumer that stops early
    // marks the outcome a lazy read would change. ARRAY over all the rows reads them either way.
    const rows: RowSet =
      bound.pinned && (sublink !== 'array' || bound.rows.limit)
        ? { ...bound.rows, lazy: 'unsorted' }
        : bound.rows
    // PostgreSQL drops an EXISTS body's outputs and ORDER BY before planning it, with a LIMIT of
    // a positive or NULL constant, unless they hold a set-returning call, the body aggregates or
    // combines rows, or it has an OFFSET or another LIMIT.
    if (sublink === 'exists') {
      // A LIMIT a literal writes, positive or NULL; the planner would fold a computed one first,
      // which this does not.
      const literal = fields(fields(select['limitCount'])?.['A_Const'])
      const digits = String(
        fields(literal?.['ival'])?.['ival'] ?? fields(literal?.['fval'])?.['fval'] ?? '',
      )
      const droppable =
        !rows.limit ||
        (rows.limit.offset === null &&
          (literal?.['isnull'] === true || (/^\d+$/u.test(digits) && BigInt(digits) > 0n)))
      const simplified = !rows.expand && !rows.aggregates && !rows.union && droppable
      const {
        limit: _limit,
        order: _order,
        junk: _junk,
        lazy: _lazy,
        firstOnly: _first,
        expandAfterSort: _after,
        ...unlimited
      } = rows
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'sublink',
          type: 'pg_catalog.bool',
          sublink,
          rows: simplified ? { ...unlimited, targets: [] } : rows,
        },
      }
    }
    // A row operand of ANY, ALL or ROWCOMPARE is compared with the subquery's columns pair by
    // pair, through make_row_comparison_op.
    const operandRow = fields(fields(subLink['testexpr'])?.['RowExpr'])
    if ((sublink === 'any' || sublink === 'all' || sublink === 'rowcompare') && operandRow)
      return rowSubLink(subLink, sublink, rows, items(operandRow['args']), outputs)
    if (sublink === 'rowcompare') return unbound()
    // Every other form reads exactly one column, which PostgreSQL requires of it.
    if (outputs.length !== 1) return unbound()
    const output = outputs[0]!.bound
    const type = output.type!
    if (sublink === 'expr')
      return { ...rowDescription(output), type, value: { kind: 'sublink', type, sublink, rows } }
    if (sublink === 'array') {
      // An array column accumulates into a deeper array, which PostgreSQL checks row by row.
      if (type.startsWith('array:')) return unbound()
      const arrayType = `array:${type}` as ScalarType
      return {
        type: arrayType,
        ...(output.enum ? { enum: output.enum } : {}),
        collation: arrayCollations([output.collation]),
        value: { kind: 'sublink', type: arrayType, sublink, rows },
      }
    }
    // The combining comparison is the operator applied to the outer operand and the row's column.
    const column = rowColumn(output, type)
    const name = (column.value as { name: string }).name
    const comparison = withRowScope(null, new Map([[name, column]]), () =>
      bind({
        A_Expr: {
          kind: 'AEXPR_OP',
          name: subLink['operName'] ?? [{ String: { sval: '=' } }],
          lexpr: subLink['testexpr'],
          rexpr: { ColumnRef: { fields: [{ String: { sval: name } }] } },
        },
      }),
    )
    if (comparison.type !== 'pg_catalog.bool' || !comparison.value) return unbound()
    // A closed ANY is never pulled up into a join, whose test must read the outer query
    // (convert_ANY_sublink_to_join), and is hashed when its comparison allows and the rows'
    // estimated size fits hash_mem (build_subplan); ALL never is.
    const hashed = sublink === 'any' ? anyHashing(comparison.value) : undefined
    return {
      type: 'pg_catalog.bool',
      value: {
        kind: 'sublink',
        type: 'pg_catalog.bool',
        sublink,
        rows,
        combine: { inputs: [name], comparison: comparison.value, ...(hashed ? { hashed } : {}) },
      },
    }
  }
  // An ANY, ALL or ROWCOMPARE whose operand is a row: transformSubLink compares its fields with
  // the subquery's columns, which must be as many, through make_row_comparison_op.
  const rowSubLink = (
    subLink: Fields,
    sublink: 'any' | 'all' | 'rowcompare',
    rows: RowSet,
    fieldNodes: readonly unknown[],
    outputs: readonly { bound: Bound }[],
  ): Bound => {
    if (fieldNodes.length !== outputs.length || outputs.some((output) => !output.bound.type))
      return unbound()
    const columns = outputs.map((output) => rowColumn(output.bound, output.bound.type!))
    const names = columns.map((column) => (column.value as { name: string }).name)
    const comparison = withRowScope(
      null,
      new Map(names.map((name, index) => [name, columns[index]!])),
      () =>
        bind({
          A_Expr: {
            kind: 'AEXPR_OP',
            name: subLink['operName'] ?? [{ String: { sval: '=' } }],
            lexpr: subLink['testexpr'],
            rexpr: {
              RowExpr: {
                args: names.map((name) => ({
                  ColumnRef: { fields: [{ String: { sval: name } }] },
                })),
              },
            },
          },
        }),
    )
    if (comparison.type !== 'pg_catalog.bool' || !comparison.value) return unbound()
    const hashed = sublink === 'any' ? anyHashing(comparison.value) : undefined
    // build_subplan makes a ROWCOMPARE whose subquery reads no column of a query around it an
    // initplan.
    const initPlan = sublink === 'rowcompare' && !readsInput(rows, outerColumns())
    return {
      type: 'pg_catalog.bool',
      value: {
        kind: 'sublink',
        type: 'pg_catalog.bool',
        sublink,
        rows,
        ...(initPlan ? { initPlan } : {}),
        combine: { inputs: names, comparison: comparison.value, ...(hashed ? { hashed } : {}) },
      },
    }
  }
  // The binding of an IN as one comparison of its operand with every item under one type: the
  // items without a column in one group where there are more than one, each other in its own.
  const bindMembership = (
    operator: Fields,
    list: readonly unknown[],
    name: string,
    operation: 'or' | 'and',
  ): {
    bound: Bound
    type: ScalarType
    signature: string
    collation: string | undefined
    grouped: boolean
    conflicted: boolean
  } | null => {
    const subject = bind(operator['lexpr'])
    const members = list.map((member) => bind(member))
    const type =
      subject.type ??
      members.find((member) => member.type)?.type ??
      ([subject, ...members].some((member) => member.literal?.kind === 'integer')
        ? 'pg_catalog.int4'
        : 'pg_catalog.text')
    const definition = subject.enum ?? members.find((member) => member.enum)?.enum
    const value = materialize(subject, type, definition)
    if (!value) return null
    const collation = type.startsWith('array:')
      ? arrayCollations([subject, ...members].map((member) => member.collation))
      : combineCollations([subject, ...members].map((member) => member.collation))
    const resolved = members.map((member) =>
      candidate('operator', name!, [
        { ...subject, type, value, literal: undefined, collation },
        {
          ...member,
          type,
          value: materialize(member, type, definition),
          literal: undefined,
          collation,
          enum: member.enum ?? definition,
        },
      ]),
    )
    if (resolved.some((member) => !member)) return null
    const first = resolved[0]!
    if (resolved.some((member) => member!.signature !== first.signature)) return null
    const withColumns = list.map(containsColumn)
    const constants = resolved.flatMap((member, index) =>
      !withColumns[index] ? [member!.operands[1]!] : [],
    )
    const groups =
      constants.length > 1
        ? [
            constants,
            ...resolved.flatMap((member, index) =>
              withColumns[index] ? [[member!.operands[1]!]] : [],
            ),
          ]
        : resolved.map((member) => [member!.operands[1]!])
    // The server compares each column member, and the constants together, under their own
    // collations in that order and stops at the first match, so a combined conflict may never
    // be reached.
    const groupMembers =
      constants.length > 1
        ? [
            members.filter((_, index) => !withColumns[index]),
            ...members.flatMap((member, index) => (withColumns[index] ? [[member]] : [])),
          ]
        : members.map((member) => [member])
    const groupComparisons =
      collation?.identity === 'conflict' && !collation.explicit
        ? groupMembers.map((group) => {
            const own = combineCollations([subject, ...group].map((member) => member.collation))
            return {
              kind: 'operator' as const,
              signature: first.signature,
              type: 'pg_catalog.bool' as const,
              collation: own?.kind,
              ...callDefaultCollation(first.signature, own),
            }
          })
        : undefined
    const bound: Bound = {
      type: 'pg_catalog.bool',
      value: {
        kind: 'membership',
        type: 'pg_catalog.bool',
        subject: first.operands[0]!,
        groups,
        ...(groupComparisons ? { groupComparisons } : {}),
        operation,
        comparison: {
          kind: 'operator',
          signature: first.signature,
          type: 'pg_catalog.bool',
          collation: collation?.kind,
          ...callDefaultCollation(first.signature, collation),
        },
      },
    }
    return {
      bound,
      type,
      signature: first.signature,
      collation: collation?.kind,
      grouped: constants.length > 1,
      conflicted: groupComparisons !== undefined,
    }
  }
  // transformAExprIn: the operand and each item analysed; the items without a column, where there
  // are more than one and their common type with the operand has an array type, coerced to that
  // type in one array compared through make_scalar_array_op; each other item compared through
  // make_op, a row item with a row operand through make_row_comparison_op, in turn; and the
  // comparisons ORed for IN, ANDed for NOT IN.
  const bindInComparisons = (
    operator: Fields,
    list: readonly unknown[],
    operation: 'or' | 'and',
  ): {
    bound: Bound
    array: Extract<EvalExpression, { kind: 'array-quantifier' }> | null
    elementType: ScalarType | null
    comparisons: readonly EvalExpression[]
  } | null => {
    const operand = operator['lexpr']
    const constants = list.filter((item) => !containsColumn(item))
    let compared: readonly unknown[] = list
    let array: Extract<EvalExpression, { kind: 'array-quantifier' }> | null = null
    let elementType: ScalarType | null = null
    if (constants.length > 1) {
      const analysed = [bind(operand), ...constants.map((item) => bind(item))]
      if (analysed.some((item) => item.unknownField)) return null
      const common = commonType(analysed)
      // A record has no array type, nor does an array.
      if (common !== null && !common.startsWith('array:') && !anonymousRecordProfile(common)) {
        const quantified = bind({
          A_Expr: {
            kind: 'AEXPR_OP_ANY',
            name: operator['name'],
            lexpr: operand,
            rexpr: {
              TypeCast: {
                arg: { A_ArrayExpr: { elements: constants } },
                typeName: elementTypeName(arrayType(common as ArrayElementType)),
              },
            },
          },
        })
        if (quantified.type !== 'pg_catalog.bool' || quantified.value?.kind !== 'array-quantifier')
          return null
        array = quantified.value
        elementType = common
        compared = list.filter(containsColumn)
      }
    }
    const comparisons: EvalExpression[] = []
    for (const item of compared) {
      const comparison = bind({
        A_Expr: { kind: 'AEXPR_OP', name: operator['name'], lexpr: operand, rexpr: item },
      })
      // coerce_to_boolean refuses a comparison of another type.
      if (comparison.type !== 'pg_catalog.bool' || !comparison.value) return null
      comparisons.push(comparison.value)
    }
    const operands = [...(array ? [array] : []), ...comparisons]
    return {
      bound: {
        type: 'pg_catalog.bool',
        value:
          operands.length === 1
            ? operands[0]!
            : { kind: 'boolean-logic', type: 'pg_catalog.bool', operation, operands },
      },
      array,
      elementType,
      comparisons,
    }
  }
  // Whether the binding as one comparison compares as the server does: the same groups, each
  // under the same operator and collation, the items in one array of the same type.
  const sameComparisons = (
    single: NonNullable<ReturnType<typeof bindMembership>>,
    server: NonNullable<ReturnType<typeof bindInComparisons>>,
  ): boolean =>
    !single.conflicted &&
    single.grouped === (server.array !== null) &&
    (server.array === null ||
      (server.elementType === single.type &&
        server.array.comparison.kind === 'operator' &&
        server.array.comparison.signature === single.signature &&
        server.array.comparison.collation === single.collation)) &&
    server.comparisons.every(
      (comparison) =>
        comparison.kind === 'call' &&
        comparison.call.kind === 'operator' &&
        comparison.call.signature === single.signature &&
        comparison.call.collation === single.collation,
    )
  const bind = (
    node: unknown,
    expectedType?: ScalarType,
    implicitDomainInput?: boolean,
    rowSite = node,
  ): Bound => {
    const selected = rowFieldBindings?.get(node)
    if (selected?.kind === 'coercion' && !activeCoercions.has(node)) {
      activeCoercions.add(node)
      try {
        return bind(
          selected.typeNames.reduceRight<unknown>(
            (arg, typeName) => ({ TypeCast: { arg, typeName } }),
            node,
          ),
          expectedType,
          implicitDomainInput,
          rowSite,
        )
      } finally {
        activeCoercions.delete(node)
      }
    }
    if (selected?.kind === 'scalar' && !opaqueConstants.has(node)) {
      // The capture leaves out a scalar it cannot express, such as one holding deployment OIDs,
      // while an ambiguous alignment is left undefined. What it leaves out is a constant of the
      // stored tree: one written as a non-NULL literal of a type the binding tells is a Const of
      // that type whose value only the database has.
      if (selected.expression === null) {
        opaqueConstants.add(node)
        let shape: Bound
        try {
          shape = bind(node, expectedType, implicitDomainInput, rowSite)
        } finally {
          opaqueConstants.delete(node)
        }
        const written = fields(fields(node)?.['TypeCast'])
        if (
          shape.type &&
          written &&
          fields(written['arg'])?.['A_Const'] !== undefined &&
          shape.literal?.kind !== 'null'
        )
          return {
            type: shape.type,
            ...(shape.collation ? { collation: shape.collation } : {}),
            value: {
              kind: 'uncertain',
              type: shape.type,
              preparation: 'constant',
              reason: 'context',
              literal: true,
            },
          }
      }
      if (selected.expression === null || selected.expression === undefined) {
        const result = selected.expression === null ? unboundContext() : unbound()
        // Callers see an unbound child, so they pass its obstacle on instead of adding their own.
        unboundChild = true
        return result
      }
      return bind(selected.expression, expectedType, implicitDomainInput, rowSite)
    }
    if (selected?.kind === 'call') {
      const outer = storedArguments
      storedArguments = (index) =>
        index >= selected.args.length
          ? unbound()
          : bind(
              fields(fields(selected.args[index])?.['NamedArgExpr'])?.['arg'] ??
                selected.args[index],
            )
      try {
        return bind(selected.expression, expectedType, implicitDomainInput, rowSite)
      } finally {
        storedArguments = outer
      }
    }
    if (selected?.kind === 'expression') {
      for (const name of selected.inputs) inputs.add(name)
      importedExpressions.add(selected.expression)
      return {
        type: 'pg_catalog.bool',
        value: { kind: 'check', type: 'pg_catalog.bool', expression: selected.expression },
      }
    }
    const parentChild = unboundChild,
      priorOther = unboundObstacles.other,
      priorWaits = unboundObstacles.waits.length
    unboundChild = false
    let result: Bound
    try {
      result = bindNode(node, expectedType, implicitDomainInput, rowSite)
    } finally {
      unboundChild = parentChild
    }
    // A call left to the database for a read it names keeps that name.
    const strict =
      result.value === null &&
      result.type === null &&
      fields(node)?.['FuncCall'] &&
      unboundObstacles.waits.length === priorWaits
        ? strictRuntimeCall(node)
        : null
    if (strict) {
      unboundObstacles.other = priorOther
      result = strict
    } else if (result.value === null && result.type === null) {
      unboundChild = true
      // A stable or volatile call over plain operands is computed only when the database runs it,
      // and a function that is not a builtin is defined by the deployment's catalog.
      if (fields(node)?.['FuncCall'] && (runtimeOpaque(node) || deploymentFunction(node))) {
        unboundObstacles.other = priorOther
        unboundObstacles.context = true
      }
    }
    if (capturedExpressions?.has(node))
      capturedExpressions.set(node, {
        expression:
          result.type === 'pg_catalog.bool' && result.value
            ? { kind: 'eval-scalar', expression: result.value }
            : { kind: 'uncertain' },
        inputs: [],
      })
    // A cast the parser builds as a call of the cast's function over the operand as it is.
    const value = result.value
    if (
      parseFacts &&
      fields(node)?.['TypeCast'] &&
      value?.kind === 'call' &&
      value.call.kind === 'function' &&
      value.parsed === undefined &&
      value.facts === undefined &&
      value.operands.length === 1
    ) {
      const operand = value.operands[0]!
      const source =
        operand.kind === 'call'
          ? operand.call.type
          : operand.kind === 'certain'
            ? operand.expression.type
            : 'type' in operand
              ? String(operand.type)
              : null
      // The bound tree may relabel the operand to the function's parameter type, which the
      // parser does not: it passes the operand of the cast's source type as it is.
      const inner =
        operand.kind === 'call' &&
        operand.call.kind === 'cast' &&
        operand.call.signature === null &&
        operand.parsed === undefined &&
        operand.operands.length === 1
          ? operand.operands[0]!
          : null
      const innerType = inner === null ? null : nodeType(inner)
      if (
        source !== null &&
        builtinCast(source, value.call.type)?.implementation === value.call.signature
      )
        result = {
          ...result,
          value: {
            ...value,
            parsed: { form: 'function' },
            ...(innerType !== null &&
            builtinCast(innerType, value.call.type)?.implementation === value.call.signature
              ? {
                  operands: [
                    {
                      ...(operand as Extract<EvalExpression, { kind: 'call' }>),
                      parsed: { form: 'none' as const },
                    },
                  ],
                }
              : {}),
          },
        }
    }
    // The collation parse analysis fixed for a node that chooses among its inputs.
    if (
      parseFacts &&
      result.value &&
      result.value.parsedCollation === undefined &&
      ['case', 'coalesce', 'minmax', 'array-constructor', 'nullif'].includes(result.value.kind)
    ) {
      const fact = collationFact(result.type, result.collation)
      if (fact) result = { ...result, value: { ...result.value, parsedCollation: fact } }
    }
    return result
  }
  // The modifier input of the type a cast names, as the parser resolves the name: a type of
  // pg_catalog, which the search path reaches first, or else one of the deployment's, none of
  // which takes modifiers; an array type has its element type's. Undefined where the name
  // resolves to none of them. The stored text, which format_type renders under the empty search
  // path the capture runs with, qualifies every type of the deployment's; text written by hand
  // names one by its name alone where it is the only type of that name, as a SQL body's does
  // once its search path has found it.
  const castModifierInput = (typeName: Fields): string | null | undefined => {
    const names = strings(typeName['names'])
    const name = names?.at(-1)
    if (!names || name === undefined || names.length > 2) return undefined
    if (names.length === 1 || names[0] === 'pg_catalog') {
      const builtin =
        builtinTypeIO('pg_catalog.' + name) ??
        builtinTypeIO('pg_catalog."' + name.replaceAll('"', '""') + '"')
      const bounds = typeName['arrayBounds']
      if (builtin)
        return Array.isArray(bounds) &&
          bounds.length > 0 &&
          builtinTypeResolution(builtin.identity)?.category === 'A'
          ? undefined
          : builtin.modifierInput
      if (names.length === 2) return undefined
    }
    if (names.length === 1 && literalOrigin === 'stored') return undefined
    const schemas = new Set(
      [
        ...domains,
        ...enums,
        ...rangeTypes,
        ...rangeTypes.map((range) => ({
          schema: range.multirangeSchema,
          name: range.multirangeName,
        })),
        ...(compositeGraph?.definitions ?? []),
      ]
        .filter((item) => item.name === name)
        .map((item) => item.schema),
    )
    return names.length === 2
      ? schemas.has(names[0]!)
        ? null
        : undefined
      : schemas.size === 1
        ? null
        : undefined
  }
  const bindNode = (
    node: unknown,
    expectedType?: ScalarType,
    implicitDomainInput?: boolean,
    rowSite = node,
  ): Bound => {
    const wrapper = fields(node)
    if (!wrapper) return unbound()
    // Current date and time values belong to the transaction, which the server reads where the
    // node runs; a precision or a user name is left to the database.
    const sessionValue = fields(wrapper['SQLValueFunction'])
    if (sessionValue) {
      const read = (
        {
          SVFOP_CURRENT_DATE: { type: 'pg_catalog.date', operation: 'current_date' },
          SVFOP_CURRENT_TIMESTAMP: {
            type: 'pg_catalog.timestamptz',
            operation: 'current_timestamp',
          },
          SVFOP_LOCALTIMESTAMP: { type: 'pg_catalog."timestamp"', operation: 'localtimestamp' },
          SVFOP_CURRENT_TIME: { type: 'pg_catalog.timetz', operation: 'current_time' },
          SVFOP_LOCALTIME: { type: 'pg_catalog."time"', operation: 'localtime' },
        } as const
      )[String(sessionValue['op']) as 'SVFOP_CURRENT_DATE']
      if (read === undefined) {
        const operation = (
          {
            SVFOP_CURRENT_TIME_N: 'current_time',
            SVFOP_CURRENT_TIMESTAMP_N: 'current_timestamp',
            SVFOP_LOCALTIME_N: 'localtime',
            SVFOP_LOCALTIMESTAMP_N: 'localtimestamp',
            SVFOP_CURRENT_ROLE: 'current_role',
            SVFOP_CURRENT_USER: 'current_user',
            SVFOP_USER: 'user',
            SVFOP_SESSION_USER: 'session_user',
            SVFOP_CURRENT_CATALOG: 'current_catalog',
            SVFOP_CURRENT_SCHEMA: 'current_schema',
          } as const
        )[String(sessionValue['op']) as 'SVFOP_USER']
        // ExecEvalSQLValueFunction reads these three through current_user(), and CURRENT_SCHEMA
        // through current_schema().
        const running = ['current_role', 'current_user', 'user'].includes(operation ?? '')
          ? runningUserName()
          : String(sessionValue['op']) === 'SVFOP_CURRENT_SCHEMA'
            ? runningSchemaName()
            : null
        if (running !== null) return running
        return unboundContext(
          operation === undefined ? undefined : { kind: 'session-read', operation },
        )
      }
      return { type: read.type, value: { kind: 'session-value', ...read } }
    }
    if (fields(wrapper['PgsidStoredCaseTest'])) return storedCaseTest ?? unbound()
    const storedConstructor = fields(wrapper['PgsidStoredRow'])
    if (storedConstructor) {
      const type =
          typeof storedConstructor['type'] === 'string'
            ? catalogCompositeType(storedConstructor['type'], compositeGraph, rangeTypes)
            : null,
        profile = type ? compositeProfile(type) : null,
        definition = profile?.graph.definitions.find((n) => n.identity === profile.identity),
        args = storedConstructor['args'],
        live = storedConstructor['live']
      if (
        !type ||
        !profile ||
        !definition ||
        !Array.isArray(args) ||
        !Array.isArray(live) ||
        typeof definition.attributeCount !== 'number' ||
        !Number.isInteger(definition.attributeCount) ||
        definition.attributeCount < 0 ||
        definition.attributeCount > 2147483647 ||
        args.length > definition.attributeCount ||
        JSON.stringify(live) !== JSON.stringify(definition.fields.map((f) => f.position - 1))
      )
        return unbound()
      const bound = args.map((arg) => bind(arg)),
        physical = bound.map((arg) => materialize(arg, boundType(arg) ?? 'pg_catalog.text')),
        operands = definition.fields.map((field, index) => {
          const position = live[index] as number,
            fieldType = compositeFieldType(profile, field.type)
          if (!fieldType) return null
          const enumDefinition = fieldType.startsWith('enum:')
            ? enums.find((e) => enumType(e) === fieldType)
            : undefined
          if (position >= args.length)
            return materialize(
              { type: null, value: null, literal: { kind: 'null', value: null } },
              fieldType,
              enumDefinition,
            )
          const operand = materialize(bound[position]!, fieldType, enumDefinition)
          return operand === physical[position] ? operand : null
        })
      if (physical.some((arg) => arg === null) || operands.some((arg) => arg === null))
        return unbound()
      return {
        type,
        value: {
          kind: 'composite-constructor',
          type,
          operands: operands as EvalExpression[],
          projectable: operands.map(() => true),
          physical: {
            operands: physical as EvalExpression[],
            discarded: args.flatMap((_, index) => (live.includes(index) ? [] : [index])),
          },
        },
      }
    }
    const storedRecord = fields(wrapper['PgsidStoredRecordConstant'])
    if (storedRecord) {
      const type =
          typeof storedRecord['type'] === 'string'
            ? catalogCompositeType(storedRecord['type'], compositeGraph, rangeTypes)
            : null,
        profile = type ? compositeProfile(type) : null,
        definition = profile?.graph.definitions.find((n) => n.identity === profile.identity),
        args = storedRecord['args']
      if (!type || !profile || !definition) return unbound()
      if (args === null) return { type, value: { kind: 'composite-null', type } }
      if (!Array.isArray(args) || args.length !== definition.fields.length) return unbound()
      const operands = args.map((arg, index) => {
        const fieldType = compositeFieldType(profile, definition.fields[index]!.type)
        return fieldType
          ? materialize(
              bind(arg),
              fieldType,
              fieldType.startsWith('enum:')
                ? enums.find((e) => enumType(e) === fieldType)
                : undefined,
            )
          : null
      })
      return operands.every((operand): operand is EvalExpression => operand !== null)
        ? {
            type,
            value: {
              kind: 'composite-constructor',
              type,
              operands,
              projectable: operands.map(() => true),
              wholeRow: true,
              ...(parseFacts ? { parsedNode: 'const' as const } : {}),
            },
          }
        : unbound()
    }
    const storedRange = fields(wrapper['PgsidStoredRangeConstant']),
      storedMultirange = fields(wrapper['PgsidStoredMultirangeConstant'])
    if (storedRange || storedMultirange) {
      const stored = (storedRange ?? storedMultirange)!,
        name = stored['type'],
        type =
          typeof name === 'string'
            ? storedRange
              ? catalogRangeType(name, undefined, domains, rangeTypes)
              : catalogMultirangeType(name, undefined, domains, rangeTypes)
            : null,
        profile = type ? (rangeTypeProfile(type) ?? multirangeTypeProfile(type)) : null,
        args = stored['args']
      if (!type || !profile) return unbound()
      if (args === null)
        return {
          type,
          value: {
            kind: 'certain',
            expression: storedRange
              ? { kind: 'range', type: profile.rangeType, value: null }
              : { kind: 'multirange', type: profile.multirangeType, value: null },
          },
        }
      if (!Array.isArray(args)) return unbound()
      if (storedMultirange) {
        const operands = args.map((arg) => materialize(bind(arg), profile.rangeType))
        return operands.every((operand): operand is EvalExpression => operand !== null)
          ? { type, value: { kind: 'multirange-constant', type: profile.multirangeType, operands } }
          : unbound()
      }
      const empty = stored['empty'],
        lowerInclusive = stored['lowerInclusive'],
        upperInclusive = stored['upperInclusive']
      if (
        typeof empty !== 'boolean' ||
        typeof lowerInclusive !== 'boolean' ||
        typeof upperInclusive !== 'boolean' ||
        args.length !== (empty ? 0 : 2) ||
        (empty && (lowerInclusive || upperInclusive))
      )
        return unbound()
      const operands = args.map((arg) =>
        materialize(bind(arg), profile.elementType, profile.subtypeEnum),
      )
      return operands.every((operand): operand is EvalExpression => operand !== null)
        ? {
            type,
            value: {
              kind: 'range-constant',
              type: profile.rangeType,
              empty,
              lowerInclusive,
              upperInclusive,
              operands,
            },
          }
        : unbound()
    }
    const argument = fields(wrapper['PgsidStoredArgument'])
    if (argument) {
      const index = argument['index']
      return typeof index === 'number' && Number.isInteger(index) && index >= 0 && storedArguments
        ? storedArguments(index)
        : unbound()
    }
    const storedArrayConstant = fields(wrapper['PgsidStoredArrayConstant'])
    if (storedArrayConstant) {
      const element = storedArrayConstant['element'],
        vector = storedArrayConstant['vector'],
        raw = storedArrayConstant['args'],
        dimensions = storedArrayConstant['dimensions'],
        bitmap = storedArrayConstant['nullBitmap']
      if (
        typeof element !== 'string' ||
        !Array.isArray(dimensions) ||
        dimensions.length > 6 ||
        typeof bitmap !== 'boolean'
      )
        return unbound()
      if (
        vector !== undefined &&
        (typeof vector !== 'string' ||
          !isCatalogVectorType(vector) ||
          arrayLikeElementType(vector) !== element)
      )
        return unbound()
      const type =
          vector !== undefined
            ? (vector as CatalogVectorType)
            : catalogArrayType(
                element + '[]',
                undefined,
                domains,
                enums,
                rangeTypes,
                undefined,
                compositeGraph,
              ),
        member = type && arrayLikeElementType(type)
      if (!type || !member) return unbound()
      if (raw === null) {
        if (isCatalogVectorType(type)) return unbound()
        return {
          type,
          value: {
            kind: 'certain',
            expression: {
              kind: 'array',
              type,
              elementType: member,
              dimensions: [],
              lowerBounds: [],
              elements: null,
            },
          },
        }
      }
      if (!Array.isArray(raw)) return unbound()
      let count = dimensions.length ? 1 : 0
      const shape: { lower: number; length: number }[] = []
      for (const dimension of dimensions) {
        const value = fields(dimension),
          lower = value?.['lower'],
          length = value?.['length']
        if (
          typeof lower !== 'number' ||
          !Number.isInteger(lower) ||
          lower < -2147483648 ||
          lower > 2147483647 ||
          typeof length !== 'number' ||
          !Number.isInteger(length) ||
          length < 0 ||
          (length === 0 && vector === undefined) ||
          lower + length > 2147483648 ||
          count * length > 2147483647
        )
          return unbound()
        count *= length
        shape.push({ lower, length })
      }
      if (count !== raw.length) return unbound()
      const base = arrayElementBaseType(member) as ScalarType,
        definition = base.startsWith('enum:') ? enums.find((e) => enumType(e) === base) : undefined,
        operands = raw.map((arg) => materialize(bind(arg), base, definition))
      if (!operands.every((operand): operand is EvalExpression => operand !== null))
        return unbound()
      return {
        type,
        collation: arrayElementCollation(member),
        value: {
          kind: 'array-constructor',
          type,
          elementType: member,
          multidimensional: false,
          dimensions: shape,
          arrayStorage: Array.isArray(storedArrayConstant['arrayStorage'])
            ? (storedArrayConstant['arrayStorage'] as ArrayConstantStorage[])
            : undefined,
          operands,
        },
      }
    }
    const storedArray = fields(wrapper['PgsidStoredArray'])
    if (storedArray) {
      const element = storedArray['element'],
        vector = storedArray['vector'],
        args = storedArray['args']
      if (
        typeof element !== 'string' ||
        !Array.isArray(args) ||
        typeof storedArray['multidimensional'] !== 'boolean'
      )
        return unbound()
      if (
        vector !== undefined &&
        (typeof vector !== 'string' ||
          !isCatalogVectorType(vector) ||
          arrayLikeElementType(vector) !== element)
      )
        return unbound()
      const type =
          vector !== undefined
            ? (vector as CatalogVectorType)
            : catalogArrayType(
                element + '[]',
                undefined,
                domains,
                enums,
                rangeTypes,
                undefined,
                compositeGraph,
              ),
        member = type && arrayLikeElementType(type)
      if (!type || !member) return unbound()
      if (vector !== undefined) {
        const multidimensional = storedArray['multidimensional'],
          operands = args.map((arg) => {
            const bound = bind(arg)
            return multidimensional
              ? arrayLikeElementType(bound.type) === member
                ? (bound.value ?? null)
                : null
              : materialize(bound, member as ScalarType)
          })
        return operands.every((operand): operand is EvalExpression => operand !== null)
          ? {
              type,
              value: {
                kind: 'array-constructor',
                type,
                elementType: member,
                multidimensional,
                operands,
              },
            }
          : unbound()
      }
      const result = bindArray(
        { A_ArrayExpr: { elements: args } },
        { type: member, name: elementTypeName(member), stored: true },
      )
      return result.value?.kind === 'array-constructor' &&
        result.value.multidimensional === storedArray['multidimensional']
        ? { ...result, type, value: { ...result.value, type } }
        : unbound()
    }
    const storedArrayCoercion = fields(wrapper['PgsidStoredArrayCoercion'])
    if (storedArrayCoercion) {
      const source = storedArrayCoercion['source'],
        target = storedArrayCoercion['target'],
        operand = bind(storedArrayCoercion['arg'])
      if (typeof source !== 'string' || typeof target !== 'string') return unbound()
      const sourceArray = catalogArrayType(
          source + '[]',
          undefined,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ),
        targetArray = catalogArrayType(
          target + '[]',
          undefined,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ),
        sourceElement = sourceArray && arrayLikeElementType(sourceArray),
        targetElement = targetArray && arrayLikeElementType(targetArray)
      if (
        !sourceArray ||
        !targetArray ||
        !sourceElement ||
        !targetElement ||
        (operand.type !== sourceArray &&
          (!isCatalogVectorType(operand.type) ||
            arrayLikeElementType(operand.type) !== sourceElement)) ||
        !operand.value
      )
        return unbound()
      const sourceValue =
          operand.type === sourceArray
            ? operand.value
            : coerceArray(operand.value, operand.type as CatalogVectorType, sourceArray, 'i'),
        sourceDomain = domainElementDefinition(sourceElement),
        domain = sourceDomain
          ? domains.find((d) => d.schema === sourceDomain.schema && d.name === sourceDomain.name)
          : undefined,
        converted = bindCatalogCheck(
          [
            {
              name: '__pgsid_domain_element',
              typeName: source,
              ...(domain ? { typeOid: domain.oid } : {}),
              collationIsDefault: true,
              isRowType: !!compositeProfile(arrayElementBaseType(sourceElement)),
            },
          ],
          { NullTest: { nulltesttype: 'IS_NOT_NULL', arg: storedArrayCoercion['conversion'] } },
          [],
          enums,
          domains,
          moneyLiterals,
          literalOrigin,
          domainStack,
          undefined,
          undefined,
          undefined,
          rangeTypes,
          compositeGraph,
        ).expression
      if (converted.kind !== 'eval-scalar' || converted.expression.kind !== 'null-test')
        return unbound()
      const conversion = converted.expression.operand,
        convertedType =
          conversion.kind === 'certain'
            ? conversion.expression.type
            : conversion.kind === 'call'
              ? conversion.call.type
              : 'type' in conversion
                ? conversion.type
                : null
      if (!sourceValue || convertedType !== arrayElementBaseType(targetElement)) return unbound()
      return {
        type: targetArray,
        collation: operand.collation,
        value: {
          kind: 'array-domain-coerce',
          type: targetArray,
          sourceElementType: sourceElement,
          elementType: targetElement,
          operand: sourceValue,
          conversion,
        },
      }
    }
    const storedJsonpath = wrapper['PgsidStoredJsonpath']
    if (storedJsonpath !== undefined) {
      if (!validJsonpathConstantStorage(storedJsonpath)) return unbound()
      const expression = {
        kind: 'jsonpath' as const,
        type: 'pg_catalog.jsonpath' as const,
        value: storedJsonpath.source,
        origin: 'stored' as const,
        storage: storedJsonpath,
      }
      importedExpressions.add(expression)
      return { type: expression.type, value: { kind: 'certain', expression } }
    }
    const storedAddressBit = wrapper['PgsidStoredAddressBit']
    if (storedAddressBit !== undefined) {
      if (!validAddressBitConstantStorage(storedAddressBit)) return unbound()
      const type = storedAddressBit.type,
        value = storedAddressBit.value
      return {
        type,
        value: {
          kind: 'certain',
          expression:
            type === 'pg_catalog.inet' || type === 'pg_catalog.cidr'
              ? { kind: 'network', type, value }
              : type === 'pg_catalog.macaddr' || type === 'pg_catalog.macaddr8'
                ? { kind: 'mac', type, value }
                : { kind: 'bit', type, value },
        },
      }
    }
    const storedVector = wrapper['PgsidStoredTsvector']
    if (storedVector !== undefined) {
      if (!validStoredTsvectorValue(storedVector)) return unbound()
      return {
        type: 'pg_catalog.tsvector',
        value: {
          kind: 'certain',
          expression: {
            kind: 'tsvector',
            type: 'pg_catalog.tsvector',
            value: '',
            stored: true,
            storage: storedVector,
          },
        },
      }
    }
    const storedQuery = wrapper['PgsidStoredTsquery']
    if (storedQuery !== undefined) {
      if (!validTsqueryConstantStorage(storedQuery)) return unbound()
      return {
        type: 'pg_catalog.tsquery',
        value: {
          kind: 'certain',
          expression: {
            kind: 'tsquery',
            type: 'pg_catalog.tsquery',
            value: '',
            stored: true,
            storage: storedQuery,
          },
        },
      }
    }
    const storedSnapshot = wrapper['PgsidStoredSnapshot']
    if (storedSnapshot !== undefined) {
      if (!validSnapshotConstantStorage(storedSnapshot)) return unbound()
      return {
        type: storedSnapshot.type,
        value: { kind: 'certain', expression: { ...storedSnapshot, kind: 'snapshot-storage' } },
      }
    }
    const storedAclitem = wrapper['PgsidStoredAclitem']
    if (storedAclitem !== undefined) {
      if (!validAclitemConstantKnowledge(storedAclitem)) return unbound()
      return {
        type: 'pg_catalog.aclitem',
        value: {
          kind: 'certain',
          expression: {
            kind: 'aclitem',
            type: 'pg_catalog.aclitem',
            value: '',
            storage: storedAclitem,
          },
        },
      }
    }
    const storedAliasZero = wrapper['PgsidStoredOidAliasZero']
    if (storedAliasZero !== undefined) {
      if (typeof storedAliasZero !== 'string' || !isOidAliasType(storedAliasZero)) return unbound()
      return {
        type: storedAliasZero,
        value: {
          kind: 'certain',
          expression: { kind: 'oid', type: storedAliasZero, value: '0', stored: true },
        },
      }
    }
    const storedSystem = wrapper['PgsidStoredSystem']
    if (storedSystem !== undefined) {
      if (!validSystemConstantStorage(storedSystem)) return unbound()
      return {
        type: storedSystem.type,
        value: { kind: 'certain', expression: { ...storedSystem, kind: 'system-storage' } },
      }
    }
    const storedGeometry = wrapper['PgsidStoredGeometry']
    if (storedGeometry !== undefined) {
      if (!validGeometryConstantStorage(storedGeometry)) return unbound()
      return {
        type: storedGeometry.type,
        value: { kind: 'certain', expression: { ...storedGeometry, kind: 'geometry-storage' } },
      }
    }
    const storedTextLike = wrapper['PgsidStoredTextLike']
    if (storedTextLike !== undefined) {
      if (!validTextLikeConstantStorage(storedTextLike)) return unbound()
      const type = storedTextLike.type
      return {
        type,
        value: {
          kind: 'certain',
          expression:
            storedTextLike.type === 'pg_catalog."char"'
              ? {
                  kind: 'internal-char',
                  type: storedTextLike.type,
                  value: '\\' + storedTextLike.value.toString(8).padStart(3, '0'),
                  byte: storedTextLike.value,
                }
              : storedTextLike.type === 'pg_catalog.name'
                ? {
                    kind: 'name',
                    type: storedTextLike.type,
                    value: storedTextLike.value,
                    stored: true,
                  }
                : { kind: 'refcursor', type: storedTextLike.type, value: storedTextLike.value },
        },
      }
    }
    const storedBinary = wrapper['PgsidStoredBinary']
    if (storedBinary !== undefined) {
      if (!validBinaryConstantStorage(storedBinary)) return unbound()
      const type = storedBinary.type,
        value = storedBinary.value
      return {
        type,
        value: {
          kind: 'certain',
          expression:
            type === 'pg_catalog.bytea'
              ? { kind: 'bytea', type, value }
              : { kind: 'uuid', type, value },
        },
      }
    }
    const storedTemporal = wrapper['PgsidStoredTemporal']
    if (storedTemporal !== undefined) {
      if (!validTemporalConstantStorage(storedTemporal)) return unbound()
      return {
        type: storedTemporal.type,
        value: { kind: 'certain', expression: { ...storedTemporal, kind: 'temporal-storage' } },
      }
    }
    const storedXml = wrapper['PgsidStoredXml']
    if (storedXml !== undefined) {
      if (
        typeof storedXml !== 'string' ||
        storedXml.includes('\0') ||
        /[\uD800-\uDFFF]/u.test(storedXml)
      )
        return unbound()
      return {
        type: 'pg_catalog.xml',
        value: {
          kind: 'certain',
          expression: {
            kind: 'xml',
            type: 'pg_catalog.xml',
            value: storedXml,
            storage: storedXml,
          },
        },
      }
    }
    const storedMoney = wrapper['PgsidStoredMoney']
    if (storedMoney !== undefined) {
      if (
        typeof storedMoney !== 'string' ||
        storedMoney.length > 20 ||
        !/^(?:0|-?[1-9][0-9]*)$/u.test(storedMoney) ||
        BigInt(storedMoney) < -9223372036854775808n ||
        BigInt(storedMoney) > 9223372036854775807n
      )
        return unbound()
      return {
        type: 'pg_catalog.money',
        value: {
          kind: 'certain',
          expression: {
            kind: 'money',
            type: 'pg_catalog.money',
            value: storedMoney,
            units: storedMoney,
          },
        },
      }
    }
    const storedFloat = fields(wrapper['PgsidStoredFloat'])
    if (storedFloat) {
      const type = storedFloat['type'],
        bits = storedFloat['bits']
      if (
        (type !== 'pg_catalog.float4' && type !== 'pg_catalog.float8') ||
        typeof bits !== 'string' ||
        !(type === 'pg_catalog.float4' ? /^[0-9a-f]{8}$/u : /^[0-9a-f]{16}$/u).test(bits)
      )
        return unbound()
      return {
        type,
        value: { kind: 'certain', expression: { kind: 'float', type, bits, exact: true } },
      }
    }
    const annotation = fields(wrapper['PgsidStoredCollation'])
    if (annotation) {
      const collation = storedCollation(annotation['collation'])
      if (!collation) return unbound()
      // An explicit collation is a CollateExpr the server stored; any other is the collation the
      // annotated node holds.
      if (annotation['explicit'] === true)
        return underCollate(bind(annotation['arg']), { ...collation, explicit: true })
      return { ...bind(annotation['arg']), collation }
    }
    const storedCoercion = fields(wrapper['PgsidStoredCoercion'])
    if (storedCoercion) {
      const source = storedType(storedCoercion['source']),
        target = storedType(storedCoercion['type']),
        operand = bind(storedCoercion['arg'])
      if (
        !source?.type ||
        !target?.type ||
        !operand.value ||
        operand.type !== source.type ||
        operand.nominalDomain !== source.nominalDomain
      )
        return unbound()
      if (storedCoercion['kind'] === 'relabel')
        return source.type === target.type
          ? {
              ...operand,
              ...target,
              nominalDomain: target.nominalDomain,
              enumDomain: target.enumDomain,
            }
          : unbound()
      if (storedCoercion['kind'] === 'domain') {
        if (!target.nominalDomain || source.type !== target.type) return unbound()
        const names = catalogTypeNames(storedCoercion['type'] as string)
        return names
          ? bind({
              TypeCast: {
                arg: storedCoercion['arg'],
                typeName: { names: names.map((sval) => ({ String: { sval } })) },
                __pgsid_native_domain: true,
              },
            })
          : unbound()
      }
      if (storedCoercion['kind'] === 'row') {
        if (!compositeProfile(source.type) || !compositeProfile(target.type)) return unbound()
        const mapping = compositeStructuralMapping(source.type, target.type, true)
        return {
          type: target.type,
          value: {
            kind: 'composite-coerce',
            type: target.type,
            operand: operand.value,
            mapping,
          },
        }
      }
      return unbound()
    }
    const storedCast = fields(wrapper['PgsidStoredCast'])
    if (storedCast) {
      const operand = bind(storedCast['arg']),
        target =
          typeof storedCast['type'] === 'string' ? catalogScalarType(storedCast['type']) : null,
        conversion = operand.type && target ? builtinCast(operand.type, target) : null
      // An I/O cast to a type outside the built-in catalog, such as a user range, is rebound
      // by name below, where the usual cast binding resolves and checks it.
      if (
        !operand.value ||
        !operand.type ||
        (!target && storedCast['kind'] !== 'io') ||
        (storedCast['kind'] === 'binary'
          ? operand.type !== target && conversion?.method !== 'b'
          : storedCast['kind'] === 'function'
            ? typeof storedCast['source'] !== 'string' ||
              operand.type !== catalogScalarType(storedCast['source']) ||
              conversion?.method !== 'f' ||
              conversion.implementation !== storedCast['signature']
            : storedCast['kind'] !== 'io' || (conversion && conversion.method !== 'i'))
      )
        return unbound()
      const names = storedCast['type'] as string
      const parsed = fields(parseSync(`SELECT NULL::${names}`).stmts?.[0]?.stmt),
        targets = fields(parsed?.['SelectStmt'])?.['targetList'],
        cast = Array.isArray(targets)
          ? fields(fields(fields(targets[0])?.['ResTarget'])?.['val'])
          : null,
        typeName = fields(cast?.['TypeCast'])?.['typeName']
      return typeName ? bind({ TypeCast: { arg: storedCast['arg'], typeName } }) : unbound()
    }
    const storedRowCompare = fields(wrapper['PgsidStoredRowCompare'])
    if (storedRowCompare) {
      const strategy = storedRowCompare['strategy'],
        raw = storedRowCompare['pairs']
      if (![1, 2, 4, 5].includes(strategy as number) || !Array.isArray(raw) || raw.length < 2)
        return unbound()
      const pairs: Extract<EvalExpression, { kind: 'row-compare' }>['pairs'][number][] = []
      for (const item of raw) {
        const pair = fields(item),
          compared = bind(pair?.['expression']),
          value = compared.value
        if (
          typeof pair?.['operator'] !== 'string' ||
          typeof pair['family'] !== 'string' ||
          compared.type !== 'pg_catalog.int4' ||
          value?.kind !== 'call' ||
          value.call.kind !== 'function' ||
          value.operands.length !== 2
        )
          return unbound()
        pairs.push({
          comparison: value.call,
          operands: value.operands as [EvalExpression, EvalExpression],
        })
      }
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'row-compare',
          type: 'pg_catalog.bool',
          strategy: strategy as 1 | 2 | 4 | 5,
          pairs,
        },
      }
    }
    const storedScalarArray = fields(wrapper['PgsidStoredScalarArray'])
    if (storedScalarArray) {
      const selected = callables.find((c) => c.signature === storedScalarArray['signature']),
        nodes = storedScalarArray['args'],
        collation = storedCollation(storedScalarArray['inputCollation'])
      if (
        selected?.item.kind !== 'operator' ||
        selected.item.result !== 'pg_catalog.bool' ||
        selected.item.implementation !== storedScalarArray['implementation'] ||
        !Array.isArray(nodes) ||
        nodes.length !== 2 ||
        typeof storedScalarArray['any'] !== 'boolean' ||
        collation === undefined
      )
        return unbound()
      const subject = bind(nodes[0]),
        array = bind(nodes[1]),
        element = arrayLikeElementType(array.type),
        base = element && (arrayElementBaseType(element) as ScalarType | null),
        definition =
          array.enum ??
          subject.enum ??
          (base?.startsWith('enum:') ? enums.find((e) => enumType(e) === base) : undefined),
        dummy =
          base &&
          materialize(
            { type: null, value: null, literal: { kind: 'null', value: null } },
            base,
            definition,
          )
      if (!subject.value || !array.value || !element || !base || !dummy) return unbound()
      const resolved = candidate(
        'operator',
        selected.item.name,
        [
          { ...subject, collation: collation ?? undefined },
          { type: base, value: dummy, enum: definition, collation: collation ?? undefined },
        ],
        undefined,
        false,
        implicitOperand,
        selected.signature,
      )
      if (!resolved || resolved.operands[0] !== subject.value || resolved.operands[1] !== dummy)
        return unbound()
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'array-quantifier',
          type: 'pg_catalog.bool',
          elementType: element,
          operands: [subject.value, array.value],
          comparison: {
            kind: 'operator',
            signature: selected.signature,
            type: 'pg_catalog.bool',
            collation: collation?.kind,
            ...(collation?.default ? { collationDefault: true as const } : {}),
            ...(resolved.enum ? { enum: resolved.enum } : {}),
          },
          any: storedScalarArray['any'],
        },
      }
    }
    const storedCall = fields(wrapper['PgsidStoredCall'])
    if (storedCall) {
      const selected = callables.find((c) => c.signature === storedCall['signature']),
        nodes = storedCall['args'],
        variadic = selected?.item.kind === 'function' ? selected.item.variadic : null,
        explicit = storedCall['variadic'] === true,
        expanded = variadic === 'pg_catalog."any"' && !explicit
      if (
        !selected ||
        selected.item.kind !== 'function' ||
        !Array.isArray(nodes) ||
        selected.item.returnsSet ||
        (storedCall['variadic'] !== undefined && typeof storedCall['variadic'] !== 'boolean') ||
        (expanded
          ? nodes.length < selected.item.args.length
          : selected.item.args.length !== nodes.length)
      )
        return unbound()
      const args = nodes.map((node, index) => {
          let arg = bind(node)
          if (variadic) {
            const type = boundType(arg) ?? 'pg_catalog.text',
              value = arg.value ?? materialize(arg, type, arg.enum)
            // The value carries the parse nodes above the literal, which it no longer stands for.
            if (value) arg = { ...arg, type, value, literal: undefined, pendingOmitted: undefined }
          }
          const target = catalogScalarType(selected.item.args[index] ?? '')
          if (
            !target ||
            !arg.type ||
            !arg.value ||
            arg.type === target ||
            builtinCast(arg.type, target)?.method !== 'b'
          )
            return arg
          const value = implicitOperand(arg, target)
          return value ? { ...arg, type: target, value } : arg
        }),
        carrier = storedType(storedCall['result'] ?? selected.item.result),
        type = carrier?.type,
        collation = storedCollation(storedCall['inputCollation']),
        resultCollation = storedCollation(storedCall['resultCollation']),
        polymorphic =
          variadic !== null || selected.item.args.some((type) => !catalogScalarType(type)),
        resolved = polymorphic
          ? candidate(
              'function',
              selected.item.name,
              args,
              undefined,
              explicit || (variadic !== null && variadic !== 'pg_catalog."any"'),
              (arg, target, definition) => coerceBound(arg, target, undefined, definition),
              selected.signature,
            )
          : null,
        resolvedType =
          resolved?.resultType ??
          (selected.item.result === 'pg_catalog.anyenum' && resolved?.enum
            ? enumType(resolved.enum)
            : catalogScalarType(selected.item.result))
      if (
        !type ||
        collation === undefined ||
        resultCollation === undefined ||
        (selected.item.args.some((type) =>
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(type),
        ) &&
          !providerCollationAssumed(selected.signature, collation) &&
          !supportsBoundTextCallableCollation(selected.signature, collation)) ||
        (polymorphic
          ? !resolved ||
            resolved.signature !== selected.signature ||
            resolvedType !== type ||
            (resolved.resultNominalDomain ?? undefined) !== carrier?.nominalDomain ||
            resolved.operands.length !== args.length ||
            resolved.operands.some((operand, index) => operand !== args[index]?.value)
          : args.some(
              (arg, index) =>
                !arg.value || arg.type !== catalogScalarType(selected.item.args[index]!),
            ))
      )
        return unbound()
      const quoteArgument =
        isNullableQuote(selected.item) && selected.item.args[0] === 'pg_catalog.anyelement'
          ? quoteTextArgument(nodes[0], args[0]!)
          : undefined
      if (quoteArgument && !quoteArgument.value) return unbound()
      // A length coercion the parser built as a cast has the modifier its second argument gives.
      const modifier = args[1]?.value
      const lengthTypmod =
        storedCall['castForm'] === true &&
        type !== undefined &&
        builtinCast(type, type)?.implementation === selected.signature &&
        modifier?.kind === 'certain' &&
        modifier.expression.kind === 'integer'
          ? Number(modifier.expression.value)
          : null
      const result: Bound = {
        ...carrier!,
        type,
        ...(resultCollation ? { collation: resultCollation } : {}),
        value: {
          kind: 'call',
          call: {
            kind: 'function',
            signature: selected.signature,
            type,
            ...(explicit && variadic ? { variadic: true as const } : {}),
            ...([
              'format',
              'concat',
              'concat_ws',
              'json_build_array',
              'jsonb_build_array',
              'json_build_object',
              'jsonb_build_object',
            ].includes(selected.item.name)
              ? {
                  inputEnums: [
                    ...new Map(
                      args.flatMap((arg) => {
                        const definition = arrayOutputEnum(boundType(arg) ?? '')
                        return definition ? [[enumType(definition), definition] as const] : []
                      }),
                    ).values(),
                  ],
                }
              : {}),
            collation: collation?.kind,
            ...callDefaultCollation(selected.signature, collation ?? undefined),
            ...((resolved?.enum ?? carrier?.enum) ? { enum: resolved?.enum ?? carrier?.enum } : {}),
          },
          operands: quoteArgument ? [quoteArgument.value!] : args.map((arg) => arg.value!),
          ...(parseFacts && quoteArgument ? { parsedOperands: [args[0]!.value!] } : {}),
          ...(parseFacts && lengthTypmod !== null
            ? { parsed: { form: 'length' as const, typmod: lengthTypmod } }
            : {}),
        },
      }
      if (isJsonPopulateCallable(selected.item)) return jsonPopulateDomainResult(result, args[0])
      return isGenericLiteralQuote(selected.item) ? strictQuotedCall(result, args[0]!) : result
    }
    const storedComparison = fields(wrapper['PgsidStoredComparison'])
    if (storedComparison) {
      const compared = bind(storedComparison['expression']),
        value = compared.value,
        carrier = storedType(storedComparison['result'])
      if (
        !carrier?.type ||
        compared.type !== 'pg_catalog.bool' ||
        value?.kind !== 'call' ||
        value.operands.length !== 2
      )
        return unbound()
      const operands = value.operands as [EvalExpression, EvalExpression]
      if (storedComparison['kind'] === 'distinct')
        return carrier.type === 'pg_catalog.bool'
          ? {
              type: 'pg_catalog.bool',
              value: {
                kind: 'distinct',
                type: 'pg_catalog.bool',
                negated: false,
                operands,
                comparison: value.call,
              },
            }
          : unbound()
      const first = operands[0],
        firstType =
          first.kind === 'certain'
            ? first.expression.type
            : first.kind === 'call'
              ? first.call.type
              : first.type
      return storedComparison['kind'] === 'nullif' &&
        arrayElementBaseType(firstType) === carrier.type
        ? {
            ...carrier,
            value: { kind: 'nullif', type: carrier.type, operands, comparison: value.call },
          }
        : unbound()
    }
    const xml = fields(wrapper['XmlExpr']),
      serialized = fields(wrapper['XmlSerialize'])
    if (xml || serialized) {
      const args = xml?.['args'],
        operation = xml?.['op']
      if (operation === 'IS_XMLELEMENT' || operation === 'IS_XMLFOREST') {
        const rawNamed = xml?.['named_args'] ?? [],
          rawArgs = args ?? [],
          captured = xml?.['__pgsid_mapped_arguments'],
          capturedName = xml?.['__pgsid_mapped_name'],
          name = typeof capturedName === 'string' ? capturedName : xml?.['name']
        if (
          !Array.isArray(rawNamed) ||
          !Array.isArray(rawArgs) ||
          (operation === 'IS_XMLFOREST' && rawArgs.length) ||
          (operation === 'IS_XMLELEMENT' && typeof name !== 'string') ||
          (captured !== undefined &&
            (!Array.isArray(captured) || captured.length !== rawNamed.length))
        )
          return unbound()
        const named: { name: string; mapped: boolean; implicit: boolean }[] = [],
          operands: EvalExpression[] = [],
          inputEnums: EnumInfo[] = []
        for (const [index, entry] of [...rawNamed, ...rawArgs].entries()) {
          const target = index < rawNamed.length ? fields(fields(entry)?.['ResTarget']) : null,
            raw = target ? target['val'] : entry,
            bound = bind(raw),
            type = boundType(bound) ?? 'pg_catalog.text',
            value = materialize(bound, type),
            definition = arrayOutputEnum(type)
          if (!value) return unbound()
          operands.push(value)
          if (definition && !inputEnums.some((d) => enumType(d) === enumType(definition)))
            inputEnums.push(definition)
          if (index < rawNamed.length) {
            if (!target) return unbound()
            const explicit = target['name'],
              columns = strings(fields(fields(raw)?.['ColumnRef'])?.['fields']),
              original = typeof explicit === 'string' ? explicit : columns?.at(-1),
              mapped = Array.isArray(captured) ? captured[index] : undefined,
              selected = typeof mapped === 'string' ? mapped : original
            if (typeof selected !== 'string') return unbound()
            if (
              literalOrigin === 'stored' &&
              typeof mapped !== 'string' &&
              (/_x[0-9A-F]{5,6}_/u.test(selected) ||
                selected.includes(':') ||
                /^xml/iu.test(selected))
            )
              return unbound()
            named.push({
              name: selected,
              mapped: typeof mapped === 'string',
              implicit: typeof explicit !== 'string',
            })
          }
        }
        if (
          operation === 'IS_XMLELEMENT' &&
          literalOrigin === 'stored' &&
          typeof capturedName !== 'string' &&
          /_x[0-9A-F]{5,6}_/u.test(name as string)
        )
          return unbound()
        return {
          type: 'pg_catalog.xml',
          value: {
            kind: 'xml-constructor',
            type: 'pg_catalog.xml',
            operation: operation === 'IS_XMLELEMENT' ? 'element' : 'forest',
            operands,
            named,
            inputEnums,
            ...(typeof name === 'string' ? { name, mapped: typeof capturedName === 'string' } : {}),
          },
        }
      }
      const argument = (
        raw: unknown,
        target: 'pg_catalog.xml' | 'pg_catalog.text',
      ): EvalExpression | null => {
        const bound = bind(raw),
          direct = materialize(bound, target)
        if (direct) return direct
        const source = boundType(bound)
        if (!source) return null
        const conversion = builtinCast(source, target)
        if (conversion && conversion.context !== 'e')
          return materialize(
            bind({
              TypeCast: {
                arg: raw,
                typeName: {
                  names: [
                    { String: { sval: 'pg_catalog' } },
                    { String: { sval: target.slice('pg_catalog.'.length) } },
                  ],
                },
              },
            }),
            target,
          )
        if (target !== 'pg_catalog.text') return null
        const value = materialize(bound, source)
        const output =
          bound.enum?.outputFunction ?? rangeTypeOutput(source) ?? builtinTypeIO(source)?.output
        return value && output
          ? {
              kind: 'io-to-text',
              type: 'pg_catalog.text',
              operand: value,
              output,
              ...(bound.enum ? { enum: bound.enum } : {}),
            }
          : null
      }
      if (['IS_XMLCONCAT', 'IS_XMLROOT', 'IS_XMLPI'].includes(operation as string)) {
        const raw = Array.isArray(args) ? args : []
        if (operation === 'IS_XMLCONCAT') {
          const operands = raw.map((arg) => argument(arg, 'pg_catalog.xml'))
          return raw.length > 0 && operands.every((arg): arg is EvalExpression => arg !== null)
            ? {
                type: 'pg_catalog.xml',
                value: {
                  kind: 'xml-constructor',
                  type: 'pg_catalog.xml',
                  operation: 'concat',
                  operands,
                },
              }
            : unbound()
        }
        if (operation === 'IS_XMLROOT') {
          if (raw.length !== 3) return unbound()
          const operand = argument(raw[0], 'pg_catalog.xml'),
            version = argument(raw[1], 'pg_catalog.text'),
            standalone = bind(raw[2])
          const mode =
            standalone.literal?.kind === 'integer' ? Number(standalone.literal.value) : -1
          return operand && version && [0, 1, 2, 3].includes(mode)
            ? {
                type: 'pg_catalog.xml',
                value: {
                  kind: 'xml-constructor',
                  type: 'pg_catalog.xml',
                  operation: 'root',
                  operands: [operand, version],
                  standalone: mode,
                },
              }
            : unbound()
        }
        const name = xml?.['name'],
          mapped = xml?.['__pgsid_mapped_name']
        if (typeof name !== 'string' || raw.length > 1) return unbound()
        if (
          literalOrigin === 'stored' &&
          typeof mapped !== 'string' &&
          /_x[0-9A-F]{5,6}_/u.test(name)
        )
          return unbound()
        const operand = raw.length ? argument(raw[0], 'pg_catalog.text') : null
        return !raw.length || operand
          ? {
              type: 'pg_catalog.xml',
              value: {
                kind: 'xml-constructor',
                type: 'pg_catalog.xml',
                operation: 'pi',
                operands: operand ? [operand] : [],
                name: typeof mapped === 'string' ? mapped : name,
                mapped: typeof mapped === 'string',
              },
            }
          : unbound()
      }
      const raw = serialized ? serialized['expr'] : Array.isArray(args) ? args[0] : undefined
      const xmlInput = Boolean(serialized) || operation === 'IS_DOCUMENT'
      const operand = argument(raw, xmlInput ? 'pg_catalog.xml' : 'pg_catalog.text')
      if (!operand) return unbound()
      if (operation === 'IS_DOCUMENT')
        return {
          type: 'pg_catalog.bool',
          value: { kind: 'xml-operation', type: 'pg_catalog.bool', operation: 'document', operand },
        }
      if (operation !== 'IS_XMLPARSE' && !serialized) return unbound()
      const option = (serialized ?? xml)?.['xmloption'],
        mode =
          option === 'XMLOPTION_DOCUMENT'
            ? 'document'
            : option === 'XMLOPTION_CONTENT'
              ? 'content'
              : null
      if (!mode) return unbound()
      if (!serialized)
        return {
          type: 'pg_catalog.xml',
          value: {
            kind: 'xml-operation',
            type: 'pg_catalog.xml',
            operation: 'parse',
            mode,
            operand,
          },
        }
      const typeName = fields(serialized['typeName']),
        names = strings(typeName?.['names'])
      if (!names || (names.length > 1 && names[0] !== 'pg_catalog')) return unbound()
      const type = catalogScalarType(names.at(-1)!)
      if (!type || !['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type))
        return unbound()
      const value: EvalExpression = {
        kind: 'xml-operation',
        type: 'pg_catalog.text',
        operation: 'serialize',
        mode,
        indent: serialized['indent'] === true,
        operand,
      }
      if (type === 'pg_catalog.text') return { type, value, collation: defaultCollation }
      return bind({
        TypeCast: {
          arg: { __pgsid_xml_serialized: value },
          typeName,
          __pgsid_xml_assignment: true,
        },
      })
    }
    if (wrapper['__pgsid_xml_serialized'])
      return {
        type: 'pg_catalog.text',
        value: wrapper['__pgsid_xml_serialized'] as EvalExpression,
        collation: defaultCollation,
      }
    const row = fields(wrapper['RowExpr'])
    if (row) {
      const raw = row['args'] ?? []
      const args = Array.isArray(raw) ? expandRowArguments(raw) : null
      if (!args) return unbound()
      const descriptors: AnonymousRecordField[] = [],
        operands: EvalExpression[] = []
      for (const arg of args) {
        const bound = bind(arg),
          type = nominalScalarType(bound) ?? 'pg_catalog.text'
        const value = materialize(bound, boundType(bound) ?? type)
        if (!value) return unbound()
        const definition = arrayOutputEnum(type)
        const comparisonContext = anonymousComparisonContext(type, compositeGraph)
        descriptors.push({
          type,
          ...(comparisonContext ? { comparisonContext } : {}),
          ...(bound.collation
            ? { collation: bound.collation.default ? ('default' as const) : bound.collation.kind }
            : {}),
          ...(bound.collation &&
          !bound.collation.default &&
          bound.collation.kind !== 'C' &&
          typeof bound.collation.identity === 'string'
            ? { collationIdentity: bound.collation.identity }
            : {}),
          ...(boundType(bound) === null || bound.unknownField ? { unknown: true as const } : {}),
          ...(definition
            ? {
                enum: {
                  schema: definition.schema,
                  name: definition.name,
                  values: [...definition.values],
                  outputFunction: definition.outputFunction,
                  jsonConversion: definition.jsonConversion,
                },
              }
            : {}),
        })
        operands.push(value)
      }
      const type = anonymousRecordType(descriptors),
        layout = anonymousRecordProfile(type)![0]!
      return {
        type,
        value: {
          kind: 'composite-constructor',
          type,
          anonymousIdentity: layout.identity,
          operands,
          projectable: operands.map(() => true),
        },
      }
    }
    const indirection = fields(wrapper['A_Indirection'])
    if (indirection) {
      const items0 = indirection['indirection']
      if (Array.isArray(items0)) {
        const firstString = items0.findIndex(
          (item) => typeof fields(fields(item)?.['String'])?.['sval'] === 'string',
        )
        if (firstString >= 0) {
          const count = firstString === 0 ? 1 : firstString
          if (count < items0.length)
            return bind(
              {
                A_Indirection: {
                  arg: {
                    A_Indirection: { arg: indirection['arg'], indirection: items0.slice(0, count) },
                  },
                  indirection: items0.slice(count),
                },
              },
              expectedType,
              implicitDomainInput,
            )
          if (items0.length === 1 && firstString === 0) {
            const name = fields(fields(items0[0])?.['String'])?.['sval'],
              selected = rowFieldBindings?.get(indirection)
            if (typeof name !== 'string') return unbound()
            if (ownerRowReference(indirection['arg']) && columns.some((c) => c.name === name))
              return bind({ ColumnRef: { fields: [{ String: { sval: name } }] } })
            const parent = bind(indirection['arg'])
            if (hasField(parent, name)) return projectField(parent, name, indirection['arg'])
            return selected?.kind === 'function' &&
              (selected.names.length === 1 || selected.names[0] === 'pg_catalog')
              ? bindCall('function', selected.names.at(-1)!, [indirection['arg']])
              : unbound()
          }
        }
      }
      const operand = bind(indirection['arg'])
      // A jsonb subscript fetches through the same path lookup as `#>`, each subscript rendered
      // as text; it accepts an integer or text subscript and never a slice.
      if (operand.type === 'pg_catalog.jsonb') {
        const items = indirection['indirection']
        if (!Array.isArray(items) || items.length === 0) return unbound()
        const subscripts: unknown[] = []
        for (const item of items) {
          const index = fields(fields(item)?.['A_Indices'])
          if (!index || index['is_slice'] === true || !index['uidx']) return unbound()
          const subscript = bind(index['uidx'])
          const type = boundType(subscript)
          if (
            type !== 'pg_catalog.int4' &&
            type !== 'pg_catalog.text' &&
            !(
              type === null &&
              (subscript.literal?.kind === 'string' || subscript.literal?.kind === 'null')
            )
          )
            return unbound()
          subscripts.push({
            TypeCast: {
              arg: index['uidx'],
              typeName: {
                names: [{ String: { sval: 'pg_catalog' } }, { String: { sval: 'text' } }],
                typemod: -1,
                location: -1,
              },
              location: -1,
            },
          })
        }
        const fetched = bind({
          A_Expr: {
            kind: 'AEXPR_OP',
            name: [{ String: { sval: '#>' } }],
            lexpr: indirection['arg'],
            rexpr: { A_ArrayExpr: { elements: subscripts, location: -1 } },
            location: -1,
          },
        })
        return fetched.value?.kind === 'call'
          ? { ...fetched, value: { ...fetched.value, subscript: true } }
          : unbound()
      }
      if (!isArrayLikeType(operand.type) || !operand.value) return unbound()
      const items = indirection['indirection']
      if (!Array.isArray(items) || items.length === 0 || items.length > 6) return unbound()
      const indices = items.map((item) => fields(fields(item)?.['A_Indices']))
      if (indices.some((item) => !item)) return unbound()
      const slice = indices.some((item) => item!['is_slice'] === true)
      const coerceIndex = (node: unknown): EvalExpression | null => {
        const bound = bind(node),
          source = boundType(bound)
        const value = materialize(bound, source ?? 'pg_catalog.int4')
        if (!value || source === 'pg_catalog.int4' || source === null) return value
        const conversion = builtinCast(source, 'pg_catalog.int4')
        if (!conversion || conversion.context === 'e') return null
        if (conversion.method === 'b')
          return {
            kind: 'call',
            call: { kind: 'cast', signature: null, type: 'pg_catalog.int4' },
            operands: [value],
          }
        if (conversion.method !== 'f' || !conversion.implementation) return null
        const implementation = builtinMetadata(conversion.implementation)
        if (
          implementation.kind !== 'function' ||
          implementation.args.length !== 1 ||
          implementation.args[0] !== source ||
          implementation.result !== 'pg_catalog.int4'
        )
          return null
        return {
          kind: 'call',
          call: { kind: 'cast', signature: conversion.implementation, type: 'pg_catalog.int4' },
          operands: [value],
        }
      }
      const upper: (EvalExpression | null)[] = [],
        lower: (EvalExpression | null)[] = []
      for (const item of indices) {
        if (!item) return unbound()
        const high = item['uidx'] ? coerceIndex(item['uidx']) : null
        if ((item['uidx'] && !high) || (!slice && !high)) return unbound()
        upper.push(high)
        if (slice) {
          const low = item['lidx']
            ? coerceIndex(item['lidx'])
            : item['is_slice'] === true
              ? null
              : {
                  kind: 'certain' as const,
                  expression: {
                    kind: 'integer' as const,
                    type: 'pg_catalog.int4' as const,
                    value: '1',
                  },
                }
          if (item['lidx'] && !low) return unbound()
          lower.push(low)
        }
      }
      const elementType = arrayLikeElementType(operand.type)!
      // transformContainerSubscripts stores the container's modifier, a domain's being the one
      // getBaseTypeAndTypmod reads: that of the innermost domain over the base type.
      let containerTypmod: number | null = null
      if (parseFacts) {
        let container = operand.nominalDomain
          ? domains.find(
              (item) => JSON.stringify([item.schema, item.name]) === operand.nominalDomain,
            )
          : undefined
        if (operand.nominalDomain === undefined) containerTypmod = parsedTypmod(operand.value)
        const seen = new Set<number>()
        while (container && !seen.has(container.oid)) {
          seen.add(container.oid)
          containerTypmod = container.baseTypeMod ?? null
          container = domains.find((item) => item.oid === container!.baseTypeOid)
        }
      }
      const definition = arrayElementBaseType(elementType).startsWith('enum:')
        ? enums.find((item) => enumType(item) === arrayElementBaseType(elementType))
        : undefined
      const domain = domainElementDefinition(elementType)
      const type = slice
        ? arrayType(elementType)
        : (arrayElementBaseType(elementType) as ScalarType)
      return {
        type,
        ...(!slice && domain
          ? { nominalDomain: JSON.stringify([domain.schema, domain.name]) }
          : {}),
        ...(!slice && domain && definition
          ? {
              enumDomain: domains.find(
                (item) => item.schema === domain.schema && item.name === domain.name,
              )?.oid,
            }
          : {}),
        collation: operand.collation,
        ...(!slice && definition ? { enum: definition } : {}),
        value: {
          kind: 'array-subscript',
          type,
          elementType,
          operand: operand.value,
          slice,
          upper,
          lower,
          ...(containerTypmod !== null ? { containerTypmod } : {}),
          // The parser gives a subscript its container's collation, the subscripts having none.
          ...(parseFacts && collationFact(type, operand.collation)
            ? { parsedCollation: collationFact(type, operand.collation)! }
            : {}),
        },
      }
    }
    if (fields(wrapper['A_ArrayExpr']))
      return bindArray(
        node,
        expectedType?.startsWith('array:')
          ? {
              type: expectedType.slice(6) as ArrayElementType,
              name: elementTypeName(expectedType.slice(6) as ArrayElementType),
              implied: true,
            }
          : undefined,
      )
    const minmax = fields(wrapper['MinMaxExpr'])
    if (minmax) {
      const nodes = minmax['args']
      const operation =
        minmax['op'] === 'IS_GREATEST' ? 'greatest' : minmax['op'] === 'IS_LEAST' ? 'least' : null
      if (!operation || !Array.isArray(nodes) || !nodes.length) return unbound()
      const args = nodes.map((arg) => bind(arg))
      if (args.some((arg) => !arg.value && !arg.literal)) return unbound()
      const type = commonType(args)
      if (!type) return unbound()
      const definition = resultEnum(type, args)
      const operands = args.map((arg, index) =>
        type === 'pg_catalog.bool' && arg.type === 'pg_catalog.bool'
          ? { kind: 'check' as const, type, expression: lower(nodes[index]) }
          : coerceBound(arg, type, nodes[index], definition),
      )
      if (!operands.every((value): value is EvalExpression => value !== null)) return unbound()
      const capturedCollation = storedCollation(minmax['__pgsid_inputCollation'])
      if (capturedCollation === undefined) return unbound()
      const collation = Object.hasOwn(minmax, '__pgsid_inputCollation')
        ? (capturedCollation ?? undefined)
        : type.startsWith('array:')
          ? arrayCollations(args.map((arg) => arg.collation))
          : combineCollations(args.map((arg) => arg.collation))
      const allNull = operands.every(
        (operand) =>
          operand.kind === 'certain' &&
          'value' in operand.expression &&
          operand.expression.value === null,
      )
      const subject: Bound = { type, value: operands[0]!, enum: definition, collation }
      const resolved = comparisonCandidate(
        [subject, subject],
        operation === 'greatest' ? '<' : '>',
        operands.length > 1 && !allNull,
      )
      if (!resolved || resolved.item.args[0] !== resolved.item.args[1]) return unbound()
      const comparisonType = [
        'pg_catalog.anyenum',
        'pg_catalog.anyarray',
        'pg_catalog.anyrange',
        'pg_catalog.anymultirange',
        'pg_catalog.record',
      ].includes(resolved.item.args[0]!)
        ? type
        : resolved.item.args[0]!
      if (comparisonType !== type && builtinCast(type, comparisonType)?.method !== 'b')
        return unbound()
      return {
        type,
        enum: type.startsWith('enum:') ? definition : undefined,
        enumDomain: commonEnumDomain(args),
        nominalDomain: commonNominalDomain(args),
        collation,
        value: allNull
          ? operands[0]!
          : {
              kind: 'minmax',
              type,
              operation,
              operands,
              comparison: {
                kind: 'operator',
                signature: resolved.signature,
                type: 'pg_catalog.bool',
                collation: resolved.collation?.kind,
                ...callDefaultCollation(resolved.signature, resolved.collation),
              },
            },
      }
    }
    const coalesce = fields(wrapper['CoalesceExpr'])
    if (coalesce) {
      const nodes = coalesce['args']
      if (!Array.isArray(nodes) || !nodes.length) return unbound()
      const unified = unifyInOrder(
        nodes,
        nodes.map((arg) => bind(arg)),
      )
      return unified
        ? {
            ...unified.bound,
            value: { kind: 'coalesce', type: unified.type, operands: unified.values },
          }
        : unbound()
    }
    const subLink = fields(wrapper['SubLink'])
    if (subLink) return bindSubLink(subLink)
    const caseExpression = fields(wrapper['CaseExpr'])
    if (caseExpression) {
      const args = caseExpression['args']
      if (!Array.isArray(args) || !args.length) return unbound()
      const branches = args.map((item) => fields(fields(item)?.['CaseWhen']))
      if (branches.some((branch) => !branch || !branch['expr'] || !branch['result']))
        return unbound()
      const results = branches.map((branch) => bind(branch!['result']))
      const otherwise = caseExpression['defresult']
        ? bind(caseExpression['defresult'])
        : ({ type: null, value: null, literal: { kind: 'null', value: null } } as Bound)
      const arms = [...results, otherwise]
      if (arms.some((arm) => arm.unknownField)) return unbound()
      const coercedType = arms.some(
        (arm) =>
          arm.type?.startsWith('array:') ||
          anonymousRecordProfile(arm.type ?? '') !== null ||
          compositeProfile(arm.type ?? '') !== null ||
          arm.type === 'pg_catalog.float4' ||
          arm.type === 'pg_catalog.float8' ||
          arm.type === 'pg_catalog."numeric"' ||
          isOidType(arm.type),
      )
        ? (commonType([otherwise, ...results]) ?? undefined)
        : undefined
      const integerType = integerCommonType([otherwise, ...results])
      const typed = arms.flatMap((arm) => (arm.type ? [arm.type] : []))
      const networkType = networkCommonType(arms)
      const bitType = bitCommonType([otherwise, ...results])
      const macType = macCommonType([otherwise, ...results])
      const type =
        coercedType ??
        integerType ??
        networkType ??
        macType ??
        bitType ??
        expectedType ??
        typed[0] ??
        (arms.some((arm) => arm.literal?.kind === 'integer')
          ? 'pg_catalog.int4'
          : 'pg_catalog.text')
      if (
        coercedType === undefined &&
        integerType === undefined &&
        networkType === undefined &&
        macType === undefined &&
        bitType === undefined &&
        typed.some((other) => other !== type)
      )
        return unbound()
      const definition = resultEnum(type, arms)
      const values = arms.map((arm, index) =>
        coercedType !== undefined
          ? coerceBound(
              arm,
              type,
              index < branches.length ? branches[index]!['result'] : caseExpression['defresult'],
              definition,
            )
          : integerType === undefined
            ? materialize(arm, type, definition)
            : materializeInteger(arm, type),
      )
      if (type !== 'pg_catalog.bool' && values.some((value) => !value)) return unbound()
      const collation = type.startsWith('array:')
        ? arrayCollations(arms.map((arm) => arm.collation))
        : [
              'pg_catalog.name',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
            ].includes(type)
          ? combineCollations(arms.map((arm) => arm.collation))
          : undefined
      const scrutinee = caseExpression['arg'] === undefined ? null : bind(caseExpression['arg'])
      let simple: Extract<EvalExpression, { kind: 'case' }>['scrutinee']
      let equalities: Extract<EvalExpression, { kind: 'case' }>['branches'][number]['equality'][] =
        []
      let conditions: EvalExpression[]
      if (scrutinee && caseExpression['__pgsid_stored'] === true) {
        if (!scrutinee.type || !scrutinee.value) return unbound()
        let binding: string
        do binding = `__pgsid_case_operand_${nextCaseBinding++}`
        while (columns.some((column) => column.name === binding))
        const outer = storedCaseTest
        simple = { expression: scrutinee.value, binding }
        storedCaseTest = {
          ...scrutinee,
          literal: undefined,
          value: {
            kind: 'input',
            type: scrutinee.type,
            name: binding,
            ...(scrutinee.enum ? { enum: scrutinee.enum } : {}),
          },
        }
        try {
          conditions = branches.map((branch) => ({
            kind: 'check',
            type: 'pg_catalog.bool',
            expression: lower(branch!['expr']),
          }))
        } finally {
          storedCaseTest = outer
        }
      } else if (scrutinee) {
        const matches = branches.map((branch) => bind(branch!['expr'], scrutinee.type ?? undefined))
        const compareType =
          scrutinee.type ??
          matches.find((match) => match.type)?.type ??
          (scrutinee.literal?.kind === 'integer' ? 'pg_catalog.int4' : 'pg_catalog.text')
        const value = materialize(scrutinee, compareType)
        if (!value) return unbound()
        const resolved = matches.map((match) =>
          candidate('operator', '=', [
            { ...scrutinee, type: compareType, value, literal: undefined },
            match,
          ]),
        )
        if (resolved.some((match) => !match)) return unbound()
        simple = {
          expression: resolved[0]!.operands[0]!,
          ...(parseFacts ? { parsedOperand: value } : {}),
        }
        equalities = resolved.map((match) => ({
          kind: 'operator',
          signature: match!.signature,
          type: 'pg_catalog.bool',
          collation: match!.collation?.kind,
          ...callDefaultCollation(match!.signature, match!.collation),
        }))
        conditions = resolved.map((match) => match!.operands[1]!)
      } else {
        conditions = branches.map((branch) => ({
          kind: 'check',
          type: 'pg_catalog.bool',
          expression: lower(branch!['expr']),
        }))
      }
      return {
        type,
        ...(definition && type.startsWith('enum:') ? { enum: definition } : {}),
        enumDomain: commonEnumDomain(arms),
        nominalDomain: commonNominalDomain(arms),
        collation,
        value: {
          kind: 'case',
          type,
          ...(simple ? { scrutinee: simple } : {}),
          branches: results.map((_, index) => ({
            ...(simple && !simple.binding ? { equality: equalities[index]! } : {}),
            when: conditions[index]!,
            then:
              type === 'pg_catalog.bool'
                ? {
                    kind: 'check',
                    type: 'pg_catalog.bool',
                    expression: lower(branches[index]!['result']),
                  }
                : values[index]!,
          })),
          otherwise:
            type === 'pg_catalog.bool'
              ? caseExpression['defresult']
                ? {
                    kind: 'check',
                    type: 'pg_catalog.bool',
                    expression: lower(caseExpression['defresult']),
                  }
                : {
                    kind: 'certain',
                    expression: { kind: 'boolean', type: 'pg_catalog.bool', value: null },
                  }
              : values.at(-1)!,
        },
      }
    }
    if (fields(wrapper['BoolExpr']) || fields(wrapper['BooleanTest']))
      return {
        type: 'pg_catalog.bool',
        value: { kind: 'check', type: 'pg_catalog.bool', expression: lower(node) },
      }
    const cast = fields(wrapper['TypeCast'])
    if (cast) {
      // transformTypeCast resolves the target type, running its modifier input, before it reads
      // the operand: a modifier it refuses fails the whole expression while it parses. The rest
      // binds as without the modifiers, to tell whether it binds at all.
      {
        const target = fields(cast['typeName']),
          modifiers = target?.['typmods']
        if (target && Array.isArray(modifiers) && modifiers.length) {
          const input = castModifierInput(target)
          const failure = input === undefined ? undefined : typeModifierFailure(target, input)
          if (failure) {
            parseFailures.set(modifiers, failure)
            return bind({ TypeCast: { ...cast, typeName: { ...target, typmods: [] } } })
          }
        }
      }
      // A cast whose target has a type modifier binds as the cast without it under a coercion to
      // the modifier, where the parser checks the modifier once, against the target's.
      const modifierStep = cast['__pgsid_modifier_step'] !== false
      const innerModifierStep = parseFacts ? { __pgsid_modifier_step: false } : {}
      const capturedCoercion = storedCoercions?.get(wrapper)
      const castInput = implicitDomainInput ?? domainInput ?? capturedCoercion?.input
      let castType = fields(cast['typeName'])
      let names = strings(castType?.['names'])
      let bounds = castType?.['arrayBounds']
      const castOperand = (): Bound => {
        const operand = bind(cast['arg'])
        if (!operand.unknownField) return operand
        const name = names?.map((part) => '"' + part.replaceAll('"', '""') + '"').join('.'),
          target =
            (name ? catalogBaseScalarType(name, undefined, domains, rangeTypes) : null) ??
            (names && (names.length === 1 || names[0] === 'pg_catalog')
              ? catalogScalarType(names.at(-1)!)
              : null)
        return (!Array.isArray(bounds) || bounds.length === 0) &&
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(target ?? '')
          ? {
              ...operand,
              unknownField: undefined,
              ...(parseFacts ? { unknownSource: true as const } : {}),
            }
          : unbound()
      }
      if (
        names?.at(-1) === 'record' &&
        (names.length === 1 || names[0] === 'pg_catalog') &&
        Array.isArray(bounds) &&
        bounds.length > 0
      ) {
        if (Array.isArray(castType?.['typmods']) && castType['typmods'].length) return unbound()
        const element = 'anonymous-record:[]' as const,
          type = arrayType(element),
          constructor = fields(fields(cast['arg'])?.['A_ArrayExpr']),
          members = constructor?.['elements'] ?? []
        if (constructor && Array.isArray(members))
          return bindArray(cast['arg'], {
            type: element,
            name: { names: [{ String: { sval: 'pg_catalog' } }, { String: { sval: 'record' } }] },
          })
        const operand = castOperand()
        if (operand.type?.startsWith('array:') && anonymousRecordProfile(operand.type.slice(6)))
          return operand
        if (operand.type?.startsWith('array:') && operand.value && !operand.nominalDomain) {
          if (compositeProfile(arrayElementBaseType(operand.type.slice(6)))) return operand
        }
        if (operand.literal?.kind === 'null') {
          const value = materialize(operand, type)
          return value ? { type, value } : unbound()
        }
        if (
          operand.literal?.kind === 'string' ||
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(operand.type ?? '')
        ) {
          const inputConversion: EvalExpression = {
            kind: 'text-to-composite',
            type: element,
            anonymous: true,
            conversions: [],
            operand: {
              kind: 'input',
              type: 'pg_catalog.text',
              name: '__pgsid_array_text_element',
            },
          }
          const common = { type, elementType: element, inputConversion }
          if (operand.literal?.kind === 'string')
            return {
              type,
              value: { kind: 'array-text-literal', ...common, value: operand.literal.value! },
            }
          if (operand.value)
            return {
              type,
              value: {
                kind: 'text-to-array',
                ...common,
                operand: operand.value,
                ...arrayIoFacts(operand),
              },
            }
        }
        return unbound()
      }
      if (
        names?.at(-1) === 'record' &&
        (names.length === 1 || names[0] === 'pg_catalog') &&
        (!Array.isArray(bounds) || bounds.length === 0)
      ) {
        const operand = castOperand()
        if (operand.literal?.kind === 'null') {
          const type = 'anonymous-record:[]' as const
          return { type, value: { kind: 'composite-null', type } }
        }
        if (anonymousRecordProfile(operand.type ?? '') || compositeProfile(operand.type ?? ''))
          return operand
        if (
          operand.literal?.kind === 'string' ||
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(operand.type ?? '')
        ) {
          const input = operand.literal ? materialize(operand, 'pg_catalog.text') : operand.value
          const type = 'anonymous-record:[]' as const
          if (input)
            return {
              type,
              value: {
                kind: 'text-to-composite',
                type,
                anonymous: true,
                conversions: [],
                operand: input,
                ...(operand.literal ? { literal: true as const } : {}),
                ...ioFacts(operand),
              },
            }
        }
      }
      if (names?.length === 2 && (!Array.isArray(bounds) || bounds.length === 0)) {
        const catalogType =
          (names[0] === 'pg_catalog' ? catalogScalarType(names.join('.')) : null) ??
          catalogArrayType(
            names.map((n) => '"' + n.replaceAll('"', '""') + '"').join('.'),
            undefined,
            domains,
            enums,
            rangeTypes,
            undefined,
            compositeGraph,
          )
        if (catalogType?.startsWith('array:')) {
          castType = { ...castType, ...elementTypeName(catalogType) }
          names = strings(castType['names'])
          bounds = castType['arrayBounds']
        }
      }
      if (Array.isArray(bounds) && bounds.length) {
        if (!names) return unbound()
        const compositeElement = catalogCompositeType(
          names.map((name) => '"' + name.replaceAll('"', '""') + '"').join('.'),
          compositeGraph,
          rangeTypes,
        )
        if (
          compositeElement &&
          !domains.some((d) =>
            names.length === 2 ? d.schema === names[0] && d.name === names[1] : d.name === names[0],
          )
        ) {
          if (Array.isArray(castType?.['typmods']) && castType['typmods'].length) return unbound()
          if (fields(fields(cast['arg'])?.['A_ArrayExpr']))
            return bindArray(cast['arg'], {
              type: compositeElement,
              name: elementTypeName(compositeElement),
            })
          const type = arrayType(compositeElement),
            operand = castOperand(),
            elementCoercion = operand.type?.startsWith('array:')
              ? selectedRowCoercion(
                  arrayElementBaseType(operand.type.slice(6)),
                  compositeElement,
                  'e',
                  1,
                  rowSite,
                )
              : null
          if (operand.type === type && operand.value) return operand
          if (
            operand.type?.startsWith('array:') &&
            operand.value &&
            (arrayElementBaseType(operand.type.slice(6)) === compositeElement ||
              elementCoercion?.kind === 'io')
          )
            return bindArrayElementCoercion(
              operand,
              type,
              compositeElement,
              elementTypeName(compositeElement),
              false,
              undefined,
              rowSite,
            )
          if (operand.literal?.kind === 'null') {
            const value = materialize(operand, type)
            return value ? { type, value } : unbound()
          }
          if (
            operand.literal?.kind === 'string' ||
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(operand.type ?? '')
          ) {
            const conversion = (stored: boolean): EvalExpression | null => {
              const parsed = bindCatalogCheck(
                [
                  {
                    name: '__pgsid_array_text_element',
                    typeName: 'pg_catalog.text',
                    collationIsC: true,
                    isRowType: false,
                  },
                ],
                {
                  NullTest: {
                    nulltesttype: 'IS_NOT_NULL',
                    arg: {
                      TypeCast: {
                        arg: {
                          ColumnRef: {
                            fields: [{ String: { sval: '__pgsid_array_text_element' } }],
                          },
                        },
                        typeName: { names: names.map((sval) => ({ String: { sval } })) },
                      },
                    },
                  },
                },
                [],
                enums,
                domains,
                moneyLiterals,
                stored ? 'stored' : 'source',
                domainStack,
                true,
                undefined,
                stored ? '__pgsid_stored_composite_field' : undefined,
                rangeTypes,
                compositeGraph,
              ).expression
              return parsed.kind === 'eval-scalar' && parsed.expression.kind === 'null-test'
                ? parsed.expression.operand
                : null
            }
            const inputConversion = conversion(false),
              storedInputConversion = conversion(true)
            if (!inputConversion || !storedInputConversion) return unbound()
            const common = {
              type,
              elementType: compositeElement,
              inputConversion,
              storedInputConversion,
            }
            const value: EvalExpression | null =
              operand.literal?.kind === 'string'
                ? {
                    kind: 'array-text-literal',
                    ...(operand.literal?.arrayConstantStorage
                      ? { arrayStorage: operand.literal.arrayConstantStorage }
                      : {}),
                    ...(operand.literal?.tsvectorContainerStorage
                      ? { tsvectorStorage: operand.literal.tsvectorContainerStorage }
                      : {}),
                    ...(operand.literal?.tsqueryContainerStorage
                      ? { tsqueryStorage: operand.literal.tsqueryContainerStorage }
                      : {}),
                    ...common,
                    value: operand.literal.xmlContainerStorage ?? operand.literal.value!,
                    ...(operand.literal.xmlContainerStorage !== undefined
                      ? { xmlStorage: true as const }
                      : {}),
                  }
                : operand.value
                  ? {
                      kind: 'text-to-array',
                      ...common,
                      operand: operand.value,
                      ...arrayIoFacts(operand),
                    }
                  : null
            return value ? { type, value } : unbound()
          }
          return unbound()
        }
        const definitions = enums.filter((item) =>
          names.length === 2
            ? item.schema === names[0] && item.name === names[1]
            : names.length === 1 && item.name === names[0],
        )
        const definition = definitions.length === 1 ? definitions[0] : undefined
        const domainArray = catalogArrayType(
          names.map((name) => '"' + name.replaceAll('"', '""') + '"').join('.') + '[]',
          undefined,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        )
        const element =
          (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')
            ? catalogScalarType(names.at(-1)!)
            : null) ??
          (definition ? enumType(definition) : null) ??
          catalogBaseScalarType(
            names.map((n) => '"' + n.replaceAll('"', '""') + '"').join('.'),
            undefined,
            domains,
            rangeTypes,
          ) ??
          domainArray?.slice(6)
        if (!element || element.startsWith('array:')) return unbound()
        const type = arrayType(element as ArrayElementType)
        if (element.startsWith('domain:')) {
          if (Array.isArray(castType?.['typmods']) && castType['typmods'].length) return unbound()
          const constructor = fields(fields(cast['arg'])?.['A_ArrayExpr'])
          if (
            constructor &&
            (literalOrigin === 'source' ||
              !Array.isArray(constructor['elements']) ||
              constructor['elements'].length === 0)
          )
            return bindArray(cast['arg'], {
              type: element as ArrayElementType,
              name: { ...castType, arrayBounds: [] },
            })
          const operand = castOperand()
          if (operand.type === type && operand.value) return operand
          if (operand.literal?.kind === 'null') return { type, value: materialize(operand, type) }
          if (
            operand.literal?.kind === 'string' ||
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(operand.type ?? '')
          ) {
            const baseType = arrayElementBaseType(element) as ArrayElementType
            const baseArray = arrayType(baseType)
            let inputConversion: EvalExpression | undefined
            if (baseType.startsWith('array:')) {
              const parsed = bindCatalogCheck(
                [
                  {
                    name: '__pgsid_array_text_element',
                    typeName: 'pg_catalog.text',
                    collationIsC: true,
                    isRowType: false,
                  },
                ],
                {
                  NullTest: {
                    nulltesttype: 'IS_NOT_NULL',
                    arg: {
                      TypeCast: {
                        arg: {
                          ColumnRef: {
                            fields: [{ String: { sval: '__pgsid_array_text_element' } }],
                          },
                        },
                        typeName: elementTypeName(baseType),
                      },
                    },
                  },
                },
                [],
                enums,
                domains,
                moneyLiterals,
                literalOrigin,
                domainStack,
                true,
                undefined,
                undefined,
                rangeTypes,
                compositeGraph,
              ).expression
              if (parsed.kind !== 'eval-scalar' || parsed.expression.kind !== 'null-test')
                return unbound()
              inputConversion = parsed.expression.operand
              const nominal = domainElementDefinition(element)!
              const targetDomain = domains.find(
                (item) => item.schema === nominal.schema && item.name === nominal.name,
              )
              const layers: DomainInfo[] = []
              const visited = new Set<number>()
              let layer = targetDomain
              while (layer) {
                if (visited.has(layer.oid)) return unbound()
                visited.add(layer.oid)
                layers.push(layer)
                layer = domains.find((item) => item.oid === layer!.baseTypeOid)
              }
              const modifiers = layers
                .reverse()
                .map((item) => item.baseTypeMod)
                .filter((modifier) => modifier !== -1)
              if (modifiers.some((modifier) => modifier === undefined)) return unbound()
              if (modifiers.length) {
                if (inputConversion.kind !== 'text-to-array' || inputConversion.conversion)
                  return unbound()
                const scalarType = baseType.slice(6) as ScalarType
                let converted: EvalExpression = {
                  kind: 'input',
                  type: scalarType,
                  name: '__pgsid_domain_element',
                }
                for (const modifier of modifiers) {
                  const modified = modifyScalar(converted, scalarType, modifier!, false)
                  if (!modified) return unbound()
                  converted = modified
                }
                inputConversion = { ...inputConversion, conversion: converted }
              }
            }
            const mapping = bindArrayElementCoercion(
              { type: baseArray, value: { kind: 'uncertain', type: baseArray } },
              type,
              element as ArrayElementType,
              { ...castType, arrayBounds: [] },
              true,
              baseType.startsWith('array:')
                ? JSON.stringify([
                    domainElementDefinition(element)!.schema,
                    domainElementDefinition(element)!.name,
                  ])
                : undefined,
            ).value
            if (mapping?.kind !== 'array-domain-coerce') return unbound()
            const baseEnum = baseType.startsWith('enum:')
              ? enums.find((item) => enumType(item) === baseType)
              : undefined
            const text = operand.literal?.kind === 'string' ? undefined : operand.value
            const value: EvalExpression | null =
              operand.literal?.kind === 'string'
                ? {
                    kind: 'array-text-literal',
                    ...(operand.literal?.arrayConstantStorage
                      ? { arrayStorage: operand.literal.arrayConstantStorage }
                      : {}),
                    ...(operand.literal?.tsvectorContainerStorage
                      ? { tsvectorStorage: operand.literal.tsvectorContainerStorage }
                      : {}),
                    ...(operand.literal?.tsqueryContainerStorage
                      ? { tsqueryStorage: operand.literal.tsqueryContainerStorage }
                      : {}),
                    type,
                    elementType: element as ArrayElementType,
                    value: operand.literal.value!,
                    ...(operand.literal.xmlContainerStorage !== undefined
                      ? { value: operand.literal.xmlContainerStorage, xmlStorage: true as const }
                      : {}),
                    ...(inputConversion ? { inputConversion } : {}),
                    ...(literalOrigin === 'stored' ? {} : { conversion: mapping.conversion }),
                    ...(baseEnum ? { enum: baseEnum } : {}),
                  }
                : text
                  ? {
                      kind: 'text-to-array',
                      type,
                      elementType: element as ArrayElementType,
                      operand: text,
                      ...(inputConversion ? { inputConversion } : {}),
                      conversion: mapping.conversion,
                      ...(baseEnum ? { enum: baseEnum } : {}),
                      ...arrayIoFacts(operand),
                    }
                  : null
            return value
              ? {
                  type,
                  value,
                  collation: arrayElementCollation(element as ArrayElementType, operand),
                }
              : unbound()
          }
          if (!operand.type?.startsWith('array:') || !operand.value) return unbound()
          const domain = domainElementDefinition(element)!
          const targetDomain = domains.find(
            (item) => item.schema === domain.schema && item.name === domain.name,
          )
          if (
            literalOrigin === 'stored' &&
            castInput === undefined &&
            targetDomain &&
            domainNeedsContext(targetDomain)
          )
            return unboundContext()
          return bindArrayElementCoercion(
            operand,
            type,
            element as ArrayElementType,
            {
              ...castType,
              arrayBounds: [],
            },
            castInput ?? false,
            undefined,
            rowSite,
            cast['arg'],
          )
        }
        const modifiers = castType?.['typmods']
        const values = Array.isArray(modifiers) ? modifierIntegers(modifiers) : []
        let modifier = -1
        if (values === null) return unbound()
        if (values.length) {
          const width = values[0]!
          // A modifier the input refuses fails the parse, which the cast's target type tells
          // before this; it is not bound here.
          if (element === 'pg_catalog."varchar"' || element === 'pg_catalog.bpchar') {
            const failure = lengthModifierFailure(
              values,
              element === 'pg_catalog.bpchar' ? 'char' : 'varchar',
              lengthModifierLimit,
            )
            if (failure) return unbound()
            modifier = width + 4
          } else if (element === 'pg_catalog."bit"' || element === 'pg_catalog.varbit') {
            const failure = lengthModifierFailure(
              values,
              element === 'pg_catalog."bit"' ? 'bit' : 'varbit',
              bitModifierLimit,
            )
            if (failure) return unbound()
            modifier = width
          } else if (element === 'pg_catalog."numeric"') {
            if (numericModifierFailure(values)) return unbound()
            const scale = values[1] ?? 0
            modifier = width * 65536 + (scale < 0 ? scale + 2048 : scale) + 4
          } else if (
            [
              'pg_catalog."time"',
              'pg_catalog.timetz',
              'pg_catalog."timestamp"',
              'pg_catalog.timestamptz',
            ].includes(element)
          ) {
            if (precisionModifierFailure(values, element)) return unbound()
            modifier = Math.min(width, 6)
          } else if (element === 'pg_catalog."interval"') {
            if (intervalModifierFailure(values)) return unbound()
            // INTERVAL_FULL_PRECISION where no precision is given.
            modifier = width * 65536 + (values.length === 2 ? Math.min(values[1]!, 6) : 65535)
          } else return unbound()
        }
        let bound: Bound
        const constructor = fields(fields(cast['arg'])?.['A_ArrayExpr'])
        // A constructor bound to the casts the server stored over it is converted by those.
        const converted =
          rowFieldBindings?.get(cast['arg'])?.kind === 'coercion' &&
          !activeCoercions.has(cast['arg'])
        if (
          constructor &&
          !converted &&
          (literalOrigin === 'source' ||
            constructor['elements'] === undefined ||
            (Array.isArray(constructor['elements']) && constructor['elements'].length === 0))
        )
          return bindArray(cast['arg'], {
            type: element as ArrayElementType,
            name: { ...castType, arrayBounds: [] },
          })
        else {
          const operand = castOperand()
          let value = materialize(operand, type, definition)
          if (!value && operand.type?.startsWith('array:domain:'))
            value = bindArrayElementCoercion(
              operand,
              type,
              element as ArrayElementType,
              elementTypeName(element as ArrayElementType),
            ).value
          if (!value && operand.value && isArrayLikeType(operand.type))
            value = coerceArray(operand.value, operand.type, type, 'e', modifier, enums)
          if (
            !value &&
            operand.value &&
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(operand.type ?? '')
          ) {
            const text =
              operand.type === 'pg_catalog.bpchar' || operand.type === 'pg_catalog.name'
                ? operand.value
                : materialize(operand, 'pg_catalog.text')
            if (text)
              value = {
                kind: 'text-to-array',
                type,
                elementType: element as ArrayElementType,
                operand: ioInput(operand, text),
                ...(definition ? { enum: definition } : {}),
                ...arrayIoFacts(operand),
              }
          }
          bound = value
            ? {
                type,
                value,
                collation: arrayElementCollation(element as ArrayElementType, operand),
                ...(definition ? { enum: definition } : {}),
              }
            : unbound()
        }
        if (!bound.value || modifier < 0) return bound
        return {
          ...bound,
          type,
          value: {
            kind: 'array-typmod',
            type,
            elementType: element as ArrayElementType,
            modifier,
            operand: bound.value,
          },
        }
      }
      if (
        names?.at(-1) === 'unknown' &&
        (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')) &&
        fields(fields(cast['arg'])?.['A_Const'])?.['isnull'] === true
      )
        return castOperand()
      const definitions = enums.filter((item) =>
        names?.length === 2
          ? item.schema === names[0] && item.name === names[1]
          : names?.length === 1 && item.name === names[0],
      )
      const definition =
        definitions.length === 1
          ? definitions[0]
          : definitions.find((item) => enumType(item) === expectedType)
      if (definition) {
        const type = enumType(definition)
        const operand = castOperand()
        let value = materialize(operand, type, definition)
        if (
          !value &&
          (operand.literal?.kind === 'string' ||
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(operand.type ?? ''))
        ) {
          const text =
            operand.literal?.kind === 'string'
              ? materialize(operand, 'pg_catalog.text')
              : operand.value
          // A text source the enum's input does not read goes through a cast the deployment's
          // catalog defines.
          if (
            text &&
            operand.literal?.kind !== 'string' &&
            definition.inputSources !== undefined &&
            !definition.inputSources.includes(operand.type!)
          )
            return unboundContext()
          if (
            text &&
            (operand.literal?.kind === 'string' || definition.inputSources?.includes(operand.type!))
          )
            value = {
              kind: 'text-to-enum',
              type,
              enum: definition,
              literal: operand.literal?.kind === 'string',
              operand: text,
            }
        }
        return value ? { type, value, enum: definition } : unbound()
      }
      const castDomains = domains.filter((domain) =>
        names?.length === 2
          ? domain.schema === names[0] && domain.name === names[1]
          : names?.length === 1 && domain.name === names[0],
      )
      if (castDomains.length && !(names?.length === 1 && catalogScalarType(names[0]!) !== null)) {
        if (castDomains.length !== 1) return unbound()
        const target = castDomains[0]!
        const identity = JSON.stringify([target.schema, target.name])
        if (
          domainStack.has(identity) ||
          (Array.isArray(castType?.['typmods']) && castType['typmods'].length)
        )
          return unbound()
        const operand = castOperand(),
          native = cast['__pgsid_native_domain'] === true
        if (!native && operand.nominalDomain === identity) return operand
        const chain: DomainInfo[] = []
        let layer: DomainInfo | undefined = target
        const visited = new Set<number>()
        while (layer) {
          if (visited.has(layer.oid)) return unbound()
          visited.add(layer.oid)
          chain.push(layer)
          layer = domains.find((item) => item.oid === layer!.baseTypeOid)
        }
        const enumBase = catalogEnumDefinition(
          target.baseTypeName,
          enums,
          target.baseTypeOid,
          domains,
        )
        const scalarType = enumBase
          ? enumType(enumBase)
          : (catalogArrayType(
              target.baseTypeName,
              target.baseTypeOid,
              domains,
              enums,
              rangeTypes,
              undefined,
              compositeGraph,
            ) ??
            catalogBaseScalarType(target.baseTypeName, target.baseTypeOid, domains, rangeTypes) ??
            compositeDomainBaseType(target, domains, compositeGraph, rangeTypes))
        if (scalarType) {
          const targetRow = compositeProfile(scalarType),
            sourceRow = compositeProfile(operand.type ?? '')
          if (targetRow && sourceRow && targetRow.identity !== sourceRow.identity) {
            const coercion = selectedRowCoercion(operand.type!, scalarType, 'e', 0, rowSite)
            if (coercion?.kind === 'context') return unboundContext()
            if (coercion?.kind !== 'io') return unbound()
          }
          if (chain.some((item) => item.baseTypeMod === undefined)) return unboundContext()
          if (
            !native &&
            literalOrigin === 'stored' &&
            castInput === undefined &&
            modifierNeedsContext(scalarType) &&
            chain.some((item) => item.baseTypeMod !== -1)
          )
            return unboundContext()
          const memberModifiers = [...chain]
            .reverse()
            .map((item) => item.baseTypeMod!)
            .filter((modifier) => modifier !== -1)
          const pushModifiers =
            scalarType.startsWith('array:') &&
            literalOrigin === 'source' &&
            !!fields(fields(cast['arg'])?.['A_ArrayExpr']) &&
            memberModifiers.length > 0
          const base = native
            ? operand.type === scalarType
              ? operand
              : unbound()
            : pushModifiers
              ? bindArray(cast['arg'], {
                  type: scalarType.slice(6) as ArrayElementType,
                  name: elementTypeName(scalarType.slice(6) as ArrayElementType),
                  modifiers: memberModifiers,
                })
              : bind(
                  {
                    TypeCast: {
                      ...cast,
                      typeName: scalarType.startsWith('array:')
                        ? {
                            ...elementTypeName(scalarType.slice(6) as ArrayElementType),
                            arrayBounds: [{ Integer: { ival: -1 } }],
                          }
                        : elementTypeName(scalarType as ArrayElementType),
                      // coerce_to_domain applies the base type's modifier in one step, which a
                      // modifier the domain gives its base type takes.
                      ...(parseFacts &&
                      memberModifiers.length > 0 &&
                      !scalarType.startsWith('array:')
                        ? { __pgsid_modifier_step: false }
                        : {}),
                    },
                  },
                  undefined,
                  undefined,
                  rowSite,
                )
          if (!base.value || base.type !== scalarType) return unbound()
          let value: EvalExpression = base.value
          // coerce_to_domain takes the operand itself where its conversion to the base type is a
          // relabelling, and coerce_type_typmod adds nothing over a node of the modifier given.
          const source = boundType(operand)
          const relabelled =
            source !== null &&
            (arrayElementBaseType(source) === arrayElementBaseType(scalarType) ||
              builtinCast(arrayElementBaseType(source), arrayElementBaseType(scalarType))
                ?.method === 'b')
          const own = (): number | null => {
            if (!relabelled || !operand.value) return null
            if (parseFacts) return parsedTypmod(operand.value)
            // The modifier is a parse fact, which a binding without them reads from one with them.
            parseFacts = true
            try {
              const again = bind(cast['arg'])
              return again.value ? parsedTypmod(again.value) : null
            } finally {
              parseFacts = false
            }
          }
          for (const item of [...chain].reverse()) {
            if (native) continue
            const modifier = item.baseTypeMod!
            if (modifier === -1 || modifier === own()) continue
            if (scalarType.startsWith('array:')) {
              if (pushModifiers) continue
              if (castInput && preparedArrayDomainInput === identity) continue
              const sized = castWithModifier(value, boundType(operand), scalarType, modifier)
              // An implicit coercion of an array to a length differs from this explicit one only
              // where the element type's length coercion is told which it is.
              if (
                castInput &&
                !sized &&
                (!isArrayLikeType(boundType(operand)) || modifierNeedsContext(scalarType))
              )
                return unbound()
              value = {
                kind: 'array-typmod',
                type: scalarType as ArrayType,
                elementType: scalarType.slice(6) as ArrayElementType,
                modifier,
                operand: sized ?? value,
              }
              continue
            }
            const sized = castWithModifier(value, boundType(operand), scalarType, modifier)
            if (sized) {
              value = sized
              continue
            }
            const modified = modifyScalar(value, scalarType, modifier, !(castInput ?? false))
            if (!modified) return unbound()
            // coerce_to_domain applies the base type's modifier as coerce_type_typmod does.
            value = parseFacts
              ? ({ ...modified, parsed: lengthForm(value, modifier) } as EvalExpression)
              : modified
          }
          const checks: { name: string; expression: EvalBoolExpression }[] = []
          for (const item of [...chain].reverse())
            for (const check of item.checks) {
              let expression: EvalBoolExpression = { kind: 'uncertain' }
              const parsed = parseSync(
                `ALTER TABLE _pgsid_domain ADD CONSTRAINT _pgsid_domain_check ${check.definition}`,
              )
              const alter = fields(fields(parsed.stmts?.[0]?.stmt)?.['AlterTableStmt'])
              const commands = alter?.['cmds']
              const command = Array.isArray(commands) ? fields(commands[0]) : null
              const body = fields(command?.['AlterTableCmd'])?.['def']
              const constraint = fields(fields(body)?.['Constraint'])
              if (constraint?.['contype'] === 'CONSTR_CHECK') {
                restoreStoredArrayConstants(
                  constraint['raw_expr'],
                  check.definition,
                  check.arrayConstants,
                )
                restoreStoredTsvectorConstants(
                  constraint['raw_expr'],
                  check.definition,
                  check.tsvectorConstants,
                )
                restoreStoredTsqueryConstants(
                  constraint['raw_expr'],
                  check.definition,
                  check.tsqueryConstants,
                )
                restoreStoredXmlNames(constraint['raw_expr'], check.definition, check.xmlConstants)
                expression = bindCatalogCheck(
                  [
                    {
                      name: 'value',
                      typeName: item.baseTypeName,
                      typeOid: item.baseTypeOid,
                      isRowType: item.isRowType,
                      collationIsC: item.collationIsC,
                      collationDeterministic: item.collationDeterministic,
                      collationIsDefault: item.collationIsDefault,
                      collationOid: item.collationOid,
                    },
                  ],
                  constraint['raw_expr'],
                  [],
                  enums,
                  domains,
                  check.moneyLiterals,
                  'stored',
                  new Set([...domainStack, identity]),
                  undefined,
                  check.coercionContext?.definition === check.definition
                    ? check.coercionContext
                    : undefined,
                  undefined,
                  rangeTypes,
                  compositeGraph,
                  undefined,
                  undefined,
                  check.rowCoercionContext?.definition === check.definition
                    ? check.rowCoercionContext
                    : undefined,
                  undefined,
                  check.arrayConstructorContext?.definition === check.definition
                    ? alignStoredArrayConstructors(
                        constraint['raw_expr'],
                        check.arrayConstructorContext,
                        compositeGraph,
                        rangeTypes,
                      )
                    : undefined,
                  alignStoredXmlConstants(
                    constraint['raw_expr'],
                    check.definition,
                    check.xmlConstants,
                  ),
                ).expression
              }
              checks.push({ name: check.name, expression })
            }
          const notNull = chain.some((item) => item.notNull)
          // Without constraints the bound tree keeps no node for the domain; the parser keeps a
          // CoerceToDomain, which planning turns into a RelabelType.
          const unconstrained =
            parseFacts && !native
              ? withOmitted(
                  { ...base, value },
                  {
                    form: 'domain',
                    domain: domainElementType(
                      target,
                      scalarType as Exclude<ScalarType, `domain:${string}`>,
                    ),
                    ...(target.collationIsDefault === true
                      ? { collation: null }
                      : target.collationIsDefault === false && target.collationIsC === true
                        ? { collation: { form: 'named', names: ['pg_catalog', 'C'] } as const }
                        : target.collationIsDefault === false &&
                            typeof target.collationOid === 'number'
                          ? { collation: { form: 'oid', oid: target.collationOid } as const }
                          : {}),
                  },
                ).value!
              : value
          return {
            ...base,
            type: scalarType,
            nominalDomain: identity,
            ...(enumBase ? { enum: enumBase, enumDomain: target.oid } : {}),
            value:
              notNull || checks.length
                ? {
                    kind: 'domain-cast',
                    type: scalarType,
                    schema: target.schema,
                    name: target.name,
                    ...(target.printedName !== undefined
                      ? { printedName: target.printedName }
                      : {}),
                    ...(target.quotedName !== undefined ? { quotedName: target.quotedName } : {}),
                    notNull,
                    checks,
                    operand: value,
                  }
                : unconstrained,
          }
        }
        return unbound()
      }
      const capturedName = names?.map((part) => '"' + part.replaceAll('"', '""') + '"').join('.')
      const composite =
        capturedName && (!Array.isArray(bounds) || bounds.length === 0)
          ? catalogCompositeType(capturedName, compositeGraph, rangeTypes)
          : null
      if (composite) {
        if (Array.isArray(castType?.['typmods']) && castType['typmods'].length) return unbound()
        const profile = compositeProfile(composite)!
        const definition = profile.graph.definitions.find(
          (node) => node.identity === profile.identity,
        )!
        const row = fields(fields(cast['arg'])?.['RowExpr'])
        if (row) {
          const raw = row['args'] ?? []
          const expanded = Array.isArray(raw) ? expandRowArguments(raw) : null
          const captured = rowConstructorBindings?.get(row)
          if (
            (!captured && literalOrigin === 'stored') ||
            (captured && captured.type !== profile.identity)
          )
            return unbound()
          if (
            captured &&
            (!Number.isInteger(captured.members) ||
              captured.members < 0 ||
              captured.members > 2147483647 ||
              JSON.stringify(captured.live) !==
                JSON.stringify(definition.fields.map((field) => field.position - 1)) ||
              captured.omitted.length !==
                captured.members -
                  captured.live.filter((position) => position < captured.members).length ||
              new Set(captured.omitted.map((field) => field.position)).size !==
                captured.omitted.length ||
              captured.omitted.some(
                (field) =>
                  !Number.isInteger(field.position) ||
                  field.position < 0 ||
                  field.position >= captured.members ||
                  captured.live.includes(field.position),
              ))
          )
            return unbound()
          const args =
            captured?.source && expanded?.length === captured.members
              ? captured.live.map((position) => expanded[position] ?? { A_Const: { isnull: true } })
              : expanded
          if (!args || args.length !== definition.fields.length) return unbound()
          const operands: EvalExpression[] = []
          const projectable: (boolean | null)[] = []
          for (const [index, field] of definition.fields.entries()) {
            const declared = profile.graph.definitions.find((node) => node.identity === field.type)
            const type = compositeFieldType(profile, field.type)
            if (!declared || !type) return unbound()
            const targetName =
              declared.kind === 'd'
                ? { names: [declared.schema, declared.name].map((sval) => ({ String: { sval } })) }
                : elementTypeName(type)
            const modified =
              field.typeMod !== -1 && rowFieldBindings?.get(args[index])?.kind !== 'scalar'
            // The parser coerces a field to its attribute's type and modifier in one step, which
            // checks the modifier once, against the attribute's.
            const value = bind(
              {
                TypeCast: {
                  arg: args[index],
                  typeName: targetName,
                  ...(parseFacts && field.typeMod !== -1 ? { __pgsid_modifier_step: false } : {}),
                },
              },
              undefined,
              false,
            )
            if (!value.value || value.type !== type) return unbound()
            let operand = value.value
            if (modified) {
              const sized = castWithModifier(
                operand,
                boundType(bind(args[index])),
                type,
                field.typeMod,
              )
              if (type.startsWith('array:'))
                operand = {
                  kind: 'array-typmod',
                  type: type as ArrayType,
                  elementType: type.slice(6) as ArrayElementType,
                  modifier: field.typeMod,
                  operand: sized ?? operand,
                }
              else if (sized) operand = sized
              else {
                const coerced = modifyScalar(operand, type, field.typeMod, true)
                if (!coerced) return unbound()
                operand = parseFacts
                  ? ({ ...coerced, parsed: lengthForm(operand, field.typeMod) } as EvalExpression)
                  : coerced
              }
            }
            operands.push(operand)
            const collation = value.collation ?? defaultCollation
            const identity = field.collationIsC
              ? 'C'
              : field.collationIsDefault
                ? 'default'
                : field.collation
            const actual = collation.default ? 'default' : collation.identity
            projectable.push(
              identity === null || actual === identity
                ? true
                : (identity === 'C' || identity === 'default') &&
                    (actual === 'C' || actual === 'default')
                  ? false
                  : null,
            )
          }
          const physicalOperands: EvalExpression[] = []
          if (captured) {
            for (let position = 0; position < captured.members; position++) {
              const live = captured.live.indexOf(position)
              if (live >= 0) physicalOperands.push(operands[live]!)
              else {
                const hidden = captured.omitted.find((f) => f.position === position),
                  bound = hidden ? bind(hidden.expression) : unbound()
                if (!bound.value) return unbound()
                physicalOperands.push(bound.value)
              }
            }
          }
          return {
            type: composite,
            value: {
              kind: 'composite-constructor',
              type: composite,
              operands,
              projectable,
              ...(captured
                ? {
                    physical: {
                      operands: physicalOperands,
                      discarded: captured.omitted.map((field) => field.position),
                    },
                  }
                : {}),
            },
          }
        }
        const operand = castOperand()
        if (operand.literal?.kind === 'null')
          return { type: composite, value: { kind: 'composite-null', type: composite } }
        if (
          operand.literal?.kind === 'string' ||
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(operand.type ?? '')
        ) {
          const input = operand.literal
            ? materialize(
                operand.literal.xmlContainerStorage !== undefined
                  ? {
                      ...operand,
                      literal: { ...operand.literal, value: operand.literal.xmlContainerStorage },
                    }
                  : operand,
                'pg_catalog.text',
              )
            : operand.value
          if (!input) return unbound()
          const stored =
            literalOrigin === 'stored' &&
            (operand.literal?.kind === 'string' ||
              preparedArrayDomainInput === '__pgsid_stored_composite_field')
          const conversions: EvalExpression[] = []
          for (const field of definition.fields) {
            const declared = profile.graph.definitions.find((node) => node.identity === field.type)
            const physical = compositePhysicalType(profile, field.type)
            const type = compositeFieldType(profile, field.type)
            if (!declared || !physical || !type) return unbound()
            const target = stored
              ? elementTypeName(type)
              : declared.kind === 'd'
                ? { names: [declared.schema, declared.name].map((sval) => ({ String: { sval } })) }
                : elementTypeName(type)
            const converted = bindCatalogCheck(
              [
                {
                  name: '__pgsid_composite_text_field',
                  typeName: 'pg_catalog.text',
                  collationIsC: true,
                  isRowType: false,
                },
              ],
              {
                NullTest: {
                  nulltesttype: 'IS_NOT_NULL',
                  arg: {
                    TypeCast: {
                      arg: {
                        ColumnRef: {
                          fields: [{ String: { sval: '__pgsid_composite_text_field' } }],
                        },
                      },
                      typeName: target,
                    },
                  },
                },
              },
              [],
              enums,
              domains,
              moneyLiterals,
              literalOrigin,
              domainStack,
              true,
              undefined,
              stored ? '__pgsid_stored_composite_field' : undefined,
              rangeTypes,
              compositeGraph,
            ).expression
            if (converted.kind !== 'eval-scalar' || converted.expression.kind !== 'null-test')
              return unbound()
            let value = converted.expression.operand
            if (
              !stored &&
              ['pg_catalog."interval"', 'pg_catalog."bit"', 'pg_catalog.varbit'].includes(type)
            ) {
              let modifier = field.typeMod
              let layer = declared
              const visited = new Set<string>()
              while (
                modifier === -1 &&
                layer.kind === 'd' &&
                layer.base &&
                !visited.has(layer.identity)
              ) {
                visited.add(layer.identity)
                modifier = layer.baseTypeMod
                const next = profile.graph.definitions.find((n) => n.identity === layer.base)
                if (!next) break
                layer = next
              }
              if (modifier !== -1) {
                const seed = (node: EvalExpression): EvalExpression =>
                  node.kind === 'text-to-interval' || node.kind === 'text-to-bit'
                    ? { ...node, inputModifier: modifier }
                    : node.kind === 'domain-cast'
                      ? { ...node, operand: seed(node.operand) }
                      : node.kind === 'call'
                        ? { ...node, operands: node.operands.map(seed) }
                        : node
                value = seed(value)
              }
            }
            if (!stored && field.typeMod !== -1) {
              if (type.startsWith('array:')) {
                const element = type.slice(6) as ArrayElementType
                const conversion = builtinCast(element, element)
                if (!conversion?.implementation) return unbound()
                value = {
                  kind: 'array-coerce',
                  type: type as ArrayType,
                  sourceElementType: element,
                  elementType: element,
                  conversion: { kind: 'cast', signature: conversion.implementation, type: element },
                  explicit: false,
                  modifier: field.typeMod,
                  operand: value,
                }
              } else {
                const modified = modifyScalar(value, type, field.typeMod, false)
                if (!modified) return unbound()
                value = modified
              }
            }
            conversions.push(value)
          }
          return {
            type: composite,
            value: {
              kind: 'text-to-composite',
              ...(operand.literal?.arrayConstantStorage
                ? { arrayStorage: operand.literal.arrayConstantStorage }
                : {}),
              ...(operand.literal?.tsvectorContainerStorage
                ? { tsvectorStorage: operand.literal.tsvectorContainerStorage }
                : {}),
              ...(operand.literal?.tsqueryContainerStorage
                ? { tsqueryStorage: operand.literal.tsqueryContainerStorage }
                : {}),
              ...(operand.literal?.xmlContainerStorage !== undefined
                ? { xmlStorage: true as const }
                : {}),
              type: composite,
              operand: input,
              conversions,
              ...(operand.literal ? { literal: true as const } : {}),
              ...(stored ? { origin: 'stored' as const } : {}),
              ...ioFacts(operand),
            },
          }
        }
        if (operand.type === composite && operand.value) return operand
        const coercion = operand.type
          ? selectedRowCoercion(operand.type, composite, 'e', 0, rowSite)
          : null
        if (coercion?.kind === 'context') return unboundContext()
        if (coercion?.kind === 'io' && operand.value) {
          const value = compositeIoOperand(operand.value, composite)
          return value ? { type: composite, value } : unbound()
        }
        const mapping = coercion?.kind === 'row' ? coercion.mapping : null
        return mapping && operand.value
          ? {
              type: composite,
              value: { kind: 'composite-coerce', type: composite, operand: operand.value, mapping },
            }
          : unbound()
      }
      const captured = capturedName
        ? catalogBaseScalarType(capturedName, undefined, domains, rangeTypes)
        : null
      if (!captured && names && names.length > 1 && names[0] !== 'pg_catalog') return unbound()
      const type = captured ?? (names ? catalogScalarType(names.at(-1)!) : null)
      if (!type) return unbound()
      const modifiers = castType?.['typmods']
      if (
        (type === 'pg_catalog."json"' ||
          type === 'pg_catalog.jsonb' ||
          type === 'pg_catalog.jsonpath') &&
        Array.isArray(modifiers) &&
        modifiers.length
      )
        return unbound()
      if (type === 'pg_catalog."numeric"' && Array.isArray(modifiers) && modifiers.length) {
        const values = modifierIntegers(modifiers)
        if (values === null) return unbound()
        // A modifier the input refuses fails the parse, which the cast's target type tells
        // before this; it is not bound here.
        if (numericModifierFailure(values)) return unbound()
        const precision = values[0]!
        const scale = values[1] ?? 0
        const operand = bind({
          TypeCast: { ...cast, typeName: { ...castType, typmods: [] }, ...innerModifierStep },
        })
        const conversion = builtinCast(type, type)
        if (!operand.value || conversion?.method !== 'f' || !conversion.implementation)
          return unbound()
        const modifier = precision * 65536 + (scale < 0 ? scale + 2048 : scale) + 4
        return {
          type,
          value: {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type },
            ...(parseFacts ? { parsed: lengthForm(operand.value, modifier) } : {}),
            operands: [
              operand.value,
              {
                kind: 'certain',
                expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(modifier) },
              },
            ],
          },
        }
      }
      if (type === 'pg_catalog."interval"' && Array.isArray(modifiers) && modifiers.length) {
        const values = modifierIntegers(modifiers)
        if (values === null || intervalModifierFailure(values)) return unbound()
        // INTERVAL_FULL_PRECISION where no precision is given.
        const modifier =
          values[0]! * 65536 + (values.length === 2 ? Math.min(values[1]!, 6) : 65535)
        const original = castOperand()
        if (original.literal?.kind === 'string' && original.literal.value !== null)
          return {
            type,
            value: { kind: 'interval-literal', type, value: original.literal.value, modifier },
          }
        const operand = bind({
          TypeCast: { ...cast, typeName: { ...castType, typmods: [] }, ...innerModifierStep },
        })
        const conversion = builtinCast(type, type)
        if (!operand.value || conversion?.method !== 'f' || !conversion.implementation)
          return unbound()
        return {
          type,
          value: {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type },
            ...(parseFacts ? { parsed: lengthForm(operand.value, modifier) } : {}),
            operands: [
              operand.value,
              {
                kind: 'certain',
                expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(modifier) },
              },
            ],
          },
        }
      }
      if (
        (type === 'pg_catalog."time"' ||
          type === 'pg_catalog.timetz' ||
          type === 'pg_catalog."timestamp"' ||
          type === 'pg_catalog.timestamptz') &&
        Array.isArray(modifiers) &&
        modifiers.length
      ) {
        const values = modifierIntegers(modifiers)
        if (values === null) return unbound()
        if (precisionModifierFailure(values, type)) return unbound()
        const precision = values[0]!
        const operand = bind({
          TypeCast: {
            ...cast,
            typeName: { ...castType, typmods: [] },
            ...innerModifierStep,
          },
        })
        const conversion = builtinCast(type, type)
        if (!operand.value || conversion?.method !== 'f' || !conversion.implementation)
          return unbound()
        return {
          type,
          value: {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type },
            ...(parseFacts ? { parsed: lengthForm(operand.value, Math.min(precision, 6)) } : {}),
            operands: [
              operand.value,
              {
                kind: 'certain',
                expression: {
                  kind: 'integer',
                  type: 'pg_catalog.int4',
                  value: String(Math.min(precision, 6)),
                },
              },
            ],
          },
        }
      }
      if (isCatalogVectorType(type) && fields(fields(cast['arg'])?.['A_ArrayExpr'])) {
        const element = arrayLikeElementType(type)!
        const constructed = bindArray(cast['arg'], {
          type: element,
          name: elementTypeName(element),
        })
        return constructed.value?.kind === 'array-constructor'
          ? { ...constructed, type, value: { ...constructed.value, type } }
          : unbound()
      }
      let operand = castOperand()
      // The operand as written, before a conversion to text below stands in for it.
      const written = operand
      const source = boundType(operand)
      if (type === 'pg_catalog.xml') {
        if (Array.isArray(modifiers) && modifiers.length) return unbound()
        if (source === type) return operand
        if (operand.literal) {
          const value = literalValue(operand.literal, type)
          if (!value || value.kind !== 'xml') return unbound()
          const captured = xmlConstantBindings?.get(cast['arg'])
          return {
            type,
            value: {
              kind: 'certain',
              expression: {
                ...value,
                origin: literalOrigin,
                ...(typeof captured === 'string' &&
                (literalOrigin === 'stored' || value.value === captured)
                  ? { storage: captured }
                  : {}),
              },
            },
          }
        }
        if (
          source &&
          operand.value &&
          builtinCast(source, type)?.implementation ===
            builtinCast('pg_catalog.text', type)?.implementation
        )
          return {
            type,
            value: { kind: 'xml-operation', type, operation: 'cast', operand: operand.value },
          }
        return unbound()
      }
      if (
        source === 'pg_catalog.xml' &&
        operand.value &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type) &&
        builtinCast(source, type)?.method === 'b'
      )
        operand = {
          type: 'pg_catalog.text',
          value: {
            kind: 'xml-operation',
            type: 'pg_catalog.text',
            operation: 'text',
            operand: operand.value,
          },
          collation: defaultCollation,
        }
      if (
        source &&
        (compositeProfile(source) || anonymousRecordProfile(source)) &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type) &&
        operand.value
      ) {
        operand = {
          type: 'pg_catalog.text',
          value: { kind: 'composite-to-text', type: 'pg_catalog.text', operand: operand.value },
          collation: defaultCollation,
        }
      }
      if (
        source?.startsWith('array:') &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type) &&
        operand.value
      ) {
        const output = callables.find(
          ({ item }) =>
            item.kind === 'function' &&
            item.schema === 'pg_catalog' &&
            item.name === 'array_out' &&
            item.strict &&
            !item.returnsSet &&
            item.args.length === 1 &&
            item.args[0] === 'pg_catalog.anyarray' &&
            item.result === 'pg_catalog.cstring',
        )
        if (!output) return unbound()
        const definition = arrayOutputEnum(source)
        operand = {
          type: 'pg_catalog.text',
          collation: defaultCollation,
          value: {
            kind: 'array-to-text',
            type: 'pg_catalog.text',
            elementType: source.slice(6) as ArrayElementType,
            operand: operand.value,
            output: output.signature,
            ...(definition ? { enum: definition } : {}),
          },
        }
      }
      if (
        ((source === 'pg_catalog."json"' && type === 'pg_catalog.jsonb') ||
          (source === 'pg_catalog.jsonb' && type === 'pg_catalog."json"')) &&
        operand.value
      ) {
        const conversion = builtinCast(source, type)
        const output = builtinTypeIO(source)?.output
        const metadata = output ? builtinMetadata(output) : null
        if (
          conversion?.method !== 'i' ||
          !output ||
          metadata?.kind !== 'function' ||
          metadata.args.length !== 1 ||
          metadata.args[0] !== source ||
          metadata.result !== 'pg_catalog.cstring' ||
          !metadata.strict ||
          metadata.volatility !== 'i'
        )
          return unbound()
        // The cast catalog's conversion between json and jsonb is one CoerceViaIO from the source.
        return {
          type,
          value: {
            kind: 'text-to-json',
            type,
            operand: {
              kind: 'io-to-text',
              type: 'pg_catalog.text',
              operand: operand.value,
              output,
            },
            ...(parseFacts ? { parsed: 'operand-io' as const } : {}),
          },
        }
      }
      if (
        source === 'pg_catalog.refcursor' &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(type) &&
        operand.value
      )
        operand = {
          type: 'pg_catalog.text',
          collation: defaultCollation,
          value: {
            kind: 'refcursor-text-coercion',
            type: 'pg_catalog.text',
            operand: operand.value,
          },
        }
      if (
        type === 'pg_catalog.refcursor' &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(source ?? '') &&
        operand.value
      )
        return { type, value: { kind: 'refcursor-text-coercion', type, operand: operand.value } }
      if (
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type) &&
        (source === 'pg_catalog."time"' || source === 'pg_catalog.timetz') &&
        operand.value
      )
        operand = {
          type: 'pg_catalog.text',
          collation: defaultCollation,
          value: { kind: 'clock-to-text', type: 'pg_catalog.text', operand: operand.value },
        }
      if (
        (['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(type) ||
          (type === 'pg_catalog.name' && isSnapshotType(source))) &&
        (isIntegerType(source) ||
          source === 'pg_catalog.float4' ||
          source === 'pg_catalog.float8' ||
          source === 'pg_catalog.bytea' ||
          source === 'pg_catalog."interval"' ||
          source === 'pg_catalog.date' ||
          source === 'pg_catalog."timestamp"' ||
          source === 'pg_catalog.timestamptz' ||
          source === 'pg_catalog."numeric"' ||
          source === 'pg_catalog."json"' ||
          source === 'pg_catalog.jsonb' ||
          source === 'pg_catalog.jsonpath' ||
          source === 'pg_catalog.money' ||
          source === 'pg_catalog.tsvector' ||
          source === 'pg_catalog.tsquery' ||
          source === 'pg_catalog.aclitem' ||
          isSnapshotType(source) ||
          isCatalogVectorType(source) ||
          isRangeType(source) ||
          isMultirangeType(source) ||
          isOidAliasType(source) ||
          [
            'pg_catalog.oid',
            'pg_catalog.xid',
            'pg_catalog.cid',
            'pg_catalog.tid',
            'pg_catalog.xid8',
            'pg_catalog.pg_lsn',
          ].includes(source ?? '') ||
          operand.enum)
      ) {
        const value = source ? materialize(operand, source) : null
        const output =
          operand.enum?.outputFunction ??
          (source ? (rangeTypeOutput(source) ?? builtinTypeIO(source)?.output) : null)
        const metadata = output ? callables.find((item) => item.signature === output)?.item : null
        if (
          !value ||
          !output ||
          !metadata ||
          metadata.kind !== 'function' ||
          metadata.result !== 'pg_catalog.cstring' ||
          !metadata.strict ||
          metadata.args.length !== 1 ||
          metadata.args[0] !==
            (operand.enum
              ? 'pg_catalog.anyenum'
              : isRangeType(source)
                ? 'pg_catalog.anyrange'
                : isMultirangeType(source)
                  ? 'pg_catalog.anymultirange'
                  : source) ||
          (!operand.enum &&
            metadata.volatility !== 'i' &&
            !isOidAliasType(source) &&
            !isRangeType(source) &&
            !isMultirangeType(source) &&
            source !== 'pg_catalog.money' &&
            source !== 'pg_catalog."interval"' &&
            source !== 'pg_catalog.date' &&
            source !== 'pg_catalog."timestamp"' &&
            source !== 'pg_catalog.timestamptz' &&
            source !== 'pg_catalog.aclitem')
        )
          return unbound()
        operand = {
          type: 'pg_catalog.text',
          collation: defaultCollation,
          value: {
            kind: 'io-to-text',
            type: 'pg_catalog.text',
            operand: value,
            output,
            enum: operand.enum,
          },
        }
      }
      if (type === 'pg_catalog."varchar"' || type === 'pg_catalog.bpchar') {
        const modifiers = castType?.['typmods']
        let width: number | null = null
        if (Array.isArray(modifiers) && modifiers.length) {
          const values = modifierIntegers(modifiers)
          if (values === null) return unbound()
          const failure = lengthModifierFailure(
            values,
            type === 'pg_catalog.bpchar' ? 'char' : 'varchar',
            lengthModifierLimit,
          )
          // A modifier the input refuses fails the parse, which the cast's target type tells
          // before this; it is not bound here.
          if (failure) return unbound()
          width = values[0]!
        }
        let value = materialize(operand, type)
        const source = operand.type
        if (!value && source && operand.value) {
          const conversion = builtinCast(source, type)
          if (conversion?.method === 'b')
            value = {
              kind: 'call',
              call: { kind: 'cast', signature: null, type },
              operands: [operand.value],
            }
          else if (conversion?.method === 'f' && conversion.implementation) {
            const implementation = builtinMetadata(conversion.implementation)
            if (
              implementation.kind !== 'function' ||
              implementation.args.length !== 1 ||
              implementation.volatility !== 'i'
            )
              return unbound()
            const argument = catalogScalarType(implementation.args[0]!)
            const result = catalogScalarType(implementation.result)
            const converted = argument ? implicitOperand(operand, argument) : null
            if (!result || !converted) return unbound()
            value = {
              kind: 'call',
              call: { kind: 'function', signature: conversion.implementation, type: result },
              operands: [converted],
            }
            if (result !== type) {
              if (!isBinaryTextRelabel(result, type) || builtinCast(result, type)?.method !== 'b')
                return unbound()
              // The parser's call of the cast's function has the target type itself, with no
              // node between.
              value = {
                kind: 'call',
                call: { kind: 'cast', signature: null, type },
                operands: [value],
                ...(parseFacts ? { parsed: { form: 'none' as const } } : {}),
              }
            }
          }
        }
        if (!value) return unbound()
        // The parser casts a non-string operand to varchar or bpchar in one step, which the bound
        // tree takes through text: through input and output where the catalog has no cast
        // between the two builtin types, otherwise by the cast it has, which is not recorded.
        if (
          parseFacts &&
          operand !== written &&
          value.kind === 'call' &&
          value.call.kind === 'cast' &&
          value.call.signature === null &&
          value.operands[0] === operand.value
        ) {
          const writtenType = boundType(written)
          // A value of another type this binds to text by its output function, as the cast to
          // text the parser builds through input and output.
          // A domain's value is converted as its base type's, with no node between.
          const throughIo =
            writtenType !== null &&
            (writtenType.startsWith('pg_catalog.')
              ? (builtinCast(writtenType, type)?.method ?? 'i') === 'i'
              : operand.value?.kind === 'array-to-text' ||
                operand.value?.kind === 'composite-to-text' ||
                operand.value?.kind === 'io-to-text')
          value = { ...value, parsed: { form: throughIo ? 'coerce-via-io' : 'unknown' } }
        }
        const collation = operand.collation ?? defaultCollation
        if (width === null) return castFacts({ type, value, collation }, operand, modifierStep)
        const conversion = builtinCast(type, type)
        if (conversion?.method !== 'f' || !conversion.implementation) return unbound()
        const coerced = castFacts({ type, value, collation }, operand, false).value!
        return {
          type,
          collation,
          value: {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type },
            ...(parseFacts ? { parsed: lengthForm(coerced, width + 4) } : {}),
            operands: [
              coerced,
              {
                kind: 'certain',
                expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(width + 4) },
              },
              {
                kind: 'certain',
                expression: {
                  kind: 'boolean',
                  type: 'pg_catalog.bool',
                  value: cast['__pgsid_xml_assignment'] !== true,
                },
              },
            ],
          },
        }
      }
      if (type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit') {
        const modifiers = castType?.['typmods']
        let width = -1
        if (Array.isArray(modifiers) && modifiers.length) {
          const values = modifierIntegers(modifiers)
          if (values === null) return unbound()
          const failure = lengthModifierFailure(
            values,
            type === 'pg_catalog."bit"' ? 'bit' : 'varbit',
            bitModifierLimit,
          )
          // A modifier the input refuses fails the parse, which the cast's target type tells
          // before this; it is not bound here.
          if (failure) return unbound()
          width = values[0]!
        }
        let value: EvalExpression | null = null
        const source = boundType(operand)
        if (isIntegerType(source)) {
          const conversion = source ? builtinCast(source, type) : null
          if (conversion?.method !== 'f' || !conversion.implementation) return unbound()
          const input = materialize(operand, source!)
          if (!input) return unbound()
          return {
            type,
            value: {
              kind: 'call',
              call: { kind: 'function', signature: conversion.implementation, type },
              // The cast function takes the target modifier, so the call reports it.
              ...(parseFacts ? { parsed: { form: 'length' as const, typmod: width } } : {}),
              operands: [
                input,
                {
                  kind: 'certain',
                  expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(width) },
                },
              ],
            },
          }
        }
        if (
          (!operand.type && operand.literal) ||
          operand.type === 'pg_catalog.text' ||
          operand.type === 'pg_catalog."varchar"'
        ) {
          const text = materialize(operand, 'pg_catalog.text')
          if (text)
            value = {
              kind: 'text-to-bit',
              type,
              operand: ioInput(operand, text),
              ...(parseFacts ? { parsed: inputForm(operand) } : {}),
            }
        } else if (operand.type === 'pg_catalog."bit"' || operand.type === 'pg_catalog.varbit') {
          value = materialize(operand, type)
        }
        if (!value) return unbound()
        if (width === -1) return castFacts({ type, value }, operand, modifierStep)
        const conversion = builtinCast(type, type)
        if (conversion?.method !== 'f' || !conversion.implementation) return unbound()
        value = castFacts({ type, value }, operand, false).value!
        return {
          type,
          value: {
            kind: 'call',
            call: { kind: 'function', signature: conversion.implementation, type },
            ...(parseFacts ? { parsed: lengthForm(value, width) } : {}),
            operands: [
              value,
              {
                kind: 'certain',
                expression: { kind: 'integer', type: 'pg_catalog.int4', value: String(width) },
              },
              {
                kind: 'certain',
                expression: { kind: 'boolean', type: 'pg_catalog.bool', value: true },
              },
            ],
          },
        }
      }
      if (
        operand.type === 'pg_catalog."bit"' &&
        (type === 'pg_catalog.int4' || type === 'pg_catalog.int8') &&
        operand.value
      ) {
        const conversion = builtinCast(operand.type, type)
        return conversion?.method === 'f' && conversion.implementation
          ? {
              type,
              value: {
                kind: 'call',
                call: { kind: 'cast', signature: conversion.implementation, type },
                operands: [operand.value],
              },
            }
          : unbound()
      }
      if (
        (operand.type === 'pg_catalog."bit"' || operand.type === 'pg_catalog.varbit') &&
        type === 'pg_catalog.text' &&
        operand.value
      )
        return {
          type,
          collation: defaultCollation,
          value: { kind: 'bit-to-text', type, operand: operand.value },
        }
      if (
        (operand.type === 'pg_catalog.inet' || operand.type === 'pg_catalog.cidr') &&
        type === 'pg_catalog.text' &&
        operand.value
      ) {
        const conversion = builtinCast(operand.type, type)
        if (conversion?.method !== 'f' || !conversion.implementation) return unbound()
        const implementation = builtinMetadata(conversion.implementation)
        if (implementation.kind !== 'function' || implementation.args.length !== 1) return unbound()
        const value = materialize(operand, implementation.args[0]! as ScalarType)
        return value
          ? {
              type,
              collation: defaultCollation,
              value: {
                kind: 'call',
                call: { kind: 'cast', signature: conversion.implementation, type },
                operands: [value],
              },
            }
          : unbound()
      }
      if (operand.type === 'pg_catalog.uuid' && type === 'pg_catalog.text' && operand.value)
        return {
          type,
          collation: defaultCollation,
          value: { kind: 'uuid-to-text', type, operand: operand.value },
        }
      if (isGeometryConstantType(operand.type) && type === 'pg_catalog.text' && operand.value) {
        const output = builtinTypeIO(operand.type)?.output
        return output
          ? {
              type,
              collation: defaultCollation,
              value: { kind: 'io-to-text', type, operand: operand.value, output },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.bytea' &&
        (operand.type === 'pg_catalog.text' ||
          operand.type === 'pg_catalog."varchar"' ||
          operand.type === 'pg_catalog.bpchar') &&
        operand.value
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-bytea',
                type,
                operand: ioInput(operand, text),
                ...(parseFacts ? { parsed: inputForm(operand) } : {}),
              },
            }
          : unbound()
      }
      if (
        isIntegerType(type) &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      )
        return { type, value: { kind: 'text-to-integer', type, operand: operand.value } }
      if (
        type === 'pg_catalog.bool' &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      )
        return { type, value: { kind: 'text-to-boolean', type, operand: operand.value } }
      if (
        type === 'pg_catalog."numeric"' &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      )
        return { type, value: { kind: 'text-to-numeric', type, operand: operand.value } }
      if (
        (type === 'pg_catalog.float4' || type === 'pg_catalog.float8') &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-float',
                type,
                operand: ioInput(operand, text),
                ...(parseFacts ? { parsed: inputForm(operand) } : {}),
              },
            }
          : unbound()
      }
      if (
        (isRangeType(type) || isMultirangeType(type)) &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      ) {
        const saved =
          literalOrigin === 'stored' &&
          preparedArrayDomainInput === '__pgsid_stored_composite_field'
        const provenance = saved ? { origin: 'stored' as const } : {}
        return isMultirangeType(type)
          ? {
              type,
              value: {
                kind: 'text-to-multirange',
                type,
                operand: operand.value,
                ...provenance,
                ...ioFacts(operand),
              },
            }
          : {
              type,
              value: {
                kind: 'text-to-range',
                type,
                operand: operand.value,
                ...provenance,
                ...ioFacts(operand),
              },
            }
      }
      if (
        type === 'pg_catalog.point' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-point',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        isCatalogVectorType(type) &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar' || operand.type === 'pg_catalog.name'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-vector',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.line' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-line',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.lseg' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-lseg',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.tsvector' &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(
          operand.type ?? '',
        ) &&
        operand.value
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-tsvector',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.tsquery' &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(
          operand.type ?? '',
        ) &&
        operand.value
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-tsquery',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.aclitem' &&
        ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(
          operand.type ?? '',
        ) &&
        operand.value
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-aclitem',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.money' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-money',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.xid' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-xid',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.cid' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-cid',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.pg_lsn' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-pg_lsn',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.tid' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-tid',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        (type === 'pg_catalog."json"' ||
          type === 'pg_catalog.jsonb' ||
          type === 'pg_catalog.jsonpath') &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar' || operand.type === 'pg_catalog.name'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-json',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        isSnapshotType(type) &&
        operand.value &&
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type ?? '')
      ) {
        const text =
          operand.type === 'pg_catalog.bpchar' || operand.type === 'pg_catalog.name'
            ? operand.value
            : materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-snapshot',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.xid8' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-xid8',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        isOidType(type) &&
        (castInput === true || builtinCast('pg_catalog.text', type)?.method !== 'f') &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-oid',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.polygon' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-polygon',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.path' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-path',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.circle' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-circle',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.box' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-box',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog.uuid' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-uuid',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (isMacType(operand.type) && type === 'pg_catalog.text' && operand.value)
        return {
          type,
          collation: defaultCollation,
          value: { kind: 'mac-to-text', type, operand: operand.value },
        }
      if (isMacType(operand.type) && isMacType(type) && operand.type !== type && operand.value) {
        const cast = builtinCast(operand.type!, type)
        return cast?.method === 'f' && cast.implementation !== null
          ? {
              type,
              value: {
                kind: 'call',
                call: { kind: 'cast', signature: cast.implementation, type },
                operands: [operand.value],
              },
            }
          : unbound()
      }
      if (
        (type === 'pg_catalog.macaddr' || type === 'pg_catalog.macaddr8') &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-mac',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (operand.type === 'pg_catalog.cidr' && type === 'pg_catalog.inet' && operand.value)
        return { type, value: materialize(operand, type) }
      if (operand.type === 'pg_catalog.inet' && type === 'pg_catalog.cidr' && operand.value) {
        const conversion = builtinCast(operand.type, type)
        return conversion?.method === 'f' && conversion.implementation !== null
          ? {
              type,
              value: {
                kind: 'call',
                call: { kind: 'cast', signature: conversion.implementation, type },
                operands: [operand.value],
              },
            }
          : unbound()
      }
      if (operand.type && operand.value && isBinaryBitRelabel(operand.type, type))
        return castFacts({ type, value: materialize(operand, type) }, operand, modifierStep)
      if (operand.type && operand.value && isBinaryTextRelabel(operand.type, type))
        return castFacts(
          {
            type,
            value: {
              kind: 'call',
              call: { kind: 'cast', signature: null, type },
              operands: [operand.value],
            },
            collation: operand.collation ?? defaultCollation,
          },
          operand,
          modifierStep,
        )
      if (
        (type === 'pg_catalog.inet' || type === 'pg_catalog.cidr') &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-network',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        (type === 'pg_catalog."time"' || type === 'pg_catalog.timetz') &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-clock',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (
        type === 'pg_catalog."interval"' &&
        (operand.type === 'pg_catalog.text' || operand.type === 'pg_catalog."varchar"') &&
        operand.value
      ) {
        const text = materialize(operand, 'pg_catalog.text')
        return text
          ? {
              type,
              value: {
                kind: 'text-to-interval',
                type,
                operand: ioInput(operand, text),
                ...ioFacts(operand),
              },
            }
          : unbound()
      }
      if (type === 'pg_catalog.date' && operand.type === 'pg_catalog.text' && operand.value)
        return {
          type,
          value: {
            kind: 'text-to-date',
            type,
            operand: operand.value,
            ...(parseFacts ? { parsed: inputForm(operand) } : {}),
          },
        }
      if (type === 'pg_catalog."timestamp"' && operand.type === 'pg_catalog.text' && operand.value)
        return {
          type,
          value: {
            kind: 'text-to-timestamp',
            type,
            operand: operand.value,
            ...(parseFacts ? { parsed: inputForm(operand) } : {}),
          },
        }
      if (type === 'pg_catalog.timestamptz' && operand.type === 'pg_catalog.text' && operand.value)
        return {
          type,
          value: {
            kind: 'text-to-timestamptz',
            type,
            operand: operand.value,
            ...(parseFacts ? { parsed: inputForm(operand) } : {}),
          },
        }
      if (
        (type === 'pg_catalog.int2' || type === 'pg_catalog.int4' || type === 'pg_catalog.int8') &&
        operand.literal?.kind === 'string' &&
        typeof operand.literal.value === 'string' &&
        /^-?(?:0|[1-9][0-9]*)$/u.test(operand.literal.value)
      ) {
        const integer = BigInt(operand.literal.value)
        const limit =
          type === 'pg_catalog.int2'
            ? 32767n
            : type === 'pg_catalog.int4'
              ? 2147483647n
              : 9223372036854775807n
        if (integer >= -limit - 1n && integer <= limit)
          return {
            type,
            value: {
              kind: 'certain',
              expression: { kind: 'integer', type, value: integer.toString() },
            },
          }
      }
      const expression = materialize(operand, type)
      if (expression)
        return castFacts(
          {
            type,
            value: expression,
            ...([
              'pg_catalog.name',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
            ].includes(type)
              ? { collation: operand.collation ?? defaultCollation }
              : {}),
          },
          operand,
          modifierStep,
        )
      const conversionSource =
        operand.type ?? (operand.literal?.kind === 'integer' ? 'pg_catalog.int4' : null)
      if (conversionSource) {
        const value = materialize(operand, conversionSource)
        if (!value) return unbound()
        const conversion = builtinCast(conversionSource, type)
        if (conversion?.method === 'b' && (isOidType(conversionSource) || isOidType(type)))
          return castFacts(
            {
              type,
              value: {
                kind: 'call',
                call: { kind: 'cast', signature: null, type },
                operands: [value],
              },
            },
            operand,
            modifierStep,
          )
        if (conversion?.method === 'f' && conversion.implementation !== null) {
          const implementation = builtinMetadata(conversion.implementation)
          const result = catalogScalarType(implementation.result)
          if (
            implementation.kind !== 'function' ||
            implementation.args.length !== 1 ||
            (implementation.volatility !== 'i' &&
              !isOidAliasType(result) &&
              !isMoneyNumericConversion(implementation) &&
              !isTemporalContextCast(implementation)) ||
            !result
          )
            return unbound()
          const argumentType = catalogScalarType(implementation.args[0]!)
          const internalCharPhysicalCast =
            conversionSource === 'pg_catalog.bpchar' &&
            type === 'pg_catalog."char"' &&
            argumentType === 'pg_catalog.text' &&
            result === type
          const argument =
            internalCharPhysicalCast || argumentType === conversionSource
              ? value
              : argumentType
                ? implicitOperand(operand, argumentType)
                : null
          if (!argument) return unbound()
          let converted: EvalExpression = {
            kind: 'call',
            call: {
              kind: internalCharPhysicalCast ? 'cast' : 'function',
              signature: conversion.implementation,
              type: result,
            },
            operands: [argument],
          }
          if (result !== type) {
            if (builtinCast(result, type)?.method !== 'b') return unbound()
            converted = {
              kind: 'call',
              call: { kind: 'cast', signature: null, type },
              operands: [converted],
            }
          }
          return {
            type,
            value: converted,
            ...([
              'pg_catalog.name',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
            ].includes(type)
              ? { collation: operand.collation ?? defaultCollation }
              : {}),
          }
        }
      }
      return unbound()
    }
    const constant = fields(wrapper['A_Const'])
    if (constant) {
      if (constant['isnull'] === true)
        return {
          type: null,
          value: null,
          literal: { kind: 'null', value: null, xmlOrigin: literalOrigin },
        }
      const bitNode = fields(constant['bsval'])
      const bit = bitNode?.['bsval']
      if (typeof bit === 'string')
        return {
          type: 'pg_catalog."bit"',
          value: {
            kind: 'certain',
            expression: { kind: 'bit', type: 'pg_catalog."bit"', value: bit },
          },
        }
      const stringNode = fields(constant['sval'])
      if (stringNode) {
        const string = stringNode['sval'] ?? ''
        if (typeof string === 'string')
          return {
            type: null,
            value: null,
            literal: {
              kind: 'string',
              value: string,
              ...(literalOrigin === 'stored' && Array.isArray(wrapper['__pgsid_array_storage'])
                ? {
                    arrayConstantStorage: wrapper[
                      '__pgsid_array_storage'
                    ] as ArrayConstantStorage[],
                  }
                : {}),
              tsvectorStored: literalOrigin === 'stored',
              tsqueryStored: literalOrigin === 'stored',
              ...(literalOrigin === 'stored' &&
              Array.isArray(wrapper['__pgsid_tsquery_container_storage'])
                ? {
                    tsqueryContainerStorage: wrapper[
                      '__pgsid_tsquery_container_storage'
                    ] as TsqueryConstantStorage[],
                  }
                : {}),
              ...(literalOrigin === 'stored' && wrapper['__pgsid_tsquery_storage']
                ? { tsqueryStorage: wrapper['__pgsid_tsquery_storage'] as TsqueryConstantStorage }
                : {}),
              ...(literalOrigin === 'stored' && wrapper['__pgsid_tsvector_storage']
                ? {
                    tsvectorStorage: wrapper['__pgsid_tsvector_storage'] as TsvectorConstantStorage,
                  }
                : {}),
              ...(literalOrigin === 'stored' &&
              Array.isArray(wrapper['__pgsid_tsvector_container_storage'])
                ? {
                    tsvectorContainerStorage: wrapper[
                      '__pgsid_tsvector_container_storage'
                    ] as TsvectorConstantStorage[],
                  }
                : {}),
              moneyUnits: moneyUnits.get(string),
              xmlOrigin: literalOrigin,
              ...(literalOrigin === 'stored' &&
              typeof wrapper['__pgsid_xml_container_storage'] === 'string'
                ? { xmlContainerStorage: wrapper['__pgsid_xml_container_storage'] }
                : {}),
              ...(typeof xmlConstantBindings?.get(node) === 'string' &&
              (literalOrigin === 'stored' || xmlConstantBindings.get(node) === string)
                ? { xmlStorage: xmlConstantBindings.get(node) as string }
                : {}),
            },
            collation: defaultCollation,
          }
      }
      const integerNode = fields(constant['ival'])
      if (integerNode) {
        const integer = integerNode['ival'] ?? 0
        if (typeof integer === 'number')
          return { type: null, value: null, literal: { kind: 'integer', value: String(integer) } }
      }
      const floatNode = fields(constant['fval'])
      const float = floatNode?.['fval']
      // make_const reads the text as an int8 where pg_strtoint64 takes it, an int4 where that
      // fits, and otherwise as numeric_in reads it, which the evaluator runs.
      const integer = typeof float === 'string' ? strtoint64(float) : null
      if (integer !== null) {
        const digits = String(integer)
        if (integer >= -2147483648n && integer <= 2147483647n)
          return { type: null, value: null, literal: { kind: 'integer', value: digits } }
        return {
          type: 'pg_catalog.int8',
          literal: { kind: 'integer', value: digits },
          value: {
            kind: 'certain',
            expression: { kind: 'integer', type: 'pg_catalog.int8', value: digits },
          },
        }
      }
      if (typeof float === 'string')
        return {
          type: 'pg_catalog."numeric"',
          value: {
            kind: 'certain',
            expression: { kind: 'decimal', type: 'pg_catalog."numeric"', value: float },
          },
        }
      const booleanNode = fields(constant['boolval'])
      if (booleanNode) {
        const boolean = booleanNode['boolval'] ?? false
        if (typeof boolean !== 'boolean') return unbound()
        return {
          type: 'pg_catalog.bool',
          value: {
            kind: 'certain',
            expression: {
              kind: 'boolean',
              type: 'pg_catalog.bool',
              value: boolean,
            },
          },
        }
      }
      return unbound()
    }
    const reference = fields(wrapper['ColumnRef']),
      names = strings(reference?.['fields'])
    const scoped = names ? scopedRowColumn(names) : undefined
    if (scoped) return scoped
    if (ownerRowReference(node)) return bindOwnerRow()
    if (names && names.length > 1 && ownerMatches(names.slice(0, -1))) {
      const name = names.at(-1)!
      if (columns.some((c) => c.name === name))
        return bind({ ColumnRef: { fields: [{ String: { sval: name } }] } })
      const selected = rowFieldBindings?.get(reference)
      return selected?.kind === 'function' &&
        (selected.names.length === 1 || selected.names[0] === 'pg_catalog')
        ? bindCall('function', selected.names.at(-1)!, [
            {
              ColumnRef: {
                fields: [
                  ...names.slice(0, -1).map((sval) => ({ String: { sval } })),
                  { A_Star: {} },
                ],
              },
            },
          ])
        : unbound()
    }
    if (names?.length === 1) {
      const column = columns.find((item) => item.name === names[0])
      const domain = column && domains.find((item) => item.oid === column.typeOid)
      const nominalDomain = domain ? JSON.stringify([domain.schema, domain.name]) : undefined
      const definition =
        column && catalogEnumDefinition(column.typeName, enums, column.typeOid, domains)
      if (definition) {
        inputs.add(column.name)
        const type = enumType(definition)
        return {
          type,
          enum: definition,
          enumDomain: domains.find((domain) => domain.oid === column.typeOid)?.oid,
          nominalDomain,
          value: {
            kind: 'input',
            type,
            name: column.name,
            enum: definition,
            ...columnFacts(column, type, domain, undefined),
          },
        }
      }
      const type =
        column &&
        (catalogArrayType(
          column.typeName,
          column.typeOid,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ) ??
          catalogBaseScalarType(column.typeName, column.typeOid, domains, rangeTypes) ??
          catalogCompositeType(column.typeName, compositeGraph, rangeTypes) ??
          compositeDomainBaseType(domain, domains, compositeGraph, rangeTypes))
      if (type) {
        inputs.add(column.name)
        const element = type.startsWith('array:') ? arrayElementBaseType(type.slice(6)) : null
        const enumDefinition = element?.startsWith('enum:')
          ? enums.find((item) => enumType(item) === element)
          : undefined
        const collation: BoundCollation | undefined =
          type === 'pg_catalog.name' ||
          type === 'pg_catalog.text' ||
          type === 'pg_catalog."varchar"' ||
          type === 'pg_catalog.bpchar' ||
          (type.startsWith('array:') &&
            arrayElementCollation(type.slice(6) as ArrayElementType) !== undefined)
            ? {
                kind:
                  column.collationIsC === true
                    ? ('C' as const)
                    : column.collationDeterministic === true
                      ? ('deterministic' as const)
                      : ('other' as const),
                ...(column.collationIsC !== true && column.collationDeterministic === false
                  ? { nondeterministic: true as const }
                  : {}),
                identity:
                  column.collationIsC === true
                    ? 'C'
                    : column.collationIsDefault === true
                      ? 'default'
                      : (column.collationOid ?? `column:${column.name}`),
                ...(column.collationIsDefault === true ? { default: true as const } : {}),
              }
            : undefined
        return {
          type,
          value: {
            kind: 'input',
            type,
            name: column.name,
            ...columnFacts(column, type, domain, collation),
          },
          nominalDomain,
          ...(enumDefinition ? { enum: enumDefinition } : {}),
          ...(collation ? { collation } : {}),
        }
      }
    }
    const collate = fields(wrapper['CollateClause'])
    if (collate) {
      const names = strings(collate['collname'])
      const collation: BoundCollation =
        (names?.length === 1 || names?.[0] === 'pg_catalog') && names.at(-1) === 'default'
          ? { ...defaultCollation, explicit: true }
          : {
              kind:
                (names?.length === 1 || names?.[0] === 'pg_catalog') && names.at(-1) === 'C'
                  ? 'C'
                  : 'other',
              identity:
                (names?.length === 1 || names?.[0] === 'pg_catalog') && names.at(-1) === 'C'
                  ? 'C'
                  : `explicit:${JSON.stringify(names)}`,
              explicit: true,
            }
      return underCollate(bind(collate['arg']), collation)
    }
    const operator = fields(wrapper['A_Expr'])
    if (
      operator &&
      ['AEXPR_OP', 'AEXPR_DISTINCT', 'AEXPR_NOT_DISTINCT'].includes(String(operator['kind']))
    ) {
      const left = fields(fields(operator['lexpr'])?.['RowExpr'])?.['args']
      const right = fields(fields(operator['rexpr'])?.['RowExpr'])?.['args']
      if (
        left !== undefined ||
        right !== undefined ||
        (operator['kind'] === 'AEXPR_OP' &&
          fields(fields(operator['lexpr'])?.['RowExpr']) &&
          fields(fields(operator['rexpr'])?.['RowExpr']))
      ) {
        // transformAExprOp makes a row compared with a scalar subquery a ROWCOMPARE sublink.
        const subLink = fields(fields(operator['rexpr'])?.['SubLink'])
        if (
          operator['kind'] === 'AEXPR_OP' &&
          Array.isArray(left) &&
          subLink?.['subLinkType'] === 'EXPR_SUBLINK'
        )
          return bindSubLink({
            ...subLink,
            subLinkType: 'ROWCOMPARE_SUBLINK',
            testexpr: operator['lexpr'],
            operName: operator['name'],
          })
        if (
          !Array.isArray(left) ||
          !Array.isArray(right) ||
          !left.length ||
          left.length !== right.length
        )
          return unbound()
        if ([...left, ...right].some((value) => fields(value)?.['RowExpr'] !== undefined))
          return unbound()
        const names = strings(operator['name'])
        if (!names || (names.length > 1 && names[0] !== 'pg_catalog')) return unbound()
        const name = names.at(-1)!
        if (left.length === 1)
          return bind({ A_Expr: { ...operator, lexpr: left[0], rexpr: right[0] } })
        const distinct = operator['kind'] !== 'AEXPR_OP'
        if (!distinct && !['=', '<>', '<', '<=', '>', '>='].includes(name)) return unbound()
        const pairs = left.map((node, index) =>
          comparisonCandidate([bind(node), bind(right[index])], distinct ? '=' : name),
        )
        if (pairs.some((pair) => !pair)) return unbound()
        if (distinct || name === '=' || name === '<>') {
          const operands = pairs.map((pair, index): EvalExpression =>
            distinct
              ? (bind({
                  A_Expr: {
                    ...operator,
                    kind: 'AEXPR_DISTINCT',
                    lexpr: left[index],
                    rexpr: right[index],
                  },
                }).value ?? { kind: 'uncertain', type: 'pg_catalog.bool' })
              : {
                  kind: 'call',
                  call: {
                    kind: 'operator',
                    signature: pair!.signature,
                    type: 'pg_catalog.bool',
                    collation: pair!.collation?.kind,
                    ...callDefaultCollation(pair!.signature, pair!.collation),
                  },
                  operands: pair!.operands,
                  strictNull: true,
                },
          )
          const value: EvalExpression = {
            kind: 'boolean-logic',
            type: 'pg_catalog.bool',
            operation: !distinct && name === '=' ? 'and' : 'or',
            operands,
          }
          return {
            type: 'pg_catalog.bool',
            value:
              operator['kind'] === 'AEXPR_NOT_DISTINCT'
                ? {
                    kind: 'boolean-logic',
                    type: 'pg_catalog.bool',
                    operation: 'not',
                    operands: [value],
                  }
                : value,
          }
        }
        let strategy: 1 | 2 | 4 | 5 | undefined
        const comparisons: Extract<EvalExpression, { kind: 'row-compare' }>['pairs'][number][] = []
        for (const pair of pairs) {
          const entries = builtinBtreeComparisons(pair!.signature).filter(
            (entry) => entry.strategy !== 3,
          )
          if (
            !entries.length ||
            entries.some(
              (entry) =>
                entry.comparator === null ||
                entry.comparator !== entries[0]!.comparator ||
                entry.strategy !== entries[0]!.strategy,
            )
          )
            return unbound()
          const entry = entries[0]!
          if (entry.strategy === 3 || (strategy !== undefined && strategy !== entry.strategy))
            return unbound()
          strategy = entry.strategy
          const comparator = builtinMetadata(entry.comparator!)
          if (
            comparator.kind !== 'function' ||
            comparator.result !== 'pg_catalog.int4' ||
            comparator.args.some((type, index) => type !== pair!.item.args[index])
          )
            return unbound()
          comparisons.push({
            operands: [pair!.operands[0]!, pair!.operands[1]!],
            comparison: {
              kind: 'function',
              signature: entry.comparator!,
              type: 'pg_catalog.int4',
              collation: pair!.collation?.kind,
              ...callDefaultCollation(pair!.signature, pair!.collation),
            },
          })
        }
        return strategy === undefined
          ? unbound()
          : {
              type: 'pg_catalog.bool',
              value: { kind: 'row-compare', type: 'pg_catalog.bool', strategy, pairs: comparisons },
            }
      }
    }
    if (
      operator &&
      ['AEXPR_BETWEEN', 'AEXPR_NOT_BETWEEN', 'AEXPR_BETWEEN_SYM', 'AEXPR_NOT_BETWEEN_SYM'].includes(
        String(operator['kind']),
      )
    ) {
      const bounds = fields(fields(operator['rexpr'])?.['List'])?.['items']
      if (!Array.isArray(bounds) || bounds.length !== 2 || operator['lexpr'] === undefined)
        return unbound()
      const negated = String(operator['kind']).startsWith('AEXPR_NOT_')
      const symmetric = String(operator['kind']).endsWith('_SYM')
      const compare = (name: string, bound: unknown): unknown => ({
        A_Expr: {
          kind: 'AEXPR_OP',
          name: [{ String: { sval: name } }],
          lexpr: operator['lexpr'],
          rexpr: bound,
        },
      })
      const range = (low: unknown, high: unknown): unknown => ({
        BoolExpr: {
          boolop: negated ? 'OR_EXPR' : 'AND_EXPR',
          args: [compare(negated ? '<' : '>=', low), compare(negated ? '>' : '<=', high)],
        },
      })
      const forward = range(bounds[0], bounds[1])
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'check',
          type: 'pg_catalog.bool',
          expression: lower(
            symmetric
              ? {
                  BoolExpr: {
                    boolop: negated ? 'AND_EXPR' : 'OR_EXPR',
                    args: [forward, range(bounds[1], bounds[0])],
                  },
                }
              : forward,
          ),
        },
      }
    }
    if (operator && ['AEXPR_OP_ANY', 'AEXPR_OP_ALL'].includes(String(operator['kind']))) {
      const names = strings(operator['name'])
      if (!names || (names.length > 1 && names[0] !== 'pg_catalog')) return unbound()
      const name = names.at(-1)
      if (!name) return unbound()
      const subject = bind(operator['lexpr'])
      const array = bind(operator['rexpr'])
      const inferred = boundType(subject) ?? 'pg_catalog.text'
      const sourceType =
        array.type ??
        (array.literal && !inferred.startsWith('array:')
          ? arrayType(inferred as ArrayElementType)
          : null)
      if (!isArrayLikeType(sourceType)) return unbound()
      const sourceElement = arrayLikeElementType(sourceType)!
      const baseElement = arrayElementBaseType(sourceElement) as ScalarType
      const definition = array.enum ?? subject.enum
      const value = materialize(array, sourceType, definition)
      const dummy = materialize(
        { type: null, value: null, literal: { kind: 'null', value: null } },
        baseElement,
        definition,
      )
      if (!value || !dummy) return unbound()
      const collation =
        arrayCollations([subject.collation, array.collation]) ??
        arrayElementCollation(sourceElement)
      const resolved = comparisonCandidate(
        [
          { ...subject, collation },
          { type: baseElement, value: dummy, enum: array.enum, collation },
        ],
        name,
        false,
      )
      if (!resolved || resolved.item.result !== 'pg_catalog.bool') return unbound()
      const element =
        resolved.item.args[1] === 'pg_catalog.record'
          ? (compositeProfile(baseElement) || anonymousRecordProfile(baseElement)) && baseElement
          : resolved.item.args[1] === 'pg_catalog.anyenum'
            ? resolved.enum && enumType(resolved.enum)
            : resolved.item.args[1] === 'pg_catalog.anyarray'
              ? baseElement.startsWith('array:') && baseElement
              : resolved.item.args[1] === 'pg_catalog.anymultirange'
                ? isMultirangeType(baseElement) && baseElement
                : resolved.item.args[1] === 'pg_catalog.anyrange'
                  ? isRangeType(baseElement) && baseElement
                  : catalogScalarType(resolved.item.args[1]!)
      if (!element || (element.startsWith('array:') && element !== baseElement)) return unbound()
      const targetElement = element === baseElement ? sourceElement : (element as ArrayElementType)
      const operand =
        element === baseElement
          ? value
          : coerceBound(
              { ...array, type: sourceType, value },
              arrayType(targetElement),
              operator['rexpr'],
              definition,
            )
      if (!operand) return unbound()
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'array-quantifier',
          type: 'pg_catalog.bool',
          elementType: targetElement,
          operands: [resolved.operands[0]!, operand],
          comparison: {
            kind: 'operator',
            signature: resolved.signature,
            type: 'pg_catalog.bool',
            collation: collation?.kind,
            ...(collation?.default ? { collationDefault: true as const } : {}),
          },
          any: operator['kind'] === 'AEXPR_OP_ANY',
        },
      }
    }
    if (operator && operator['kind'] === 'AEXPR_IN') {
      const names = strings(operator['name'])
      if (!names || (names.length > 1 && names[0] !== 'pg_catalog')) return unbound()
      const name = names.at(-1)
      const operation = name === '=' ? 'or' : name === '<>' ? 'and' : null
      if (!operation) return unbound()
      const list = fields(fields(operator['rexpr'])?.['List'])?.['items']
      if (!Array.isArray(list) || list.length === 0) return unbound()
      const server = bindInComparisons(operator, list, operation)
      if (server === null) return unbound()
      const single = bindMembership(operator, list, name!, operation)
      return single !== null && sameComparisons(single, server) ? single.bound : server.bound
    }
    if (
      operator &&
      ['AEXPR_DISTINCT', 'AEXPR_NOT_DISTINCT', 'AEXPR_NULLIF'].includes(String(operator['kind']))
    ) {
      const nodes = [operator['lexpr'], operator['rexpr']]
      const negated = operator['kind'] === 'AEXPR_NOT_DISTINCT'
      const nullIndex = nodes.findIndex(
        (node) => fields(fields(node)?.['A_Const'])?.['isnull'] === true,
      )
      if (nullIndex !== -1 && operator['kind'] !== 'AEXPR_NULLIF') {
        const operand = bind(nodes[1 - nullIndex])
        if (
          operand.type &&
          operand.value &&
          (compositeProfile(operand.type) || operand.unknownField)
        )
          return {
            type: 'pg_catalog.bool',
            value: {
              kind: 'null-test',
              type: 'pg_catalog.bool',
              negated: !negated,
              datum: true,
              operand: operand.value,
            },
          }
        return bind({
          NullTest: {
            arg: nodes[1 - nullIndex],
            nulltesttype: negated ? 'IS_NULL' : 'IS_NOT_NULL',
          },
        })
      }
      const resolved = comparisonCandidate(nodes.map((node) => bind(node)))
      if (!resolved || resolved.item.result !== 'pg_catalog.bool' || resolved.operands.length !== 2)
        return unbound()
      const comparison = {
        kind: 'operator' as const,
        signature: resolved.signature,
        type: 'pg_catalog.bool' as const,
        collation: resolved.collation?.kind,
        ...callDefaultCollation(resolved.signature, resolved.collation),
      }
      if (operator['kind'] === 'AEXPR_NULLIF') {
        const type =
          resolved.item.args[0] === 'pg_catalog.anyenum'
            ? resolved.enum && enumType(resolved.enum)
            : [
                  'pg_catalog.anyarray',
                  'pg_catalog.anyrange',
                  'pg_catalog.anymultirange',
                  'pg_catalog.record',
                ].includes(resolved.item.args[0]!)
              ? resolved.operands[0]!.kind === 'certain'
                ? resolved.operands[0]!.expression.type
                : resolved.operands[0]!.kind === 'call'
                  ? resolved.operands[0]!.call.type
                  : 'type' in resolved.operands[0]!
                    ? resolved.operands[0]!.type
                    : null
              : catalogScalarType(resolved.item.args[0]!)
        if (!type) return unbound()
        const resultType = type as ScalarType
        return {
          type: resultType,
          enum: resolved.enum,
          collation: resolved.collation,
          value: {
            kind: 'nullif',
            type: resultType,
            operands: [resolved.operands[0]!, resolved.operands[1]!],
            comparison,
          },
        }
      }
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'distinct',
          type: 'pg_catalog.bool',
          negated,
          operands: [resolved.operands[0]!, resolved.operands[1]!],
          comparison,
        },
      }
    }
    if (operator && ['AEXPR_OP', 'AEXPR_LIKE', 'AEXPR_ILIKE'].includes(String(operator['kind']))) {
      const names = strings(operator['name'])
      if (names && names.length > 1 && names[0] !== 'pg_catalog') return unbound()
      const name = names?.at(-1)
      if (!name || operator['rexpr'] === undefined) return unbound()
      if (operator['lexpr'] === undefined) return bindCall('operator', name, [operator['rexpr']])
      return bindCall('operator', name, [operator['lexpr'], operator['rexpr']])
    }
    const call = fields(wrapper['FuncCall'])
    if (call) {
      const names = strings(call['funcname'])
      const args0 = call['args'],
        selected = rowFieldBindings?.get(call)
      // A call of a function that reads a name of the session, which pg_catalog, searched first,
      // holds: the session decides it, as it does the SQL syntax that calls the same function.
      const sessionName =
        names !== null &&
        (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')) &&
        (!Array.isArray(args0) || args0.length === 0) &&
        !call['func_variadic'] &&
        !call['agg_order'] &&
        !call['agg_filter'] &&
        !call['agg_star'] &&
        !call['agg_distinct'] &&
        !call['over'] &&
        !call['agg_within_group']
          ? sessionNameFunctions.get(`function:${JSON.stringify(['pg_catalog', names.at(-1)])}()`)
          : undefined
      if (sessionName !== undefined)
        return (
          (sessionName === 'current_user' ? runningUserName() : null) ??
          (sessionName === 'current_schema' ? runningSchemaName() : null) ??
          unboundContext({ kind: 'session-read', operation: sessionName })
        )
      // current_schemas reads the session's search path as current_schema does, and with its
      // argument true the session's temporary schema, where it has one; a NULL constant
      // argument makes the strict call NULL while it is planned.
      if (
        names !== null &&
        (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')) &&
        names.at(-1) === 'current_schemas' &&
        Array.isArray(args0) &&
        args0.length === 1 &&
        !nullConstant(args0[0]) &&
        !call['func_variadic'] &&
        !call['agg_order'] &&
        !call['agg_filter'] &&
        !call['agg_star'] &&
        !call['agg_distinct'] &&
        !call['over'] &&
        !call['agg_within_group']
      )
        return unboundContext({ kind: 'session-read', operation: 'current_schemas' })
      if (parseRoutines && !selected && names) {
        const user = bindUserCall(call, names, parseRoutines)
        if (user) return user
      }
      if (
        selected?.kind === 'function' &&
        selected.names.length > 1 &&
        selected.names[0] !== 'pg_catalog'
      )
        return Array.isArray(args0 ?? [])
          ? (bindRangeCall(
              selected.names,
              (args0 as unknown[]) ?? [],
              call['func_variadic'] === true,
            ) ??
              // A stored call of a routine of the deployment's other than a range constructor.
              (parseRoutines ? bindUserCall(call, selected.names, parseRoutines) : null) ??
              unbound())
          : unbound()
      // An untyped constant reaches the call without a collation, so the server reports none
      // whatever its value; any other argument resolves through the overloads below.
      const untyped = Array.isArray(args0) && args0.length === 1 ? fields(args0[0]) : undefined
      const untypedCast = fields(untyped?.['TypeCast']),
        untypedCastNames = strings(fields(untypedCast?.['typeName'])?.['names'])
      const untypedConstant =
        fields(untyped?.['A_Const']) ??
        (untypedCastNames?.at(-1) === 'unknown' &&
        (untypedCastNames.length === 1 ||
          (untypedCastNames.length === 2 && untypedCastNames[0] === 'pg_catalog'))
          ? fields(fields(untypedCast!['arg'])?.['A_Const'])
          : undefined)
      if (
        (!selected ||
          (selected.kind === 'function' &&
            selected.names.at(-1) === 'pg_collation_for' &&
            (selected.names.length === 1 || selected.names[0] === 'pg_catalog'))) &&
        names &&
        names.at(-1) === 'pg_collation_for' &&
        (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')) &&
        untypedConstant &&
        (untypedConstant['isnull'] === true || fields(untypedConstant['sval'])) &&
        !call['func_variadic'] &&
        !call['agg_order'] &&
        !call['agg_filter'] &&
        !call['agg_star'] &&
        !call['agg_distinct'] &&
        !call['over'] &&
        !call['agg_within_group']
      ) {
        const signature = callables.find(
          ({ item }) => item.schema === 'pg_catalog' && isCollationMetadataCallable(item),
        )!.signature
        const operand = materialize(
          untypedConstant['isnull'] === true
            ? { type: null, value: null, literal: { kind: 'null', value: null } }
            : {
                type: null,
                value: null,
                literal: {
                  kind: 'string',
                  value: String(fields(untypedConstant['sval'])!['sval'] ?? ''),
                },
              },
          'pg_catalog.text',
        )
        if (operand)
          return {
            type: 'pg_catalog.text',
            value: {
              kind: 'call',
              call: {
                kind: 'function',
                signature,
                type: 'pg_catalog.text',
                collationAbsent: true,
              },
              operands: [operand],
            },
          }
      }
      let boundArgs: readonly Bound[] | undefined
      if (selected?.kind === 'cast' && Array.isArray(args0) && args0.length === 1) {
        if (
          call['func_variadic'] ||
          call['agg_order'] ||
          call['agg_filter'] ||
          call['agg_star'] ||
          call['agg_distinct'] ||
          call['over'] ||
          call['agg_within_group']
        )
          return unbound()
        return bind(
          { TypeCast: { arg: args0[0], typeName: selected.typeName } },
          undefined,
          undefined,
          rowSite,
        )
      }
      if (names?.length === 1 && Array.isArray(args0) && args0.length === 1) {
        if (
          selected?.kind === 'field' &&
          ownerRowReference(args0[0]) &&
          columns.some((c) => c.name === selected.name)
        ) {
          if (
            call['func_variadic'] ||
            call['agg_order'] ||
            call['agg_filter'] ||
            call['agg_star'] ||
            call['agg_distinct'] ||
            call['over'] ||
            call['agg_within_group']
          )
            return unbound()
          return bind({ ColumnRef: { fields: [{ String: { sval: selected.name } }] } })
        }
        const parent = bind(args0[0])
        boundArgs = [parent]
        if (compositeProfile(parent.type ?? '') || anonymousRecordProfile(parent.type ?? '')) {
          if (selected?.kind === 'field') {
            if (
              call['func_variadic'] ||
              call['agg_order'] ||
              call['agg_filter'] ||
              call['agg_star'] ||
              call['agg_distinct'] ||
              call['over'] ||
              call['agg_within_group'] ||
              fields(fields(args0[0])?.['NamedArgExpr'])
            )
              return unbound()
            return projectField(parent, selected.name, args0[0])
          }
          if (selected?.kind === 'function') {
            if (selected.names.length > 1 && selected.names[0] !== 'pg_catalog') return unbound()
          } else if (
            literalOrigin === 'source' &&
            (rowFieldBindings || hasField(parent, names[0]!))
          )
            return unbound()
        }
      }
      if (names?.length === 2 && Array.isArray(call['args'] ?? [])) {
        const captured = bindRangeCall(
          names,
          (call['args'] ?? []) as unknown[],
          call['func_variadic'] === true,
        )
        if (captured) return captured
      }
      if (names && names.length > 1 && names[0] !== 'pg_catalog') return unbound()
      const name = names?.at(-1)
      const args = call['args'] ?? []
      if (name && Array.isArray(args))
        return bindCall('function', name, args, call['func_variadic'] === true, boundArgs)
    }
    const nullTest = fields(wrapper['NullTest'])
    if (nullTest) {
      if (nullTest['nulltesttype'] !== 'IS_NULL' && nullTest['nulltesttype'] !== 'IS_NOT_NULL')
        return unbound()
      const names = strings(fields(fields(nullTest['arg'])?.['ColumnRef'])?.['fields'])
      const column = names?.length === 1 ? columns.find((item) => item.name === names[0]) : null
      if (
        column?.isRowType === false &&
        !catalogCompositeType(column.typeName, compositeGraph, rangeTypes) &&
        !catalogBaseScalarType(column.typeName, column.typeOid, domains, rangeTypes) &&
        !catalogArrayType(
          column.typeName,
          column.typeOid,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        )
      ) {
        inputs.add(column.name)
        const definition = enums.find((item) => item.oid === column.typeOid)
        return {
          type: 'pg_catalog.bool',
          value: {
            kind: 'input-null-test',
            type: 'pg_catalog.bool',
            name: column.name,
            negated: nullTest['nulltesttype'] === 'IS_NOT_NULL',
            ...(definition ? { enum: definition } : {}),
          },
        }
      }
      const operand = bind(nullTest['arg'])
      const value = operand.value ?? materialize(operand, boundType(operand) ?? 'pg_catalog.text')
      if (!value) return unbound()
      return {
        type: 'pg_catalog.bool',
        value: {
          kind: 'null-test',
          type: 'pg_catalog.bool',
          negated: nullTest['nulltesttype'] === 'IS_NOT_NULL',
          ...(nullTest['__pgsid_datum'] === true ? { datum: true as const } : {}),
          operand: value,
        },
      }
    }
    return unbound()
  }
  const bindRangeCall = (
    names: readonly string[],
    nodes: readonly unknown[],
    explicitVariadic: boolean,
  ): Bound | null => {
    const candidates = new Map<string, RangeCallInfo>()
    for (const profile of catalogRangeDefinitions(rangeTypes))
      for (const callable of profile.callables ?? [])
        if (callable.schema === names[0] && callable.name === names[1])
          candidates.set(JSON.stringify([callable.schema, callable.name, callable.args]), callable)
    const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
    const sqlName = names.map(quote).join('.')
    const castType = catalogBaseScalarType(sqlName, undefined, domains, rangeTypes)
    if (!candidates.size && !isRangeType(castType) && !isMultirangeType(castType)) return null
    if (!rangeTypes.some((p) => p.callables !== undefined)) return unbound()
    const actualNodes = nodes.map((node) => fields(fields(node)?.['NamedArgExpr'])?.['arg'] ?? node)
    const args = actualNodes.map((node) => bind(node))
    if (args.some((arg) => !arg.value && !arg.literal)) return unbound()
    const rawType = (type: string): string => {
      const domain = domainElementDefinition(type)
      if (domain) return [domain.schema, domain.name].map(quote).join('.')
      const composite = compositeProfile(type)
      if (composite) return composite.identity
      if (type.startsWith('array:')) return 'array:' + rawType(type.slice(6))
      const range = rangeTypeProfile(type),
        multi = multirangeTypeProfile(type)
      if (range) return range.identity
      if (multi) return multi.multirange
      if (type.startsWith('enum:'))
        return (JSON.parse(type.slice(5)) as string[]).map(quote).join('.')
      return type
    }
    const castBase = castType ? rawType(castType) : null
    const selection = resolveRangeCall(
      [...candidates.values()],
      args.map((arg, i) => {
        const type = boundType(arg),
          nominal = nominalScalarType(arg)
        const named = fields(fields(nodes[i])?.['NamedArgExpr'])?.['name']
        return {
          type: nominal ? rawType(nominal) : type ? rawType(type) : null,
          base: type ? rawType(type) : null,
          ...(typeof named === 'string' ? { name: named } : {}),
        }
      }),
      explicitVariadic,
      castBase && (isRangeType(castType) || isMultirangeType(castType))
        ? { type: sqlName, base: castBase }
        : null,
      rangeTypes.find((p) => p.callResolution)?.callResolution,
    )
    if (selection.kind === 'cast')
      return bind({
        TypeCast: {
          arg: actualNodes[0],
          typeName: { names: names.map((sval) => ({ String: { sval } })) },
        },
      })
    if (selection.kind !== 'call') return unbound()
    const callable = selection.callable,
      profile = catalogRangeDefinitions(rangeTypes).find(
        (p) => p.identity === callable.result || p.multirange === callable.result,
      )
    const type = catalogBaseScalarType(callable.result, undefined, domains, rangeTypes)
    // Recording the obstacle only on failure keeps a bound call from marking its check.
    const unavailable = (): Bound => unbound()
    const implementation = profile ? rangeConstructorImplementation(profile, callable) : null
    if (!implementation || !type || (!isRangeType(type) && !isMultirangeType(type)))
      return unavailable()
    if (
      implementation === 'multirange_constructor2' &&
      !selection.expanded &&
      selection.order[0]! >= 0
    ) {
      const array = args[selection.order[0]!]!.value,
        profile = multirangeTypeProfile(type)
      if (
        array?.kind === 'array-constructor' &&
        !array.multidimensional &&
        (array.dimensions?.length ?? 1) <= 1 &&
        array.elementType === profile?.rangeType
      )
        return {
          type,
          value: {
            kind: 'captured-range-call',
            type,
            callable,
            operands: array.operands,
            expanded: true,
          },
        }
    }
    const operands = selection.order.map((index, position) => {
      const target = selection.targets[position]!
      const domain = domains.find(
        (d) =>
          rangeCallTypeKey([d.schema, d.name].map(quote).join('.')) === rangeCallTypeKey(target),
      )
      const enumDefinition = catalogEnumDefinition(target, enums, domain?.oid, domains)
      const carrier =
        (enumDefinition ? enumType(enumDefinition) : null) ??
        catalogCompositeType(target, compositeGraph, rangeTypes) ??
        compositeDomainBaseType(domain, domains, compositeGraph, rangeTypes) ??
        catalogArrayType(
          target,
          domain?.oid,
          domains,
          enums,
          rangeTypes,
          undefined,
          compositeGraph,
        ) ??
        catalogBaseScalarType(target, domain?.oid, domains, rangeTypes)
      const scalar =
        domain && carrier
          ? domainElementType(domain, carrier as Exclude<ScalarType, `domain:${string}`>)
          : carrier
      if (!scalar) return null
      if (index >= 0)
        return coerceBound(
          args[index]!,
          scalar,
          actualNodes[index],
          enumDefinition ?? args[index]!.enum,
        )
      const unavailableDefault: EvalExpression = {
        kind: 'uncertain',
        type: arrayElementBaseType(scalar),
        preparation: 'constant',
      }
      const expression = callable.defaultExprs?.[position]
      const identity = JSON.stringify([
        'function-default',
        callable.schema,
        callable.name,
        callable.args,
        position,
      ])
      if (typeof expression !== 'string' || !expression || domainStack.has(identity))
        return unavailableDefault
      // A default the deployment's catalog gives that the parser rejects is no default it holds.
      const parsed = parseIfSql(`SELECT (${expression})`)
      if (parsed === null) return unavailableDefault
      const select = fields(fields(parsed.stmts?.[0]?.stmt)?.['SelectStmt'])
      const targets = select?.['targetList']
      const node =
        Array.isArray(targets) && targets.length === 1
          ? fields(fields(targets[0])?.['ResTarget'])?.['val']
          : undefined
      // PostgreSQL refuses a subquery in a default, so one there is no default it holds.
      if (parsed.stmts?.length !== 1 || !node || containsColumn(node) || containsSubLink(node))
        return unavailableDefault
      restoreStoredArrayConstants(
        node,
        expression,
        callable.defaultArrayConstants?.[position] ?? undefined,
      )
      restoreStoredTsvectorConstants(
        node,
        expression,
        callable.defaultTsvectorConstants?.[position] ?? undefined,
      )
      restoreStoredTsqueryConstants(
        node,
        expression,
        callable.defaultTsqueryConstants?.[position] ?? undefined,
      )
      const rowContext = callable.defaultRowCoercionContexts?.[position] ?? undefined
      if (rowContext && (!rowContext.complete || rowContext.definition !== expression))
        return unavailableDefault
      const scalarBindings = rowContext
        ? new Map(
            [...alignStoredRowScalars(node, rowContext)].map(([node, expression]) => [
              node,
              { kind: 'scalar' as const, expression },
            ]),
          )
        : undefined
      const converted = bindCatalogCheck(
        [],
        {
          NullTest: {
            nulltesttype: 'IS_NOT_NULL',
            arg: {
              TypeCast: { arg: node, typeName: elementTypeName(scalar as ArrayElementType) },
            },
          },
        },
        [],
        enums,
        domains,
        [],
        'stored',
        new Set([...domainStack, identity]),
        undefined,
        undefined,
        undefined,
        rangeTypes,
        compositeGraph,
        undefined,
        scalarBindings,
        rowContext,
        rowContext ? alignStoredRowCoercions(node, rowContext, compositeGraph) : undefined,
        undefined,
        undefined,
        rowContext ? alignStoredRowConstructors(node, rowContext) : undefined,
      )
      if (
        converted.inputs.length === 0 &&
        converted.expression.kind === 'eval-scalar' &&
        converted.expression.expression.kind === 'null-test'
      )
        return converted.expression.expression.operand
      // A default that needs database context, such as a session or deployment function,
      // keeps that reason.
      return converted.expression.kind === 'uncertain' && converted.expression.reason === 'context'
        ? { ...unavailableDefault, reason: 'context' }
        : unavailableDefault
    })
    if (!operands.every((operand): operand is EvalExpression => operand !== null))
      return unavailable()
    return {
      type,
      value: {
        kind: 'captured-range-call',
        type,
        callable,
        operands,
        expanded: selection.expanded,
      },
    }
  }
  // A call of a routine the deployment defines, which only parse facts record: positional
  // arguments of the routine's parameter types, or untyped literals that take them.
  const bindUserCall = (
    call: Fields,
    names: readonly string[],
    resolve: RoutineResolver,
  ): Bound | null => {
    if (
      [
        'func_variadic',
        'agg_order',
        'agg_filter',
        'agg_star',
        'agg_distinct',
        'over',
        'agg_within_group',
      ].some((key) => call[key] !== undefined && call[key] !== false)
    )
      return null
    const nodes = call['args'] ?? []
    if (!Array.isArray(nodes) || nodes.some((node) => fields(node)?.['NamedArgExpr'])) return null
    const args = nodes.map((node) => bind(node))
    if (args.some((arg) => !arg.value && !arg.literal)) return null
    // A column of a domain is a value of the domain, though the bound tree reads its base type:
    // a parameter of the domain takes it as it is, and one of its base type as that.
    const nominal = (arg: Bound): string | null =>
      arg.value?.kind === 'input' && arg.value.nominalType !== undefined
        ? arg.value.nominalType
        : arg.type
    const routine =
      resolve(
        names,
        args.map((arg) => (arg.value ? nominal(arg) : null)),
      ) ??
      resolve(
        names,
        args.map((arg) => (arg.value ? arg.type : null)),
      )
    if (routine === null) return null
    const operands: EvalExpression[] = []
    const collations: (BoundCollation | undefined)[] = []
    for (const [index, arg] of args.entries()) {
      const type = routine.args[index]!
      const value =
        arg.value && (arg.type === type || nominal(arg) === type)
          ? arg.value
          : materialize(arg, type)
      if (!value) return null
      operands.push(value)
      collations.push(
        arg.value ? arg.collation : typeCollatable(type) === true ? defaultCollation : undefined,
      )
    }
    const combined = combineCollations(collations)
    return {
      type: routine.result,
      value: {
        kind: 'call',
        call: { kind: 'function', signature: routine.identity, type: routine.result },
        operands,
        ...callFacts(routine.result, combined),
      },
      ...(typeCollatable(routine.result) === true
        ? { collation: combined ?? defaultCollation }
        : {}),
    }
  }
  const bindCall = (
    kind: 'operator' | 'function',
    name: string,
    nodes: readonly unknown[],
    explicitVariadic = false,
    boundArgs?: readonly Bound[],
  ): Bound => {
    let args = boundArgs ? [...boundArgs] : nodes.map((node) => bind(node))
    if (
      args.some((arg) => arg.unknownField) &&
      !(
        kind === 'function' &&
        [
          'json_build_array',
          'jsonb_build_array',
          'json_build_object',
          'jsonb_build_object',
        ].includes(name)
      )
    )
      return unbound()
    const enumArgument = args.find((arg) => arg.enum)
    if (enumArgument?.type)
      args = args.map((arg, index) =>
        arg.value || arg.literal ? arg : bind(nodes[index], enumArgument.type!),
      )
    if (args.some((arg) => !arg.value && !arg.literal)) return unbound()
    args = args.map((arg) =>
      arg.type?.startsWith('array:enum:') ? { ...arg, enum: resultEnum(arg.type, [arg]) } : arg,
    )
    // Text beside a value with no implicit cast to text resolves to textanycat or anytextcat, whose
    // inlined body casts that value with the catalog's text cast before concatenating.
    if (kind === 'operator' && name === '||' && nodes.length === 2 && args.length === 2) {
      const textual = (arg: Bound) =>
        arg.literal?.kind === 'string' ||
        arg.literal?.kind === 'null' ||
        arg.type === 'pg_catalog.text' ||
        (arg.type !== null && builtinCast(arg.type, 'pg_catalog.text')?.context === 'i')
      const scalar = (arg: Bound) =>
        arg.literal === undefined &&
        arg.type !== null &&
        !textual(arg) &&
        !isArrayLikeType(arg.type) &&
        catalogScalarType(arg.type) === arg.type
      const other =
        textual(args[0]!) && scalar(args[1]!) ? 1 : textual(args[1]!) && scalar(args[0]!) ? 0 : -1
      if (other >= 0) {
        const cast = {
          TypeCast: {
            arg: nodes[other],
            typeName: {
              names: [{ String: { sval: 'pg_catalog' } }, { String: { sval: 'text' } }],
            },
          },
        }
        return bindCall(kind, name, other === 1 ? [nodes[0], cast] : [cast, nodes[1]])
      }
    }
    const typeName =
      kind === 'function' &&
      nodes.length === 1 &&
      !explicitVariadic &&
      !fields(fields(nodes[0])?.['NamedArgExpr'])
        ? typeNameCall(name, args[0]!)
        : null
    if (typeName === 'coercion')
      return bind({
        TypeCast: {
          arg: nodes[0],
          typeName: { names: [{ String: { sval: 'pg_catalog' } }, { String: { sval: name } }] },
        },
      })
    // A call func_get_detail takes for a function's is none of the casts below.
    const aliasType = typeName === 'call' ? null : catalogScalarType(name)
    if (
      kind === 'function' &&
      nodes.length === 1 &&
      (aliasType === 'pg_catalog."numeric"' ||
        aliasType === 'pg_catalog.refcursor' ||
        aliasType === 'pg_catalog."json"' ||
        aliasType === 'pg_catalog.jsonb' ||
        aliasType === 'pg_catalog.jsonpath' ||
        aliasType === 'pg_catalog.xml' ||
        isRangeType(aliasType) ||
        (isMultirangeType(aliasType) &&
          !explicitVariadic &&
          (args[0]?.literal !== undefined ||
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(args[0]?.type ?? ''))) ||
        isSnapshotType(aliasType) ||
        ((args[0]?.type === 'pg_catalog."numeric"' ||
          args[0]?.type === 'pg_catalog.refcursor' ||
          args[0]?.type === 'pg_catalog."json"' ||
          args[0]?.type === 'pg_catalog.jsonb' ||
          args[0]?.type === 'pg_catalog.jsonpath' ||
          args[0]?.type === 'pg_catalog.xml' ||
          isSnapshotType(args[0]?.type) ||
          isRangeType(args[0]?.type) ||
          isMultirangeType(args[0]?.type)) &&
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(aliasType ?? '')))
    )
      return bind({
        TypeCast: {
          arg: nodes[0],
          typeName: {
            names: [
              { String: { sval: 'pg_catalog' } },
              { String: { sval: aliasType!.slice('pg_catalog.'.length).replaceAll('"', '') } },
            ],
          },
        },
      })
    if (kind === 'function' && isOidAliasType(aliasType) && nodes.length === 1)
      return bind({
        TypeCast: {
          arg: nodes[0],
          typeName: {
            names: [
              { String: { sval: 'pg_catalog' } },
              { String: { sval: aliasType.slice('pg_catalog.'.length) } },
            ],
          },
        },
      })
    if (
      kind === 'function' &&
      typeName !== 'call' &&
      (name === 'macaddr' ||
        name === 'macaddr8' ||
        name === 'uuid' ||
        name === 'point' ||
        name === 'line' ||
        name === 'lseg' ||
        name === 'money' ||
        name === 'tsvector' ||
        name === 'tsquery' ||
        name === 'aclitem' ||
        name === 'xid' ||
        name === 'cid' ||
        name === 'pg_lsn' ||
        name === 'tid' ||
        name === 'xid8' ||
        name === 'pg_snapshot' ||
        name === 'txid_snapshot' ||
        name === 'oid' ||
        name === 'path' ||
        name === 'circle' ||
        name === 'box') &&
      args.length === 1 &&
      args[0]!.literal &&
      (name !== 'pg_lsn' || args[0]!.literal.kind === 'string' || args[0]!.literal.kind === 'null')
    ) {
      const type = ('pg_catalog.' + name) as
        | 'pg_catalog.macaddr'
        | 'pg_catalog.macaddr8'
        | 'pg_catalog.uuid'
        | 'pg_catalog.point'
        | 'pg_catalog.line'
        | 'pg_catalog.lseg'
        | 'pg_catalog.money'
        | 'pg_catalog.tsvector'
        | 'pg_catalog.tsquery'
        | 'pg_catalog.aclitem'
        | 'pg_catalog.xid'
        | 'pg_catalog.cid'
        | 'pg_catalog.pg_lsn'
        | 'pg_catalog.tid'
        | 'pg_catalog.xid8'
        | 'pg_catalog.pg_snapshot'
        | 'pg_catalog.txid_snapshot'
        | 'pg_catalog.oid'
        | 'pg_catalog.polygon'
        | 'pg_catalog.path'
        | 'pg_catalog.circle'
        | 'pg_catalog.box'
      const value = materialize(args[0]!, type)
      return value ? { type, value } : unbound()
    }
    if (
      kind === 'function' &&
      name === 'text' &&
      args.length === 1 &&
      (isMacType(args[0]!.type) ||
        args[0]!.type === 'pg_catalog.uuid' ||
        args[0]!.type === 'pg_catalog."bit"' ||
        args[0]!.type === 'pg_catalog.varbit') &&
      args[0]!.value
    )
      return {
        type: 'pg_catalog.text',
        collation: defaultCollation,
        value: {
          kind:
            args[0]!.type === 'pg_catalog.uuid'
              ? 'uuid-to-text'
              : isMacType(args[0]!.type)
                ? 'mac-to-text'
                : 'bit-to-text',
          type: 'pg_catalog.text',
          operand: args[0]!.value,
        },
      }
    const resolved = candidate(
      kind,
      name,
      args,
      bind,
      explicitVariadic,
      (arg, target, definition) => coerceBound(arg, target, nodes[args.indexOf(arg)], definition),
    )
    if (!resolved) {
      if (
        kind === 'function' &&
        typeName !== 'call' &&
        [
          'inet',
          'cidr',
          'macaddr',
          'macaddr8',
          'uuid',
          'point',
          'line',
          'lseg',
          'money',
          'tsvector',
          'tsquery',
          'aclitem',
          'xid',
          'cid',
          'pg_lsn',
          'tid',
          'xid8',
          'pg_snapshot',
          'txid_snapshot',
          'oid',
          'polygon',
          'path',
          'circle',
          'box',
          'bit',
          'varbit',
          'bytea',
        ].includes(name) &&
        args.length === 1
      ) {
        const type = (name === 'bit' ? 'pg_catalog."bit"' : 'pg_catalog.' + name) as
          | 'pg_catalog.inet'
          | 'pg_catalog.cidr'
          | 'pg_catalog.macaddr'
          | 'pg_catalog.macaddr8'
          | 'pg_catalog.uuid'
          | 'pg_catalog.point'
          | 'pg_catalog.line'
          | 'pg_catalog.lseg'
          | 'pg_catalog.money'
          | 'pg_catalog.tsvector'
          | 'pg_catalog.tsquery'
          | 'pg_catalog.aclitem'
          | 'pg_catalog.xid'
          | 'pg_catalog.cid'
          | 'pg_catalog.pg_lsn'
          | 'pg_catalog.tid'
          | 'pg_catalog.xid8'
          | 'pg_catalog.pg_snapshot'
          | 'pg_catalog.txid_snapshot'
          | 'pg_catalog.oid'
          | 'pg_catalog.polygon'
          | 'pg_catalog.path'
          | 'pg_catalog.circle'
          | 'pg_catalog.box'
          | 'pg_catalog.bytea'
          | 'pg_catalog."bit"'
          | 'pg_catalog.varbit'
        const operand = args[0]!
        if (
          operand.type === 'pg_catalog.text' ||
          operand.type === 'pg_catalog."varchar"' ||
          ((type === 'pg_catalog.bytea' ||
            type === 'pg_catalog.tsvector' ||
            type === 'pg_catalog.tsquery' ||
            type === 'pg_catalog.aclitem' ||
            isSnapshotType(type)) &&
            operand.type === 'pg_catalog.bpchar')
        ) {
          const text =
            operand.type === 'pg_catalog.bpchar'
              ? operand.value
              : materialize(operand, 'pg_catalog.text')
          if (isSnapshotType(type))
            return text
              ? {
                  type,
                  value: {
                    kind: 'text-to-snapshot',
                    type,
                    operand: ioInput(operand, text),
                    ...ioFacts(operand),
                  },
                }
              : unbound()
          return text
            ? type === 'pg_catalog.bytea'
              ? {
                  type,
                  value: {
                    kind: 'text-to-bytea',
                    type,
                    operand: ioInput(operand, text),
                    ...ioFacts(operand),
                  },
                }
              : type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit'
                ? {
                    type,
                    value: {
                      kind: 'text-to-bit',
                      type,
                      operand: ioInput(operand, text),
                      ...ioFacts(operand),
                    },
                  }
                : type === 'pg_catalog.tsquery'
                  ? {
                      type,
                      value: {
                        kind: 'text-to-tsquery',
                        type,
                        operand: ioInput(operand, text),
                        ...ioFacts(operand),
                      },
                    }
                  : type === 'pg_catalog.tsvector'
                    ? {
                        type,
                        value: {
                          kind: 'text-to-tsvector',
                          type,
                          operand: ioInput(operand, text),
                          ...ioFacts(operand),
                        },
                      }
                    : type === 'pg_catalog.aclitem'
                      ? {
                          type,
                          value: {
                            kind: 'text-to-aclitem',
                            type,
                            operand: ioInput(operand, text),
                            ...ioFacts(operand),
                          },
                        }
                      : type === 'pg_catalog.money'
                        ? {
                            type,
                            value: {
                              kind: 'text-to-money',
                              type,
                              operand: ioInput(operand, text),
                              ...ioFacts(operand),
                            },
                          }
                        : type === 'pg_catalog.xid'
                          ? {
                              type,
                              value: {
                                kind: 'text-to-xid',
                                type,
                                operand: ioInput(operand, text),
                                ...ioFacts(operand),
                              },
                            }
                          : type === 'pg_catalog.cid'
                            ? {
                                type,
                                value: {
                                  kind: 'text-to-cid',
                                  type,
                                  operand: ioInput(operand, text),
                                  ...ioFacts(operand),
                                },
                              }
                            : type === 'pg_catalog.pg_lsn'
                              ? {
                                  type,
                                  value: {
                                    kind: 'text-to-pg_lsn',
                                    type,
                                    operand: ioInput(operand, text),
                                    ...ioFacts(operand),
                                  },
                                }
                              : type === 'pg_catalog.tid'
                                ? {
                                    type,
                                    value: {
                                      kind: 'text-to-tid',
                                      type,
                                      operand: ioInput(operand, text),
                                      ...ioFacts(operand),
                                    },
                                  }
                                : type === 'pg_catalog.xid8'
                                  ? {
                                      type,
                                      value: {
                                        kind: 'text-to-xid8',
                                        type,
                                        operand: ioInput(operand, text),
                                        ...ioFacts(operand),
                                      },
                                    }
                                  : type === 'pg_catalog.oid'
                                    ? {
                                        type,
                                        value: {
                                          kind: 'text-to-oid',
                                          type,
                                          operand: ioInput(operand, text),
                                          ...ioFacts(operand),
                                        },
                                      }
                                    : type === 'pg_catalog.polygon'
                                      ? {
                                          type,
                                          value: {
                                            kind: 'text-to-polygon',
                                            type,
                                            operand: ioInput(operand, text),
                                            ...ioFacts(operand),
                                          },
                                        }
                                      : type === 'pg_catalog.path'
                                        ? {
                                            type,
                                            value: {
                                              kind: 'text-to-path',
                                              type,
                                              operand: ioInput(operand, text),
                                              ...ioFacts(operand),
                                            },
                                          }
                                        : type === 'pg_catalog.circle'
                                          ? {
                                              type,
                                              value: {
                                                kind: 'text-to-circle',
                                                type,
                                                operand: ioInput(operand, text),
                                                ...ioFacts(operand),
                                              },
                                            }
                                          : type === 'pg_catalog.box'
                                            ? {
                                                type,
                                                value: {
                                                  kind: 'text-to-box',
                                                  type,
                                                  operand: ioInput(operand, text),
                                                  ...ioFacts(operand),
                                                },
                                              }
                                            : type === 'pg_catalog.lseg'
                                              ? {
                                                  type,
                                                  value: {
                                                    kind: 'text-to-lseg',
                                                    type,
                                                    operand: ioInput(operand, text),
                                                    ...ioFacts(operand),
                                                  },
                                                }
                                              : type === 'pg_catalog.line'
                                                ? {
                                                    type,
                                                    value: {
                                                      kind: 'text-to-line',
                                                      type,
                                                      operand: ioInput(operand, text),
                                                      ...ioFacts(operand),
                                                    },
                                                  }
                                                : type === 'pg_catalog.point'
                                                  ? {
                                                      type,
                                                      value: {
                                                        kind: 'text-to-point',
                                                        type,
                                                        operand: ioInput(operand, text),
                                                        ...ioFacts(operand),
                                                      },
                                                    }
                                                  : type === 'pg_catalog.uuid'
                                                    ? {
                                                        type,
                                                        value: {
                                                          kind: 'text-to-uuid',
                                                          type,
                                                          operand: ioInput(operand, text),
                                                          ...ioFacts(operand),
                                                        },
                                                      }
                                                    : type === 'pg_catalog.macaddr' ||
                                                        type === 'pg_catalog.macaddr8'
                                                      ? {
                                                          type,
                                                          value: {
                                                            kind: 'text-to-mac',
                                                            type,
                                                            operand: ioInput(operand, text),
                                                            ...ioFacts(operand),
                                                          },
                                                        }
                                                      : {
                                                          type,
                                                          value: {
                                                            kind: 'text-to-network',
                                                            type,
                                                            operand: ioInput(operand, text),
                                                            ...ioFacts(operand),
                                                          },
                                                        }
            : unbound()
        }
        const value = materialize(operand, type)
        return value ? { type, value } : unbound()
      }
      return unbound()
    }
    const type =
      resolved.resultType ??
      (resolved.item.result === 'pg_catalog.anyenum'
        ? enumType(resolved.enum!)
        : (catalogScalarType(resolved.item.result) ?? (resolved.item.result as ScalarType)))
    const collation = resolved.collation
    const quoteArgument =
      isNullableQuote(resolved.item) && resolved.item.args[0] === 'pg_catalog.anyelement'
        ? quoteTextArgument(nodes[0], { ...args[0]!, value: resolved.operands[0]! })
        : undefined
    if (quoteArgument && !quoteArgument.value) return unbound()
    const outputEnum =
      resolved.item.schema === 'pg_catalog' && resolved.item.name === 'array_to_string'
        ? arrayOutputEnum(boundType(args[0]!) ?? '')
        : (resolved.enum ??
          (type.startsWith('enum:') ? enums.find((item) => enumType(item) === type) : undefined))
    const inputEnums =
      resolved.item.kind === 'function' &&
      resolved.item.schema === 'pg_catalog' &&
      [
        'format',
        'concat',
        'concat_ws',
        'to_json',
        'to_jsonb',
        'array_to_json',
        'json_build_array',
        'jsonb_build_array',
        'json_build_object',
        'jsonb_build_object',
      ].includes(resolved.item.name)
        ? [
            ...new Map(
              args.flatMap((arg) => {
                const definition = arrayOutputEnum(boundType(arg) ?? '')
                return definition ? [[enumType(definition), definition] as const] : []
              }),
            ).values(),
          ]
        : []
    const result: Bound = {
      type,
      ...(resolved.resultNominalDomain ? { nominalDomain: resolved.resultNominalDomain } : {}),
      ...(type.startsWith('enum:') || type.startsWith('array:enum:') ? { enum: outputEnum } : {}),
      collation: type.startsWith('array:')
        ? (collation ?? arrayElementCollation(type.slice(6) as ArrayElementType))
        : [
              'pg_catalog.name',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
            ].includes(type)
          ? (collation ?? defaultCollation)
          : undefined,
      value: {
        kind: 'call',
        call: {
          kind,
          signature: resolved.signature,
          type,
          ...(explicitVariadic &&
          resolved.item.kind === 'function' &&
          resolved.item.variadic !== null
            ? { variadic: true as const }
            : {}),
          ...(outputEnum ? { enum: outputEnum } : {}),
          ...(inputEnums.length ? { inputEnums } : {}),
          collation: collation?.kind,
          ...callDefaultCollation(resolved.signature, collation),
        },
        operands: quoteArgument ? [quoteArgument.value!] : resolved.operands,
        ...(parseFacts && quoteArgument ? { parsedOperands: [resolved.operands[0]!] } : {}),
        ...(parseFacts ? callFacts(type, collation) : {}),
      },
    }
    if (isJsonPopulateCallable(resolved.item)) return jsonPopulateDomainResult(result, args[0])
    return isGenericLiteralQuote(resolved.item)
      ? strictQuotedCall(result, { ...args[0]!, value: resolved.operands[0]! })
      : result
  }
  const deploymentFunction = (node: unknown): boolean => {
    const call = fields(fields(node)?.['FuncCall'])
    const selected = call ? rowFieldBindings?.get(call) : undefined
    if (selected?.kind === 'function')
      return selected.names.length > 1 && selected.names[0] !== 'pg_catalog'
    const names = strings(call?.['funcname'])
    if (!names || names.length > 2 || (names.length === 2 && names[0] === 'pg_catalog'))
      return false
    if (names.length === 2) return true
    const name = names.at(-1)
    return !callables.some(({ item }) => item.schema === 'pg_catalog' && item.name === name)
  }
  const runtimeOpaque = (node: unknown): boolean => {
    const wrapper = fields(node)
    return runtimeCall(fields(wrapper?.['NullTest'])?.['arg'] ?? node) !== null
  }
  // A stable or volatile pg_catalog builtin call over plain operands that resolves cleanly without
  // parse-time failure; null otherwise.
  const runtimeCall = (
    subject: unknown,
  ): {
    readonly candidates: typeof callables
    readonly chosen: (typeof callables)[number] | null
    readonly boundArgs: readonly Bound[]
    readonly types: readonly (ScalarType | null)[]
    readonly args: readonly unknown[]
  } | null => {
    const call = fields(fields(subject)?.['FuncCall'])
    const names = strings(call?.['funcname'])
    if (
      !call ||
      !names ||
      names.length > 2 ||
      (names.length === 2 && names[0] !== 'pg_catalog') ||
      call['agg_order'] ||
      call['agg_filter'] ||
      call['agg_star'] ||
      call['agg_distinct'] ||
      call['over'] ||
      call['agg_within_group']
    )
      return null
    // A call captured as a field, cast, or non-pg_catalog routine is not a builtin call.
    const selected = rowFieldBindings?.get(call)
    if (
      selected &&
      (selected.kind !== 'function' ||
        (selected.names.length > 1 && selected.names[0] !== 'pg_catalog'))
    )
      return null
    const args = call['args'] ?? []
    if (!Array.isArray(args)) return null
    const atomic = (arg: unknown): boolean => {
      const item = fields(arg)
      if (fields(item?.['A_Const']) || fields(item?.['ColumnRef'])) return true
      const cast = fields(item?.['TypeCast']),
        type = fields(cast?.['typeName'])
      const typeNames = strings(type?.['names'])
      return (
        !!cast &&
        !!fields(fields(cast['arg'])?.['A_Const']) &&
        ['pg_catalog.text', 'text', 'pg_catalog.unknown', 'unknown'].includes(
          typeNames?.join('.') ?? '',
        ) &&
        (!Array.isArray(type?.['typmods']) || type['typmods'].length === 0) &&
        (!Array.isArray(type?.['arrayBounds']) || type['arrayBounds'].length === 0)
      )
    }
    if (!args.every(atomic)) return null
    const unknownConstant = args.some((arg) => {
      const direct = fields(fields(arg)?.['A_Const'])
      if (direct) return direct['isnull'] === true || fields(direct['sval']) !== undefined
      const cast = fields(fields(arg)?.['TypeCast']),
        castNames = strings(fields(cast?.['typeName'])?.['names'])
      return (
        castNames !== null &&
        ['unknown', 'pg_catalog.unknown'].includes(castNames.join('.')) &&
        fields(fields(cast?.['arg'])?.['A_Const']) !== undefined
      )
    })
    const candidates = callables.filter(
      ({ item }) =>
        item.kind === 'function' &&
        item.schema === 'pg_catalog' &&
        item.name === names.at(-1) &&
        (item.args.length === args.length ||
          (item.numArgDefaults > 0 &&
            args.length >= item.args.length - item.numArgDefaults &&
            args.length <= item.args.length) ||
          (item.variadic !== null && args.length >= item.args.length - 1)),
    )
    if (
      candidates.length === 0 ||
      !candidates.every(
        ({ item }) =>
          item.volatility !== 'i' &&
          !settingOnlyStableNames.has(item.name) &&
          // An untyped unknown literal or NULL fails polymorphic resolution at parse time (42804).
          (!unknownConstant || item.args.every((arg) => catalogScalarType(arg) !== null)),
      )
    )
      return null
    const fixedConcrete =
      !call['func_variadic'] &&
      candidates.every(
        ({ item }) =>
          item.kind === 'function' &&
          item.variadic === null &&
          item.args.length === args.length &&
          item.args.every(
            (arg) => catalogScalarType(arg) !== null && builtinTypeResolution(arg) !== null,
          ),
      )
    if (!fixedConcrete) return { candidates, chosen: null, boundArgs: [], types: [], args }
    const priorObstacles = { ...unboundObstacles, waits: [...unboundObstacles.waits] }
    const priorInputs = new Set(inputs)
    const restore = (): null => {
      unboundObstacles = priorObstacles
      inputs.clear()
      for (const name of priorInputs) inputs.add(name)
      return null
    }
    const boundArgs = args.map((arg) => bind(arg))
    if (boundArgs.some((arg) => !arg.value && !arg.literal)) return restore()
    const types = boundArgs.map((arg) => boundType(arg))
    let matching = candidates.filter(({ item }) =>
      item.args.every((param, index) => {
        const actual = types[index] ?? null
        return actual === null || actual === param || builtinCast(actual, param)?.context === 'i'
      }),
    )
    if (matching.length === 0) return restore()
    if (matching.length > 1) {
      const exact = matching.map(({ item }) =>
        item.args.reduce((count, param, index) => count + (types[index] === param ? 1 : 0), 0),
      )
      const best = Math.max(...exact)
      matching = matching.filter((_, index) => exact[index] === best)
    }
    if (matching.length > 1) {
      const unknownPositions = types.flatMap((actual, index) => (actual === null ? [index] : []))
      if (unknownPositions.length === 0) return restore()
      const preferences = unknownPositions.map((index) => {
        const resolutions = matching.map(({ item }) => builtinTypeResolution(item.args[index]!)!)
        const categories = new Set(resolutions.map((resolution) => resolution.category))
        const category = categories.has('S')
          ? 'S'
          : categories.size === 1
            ? [...categories][0]
            : null
        const hasPreferred = resolutions.some(
          (resolution) => resolution.category === category && resolution.preferred,
        )
        return { resolutions, category, hasPreferred }
      })
      if (preferences.some(({ category }) => category === null)) return restore()
      matching = matching.filter((_, position) =>
        preferences.every(({ resolutions, category, hasPreferred }) => {
          const resolution = resolutions[position]!
          return resolution.category === category && (!hasPreferred || resolution.preferred)
        }),
      )
    }
    if (matching.length !== 1) return restore()
    const chosen = matching[0]!
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!
      const param = chosen.item.args[index]!
      const constant =
        fields(fields(arg)?.['A_Const']) ??
        fields(fields(fields(fields(arg)?.['TypeCast'])?.['arg'])?.['A_Const'])
      if (constant && constant['isnull'] !== true) {
        const actual = types[index] ?? null
        // An untyped string constant coerced to a non-text type, or a typed constant needing a
        // cast, may fail while parsing or planning before runtime.
        if (actual === null ? param !== 'pg_catalog.text' : actual !== param) return restore()
      }
    }
    return { candidates, chosen, boundArgs, types, args }
  }
  // A call the database computes, resolving uniquely to a strict builtin over concrete parameter
  // types with the same result type across all candidates: NULL where an argument is NULL, which
  // the executor returns for a strict function without calling it (and evaluate_function folds a
  // NULL constant argument to while planning), and the database's value otherwise. Null for any
  // other call.
  const strictRuntimeCall = (node: unknown): Bound | null => {
    const resolved = runtimeCall(node)
    if (!resolved || resolved.chosen === null) return null
    const { candidates, boundArgs, args } = resolved
    const result = candidates[0]!.item.result
    if (!candidates.every(({ item }) => item.strict && item.result === result)) return null
    const type = catalogScalarType(result)
    const none = type === null ? null : literalValue({ kind: 'null', value: null }, type)
    if (type === null || none === null) return null
    const nullValue: Bound = { type, value: { kind: 'certain', expression: none } }
    const tested: EvalExpression[] = []
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!
      const bound = boundArgs[index]!
      const constant =
        fields(fields(arg)?.['A_Const']) ??
        fields(fields(fields(fields(arg)?.['TypeCast'])?.['arg'])?.['A_Const'])
      if (constant) {
        if (constant['isnull'] === true) return nullValue
        continue
      }
      if (!bound.value) return null
      tested.push(bound.value)
    }
    const unknown: EvalExpression = {
      kind: 'uncertain',
      type,
      reason: 'context',
      preparation: 'runtime',
    }
    return {
      type,
      value: tested.length
        ? {
            kind: 'case',
            type,
            branches: tested.map((operand) => ({
              when: {
                kind: 'null-test',
                type: 'pg_catalog.bool',
                negated: false,
                datum: true,
                operand,
              },
              then: nullValue.value!,
            })),
            otherwise: unknown,
          }
        : unknown,
    }
  }
  const lower = (node: unknown): EvalBoolExpression => {
    const result = lowerNode(node)
    if (capturedExpressions?.has(node))
      capturedExpressions.set(node, { expression: result, inputs: [] })
    return result
  }
  const lowerNode = (node: unknown): EvalBoolExpression => {
    const wrapper = fields(node)
    if (!wrapper) return { kind: 'uncertain' }
    if (fields(wrapper['A_Const'])?.['isnull'] === true)
      return {
        kind: 'certain',
        expression: { kind: 'boolean', type: 'pg_catalog.bool', value: null },
      }
    const booleanTest = fields(wrapper['BooleanTest'])
    if (booleanTest) {
      const forms = {
        IS_TRUE: ['true', false],
        IS_NOT_TRUE: ['true', true],
        IS_FALSE: ['false', false],
        IS_NOT_FALSE: ['false', true],
        IS_UNKNOWN: ['unknown', false],
        IS_NOT_UNKNOWN: ['unknown', true],
      } as const
      const form = forms[booleanTest['booltesttype'] as keyof typeof forms]
      if (!form || booleanTest['arg'] === undefined) return { kind: 'uncertain' }
      return {
        kind: 'eval-test',
        test: form[0],
        negated: form[1],
        operand: lower(booleanTest['arg']),
      }
    }
    const caseExpression = fields(wrapper['CaseExpr'])
    if (caseExpression) {
      if (caseExpression['arg'] !== undefined) {
        const value = bind(node, 'pg_catalog.bool')
        return value.type === 'pg_catalog.bool' && value.value
          ? { kind: 'eval-scalar', expression: value.value }
          : { kind: 'uncertain' }
      }
      const args = caseExpression['args']
      if (!Array.isArray(args) || args.length === 0) return { kind: 'uncertain' }
      const branches = args.map((item) => fields(fields(item)?.['CaseWhen']))
      if (branches.some((branch) => !branch || !branch['expr'] || !branch['result']))
        return { kind: 'uncertain' }
      return {
        kind: 'eval-case',
        branches: branches.map((branch) => ({
          when: lower(branch!['expr']),
          then: lower(branch!['result']),
        })),
        otherwise: caseExpression['defresult']
          ? lower(caseExpression['defresult'])
          : {
              kind: 'certain',
              expression: { kind: 'boolean', type: 'pg_catalog.bool', value: null },
            },
      }
    }
    const bool = fields(wrapper['BoolExpr'])
    if (bool) {
      const args = bool['args']
      if (!Array.isArray(args) || !args.length) return { kind: 'uncertain' }
      if (bool['boolop'] === 'NOT_EXPR')
        return args.length === 1
          ? { kind: 'eval-boolean-logic', operation: 'not', operands: [lower(args[0])] }
          : { kind: 'uncertain' }
      const operation =
        bool['boolop'] === 'AND_EXPR' ? 'and' : bool['boolop'] === 'OR_EXPR' ? 'or' : null
      if (!operation) return { kind: 'uncertain' }
      return args.slice(1).reduce<EvalBoolExpression>(
        (left, right) => ({
          kind: 'eval-boolean-logic',
          operation,
          operands: [left, lower(right)],
        }),
        lower(args[0]),
      )
    }
    for (const form of specialForms) {
      const result = form(node)
      if (result) {
        for (const name of result.inputs) inputs.add(name)
        return result.expression
      }
    }
    const outer = unboundObstacles
    unboundObstacles = { context: false, other: false, waits: [] }
    let value: Bound, obstacles: typeof unboundObstacles
    try {
      value = bind(node)
    } finally {
      obstacles = unboundObstacles
      unboundObstacles = {
        context: outer.context || obstacles.context,
        other: outer.other || obstacles.other,
        waits: [...outer.waits, ...obstacles.waits],
      }
    }
    if (value.type === 'pg_catalog.bool' && value.value)
      return { kind: 'eval-scalar', expression: value.value }
    // A call whose every candidate is stable or volatile is computed only when the database runs it.
    const opaque = runtimeOpaque(node)
    const provider = opaque ? null : collationProviderBinding(node)
    // A strict call needs the provider only on rows without a NULL argument.
    if (provider?.strictCallsOnly && provider.expression)
      return { kind: 'eval-scalar', expression: provider.expression }
    return {
      kind: 'uncertain',
      ...(opaque ? { preparation: 'runtime' as const } : {}),
      ...(opaque || (obstacles.context && !obstacles.other) || provider
        ? { reason: 'context' as const, ...waitsOf(obstacles) }
        : {}),
    }
  }
  // An expression that binds once collation behavior is assumed needs only the collation provider.
  const collationProviderBinding = (node: unknown) => {
    if (assumeCollationProvider) return null
    assumeCollationProvider = true
    collationAssumedBeyondStrictCalls = false
    try {
      const value = bind(node)
      return value.type === 'pg_catalog.bool' && value.value !== null
        ? { expression: value.value, strictCallsOnly: !collationAssumedBeyondStrictCalls }
        : null
    } finally {
      assumeCollationProvider = false
    }
  }
  const hasMoneyArrayElement = (type: string): boolean => {
    let base = arrayElementBaseType(type)
    while (base.startsWith('array:')) base = arrayElementBaseType(base.slice(6))
    return base === 'pg_catalog.money'
  }
  const annotate = (value: unknown): unknown => {
    if (value && typeof value === 'object' && importedExpressions.has(value)) return value
    if (Array.isArray(value)) {
      const mapped = value.map(annotate)
      return mapped.every((item, index) => item === value[index]) ? value : mapped
    }
    if (!value || typeof value !== 'object') return value
    const record = value as Record<string, unknown>
    const entries = Object.entries(record).map(([key, item]) => [key, annotate(item)] as const)
    const isJsonpath =
      (record['kind'] === 'jsonpath' && record['type'] === 'pg_catalog.jsonpath') ||
      record['kind'] === 'array-text-literal'
    if (!isJsonpath && entries.every(([key, item]) => item === record[key])) return value
    return {
      ...Object.fromEntries(entries),
      ...(isJsonpath ? { origin: literalOrigin } : {}),
      ...(record['kind'] === 'array-text-literal' &&
      typeof record['elementType'] === 'string' &&
      hasMoneyArrayElement(record['elementType'])
        ? { moneyLiterals: [...moneyUnits].map(([text, units]) => ({ text, units })) }
        : {}),
    }
  }
  const rangeConversions = new Map<string, EvalExpression | null>()
  const rangeConversion = (type: string, stored = false): EvalExpression | null => {
    const key = JSON.stringify([type, stored])
    if (rangeConversions.has(key)) return rangeConversions.get(key)!
    rangeConversions.set(key, null)
    const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
    if (!profile?.captured) return null
    const names =
      stored && profile.subtypeEnum
        ? [profile.subtypeEnum.schema, profile.subtypeEnum.name]
        : catalogTypeNames(stored ? rangeSubtypeCarrierIdentity(profile) : profile.subtype)
    if (!names) return null
    const converted = bindCatalogCheck(
      [
        {
          name: '__pgsid_range_text_bound',
          typeName: 'pg_catalog.text',
          collationIsC: true,
          isRowType: false,
        },
      ],
      {
        NullTest: {
          nulltesttype: 'IS_NOT_NULL',
          arg: {
            TypeCast: {
              arg: { ColumnRef: { fields: [{ String: { sval: '__pgsid_range_text_bound' } }] } },
              typeName: { names: names.map((sval) => ({ String: { sval } })) },
            },
          },
        },
      },
      [],
      enums,
      domains,
      moneyLiterals,
      literalOrigin,
      domainStack,
      true,
      undefined,
      stored ? '__pgsid_stored_composite_field' : undefined,
      rangeTypes,
      compositeGraph,
    ).expression
    const operand =
      converted.kind === 'eval-scalar' && converted.expression.kind === 'null-test'
        ? converted.expression.operand
        : null
    const result =
      stored && (operand?.kind === 'text-to-range' || operand?.kind === 'text-to-multirange')
        ? {
            ...operand,
            origin: 'stored' as const,
            conversion: rangeConversion(operand.type, true) ?? operand.conversion,
          }
        : stored && operand?.kind === 'text-to-money' && moneyUnits.size
          ? { ...operand, moneyLiterals: [...moneyUnits].map(([text, units]) => ({ text, units })) }
          : operand
    rangeConversions.set(key, result)
    return result
  }
  const compositeConversions = new Map<string, EvalExpression | null>()
  const compositeConversion = (type: ScalarType, stored: boolean): EvalExpression | null => {
    const key = JSON.stringify([type, stored])
    if (compositeConversions.has(key)) return compositeConversions.get(key)!
    compositeConversions.set(key, null)
    const parsed = bindCatalogCheck(
      [
        {
          name: '__pgsid_array_text_element',
          typeName: 'pg_catalog.text',
          collationIsC: true,
          isRowType: false,
        },
      ],
      {
        NullTest: {
          nulltesttype: 'IS_NOT_NULL',
          arg: {
            TypeCast: {
              arg: { ColumnRef: { fields: [{ String: { sval: '__pgsid_array_text_element' } }] } },
              typeName: elementTypeName(type),
            },
          },
        },
      },
      [],
      enums,
      domains,
      moneyLiterals,
      stored ? 'stored' : 'source',
      domainStack,
      true,
      undefined,
      stored ? '__pgsid_stored_composite_field' : undefined,
      rangeTypes,
      compositeGraph,
    ).expression
    const result =
      parsed.kind === 'eval-scalar' && parsed.expression.kind === 'null-test'
        ? parsed.expression.operand
        : null
    compositeConversions.set(key, result)
    return result
  }
  const jsonPopulateDomainResult = (result: Bound, base?: Bound): Bound => {
    if (!base?.nominalDomain) return result
    const nominal = nominalScalarType(base)
    const inputConversion = nominal ? compositeConversion(nominal, false) : null
    if (!inputConversion || result.value?.kind !== 'call') return unbound()
    return { ...result, value: { ...result.value, inputConversion } }
  }
  const attachContainerInput = (value: unknown): unknown => {
    if (value && typeof value === 'object' && importedExpressions.has(value)) return value
    if (Array.isArray(value)) {
      const items = value.map(attachContainerInput)
      return items.every((item, index) => item === value[index]) ? value : items
    }
    const record = fields(value)
    if (!record) return value
    const entries = Object.entries(record).map(
      ([key, item]) => [key, attachContainerInput(item)] as const,
    )
    const result = entries.every(([key, item]) => item === record[key])
      ? record
      : Object.fromEntries(entries)
    if (result['kind'] === 'call' && !result['inputConversion']) {
      const call = fields(result['call'])
      const operands = result['operands']
      // Null for a routine of the deployment's, which no container input reads.
      const metadata =
        typeof call?.['signature'] === 'string' ? builtinCallable(call['signature']) : null
      if (metadata !== null && isJsonPopulateCallable(metadata) && Array.isArray(operands)) {
        const operand = fields(operands[0])
        const expression =
          operand?.['kind'] === 'certain'
            ? fields(operand['expression'])
            : operand?.['kind'] === 'call'
              ? fields(operand['call'])
              : operand
        const type = expression?.['type']
        if (typeof type === 'string' && compositeProfile(arrayElementBaseType(type))) {
          const inputConversion = compositeConversion(type as ScalarType, false)
          if (inputConversion) return { ...result, inputConversion }
        }
      }
    }
    if (
      ['array-text-literal', 'text-to-array', 'array-io-coerce'].includes(String(result['kind'])) &&
      typeof result['elementType'] === 'string'
    ) {
      const element = arrayElementBaseType(result['elementType'])
      if (compositeProfile(element)) {
        const inputConversion = compositeConversion(element as ScalarType, false),
          storedInputConversion = compositeConversion(element as ScalarType, true)
        return {
          ...result,
          ...(inputConversion ? { inputConversion } : {}),
          ...(storedInputConversion ? { storedInputConversion } : {}),
        }
      }
      const profile = rangeTypeProfile(element) ?? multirangeTypeProfile(element)
      if (profile?.captured) {
        const conversion = rangeConversion(element),
          stored = rangeConversion(element, true)
        const input = (converted: EvalExpression, saved: boolean): EvalExpression => {
          const shared = {
            operand: {
              kind: 'input' as const,
              name: '__pgsid_array_text_element',
              type: 'pg_catalog.text' as const,
            },
            conversion: converted,
            ...(saved ? { origin: 'stored' as const } : {}),
          }
          return isRangeType(element)
            ? { kind: 'text-to-range', type: element, ...shared }
            : { kind: 'text-to-multirange', type: element as MultirangeType, ...shared }
        }
        return {
          ...result,
          ...(conversion ? { inputConversion: input(conversion, false) } : {}),
          ...(stored ? { storedInputConversion: input(stored, true) } : {}),
        }
      }
    }
    const literal = result['kind'] === 'certain' ? fields(result['expression']) : null
    const type =
      literal?.['kind'] === 'range' || literal?.['kind'] === 'multirange'
        ? literal['type']
        : result['kind'] === 'text-to-range' || result['kind'] === 'text-to-multirange'
          ? result['type']
          : null
    if (
      typeof type !== 'string' ||
      !(rangeTypeProfile(type) ?? multirangeTypeProfile(type))?.captured
    )
      return result
    if (literal && typeof literal['value'] === 'string') {
      const conversion = rangeConversion(type, literalOrigin === 'stored')
      return {
        kind: literal['kind'] === 'multirange' ? 'text-to-multirange' : 'text-to-range',
        type,
        literal: true,
        origin: literalOrigin,
        ...(literal['arrayStorage'] ? { arrayStorage: literal['arrayStorage'] } : {}),
        ...(literal['tsvectorStorage'] ? { tsvectorStorage: literal['tsvectorStorage'] } : {}),
        ...(literal['tsqueryStorage'] ? { tsqueryStorage: literal['tsqueryStorage'] } : {}),
        operand: {
          kind: 'certain',
          expression: { kind: 'text', type: 'pg_catalog.text', value: literal['value'] },
        },
        ...(conversion ? { conversion } : {}),
      }
    }
    if (!literal && !result['conversion']) {
      const conversion = rangeConversion(type, result['origin'] === 'stored')
      return conversion ? { ...result, conversion } : result
    }
    return result
  }
  const finish = (value: EvalBoolExpression): EvalBoolExpression => {
    const expression =
      rangeTypes.length || compositeGraph?.definitions.length
        ? (attachContainerInput(value) as EvalBoolExpression)
        : value
    return literalOrigin === 'stored' ? (annotate(expression) as EvalBoolExpression) : expression
  }
  if (result === 'value') {
    const outer = unboundObstacles
    const bound = new Set(inputs)
    unboundObstacles = { context: false, other: false, waits: [] }
    let value: Bound, obstacles: typeof unboundObstacles
    try {
      value = bind(root)
    } finally {
      obstacles = unboundObstacles
      unboundObstacles = {
        context: outer.context || obstacles.context,
        other: outer.other || obstacles.other,
        waits: [...outer.waits, ...obstacles.waits],
      }
    }
    if (value.type !== null && value.type !== 'pg_catalog.bool') {
      if (value.value)
        return {
          expression: finish({ kind: 'eval-scalar', expression: value.value }),
          inputs: [...inputs].sort(),
          type: value.type,
        }
      const opaque = runtimeOpaque(root)
      return {
        expression: {
          kind: 'uncertain',
          ...(opaque ? { preparation: 'runtime' as const } : {}),
          ...(opaque || (obstacles.context && !obstacles.other)
            ? { reason: 'context' as const, ...waitsOf(obstacles) }
            : {}),
        },
        inputs: [],
        type: value.type,
      }
    }
    // The boolean lowering binds again, so names only the scalar attempt reached are dropped.
    for (const name of [...inputs]) if (!bound.has(name)) inputs.delete(name)
    const lowered = lower(root)
    return {
      expression: finish(lowered),
      inputs: [...inputs].sort(),
      type: value.type ?? (lowered.kind === 'uncertain' ? null : 'pg_catalog.bool'),
    }
  }
  const lowered = lower(root)
  if (capturedExpressions)
    for (const [node, value] of capturedExpressions) {
      if (!value) continue
      const expression = finish(value.expression),
        names = new Set<string>()
      const visit = (value: unknown): void => {
        if (Array.isArray(value)) {
          value.forEach(visit)
          return
        }
        const object = fields(value)
        if (!object) return
        if (
          (object['kind'] === 'input' || object['kind'] === 'input-null-test') &&
          typeof object['name'] === 'string' &&
          columns.some((column) => column.name === object['name'])
        )
          names.add(object['name'])
        Object.values(object).forEach(visit)
      }
      visit(expression)
      capturedExpressions.set(node, { expression, inputs: [...names].sort() })
    }
  return { expression: finish(lowered), inputs: [...inputs].sort() }
}
