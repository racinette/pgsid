import { quotedIdentifier } from '../../catalog/type-lookup.js'
import { UnsupportedCheckRustExpression } from './check-rust-unsupported.js'
import type { RegexCharacterProfileFacts } from './check-regex-profile.js'
import { isTextFormatCallable } from '../../sql-semantics/text-format-callables.js'
import { irType } from '../../sql-semantics/expression-simplification.js'
import { routineSetting } from '../../sql-semantics/sql-function-bodies.js'
import { isJsonPopulateCallable } from '../../sql-semantics/json-populate-callables.js'
import { isIntegerSumCallable } from '../../sql-semantics/integer-sum-callables.js'
import {
  isCollationMetadataCallable,
  isTypeFormatCallable,
} from '../../sql-semantics/metadata-callables.js'
import { isLegacySimilarCallable } from '../../sql-semantics/text-similar-callables.js'
import { isTextConcatCallable } from '../../sql-semantics/text-concat-callables.js'
import { isIdentifierQuote } from '../../sql-semantics/identifier-quote.js'
import { isNullCountCallable } from '../../sql-semantics/null-count-callables.js'
import {
  isNullableQuote,
  isGenericLiteralQuote,
} from '../../sql-semantics/literal-quote-callables.js'
import { validAclitemConstantKnowledge } from '../../catalog/aclitem-constant-storage.js'
import { validJsonpathConstantStorage } from '../../catalog/jsonpath-constant-storage.js'
import { validTsqueryConstantStorage } from '../../catalog/tsquery-constant-storage.js'
import { validStoredTsvectorValue } from '../../catalog/tsvector-constant-storage.js'
import { validTemporalConstantStorage } from '../../catalog/temporal-constant-storage.js'
import { validSystemConstantStorage } from '../../catalog/system-constant-storage.js'
import { validSnapshotConstantStorage } from '../../catalog/snapshot-constant-storage.js'
import {
  isGeometryConstantType,
  validGeometryConstantStorage,
} from '../../catalog/geometry-constant-storage.js'
import { temporalLiteralNeedsZones } from './check-temporal-literals.js'
import {
  checkRustValueType as rustType,
  oidAliasGrammar,
  rustValuePrefix,
} from './check-rust-value-types.js'
import {
  isArrayBinarySend,
  isArrayStringIO,
  isCatalogVectorTypeNames,
  isJsonBuilder,
  isJsonbBuilder,
  isJsonConversion,
  isJsonpathTimezoneCallable,
  isMultirangeBinarySend,
  isRangeBinarySend,
  isRecordBinarySend,
  jsonbConversionHelper,
} from './check-callable-shapes.js'
import { identifierReadAlike, tidReadAlike } from './check-identifier-input.js'
import { isMoneyNumericConversion } from '../../sql-semantics/money-callables.js'
import {
  isTemporalContextArithmetic,
  isTemporalContextCast,
  isTemporalContextComparison,
  isTemporalLocalTimezone,
  isTemporalInstantConstructor,
  isTemporalIntervalFormatting,
  isTemporalTimestampFormatting,
  isNumberFormatting,
  isTemporalTemplateParsing,
  isTemporalInstantPeriod,
  isTemporalInstantAge,
  isTemporalCurrentAge,
  isTemporalDatePart,
  isTemporalSessionTruncation,
  isTemporalSessionExtraction,
  isTemporalExplicitZoneLookup,
} from '../../sql-semantics/temporal-casts.js'
import {
  CheckRustDiagnostics,
  bindingReason,
  codeReason,
  reasonOperand,
  requirementBinding,
  requirementValue,
  type Reason,
} from './check-rust-diagnostics.js'
import {
  Block,
  bool,
  borrow,
  cloned,
  elseWhen,
  entryFunction,
  usedNames,
  usedStatements,
  int,
  int4Minimum,
  invoke,
  isFalse,
  str,
  type Call,
  type OperandLike,
  type Value,
} from './check-rust-block.js'
import type { RustFunction, RustItem, RustStatement } from '../rust/ast.js' // espalier-debt: import_against_direction (the evaluator is Rust for every target, and its items are typed by the Rust target's tree)
import {
  isXmlOptionPredicate,
  isXmlPreparationCallable,
  isXmlXPathCallable,
} from '../../sql-semantics/xml-callables.js'
import {
  compositeProfile,
  compositeContainerProfile,
  compositeFieldType,
  compositePhysicalType,
  type CompositeProfile,
} from '../../sql-semantics/composite-profiles.js'
import { compositePlanExpression, type RangeComparisonOperand } from './check-composite-types.js'
import { recordHashLayouts, recordFieldHashSupport } from './check-record-hash.js'
import { recordComparisonLayouts, isRecordComparison } from './check-record-comparison.js'
import {
  anonymousRecordProfile,
  canRelabelAnonymousRecords,
  commonAnonymousRecordType,
} from '../../sql-semantics/anonymous-records.js'
import type { ArrayElementType, BinaryTypes, ScalarType } from '../../sql-semantics/expressions.js'
import { arrayType } from '../../sql-semantics/expressions.js'
import {
  rangeTypeProfile,
  multirangeTypeProfile,
  rangeProfileSupport,
  firstSettingRangeComparison,
  type RangeComparison,
  readsServerEncoding,
  rangeContainerKind,
  rangeNestedProfile,
  rangeTypeOutput,
  rangeTypeInput,
  rangeSubtypeIsDomain,
  rangeSubtypeOutput,
  type RangeProfile,
} from '../../sql-semantics/range-profiles.js'
import {
  nativeHashContext,
  isArrayHash,
  isRangeHash,
  isMultirangeHash,
  rangeHashSupport,
} from './check-hash-context.js'
import { characterEncodingContext } from './check-character-context.js'
import {
  floatMathLibrary,
  checkRustRuntimeParameters,
  numericMathLibrary,
  trigonometryContext,
} from './check-trigonometry-context.js'
import { jsonbTextRenderingContext, jsonScalarExtractionContext } from './check-jsonb-context.js'
import {
  rustCallCanFail,
  rustArrayCastAlwaysValid,
  rustScalarOwnCanFail,
  type ValidityContext,
  rustExpressionCanFail,
  rustExpressionValidityProbes,
  rustPartValidityProbes,
} from './check-rust-validity.js'
import {
  arrayElementDelimiter,
  rangeBoundProfiles,
  rangeArrayHashPlan,
  type RangeArrayHashPlan,
  arrayElementFamily,
  arrayElementIdentity,
  arrayElementComparison,
  arrayElementComparisonAvailable,
  arrayIdentityPlan,
  arrayRangeProfile,
  arrayMultirangeProfile,
} from './check-array-types.js'
import {
  checkRustEntryNames,
  type CheckConstraintIdentity,
  type CheckRustValueEntryNames,
} from './check-rust-names.js'
import { rangeConstructorImplementation } from '../../sql-semantics/range-callables.js'
import { callableIdentity } from '../../postgres/builtins/catalog.js'
import {
  builtinCast,
  builtinCastLengthCoercion,
  builtinMetadata,
  builtinTypeIO,
  builtinTypeIOs,
  builtinTypeComparison,
  builtinTypeResolution,
  builtinRangeType,
  builtinMultirangeType,
  isBuiltinRangeConstructor,
  builtinCallable,
  builtinCallables,
} from '../../postgres/builtins/inventory.js'
import { checkRustCallableNames } from './check-rust-source.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import type {
  EvalExpression,
  FunctionRows,
  RowSet,
  SortKey,
} from '../../sql-semantics/eval-expressions.js'
import {
  collationConflictMessage,
  isRegexArrayCallable,
  isIdentifierParseCallable,
  nondeterministicCollationMessage,
  raisesOnCollationConflict,
  raisesOnNondeterministicCollation,
  supportsTextCallableCollation,
} from '../../sql-semantics/collation.js'
import { domainMessageName } from './check-inputs.js'
import {
  regexProfiledName,
  textCallCollation,
  textCallFact,
  type KnownSettings,
  type SettingFact,
  orderFact,
  orderLocale,
} from './check-text-collation.js'
import {
  dateFormatCode,
  dateOrderCode,
  settingArguments,
  settingBinding,
  settingNames,
  settingParameter,
  type SettingArgument,
  type SettingName,
} from './check-settings.js'
import {
  constantCheckExpression,
  constantScalarExpression,
  caseBoundExpression,
  strictNullPreparation,
  nullifNullPreparation,
  type ConstantPreparation,
} from './check-rust-constants.js'
import {
  enumType,
  arrayElementBaseType,
  domainElementDefinition,
  isCatalogVectorType,
  isArrayLikeType,
  arrayLikeElementType,
  arrayPhysicalType,
  capturedEnumSend,
  capturedEnumSupport,
  catalogScalarType,
  isOidType,
  isOidAliasType,
  isSnapshotType,
  isRangeType,
  isMultirangeType,
  isBinaryTextRelabel,
  isBinaryBitRelabel,
  type EnumDefinition,
} from '../../sql-semantics/expressions.js'

type Input = {
  name: string
  type: string
  rustName: string
  rustType: string
  nullness?: true
  enum?: EnumDefinition
}

// Every runtime value enum carries `Error(SqlError)` with an owned message `String`, so it is
// `Clone` rather than `Copy` and is cloned where passed by value and used again later.
const copyRustTypes = new Set(['bool', 'i32', 'i64', 'u32', 'usize', 'f64', '&str'])
const ownedRustType = (kind: string): boolean => !copyRustTypes.has(kind)

const unquoteSqlIdent = (part: string): string =>
  part.startsWith('"') && part.endsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part

const BUILTIN_FORMAT_TYPE_BE: Record<string, string> = {
  int2: 'smallint',
  int4: 'integer',
  int8: 'bigint',
  bool: 'boolean',
  float4: 'real',
  float8: 'double precision',
  bpchar: 'character',
  varchar: 'character varying',
  time: 'time without time zone',
  timetz: 'time with time zone',
  timestamp: 'timestamp without time zone',
  timestamptz: 'timestamp with time zone',
  varbit: 'bit varying',
  bit: 'bit',
  numeric: 'numeric',
  interval: 'interval',
  char: '"char"',
}

export const formatSqlTypeBe = (type: string): string => {
  if (type.startsWith('array:')) return `${formatSqlTypeBe(type.slice(6))}[]`
  if (type.startsWith('enum:[')) {
    const [schema, name] = JSON.parse(type.slice(5)) as [string, string]
    return schema === 'public'
      ? quotedIdentifier(name)
      : `${quotedIdentifier(schema)}.${quotedIdentifier(name)}`
  }
  const range = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
  if (range && range.identity !== type) return formatSqlTypeBe(range.identity)
  if (anonymousRecordProfile(type)) return 'record'
  const composite = compositeProfile(type)
  if (composite && composite.identity !== type) return formatSqlTypeBe(composite.identity)
  if (type.startsWith('domain:')) {
    const domain = domainElementDefinition(type)
    if (domain) {
      return domain.schema === 'public'
        ? quotedIdentifier(domain.name)
        : `${quotedIdentifier(domain.schema)}.${quotedIdentifier(domain.name)}`
    }
  }
  const match = type.match(/^("(?:[^"]|"")*"|[^."]+)\.("(?:[^"]|"")*"|[^."]+)$/)
  if (match) {
    const schema = unquoteSqlIdent(match[1]!)
    const name = unquoteSqlIdent(match[2]!)
    if (schema === 'pg_catalog') {
      if (name.startsWith('_')) {
        return `${formatSqlTypeBe(`pg_catalog.${name.slice(1)}`)}[]`
      }
      return BUILTIN_FORMAT_TYPE_BE[name] ?? quotedIdentifier(name)
    }
    if (schema === 'public') return quotedIdentifier(name)
    return `${quotedIdentifier(schema)}.${quotedIdentifier(name)}`
  }
  return type
}

// The functions that write a built-in type's binary form.
const sendFunctions: ReadonlySet<string> = new Set(
  builtinTypeIOs().flatMap((io) => (io.send === null ? [] : [io.send])),
)

// The nullness test of a hoisted binding, whose type is a Rust type: a guard outcome reads as a
// bool, a value through its type's null test.
// pg_cast's function is called with the source value as it is, whatever its argument is declared
// as, so a value of the source's own carrier reaches it unconverted.
const castFunctionOver = (
  source: string,
  call: { readonly signature: string | null; readonly type: string },
  parameter: string,
): boolean =>
  call.signature !== null &&
  builtinCast(source, call.type)?.implementation === call.signature &&
  rustType(source) === rustType(parameter)

const preparedBindingNullness = (binding: { name: string; type: string }): Call =>
  invoke(
    binding.type === 'CheckOutcome'
      ? 'bool_from_check'
      : `${rustValuePrefix(binding.type)}_is_null`,
    ownedRustType(binding.type) ? cloned(binding.name) : binding.name,
  )

const rangeContextExpression = (
  profile: RangeProfile,
  comparison: RangeComparisonOperand,
  bind: (value: Value) => string,
): string => {
  const nodes = rangeBoundProfiles(profile)
  if (!nodes)
    throw new UnsupportedCheckRustExpression(
      'Range subtype dependencies need a concrete owned context',
    )
  let current = bind(invoke('empty_range_bound_context'))
  for (const node of nodes)
    current = bind(
      invoke(
        'append_range_bound_profile_with_canonical',
        current,
        str(node.typeName),
        int(node.kind),
        comparison(node.comparison),
        int(node.canonical),
        bool(node.missingComparison),
        str(node.elementType),
        int(node.child),
        str(node.enumLabels),
        int(node.enumCount),
      ),
    )
  for (const [index, node] of nodes.entries())
    for (const field of node.fields ?? [])
      current = bind(
        invoke(
          'append_range_bound_field',
          current,
          int(index),
          int(field.child),
          str(field.typeName),
          bool(field.comparisonAvailable),
        ),
      )
  return current
}

// The arguments a range helper takes after its own to know the subtype's definition: the owned
// context of a container subtype, or an enum subtype's labels.
const rangeDefinitionArguments = (
  profile: RangeProfile,
  comparison: RangeComparisonOperand,
  bind: (value: Value) => string,
): OperandLike[] =>
  rangeContainerKind(profile.elementType) !== null
    ? [cloned(rangeContextExpression(profile, comparison, bind))]
    : profile.subtypeEnum
      ? [str(profile.subtypeEnum.values.join('\0')), int(profile.subtypeEnum.values.length)]
      : []

export const isJsonbSetLax = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'jsonb_set_lax' &&
  item.args.join(',') ===
    'pg_catalog.jsonb,pg_catalog._text,pg_catalog.jsonb,pg_catalog.bool,pg_catalog.text' &&
  item.result === 'pg_catalog.jsonb' &&
  !item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet

const oidAliasFromText = (text: OperandLike, type: string, reading: OperandLike): Call => {
  const { dash, grammar } = oidAliasGrammar(type)
  return invoke('oid_alias_from_text', text, bool(dash), int(grammar), reading)
}

// The date and time types, whose input functions read the session's date order, zone and
// abbreviation table.
const isCalendarType = (type: string): boolean => builtinTypeResolution(type)?.category === 'D'

// The operand holding a setting a lowering reads.
type SettingOperand = (name: SettingName) => OperandLike

// Settings whose value is not the one the entry takes.
type SettingOperands = ReadonlyMap<SettingName, OperandLike>

const settingLiteral = (value: SettingArgument): OperandLike =>
  typeof value === 'boolean' ? bool(value) : typeof value === 'string' ? str(value) : int(value)

type SqlCall = Extract<EvalExpression, { kind: 'call' }>['call']

// The collation a call is under where what tells its order says it is, or is not, by code point.
const callCollation = (call: SqlCall, ordered: boolean): string | undefined =>
  call.kind === 'cast' ? undefined : ordered ? 'C' : call.collation

// The fact that tells the order of a record's field.
const fieldOrder = (field: { collation: string; order: string | null }): SettingFact | null =>
  orderFact({ collationDefault: field.collation === 'default', order: field.order })

// The fact about the settings that tells the order of text under a call's collation, or of the elements
// of an array under it, where the catalog does not.
const callOrder = (call: SqlCall): ReturnType<typeof orderFact> =>
  call.kind === 'cast' ? null : orderFact(call)

// The fact about the settings that decides whether the evaluator computes a call at all: null
// where it computes it under every setting, or under none.
const callSettingFact = (call: SqlCall): SettingFact | null => {
  if (call.signature === null || call.kind === 'cast') return null
  const metadata = builtinMetadata(call.signature)
  const implementation =
    metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  if (isJsonbOrdering(implementation)) return 'jsonbOrder'
  return textCallFact({ ...call, signature: call.signature })
}

// The settings a date or time input function is given: the session's date order, zone and whether
// its abbreviation table is the Default one, where they are declared. Stored text is the catalog's
// print of a constant inside a stored constant, read with none of the session's settings, as the
// value it holds was read when the DDL ran. `failureOnly` is for a caller that sees only whether
// the input fails, as a soft error, and not its SQLSTATE.
const calendarInputSettings = (setting: SettingOperand, stored: boolean, failureOnly: boolean) => ({
  order: stored ? int(0) : setting('date_order'),
  zone: stored ? str('') : setting('time_zone'),
  abbreviations: stored ? bool(false) : setting('zone_abbreviations'),
  failure: bool(failureOnly),
})

// The input function of a date or time type applied to text. The catalog's print of a constant,
// stored or not, is read as a scalar literal is: its words are not looked up as abbreviations.
const calendarTextInput = (
  type: string,
  text: OperandLike,
  setting: SettingOperand,
  stored: boolean,
  failureOnly: boolean,
): Call => {
  const prefix = rustValuePrefix(rustType(type))
  const { order, zone, abbreviations, failure } = calendarInputSettings(
    setting,
    stored,
    failureOnly,
  )
  if (stored)
    return prefix === 'time' || prefix === 'timetz'
      ? invoke(`${prefix}_from_constant_text_zone`, text, zone)
      : invoke(`${prefix}_from_constant_text_zone`, text, order, zone)
  if (prefix === 'timestamptz')
    return invoke(
      'timestamptz_from_text_context',
      text,
      zone,
      order,
      abbreviations,
      setting('identifier_limit'),
      setting('server_utf8'),
      failure,
    )
  if (prefix === 'timetz')
    return invoke('timetz_from_text_context', text, zone, order, abbreviations, failure)
  return invoke(`${prefix}_from_text_zone`, text, order, zone, abbreviations, failure)
}

// Range or multirange input of a builtin type, whose range_in calls the subtype's input function
// with the session's settings. A constant, the catalog's print of a value PostgreSQL read when the
// DDL ran, has its date and time bounds read as scalar literals are; one inside a stored constant
// takes none of the session's settings.
const rangeTextInput = (
  text: OperandLike,
  range: { identity: string; subtype: string },
  multirange: string | null,
  setting: SettingOperand,
  reading: 'input' | 'constant' | 'stored',
  failureOnly: boolean,
): Call => {
  const metadata = [
    ...(multirange === null ? [] : [str(multirange)]),
    str(range.identity),
    str(range.subtype),
    int(arrayElementFamily(range.subtype)!),
  ]
  const helper = multirange === null ? 'range_from_text' : 'multirange_from_text'
  if (!isCalendarType(range.subtype)) return invoke(helper, text, ...metadata)
  const { order, zone, abbreviations, failure } = calendarInputSettings(
    setting,
    reading === 'stored',
    failureOnly,
  )
  if (reading !== 'input')
    return invoke(
      `${multirange === null ? 'range' : 'multirange'}_from_constant_text_zone`,
      text,
      ...metadata,
      order,
      zone,
    )
  return invoke(`${helper}_zone`, text, ...metadata, order, zone, abbreviations, failure)
}

const arrayElementOutput = (
  elementType: string,
  definition: EnumDefinition | undefined,
  element: OperandLike,
  scalar: string,
  setting: SettingOperand,
): { prefix: string; conversion: Value; scalarRequired: boolean } => {
  elementType = arrayElementBaseType(elementType)
  const family = arrayElementFamily(elementType)
  if (family === null)
    throw new UnsupportedCheckRustExpression('Missing array output element carrier')
  const profile = rangeTypeProfile(elementType) ?? multirangeTypeProfile(elementType)
  const elementOutput =
    definition?.outputFunction ?? rangeTypeOutput(elementType) ?? builtinTypeIO(elementType)?.output
  if (
    profile?.captured &&
    (profile.subtypeOutput !== rangeSubtypeOutput(profile) ||
      (isMultirangeType(elementType) &&
        profile.output !== builtinTypeIO('pg_catalog.int4range')?.output))
  )
    throw new UnsupportedCheckRustExpression(
      'Array output requires selected range and subtype output implementations',
    )
  const metadata = elementOutput ? builtinCallable(elementOutput) : null
  if (
    !metadata ||
    metadata.kind !== 'function' ||
    !metadata.strict ||
    metadata.returnsSet ||
    metadata.args.length !== 1 ||
    metadata.args[0] !==
      (definition
        ? 'pg_catalog.anyenum'
        : isMultirangeType(elementType)
          ? 'pg_catalog.anymultirange'
          : isRangeType(elementType)
            ? 'pg_catalog.anyrange'
            : elementType === 'pg_catalog.refcursor' &&
                elementOutput === builtinTypeIO('pg_catalog.text')?.output
              ? 'pg_catalog.text'
              : elementType) ||
    metadata.result !== 'pg_catalog.cstring' ||
    (definition && enumType(definition) !== elementType)
  )
    // An output function outside the builtins is defined by the deployment's catalog.
    throw new UnsupportedCheckRustExpression(
      'Array output requires its element catalog identity',
      !!elementOutput && !metadata,
    )
  const prefix = rustValuePrefix(rustType(elementType))
  let conversion: Value | null = null
  if (isGeometryConstantType(elementType))
    conversion = invoke(
      `geometry_${prefix}_output_context`,
      scalar,
      setting('float_digits'),
      setting('float_digits_known'),
    )
  else if (isCatalogVectorType(elementType))
    conversion = invoke(
      'catalog_vector_to_text',
      scalar,
      bool(elementType === 'pg_catalog.oidvector'),
    )
  else if (family <= 3) conversion = invoke(`${prefix}_to_text`, scalar)
  else if (family === 6) {
    if (!definition || definition.values.some((label) => label.includes('\0')))
      throw new UnsupportedCheckRustExpression('Array enum output requires captured labels')
    conversion = invoke(
      'enum_to_text',
      scalar,
      str(definition.values.join('\0')),
      int(definition.values.length),
    )
  } else if (family === 8) conversion = scalar
  else if (family === 31)
    conversion = invoke('money_to_text_context', scalar, setting('money_locale_c'))
  else if (family === 45) conversion = invoke('xml_to_output_text', scalar)
  else if (family === 9) conversion = invoke('array_boolean_output', scalar)
  else if (family === 10) conversion = invoke('array_numeric_output', scalar)
  else if (family === 4 || family === 7)
    conversion = invoke(
      `${family === 4 ? 'timestamp' : 'date'}_output_context`,
      scalar,
      setting('date_output'),
    )
  else if (family === 23)
    conversion = invoke('interval_output_context', scalar, setting('interval_style'))
  else if (family === 5)
    conversion = invoke(
      'timestamptz_output_context',
      scalar,
      setting('date_output'),
      setting('time_zone'),
      bool(false),
    )
  else if (family === 15)
    conversion = invoke('bytea_output_context', scalar, setting('bytea_output'), bool(false))
  else if ([11, 12, 14, 16, 17, 18, 34, 35, 37, 38, 39, 40, 42, 43, 46, 47, 48].includes(family))
    conversion = invoke(`${prefix}_to_text`, scalar)
  else if (family === 13)
    conversion = invoke('network_to_text', scalar, bool(elementType === 'pg_catalog.cidr'))
  else if (family === 19 || family === 20)
    conversion = invoke(
      `setting_${prefix}_output`,
      scalar,
      setting('float_digits'),
      setting('float_digits_known'),
    )
  else if (family === 21 || family === 22) conversion = invoke(`clock_${prefix}_to_text`, scalar)
  else if (family === 32) {
    const cast = builtinCast(elementType, 'pg_catalog.text')
    if (!cast?.implementation)
      throw new UnsupportedCheckRustExpression(
        'Internal char output requires its catalog conversion',
      )
    const implementation = builtinMetadata(cast.implementation)
    if (implementation.kind !== 'function')
      throw new UnsupportedCheckRustExpression('Internal char output requires a catalog function')
    conversion = invoke(implementation.rustName, scalar)
  } else if (family === 33)
    conversion = isOidAliasType(elementType)
      ? invoke(
          'oid_alias_to_text',
          scalar,
          bool(!['pg_catalog.regoper', 'pg_catalog.regoperator'].includes(elementType)),
        )
      : invoke('oid_to_text', scalar)
  else if (family === 36) conversion = invoke('snapshot_to_text', scalar)
  return {
    prefix,
    conversion: conversion ?? invoke('array_contextual_output', element),
    scalarRequired: conversion !== null,
  }
}

const isJsonbOrdering = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  ['jsonb_cmp', 'jsonb_lt', 'jsonb_le', 'jsonb_gt', 'jsonb_ge'].includes(item.name) &&
  item.args.length === 2 &&
  item.args.every((type) => type === 'pg_catalog.jsonb')

export const isArrayComparison = (
  item: ReturnType<typeof builtinMetadata>,
): item is ReturnType<typeof builtinMetadata> & { kind: 'function' } =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args.length === 2 &&
  item.args.every((type) => type === 'pg_catalog.anyarray') &&
  (item.name === 'btarraycmp'
    ? item.result === 'pg_catalog.int4'
    : [
        'array_eq',
        'array_ne',
        'array_lt',
        'array_le',
        'array_gt',
        'array_ge',
        'arraycontains',
        'arraycontained',
        'arrayoverlap',
      ].includes(item.name) && item.result === 'pg_catalog.bool')

export { isRecordComparison } from './check-record-comparison.js'

export const isRecordHash = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args[0] === 'pg_catalog.record' &&
  ((item.name === 'hash_record' && item.args.length === 1 && item.result === 'pg_catalog.int4') ||
    (item.name === 'hash_record_extended' &&
      item.args.join(',') === 'pg_catalog.record,pg_catalog.int8' &&
      item.result === 'pg_catalog.int8'))

const isArrayExtremum = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  ['array_larger', 'array_smaller'].includes(item.name) &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args.length === 2 &&
  item.args.every((type) => type === 'pg_catalog.anyarray') &&
  item.result === 'pg_catalog.anyarray'

const isArrayBucket = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'width_bucket' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args.length === 2 &&
  item.args[0] === 'pg_catalog.anycompatible' &&
  item.args[1] === 'pg_catalog.anycompatiblearray' &&
  item.result === 'pg_catalog.int4'

export const isArraySearch = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  !item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args[0] === 'pg_catalog.anycompatiblearray' &&
  item.args[1] === 'pg_catalog.anycompatible' &&
  ((item.name === 'array_position' &&
    item.result === 'pg_catalog.int4' &&
    (item.args.length === 2 || (item.args.length === 3 && item.args[2] === 'pg_catalog.int4'))) ||
    (item.name === 'array_positions' &&
      item.result === 'pg_catalog._int4' &&
      item.args.length === 2))

export const isArrayFill = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'array_fill' &&
  !item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.result === 'pg_catalog.anyarray' &&
  item.args[0] === 'pg_catalog.anyelement' &&
  (item.args.length === 2 || item.args.length === 3) &&
  item.args.slice(1).every((type) => type === 'pg_catalog._int4')

export const isArrayTrim = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'trim_array' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.result === 'pg_catalog.anyarray' &&
  item.args.length === 2 &&
  item.args[0] === 'pg_catalog.anyarray' &&
  item.args[1] === 'pg_catalog.int4'

const isArraySort = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'array_sort' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  [1, 2, 3].includes(item.args.length) &&
  item.args[0] === 'pg_catalog.anyarray' &&
  item.args.slice(1).every((type) => type === 'pg_catalog.bool') &&
  item.result === 'pg_catalog.anyarray'

const isArrayReverse = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'array_reverse' &&
  item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.args.length === 1 &&
  item.args[0] === 'pg_catalog.anyarray' &&
  item.result === 'pg_catalog.anyarray'

export const isArrayRewrite = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  !item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.result === 'pg_catalog.anycompatiblearray' &&
  item.args[0] === 'pg_catalog.anycompatiblearray' &&
  item.args[1] === 'pg_catalog.anycompatible' &&
  ((item.name === 'array_remove' && item.args.length === 2) ||
    (item.name === 'array_replace' &&
      item.args.length === 3 &&
      item.args[2] === 'pg_catalog.anycompatible'))

export const isArrayTransform = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  !item.strict &&
  item.volatility === 'i' &&
  !item.returnsSet &&
  item.result === 'pg_catalog.anycompatiblearray' &&
  item.args.length === 2 &&
  (item.name === 'array_cat'
    ? item.args.every((type) => type === 'pg_catalog.anycompatiblearray')
    : item.name === 'array_append'
      ? item.args[0] === 'pg_catalog.anycompatiblearray' &&
        item.args[1] === 'pg_catalog.anycompatible'
      : item.name === 'array_prepend' &&
        item.args[0] === 'pg_catalog.anycompatible' &&
        item.args[1] === 'pg_catalog.anycompatiblearray')

export type CheckExecutionContext = {
  // The locales of the database's default collation: a name of the C library's, or one of PostgreSQL's
  // builtin provider with ` (builtin)` after it.
  defaultCollation?: string
  defaultCtype?: string
  // The server's `server_version_num`.
  serverVersion?: number
  // The library whose character classes and case mappings the server has, or what they are.
  regexCharacterProfile?: RegexCharacterProfileFacts | string
  serverEncoding?: 'UTF8' | 'SQL_ASCII' | 'LATIN1'
  nativeByteOrder?: 'little' | 'big'
  maxIdentifierBytes?: number
  trigonometry?: 'fdlibm'
  mathLibrary?: 'musl'
  identifierInput?: { binaryPrefix: boolean; bareHexPrefix: boolean; longBits: 64 | 32 }
  arrayNulls?: boolean
  // What the server's plan decides and SQL leaves open takes the evaluator's own choice, one of
  // the server's: the order of rows that tie under ORDER BY, which of the rows DISTINCT makes
  // one is kept, and which rows a plan that cost picks computes. Where this is not declared a
  // result that depends on that choice is not known.
  rowOrder?: 'sorted'
  quoteAllIdentifiers?: boolean
  byteaOutput?: 'hex' | 'escape'
  timeZone?: string
  timeZoneAbbreviations?: 'Default'
  intervalStyle?: 'postgres' | 'postgres_verbose' | 'sql_standard' | 'iso_8601'
  dateStyle?: { format: 'ISO' | 'SQL' | 'Postgres' | 'German'; order: 'MDY' | 'DMY' | 'YMD' }
  xmlOption?: 'document' | 'content'
  xmlBinary?: 'base64' | 'hex'
  timeLocale?: 'C'
  moneyLocale?: 'C'
  numericLocale?: 'C'
  moneyFractionDigits?: number
  extraFloatDigits?: number
  xpathRecursionLimit?: number
  xpathPowerOfTenBits?: readonly string[]
  clientEncoding?: 'UTF8'
}

const similarSubstringSignature =
  'function:["pg_catalog","substring"](pg_catalog.text,pg_catalog.text,pg_catalog.text)'
const regexSubstringSignature =
  'function:["pg_catalog","substring"](pg_catalog.text,pg_catalog.text)'
const similarEscapeSignature =
  'function:["pg_catalog","similar_to_escape"](pg_catalog.text,pg_catalog.text)'

// What the enclosing constructs ask of the subexpression being lowered. A lowering passes it on
// unchanged except where the construct it lowers changes it for an operand.
// The parts of a CASE that a WHEN it cannot decide leaves to the server, in the order they would
// run: the first THEN, then each later WHEN and THEN, then the ELSE. A stop at a WHEN leaves the
// parts from its THEN on, the part twice its position.
const caseParts = (node: {
  readonly branches: readonly { readonly when: unknown; readonly then: unknown }[]
  readonly otherwise: unknown
}): unknown[] => [
  ...node.branches.flatMap((branch, position) =>
    position === 0 ? [branch.then] : [branch.when, branch.then],
  ),
  node.otherwise,
]

type LoweringScope = {
  // Where hoisted preparation goes: the entry's constant preparation, or a block a branch
  // captures so that its preparation runs only when the branch can be taken.
  readonly preparation: Block
  // The value is lowered into a preparation block. It is not hoisted again, its own failure
  // ends the preparation, and no enclosing validity tracks it.
  readonly preparing: boolean
  // The value is a literal lowered into the literal preparation, which no validity tracks.
  readonly valueLiteral: boolean
  // A constant value is hoisted into the preparation, not only the array, record and xml calls
  // that always are: its consumer asked for that, or the entry prepares constants only or
  // contains a domain cast.
  readonly constantOperand: boolean
  // The binding each lowered value folds its validity into: the entry's, or that of an enclosing
  // array constructor, array quantifier, aggregate argument or Boolean branch. Null where no
  // validity is tracked, such as for a constant value.
  readonly validity: string | null
  // The text being parsed is a stored value's output, read back in storage's fixed formats
  // rather than the session's.
  readonly storedArrayInput: boolean
  // Stored xml text is the value's storage form, not its rendered output.
  readonly storedArrayXmlStorage: boolean
  // The money texts captured with a stored array, read with their captured units.
  readonly storedArrayMoneyLiterals: readonly { text: string; units: string }[] | undefined
  // The record whose fields are compared: an array comparison of a field uses the comparison
  // the record's profile captured for its element type.
  readonly comparisonProfile: CompositeProfile | null
  // The compared record fields' collations differ, so a text comparison between them fails.
  readonly comparisonCollationInvalid: boolean
  // The captured query trees of a stored tsquery container and the index of the next one.
  readonly tsqueryStorage: { plan: string; index: string } | null
  // The captured storage of a stored tsvector container and the index of the next value.
  readonly tsvectorStorage: { plan: string; index: string } | null
  // A domain input conversion's preparation: a domain CHECK prepares into these lines and
  // folds its outcome into this status instead of the entry's preparation.
  readonly domainInput: { lines: Block; status: string } | null
  // The binding a json_populate conversion folds hard errors into.
  readonly jsonPopulateHardError: string | null
  // The json_populate value whose text the input conversion parses; a conversion of exactly
  // that text reads the JSON value instead.
  readonly jsonPopulateInput: {
    input: string
    text: string
    base?: string
    arrayModifier?: number
  } | null
  // The text whose input function's soft error the caller sees only as a failure, not by its
  // SQLSTATE; a container's input function passes that on to the input of each of its elements.
  readonly failureOnlyText: string | null
  // The names an input node reads as a value the lowering already holds, such as an element of
  // the array being converted or a column of the row a subquery scans, by name and nullness.
  readonly localInputs: ReadonlyMap<string, Input>
}

// Whether the caller sees an input function's soft error on this text only as a failure.
const failureOnly = (scope: LoweringScope, text: string): boolean => scope.failureOnlyText === text

// Whether reading a set's rows computes anything for each row, which a row after the first may
// then fail: a written row, a filter, an output or sort value other than a column as read, or a
// set-returning call's arguments for each source row. The rows of a series or an array compute
// nothing, and an aggregate's rows are one.
const computesPerRow = (set: RowSet): boolean =>
  set.union
    ? set.union.some(computesPerRow)
    : !set.aggregates?.length &&
      (set.filter !== null ||
        !!set.junk?.length ||
        !!set.order?.extras.length ||
        set.targets.some((target) => target.kind !== 'input') ||
        (set.source.kind === 'rows' ? set.source.rows.length > 1 : !!set.expand))

// The values of a ROWCOMPARE initplan's comparison: each of these inputs it reads, with its type.
function initPlanReads(
  node: unknown,
  inputs: ReadonlySet<string>,
  found = new Map<string, string>(),
) {
  if (!node || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const item of node) initPlanReads(item, inputs, found)
    return found
  }
  const record = node as Record<string, unknown>
  if (record['kind'] === 'input' && inputs.has(record['name'] as string))
    found.set(record['name'] as string, record['type'] as string)
  for (const value of Object.values(record)) initPlanReads(value, inputs, found)
  return found
}

// What a ROWCOMPARE initplan's comparison computes before it first reads one of these inputs, the
// point where ExecEvalParamExec runs the initplan: the operands of a call before the one that
// reads it, in turn, and what that operand computes first. make_row_comparison_op compares each
// field with a value of the rows through make_op, the field first, and eval_const_expressions
// keeps each such comparison, moving a NULL constant an AND or OR holds after them, so the first
// operand of an AND or OR and the first pair of a RowCompareExpr are computed unconditionally.
function initPlanLead(node: EvalExpression, inputs: ReadonlySet<string>): EvalExpression[] {
  const reads = (value: EvalExpression): boolean => initPlanReads(value, inputs).size > 0
  if (node.kind === 'input' && inputs.has(node.name)) return []
  const ordered =
    node.kind === 'call'
      ? node.operands
      : node.kind === 'row-compare'
        ? node.pairs[0]!.operands
        : node.kind === 'boolean-logic'
          ? node.operands.slice(0, 1)
          : 'operand' in node && node.operand && typeof node.operand === 'object'
            ? [node.operand as EvalExpression]
            : []
  const at = ordered.findIndex(reads)
  if (at < 0)
    throw new UnsupportedCheckRustExpression(
      'A comparison whose first read of a subquery row is not told',
    )
  return [...ordered.slice(0, at), ...initPlanLead(ordered[at]!, inputs)]
}

// The call whose integer result an integer comparison with zero reads, which depends on that
// result's sign alone.
function signComparison(node: Extract<EvalExpression, { kind: 'call' }>): object | null {
  if (node.call.kind !== 'operator' || node.call.signature === null || node.operands.length !== 2)
    return null
  const metadata = builtinMetadata(node.call.signature)
  if (
    metadata.kind !== 'operator' ||
    metadata.schema !== 'pg_catalog' ||
    !['=', '<>', '<', '<=', '>', '>='].includes(metadata.name) ||
    metadata.args.some((type) => type !== 'pg_catalog.int4')
  )
    return null
  const zero = (operand: EvalExpression): boolean =>
    operand.kind === 'certain' &&
    operand.expression.kind === 'integer' &&
    operand.expression.value === '0'
  const [left, right] = node.operands as [EvalExpression, EvalExpression]
  if (left.kind === 'call' && zero(right)) return left.call
  if (right.kind === 'call' && zero(left)) return right.call
  return null
}

// The one-argument age() whose body a call of the two-argument form is: the first argument the
// transaction's current date converted to the second's type.
function currentDateAge(node: Extract<EvalExpression, { kind: 'call' }>): string | null {
  if (node.call.kind !== 'function' || node.call.signature === null || node.operands.length !== 2)
    return null
  const metadata = builtinMetadata(node.call.signature)
  if (metadata.kind !== 'function' || metadata.schema !== 'pg_catalog' || metadata.name !== 'age')
    return null
  let first = node.operands[0]!
  while (first.kind === 'call' && first.parsed?.form === 'none') first = first.operands[0]!
  if (
    first.kind !== 'call' ||
    first.call.signature === null ||
    first.call.signature !== builtinCast('pg_catalog.date', metadata.args[0]!)?.implementation ||
    first.operands.length !== 1 ||
    first.operands[0]!.kind !== 'session-value' ||
    first.operands[0]!.operation !== 'current_date'
  )
    return null
  const single = builtinCallables().find(
    (item) => isTemporalCurrentAge(item) && item.args[0] === metadata.args[1],
  )
  return single ? callableIdentity(single) : null
}

export function emitCheckRustEvaluator(
  expression: EvalBoolExpression,
  identity?: CheckConstraintIdentity,
  // What the evaluator chooses where SQL leaves it open. No setting is read here: an entry takes
  // each it needs as an argument.
  { rowOrder }: Pick<CheckExecutionContext, 'rowOrder'> = {},
  preparationOnly = false,
  // An entry that returns the expression's value of this type instead of a CHECK outcome.
  value?: CheckRustValueEntryNames & { type: string },
): {
  items: readonly RustFunction[]
  sharedDeclarations: readonly { name: string; items: readonly RustItem[] }[]
  entryName: string
  diagnosticEntryName?: string
  // The entry computing the requirement code an unknown value waits on, where the value names one.
  requirementEntryName?: string
  inputs: readonly Input[]
  // The settings every entry takes after its inputs, in this order.
  settings: readonly SettingName[]
  callables: readonly string[]
  requiresRegex: boolean
} {
  const inputs = new Map<string, Input>()
  // The ROWCOMPARE initplans whose comparison's first computations are already emitted.
  const ledInitPlans = new WeakSet<object>()
  // The settings each SQL function body being lowered was entered under, innermost last.
  const callerSettings: SettingOperands[] = []
  // The settings a SQL function's SET clause gives, over those the entry takes.
  let routineSettings: SettingOperands = new Map()
  // What a branch being lowered may take as known of the settings its condition tested.
  let known: KnownSettings = {}
  const binaryEnums = new Map<string, EnumDefinition>()
  const collectBinaryEnums = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    if ('enum' in value && value.enum && typeof value.enum === 'object') {
      const definition = value.enum as EnumDefinition
      if (
        typeof definition.schema === 'string' &&
        typeof definition.name === 'string' &&
        Array.isArray(definition.values)
      )
        binaryEnums.set(enumType(definition), definition)
    }
    for (const child of Object.values(value)) collectBinaryEnums(child)
  }
  collectBinaryEnums(expression)
  const callables = new Set<string>()
  const domainHelpers: RustFunction[] = []
  const sharedDeclarations = new Map<string, { name: string; items: readonly RustItem[] }>()
  let domainPreparationState: string | null = null
  let next = 0
  let requiresRegex = false
  const valueEntry = value && value.type !== 'pg_catalog.bool' ? value : undefined
  // A boolean value keeps the CHECK lowering under its own name and reads the outcome back.
  const entryNames = value
    ? valueEntry
      ? { entry: value.entryName, diagnostic: undefined }
      : value.checkEntryNames
    : checkRustEntryNames(identity)
  const entryName = entryNames.entry
  const fresh = (prefix: string): string => `${prefix}_${next++}`
  const block = (): Block => new Block(fresh)
  const blockOf = (fill: (block: Block) => void): Block => {
    const filled = block()
    fill(filled)
    return filled
  }
  const setting = (name: SettingName): OperandLike =>
    routineSettings.get(name) ?? settingBinding(name)
  // How the server's C library reads an identifier's text, which nothing turns on where the text is
  // the server's own print or is known to be read alike by every one.
  const identifierReading = (
    type: string,
    source: { readonly stored: boolean; readonly text?: EvalExpression | string },
  ): OperandLike => {
    const { text } = source
    const written =
      typeof text === 'object'
        ? text.kind === 'certain' && text.expression.kind === 'text'
          ? text.expression.value
          : undefined
        : text
    return type === 'pg_catalog.int2vector' ||
      source.stored ||
      written === null ||
      (written !== undefined &&
        (type === 'pg_catalog.tid'
          ? tidReadAlike(written)
          : identifierReadAlike(written, isCatalogVectorType(type))))
      ? int(0)
      : setting('identifier_input')
  }
  // Values computed from settings alone, each bound once, before anything an entry computes.
  const derivedSettings = new Map<string, { name: string; value: Call }>()
  const derived = (helper: string, ...arguments_: OperandLike[]): string => {
    const value = invoke(helper, ...arguments_)
    const key = JSON.stringify(value.node)
    let binding = derivedSettings.get(key)
    if (!binding) {
      binding = { name: fresh('derived_setting'), value }
      derivedSettings.set(key, binding)
    }
    return binding.name
  }
  const rangeComparison = (comparison: RangeComparison): OperandLike => {
    const named = typeof comparison !== 'number'
    const code = named ? comparison.code : comparison
    return code < firstSettingRangeComparison
      ? int(code)
      : derived(
          'setting_range_comparison',
          int(code),
          settingCondition(named ? `order ${comparison.order}` : 'defaultOrder'),
          readsServerEncoding(code) ? setting('server_utf8') : bool(false),
        )
  }
  // Whether an enclosing branch established that the order a fact tells is by code point.
  const byCodePoint = (fact: SettingFact | null): boolean => fact !== null && known[fact] === true
  // Lowers with what a branch's condition established.
  const knowing = <T>(facts: KnownSettings, emit: () => T): T => {
    const outer = known
    known = { ...outer, ...facts }
    try {
      return emit()
    } finally {
      known = outer
    }
  }
  const settingCondition = (fact: SettingFact): OperandLike =>
    fact === 'defaultOrder'
      ? setting('default_order_codepoint')
      : fact === 'jsonbOrder'
        ? derived('setting_both', setting('default_order_codepoint'), setting('server_utf8'))
        : derived('setting_codepoint_order', str(orderLocale(fact)), setting('regex_ranges'))
  // Lowers what turns on a fact about the settings under it and without it, for the entry to
  // choose between; once, where an enclosing branch already established it.
  const branchOnSetting = (
    fact: SettingFact,
    destination: Block,
    emit: (destination: Block) => void,
  ): void => {
    if (known[fact] !== undefined) return emit(destination)
    destination.when(
      settingCondition(fact),
      (holds) => knowing({ [fact]: true }, () => emit(holds)),
      (fails) => knowing({ [fact]: false }, () => emit(fails)),
    )
  }
  // How far the character type of the collation a call is under is known.
  const defaultCtype = (): OperandLike =>
    derived(
      'setting_ctype',
      setting('default_ctype'),
      setting('server_utf8'),
      setting('regex_ranges'),
      setting('server_version'),
    )
  const ctypeOf = (call: SqlCall): OperandLike =>
    call.kind === 'cast'
      ? int(0)
      : call.collationDefault === true
        ? defaultCtype()
        : call.ctype === undefined
          ? int(call.collation === 'C' ? 1 : 0)
          : derived(
              'setting_collation_ctype',
              str(call.ctype),
              setting('server_utf8'),
              setting('regex_ranges'),
              setting('server_version'),
            )
  // Whether what is computed cannot fail, which may turn on the settings: under some alone the
  // failures a value may have are ruled out.
  const cannotFail = (canFail: (context: ValidityContext) => boolean): OperandLike => {
    if (!canFail({})) return bool(true)
    let needed: ValidityContext = {
      serverEncoding: 'UTF8',
      defaultCollation: 'C',
      maxIdentifierBytes: 63,
    }
    if (canFail(needed)) return bool(false)
    for (const name of ['serverEncoding', 'defaultCollation', 'maxIdentifierBytes'] as const) {
      const { [name]: _, ...fewer } = needed
      if (!canFail(fewer)) needed = fewer
    }
    const conditions = [
      ...(needed.serverEncoding ? [setting('server_utf8')] : []),
      ...(needed.defaultCollation ? [setting('default_order_codepoint')] : []),
      ...(needed.maxIdentifierBytes
        ? [derived('setting_fields_whole', setting('identifier_limit'))]
        : []),
    ]
    return conditions.reduce((held, condition) => derived('setting_both', held, condition))
  }
  // The byte orders a hash of the platform's representation is computed in.
  const byteOrders = (): OperandLike[] => [
    derived('setting_byte_order_first', setting('native_byte_order')),
    derived('setting_byte_order_second', setting('native_byte_order')),
  ]
  const constantDeclarations = block()
  const constantBindings: { name: string; type: string }[] = []
  const declareConstant = (name: string, type: string, initializer: Value): void => {
    constantBindings.push({ name, type })
    constantDeclarations.declare(name, type, initializer)
  }
  const constantLines = block()
  const literalLines = block()
  const preparationState = 'constant_preparation'
  const containsDomainCast = (value: unknown): boolean =>
    value !== null &&
    typeof value === 'object' &&
    (('kind' in value && value.kind === 'domain-cast') ||
      Object.values(value).some(containsDomainCast))
  const rootScope: LoweringScope = {
    preparation: constantLines,
    preparing: false,
    valueLiteral: false,
    constantOperand: preparationOnly || containsDomainCast(expression),
    validity: null,
    storedArrayInput: false,
    storedArrayXmlStorage: false,
    storedArrayMoneyLiterals: undefined,
    comparisonProfile: null,
    comparisonCollationInvalid: false,
    tsqueryStorage: null,
    tsvectorStorage: null,
    domainInput: null,
    jsonPopulateHardError: null,
    jsonPopulateInput: null,
    failureOnlyText: null,
    localInputs: new Map(),
  }
  // Lowers with a fresh block as the preparation target and returns it, so the caller decides
  // where the hoisted statements go.
  const capturePreparation = <T>(
    scope: LoweringScope,
    emit: (scope: LoweringScope) => T,
  ): { value: T; preparation: Block } => {
    const preparation = block()
    return { value: emit({ ...scope, preparation }), preparation }
  }
  // The scope in which an input node of the local's name reads the value it holds.
  const withLocalInput = (scope: LoweringScope, local: Input): LoweringScope => ({
    ...scope,
    localInputs: new Map(scope.localInputs).set(JSON.stringify([local.name, false]), local),
  })
  const prepareOpaque = (scope: LoweringScope, flavor: 1 | 2): void => {
    if (!preparationOnly) return
    const status = scope.preparation.bind(
      'opaque_preparation',
      invoke('check_unresolved', int(flavor)),
    )
    scope.preparation.assign(
      preparationState,
      invoke('array_validity_finish', preparationState, status),
    )
  }
  const preparedGuard = (scope: LoweringScope, lines: Block, name: string): string => {
    const guard = fresh('prepared_guard')
    declareConstant(guard, 'CheckOutcome', invoke('check_unknown'))
    const requirement = diagnostics.declared(guard, constantDeclarations)
    scope.preparation.append(lines)
    scope.preparation.assign(guard, name)
    if (diagnostics.enabled)
      scope.preparation.assign(
        requirementBinding(requirement),
        invoke('check_requirement_for_outcome', guard, reasonOperand(diagnostics.reference(name))),
      )
    finishPreparation(guard, scope.preparation, diagnostics.reference(guard))
    return guard
  }
  const prepareBranches = (
    scope: LoweringScope,
    constant: boolean,
    lines: Block,
    guardName: string,
    selected: Block,
    otherwise: Block,
  ): string | null => {
    if (selected.isEmpty() && otherwise.isEmpty()) return null
    if (!constant) {
      scope.preparation.append(selected)
      scope.preparation.append(otherwise)
      return null
    }
    const guard = preparedGuard(scope, lines, guardName)
    scope.preparation.when(isFalse(invoke('case_guard_stops', guard)), (stopped) =>
      stopped.when(invoke('case_guard_takes', guard), selected, otherwise),
    )
    return guard
  }
  const input = (
    scope: LoweringScope,
    name: string,
    type: string,
    nullness = false,
    definition?: EnumDefinition,
  ): Input => {
    if (type.startsWith('enum:') && !nullness && (!definition || enumType(definition) !== type))
      throw new UnsupportedCheckRustExpression(`Missing Rust CHECK enum definition: ${name}`)
    const key = JSON.stringify([name, nullness])
    const local = scope.localInputs.get(key)
    if (local) {
      if (local.type !== type)
        throw new UnsupportedCheckRustExpression(
          'Array conversion requires a matching lexical element',
        )
      return local
    }
    const existing = inputs.get(key)
    if (existing) {
      if (existing.type !== type) throw new Error(`Conflicting CHECK input type: ${name}`)
      return existing
    }
    const baseName = /^[a-z][a-z0-9_]*$/u.test(name) ? `input_${name}` : `input_${inputs.size}`
    const preferred = nullness ? `${baseName}_nullness` : baseName
    let rustName = preferred
    let suffix = 0
    while (
      [...inputs.values()].some(
        (item) => item.rustName.replaceAll('_', '') === rustName.replaceAll('_', ''),
      )
    )
      rustName = `${preferred}_${++suffix}`
    const result: Input = {
      name,
      type,
      rustName,
      rustType: nullness ? 'BoolValue' : rustType(type),
      ...(nullness ? { nullness: true } : {}),
      ...(definition ? { enum: definition } : {}),
    }
    inputs.set(key, result)
    return result
  }
  const ordered = (names: ReadonlySet<string>): Input[] =>
    [...inputs.values()].filter((item) => names.has(item.name))
  // A value passed to a runtime function that takes it by value: a type the runtime does not copy
  // is passed as a clone, so the binding stays usable afterwards.
  const ownedOperand = (operand: { name: string; type: string }): OperandLike =>
    ownedRustType(rustType(operand.type)) ? cloned(operand.name) : operand.name
  const containsPreparedXml = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false
    const node = value as { kind?: string; call?: { signature?: string } }
    if (
      node.kind === 'call' &&
      node.call?.signature &&
      isXmlPreparationCallable(builtinMetadata(node.call.signature))
    )
      return true
    return Object.values(value).some(containsPreparedXml)
  }
  const hasPreparedXml = containsPreparedXml(expression)
  const namesRequirement = (value: unknown): boolean =>
    value !== null &&
    typeof value === 'object' &&
    (('kind' in value && value.kind === 'uncertain' && 'requirement' in value) ||
      Object.values(value).some(namesRequirement))
  // A boolean value keeps its CHECK lowering without diagnostics; any other value diagnoses why it
  // is unknown as a CHECK does.
  const diagnostics = new CheckRustDiagnostics(
    !preparationOnly &&
      (!value || valueEntry !== undefined) &&
      (hasPreparedXml || namesRequirement(expression)),
    fresh,
    rustType,
    ownedOperand,
  )
  const preparationDiagnosticDeclarations = block()
  const preparationRequirement = diagnostics.declared(
    preparationState,
    preparationDiagnosticDeclarations,
    codeReason(0),
  )
  const diagnosticCall = (call: Extract<EvalExpression, { kind: 'call' }>['call']): boolean => {
    if (!call.signature) return true
    const item = builtinMetadata(call.signature),
      implementation = item.kind === 'operator' ? builtinMetadata(item.implementation) : item
    if (implementation.kind !== 'function') return false
    if (
      implementation.args.join(',') === 'pg_catalog.xml' &&
      implementation.result === 'pg_catalog.text'
    )
      return true
    // A type's send function writes the bytes of the value it is given, so they are unknown
    // exactly where the value is.
    if (sendFunctions.has(callableIdentity(implementation))) return true
    if (
      [
        'cardinality',
        'array_length',
        'array_ndims',
        'array_dims',
        'array_lower',
        'array_upper',
      ].includes(implementation.name)
    )
      return true
    if (
      implementation.result === 'pg_catalog.bool' &&
      implementation.strict &&
      implementation.args.every((type) =>
        ['pg_catalog.bool', 'pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8'].includes(type),
      )
    )
      return true
    return (
      implementation.result === 'pg_catalog.bool' &&
      implementation.args.every((type) => type === 'pg_catalog.text') &&
      ['texteq', 'textne', 'text_lt', 'text_le', 'text_gt', 'text_ge'].includes(
        implementation.name,
      ) &&
      call.kind !== 'cast' &&
      (call.collation === 'C' ||
        (['texteq', 'textne'].includes(implementation.name) &&
          call.collation === 'deterministic') ||
        byCodePoint(callOrder(call)))
    )
  }
  const scalarType = (operand: EvalExpression): string =>
    operand.kind === 'certain'
      ? operand.expression.type
      : operand.kind === 'call'
        ? operand.call.type
        : operand.type

  const appendValidityRequirement = (
    validity: string,
    state: string,
    reason: Reason,
    destination: Block,
  ): void => {
    const validityReason = diagnostics.reference(validity)
    if (!diagnostics.enabled || (validityReason.kind === 'code' && validityReason.code === -1))
      return
    const target = requirementBinding(validityReason)
    const filtered = destination.bind(
      'validity_requirement',
      invoke('check_requirement_for_outcome', state, reasonOperand(reason)),
    )
    destination.assign(target, invoke('check_requirement_merge', target, filtered))
  }
  const finishPreparation = (
    state: string,
    destination: Block,
    reason: Reason = codeReason(-1),
  ): void => {
    const finish = (finished: Block): void => {
      finished.assign(preparationState, invoke('constant_finish', preparationState, state))
      appendValidityRequirement(preparationState, state, reason, finished)
    }
    if (hasPreparedXml)
      destination.when(isFalse(invoke('case_guard_stops', preparationState)), finish)
    else finish(destination)
  }
  const carryPreparedRequirement = (
    name: string,
    value: { name: string; type: string },
    destination: Block,
  ): void => {
    if (!diagnostics.enabled) return
    const requirement = diagnostics.declared(name, constantDeclarations)
    const reason = diagnostics.reason(value, destination)
    destination.assign(requirementBinding(requirement), requirementValue(reason))
  }
  const appendArrayValidity = (
    scope: LoweringScope,
    value: { name: string; type: string },
    unknownValid: OperandLike,
    destination: Block,
  ): void => {
    if (scope.validity === null || scope.preparing || scope.valueLiteral) return
    const nullness = fresh('array_value_nullness'),
      state = fresh('array_value_validity')
    destination.let(
      nullness,
      invoke(`${rustValuePrefix(rustType(value.type))}_is_null`, ownedOperand(value)),
    )
    destination.let(state, invoke('array_value_validity', nullness, unknownValid))
    destination.assign(scope.validity, invoke('array_validity_finish', scope.validity, state))
    const reason = diagnostics.reason(value, destination)
    appendValidityRequirement(scope.validity, state, reason, destination)
  }
  // Folds into `potential` whether computing one probe of a choice could fail.
  const probeChoice = (
    scope: LoweringScope,
    potential: string,
    probe: EvalExpression,
    choice: Block,
    used: Set<string>,
  ): void => {
    if (probe.kind === 'uncertain') {
      choice.assign(potential, invoke('check_unresolved', int(probe.reason === 'context' ? 1 : 2)))
      return
    }
    if (constantScalarExpression(probe)) return
    const value = emitScalar({ ...scope, validity: null, preparation: choice }, probe, choice, used)
    const nullness = fresh('array_choice_nullness'),
      state = fresh('array_choice_input')
    choice.let(
      nullness,
      invoke(`${rustValuePrefix(rustType(value.type))}_is_null`, ownedOperand(value)),
    )
    choice.let(
      state,
      invoke(
        'array_value_validity',
        nullness,
        cannotFail((context) => rustScalarOwnCanFail(probe, context)),
      ),
    )
    choice.assign(potential, invoke('array_validity_finish', potential, state))
  }
  const startChoice = (choice: Block): string => {
    const initial = fresh('array_choice_start'),
      potential = fresh('array_choice_potential')
    choice.let(initial, invoke('make_bool_value', bool(true)))
    choice.declare(potential, 'CheckOutcome', invoke('check_from_bool', initial))
    return potential
  }
  const finishChoice = (
    validity: string,
    potential: string,
    guard: string,
    choice: Block,
  ): void => {
    const possible = choice.bind(
      'array_choice_possible',
      invoke('array_validity_possible_under', potential, guard),
    )
    choice.assign(validity, invoke('array_validity_finish', validity, possible))
    appendValidityRequirement(validity, possible, codeReason(-1), choice)
  }
  const unresolvedArrayChoice = (
    scope: LoweringScope,
    guard: string,
    nodes: readonly unknown[],
    destination: Block,
    used: Set<string>,
  ): void => {
    if (scope.validity === null || scope.preparing || scope.valueLiteral) return
    const choice = block()
    const potential = startChoice(choice)
    for (const probe of rustExpressionValidityProbes(nodes))
      probeChoice(scope, potential, probe, choice, used)
    finishChoice(scope.validity, potential, guard, choice)
    destination.when(invoke('array_validity_unknown', guard), choice)
  }
  // The choice of a construct that stops undecided at the first guard that is unknown, after
  // which any part from that stop on may be what the server computes: the choice that guard makes
  // over those parts. Each stop is recorded where its guard is, and one block after the
  // construct probes the parts the recorded stop leaves, so that each part is lowered once, not
  // once for every stop before it. `starts` holds, for each stop, its first part.
  const undecidedChoice = (
    scope: LoweringScope,
    parts: readonly unknown[],
    starts: readonly number[],
    declarations: Block,
    used: Set<string>,
  ): {
    stop: (index: number, guard: string, destination: Block) => void
    probe: (destination: Block) => void
  } | null => {
    if (scope.validity === null || scope.preparing || scope.valueLiteral) return null
    const validity = scope.validity
    const probes = rustPartValidityProbes(parts)
    // With nothing to probe, the choice is possible whatever the stop.
    if (probes.every((part) => !part.computations.length && !part.inputs.size)) return null
    // Flags are outcomes, which the dialect's conditions read: set where they take.
    const set = declarations.bind('undecided_set', invoke('make_bool_value', bool(true)))
    const undecidedGuard = fresh('undecided_guard')
    declarations.declare(undecidedGuard, 'CheckOutcome', invoke('check_from_bool', set))
    // A stop is recorded only where the probing reads it, since a translated local that is never
    // read does not compile: every stop starts the computations' probing, and the inputs read the
    // stops after the earliest last part of one.
    const computing = probes.some((part) => part.computations.length)
    // Each input by the last part that reads it, and the last of its nodes there.
    const inputs = new Map<string, { input: EvalExpression; last: number }>()
    for (const [index, part] of probes.entries())
      for (const [name, input] of part.inputs) inputs.set(name, { input, last: index })
    const earliestLast = Math.min(...[...inputs.values()].map(({ last }) => last))
    const stopped = starts.map((start) =>
      computing || start > earliestLast ? fresh('undecided_stop') : null,
    )
    for (const flag of stopped)
      if (flag) declarations.declare(flag, 'CheckOutcome', invoke('check_unknown'))
    const stop = (index: number, guard: string, destination: Block): void =>
      destination.when(invoke('array_validity_unknown', guard), (unknown) => {
        unknown.assign(undecidedGuard, guard)
        const flag = stopped[index]
        if (flag) unknown.assign(flag, invoke('check_from_bool', set))
      })
    const probe = (destination: Block): void =>
      destination.when(invoke('array_validity_unknown', undecidedGuard), (choice) => {
        const potential = startChoice(choice)
        // Computations are probed in the order of their parts, from the part the stop starts at.
        // One reached in several parts is probed at the first of them from there, so a later
        // part probes it only where the probing started after its last part before.
        const probing = fresh('undecided_probing')
        if (computing) choice.declare(probing, 'CheckOutcome', invoke('check_unknown'))
        const reached = new Map<EvalExpression, number>()
        const probed = new Map<number, string>()
        for (const [index, part] of probes.entries())
          for (const computation of part.computations) {
            const earlier = reached.get(computation)
            if (earlier !== undefined && !probed.has(earlier))
              probed.set(earlier, fresh('undecided_probed'))
            reached.set(computation, index)
          }
        reached.clear()
        let run: EvalExpression[] = []
        const flush = (): void => {
          const computations = run
          run = []
          if (computations.length)
            choice.when(invoke('case_guard_takes', probing), (probes) => {
              for (const computation of computations)
                probeChoice(scope, potential, computation, probes, used)
            })
        }
        for (const [index, part] of probes.entries()) {
          for (const [stop, start] of starts.entries())
            if (computing && start === index) {
              flush()
              choice.when(invoke('case_guard_takes', stopped[stop]!), (started) =>
                started.assign(probing, invoke('check_from_bool', set)),
              )
            }
          for (const computation of part.computations) {
            const earlier = reached.get(computation)
            reached.set(computation, index)
            if (earlier === undefined) {
              run.push(computation)
              continue
            }
            flush()
            choice.when(invoke('case_guard_takes', probing), (probes) =>
              probes.when(isFalse(invoke('case_guard_takes', probed.get(earlier)!)), (unprobed) =>
                probeChoice(scope, potential, computation, unprobed, used),
              ),
            )
          }
          const snapshot = probed.get(index)
          if (snapshot) choice.let(snapshot, probing)
        }
        flush()
        // Inputs follow every computation. One is probed where the stop is at or before the last
        // part that reads it.
        if (inputs.size) {
          const reaching = fresh('undecided_reaching')
          choice.declare(reaching, 'CheckOutcome', invoke('check_from_bool', set))
          const descending = [...starts.entries()].sort(([, left], [, right]) => right - left)
          let passed = 0
          for (const { input, last } of [...inputs.values()].sort(
            (left, right) => right.last - left.last,
          )) {
            for (; passed < descending.length && descending[passed]![1] > last; passed++)
              choice.when(invoke('case_guard_takes', stopped[descending[passed]![0]]!), (beyond) =>
                beyond.assign(reaching, invoke('check_unknown')),
              )
            choice.when(invoke('case_guard_takes', reaching), (reached) =>
              probeChoice(scope, potential, input, reached, used),
            )
          }
        }
        finishChoice(validity, potential, undecidedGuard, choice)
      })
    return { stop, probe }
  }

  const usesTypedRangeOutput = (profile: RangeProfile | null | undefined): boolean => {
    if (!profile) return false
    // A float bound's text follows extra_float_digits, which only the typed rendering reads.
    const families = [4, 5, 7, 15, 23, 31, 19, 20]
    return (
      !!profile.subtypeCompositeGraph ||
      families.includes(arrayElementFamily(arrayElementBaseType(profile.elementType)) ?? -1) ||
      (rangeBoundProfiles(profile)?.some((node) => families.includes(node.kind)) ?? false)
    )
  }

  const renderTypedOutput = (
    scope: LoweringScope,
    cell: OperandLike,
    type: string,
    destination: Block,
    definition?: EnumDefinition,
  ): Value => {
    const scalar = fresh('container_output_scalar')
    const prefix = rustValuePrefix(rustType(type))
    const extract = () => destination.let(scalar, invoke(`array_element_to_${prefix}`, cell))
    if (anonymousRecordProfile(type)) {
      extract()
      return renderAnonymousRecordOutput(scope, { name: scalar, type }, destination)
    }
    const range = rangeTypeProfile(type),
      multi = multirangeTypeProfile(type)
    if (range || multi) {
      extract()
      return renderRangeOutput(scope, scalar, (range ?? multi)!, !!multi, destination)
    }
    if (compositeProfile(type) || type.startsWith('array:')) {
      extract()
      const name = '__pgsid_container_output'
      return emitScalar(
        withLocalInput(scope, { name, type, rustName: scalar, rustType: rustType(type) }),
        compositeProfile(type)
          ? {
              kind: 'composite-to-text',
              type: 'pg_catalog.text',
              operand: { kind: 'input', name, type: type as ScalarType },
            }
          : {
              kind: 'array-to-text',
              type: 'pg_catalog.text',
              operand: { kind: 'input', name, type: type as ScalarType },
              elementType: type.slice(6) as ArrayElementType,
              ...(definition ? { enum: definition } : {}),
              output: builtinTypeIO('pg_catalog._int4')!.output!,
            },
        destination,
        new Set(),
      ).name
    }
    const output = arrayElementOutput(type, definition, cell, scalar, setting)
    if (output.scalarRequired) extract()
    return type === 'pg_catalog.jsonb'
      ? invoke('jsonb_text_context', scalar, setting('server_utf8'))
      : output.conversion
  }
  const renderRangeOutput = (
    scope: LoweringScope,
    input: string,
    profile: RangeProfile,
    multi: boolean,
    destination: Block,
  ): Value => {
    if (!usesTypedRangeOutput(profile))
      return invoke(`${multi ? 'multirange' : 'range'}_to_text`, cloned(input))
    if (multi) {
      const payload = fresh('multirange_output_payload'),
        count = fresh('multirange_output_count'),
        index = fresh('multirange_output_index'),
        output = fresh('multirange_output'),
        member = fresh('multirange_output_member')
      destination.let(payload, invoke('multirange_binary_payload', cloned(input)))
      destination.let(count, invoke('multirange_binary_count', borrow(payload)))
      destination.declare(index, 'Int4Value', invoke('make_int4_value', int(0)))
      destination.declare(output, 'TextValue', invoke('multirange_output_initial', cloned(input)))
      const body = block()
      body.let(member, invoke('multirange_binary_member', borrow(payload), index))
      const rendered = renderRangeOutput(scope, member, profile, false, body)
      const text = fresh('multirange_member_text')
      body.let(text, rendered)
      body.assign(output, invoke('multirange_output_append', output, text, index))
      body.assign(index, invoke('array_text_next_index', index))
      destination.loop(invoke('multirange_output_continues', count, index, cloned(output)), body)
      return invoke('multirange_output_finish', output)
    }
    const bounds: string[] = []
    for (const upper of [false, true]) {
      const cell = fresh('range_output_bound'),
        text = fresh('range_output_text')
      destination.let(cell, invoke('range_bound', cloned(input), bool(upper)))
      const rendered = renderTypedOutput(
        scope,
        cell,
        profile.elementType,
        destination,
        profile.subtypeEnum,
      )
      destination.let(text, rendered)
      bounds.push(text)
    }
    return invoke('range_format_text', cloned(input), bounds[0]!, bounds[1]!)
  }

  const renderAnonymousRecordOutput = (
    scope: LoweringScope,
    operand: { name: string; type: string },
    destination: Block,
  ): string => {
    const layouts = anonymousRecordProfile(operand.type)
    if (!layouts)
      throw new UnsupportedCheckRustExpression('Record output requires its field layouts')
    const cell = fresh('xml_record_cell'),
      initial = fresh('xml_record_initial'),
      result = fresh('xml_record_result')
    destination.let(cell, invoke('array_element_from_composite', ownedOperand(operand)))
    destination.let(initial, invoke('array_contextual_output', cloned(cell)))
    destination.declare(result, 'TextValue', initial)
    for (const layout of layouts) {
      if (layout.namedType) {
        const lines = block()
        const rendered = renderTypedOutput(scope, cloned(cell), layout.namedType, lines)
        lines.assign(result, rendered)
        destination.when(
          invoke(
            'composite_output_matches',
            ownedOperand(operand),
            str(layout.identity),
            int(layout.fieldCount!),
          ),
          lines,
        )
        continue
      }
      const lines = block(),
        start = fresh('xml_record_start')
      lines.let(
        start,
        invoke(
          'prepare_composite_output',
          ownedOperand(operand),
          str(layout.identity),
          int(layout.fields.length),
        ),
      )
      let current = start
      for (const [index, field] of layout.fields.entries()) {
        const position = fresh('xml_record_position'),
          cell = fresh('xml_record_field'),
          text = fresh('xml_record_text'),
          next = fresh('xml_record_next')
        lines.let(position, invoke('make_int4_value', int(index)))
        lines.let(cell, invoke('composite_field_at', ownedOperand(operand), position))
        const conversion = field.unknown
          ? field.type === 'pg_catalog.text'
            ? invoke('array_element_to_text', cell)
            : invoke('array_contextual_output', cell)
          : renderTypedOutput(
              scope,
              cell,
              field.type,
              lines,
              field.enum as EnumDefinition | undefined,
            )
        lines.let(text, conversion)
        lines.let(next, invoke('append_composite_output', current, text, bool(index === 0)))
        current = next
      }
      lines.assign(result, invoke('finish_composite_output', current))
      destination.when(
        invoke(
          'composite_output_matches',
          ownedOperand(operand),
          str(layout.identity),
          int(layout.fields.length),
        ),
        lines,
      )
    }
    return result
  }

  const renderXmlValue = (
    scope: LoweringScope,
    original: { name: string; type: string },
    escape: boolean,
    destination: Block,
    definition?: EnumDefinition,
  ): string => {
    let operand = { ...original, type: arrayElementBaseType(original.type) }
    if (isCatalogVectorType(operand.type))
      operand = { ...operand, type: arrayPhysicalType(operand.type)! }
    if (operand.type.startsWith('array:')) {
      const payload = fresh('xml_array_payload'),
        initial = fresh('xml_array_initial'),
        output = fresh('xml_array_output'),
        first = fresh('xml_array_first'),
        index = fresh('xml_array_index'),
        cell = fresh('xml_array_cell'),
        scalar = fresh('xml_array_scalar'),
        part = fresh('xml_array_part'),
        type = arrayElementBaseType(operand.type.slice(6)),
        prefix = rustValuePrefix(rustType(type))
      destination.let(payload, invoke('prepare_array_output', ownedOperand(operand)))
      destination.let(initial, invoke('xml_array_output_initial', ownedOperand(operand)))
      destination.let(first, invoke('make_int4_value', int(0)))
      destination.declare(output, 'TextValue', initial)
      destination.declare(index, 'Int4Value', first)
      const body = block()
      body.let(cell, invoke('array_output_element_at', borrow(payload), index))
      body.let(scalar, invoke(`array_element_to_${prefix}`, cell))
      const rendered = renderXmlValue(scope, { name: scalar, type }, true, body, definition)
      body.let(part, invoke('xml_forest_part', str('element'), bool(true), bool(false), rendered))
      body.assign(output, invoke('xml_element_append', output, part))
      body.assign(index, invoke('array_text_next_index', index))
      destination.loop(invoke('array_output_has_element', borrow(payload), index), body)
      return output
    }
    const output = fresh('xml_scalar_output'),
      rendered = fresh('xml_scalar_rendered'),
      special: Record<string, string> = {
        'pg_catalog.xml': 'xml_to_output_text',
        'pg_catalog.bool': 'xml_value_boolean',
        'pg_catalog.date': 'xml_value_date',
        'pg_catalog."timestamp"': 'xml_value_timestamp',
        'pg_catalog.timestamptz': 'xml_value_timestamptz',
      }
    let conversion: Value
    if (special[operand.type]) conversion = invoke(special[operand.type]!, ownedOperand(operand))
    else if (operand.type === 'pg_catalog.bytea')
      conversion = invoke('xml_value_binary', ownedOperand(operand), setting('xml_binary'))
    else if (anonymousRecordProfile(operand.type))
      conversion = renderAnonymousRecordOutput(scope, operand, destination)
    else {
      const cell = fresh('xml_scalar_cell'),
        prefix = rustValuePrefix(rustType(operand.type))
      destination.let(cell, invoke(`array_element_from_${prefix}`, ownedOperand(operand)))
      conversion = renderTypedOutput(scope, cell, operand.type, destination, definition)
    }
    destination.let(output, conversion)
    destination.let(
      rendered,
      invoke(
        'xml_element_value_escape',
        output,
        bool(escape && operand.type !== 'pg_catalog.xml' && operand.type !== 'pg_catalog.bytea'),
      ),
    )
    return rendered
  }

  const renderArrayOutput = (
    scope: LoweringScope,
    payload: string,
    elementType: string,
    definition: EnumDefinition | undefined,
    destination: Block,
  ): string => {
    const builder = fresh('array_builder'),
      index = fresh('array_index')
    const element = fresh('array_element'),
      scalar = fresh('array_scalar')
    const rendered = fresh('array_rendered'),
      converted = fresh('array_converted')
    const initial = fresh('array_initial'),
      first = fresh('array_first')
    destination.let(initial, invoke('make_array_conversion'))
    destination.let(first, invoke('make_int4_value', int(0)))
    destination.declare(builder, 'ArrayOutputPayload', initial)
    destination.declare(index, 'Int4Value', first)
    const inner = block()
    inner.let(element, invoke('array_output_element_at', borrow(payload), index))
    const base = arrayElementBaseType(elementType)
    let conversion: Value
    if (
      usesTypedRangeOutput(rangeTypeProfile(base) ?? multirangeTypeProfile(base)) ||
      anonymousRecordProfile(base)
    ) {
      conversion = renderTypedOutput(scope, element, base, inner, definition)
    } else if (compositeProfile(base)) {
      inner.let(scalar, invoke('array_element_to_composite', element))
      conversion = emitScalar(
        withLocalInput(scope, {
          name: '__pgsid_array_output_element',
          type: base,
          rustName: scalar,
          rustType: 'CompositeValue',
        }),
        {
          kind: 'composite-to-text',
          type: 'pg_catalog.text',
          operand: {
            kind: 'input',
            name: '__pgsid_array_output_element',
            type: base as ScalarType,
          },
        },
        inner,
        new Set(),
      ).name
    } else if (base.startsWith('array:')) {
      const nested = fresh('array_nested')
      inner.let(scalar, invoke('array_element_to_array', element))
      inner.let(nested, invoke('prepare_array_output', scalar))
      const values = renderArrayOutput(scope, nested, base.slice(6), definition, inner)
      conversion = invoke(
        'finish_array_output',
        nested,
        values,
        bool(arrayElementDelimiter(base.slice(6)) === ';'),
      )
    } else {
      const output = arrayElementOutput(elementType, definition, element, scalar, setting)
      if (output.scalarRequired)
        inner.let(scalar, invoke(`array_element_to_${output.prefix}`, element))
      conversion =
        base === 'pg_catalog.jsonb'
          ? invoke('jsonb_text_context', scalar, setting('server_utf8'))
          : output.conversion
    }
    inner.let(rendered, conversion)
    inner.let(converted, invoke('array_element_from_text', rendered))
    inner.assign(builder, invoke('append_array_conversion', builder, converted, bool(true)))
    inner.assign(index, invoke('array_text_next_index', index))
    destination.loop(invoke('array_output_has_element', borrow(payload), index), inner)
    const arguments_ = fresh('array_output_arguments')
    destination.let(
      arguments_,
      invoke('array_conversion_arguments', builder, str('pg_catalog.text'), int(8)),
    )
    return arguments_
  }

  const renderStoredTsquery = (scope: LoweringScope, input: OperandLike, lines: Block): string => {
    if (scope.tsqueryStorage === null)
      throw new UnsupportedCheckRustExpression(
        'Stored tsquery container input requires captured query trees',
      )
    const { plan, index } = scope.tsqueryStorage,
      result = fresh('tsquery_storage_value'),
      nullness = fresh('tsquery_storage_nullness')
    lines.let(result, invoke('tsquery_from_captured_text', input, borrow(plan), index))
    lines.let(nullness, invoke('tsquery_is_null', cloned(result)))
    lines.assign(index, invoke('advance_tsquery_storage', nullness, index))
    return result
  }
  const applyTsvectorStorage = (scope: LoweringScope, input: string, lines: Block): string => {
    if (scope.tsvectorStorage === null) return input
    const result = fresh('tsvector_storage_value'),
      nullness = fresh('tsvector_storage_nullness')
    const { plan, index } = scope.tsvectorStorage
    lines.let(result, invoke('apply_tsvector_storage', input, borrow(plan), index))
    lines.let(nullness, invoke('tsvector_is_null', cloned(result)))
    lines.assign(index, invoke('advance_tsvector_storage', nullness, index))
    return result
  }
  const portableComparison = (
    type: string,
    signature: string | null | undefined,
  ): string | null => {
    if (type === 'pg_catalog.tsquery' && signature === arrayElementComparison(type)?.comparator)
      return 'tsquery_order'
    if (type === 'pg_catalog.tsvector' && signature === arrayElementComparison(type)?.comparator)
      return 'tsvector_order'
    if (
      isRangeType(type) &&
      signature === builtinTypeComparison('pg_catalog.int4range')?.comparator
    )
      return 'range_order'
    if (
      isMultirangeType(type) &&
      signature === builtinTypeComparison('pg_catalog.int4multirange')?.comparator
    )
      return 'multirange_order'
    return null
  }
  const renderArrayInputElement = (
    scope: LoweringScope,
    elementType: string,
    definition: EnumDefinition | undefined,
    event: string,
    stored: boolean,
    destination: Block,
    moneyLiterals?: readonly { text: string; units: string }[],
    inputConversion?: EvalExpression,
    used?: Set<string>,
    xmlStorage = false,
  ): string => {
    const family = arrayElementFamily(elementType)
    if (family === null)
      throw new UnsupportedCheckRustExpression('Missing array input element carrier')
    if (isCatalogVectorType(elementType) && !inputConversion) {
      const signature = builtinTypeIO(elementType)?.input
      const input = signature ? builtinMetadata(signature) : null
      if (
        input?.kind !== 'function' ||
        input.result !== elementType ||
        input.args.join(',') !== 'pg_catalog.cstring' ||
        !input.strict ||
        input.returnsSet
      )
        throw new UnsupportedCheckRustExpression(
          'Vector array input requires its catalog I/O identity',
        )
      const value = fresh('vector_array_input')
      const element = fresh('vector_array_element')
      destination.let(
        value,
        invoke(
          'catalog_vector_from_text',
          event,
          bool(elementType === 'pg_catalog.oidvector'),
          identifierReading(elementType, { stored }),
        ),
      )
      destination.let(element, invoke('array_element_from_array', value))
      return element
    }
    if (family === 41 || family === 44 || inputConversion) {
      if (!inputConversion || !used)
        throw new UnsupportedCheckRustExpression(
          'Nested array text input requires its element conversion plan',
        )
      const value = emitScalar(
        withLocalInput(
          {
            ...scope,
            validity: null,
            storedArrayInput: stored,
            storedArrayXmlStorage: scope.storedArrayXmlStorage || xmlStorage,
            storedArrayMoneyLiterals: stored ? moneyLiterals : undefined,
            preparing: false,
          },
          {
            name: '__pgsid_array_text_element',
            type: 'pg_catalog.text',
            rustName: event,
            rustType: 'TextValue',
          },
        ),
        inputConversion,
        destination,
        used,
      )
      if (value.type !== elementType)
        throw new UnsupportedCheckRustExpression(
          'Nested array input requires its matching base carrier',
        )
      const result = fresh('nested_array_input_element')
      destination.let(
        result,
        invoke(`array_element_from_${rustValuePrefix(rustType(elementType))}`, ownedOperand(value)),
      )
      return result
    }
    const prefix = rustValuePrefix(rustType(elementType))
    const element = fresh('array_input_element')
    if (family <= 3) {
      destination.let(element, invoke('array_integer_text_element', event, int(family)))
      return element
    }
    const utf8 = setting('server_utf8')
    let scalar: Value
    if (family === 6)
      scalar = invoke(
        'scalar_enum_from_text',
        event,
        str(definition!.values.join('\0')),
        int(definition!.values.length),
        str(formatSqlTypeBe(elementType)),
      )
    else if (family === 8)
      scalar =
        elementType === 'pg_catalog.name' && !stored
          ? invoke('name_from_text_context', event, setting('identifier_limit'), utf8)
          : event
    else if (family === 9) scalar = invoke('scalar_boolean_from_text', event)
    else if (family === 10) scalar = invoke('scalar_numeric_from_text', event)
    else if (family === 13)
      scalar = invoke(`${elementType === 'pg_catalog.cidr' ? 'cidr' : 'network'}_from_text`, event)
    else if (family === 33 && isOidAliasType(elementType)) {
      scalar = oidAliasFromText(event, elementType, identifierReading(elementType, { stored }))
    } else if (['oid', 'xid', 'cid', 'xid8', 'tid'].includes(prefix)) {
      scalar = invoke(`${prefix}_from_text`, event, identifierReading(elementType, { stored }))
    } else if (family === 32) {
      scalar = invoke('internal_char_from_text_context', event, utf8)
    } else if (family === 31 && stored && moneyLiterals?.length) {
      scalar = invoke(
        'money_from_captured_text',
        event,
        str(moneyLiterals.map((value) => value.text).join('\0')),
        str(moneyLiterals.map((value) => value.units).join('\0')),
        int(moneyLiterals.length),
      )
    } else if (family === 31) {
      scalar = invoke('money_from_text_context', event, setting('money_locale_c'))
    } else if (family === 40) {
      if (!stored) requiresRegex = true
      scalar = stored
        ? invoke('jsonpath_from_stored_text', event)
        : invoke('jsonpath_from_text', event, utf8)
    } else if (family === 48) {
      if (stored) {
        const captured = renderStoredTsquery(scope, event, destination)
        destination.let(element, invoke('array_element_from_tsquery', captured))
        return element
      }
      scalar = invoke('tsquery_from_text_context', event, utf8)
    } else if (family === 47) {
      scalar = invoke(
        stored ? 'tsvector_from_stored_text_context' : 'tsvector_from_text_context',
        event,
        utf8,
      )
    } else if (family === 46) {
      scalar = invoke('aclitem_from_text_context', event, setting('identifier_limit'), utf8)
    } else if (family === 45) {
      scalar =
        xmlStorage || scope.storedArrayXmlStorage
          ? invoke('xml_from_storage_text', event)
          : stored
            ? invoke('xml_from_rendered_text', event)
            : invoke('xml_from_text_context', event, setting('xml_option'), utf8)
    } else if (family === 23) {
      scalar = invoke(
        'interval_from_text_context',
        event,
        stored ? int(0) : setting('interval_style'),
      )
    } else if (family === 43) {
      const multi = builtinMultirangeType(arrayElementBaseType(elementType))!
      scalar = rangeTextInput(
        event,
        multi,
        multi.multirange,
        setting,
        stored ? 'stored' : 'input',
        failureOnly(scope, event),
      )
    } else if (family === 42) {
      const range = builtinRangeType(arrayElementBaseType(elementType))!
      scalar = rangeTextInput(
        event,
        range,
        null,
        setting,
        stored ? 'stored' : 'input',
        failureOnly(scope, event),
      )
    } else if (isCalendarType(elementType))
      scalar = calendarTextInput(elementType, event, setting, stored, failureOnly(scope, event))
    else scalar = invoke(`${prefix}_from_text`, event)

    if (family === 12)
      scalar =
        scope.jsonPopulateInput?.text === event
          ? invoke('json_populate_array_jsonb', cloned(scope.jsonPopulateInput.input), event, utf8)
          : invoke('jsonb_from_text_context', event, utf8)
    if (
      scope.jsonPopulateInput?.text === event &&
      scope.jsonPopulateInput.arrayModifier !== undefined
    ) {
      const modifier = scope.jsonPopulateInput.arrayModifier
      if (family === 14)
        scalar = invoke(
          'bit_from_text_modifier',
          event,
          int(modifier),
          bool(elementType === 'pg_catalog.varbit'),
          utf8,
        )
      if (family === 23) {
        const fields = fresh('array_interval_fields')
        destination.let(fields, invoke('make_int4_value', int(Math.floor(modifier / 65536))))
        scalar = invoke(
          'interval_from_text_fields_context',
          event,
          fields,
          setting('interval_style'),
        )
      }
    }
    const value = fresh('array_input_scalar')
    destination.let(value, scalar)
    const applied =
      family === 47 && stored ? applyTsvectorStorage(scope, value, destination) : value
    destination.let(element, invoke(`array_element_from_${prefix}`, applied))
    return element
  }
  const renderJsonPopulateFields = (
    scope: LoweringScope,
    initial: string,
    profile: CompositeProfile,
    conversion: Extract<EvalExpression, { kind: 'text-to-composite' }>,
    destination: Block,
    used: Set<string>,
    softFailureOnly: boolean,
  ): string => {
    const definition = profile.graph.definitions.find((n) => n.identity === profile.identity)!
    const utf8 = setting('server_utf8')
    const bindPopulate = (source: Value): string => {
      const name = fresh('json_populate')
      destination.let(name, source)
      return name
    }
    let state = initial
    for (const [index, field] of definition.fields.entries()) {
      const type = compositeFieldType(profile, field.type),
        declared = profile.graph.definitions.find((n) => n.identity === field.type),
        physical = compositePhysicalType(profile, field.type)
      if (!type || !declared || !physical)
        throw new UnsupportedCheckRustExpression(
          'JSON record fields require captured input carriers',
        )
      state = bindPopulate(invoke('json_populate_select', state, str(field.name)))
      const next = fresh('json_populate_next'),
        text = fresh('json_populate_text'),
        current = fresh('json_populate_input'),
        base = fresh('json_populate_base'),
        hard = fresh('json_populate_hard'),
        status = fresh('json_populate_preparation'),
        cell = fresh('json_populate_field'),
        kind = rustType(type),
        prefix = rustValuePrefix(kind),
        prepared = block(),
        lines = block()
      const domainInput = { lines: prepared, status }
      let arrayModifier = field.typeMod
      let modifierType = declared
      const modifierTypes = new Set<string>()
      while (!modifierTypes.has(modifierType.identity)) {
        modifierTypes.add(modifierType.identity)
        if (modifierType.baseTypeMod !== -1) arrayModifier = modifierType.baseTypeMod
        const next = modifierType.base ?? modifierType.element
        const nextType = next && profile.graph.definitions.find((n) => n.identity === next)
        if (!nextType) break
        modifierType = nextType
      }
      const populateInput = {
        input: current,
        text,
        base,
        ...(arrayModifier >= 0 ? { arrayModifier } : {}),
      }
      let unavailable = false
      try {
        const name =
          declared.kind === 'd'
            ? 'domain_in'
            : physical.kind === 'e'
              ? 'enum_in'
              : physical.kind === 'c'
                ? 'record_in'
                : physical.element && !isCatalogVectorType(arrayElementBaseType(type))
                  ? 'array_in'
                  : null
        const selected = name
          ? builtinCallables().find(
              (n) =>
                n.kind === 'function' &&
                n.schema === 'pg_catalog' &&
                n.name === name &&
                n.args[0] === 'pg_catalog.cstring',
            )
          : null
        const expected = selected
          ? callableIdentity(selected)
          : (rangeTypeInput(type) ?? builtinTypeIO(type)?.input)
        if (!expected || declared.input !== expected)
          throw new UnsupportedCheckRustExpression('Unavailable selected field input callback')
        const value = emitScalar(
          withLocalInput(
            {
              ...scope,
              validity: null,
              domainInput,
              preparing: false,
              jsonPopulateHardError: hard,
              jsonPopulateInput: populateInput,
              failureOnlyText: softFailureOnly ? text : null,
              storedArrayInput: false,
              storedArrayXmlStorage: false,
            },
            {
              name: '__pgsid_composite_text_field',
              type: 'pg_catalog.text',
              rustName: text,
              rustType: 'TextValue',
            },
          ),
          conversion.conversions[index]!,
          lines,
          used,
        )
        lines.let(cell, invoke(`array_element_from_${prefix}`, ownedOperand(value)))
      } catch (error) {
        if (!(error instanceof UnsupportedCheckRustExpression)) throw error
        unavailable = true
        prepared.rollback({ position: 0 })
        lines.rollback({ position: 0 })
      }
      const container = type.startsWith('array:')
          ? 1
          : compositeProfile(arrayElementBaseType(type))
            ? 2
            : 0,
        quoted = ['pg_catalog."json"', 'pg_catalog.jsonb'].includes(arrayElementBaseType(type)),
        finished = fresh('json_populate_finished'),
        result = fresh('json_populate_value'),
        accepted = fresh('json_populate_cell'),
        // The field's conversion reads the base value and the text only where it needs them.
        needsBase = prepared.references(base) || lines.references(base),
        needsText = prepared.references(text) || lines.references(text)
      destination.declare(result, kind, invoke(`${prefix}_unknown`))
      destination.declare(hard, 'CheckOutcome', invoke('json_populate_begin_hard'))
      destination.when(invoke('json_populate_should_convert', borrow(state)), (convert) => {
        convert.let(current, invoke('json_populate_current', borrow(state)))
        if (needsBase) convert.let(base, invoke('json_populate_base_current', borrow(state)))
        if (unavailable) {
          convert.let(
            cell,
            invoke('json_populate_unavailable', current, bool(declared.kind === 'd')),
          )
          convert.let(status, invoke('json_populate_begin_hard'))
        } else {
          if (needsText)
            convert.let(
              text,
              invoke(
                'json_populate_scalar_text',
                cloned(current),
                bool(quoted),
                int(container),
                utf8,
              ),
            )
          convert.declare(status, 'CheckOutcome', invoke('json_populate_begin_hard'))
          convert.append(prepared)
          convert.append(lines)
        }
        convert.let(finished, invoke('finish_domain_conversion', cell, status))
        convert.assign(result, invoke(`array_element_to_${prefix}`, finished))
      })
      destination.let(
        accepted,
        invoke(`array_element_from_${prefix}`, ownedOperand({ name: result, type })),
      )
      destination.let(next, invoke('json_populate_accept', state, accepted, hard))
      state = next
    }
    return state
  }
  const renderJsonPopulateDomain = (
    scope: LoweringScope,
    state: string,
    conversion: Extract<EvalExpression, { kind: 'domain-cast' }>,
    destination: Block,
    used: Set<string>,
  ): string => {
    const value = fresh('json_populate_domain_value'),
      result = fresh('json_populate_domain_result'),
      hard = fresh('json_populate_domain_hard'),
      status = fresh('json_populate_domain_preparation'),
      cell = fresh('json_populate_domain_cell'),
      finished = fresh('json_populate_domain_finished'),
      next = fresh('json_populate_domain_next'),
      prepared = block(),
      lines = block(),
      name = '__pgsid_json_populate_domain'
    const replace = (node: EvalExpression): EvalExpression =>
      node.kind === 'domain-cast'
        ? { ...node, operand: replace(node.operand) }
        : { kind: 'input', type: conversion.type, name }
    const domainInput = { lines: prepared, status }
    const converted = emitScalar(
      withLocalInput(
        {
          ...scope,
          validity: null,
          domainInput,
          preparing: false,
          jsonPopulateHardError: hard,
          jsonPopulateInput: null,
        },
        { name, type: conversion.type, rustName: value, rustType: 'CompositeValue' },
      ),
      replace(conversion),
      lines,
      used,
    )
    if (converted.type !== conversion.type)
      throw new UnsupportedCheckRustExpression(
        'JSON root domain requires its populated record carrier',
      )
    destination.declare(result, 'CompositeValue', invoke('composite_unknown'))
    destination.declare(hard, 'CheckOutcome', invoke('json_populate_begin_hard'))
    destination.when(invoke('json_populate_domain_ready', borrow(state)), (ready) => {
      ready.let(value, invoke('json_populate_domain_value', borrow(state)))
      ready.declare(status, 'CheckOutcome', invoke('json_populate_begin_hard'))
      ready.append(prepared)
      ready.append(lines)
      ready.let(cell, invoke('array_element_from_composite', ownedOperand(converted)))
      ready.let(finished, invoke('finish_domain_conversion', cell, status))
      ready.assign(result, invoke('array_element_to_composite', finished))
    })
    destination.let(next, invoke('json_populate_accept_domain', state, result, hard))
    return next
  }
  const literalsRead = new Map<
    string,
    { scope: LoweringScope; settings: SettingOperands; value: { name: string; type: string } }[]
  >()
  // A literal's value, computed in the literal preparation, which runs before anything else. One
  // read before under the same settings and in the same way is not computed again.
  const readLiteral = (
    scope: LoweringScope,
    node: EvalExpression,
    used: Set<string>,
  ): { name: string; type: string } => {
    const text = JSON.stringify(node, (_, part: unknown) =>
      typeof part === 'bigint' ? `${part}n` : part,
    )
    const alike = (read: LoweringScope): boolean =>
      (Object.keys(scope) as (keyof LoweringScope)[]).every(
        (key) =>
          ['preparation', 'preparing', 'validity', 'constantOperand'].includes(key) ||
          read[key] === scope[key],
      )
    const read = literalsRead.get(text) ?? []
    const known = read.find((item) => item.settings === routineSettings && alike(item.scope))
    if (known) return known.value
    const value = emitScalar(
      { ...scope, valueLiteral: true, preparing: true },
      node,
      literalLines,
      used,
    )
    const prefix = rustValuePrefix(rustType(value.type))
    const name = fresh(`${prefix}_literal`)
    declareConstant(name, rustType(value.type), invoke(`${prefix}_unknown`))
    literalLines.assign(name, value.name)
    const result = { name, type: value.type }
    literalsRead.set(text, [...read, { scope, settings: routineSettings, value: result }])
    return result
  }
  // The literals the parser computes, read in its order before the tree, which reads each where
  // it stands.
  const parsedLiteralValues = new Map<EvalExpression, { name: string; type: string }>()
  const readParsedLiterals = (root: EvalBoolExpression, used: Set<string>): void => {
    if (root.kind === 'parse-error' || !('literals' in root)) return
    for (const literal of root.literals ?? [])
      if (!parsedLiteralValues.has(literal))
        parsedLiteralValues.set(
          literal,
          emitScalar(
            { ...rootScope, validity: null, valueLiteral: true, preparing: true },
            literal,
            literalLines,
            used,
          ),
        )
  }
  const emitScalar = (
    scope: LoweringScope,
    node: EvalExpression,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    return emitScalarWithValidity(
      scope.validity !== null && constantScalarExpression(node)
        ? { ...scope, validity: null }
        : scope,
      node,
      bindings,
      used,
    )
  }
  // The settings a SQL function's body runs under: those its SET clause entries give, in order,
  // over those in force where it is called.
  const appliedSettings = (entries: readonly string[]): SettingOperands => {
    const outer = routineSettings
    const applied = new Map(outer)
    const operand = (name: SettingName): OperandLike => applied.get(name) ?? settingBinding(name)
    for (const entry of entries) {
      const given = routineSetting(entry)
      if (given === null)
        throw new UnsupportedCheckRustExpression('A setting the evaluator does not model')
      if ('dateStyle' in given) {
        // What the entry leaves out is kept from the DateStyle in force.
        const { format, order } = given.dateStyle
        const kept = order === 'kept' ? operand('date_order') : int(dateOrderCode(order))
        const output = derived(
          'setting_date_style',
          int(dateFormatCode(format)),
          format === 'kept' ? operand('date_output') : int(0),
          kept,
        )
        applied.set('date_order', kept).set('date_output', output)
        continue
      }
      // The server's encoding has to be one this encoding is converted to.
      if (given.settings.clientEncoding !== undefined) {
        applied.set('client_utf8', operand('server_known'))
        continue
      }
      for (const name of settingNames)
        if (settingParameter(name).settings.some((item) => Object.hasOwn(given.settings, item)))
          applied.set(name, settingLiteral(settingArguments([name], given.settings)[0]!))
    }
    return applied
  }
  const emitScalarWithValidity = (
    scope: LoweringScope,
    node: EvalExpression,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    // A SQL function's body runs under the settings its SET clause entries give over those in
    // force, and an argument in it under the caller's: the settings this lowering reads change
    // for the node's operand alone.
    if (node.kind === 'routine-settings' || node.kind === 'caller-settings') {
      const current = routineSettings
      const entered = node.kind === 'routine-settings' ? null : callerSettings.pop()
      if (entered === undefined)
        throw new UnsupportedCheckRustExpression('An argument outside the call it is passed to')
      if (node.kind === 'routine-settings') {
        const applied = appliedSettings(node.settings)
        callerSettings.push(current)
        routineSettings = applied
      } else routineSettings = entered!
      try {
        return emitScalar(scope, node.operand, bindings, used)
      } finally {
        routineSettings = current
        if (node.kind === 'routine-settings') callerSettings.pop()
        else callerSettings.push(entered!)
      }
    }
    // A CHECK runs this SQL-bodied call as its inlined body, so the escape translation can raise
    // before the regex call's collation and strictness apply.
    if (
      node.kind === 'call' &&
      node.call.kind === 'function' &&
      node.call.signature === similarSubstringSignature &&
      node.operands.length === 3
    )
      return emitScalarWithValidity(
        scope,
        {
          kind: 'call',
          call: { ...node.call, signature: regexSubstringSignature },
          operands: [
            node.operands[0]!,
            {
              kind: 'call',
              call: {
                kind: 'function',
                signature: similarEscapeSignature,
                type: 'pg_catalog.text',
                collation: 'C',
              },
              operands: [node.operands[1]!, node.operands[2]!],
            },
          ],
        },
        bindings,
        used,
      )
    const read = scope.valueLiteral ? undefined : parsedLiteralValues.get(node)
    if (read) return read
    if (
      !scope.valueLiteral &&
      (node.kind === 'interval-literal' ||
        node.kind === 'array-text-literal' ||
        (node.kind === 'text-to-numeric' && node.literal === true) ||
        (node.kind === 'text-to-integer' && node.literal === true) ||
        (node.kind === 'text-to-enum' && node.literal === true) ||
        (node.kind === 'text-to-boolean' && node.literal === true) ||
        (node.kind === 'text-to-vector' && node.literal === true) ||
        (node.kind === 'text-to-range' && node.literal === true) ||
        (node.kind === 'text-to-multirange' && node.literal === true) ||
        (node.kind === 'text-to-composite' && node.literal === true) ||
        (node.kind === 'certain' &&
          (node.expression.kind === 'point' ||
            node.expression.kind === 'range' ||
            node.expression.kind === 'multirange' ||
            node.expression.kind === 'json' ||
            node.expression.kind === 'jsonb' ||
            node.expression.kind === 'jsonpath' ||
            node.expression.kind === 'xml' ||
            (node.expression.kind === 'temporal' &&
              (node.expression.type === 'pg_catalog."interval"' ||
                node.expression.type === 'pg_catalog."time"' ||
                node.expression.type === 'pg_catalog.timetz'))) &&
          node.expression.value !== null))
    )
      return readLiteral(scope, node, used)
    const callable =
      node.kind === 'call' && node.call.signature !== null
        ? builtinMetadata(node.call.signature)
        : null
    const implementation =
      callable?.kind === 'operator' ? builtinMetadata(callable.implementation) : callable
    if (
      (scope.constantOperand ||
        node.kind === 'array-quantifier' ||
        (implementation !== null &&
          (isArrayComparison(implementation) ||
            isXmlPreparationCallable(implementation) ||
            isRecordComparison(implementation) ||
            isArrayExtremum(implementation) ||
            isArrayBucket(implementation) ||
            isArrayHash(implementation) ||
            isRecordHash(implementation)))) &&
      !scope.preparing &&
      node.kind !== 'certain' &&
      constantScalarExpression(node)
    ) {
      const value = emitScalar({ ...scope, preparing: true }, node, scope.preparation, used)
      const kind = rustType(value.type)
      const prefix = rustValuePrefix(kind)
      const name = fresh('prepared_operand')
      declareConstant(name, kind, invoke(`${prefix}_unknown`))
      scope.preparation.assign(name, ownedOperand(value))
      carryPreparedRequirement(name, value, scope.preparation)
      return { name, type: value.type }
    }
    let value: { name: string; type: string }
    if (
      node.kind === 'call' &&
      implementation?.kind === 'function' &&
      implementation.schema === 'pg_catalog' &&
      (((implementation.name === 'int4_avg_combine' ||
        ['int2_avg_accum', 'int2_avg_accum_inv', 'int4_avg_accum', 'int4_avg_accum_inv'].includes(
          implementation.name,
        )) &&
        implementation.args.length === 2 &&
        implementation.args[0] === 'pg_catalog._int8' &&
        ['pg_catalog._int8', 'pg_catalog.int2', 'pg_catalog.int4'].includes(
          implementation.args[1]!,
        ) &&
        implementation.result === 'pg_catalog._int8') ||
        ([
          'float4_accum',
          'float8_accum',
          'float8_regr_accum',
          'float8_combine',
          'float8_regr_combine',
        ].includes(implementation.name) &&
          implementation.args[0] === 'pg_catalog._float8' &&
          implementation.result === 'pg_catalog._float8'))
    ) {
      const initial = fresh('aggregate_argument_valid'),
        validity = fresh('aggregate_argument_validity')
      bindings.let(initial, invoke('make_bool_value', bool(true)))
      bindings.declare(validity, 'CheckOutcome', invoke('check_from_bool', initial))
      const outer = scope.validity
      const result = emitScalarInner({ ...scope, validity }, node, bindings, used)
      const name = fresh('aggregate_context_result')
      bindings.let(name, invoke('array_constructor_from_validity', ownedOperand(result), validity))
      if (outer !== null) {
        bindings.assign(outer, invoke('array_validity_finish', outer, validity))
        appendValidityRequirement(outer, validity, diagnostics.reference(validity), bindings)
      }
      value = { name, type: result.type }
    } else value = emitScalarInner(scope, node, bindings, used)
    appendArrayValidity(
      scope,
      value,
      node.kind === 'call'
        ? bool(true)
        : node.kind === 'array-constructor'
          ? bool(false)
          : cannotFail((context) => rustScalarOwnCanFail(node, context)),
      bindings,
    )
    if (scope.preparing) {
      const prefix = rustValuePrefix(rustType(value.type))
      const nullness = fresh('prepared_value_nullness')
      const state = fresh('prepared_value_state')
      bindings.let(nullness, invoke(`${prefix}_is_null`, ownedOperand(value)))
      bindings.let(
        state,
        invoke(
          'array_value_validity',
          nullness,
          node.kind === 'certain' || scope.valueLiteral
            ? bool(false)
            : cannotFail((context) => rustScalarOwnCanFail(node, context)),
        ),
      )
      const requirement = diagnostics.reason(value, bindings)
      finishPreparation(state, bindings, requirement)
    }
    return value
  }
  const emitPreparedOperand = (
    scope: LoweringScope,
    node: EvalExpression,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    return emitScalar({ ...scope, constantOperand: true }, node, bindings, used)
  }
  const prepareCompositeOperand = (scope: LoweringScope, operand: EvalExpression): void => {
    const start = constantBindings.length
    emitPreparedOperand({ ...scope, validity: null }, operand, block(), new Set())
    for (const binding of constantBindings.slice(start)) {
      const nullness = fresh('discarded_field_nullness'),
        status = fresh('discarded_field_preparation')
      scope.preparation.let(nullness, preparedBindingNullness(binding))
      scope.preparation.let(status, invoke('array_value_validity', nullness, bool(true)))
      finishPreparation(status, scope.preparation)
    }
  }
  // The comparator calls a sort orders rows by, which it reads only the sign of.
  const signCalls = new WeakSet<object>()
  // The scans that hold each row they yield in a buffer, for a set operation to read, and the
  // types of the row's cells.
  const collectors = new WeakMap<object, { buffer: string; types: string[] }>()
  // A container the catalog stored, or one whose array storage was captured, is computed as any
  // other and then takes the storage the capture describes, or loses what it had.
  const emitScalarInner = (
    scope: LoweringScope,
    node: EvalExpression,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    if (!(
      (node.kind === 'array-text-literal' ||
        node.kind === 'text-to-composite' ||
        node.kind === 'text-to-range' ||
        node.kind === 'text-to-multirange' ||
        node.kind === 'array-constructor') &&
      (('origin' in node && node.origin === 'stored') || node.arrayStorage !== undefined)
    ))
      return emitScalarNode(scope, node, bindings, used)
    const bindValue = (value: Value): string => bindings.bind('value', value)
    const value = emitScalarNode(scope, node, bindings, used)
    const prefix = rustValuePrefix(rustType(value.type)),
      cell = bindValue(invoke(`array_element_from_${prefix}`, ownedOperand(value)))
    let restored: string
    if (
      node.arrayStorage !== undefined &&
      node.arrayStorage.every(
        (entry) =>
          entry &&
          /^(?:\/(?:0|[1-9]\d*))*$/u.test(entry.path) &&
          Number.isInteger(entry.dimensions) &&
          entry.dimensions >= 0 &&
          entry.dimensions <= 6 &&
          Number.isInteger(entry.elements) &&
          entry.elements >= 0 &&
          entry.elements <= 2147483647 &&
          typeof entry.nullBitmap === 'boolean',
      )
    ) {
      let plan = bindValue(invoke('make_array_storage_plan'))
      for (const entry of node.arrayStorage) {
        plan = bindValue(
          invoke(
            'append_array_storage',
            plan,
            str(entry.path),
            int(entry.dimensions),
            int(entry.elements),
            bool(entry.nullBitmap),
          ),
        )
      }
      restored = bindValue(invoke('apply_array_storage', cell, borrow(plan)))
    } else
      restored = bindValue(
        invoke(`${node.arrayStorage === undefined ? 'forget' : 'discard'}_array_storage`, cell),
      )
    return { name: bindValue(invoke(`array_element_to_${prefix}`, restored)), type: value.type }
  }
  const emitScalarNode = (
    scope: LoweringScope,
    node: EvalExpression,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    const bindValue = (value: Value): string => bindings.bind('value', value)
    if (
      (node.kind === 'array-text-literal' ||
        node.kind === 'text-to-composite' ||
        node.kind === 'text-to-range' ||
        node.kind === 'text-to-multirange') &&
      node.tsqueryStorage !== undefined
    ) {
      const { tsqueryStorage, ...plain } = node
      let plan = bindValue(invoke('make_tsquery_storage_plan'))
      const initial = bindValue(invoke('make_int4_value', int(0))),
        index = fresh('tsquery_storage_index')
      bindings.declare(index, 'Int4Value', initial)
      for (const entry of tsqueryStorage) {
        if (!validTsqueryConstantStorage(entry))
          throw new UnsupportedCheckRustExpression('Invalid tsquery container storage metadata')
        let payload = bindValue(invoke('make_tsquery_payload', int(entry.nativeBytes)))
        for (const node of entry.nodes)
          payload = bindValue(
            invoke(
              'tsquery_append_node',
              payload,
              int(node.kind),
              str(node.text),
              int(node.weight),
              bool(node.prefix),
              int(node.distance),
              int(node.left),
              int(node.right),
            ),
          )
        const value = bindValue(invoke('make_tsquery_value', payload))
        plan = bindValue(invoke('append_tsquery_storage', plan, value))
      }
      const decoded = emitScalarInner(
          { ...scope, tsqueryStorage: { plan, index } },
          plain,
          bindings,
          used,
        ),
        prefix = rustValuePrefix(rustType(decoded.type)),
        cell = bindValue(invoke(`array_element_from_${prefix}`, ownedOperand(decoded))),
        finished = bindValue(invoke('finish_tsquery_storage', cell, borrow(plan), index))
      return {
        name: bindValue(invoke(`array_element_to_${prefix}`, finished)),
        type: decoded.type,
      }
    }
    if (
      (node.kind === 'array-text-literal' ||
        node.kind === 'text-to-composite' ||
        node.kind === 'text-to-range' ||
        node.kind === 'text-to-multirange') &&
      node.tsvectorStorage !== undefined
    ) {
      const { tsvectorStorage, ...plain } = node
      let plan = bindValue(invoke('make_tsvector_storage_plan'))
      const initial = bindValue(invoke('make_int4_value', int(0))),
        index = fresh('tsvector_storage_index')
      bindings.declare(index, 'Int4Value', initial)
      for (const entry of tsvectorStorage) {
        if (
          !Number.isInteger(entry.nativeBytes) ||
          !Number.isInteger(entry.lexemeCount) ||
          entry.nativeBytes < 8 ||
          entry.nativeBytes > 1073741823 ||
          entry.lexemeCount < 0 ||
          entry.lexemeCount > 1048575
        )
          throw new UnsupportedCheckRustExpression('Invalid tsvector container storage metadata')
        plan = bindValue(
          invoke('append_tsvector_storage', plan, int(entry.nativeBytes), int(entry.lexemeCount)),
        )
      }
      const decoded = emitScalarInner(
          { ...scope, tsvectorStorage: { plan, index } },
          plain,
          bindings,
          used,
        ),
        prefix = rustValuePrefix(rustType(decoded.type))
      const cell = bindValue(invoke(`array_element_from_${prefix}`, ownedOperand(decoded)))
      const finished = bindValue(invoke('finish_tsvector_storage', cell, borrow(plan), index))
      return {
        name: bindValue(invoke(`array_element_to_${prefix}`, finished)),
        type: decoded.type,
      }
    }
    if (node.kind === 'xml-constructor') {
      const operands = node.operands.map((operand) => emitScalar(scope, operand, bindings, used))
      const utf8 = setting('server_utf8')
      if (node.operation === 'element' || node.operation === 'forest') {
        const validity = fresh('xml_argument_validity'),
          valid = bindValue(invoke('make_bool_value', bool(true))),
          initial = bindValue(invoke('check_from_bool', valid)),
          empty =
            node.operation === 'element' ? bindValue(invoke('make_text_value', str(''))) : null,
          missing = bindValue(invoke('text_null')),
          attributes = fresh('xml_attributes'),
          content = fresh('xml_content')
        bindings.declare(validity, 'CheckOutcome', initial)
        if (empty) bindings.declare(attributes, 'TextValue', empty)
        bindings.declare(content, 'TextValue', missing)
        for (const operand of operands) {
          const nullness = bindValue(
              invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
            ),
            state = bindValue(invoke('array_value_validity', nullness, bool(true)))
          bindings.assign(validity, invoke('array_validity_finish', validity, state))
        }
        for (const [index, operand] of operands.entries()) {
          let leaf = arrayElementBaseType(operand.type)
          while (leaf.startsWith('array:')) leaf = arrayElementBaseType(leaf.slice(6))
          const named = node.named?.[index],
            attribute = node.operation === 'element' && !!named,
            definition = node.inputEnums?.find((d) => enumType(d) === leaf),
            text = renderXmlValue(scope, operand, !attribute, bindings, definition),
            part = named
              ? bindValue(
                  invoke(
                    attribute ? 'xml_element_attribute' : 'xml_forest_part',
                    str(named.name),
                    bool(named.mapped),
                    bool(named.implicit),
                    text,
                    ...(attribute ? [utf8] : []),
                  ),
                )
              : text,
            destination = attribute ? attributes : content
          bindings.assign(destination, invoke('xml_element_append', destination, part))
        }
        return {
          name: bindValue(
            node.operation === 'element'
              ? invoke(
                  'xml_element_finish',
                  str(node.name ?? ''),
                  bool(node.mapped === true),
                  attributes,
                  content,
                  validity,
                )
              : invoke('xml_forest_finish', content, validity),
          ),
          type: node.type,
        }
      }
      if (node.operation === 'concat') {
        const initial = bindValue(invoke('xml_concat_begin')),
          state = fresh('xml_concat')
        bindings.declare(state, 'XmlConcatState', initial)
        for (const operand of operands)
          bindings.assign(state, invoke('xml_concat_append', state, ownedOperand(operand)))
        return { name: bindValue(invoke('xml_concat_finish', state)), type: node.type }
      }
      if (node.operation === 'root')
        return {
          name: bindValue(
            invoke(
              'xml_root',
              ownedOperand(operands[0]!),
              ownedOperand(operands[1]!),
              int(node.standalone ?? 3),
            ),
          ),
          type: node.type,
        }
      const content = operands[0] ? ownedOperand(operands[0]) : bindValue(invoke('text_null'))
      return {
        name: bindValue(
          invoke(
            'xml_make_processing_instruction',
            str(node.name ?? ''),
            content,
            bool(operands.length === 1),
            bool(node.mapped === true),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'xml-operation') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const value = ownedOperand(operand),
        utf8 = setting('server_utf8')
      const option =
        node.mode === undefined ? setting('xml_option') : int(node.mode === 'document' ? 1 : 2)
      const helper =
        node.operation === 'text'
          ? invoke('xml_to_text', value)
          : node.operation === 'document'
            ? invoke('xml_is_document_context', value, utf8)
            : node.operation === 'serialize'
              ? invoke('xml_serialize_context', value, option, bool(node.indent === true), utf8)
              : node.operation === 'cast' && scope.storedArrayInput
                ? invoke(
                    scope.storedArrayXmlStorage
                      ? 'xml_from_storage_text'
                      : 'xml_from_rendered_text',
                    value,
                  )
                : invoke('xml_from_text_context', value, option, utf8)
      const result = { name: bindValue(helper), type: node.type }
      if (node.operation === 'text') diagnostics.flow(result, [operand], bindings)
      return result
    }
    if (node.kind === 'range-constant' || node.kind === 'multirange-constant') {
      const profile = rangeTypeProfile(node.type) ?? multirangeTypeProfile(node.type)
      if (!profile)
        throw new UnsupportedCheckRustExpression('Stored range requires a captured type profile')
      const support = rangeProfileSupport(profile),
        compiled = bindValue(
          invoke('make_range_support', rangeComparison(support.comparison), int(support.canonical)),
        )
      if (node.kind === 'multirange-constant') {
        if (node.operands.some((arg) => scalarType(arg) !== profile.rangeType))
          throw new UnsupportedCheckRustExpression(
            'Stored multirange members require the captured range identity',
          )
        const array = emitScalar(
          scope,
          {
            kind: 'array-constructor',
            type: arrayType(profile.rangeType),
            elementType: profile.rangeType,
            multidimensional: false,
            operands: node.operands,
          },
          bindings,
          used,
        )
        return {
          type: node.type,
          name: bindValue(
            invoke(
              'multirange_from_coerced_array',
              ownedOperand(array),
              str(profile.multirange),
              str(profile.identity),
              str(profile.subtype),
              int(arrayElementFamily(profile.elementType)!),
              compiled,
            ),
          ),
        }
      }
      if (
        node.operands.length !== (node.empty ? 0 : 2) ||
        node.operands.some((arg) => scalarType(arg) !== profile.elementType)
      )
        throw new UnsupportedCheckRustExpression('Stored range bounds require the captured subtype')
      const operands = node.operands.map((arg) => emitScalar(scope, arg, bindings, used)),
        cells: OperandLike[] = operands.map((arg) =>
          bindValue(
            invoke(`array_element_from_${rustValuePrefix(rustType(arg.type))}`, ownedOperand(arg)),
          ),
        )
      if (node.empty) {
        const value = bindValue(invoke('int4_null')),
          cell = bindValue(invoke('array_element_from_int4', value))
        cells.push(cloned(cell), cell)
      }
      const helper =
        rangeContainerKind(profile.elementType) !== null
          ? 'range_from_typed_bounds'
          : profile.subtypeEnum
            ? 'range_from_defined_bounds'
            : 'range_from_profiled_bounds'
      return {
        type: node.type,
        name: bindValue(
          invoke(
            helper,
            str(profile.identity),
            str(profile.subtype),
            int(arrayElementFamily(profile.elementType)!),
            bool(node.empty),
            bool(node.lowerInclusive),
            bool(node.upperInclusive),
            cells[0]!,
            cells[1]!,
            compiled,
            ...(rangeContainerKind(profile.elementType) !== null ? [str(''), int(-1)] : []),
            ...rangeDefinitionArguments(profile, rangeComparison, bindValue),
          ),
        ),
      }
    }
    if (node.kind === 'captured-range-call') {
      const profile = rangeTypeProfile(node.type) ?? multirangeTypeProfile(node.type)
      const implementation = profile ? rangeConstructorImplementation(profile, node.callable) : null
      if (!profile?.captured || !implementation)
        throw new UnsupportedCheckRustExpression(
          'Custom constructor requires its selected captured implementation',
        )
      const operands = node.operands.map((operand) => emitScalar(scope, operand, bindings, used))
      const support = rangeProfileSupport(profile)
      const compiled = bindValue(
        invoke('make_range_support', rangeComparison(support.comparison), int(support.canonical)),
      )
      const metadata = [
        str(profile.multirange),
        str(profile.identity),
        str(profile.subtype),
        int(arrayElementFamily(profile.elementType)!),
        compiled,
      ]
      if (implementation === 'range_constructor2' || implementation === 'range_constructor3') {
        const flags =
          implementation === 'range_constructor3'
            ? operands[2]
            : { name: bindValue(invoke('make_text_value', str('[)'))), type: 'pg_catalog.text' }
        if (
          operands.length !== (implementation === 'range_constructor2' ? 2 : 3) ||
          operands.slice(0, 2).some((operand) => operand.type !== profile.elementType) ||
          flags?.type !== 'pg_catalog.text' ||
          node.type !== profile.rangeType
        )
          throw new UnsupportedCheckRustExpression(
            'Custom range constructor requires its concrete coerced bounds',
          )
        const lower = bindValue(
          invoke(
            `array_element_from_${rustValuePrefix(rustType(profile.elementType))}`,
            ownedOperand(operands[0]!),
          ),
        )
        const upper = bindValue(
          invoke(
            `array_element_from_${rustValuePrefix(rustType(profile.elementType))}`,
            ownedOperand(operands[1]!),
          ),
        )
        return {
          type: node.type,
          name: bindValue(
            invoke(
              `range_construct_${rangeContainerKind(profile.elementType) !== null ? 'typed' : profile.subtypeEnum ? 'defined' : 'with_support'}`,
              str(profile.identity),
              str(profile.subtype),
              int(arrayElementFamily(profile.elementType)!),
              lower,
              upper,
              ownedOperand(flags),
              compiled,
              ...(rangeContainerKind(profile.elementType) !== null ? [str(''), int(-1)] : []),
              ...rangeDefinitionArguments(profile, rangeComparison, bindValue),
            ),
          ),
        }
      }
      if (node.type !== profile.multirangeType)
        throw new UnsupportedCheckRustExpression(
          'Custom multirange constructor requires its declared result',
        )
      if (implementation === 'multirange_constructor0' && operands.length === 0)
        return {
          type: node.type,
          name: bindValue(invoke('multirange_construct_empty_with_support', ...metadata)),
        }
      if (
        implementation === 'multirange_constructor1' &&
        operands.length === 1 &&
        operands[0]!.type === profile.rangeType
      )
        return {
          type: node.type,
          name: bindValue(
            invoke(
              'multirange_construct_single_with_support',
              ownedOperand(operands[0]!),
              ...metadata,
            ),
          ),
        }
      if (implementation === 'multirange_constructor2') {
        let array: OperandLike
        if (node.expanded) {
          if (operands.some((operand) => operand.type !== profile.rangeType))
            throw new UnsupportedCheckRustExpression(
              'Custom variadic multirange requires matching range arguments',
            )
          const initial = bindValue(invoke('make_array_arguments', str(profile.identity), int(42))),
            builder = fresh('multirange_constructor_members')
          bindings.declare(builder, 'ArrayArguments', initial)
          for (const operand of operands) {
            const cell = bindValue(invoke('array_element_from_range', ownedOperand(operand)))
            bindings.assign(builder, invoke('append_array_argument', builder, cell))
          }
          array = bindValue(invoke('finish_array_constructor', builder))
        } else {
          if (operands.length !== 1 || operands[0]!.type !== `array:${profile.rangeType}`)
            throw new UnsupportedCheckRustExpression(
              'Custom variadic multirange requires its declared range array',
            )
          array = ownedOperand(operands[0]!)
        }
        return {
          type: node.type,
          name: bindValue(invoke('multirange_construct_array_with_support', array, ...metadata)),
        }
      }
      throw new UnsupportedCheckRustExpression(
        'Custom constructor arguments do not match the selected declaration',
      )
    }
    if (node.kind === 'domain-cast') {
      const array = node.type.startsWith('array:')
      const range = isRangeType(node.type)
      const multirange = isMultirangeType(node.type)
      const xml = node.type === 'pg_catalog.xml'
      const tsvector = node.type === 'pg_catalog.tsvector'
      const tsquery = node.type === 'pg_catalog.tsquery'
      if (
        !array &&
        !range &&
        !multirange &&
        !xml &&
        !tsvector &&
        !tsquery &&
        arrayElementFamily(node.type) === null
      )
        throw new UnsupportedCheckRustExpression(
          'Domain conversion requires a represented value carrier',
        )
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== node.type)
        throw new UnsupportedCheckRustExpression(
          'Domain conversion requires its SQL-coerced base type',
        )
      const prefix = rustValuePrefix(rustType(node.type))
      const nullness = bindValue(invoke(`${prefix}_is_null`, ownedOperand(operand)))
      const element =
        array || range || multirange || xml || tsvector || tsquery
          ? null
          : bindValue(invoke(`array_element_from_${prefix}`, ownedOperand(operand)))
      const domain = {
        schema: node.schema,
        name: node.name,
        quotedName:
          node.quotedName ??
          `"${node.schema.replaceAll('"', '""')}"."${node.name.replaceAll('"', '""')}"`,
        ...(node.printedName !== undefined ? { printedName: node.printedName } : {}),
      } as Parameters<typeof domainMessageName>[0]
      const domainMessages = (message: (printed: string) => string): OperandLike[] => [
        setting('quote_identifiers'),
        str(message(domainMessageName(domain, false))),
        str(message(domainMessageName(domain, true))),
      ]
      const initial = bindValue(
        invoke(
          'setting_domain_start',
          nullness,
          bool(node.notNull),
          ...domainMessages((printed) => `domain ${printed} does not allow null values`),
        ),
      )
      const status = fresh('domain_status')
      bindings.declare(status, 'CheckOutcome', initial)
      for (const check of node.checks) {
        const checker = emitCheckRustEvaluator(
          check.expression,
          {
            schema: node.schema,
            kind: 'domain',
            owner: node.name + ':' + entryName,
            constraint: check.name + ':' + fresh('domain_check'),
          },
          { ...(rowOrder ? { rowOrder } : {}) },
        )
        domainHelpers.push(...checker.items)
        checker.sharedDeclarations.forEach((d) => sharedDeclarations.set(d.name, d))
        checker.callables.forEach((name) => callables.add(name))
        requiresRegex ||= checker.requiresRegex
        const preparer = emitCheckRustEvaluator(
          check.expression,
          {
            schema: node.schema,
            kind: 'domain',
            owner: node.name + ':' + entryName,
            constraint: check.name + ':' + fresh('domain_prepare'),
          },
          { ...(rowOrder ? { rowOrder } : {}) },
          true,
        )
        domainHelpers.push(...preparer.items)
        preparer.sharedDeclarations.forEach((d) => sharedDeclarations.set(d.name, d))
        preparer.callables.forEach((name) => callables.add(name))
        requiresRegex ||= preparer.requiresRegex
        const targetPreparation = scope.domainInput ? scope.domainInput.lines : scope.preparation
        if (!scope.domainInput) {
          if (domainPreparationState === null) {
            domainPreparationState = fresh('domain_preparation_status')
            declareConstant(domainPreparationState, 'CheckOutcome', invoke('check_unknown'))
          }
          targetPreparation.assign(
            domainPreparationState,
            invoke('array_validity_finish', domainPreparationState, preparationState),
          )
        }
        const preparationArgs = preparer.inputs.map((input) =>
          targetPreparation.bind(
            'domain_preparation_input',
            invoke(`${input.nullness ? 'bool' : rustValuePrefix(rustType(input.type))}_unknown`),
          ),
        )
        const prepared = targetPreparation.bind(
          'domain_prepared',
          invoke(preparer.entryName, ...preparationArgs, ...preparer.settings.map(setting)),
        )
        if (scope.jsonPopulateHardError)
          targetPreparation.assign(
            scope.jsonPopulateHardError,
            invoke('json_populate_hard_error', scope.jsonPopulateHardError, prepared),
          )
        if (scope.domainInput)
          targetPreparation.assign(
            scope.domainInput.status,
            invoke('array_validity_finish', scope.domainInput.status, prepared),
          )
        else {
          const state = domainPreparationState!
          targetPreparation.assign(state, invoke('array_validity_finish', state, prepared))
          finishPreparation(prepared, targetPreparation)
        }
        const args = checker.inputs.map((input) => {
          if (input.name !== 'value' || (!input.nullness && input.type !== node.type))
            throw new UnsupportedCheckRustExpression(
              'Domain CHECK requires a local VALUE of its base type',
            )
          return input.nullness ? nullness : ownedOperand(operand)
        })
        const checked = fresh('domain_checked')
        const hardError = scope.jsonPopulateHardError
        bindings.when(invoke('domain_conversion_continues', status), (continues) => {
          continues.let(
            checked,
            invoke(checker.entryName, ...args, ...checker.settings.map(setting)),
          )
          if (hardError)
            continues.assign(hardError, invoke('json_populate_hard_error', hardError, checked))
          continues.assign(
            status,
            invoke(
              'setting_domain_check',
              status,
              checked,
              ...domainMessages(
                (printed) =>
                  `value for domain ${printed} violates check constraint "${check.name}"`,
              ),
            ),
          )
        })
      }
      const container = tsvector
        ? 'tsvector'
        : tsquery
          ? 'tsquery'
          : xml
            ? 'xml'
            : array
              ? 'array'
              : range
                ? 'range'
                : multirange
                  ? 'multirange'
                  : null
      if (container)
        return {
          name: bindValue(
            invoke(`finish_${container}_domain_conversion`, ownedOperand(operand), status),
          ),
          type: node.type,
        }
      const finished = bindValue(invoke('finish_domain_conversion', element!, status))
      return { name: bindValue(invoke(`array_element_to_${prefix}`, finished)), type: node.type }
    }
    if (node.kind === 'array-subscript') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const family = arrayElementFamily(node.elementType)
      if (
        family === null ||
        arrayLikeElementType(operand.type) !== node.elementType ||
        node.upper.length === 0 ||
        node.upper.length > 6 ||
        node.lower.length !== (node.slice ? node.upper.length : 0) ||
        node.type !==
          (node.slice ? arrayPhysicalType(operand.type) : arrayElementBaseType(node.elementType)) ||
        (!node.slice && node.upper.some((bound) => bound === null))
      )
        throw new UnsupportedCheckRustExpression(
          'Array subscripts require matching concrete array and integer bounds',
        )
      const prefix = rustValuePrefix(rustType(node.type))
      const initial = node.slice
        ? operand.name
        : bindings.bind('value', invoke('array_subscript_initial', ownedOperand(operand)))
      const first = node.slice ? cloned(initial) : invoke(`array_element_to_${prefix}`, initial)
      const result = fresh('array_subscript_result')
      bindings.declare(result, rustType(node.type), first)
      const inner = block()
      const initialRequirement = diagnostics.reason(operand, bindings)
      const requirement = diagnostics.declared(result, bindings, initialRequirement)
      const diagnosticBounds: { name: string; type: string }[] = []
      const call = (value: Value): string => inner.bind('array_bound', value)
      let builder = call(invoke('make_array_subscripts'))
      const omitted =
        node.upper.includes(null) || node.lower.includes(null)
          ? call(invoke('make_int4_value', int(0)))
          : ''
      for (const [lower, bounds] of [
        [false, node.upper],
        [true, node.lower],
      ] as const)
        for (const bound of bounds) {
          const destination =
            bound && scope.preparing && constantScalarExpression(bound) ? bindings : inner
          const value = bound
            ? emitPreparedOperand(scope, bound, destination, used)
            : { name: omitted, type: 'pg_catalog.int4' }
          if (value.type !== 'pg_catalog.int4')
            throw new UnsupportedCheckRustExpression('Array bound must be SQL-coerced to int4')
          diagnosticBounds.push(value)
          builder = call(
            invoke(
              'append_array_subscript',
              builder,
              value.name,
              bool(lower),
              bool(bound !== null),
            ),
          )
        }
      if (node.slice)
        inner.assign(result, invoke('array_slice_subscript', ownedOperand(operand), builder))
      else {
        const element = call(invoke('array_fetch_subscript', ownedOperand(operand), builder))
        inner.assign(result, invoke(`array_element_to_${prefix}`, element))
      }
      if (diagnostics.enabled) {
        const source = diagnostics.merge([operand, ...diagnosticBounds], inner)
        const filtered = diagnostics.filtered({ name: result, type: node.type }, source, inner)
        inner.assign(requirementBinding(requirement), requirementValue(filtered))
      }
      bindings.when(invoke('array_subscript_continues', ownedOperand(operand)), inner)
      return { name: result, type: node.type }
    }
    if (node.kind === 'array-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const family = arrayElementFamily(node.elementType)
      const output = builtinMetadata(node.output)
      if (
        operand.type !== 'array:' + node.elementType ||
        family === null ||
        output.kind !== 'function' ||
        output.schema !== 'pg_catalog' ||
        output.name !== 'array_out' ||
        !output.strict ||
        output.returnsSet ||
        output.args.length !== 1 ||
        output.args[0] !== 'pg_catalog.anyarray' ||
        output.result !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression('Array output requires its catalog I/O identity')
      const payload = bindValue(invoke('prepare_array_output', ownedOperand(operand)))
      const builder = renderArrayOutput(scope, payload, node.elementType, node.enum, bindings)
      const result = {
        name: bindValue(
          invoke(
            'finish_array_output',
            payload,
            builder,
            bool(arrayElementDelimiter(node.elementType) === ';'),
          ),
        ),
        type: node.type,
      }
      diagnostics.flow(result, [operand], bindings)
      return result
    }

    if (node.kind === 'array-typmod') {
      const conversion = builtinCast(node.elementType, node.elementType)
      if (conversion?.method !== 'f' || !conversion.implementation)
        throw new UnsupportedCheckRustExpression(
          'Array precision requires its element catalog cast',
        )
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (
        operand.type !== node.type ||
        !Number.isInteger(node.modifier) ||
        node.modifier < 0 ||
        node.modifier > 2147483647
      )
        throw new UnsupportedCheckRustExpression(
          'Array precision requires a matching typed array and int4 modifier',
        )
      return {
        name: bindValue(invoke('array_with_typmod', ownedOperand(operand), int(node.modifier))),
        type: node.type,
      }
    }
    if (node.kind === 'array-text-literal' || node.kind === 'text-to-array') {
      const baseType = arrayElementBaseType(node.elementType)
      const family = arrayElementFamily(baseType)
      const input = baseType.startsWith('enum:')
        ? null
        : (rangeTypeInput(baseType) ?? builtinTypeIO(baseType)?.input)
      const metadata = input ? builtinCallable(input) : null
      if (
        family === null ||
        (family !== 41 &&
          family !== 44 &&
          !baseType.startsWith('enum:') &&
          (!metadata || metadata.args[0] !== 'pg_catalog.cstring'))
      )
        throw new UnsupportedCheckRustExpression(
          'Array input requires its catalog element I/O identity',
        )
      if (family === 6 && (!node.enum || enumType(node.enum) !== baseType))
        throw new UnsupportedCheckRustExpression('Array enum input requires captured labels')
      const operand =
        node.kind === 'array-text-literal'
          ? {
              name: bindValue(invoke('make_text_value', str(node.value))),
              type: 'pg_catalog.text',
            }
          : emitScalar(scope, node.operand, bindings, used)
      if (
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type)
      )
        throw new UnsupportedCheckRustExpression('Array input requires a character value')
      const stored =
        scope.storedArrayInput || (node.kind === 'array-text-literal' && node.origin === 'stored')
      const conversion = stored ? undefined : node.conversion
      const nulls = stored ? int(1) : setting('array_nulls')
      if (
        !conversion &&
        anonymousRecordProfile(baseType) &&
        node.inputConversion?.kind === 'text-to-composite' &&
        node.inputConversion.anonymous
      )
        return {
          name: bindValue(invoke('record_array_from_text', ownedOperand(operand), nulls)),
          type: node.type,
        }
      const populateScope =
        node.kind === 'text-to-array' && scope.jsonPopulateInput?.text === operand.name
          ? scope.jsonPopulateInput
          : null
      const populatePlan = populateScope
        ? bindValue(
            invoke(
              'prepare_json_populate_array',
              cloned(populateScope.input),
              ownedOperand(operand),
              bool(arrayElementDelimiter(node.elementType) === ';'),
              nulls,
              bool(['pg_catalog."json"', 'pg_catalog.jsonb'].includes(baseType)),
              int(baseType.startsWith('array:') ? 1 : compositeProfile(baseType) ? 2 : 0),
              setting('server_utf8'),
            ),
          )
        : null
      const payload = bindValue(
        populatePlan
          ? invoke('json_populate_array_text', borrow(populatePlan))
          : invoke(
              'prepare_array_text',
              ownedOperand(operand),
              bool(arrayElementDelimiter(node.elementType) === ';'),
              nulls,
            ),
      )
      const initial = bindValue(invoke('make_array_conversion'))
      const builder = fresh('array_builder')
      const first = bindValue(invoke('make_int4_value', int(0)))
      const index = fresh('array_index')
      const event = fresh('array_event')
      const element = fresh('array_element')
      const jsonEvent = populatePlan ? fresh('array_json_event') : null
      bindings.declare(builder, 'ArrayOutputPayload', initial)
      bindings.declare(index, 'Int4Value', first)
      const lines = block()
      const elementPopulateInput =
        populateScope && jsonEvent
          ? {
              input: jsonEvent,
              text: event,
              ...(populateScope.arrayModifier === undefined
                ? {}
                : { arrayModifier: populateScope.arrayModifier }),
            }
          : null
      let converted = renderArrayInputElement(
        {
          ...scope,
          ...(elementPopulateInput ? { jsonPopulateInput: elementPopulateInput } : {}),
          failureOnlyText: failureOnly(scope, operand.name) ? event : null,
        },
        baseType,
        node.enum,
        event,
        stored,
        lines,
        node.kind === 'array-text-literal' ? node.moneyLiterals : scope.storedArrayMoneyLiterals,
        stored ? (node.storedInputConversion ?? node.inputConversion) : node.inputConversion,
        used,
        node.kind === 'array-text-literal' && node.xmlStorage === true,
      )
      if (populateScope?.arrayModifier !== undefined) {
        const modified = fresh('array_input_modifier')
        lines.let(
          modified,
          invoke(
            'json_populate_array_modifier',
            converted,
            str(arrayElementIdentity(baseType)),
            int(populateScope.arrayModifier),
          ),
        )
        converted = modified
      }
      const inputPreparation = block()
      if (conversion) {
        const prefix = rustValuePrefix(rustType(baseType))
        const scalar = fresh('domain_input_scalar')
        lines.let(scalar, invoke(`array_element_to_${prefix}`, cloned(converted)))
        const status = fresh('domain_input_preparation'),
          initialized = fresh('domain_input_initialized')
        const prepared = block()
        const domainInput = { lines: prepared, status }
        const value = emitScalar(
          withLocalInput(
            { ...scope, domainInput, validity: null, preparing: false },
            {
              name: '__pgsid_domain_element',
              type: baseType,
              rustName: scalar,
              rustType: rustType(baseType),
            },
          ),
          conversion,
          lines,
          used,
        )
        if (value.type !== baseType)
          throw new UnsupportedCheckRustExpression(
            'Domain input conversion requires its concrete base carrier',
          )
        const preparationStart = bindValue(invoke('make_bool_value', bool(true)))
        bindings.declare(status, 'CheckOutcome', invoke('check_from_bool', preparationStart))
        if (!prepared.isEmpty()) {
          bindings.declare(initialized, 'CheckOutcome', invoke('check_unknown'))
          inputPreparation.when(invoke('array_validity_unknown', initialized), (unknown) =>
            unknown.when(
              invoke('array_text_event_needs_input', borrow(payload), index),
              (needed) => {
                needed.append(prepared)
                needed.assign(initialized, invoke('check_from_bool', preparationStart))
              },
            ),
          )
        }
        const raw = fresh('domain_input_element'),
          finished = fresh('domain_input_finished')
        lines.let(raw, invoke(`array_element_from_${prefix}`, ownedOperand(value)))
        lines.let(finished, invoke('finish_domain_conversion', raw, status))
        converted = finished
      }
      // The event is bound only for a conversion that reads it.
      const readsJsonEvent =
        !!populatePlan &&
        !!jsonEvent &&
        (inputPreparation.references(jsonEvent) || lines.references(jsonEvent))
      bindings.loop(
        populatePlan
          ? invoke('json_populate_array_has_event', borrow(payload), index, borrow(builder))
          : invoke('array_text_has_event', borrow(payload), index),
        (body) => {
          body.append(inputPreparation)
          body.let(event, invoke('array_text_event_at', borrow(payload), index))
          if (readsJsonEvent)
            body.let(
              jsonEvent!,
              invoke('json_populate_array_current', borrow(populatePlan!), index),
            )
          body.append(lines)
          body.let(element, converted)
          body.assign(
            builder,
            invoke(
              'append_array_conversion',
              builder,
              element,
              bool(!populatePlan && !conversion && family !== 42 && family !== 43),
            ),
          )
          body.assign(index, invoke('array_text_next_index', index))
        },
      )
      const arguments_ = bindValue(
        invoke(
          'array_conversion_arguments',
          builder,
          str(arrayElementIdentity(node.elementType)),
          int(family),
        ),
      )
      if (populatePlan && scope.jsonPopulateHardError) {
        const hard = bindValue(invoke('json_populate_array_hard', borrow(populatePlan), index))
        bindings.assign(
          scope.jsonPopulateHardError,
          invoke('json_populate_hard_error', scope.jsonPopulateHardError, hard),
        )
      }
      return {
        name: bindValue(
          invoke(
            populatePlan
              ? 'finish_json_populate_array'
              : conversion || family === 42 || family === 43
                ? 'finish_domain_array_input'
                : 'finish_prepared_array_text',
            payload,
            arguments_,
          ),
        ),
        type: node.type,
      }
    }
    const emitConstantNull = (
      scope: LoweringScope,
      type: string,
      preparation: readonly ConstantPreparation[],
    ): { name: string; type: string } => {
      const kind = rustType(type)
      const prefix = rustValuePrefix(kind)
      const guard = fresh('constant_guard')
      const initial = fresh('constant_start')
      scope.preparation.let(initial, invoke('make_bool_value', bool(true)))
      scope.preparation.declare(guard, 'CheckOutcome', invoke('check_from_bool', initial))
      diagnostics.declared(guard, scope.preparation, codeReason(0))
      const prepareExpression = (scope: LoweringScope, step: ConstantPreparation): void => {
        const value = emitScalar(
          { ...scope, preparing: true },
          step.expression,
          scope.preparation,
          used,
        )
        const operandPrefix = rustValuePrefix(rustType(value.type))
        const state = fresh('constant_state')
        if (step.kind === 'value' || step.test === 'null') {
          const nullness = fresh('constant_nullness')
          scope.preparation.let(nullness, invoke(`${operandPrefix}_is_null`, ownedOperand(value)))
          scope.preparation.let(state, invoke('check_from_bool', nullness))
        } else {
          if (value.type !== 'pg_catalog.bool')
            throw new UnsupportedCheckRustExpression('Constant preparation guard must return bool')
          scope.preparation.let(state, invoke('check_from_bool', value.name))
        }
        scope.preparation.assign(guard, invoke('constant_finish', guard, state))
        const requirement = diagnostics.reason(value, scope.preparation)
        appendValidityRequirement(guard, state, requirement, scope.preparation)
        if (step.kind === 'guard') {
          const selected = capturePreparation(scope, (scope) =>
            step.selected.forEach((nested) => prepareExpression(scope, nested)),
          )
          const otherwise = capturePreparation(scope, (scope) =>
            step.otherwise.forEach((nested) => prepareExpression(scope, nested)),
          )
          const condition =
            step.test === 'and'
              ? isFalse(invoke('and_stops', state))
              : step.test === 'or'
                ? isFalse(invoke('or_stops', state))
                : invoke('case_guard_takes', state)
          scope.preparation.when(isFalse(invoke('case_guard_stops', state)), (running) =>
            running.when(condition, selected.preparation, otherwise.preparation),
          )
        }
      }
      preparation.forEach((step) => prepareExpression(scope, step))
      const name = fresh('constant_null')
      declareConstant(name, kind, invoke(`${prefix}_unknown`))
      scope.preparation.assign(name, invoke(`${prefix}_null`))
      scope.preparation.when(invoke('case_guard_stops', guard), (stopped) =>
        stopped.assign(
          name,
          invoke(prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`, guard),
        ),
      )
      finishPreparation(guard, scope.preparation, diagnostics.reference(guard))
      return { name, type }
    }
    // A comparator called as the expression's own call is read for its value, unless a sort
    // orders rows by it; one an array, record, row or range comparison calls is read for its sign
    // alone.
    const valueCalls = new WeakSet<object>()
    const valueCall = <T extends object>(call: T): T => {
      if (!signCalls.has(call)) valueCalls.add(call)
      return call
    }
    const emitCall = (
      scope: LoweringScope,
      call: Extract<EvalExpression, { kind: 'call' }>['call'],
      operands: readonly { name: string; type: string }[],
      destination = bindings,
      folded?: { name: string; type: string },
    ): { name: string; type: string } => {
      const unknownValid = folded
        ? bool(false)
        : cannotFail(
            (context) =>
              rustCallCanFail(
                call,
                operands.map((operand) => operand.type),
                context,
              ) &&
              (node.kind !== 'call' || call !== node.call || rustScalarOwnCanFail(node, context)),
          )
      if (!folded) {
        const metadata = call.signature === null ? null : builtinMetadata(call.signature)
        const implementation =
          metadata?.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
        if (
          implementation?.kind === 'function' &&
          implementation.strict &&
          !implementation.sqlBody
        ) {
          const guard = fresh('strict_call_null')
          const initial = fresh('strict_call_start')
          destination.let(initial, invoke('make_bool_value', bool(false)))
          destination.declare(guard, 'CheckOutcome', invoke('check_from_bool', initial))
          for (const operand of operands) {
            const nullness = fresh('strict_argument_null')
            const outcome = fresh('strict_argument_state')
            destination.let(
              nullness,
              invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
            )
            destination.let(outcome, invoke('check_from_bool', nullness))
            destination.assign(guard, invoke('or_finish', guard, outcome))
          }
          const selected = block()
          const value = emitCallInner(scope, call, operands, selected)
          // The value's validity keeps the requirement its operands give it, as a call that is
          // not strict keeps it.
          if (diagnostics.enabled && diagnosticCall(call))
            diagnostics.flow(value, operands, selected)
          appendArrayValidity(scope, value, unknownValid, selected)
          const name = fresh('strict_call')
          if (diagnostics.enabled) {
            const target = diagnostics.declared(name, destination, codeReason(0))
            const reason = diagnostics.reason(value, selected)
            selected.assign(requirementBinding(target), requirementValue(reason))
          }
          destination.declare(
            name,
            rustType(value.type),
            invoke(`${rustValuePrefix(rustType(value.type))}_null`),
          )
          destination.when(isFalse(invoke('case_guard_takes', guard)), (taken) => {
            taken.append(selected)
            taken.assign(name, ownedOperand(value))
          })
          return { name, type: value.type }
        }
      }
      const value = emitCallInner(scope, call, operands, destination, folded)
      if (!folded && diagnosticCall(call)) diagnostics.flow(value, operands, destination)
      if (!folded) appendArrayValidity(scope, value, unknownValid, destination)
      return value
    }
    const emitCallInner = (
      scope: LoweringScope,
      call: Extract<EvalExpression, { kind: 'call' }>['call'],
      operands: readonly { name: string; type: string }[],
      destination = bindings,
      folded?: { name: string; type: string },
      hashByteOrder?: OperandLike,
      arrayHashPlan?: RangeArrayHashPlan,
      rangeOverride?: RangeProfile,
    ): { name: string; type: string } => {
      const metadata = call.signature === null ? null : builtinMetadata(call.signature)
      const physical = operands.map((operand, index) =>
        isCatalogVectorType(operand.type) &&
        ['pg_catalog.anyarray', 'pg_catalog.anycompatiblearray'].includes(
          metadata?.args[index] ?? '',
        )
          ? { ...operand, type: arrayPhysicalType(operand.type)! }
          : operand,
      )
      const normalized =
        isCatalogVectorType(call.type) && metadata?.result === 'pg_catalog.anyarray'
          ? { ...call, type: arrayPhysicalType(call.type)! }
          : call
      const fact = folded ? null : callSettingFact(normalized)
      if (fact !== null && known[fact] === undefined) {
        const prefix = rustValuePrefix(rustType(call.type))
        const name = fresh('setting_choice')
        destination.declare(name, rustType(call.type), invoke(`${prefix}_unknown`))
        const requirement = diagnostics.enabled
          ? diagnostics.declared(name, destination, codeReason(-1))
          : null
        branchOnSetting(fact, destination, (lines) => {
          const value = emitCallInner(
            scope,
            call,
            operands,
            lines,
            undefined,
            hashByteOrder,
            arrayHashPlan,
            rangeOverride,
          )
          if (requirement !== null && diagnosticCall(call)) {
            diagnostics.flow(value, operands, lines)
            lines.assign(
              requirementBinding(requirement),
              requirementValue(diagnostics.reason(value, lines)),
            )
          }
          lines.assign(name, ownedOperand(value))
        })
        return { name, type: call.type }
      }
      const result = emitCallCore(
        scope,
        normalized,
        physical,
        destination,
        folded,
        hashByteOrder,
        arrayHashPlan,
        rangeOverride,
      )
      return { ...result, type: call.type }
    }
    const emitCallCore = (
      scope: LoweringScope,
      call: Extract<EvalExpression, { kind: 'call' }>['call'],
      operands: readonly { name: string; type: string }[],
      destination = bindings,
      folded?: { name: string; type: string },
      hashByteOrder?: OperandLike,
      arrayHashPlan?: RangeArrayHashPlan,
      rangeOverride?: RangeProfile,
    ): { name: string; type: string } => {
      // A call whose result waits on a database fact no setting gives is Unknown by itself, so the
      // rest of its CHECK can still decide.
      const unresolvedCall = (type: string): { name: string; type: string } => {
        prepareOpaque(scope, 1)
        const name = fresh('value')
        destination.let(name, invoke(`${rustValuePrefix(rustType(type))}_unresolved`, int(1)))
        return { name, type }
      }
      if (call.kind === 'cast' && call.signature === null) {
        if (operands.length === 1 && builtinCast(operands[0]!.type, call.type)?.method === 'b') {
          const input = operands[0]!
          const helper =
            input.type === 'pg_catalog.int4' && isOidType(call.type)
              ? 'oid_from_int4'
              : isOidType(input.type) && call.type === 'pg_catalog.int4'
                ? 'oid_to_int4'
                : null
          if (helper) {
            if (folded) return folded
            const name = fresh('value')
            destination.let(name, invoke(helper, input.name))
            return { name, type: call.type }
          }
        }
        if (
          operands.length !== 1 ||
          (operands[0]!.type !== call.type &&
            !isBinaryTextRelabel(operands[0]!.type, call.type) &&
            !isBinaryBitRelabel(operands[0]!.type, call.type) &&
            !canRelabelAnonymousRecords(operands[0]!.type, call.type) &&
            !(
              isCatalogVectorType(operands[0]!.type) &&
              arrayPhysicalType(operands[0]!.type) === call.type
            ) &&
            !(
              isOidType(operands[0]!.type) &&
              isOidType(call.type) &&
              builtinCast(operands[0]!.type, call.type)?.method === 'b'
            ) &&
            !(
              operands[0]!.type === 'pg_catalog.cidr' &&
              call.type === 'pg_catalog.inet' &&
              builtinCast(operands[0]!.type, call.type)?.method === 'b'
            ))
        )
          throw new UnsupportedCheckRustExpression('Invalid Rust CHECK relabel cast')
        return folded ?? { ...operands[0]!, type: call.type }
      }
      if (call.signature === null)
        throw new UnsupportedCheckRustExpression('Unsupported Rust CHECK callable kind')
      if (call.kind === 'cast') {
        const conversion = operands.length === 1 ? builtinCast(operands[0]!.type, call.type) : null
        if (conversion?.method !== 'f' || conversion.implementation !== call.signature)
          throw new UnsupportedCheckRustExpression('Invalid Rust CHECK cast function')
      }
      const metadata = builtinMetadata(call.signature)
      const implementation =
        metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
      if (isCollationMetadataCallable(implementation)) {
        if (call.kind !== 'function' || operands.length !== 1 || call.type !== 'pg_catalog.text')
          throw new UnsupportedCheckRustExpression('Invalid collation metadata call')
        if (folded) return folded
        const operand = operands[0]!
        let type = arrayElementBaseType(operand.type)
        while (type.startsWith('array:')) type = arrayElementBaseType(type.slice(6))
        const collatable = [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(type)
        const resolved =
          call.collationResolved === true ||
          call.collationDefault === true ||
          call.collation === 'C' ||
          call.collation === 'deterministic'
        const argument = fresh('metadata_argument')
        const collation = fresh('metadata_collation')
        const result = fresh('metadata_result')
        destination.let(
          argument,
          invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
        )
        destination.let(
          collation,
          !collatable
            ? invoke('make_bool_value', bool(false))
            : call.collationAbsent === true
              ? invoke('bool_null')
              : resolved
                ? invoke('make_bool_value', bool(true))
                : invoke('bool_unresolved', int(1)),
        )
        destination.let(
          result,
          invoke(implementation.rustName, argument, collation, str(formatSqlTypeBe(operand.type))),
        )
        callables.add(implementation.rustName)
        return { name: result, type: call.type }
      }
      if (isJsonPopulateCallable(implementation)) {
        const profile = operands[0] && compositeProfile(arrayElementBaseType(operands[0].type)),
          definition = profile?.graph.definitions.find((n) => n.identity === profile.identity),
          rootConversion =
            node.kind === 'call' && node.call === call ? node.inputConversion : undefined
        let conversion = rootConversion
        while (conversion?.kind === 'domain-cast') conversion = conversion.operand
        const input = definition?.input ? builtinCallable(definition.input) : null
        if (
          call.kind !== 'function' ||
          operands.length !== implementation.args.length ||
          !profile ||
          !definition ||
          conversion?.kind !== 'text-to-composite' ||
          conversion.conversions.length !== definition.fields.length ||
          operands[1]?.type !== implementation.args[1] ||
          call.type !==
            (implementation.name === 'jsonb_populate_record_valid'
              ? 'pg_catalog.bool'
              : operands[0]!.type) ||
          input?.kind !== 'function' ||
          input.schema !== 'pg_catalog' ||
          input.name !== 'record_in' ||
          !input.strict ||
          input.volatility !== 's' ||
          input.returnsSet
        )
          throw new UnsupportedCheckRustExpression(
            'JSON record population requires its captured composite input plan',
          )
        if (folded) return folded
        const bindPopulate = (source: Value): string => {
          const name = fresh('json_populate')
          destination.let(name, source)
          return name
        }
        const utf8 = setting('server_utf8'),
          carrier = bindPopulate(
            invoke(
              implementation.name === 'json_populate_record'
                ? 'jsonb_input_from_json'
                : 'jsonb_input_from_jsonb',
              ownedOperand(operands[1]!),
            ),
          )
        let state = bindPopulate(
          invoke(
            'prepare_json_populate',
            ownedOperand(operands[0]!),
            carrier,
            str(profile.identity),
            int(definition.fields.length),
            utf8,
          ),
        )
        if (operands[2]) {
          const safe =
            node.kind === 'call'
              ? cannotFail((context) => rustExpressionCanFail(node.operands[2], context))
              : bool(false)
          state = bindPopulate(
            invoke('json_populate_guard', state, ownedOperand(operands[2]), safe),
          )
        }
        state = renderJsonPopulateFields(
          scope,
          state,
          profile,
          conversion,
          destination,
          used,
          implementation.name === 'jsonb_populate_record_valid',
        )
        if (rootConversion?.kind === 'domain-cast')
          state = renderJsonPopulateDomain(scope, state, rootConversion, destination, used)
        callables.add(implementation.rustName)
        const finished = bindPopulate(invoke('make_json_populate_plan', state))
        return {
          name: bindPopulate(invoke(implementation.rustName, finished)),
          type: call.type,
        }
      }
      if (isNullableQuote(implementation) || isGenericLiteralQuote(implementation)) {
        if (
          call.kind !== 'function' ||
          call.type !== implementation.result ||
          operands.length !== 1 ||
          operands[0]!.type !== 'pg_catalog.text'
        )
          throw new UnsupportedCheckRustExpression(
            'Literal quoting requires its selected text coercion',
          )
        if (folded) return folded
        const name = fresh('nullable_quote')
        destination.let(name, invoke(implementation.rustName, ownedOperand(operands[0]!)))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (isTextFormatCallable(implementation)) {
        if (
          call.kind !== 'function' ||
          call.type !== implementation.result ||
          !operands.length ||
          operands[0]!.type !== 'pg_catalog.text' ||
          (implementation.variadic === null && operands.length !== 1) ||
          (call.variadic && (operands.length !== 2 || !isArrayLikeType(operands[1]!.type)))
        )
          throw new UnsupportedCheckRustExpression('Invalid formatting call')
        if (folded) return folded
        const bind = (value: Value): string => {
          const name = fresh('format_value')
          destination.let(name, value)
          return name
        }
        let guard = bind(invoke('make_bool_value', bool(true)))
        const nullness = operands.map((operand) => {
          const state = bind(
            invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
          )
          guard = bind(invoke('concat_argument_guard', guard, state))
          return state
        })
        const payload = call.variadic
            ? bind(invoke('prepare_array_output', ownedOperand(operands[1]!)))
            : null,
          count = bind(
            payload
              ? invoke('format_array_count', borrow(payload))
              : invoke('make_int4_value', int(operands.length - 1)),
          ),
          initial = bind(invoke('format_begin', ownedOperand(operands[0]!), count, guard)),
          state = fresh('format_state'),
          quoteAll = setting('quote_identifiers')
        destination.declare(state, 'TextFormatState', initial)
        const supply = (cell: string, type: string, bitmap: string, lines: Block) => {
          lines.assign(state, invoke('format_before_argument', state, bitmap, quoteAll))
          const inner = block()
          const family = arrayElementFamily(type)
          // The types whose text turns on a setting, which bounds the result where it is not known.
          let hint =
            family !== null &&
            (family === 4 ||
              family === 5 ||
              family === 7 ||
              family === 15 ||
              family === 19 ||
              family === 20 ||
              family === 23 ||
              (family >= 24 && family <= 30))
              ? family
              : 0
          let base = arrayElementBaseType(type)
          while (base.startsWith('array:')) base = arrayElementBaseType(base.slice(6))
          const definition =
            call.inputEnums?.find((item) => enumType(item) === base) ?? binaryEnums.get(base)
          const start = inner.mark()
          let conversion: Value
          try {
            conversion = renderTypedOutput(scope, cell, type, inner, definition)
          } catch (error) {
            if (!(error instanceof UnsupportedCheckRustExpression)) throw error
            inner.rollback(start)
            conversion = invoke(
              error.context ? 'array_contextual_output' : 'array_unsupported_output',
              cell,
            )
            hint = 0
          }
          const original = hint ? fresh('format_original') : null
          if (original) inner.prepend(blockOf((copy) => copy.let(original, cloned(cell))))
          const rendered = fresh('format_rendered')
          inner.let(rendered, conversion)
          inner.assign(
            state,
            original
              ? hint === 5
                ? invoke(
                    'format_accept_timezone',
                    state,
                    rendered,
                    original,
                    quoteAll,
                    setting('time_zone'),
                  )
                : invoke('format_accept_typed', state, rendered, original, int(hint), quoteAll)
              : invoke('format_accept', state, rendered, quoteAll),
          )
          lines.when(invoke('format_should_render', borrow(state)), inner)
        }
        destination.loop(invoke('format_continues', borrow(state)), (body) => {
          body.assign(state, invoke('format_next', state))
          if (payload) {
            const index = fresh('format_index'),
              cell = fresh('format_element'),
              bitmap = fresh('format_nullness'),
              inner = block()
            inner.let(index, invoke('format_argument_index', borrow(state)))
            inner.let(cell, invoke('array_output_element_at', borrow(payload), index))
            inner.let(
              bitmap,
              invoke('concat_array_element_nullness', borrow(payload), cloned(cell)),
            )
            supply(cell, arrayLikeElementType(operands[1]!.type)!, bitmap, inner)
            body.when(invoke('format_needs_argument', borrow(state)), inner)
          } else {
            for (const [index, operand] of operands.entries()) {
              if (!index) continue
              const cell = fresh('format_element'),
                inner = block()
              inner.let(
                cell,
                invoke(
                  `array_element_from_${rustValuePrefix(rustType(operand.type))}`,
                  ownedOperand(operand),
                ),
              )
              supply(cell, operand.type, nullness[index]!, inner)
              body.when(invoke('format_requests', borrow(state), int(index)), inner)
            }
          }
        })
        const input = bind(invoke('make_format_input', state)),
          name = bind(invoke(implementation.rustName, input))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (isTextConcatCallable(implementation)) {
        const fixed = implementation.name === 'concat_ws' ? 1 : 0
        if (
          call.kind !== 'function' ||
          call.type !== implementation.result ||
          operands.length <= fixed ||
          (fixed === 1 && operands[0]!.type !== 'pg_catalog.text') ||
          (call.variadic &&
            (operands.length !== fixed + 1 || !isArrayLikeType(operands[fixed]!.type)))
        )
          throw new UnsupportedCheckRustExpression('Invalid concatenation call')
        if (folded) return folded
        const bind = (value: Value, label = 'concat_value'): string => {
          const name = fresh(label)
          destination.let(name, value)
          return name
        }
        let guard = bind(invoke('make_bool_value', bool(true)))
        const nullness = operands.map((operand) => {
          const state = bind(
            invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
          )
          guard = bind(invoke('concat_argument_guard', guard, state))
          return state
        })
        const separator = bind(
            fixed ? ownedOperand(operands[0]!) : invoke('make_text_value', str('')),
          ),
          state = fresh('concat_state'),
          initial = bind(invoke('concat_begin', separator, guard))
        destination.declare(state, 'TextConcatState', initial)
        const append = (cell: string, type: string, nullness: string, lines: Block) => {
          lines.assign(
            state,
            invoke('concat_before_argument', state, nullness, bool(!call.variadic)),
          )
          const rendered = block()
          let base = arrayElementBaseType(type)
          while (base.startsWith('array:')) base = arrayElementBaseType(base.slice(6))
          const definition =
            call.inputEnums?.find((item) => enumType(item) === base) ?? binaryEnums.get(base)
          const start = rendered.mark()
          let conversion: Value
          try {
            conversion = renderTypedOutput(scope, cell, type, rendered, definition)
          } catch (error) {
            if (!(error instanceof UnsupportedCheckRustExpression)) throw error
            rendered.rollback(start)
            conversion = invoke(
              error.context ? 'array_contextual_output' : 'array_unsupported_output',
              cell,
            )
          }
          const output = fresh('concat_rendered')
          rendered.let(output, conversion)
          rendered.assign(state, invoke('concat_after_argument', state, output))
          lines.when(invoke('concat_should_render', borrow(state)), rendered)
        }
        if (call.variadic) {
          const operand = operands[fixed]!,
            payload = bind(invoke('prepare_array_output', ownedOperand(operand))),
            index = fresh('concat_index'),
            start = bind(invoke('make_int4_value', int(0)))
          destination.assign(state, invoke('concat_variadic_begin', state, nullness[fixed]!))
          destination.declare(index, 'Int4Value', start)
          const cell = fresh('concat_element'),
            bitmap = fresh('concat_nullness'),
            inner = block()
          inner.let(cell, invoke('array_output_element_at', borrow(payload), index))
          inner.let(bitmap, invoke('concat_array_element_nullness', borrow(payload), cloned(cell)))
          append(cell, arrayLikeElementType(operand.type)!, bitmap, inner)
          inner.assign(index, invoke('array_text_next_index', index))
          destination.loop(invoke('array_output_has_element', borrow(payload), index), inner)
        } else {
          for (const [index, operand] of operands.entries()) {
            if (index < fixed) continue
            const cell = bind(
              invoke(
                `array_element_from_${rustValuePrefix(rustType(operand.type))}`,
                ownedOperand(operand),
              ),
            )
            append(cell, operand.type, nullness[index]!, destination)
          }
        }
        const name = bind(invoke(implementation.rustName, state))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (isNullCountCallable(implementation)) {
        if (call.kind !== 'function' || call.type !== implementation.result || !operands.length)
          throw new UnsupportedCheckRustExpression('Invalid null-counting call')
        for (const operand of operands) rustType(operand.type)
        const variadic = call.variadic === true
        if (variadic && (operands.length !== 1 || !isArrayLikeType(operands[0]!.type)))
          throw new UnsupportedCheckRustExpression('Null counting requires one VARIADIC array')
        if (folded) return folded
        const bindArgument = (source: Value): string => {
          const name = fresh('null_count_arguments')
          destination.let(name, source)
          return name
        }
        let arguments_ = variadic
          ? bindArgument(invoke('null_count_array_arguments', ownedOperand(operands[0]!)))
          : bindArgument(invoke('make_null_count_arguments'))
        if (!variadic)
          for (const operand of operands) {
            const nullness = bindArgument(
              invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
            )
            arguments_ = bindArgument(invoke('append_null_count_argument', arguments_, nullness))
          }
        const name = bindArgument(invoke(implementation.rustName, arguments_))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      const anonymousArray = isArrayComparison(implementation)
        ? commonAnonymousRecordType(operands.map((operand) => operand.type))
        : null
      if (anonymousArray)
        operands = operands.map((operand) => ({ ...operand, type: anonymousArray }))
      const vectorTypeNames = isCatalogVectorTypeNames(implementation)
      const arrayRegex = isRegexArrayCallable(call.signature)
      if (isJsonbOrdering(implementation) && known.jsonbOrder !== true)
        return unresolvedCall(call.type)
      const jsonbConversion =
        implementation.kind === 'function' &&
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'to_jsonb' &&
        implementation.args.length === 1 &&
        implementation.args[0] === 'pg_catalog.anyelement' &&
        implementation.result === 'pg_catalog.jsonb' &&
        implementation.strict &&
        implementation.volatility === 's'
      const jsonConversion = isJsonConversion(implementation)
      const jsonbBuilder =
        isJsonbBuilder(implementation) &&
        (implementation.args.length === 0 ? operands.length === 0 : operands.length > 0)
      const jsonBuilder =
        isJsonBuilder(implementation) &&
        (implementation.args.length === 0 ? operands.length === 0 : operands.length > 0)
      const builder = jsonbBuilder || jsonBuilder
      const rawJson = jsonConversion || jsonBuilder
      const jsonpathTimezone = isJsonpathTimezoneCallable(implementation)
      const xmlCast =
        call.signature === builtinCast('pg_catalog.text', 'pg_catalog.xml')?.implementation
      const xmlSend = call.signature === builtinTypeIO('pg_catalog.xml')?.send
      const jsonSend = call.signature === builtinTypeIO('pg_catalog."json"')?.send
      const jsonpathSend = call.signature === builtinTypeIO('pg_catalog.jsonpath')?.send
      const jsonbSend = call.signature === builtinTypeIO('pg_catalog.jsonb')?.send
      const tsvectorSend = call.signature === builtinTypeIO('pg_catalog.tsvector')?.send
      const tsquerySend = call.signature === builtinTypeIO('pg_catalog.tsquery')?.send
      const tsqueryComparison =
        implementation.kind === 'function' &&
        implementation.schema === 'pg_catalog' &&
        [
          'tsquery_cmp',
          'tsquery_eq',
          'tsquery_ne',
          'tsquery_lt',
          'tsquery_le',
          'tsquery_gt',
          'tsquery_ge',
        ].includes(implementation.name) &&
        implementation.args.join(',') === 'pg_catalog.tsquery,pg_catalog.tsquery'
      const tsqueryRewrite =
        implementation.kind === 'function' &&
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'ts_rewrite' &&
        implementation.args.join(',') ===
          'pg_catalog.tsquery,pg_catalog.tsquery,pg_catalog.tsquery' &&
        implementation.result === 'pg_catalog.tsquery'
      const xmlPredicate = isXmlOptionPredicate(implementation)
      const xmlConcat =
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'xmlconcat2' &&
        implementation.args.join(',') === 'pg_catalog.xml,pg_catalog.xml' &&
        implementation.result === 'pg_catalog.xml' &&
        implementation.volatility === 'i' &&
        !implementation.strict &&
        !implementation.returnsSet
      const rangeConstructor = isBuiltinRangeConstructor(implementation)
      const arraySearch = isArraySearch(implementation)
      const arrayStringIO = isArrayStringIO(implementation)
      const arrayFill = isArrayFill(implementation)
      const arrayTrim = isArrayTrim(implementation)
      const arrayReverse = isArrayReverse(implementation)
      const arraySort = isArraySort(implementation)
      const arrayExtremum = isArrayExtremum(implementation)
      const arrayBucket = isArrayBucket(implementation)
      const arrayBinarySend = isArrayBinarySend(implementation)
      const recordBinarySend = isRecordBinarySend(implementation)
      const rangeBinarySend = isRangeBinarySend(implementation)
      const multirangeBinarySend = isMultirangeBinarySend(implementation)
      const arrayRewrite = isArrayRewrite(implementation)
      const arrayTransform = isArrayTransform(implementation)
      const enumSupport = capturedEnumSupport(implementation)
      const enumSend = capturedEnumSend(implementation)
      const transformArray =
        arrayTransform || arrayRewrite
          ? operands[implementation.name === 'array_prepend' ? 1 : 0]?.type
          : undefined
      const enumOperands = implementation.args.flatMap((type, index) =>
        type === 'pg_catalog.anyenum' ? [operands[index]?.type] : [],
      )
      const enumCall = enumOperands.length > 0
      const enumIdentity = enumOperands[0]
      const multirangeTypes = implementation.args.flatMap((type, index) =>
        type === 'pg_catalog.anymultirange' ? [operands[index]?.type] : [],
      )
      const multirangeIdentity = multirangeTypes[0]
      const multirangeProfile =
        multirangeIdentity && multirangeTypes.every((type) => type === multirangeIdentity)
          ? rangeOverride?.multirangeType === multirangeIdentity
            ? rangeOverride
            : multirangeTypeProfile(multirangeIdentity)
          : null
      const rangeTypes = [
        ...(multirangeProfile ? [multirangeProfile.rangeType] : []),
        ...implementation.args.flatMap((type, index) =>
          type === 'pg_catalog.anyrange' ? [operands[index]?.type] : [],
        ),
      ]
      const rangeIdentity = rangeTypes[0]
      const rangeSubtype =
        rangeIdentity && rangeTypes.every((type) => type === rangeIdentity)
          ? rangeOverride?.rangeType === rangeIdentity
            ? rangeOverride.elementType
            : rangeTypeProfile(rangeIdentity)?.elementType
          : undefined
      const resultType =
        multirangeProfile && implementation.result === 'pg_catalog.anymultirange'
          ? multirangeIdentity
          : rangeSubtype && implementation.result === 'pg_catalog.anyelement'
            ? rangeSubtype
            : rangeSubtype && implementation.result === 'pg_catalog.anyrange'
              ? rangeIdentity
              : arraySearch && implementation.name === 'array_positions'
                ? 'array:pg_catalog.int4'
                : arrayTransform || arrayRewrite
                  ? transformArray
                  : enumSupport && implementation.result === 'pg_catalog.anyarray'
                    ? `array:${enumIdentity}`
                    : implementation.result === 'pg_catalog.anyenum'
                      ? enumIdentity
                      : arrayFill
                        ? call.type.startsWith('array:') &&
                          arrayElementBaseType(call.type.slice(6)) === operands[0]?.type
                          ? call.type
                          : null
                        : arrayTrim || arrayReverse || arraySort || arrayExtremum
                          ? operands[0]?.type
                          : arrayStringIO && implementation.name === 'string_to_array'
                            ? 'array:pg_catalog.text'
                            : (catalogScalarType(implementation.result) ?? implementation.result)
      if (
        metadata.kind !== (call.kind === 'cast' ? 'function' : call.kind) ||
        implementation.kind !== 'function' ||
        resultType !== call.type ||
        (!implementation.strict &&
          !isLegacySimilarCallable(implementation) &&
          !isIntegerSumCallable(implementation) &&
          !isTypeFormatCallable(implementation) &&
          !xmlConcat &&
          !rangeConstructor &&
          !enumSupport &&
          !arraySearch &&
          !arrayTransform &&
          !arrayRewrite &&
          !arrayFill &&
          !arrayStringIO &&
          !jsonbBuilder &&
          !jsonBuilder &&
          !isJsonbSetLax(implementation) &&
          !(implementation.schema === 'pg_catalog' && implementation.name === 'overlaps')) ||
        (implementation.volatility !== 'i' &&
          !isTypeFormatCallable(implementation) &&
          !vectorTypeNames &&
          !enumSupport &&
          !enumSend &&
          !arrayBinarySend &&
          !recordBinarySend &&
          !rangeBinarySend &&
          !multirangeBinarySend &&
          !arrayStringIO &&
          !jsonbConversion &&
          !jsonConversion &&
          !jsonbBuilder &&
          !jsonBuilder &&
          !jsonpathTimezone &&
          !xmlCast &&
          !xmlSend &&
          !xmlPredicate &&
          !isMoneyNumericConversion(implementation) &&
          !isTemporalContextCast(implementation) &&
          !isTemporalContextArithmetic(implementation) &&
          !isTemporalContextComparison(implementation) &&
          !isTemporalLocalTimezone(implementation) &&
          !isTemporalInstantConstructor(implementation) &&
          !isTemporalInstantPeriod(implementation) &&
          !isTemporalCurrentAge(implementation) &&
          !isTemporalIntervalFormatting(implementation) &&
          !isTemporalTimestampFormatting(implementation) &&
          !isNumberFormatting(implementation) &&
          !isTemporalTemplateParsing(implementation) &&
          !isTemporalExplicitZoneLookup(implementation) &&
          !isTemporalSessionTruncation(implementation) &&
          !isTemporalSessionExtraction(implementation) &&
          !(
            (['namesend', 'textsend', 'varcharsend', 'bpcharsend'].includes(implementation.name) &&
              implementation.schema === 'pg_catalog' &&
              implementation.args.length === 1 &&
              implementation.args[0] ===
                {
                  namesend: 'pg_catalog.name',
                  textsend: 'pg_catalog.text',
                  varcharsend: 'pg_catalog."varchar"',
                  bpcharsend: 'pg_catalog.bpchar',
                }[implementation.name] &&
              implementation.result === 'pg_catalog.bytea') ||
            (isOidAliasType(implementation.result) &&
              (implementation.name === 'to_' + implementation.result.slice('pg_catalog.'.length) ||
                builtinCast('pg_catalog.text', implementation.result)?.implementation ===
                  call.signature))
          )) ||
        implementation.returnsSet ||
        (!builder && implementation.args.length !== operands.length)
      )
        // A stable or volatile callable is computed only when the database runs it.
        throw new UnsupportedCheckRustExpression(
          `Unsupported Rust CHECK callable: ${call.signature}`,
          implementation.volatility !== 'i',
        )
      const {
        ordering: textOrdering,
        profiledCtype,
        declared: declaredTextCollation,
        textArgument,
        collation: textCollation,
      } = textCallCollation({ ...call, signature: call.signature }, known)
      if (
        textArgument &&
        !arrayRegex &&
        !xmlCast &&
        !supportsTextCallableCollation(call.signature, textCollation) &&
        textOrdering === null &&
        !declaredTextCollation
      )
        return unresolvedCall(call.type)
      rustType(call.type)
      if (
        enumCall &&
        (!enumIdentity?.startsWith('enum:') || enumOperands.some((type) => type !== enumIdentity))
      )
        throw new UnsupportedCheckRustExpression(
          `Rust CHECK enum identity mismatch: ${call.signature}`,
        )
      if (enumSupport) {
        const definition = call.kind === 'cast' ? undefined : call.enum
        if (
          !definition ||
          !enumIdentity ||
          enumType(definition) !== enumIdentity ||
          definition.values.length > 2147483647 ||
          definition.values.some((label) => label.includes('\0'))
        )
          throw new UnsupportedCheckRustExpression('Enum support requires captured label order')
        const safeArguments = operands.map((_, index) =>
          node.kind === 'call' && node.call === call
            ? cannotFail((context) => rustExpressionCanFail(node.operands[index], context))
            : bool(false),
        )
        const args = [
          ...operands.map((operand) => ownedOperand(operand)),
          int(definition.values.length),
          ...(implementation.name === 'enum_range'
            ? [str(enumIdentity)]
            : [str(formatSqlTypeBe(enumIdentity))]),
          ...safeArguments,
        ]
        const name = fresh('enum_support')
        destination.let(name, invoke(implementation.rustName, ...args))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      // The label's text, sent as textsend sends it.
      if (enumSend) {
        const definition =
          (call.kind === 'cast' ? undefined : call.enum) ?? binaryEnums.get(enumIdentity ?? '')
        if (
          !definition ||
          !enumIdentity ||
          enumType(definition) !== enumIdentity ||
          definition.values.length > 2147483647 ||
          definition.values.some((label) => label.includes('\0'))
        )
          throw new UnsupportedCheckRustExpression('Enum output requires captured label order')
        const text = fresh('enum_send_text')
        destination.let(
          text,
          invoke(
            'enum_to_text',
            ownedOperand(operands[0]!),
            str(definition.values.join('\0')),
            int(definition.values.length),
          ),
        )
        return emitCallInner(
          scope,
          { kind: 'function', signature: builtinTypeIO('pg_catalog.text')!.send!, type: call.type },
          [{ name: text, type: 'pg_catalog.text' }],
          destination,
        )
      }
      if (
        !builder &&
        implementation.args.some((type, index) =>
          (arraySearch || arrayTransform || arrayRewrite || arrayBucket) &&
          type === 'pg_catalog.anycompatiblearray' &&
          operands[index]?.type.startsWith('array:')
            ? false
            : (arraySearch || arrayTransform || arrayRewrite || arrayBucket) &&
                type === 'pg_catalog.anycompatible' &&
                operands[
                  arrayBucket || (arrayTransform && implementation.name === 'array_prepend') ? 1 : 0
                ]?.type.startsWith('array:') &&
                arrayElementBaseType(
                  operands[
                    arrayBucket || (arrayTransform && implementation.name === 'array_prepend')
                      ? 1
                      : 0
                  ]!.type.slice(6),
                ) === operands[index]?.type
              ? false
              : type === 'pg_catalog.anymultirange' &&
                  multirangeProfile &&
                  operands[index]?.type === multirangeIdentity
                ? false
                : type === 'pg_catalog.anyrange' &&
                    rangeSubtype &&
                    operands[index]?.type === rangeIdentity
                  ? false
                  : type === 'pg_catalog.anyelement' &&
                      rangeSubtype &&
                      operands[index]?.type === rangeSubtype
                    ? false
                    : type === 'pg_catalog.record' &&
                        (isRecordComparison(implementation) ||
                          isRecordHash(implementation) ||
                          recordBinarySend ||
                          (jsonConversion && implementation.name === 'row_to_json')) &&
                        (compositeProfile(operands[index]?.type ?? '') ||
                          anonymousRecordProfile(operands[index]?.type ?? ''))
                      ? false
                      : type === 'pg_catalog.anyarray' && operands[index]?.type.startsWith('array:')
                        ? false
                        : type === 'pg_catalog.anyenum' && enumCall
                          ? !operands[index]?.type.startsWith('enum:')
                          : type === 'pg_catalog.anyelement' &&
                              (jsonbConversion || jsonConversion || arrayFill)
                            ? false
                            : catalogScalarType(type)?.startsWith('array:') &&
                                operands[index]?.type === catalogScalarType(type)
                              ? false
                              : operands[index]?.type !== type &&
                                !(
                                  call.kind === 'cast' &&
                                  index === 0 &&
                                  castFunctionOver(operands[0]!.type, call, type)
                                ),
        )
      )
        throw new UnsupportedCheckRustExpression(
          `Unsupported Rust CHECK callable arguments: ${call.signature}`,
        )
      for (const operand of operands) rustType(operand.type)
      if (folded) return folded
      if (
        call.kind !== 'cast' &&
        ((call.collationConflict && raisesOnCollationConflict(call.signature)) ||
          (call.collationNondeterministic && raisesOnNondeterministicCollation(call.signature)))
      ) {
        let state = destination.bind('value', invoke('collation_conflict_start'))
        for (const operand of operands) {
          const nullness = destination.bind(
            'value',
            invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
          )
          state = destination.bind('value', invoke('collation_conflict_argument', state, nullness))
        }
        const finished = destination.bind(
          'value',
          invoke(
            call.collationConflict
              ? 'collation_conflict_finish'
              : 'nondeterministic_collation_finish',
            state,
            str(
              call.collationConflict
                ? collationConflictMessage(call.signature)
                : nondeterministicCollationMessage(call.signature),
            ),
          ),
        )
        const prefix = rustValuePrefix(rustType(call.type))
        const name = fresh('collation_conflict')
        destination.let(
          name,
          invoke(prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`, finished),
        )
        return { name, type: call.type }
      }
      if (
        (textOrdering !== null || declaredTextCollation) &&
        !arrayRegex &&
        !xmlCast &&
        !supportsTextCallableCollation(call.signature, textCollation)
      ) {
        const guard = fresh('ordering_context')
        destination.declare(guard, 'CheckOutcome', invoke('check_unknown'))
        for (const operand of operands) {
          const nullness = fresh('ordering_argument_null')
          const state = fresh('ordering_argument_state')
          destination.let(
            nullness,
            invoke(`${rustValuePrefix(rustType(operand.type))}_is_null`, ownedOperand(operand)),
          )
          destination.let(state, invoke('check_from_bool', nullness))
          destination.assign(guard, invoke('constant_finish', guard, state))
        }
        const name = fresh('ordering_unknown')
        const prefix = rustValuePrefix(rustType(call.type))
        destination.let(
          name,
          invoke(prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`, guard),
        )
        return { name, type: call.type }
      }
      if (rangeSubtype && implementation.result === 'pg_catalog.anyelement') {
        const cell = fresh('range_bound')
        const name = fresh('range_value')
        callables.add(implementation.rustName)
        destination.let(
          cell,
          invoke(implementation.rustName, ...operands.map((operand) => ownedOperand(operand))),
        )
        destination.let(
          name,
          invoke(`array_element_to_${rustValuePrefix(rustType(call.type))}`, cell),
        )
        return { name, type: call.type }
      }
      if (rangeSubtype && implementation.args.includes('pg_catalog.anyelement')) {
        const args = operands.map((operand, index) =>
          implementation.args[index] === 'pg_catalog.anyelement'
            ? destination.bind(
                'value',
                invoke(
                  `array_element_from_${rustValuePrefix(rustType(operand.type))}`,
                  ownedOperand(operand),
                ),
              )
            : ownedOperand(operand),
        )
        callables.add(implementation.rustName)
        return {
          name: destination.bind('value', invoke(implementation.rustName, ...args)),
          type: call.type,
        }
      }
      if (arrayBinarySend || recordBinarySend) {
        const bindBinary = (value: Value, lines = destination): string => {
          const name = fresh('container_binary_value')
          lines.let(name, value)
          return name
        }
        const sendSignature = (type: string): string | null | undefined => {
          type = arrayElementBaseType(type)
          if (isCatalogVectorType(type)) return builtinTypeIO(type)?.send
          if (isArrayLikeType(type)) return builtinTypeIO('pg_catalog._int4')?.send
          if (compositeProfile(type) || anonymousRecordProfile(type))
            return builtinTypeIO('pg_catalog.record')?.send
          const range = rangeTypeProfile(type),
            multi = multirangeTypeProfile(type)
          if (range || multi) return multi ? multi.multirangeSend : range!.send
          if (type.startsWith('enum:')) {
            const send = builtinCallables().find(
              (item) =>
                item.kind === 'function' &&
                item.schema === 'pg_catalog' &&
                item.name === 'enum_send' &&
                item.args.join(',') === 'pg_catalog.anyenum' &&
                item.result === 'pg_catalog.bytea',
            )
            return send ? callableIdentity(send) : undefined
          }
          return builtinTypeIO(type)?.send
        }
        // The types the call's bytes name, where its caller knows them.
        const binaryTypes = call.kind === 'cast' ? undefined : call.binaryTypes
        const sendChild = (
          cell: string,
          type: string | null,
          lines: Block,
          selected?: string | null,
          definition?: EnumDefinition,
          named?: BinaryTypes,
        ): string => {
          if (!type)
            return bindBinary(
              invoke('container_binary_missing', cloned(cell), bool(false), bool(true), str('')),
              lines,
            )
          type = arrayElementBaseType(type)
          const signature = selected === undefined ? sendSignature(type) : selected
          const metadata = signature ? builtinCallable(signature) : null
          if (
            !metadata ||
            metadata.kind !== 'function' ||
            metadata.schema !== 'pg_catalog' ||
            !metadata.strict ||
            metadata.returnsSet ||
            metadata.result !== 'pg_catalog.bytea' ||
            metadata.args.length !== 1
          )
            return bindBinary(
              invoke(
                'container_binary_missing',
                cloned(cell),
                bool(signature === null),
                bool(false),
                str(formatSqlTypeBe(type)),
              ),
              lines,
            )
          const prefix = rustValuePrefix(rustType(type))
          // The element is read only once its send support is known: a binding the missing
          // branches leave unread does not compile in Go.
          const scalar = () => bindBinary(invoke(`array_element_to_${prefix}`, cloned(cell)), lines)
          if (
            type.startsWith('enum:') &&
            metadata.name === 'enum_send' &&
            metadata.args[0] === 'pg_catalog.anyenum'
          ) {
            const labels = definition ?? binaryEnums.get(type)
            if (!labels)
              return bindBinary(
                invoke(
                  'container_binary_missing',
                  cloned(cell),
                  bool(false),
                  bool(true),
                  str(formatSqlTypeBe(type)),
                ),
                lines,
              )
            const text = bindBinary(
              invoke(
                'enum_to_text',
                scalar(),
                str(labels.values.join('\0')),
                int(labels.values.length),
              ),
              lines,
            )
            const result = emitCallInner(
              scope,
              {
                kind: 'function',
                signature: builtinTypeIO('pg_catalog.text')!.send!,
                type: 'pg_catalog.bytea',
              },
              [{ name: text, type: 'pg_catalog.text' }],
              lines,
            )
            return bindBinary(
              invoke('container_binary_cell', cloned(cell), ownedOperand(result)),
              lines,
            )
          }
          if (!checkRustCallableNames().has(metadata.rustName))
            return bindBinary(
              invoke(
                'container_binary_missing',
                cloned(cell),
                bool(false),
                bool(false),
                str(formatSqlTypeBe(type)),
              ),
              lines,
            )
          const parameter = metadata.args[0]!
          const generic = [
            type,
            'pg_catalog.anyarray',
            'pg_catalog.anyrange',
            'pg_catalog.anymultirange',
            'pg_catalog.record',
          ].includes(parameter)
          const shared = !generic && rustType(type) === rustType(parameter)
          if (!generic && !shared && builtinCast(type, parameter)?.method !== 'b')
            return bindBinary(
              invoke(
                'container_binary_missing',
                cloned(cell),
                bool(false),
                bool(false),
                str(formatSqlTypeBe(type)),
              ),
              lines,
            )
          let argument = { name: scalar(), type }
          if (!generic)
            argument = shared
              ? { ...argument, type: parameter }
              : emitCallInner(
                  scope,
                  { kind: 'cast', signature: null, type: parameter },
                  [argument],
                  lines,
                )
          const result = emitCallInner(
            scope,
            {
              kind: 'function',
              signature: signature!,
              type: 'pg_catalog.bytea',
              ...(named ? { binaryTypes: named } : {}),
            },
            [argument],
            lines,
          )
          return bindBinary(
            invoke('container_binary_cell', cloned(cell), ownedOperand(result)),
            lines,
          )
        }
        const operand = operands[0]!
        let result: string
        if (arrayBinarySend) {
          if (!operand.type.startsWith('array:'))
            throw new UnsupportedCheckRustExpression(
              'Array binary output requires a concrete element type',
            )
          const elementType = operand.type.slice(6),
            signature = sendSignature(elementType)
          const payload = bindBinary(invoke('prepare_array_output', ownedOperand(operand)))
          // A built-in element type's OID is the catalog's own; any other is the deployment's.
          const elementOid =
            binaryTypes?.element?.oid ?? builtinTypeResolution(elementType)?.oid ?? -1
          const initial = bindBinary(
            invoke(
              'array_binary_header',
              borrow(payload),
              int(signature === null ? 0 : signature === undefined ? -1 : 1),
              int(elementOid, 'i64'),
              str(formatSqlTypeBe(elementType)),
            ),
          )
          const index = fresh('array_binary_index')
          result = fresh('array_binary_result')
          destination.declare(result, 'ByteaValue', initial)
          destination.declare(index, 'Int4Value', invoke('make_int4_value', int(0)))
          const body = block()
          const cell = bindBinary(invoke('array_output_element_at', borrow(payload), index), body)
          const bytes = sendChild(
            cell,
            elementType,
            body,
            undefined,
            undefined,
            binaryTypes?.element,
          )
          body.assign(result, invoke('container_binary_frame', result, bytes, int(-2, 'i64')))
          body.assign(index, invoke('array_text_next_index', index))
          destination.loop(
            invoke('array_binary_has_element', borrow(payload), index, cloned(result)),
            body,
          )
        } else {
          const initial = bindBinary(invoke('record_binary_initial', ownedOperand(operand)))
          result = fresh('record_binary_result')
          destination.declare(result, 'ByteaValue', initial)
          const layouts = recordComparisonLayouts(operand.type)
          if (!layouts)
            throw new UnsupportedCheckRustExpression(
              'Record binary output requires captured layouts',
            )
          for (const layout of layouts) {
            for (const node of layout.profile?.graph.definitions ?? [])
              if (node.kind === 'e' && node.enumLabels)
                binaryEnums.set(enumType(node), {
                  schema: node.schema,
                  name: node.name,
                  values: node.enumLabels,
                })
            const lines = block(),
              start = bindBinary(invoke('record_binary_count', int(layout.fields.length)), lines),
              current = fresh('record_binary_fields')
            lines.declare(current, 'ByteaValue', start)
            const fields = layout.profile?.graph.definitions.find(
              (node) => node.identity === layout.profile!.identity,
            )?.fields
            for (const [index, field] of layout.fields.entries()) {
              const body = block()
              const position = bindBinary(invoke('make_int4_value', int(index)), body)
              const cell = bindBinary(
                invoke('composite_field_at', ownedOperand(operand), position),
                body,
              )
              const physical =
                layout.profile && fields?.[index]
                  ? compositePhysicalType(layout.profile, fields[index]!.type)
                  : null
              const definition =
                physical?.kind === 'e'
                  ? {
                      schema: physical.schema,
                      name: physical.name,
                      values: physical.enumLabels ?? [],
                    }
                  : undefined
              const named = binaryTypes?.fields?.[index]
              const bytes = sendChild(cell, field.type, body, physical?.send, definition, named)
              body.assign(
                current,
                invoke('container_binary_frame', current, bytes, int(named?.oid ?? -1, 'i64')),
              )
              lines.when(invoke('container_binary_continues', cloned(current)), body)
            }
            lines.assign(result, current)
            destination.when(
              invoke(
                'composite_output_matches',
                ownedOperand(operand),
                str(layout.identity),
                int(layout.fields.length),
              ),
              lines,
            )
          }
        }
        callables.add(implementation.rustName)
        return {
          name: bindBinary(invoke(implementation.rustName, ownedOperand(operand), result)),
          type: call.type,
        }
      }
      if (multirangeBinarySend || isMultirangeHash(implementation)) {
        const bindMultirange = (expression: Value): string => {
          const name = fresh('multirange_binary_value')
          destination.let(name, expression)
          return name
        }
        if (!multirangeProfile || !rangeSubtype)
          throw new UnsupportedCheckRustExpression(
            'Multirange binary operations need one captured range identity',
          )
        const extended = implementation.args.length === 2
        const hashSupport = rangeHashSupport(multirangeProfile, extended)
        if (!multirangeBinarySend && !hashSupport.compatible)
          throw new UnsupportedCheckRustExpression(
            'Multirange hashing requires compatible subtype equality/hash classes without runtime type-cache dependencies',
          )
        const width = extended ? '64' : '32'
        if (!multirangeBinarySend && !hashSupport.available) {
          const state = bindMultirange(invoke('multirange_is_null', ownedOperand(operands[0]!)))
          const seed = extended
            ? ownedOperand(operands[1]!)
            : bindMultirange(invoke('make_int8_value', int(0, 'i64')))
          return {
            name: bindMultirange(
              invoke(`range_hash_missing${width}`, state, seed, str(formatSqlTypeBe(rangeSubtype))),
            ),
            type: call.type,
          }
        }
        const memberSupport = builtinTypeComparison('pg_catalog.int4range')
        const memberSignature = multirangeBinarySend
          ? multirangeProfile.send
          : extended
            ? memberSupport?.hashExtended
            : memberSupport?.hash
        const memberMetadata = memberSignature ? builtinCallable(memberSignature) : null
        const outerSupport = builtinTypeComparison('pg_catalog.int4multirange')
        const outerSignature = multirangeBinarySend
          ? multirangeProfile.multirangeSend
          : extended
            ? outerSupport?.hashExtended
            : outerSupport?.hash
        if (
          !memberMetadata ||
          memberMetadata.kind !== 'function' ||
          !memberSignature ||
          outerSignature !== call.signature ||
          !(multirangeBinarySend
            ? isRangeBinarySend(memberMetadata)
            : isRangeHash(memberMetadata)) ||
          !checkRustCallableNames().has(memberMetadata.rustName)
        )
          throw new UnsupportedCheckRustExpression(
            'Multirange binary operation requires captured range support',
          )
        const nativeContext = hashSupport.context
        const orders: OperandLike[] = multirangeBinarySend
          ? [int(0)]
          : hashByteOrder !== undefined
            ? [hashByteOrder]
            : nativeContext
              ? byteOrders()
              : [int(1)]
        const input = operands[0]!
        const seed = extended ? operands[1]!.name : fresh('multirange_binary_seed')
        if (!extended && !multirangeBinarySend)
          destination.let(seed, invoke('make_int8_value', int(0, 'i64')))
        const state = bindMultirange(invoke('multirange_is_null', ownedOperand(input)))
        const payload = bindMultirange(invoke('multirange_binary_payload', ownedOperand(input)))
        const count = bindMultirange(invoke('multirange_binary_count', borrow(payload)))
        const initial = bindMultirange(
          multirangeBinarySend
            ? invoke('multirange_binary_initial_send', state, count)
            : invoke(`multirange_binary_initial${width}`, state, count, seed),
        )
        const index = fresh('multirange_binary_index')
        const start = bindMultirange(invoke('make_int4_value', int(0)))
        const results = orders.map(() => fresh('multirange_binary_result'))
        destination.declare(index, 'Int4Value', start)
        for (const result of results)
          destination.declare(
            result,
            rustType(call.type),
            multirangeBinarySend ? cloned(initial) : initial,
          )
        const member = fresh('multirange_binary_member')
        const body = block()
        body.let(member, invoke('multirange_binary_member', borrow(payload), index))
        for (const [position, order] of orders.entries()) {
          const result = emitCallInner(
            scope,
            { kind: 'function', signature: memberSignature, type: call.type },
            [
              { name: member, type: multirangeProfile.rangeType },
              ...(extended ? [operands[1]!] : []),
            ],
            body,
            undefined,
            order,
            undefined,
            multirangeProfile,
          )
          body.assign(
            results[position]!,
            invoke(
              multirangeBinarySend ? 'multirange_binary_append' : 'array_hash_step' + width,
              results[position]!,
              ownedOperand(result),
            ),
          )
        }
        body.assign(index, invoke('array_text_next_index', index))
        const first = results[0]!
        const condition = multirangeBinarySend
          ? invoke('multirange_binary_continues_send', count, index, cloned(first))
          : invoke(`multirange_binary_continues${width}`, count, index, first, results[1] ?? first)
        destination.loop(condition, body)
        const finished = multirangeBinarySend
          ? first
          : bindMultirange(invoke(`array_hash_finish${width}`, first, results[1] ?? first))
        callables.add(implementation.rustName)
        return {
          name: bindMultirange(invoke(implementation.rustName, finished)),
          type: call.type,
        }
      }
      if (rangeBinarySend || isRangeHash(implementation)) {
        const bindRange = (expression: Value): string => {
          const name = fresh('range_binary_value')
          destination.let(name, expression)
          return name
        }
        const input = operands[0]!
        const range =
          rangeOverride?.rangeType === input.type ? rangeOverride : rangeTypeProfile(input.type)
        if (!range || !rangeSubtype)
          throw new UnsupportedCheckRustExpression(
            'Range binary operations need one captured range identity',
          )
        const extended = implementation.args.length === 2
        const hashSupport = rangeHashSupport(range, extended)
        if (!rangeBinarySend && !hashSupport.compatible)
          throw new UnsupportedCheckRustExpression(
            'Range hashing requires compatible subtype equality/hash classes without runtime type-cache dependencies',
          )
        const signature = rangeBinarySend
          ? range.subtypeSend
          : extended
            ? range.subtypeHashExtended
            : range.subtypeHash
        if (!rangeBinarySend && !hashSupport.available) {
          const state = bindRange(invoke('range_is_null', ownedOperand(input)))
          const seed = extended
            ? ownedOperand(operands[1]!)
            : bindRange(invoke('make_int8_value', int(0, 'i64')))
          return {
            name: bindRange(
              invoke(
                `range_hash_missing${extended ? '64' : '32'}`,
                state,
                seed,
                str(formatSqlTypeBe(rangeSubtype)),
              ),
            ),
            type: call.type,
          }
        }
        const scalar = signature ? builtinCallable(signature) : null
        const enumSend =
          rangeBinarySend &&
          range.subtypeEnum !== undefined &&
          scalar?.kind === 'function' &&
          scalar.schema === 'pg_catalog' &&
          scalar.name === 'enum_send' &&
          scalar.args.join(',') === 'pg_catalog.anyenum' &&
          scalar.volatility === 's'
        const arraySupport =
          isArrayLikeType(rangeSubtype) &&
          scalar != null &&
          (rangeBinarySend ? isArrayBinarySend(scalar) : isArrayHash(scalar))
        const nestedType = rangeTypeProfile(rangeSubtype) ?? multirangeTypeProfile(rangeSubtype)
        const nestedProfile = nestedType
          ? (rangeNestedProfile(range, nestedType.identity) ?? nestedType)
          : null
        const nestedSupport =
          nestedProfile &&
          scalar != null &&
          (rangeContainerKind(rangeSubtype) === 42
            ? rangeBinarySend
              ? isRangeBinarySend(scalar)
              : isRangeHash(scalar)
            : rangeContainerKind(rangeSubtype) === 43 &&
              (rangeBinarySend ? isMultirangeBinarySend(scalar) : isMultirangeHash(scalar)))
        const recordSupport =
          compositeProfile(rangeSubtype) !== null &&
          scalar != null &&
          (rangeBinarySend ? isRecordBinarySend(scalar) : isRecordHash(scalar))
        if (
          !scalar ||
          scalar.kind !== 'function' ||
          !scalar.strict ||
          scalar.returnsSet ||
          (scalar.volatility !== 'i' &&
            !enumSend &&
            !arraySupport &&
            !nestedSupport &&
            !recordSupport &&
            !(
              rangeBinarySend &&
              scalar.schema === 'pg_catalog' &&
              ['textsend', 'namesend', 'varcharsend', 'bpcharsend'].includes(scalar.name) &&
              scalar.args[0] ===
                {
                  namesend: 'pg_catalog.name',
                  textsend: 'pg_catalog.text',
                  varcharsend: 'pg_catalog."varchar"',
                  bpcharsend: 'pg_catalog.bpchar',
                }[scalar.name] &&
              scalar.volatility === 's'
            )) ||
          scalar.result !== call.type ||
          (scalar.args[0] !== rangeSubtype &&
            !(range.subtypeEnum && scalar.args[0] === 'pg_catalog.anyenum') &&
            !(arraySupport && scalar.args[0] === 'pg_catalog.anyarray') &&
            !(recordSupport && scalar.args[0] === 'pg_catalog.record') &&
            !(
              nestedSupport &&
              ['pg_catalog.anyrange', 'pg_catalog.anymultirange'].includes(scalar.args[0] ?? '')
            ) &&
            (!scalar.args[0] || builtinCast(rangeSubtype, scalar.args[0])?.method !== 'b')) ||
          scalar.args.length !== (extended ? 2 : 1) ||
          (extended && scalar.args[1] !== 'pg_catalog.int8') ||
          (!enumSend && !checkRustCallableNames().has(scalar.rustName)) ||
          (rangeBinarySend && range.send !== call.signature)
        )
          throw new UnsupportedCheckRustExpression(
            'Range binary operation requires captured subtype support',
          )
        const deferredTextHash =
          !rangeBinarySend &&
          ['pg_catalog.text', 'pg_catalog."varchar"', 'pg_catalog.bpchar'].includes(
            range.elementType,
          ) &&
          range.collationDeterministic !== true
        const bounds = (deferredTextHash ? [] : [false, true]).map((upper) => {
          const cell = bindRange(invoke('range_bound', ownedOperand(input), bool(upper)))
          const bound = {
            name: bindRange(
              invoke(`array_element_to_${rustValuePrefix(rustType(rangeSubtype))}`, cell),
            ),
            type: rangeSubtype,
          }
          return scalar.args[0] === rangeSubtype ||
            (range.subtypeEnum && scalar.args[0] === 'pg_catalog.anyenum') ||
            arraySupport ||
            nestedSupport ||
            recordSupport
            ? bound
            : emitCallInner(
                scope,
                { kind: 'cast', signature: null, type: scalar.args[0]! },
                [bound],
                destination,
              )
        })
        if (rangeBinarySend) {
          const bytes = bounds.map((bound) => {
            if (enumSend) {
              const text = bindRange(
                invoke(
                  'enum_to_text',
                  ownedOperand(bound),
                  ...rangeDefinitionArguments(range, rangeComparison, bindValue),
                ),
              )
              return emitCallInner(
                scope,
                {
                  kind: 'function',
                  signature: builtinTypeIO('pg_catalog.text')!.send!,
                  type: 'pg_catalog.bytea',
                },
                [{ name: text, type: 'pg_catalog.text' }],
                destination,
              )
            }
            return emitCallInner(
              scope,
              { kind: 'function', signature: signature!, type: 'pg_catalog.bytea' },
              [bound],
              destination,
              undefined,
              undefined,
              undefined,
              nestedProfile ?? undefined,
            )
          })
          callables.add(implementation.rustName)
          return {
            name: bindRange(
              invoke(
                implementation.rustName,
                ownedOperand(input),
                ...bytes.map((operand) => ownedOperand(operand)),
              ),
            ),
            type: call.type,
          }
        }
        const flags = {
          name: bindRange(invoke('range_hash_flags', ownedOperand(input))),
          type: 'pg_catalog.int4' as const,
        }
        const flagSupport = builtinTypeComparison('pg_catalog.int4')!
        const flagSignature = (extended ? flagSupport.hashExtended : flagSupport.hash)!
        const seed = extended ? operands[1]! : null
        const basis = emitCallInner(
          scope,
          { kind: 'function', signature: flagSignature, type: call.type },
          [flags, ...(seed ? [seed] : [])],
          destination,
        )
        const context = hashSupport.context ?? (recordSupport ? 'bytes' : null)
        const orders =
          hashByteOrder !== undefined ? [hashByteOrder] : context ? byteOrders() : [int(1)]
        const alternatives = orders.map((order) => {
          const hashes: OperandLike[] = deferredTextHash
            ? [false, true].map(() => bindRange(invoke(`${extended ? 'int8' : 'int4'}_unknown`)))
            : bounds.map((bound) => {
                if (arraySupport || nestedSupport || recordSupport) {
                  const result = emitCallInner(
                    scope,
                    {
                      kind: 'function',
                      signature: signature!,
                      type: call.type,
                      collation:
                        range.collationByCodePoint === true
                          ? 'C'
                          : range.collationDeterministic === true
                            ? 'deterministic'
                            : undefined,
                      collationDefault: range.collationIsDefault === true,
                    },
                    [bound, ...(seed ? [seed] : [])],
                    destination,
                    undefined,
                    order,
                    rangeArrayHashPlan(range) ?? undefined,
                    nestedProfile ?? undefined,
                  )
                  return ownedOperand(result)
                }
                const args = [
                  ownedOperand(bound),
                  ...(seed ? [ownedOperand(seed)] : []),
                  ...(context ? [order] : []),
                  ...(context === 'text' ? [setting('server_utf8')] : []),
                ]
                callables.add(scalar.rustName)
                return bindRange(invoke(scalar.rustName, ...args))
              })
          callables.add(implementation.rustName)
          return bindRange(
            invoke(
              implementation.rustName,
              ownedOperand(input),
              ...(seed ? [ownedOperand(seed)] : []),
              ownedOperand(basis),
              ...hashes,
            ),
          )
        })
        const name =
          alternatives.length === 1
            ? alternatives[0]!
            : bindRange(invoke(`array_hash_finish${extended ? '64' : '32'}`, ...alternatives))
        return { name, type: call.type }
      }
      if (isArrayHash(implementation)) {
        const arrayType = operands[0]?.type
        if (!arrayType?.startsWith('array:'))
          throw new UnsupportedCheckRustExpression(
            'Array hashing requires one concrete array identity',
          )
        const elementType = arrayType.slice(6),
          family = arrayElementFamily(elementType)
        let leaf = arrayElementBaseType(elementType)
        while (leaf.startsWith('array:')) leaf = arrayElementBaseType(leaf.slice(6))
        const recordLeaf = compositeProfile(leaf) !== null || anonymousRecordProfile(leaf) !== null
        const defaults =
          arrayHashPlan?.element ??
          arrayElementComparison(elementType) ??
          (anonymousRecordProfile(arrayElementBaseType(elementType))
            ? {
                hash: recordFieldHashSupport(elementType, false).signature,
                hashExtended: recordFieldHashSupport(elementType, true).signature,
              }
            : null)
        if (family === null || !defaults)
          throw new UnsupportedCheckRustExpression(
            'Array hashing requires captured element support metadata',
          )
        const extended = implementation.args.length === 2,
          width = extended ? '64' : '32'
        const selected = extended ? defaults.hashExtended : defaults.hash
        const scalar = selected ? builtinCallable(selected) : null
        const effectiveCollation = () => callCollation(call, byCodePoint(callOrder(call)))
        const hashContext = scalar ? nativeHashContext(scalar) : null
        const portableHash =
          !!scalar &&
          scalar.kind === 'function' &&
          scalar.strict &&
          !scalar.returnsSet &&
          scalar.volatility === 'i' &&
          scalar.result === call.type &&
          checkRustCallableNames().has(scalar.rustName)
        // A text hash that waits only on the collation provider names a database fact.
        const waitsUnder = (ordered: boolean): boolean =>
          ['pg_catalog.text', 'pg_catalog.bpchar', 'pg_catalog.name'].includes(
            scalar?.args[0] ?? '',
          ) && !supportsTextCallableCollation(selected!, callCollation(call, ordered))
        // Whether the hash waits on the collation, and whether it does so only where its order is
        // not known to be by code point.
        const contextHash = () => waitsUnder(byCodePoint(callOrder(call)))
        const collationHash = callOrder(call) !== null && waitsUnder(false) && !waitsUnder(true)
        let leafType = arrayElementBaseType(elementType)
        while (leafType.startsWith('array:')) leafType = arrayElementBaseType(leafType.slice(6))
        let capturedLeaf = arrayHashPlan
        while (capturedLeaf?.child) {
          const hash = extended ? capturedLeaf.element.hashExtended : capturedLeaf.element.hash
          const metadata = hash ? builtinCallable(hash) : null
          if (!metadata || !isArrayHash(metadata)) break
          capturedLeaf = capturedLeaf.child
        }
        const leafSupport = capturedLeaf?.element ?? arrayElementComparison(leafType)
        const leafHash = extended ? leafSupport?.hashExtended : leafSupport?.hash
        const leafRange =
          capturedLeaf?.range ?? rangeTypeProfile(leafType) ?? multirangeTypeProfile(leafType)
        if (
          leafRange &&
          (!rangeHashSupport(leafRange, extended).compatible ||
            (rangeTypeProfile(leafType)
              ? leafRange.rangeHashEqualityCompatible
              : leafRange.multirangeHashEqualityCompatible) !== true)
        )
          throw new UnsupportedCheckRustExpression(
            'Range array hashing requires compatible equality/hash classes without runtime type-cache dependencies',
          )
        const nativeHash = extended ? leafSupport?.hashExtended : leafSupport?.hash
        const nativeMetadata = nativeHash ? builtinCallable(nativeHash) : null
        const nativeContext = leafRange
          ? rangeHashSupport(leafRange, extended).context
          : nativeMetadata
            ? nativeHashContext(nativeMetadata)
            : null
        const missingRangeHash = leafRange && !rangeHashSupport(leafRange, extended).available
        const orders =
          hashByteOrder !== undefined
            ? [hashByteOrder]
            : nativeContext || recordLeaf
              ? byteOrders()
              : [int(0)]
        // An int8 seed is passed by value, so the extended seed operand is its binding.
        const seed = extended ? operands[1]!.name : fresh('array_hash_seed')
        if (!extended) destination.let(seed, invoke('make_int8_value', int(0, 'i64')))
        const payload = fresh('array_hash_plan'),
          initial = fresh('array_hash_basis'),
          index = fresh('array_hash_index'),
          start = fresh('array_hash_start')
        const results = orders.map(() => fresh('array_hash_result'))
        destination.let(
          payload,
          recordLeaf
            ? invoke(
                'prepare_record_array_hash',
                ownedOperand(operands[0]!),
                seed,
                int(
                  anonymousRecordProfile(arrayElementBaseType(elementType))
                    ? extended
                      ? 0
                      : 1
                    : recordFieldHashSupport(elementType, extended).availability,
                ),
                bool(extended),
                str(formatSqlTypeBe(elementType)),
              )
            : invoke(
                'prepare_array_hash',
                ownedOperand(operands[0]!),
                seed,
                bool(selected !== null && leafHash != null && !missingRangeHash),
              ),
        )
        destination.let(
          initial,
          invoke(extended ? 'array_hash_initial64' : 'array_comparison_initial', borrow(payload)),
        )
        destination.let(start, invoke('make_int4_value', int(0)))
        destination.declare(index, 'Int4Value', start)
        for (const result of results)
          destination.declare(result, extended ? 'Int8Value' : 'Int4Value', initial)
        const element = fresh('array_hash_element'),
          value = fresh('array_hash_scalar'),
          nullness = fresh('array_hash_nullness')
        const prefix = rustValuePrefix(rustType(elementType))
        const body = block()
        body.let(
          element,
          invoke('array_comparison_element_at', borrow(payload), index, bool(false)),
        )
        body.let(value, invoke(`array_element_to_${prefix}`, element))
        body.let(
          nullness,
          invoke(`${prefix}_is_null`, ownedOperand({ name: value, type: elementType })),
        )
        const baseType = arrayElementBaseType(elementType)
        let argument = { name: value, type: baseType }
        if (
          portableHash &&
          !waitsUnder(true) &&
          scalar &&
          scalar.args[0] !== baseType &&
          scalar.args[0] !== 'pg_catalog.anyenum' &&
          !(scalar.args[0] === 'pg_catalog.anyrange' && isRangeType(baseType)) &&
          !(scalar.args[0] === 'pg_catalog.anymultirange' && isMultirangeType(baseType)) &&
          !(scalar.args[0] === 'pg_catalog.anyarray' && isArrayLikeType(baseType)) &&
          !(
            scalar.args[0] === 'pg_catalog.record' &&
            (compositeProfile(baseType) || anonymousRecordProfile(baseType))
          )
        ) {
          const target = scalar.args[0]
          if (!target || builtinCast(baseType, target)?.method !== 'b')
            throw new UnsupportedCheckRustExpression(
              'Array element hash requires its catalog binary relabel',
            )
          argument = emitCall(
            scope,
            { kind: 'cast', signature: null, type: target },
            [argument],
            body,
          )
        }
        for (const [position, order] of orders.entries()) {
          const hash = fresh('array_element_hash')
          body.declare(
            hash,
            extended ? 'Int8Value' : 'Int4Value',
            invoke(`array_hash_cell${width}`, nullness),
          )
          const required = block()
          const hashElement = (required: Block): void => {
            if (portableHash && !contextHash() && scalar) {
              if (
                isArrayHash(scalar) ||
                isRangeHash(scalar) ||
                isMultirangeHash(scalar) ||
                isRecordHash(scalar)
              ) {
                const result = emitCallInner(
                  scope,
                  {
                    kind: 'function',
                    signature: selected!,
                    type: call.type,
                    collation: effectiveCollation(),
                  },
                  [argument, ...(extended ? [{ name: seed, type: 'pg_catalog.int8' }] : [])],
                  required,
                  undefined,
                  order,
                  arrayHashPlan?.child ?? undefined,
                  arrayHashPlan?.range ?? undefined,
                )
                required.assign(hash, result.name)
              } else {
                const args: OperandLike[] = [ownedOperand(argument), ...(extended ? [seed] : [])]
                if (hashContext) args.push(order)
                if (hashContext === 'text') args.push(setting('server_utf8'))
                required.assign(hash, invoke(scalar.rustName, ...args))
                callables.add(scalar.rustName)
              }
            } else
              required.assign(
                hash,
                invoke(
                  `${extended ? 'int8' : 'int4'}_unresolved`,
                  int((portableHash && contextHash()) || (!!selected && !scalar) ? 1 : 2),
                ),
              )
          }
          if (collationHash) branchOnSetting(callOrder(call)!, required, hashElement)
          else hashElement(required)
          body.when(invoke(`array_hash_requires_scalar${width}`, hash), required)
          body.assign(
            results[position]!,
            invoke(`array_hash_step${width}`, results[position]!, hash),
          )
        }
        body.assign(index, invoke('array_text_next_index', index))
        const first = results[0]!,
          second = results[1] ?? first
        const finished = fresh('array_hash_finished'),
          name = fresh('value')
        destination.loop(
          invoke(`array_hash_continues${width}`, borrow(payload), index, first, second),
          body,
        )
        destination.let(finished, invoke(`array_hash_finish${width}`, first, second))
        destination.let(name, invoke(implementation.rustName, finished))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (arrayStringIO) {
        callables.add(implementation.rustName)
        const name = fresh('array_string_io')
        const args: OperandLike[] = operands.map((operand) => ownedOperand(operand))
        if (implementation.name === 'string_to_array') {
          args.push(
            bool(call.kind !== 'cast' && ['C', 'deterministic'].includes(call.collation ?? '')),
            setting('server_utf8'),
          )
        } else {
          const elementType = operands[0]!.type.slice(6)
          const payload = fresh('array_string_output')
          let marker = args[2]
          if (!marker) {
            const missing = fresh('array_null_marker')
            destination.let(missing, invoke('text_null'))
            marker = missing
          }
          destination.let(
            payload,
            invoke('prepare_array_string_output', args[0]!, args[1]!, marker),
          )
          const rendered = renderArrayOutput(
            scope,
            payload,
            elementType,
            call.kind === 'cast' ? undefined : call.enum,
            destination,
          )
          args.splice(1, 0, rendered)
        }
        destination.let(name, invoke(implementation.rustName, ...args))
        return { name, type: call.type }
      }
      if (arrayFill) {
        const elementType = call.type.startsWith('array:') ? call.type.slice(6) : null,
          family = elementType ? arrayElementFamily(elementType) : null
        if (
          family === null ||
          !elementType ||
          operands[0]?.type !== arrayElementBaseType(elementType)
        )
          throw new UnsupportedCheckRustExpression(
            'Array fill requires one concrete scalar identity',
          )
        const element = fresh('array_fill_element'),
          name = fresh('array_fill'),
          prefix = rustValuePrefix(rustType(elementType))
        destination.let(element, invoke(`array_element_from_${prefix}`, ownedOperand(operands[0]!)))
        destination.let(
          name,
          invoke(
            implementation.rustName,
            element,
            ...operands.slice(1).map((operand) => ownedOperand(operand)),
            str(arrayElementIdentity(elementType)),
            int(family),
          ),
        )
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (arrayTransform) {
        callables.add(implementation.rustName)
        if (
          !transformArray?.startsWith('array:') ||
          operands.some(
            (operand, index) =>
              operand.type !==
              (implementation.args[index] === 'pg_catalog.anycompatiblearray'
                ? transformArray
                : arrayElementBaseType(transformArray.slice(6))),
          )
        )
          throw new UnsupportedCheckRustExpression(
            'Array transform requires one concrete element identity',
          )
        const name = fresh('array_transform')
        if (implementation.name === 'array_cat') {
          destination.let(
            name,
            invoke(implementation.rustName, ownedOperand(operands[0]!), ownedOperand(operands[1]!)),
          )
        } else {
          const arrayIndex = implementation.name === 'array_prepend' ? 1 : 0,
            elementIndex = 1 - arrayIndex,
            elementType = transformArray.slice(6),
            family = arrayElementFamily(elementType)
          if (family === null)
            throw new UnsupportedCheckRustExpression('Unsupported array element family')
          const element = fresh('array_transform_element'),
            prefix = rustValuePrefix(rustType(elementType))
          destination.let(
            element,
            invoke(`array_element_from_${prefix}`, ownedOperand(operands[elementIndex]!)),
          )
          const args =
            arrayIndex === 0
              ? [ownedOperand(operands[arrayIndex]!), element]
              : [element, ownedOperand(operands[arrayIndex]!)]
          destination.let(
            name,
            invoke(
              implementation.rustName,
              ...args,
              str(arrayElementIdentity(elementType)),
              int(family),
            ),
          )
        }
        return { name, type: call.type }
      }
      if (isRecordHash(implementation)) {
        const extended = implementation.args.length === 2,
          width = extended ? '64' : '32',
          kind = extended ? 'Int8Value' : 'Int4Value',
          operand = operands[0]!,
          layouts = recordHashLayouts(operand.type, extended)
        if (!layouts)
          throw new UnsupportedCheckRustExpression('Record hashing requires field descriptors')
        const seed = operands[1]?.name ?? fresh('record_hash_seed')
        if (!operands[1]) destination.let(seed, invoke('make_int8_value', int(0, 'i64')))
        const initial = fresh('record_hash_unresolved'),
          result = fresh('record_hash_result'),
          initialHelper = extended ? 'record_hash_initial64' : 'array_comparison_initial'
        destination.let(
          initial,
          invoke('prepare_record_hash', ownedOperand(operand), seed, str(''), int(-1)),
        )
        destination.declare(result, kind, invoke(initialHelper, borrow(initial)))
        const orders = hashByteOrder !== undefined ? [hashByteOrder] : byteOrders()
        for (const layout of layouts) {
          const frame = fresh('record_hash_frame'),
            basis = fresh('record_hash_basis'),
            totals = orders.map(() => fresh('record_hash_total'))
          destination.let(
            frame,
            invoke(
              'prepare_record_hash',
              ownedOperand(operand),
              seed,
              str(layout.identity),
              int(layout.fields.length),
            ),
          )
          const lines = block()
          lines.let(basis, invoke(initialHelper, borrow(frame)))
          for (const total of totals) lines.declare(total, kind, basis)
          for (const [index, field] of layout.fields.entries()) {
            const position = fresh('record_hash_position'),
              cell = fresh('record_hash_field_element')
            lines.let(position, invoke('make_int4_value', int(index)))
            const fieldLines = block()
            fieldLines.let(
              cell,
              invoke('array_comparison_element_at', borrow(frame), position, bool(false)),
            )
            for (const [i, order] of orders.entries()) {
              const hash = fresh('record_field_hash'),
                required = block()
              fieldLines.declare(
                hash,
                kind,
                invoke(
                  `record_hash_cell${width}`,
                  cloned(cell),
                  int(field.availability),
                  str(formatSqlTypeBe(field.identity)),
                ),
              )
              const hashField = (required: Block): void => {
                const body = block()
                try {
                  if (!field.type || !field.signature)
                    throw new UnsupportedCheckRustExpression('Unimplemented record field hash')
                  const scalar = builtinCallable(field.signature),
                    type = arrayElementBaseType(field.type),
                    collation = byCodePoint(fieldOrder(field))
                      ? 'C'
                      : field.collation === 'default'
                        ? undefined
                        : field.collation
                  // A hash support function outside the builtins is defined by the deployment.
                  if (!scalar)
                    throw new UnsupportedCheckRustExpression(
                      'Record field hashing requires its selected implementation',
                      !field.signature.startsWith('function:["pg_catalog",'),
                    )
                  // An enum hashes its label's OID, which the deployment's catalog assigns.
                  if (type.startsWith('enum:'))
                    throw new UnsupportedCheckRustExpression(
                      'Record field hashing requires enum label OIDs',
                      true,
                    )
                  if (
                    scalar.kind !== 'function' ||
                    scalar.schema !== 'pg_catalog' ||
                    !scalar.strict ||
                    scalar.volatility !== 'i' ||
                    scalar.returnsSet ||
                    scalar.result !== call.type ||
                    !checkRustCallableNames().has(scalar.rustName)
                  )
                    throw new UnsupportedCheckRustExpression(
                      'Record field hashing requires its selected implementation',
                    )
                  const text = scalar.args.some((type) =>
                    ['pg_catalog.text', 'pg_catalog.bpchar', 'pg_catalog.name'].includes(type),
                  )
                  if (text && !supportsTextCallableCollation(field.signature, collation))
                    throw new UnsupportedCheckRustExpression(
                      'Record field hashing requires its collation',
                      true,
                    )
                  const value = fresh('record_hash_scalar')
                  body.let(
                    value,
                    invoke(`array_element_to_${rustValuePrefix(rustType(type))}`, cloned(cell)),
                  )
                  let argument = { name: value, type }
                  const target = scalar.args[0]!
                  if (
                    ![
                      type,
                      'pg_catalog.anyarray',
                      'pg_catalog.anyrange',
                      'pg_catalog.anymultirange',
                      'pg_catalog.record',
                    ].includes(target)
                  ) {
                    if (builtinCast(type, target)?.method !== 'b')
                      throw new UnsupportedCheckRustExpression(
                        'Record hash field requires its binary relabel',
                      )
                    argument = emitCall(
                      scope,
                      { kind: 'cast', signature: null, type: target },
                      [argument],
                      body,
                    )
                  }
                  if (
                    isRecordHash(scalar) ||
                    isArrayHash(scalar) ||
                    isRangeHash(scalar) ||
                    isMultirangeHash(scalar)
                  ) {
                    const value = emitCallInner(
                      scope,
                      { kind: 'function', signature: field.signature, type: call.type, collation },
                      [argument, ...(extended ? [{ name: seed, type: 'pg_catalog.int8' }] : [])],
                      body,
                      undefined,
                      order,
                    )
                    body.assign(hash, value.name)
                  } else {
                    const args: OperandLike[] = [
                        ownedOperand(argument),
                        ...(extended ? [seed] : []),
                      ],
                      context = nativeHashContext(scalar)
                    if (context) args.push(order)
                    if (context === 'text') args.push(setting('server_utf8'))
                    body.assign(hash, invoke(scalar.rustName, ...args))
                    callables.add(scalar.rustName)
                  }
                  required.append(body)
                } catch (error) {
                  if (!(error instanceof UnsupportedCheckRustExpression)) throw error
                  required.assign(
                    hash,
                    invoke(`${extended ? 'int8' : 'int4'}_unresolved`, int(error.context ? 1 : 2)),
                  )
                }
              }
              const fact = fieldOrder(field)
              if (
                fact !== null &&
                field.signature &&
                builtinCallable(field.signature)?.args.some((type) =>
                  ['pg_catalog.text', 'pg_catalog.bpchar', 'pg_catalog.name'].includes(type),
                ) &&
                supportsTextCallableCollation(field.signature, 'C') &&
                !supportsTextCallableCollation(
                  field.signature,
                  field.collation === 'default' ? undefined : field.collation,
                )
              )
                branchOnSetting(fact, required, hashField)
              else hashField(required)
              fieldLines.when(invoke(`array_hash_requires_scalar${width}`, hash), required)
              fieldLines.assign(totals[i]!, invoke(`array_hash_step${width}`, totals[i]!, hash))
            }
            lines.when(
              invoke(
                `array_hash_continues${width}`,
                borrow(frame),
                position,
                totals[0]!,
                totals[1] ?? totals[0]!,
              ),
              fieldLines,
            )
          }
          lines.assign(
            result,
            invoke(`array_hash_finish${width}`, totals[0]!, totals[1] ?? totals[0]!),
          )
          destination.when(invoke('record_hash_ready', borrow(frame)), lines)
        }
        const name = fresh('value')
        destination.let(name, invoke(implementation.rustName, result))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (isRecordComparison(implementation)) {
        const left = operands[0]!,
          right = operands[1]!,
          leftLayouts = recordComparisonLayouts(left.type),
          rightLayouts = recordComparisonLayouts(right.type)
        if (!leftLayouts || !rightLayouts)
          throw new UnsupportedCheckRustExpression('Record comparison requires known field layouts')
        const unresolved = fresh('record_comparison_unresolved'),
          resolved = fresh('record_comparison_resolved')
        destination.let(
          unresolved,
          invoke(
            'prepare_record_comparison',
            ownedOperand(left),
            ownedOperand(right),
            str(''),
            str(''),
            int(-1),
            int(-1),
          ),
        )
        destination.declare(
          resolved,
          'Int4Value',
          invoke('array_comparison_initial', borrow(unresolved)),
        )
        for (const first of leftLayouts)
          for (const second of rightLayouts) {
            const a = first.profile
            const equality = ['record_eq', 'record_ne'].includes(implementation.name),
              payload = fresh('record_comparison'),
              result = fresh('record_ordering')
            destination.let(
              payload,
              invoke(
                'prepare_record_comparison',
                ownedOperand(left),
                ownedOperand(right),
                str(first.identity),
                str(second.identity),
                int(first.fields.length),
                int(second.fields.length),
              ),
            )
            const ready = block()
            ready.declare(result, 'Int4Value', invoke('array_comparison_initial', borrow(payload)))
            for (
              let index = 0;
              index < Math.min(first.fields.length, second.fields.length);
              index++
            ) {
              const field = first.fields[index]!,
                other = second.fields[index]!,
                selectedType = field.type,
                otherType = other.type,
                support = field.support,
                otherSupport = other.support,
                availability =
                  support &&
                  otherSupport &&
                  (equality
                    ? support.equalityImplementation === otherSupport.equalityImplementation &&
                      support.equalityAvailable === otherSupport.equalityAvailable
                    : support.comparator === otherSupport.comparator &&
                      support.comparisonAvailable === otherSupport.comparisonAvailable)
                    ? (equality ? support.equalityAvailable : support.comparisonAvailable)
                      ? 1
                      : 0
                    : -1,
                selected = equality ? support?.equalityImplementation : support?.comparator,
                metadata = selected ? builtinCallable(selected) : null,
                leftCell = fresh('record_left_cell'),
                rightCell = fresh('record_right_cell'),
                position = fresh('record_position'),
                pair = fresh('record_pair'),
                compared = fresh('record_compared'),
                lines = block(),
                scalarLines = block()
              lines.let(position, invoke('make_int4_value', int(index)))
              lines.let(
                leftCell,
                invoke('array_comparison_element_at', borrow(payload), position, bool(false)),
              )
              lines.let(
                rightCell,
                invoke('array_comparison_element_at', borrow(payload), position, bool(true)),
              )
              lines.let(
                pair,
                invoke(
                  'record_comparison_pair',
                  cloned(leftCell),
                  cloned(rightCell),
                  bool(field.identity === other.identity),
                  int(availability),
                  bool(equality),
                  str(formatSqlTypeBe(field.identity)),
                  str(formatSqlTypeBe(other.identity)),
                  int(index + 1),
                ),
              )
              lines.declare(compared, 'Int4Value', pair)
              // Fields of two collations are not compared.
              const order =
                field.collationIdentity === other.collationIdentity ? fieldOrder(field) : null
              const compareField = (scalarLines: Block): void => {
                const text = metadata?.args.some((type) =>
                    [
                      'pg_catalog.text',
                      'pg_catalog."varchar"',
                      'pg_catalog.bpchar',
                      'pg_catalog.name',
                    ].includes(type),
                  ),
                  invalid = field.collationIdentity !== other.collationIdentity,
                  collation =
                    (field.collation === 'C' && other.collation === 'C') || byCodePoint(order)
                      ? ('C' as const)
                      : field.collation !== 'other' && other.collation !== 'other'
                        ? ('deterministic' as const)
                        : ('other' as const)
                if (invalid && text)
                  scalarLines.assign(compared, invoke('record_invalid_collation'))
                else if (
                  field.identity === other.identity &&
                  selected &&
                  selectedType &&
                  otherType &&
                  metadata?.kind === 'function' &&
                  metadata.strict &&
                  !metadata.returnsSet &&
                  metadata.volatility === 'i' &&
                  checkRustCallableNames().has(metadata.rustName) &&
                  (!text || supportsTextCallableCollation(selected, collation))
                ) {
                  const prefix = rustValuePrefix(rustType(selectedType)),
                    leftScalar = fresh('record_left_scalar'),
                    rightScalar = fresh('record_right_scalar')
                  scalarLines.let(leftScalar, invoke(`array_element_to_${prefix}`, leftCell))
                  scalarLines.let(
                    rightScalar,
                    invoke(`array_element_to_${rustValuePrefix(rustType(otherType))}`, rightCell),
                  )
                  const fieldScope = {
                    ...scope,
                    comparisonProfile: a,
                    comparisonCollationInvalid: invalid,
                  }
                  const values = [
                    { name: leftScalar, type: selectedType },
                    { name: rightScalar, type: otherType },
                  ].map((value, i) => {
                    const target = metadata.args[i]!
                    if (
                      [
                        'pg_catalog.anyenum',
                        'pg_catalog.anyarray',
                        'pg_catalog.anyrange',
                        'pg_catalog.anymultirange',
                        'pg_catalog.record',
                      ].includes(target) ||
                      target === value.type
                    )
                      return value
                    if (builtinCast(value.type, target)?.method !== 'b')
                      throw new UnsupportedCheckRustExpression(
                        'Record field support requires its catalog binary relabel',
                      )
                    return emitCall(
                      fieldScope,
                      { kind: 'cast', signature: null, type: target as typeof selectedType },
                      [value],
                      scalarLines,
                    )
                  })
                  const normalizedComparison = !equality
                    ? portableComparison(selectedType, selected)
                    : null
                  const value = normalizedComparison
                    ? { name: fresh('record_comparison_value'), type: 'pg_catalog.int4' }
                    : emitCall(
                        fieldScope,
                        { kind: 'function', signature: selected, type: metadata.result, collation },
                        values,
                        scalarLines,
                      )
                  if (normalizedComparison)
                    scalarLines.let(
                      value.name,
                      invoke(
                        normalizedComparison,
                        ...values.map((operand) => ownedOperand(operand)),
                        ...(normalizedComparison === 'tsquery_order'
                          ? [setting('server_utf8')]
                          : []),
                      ),
                    )
                  scalarLines.assign(
                    compared,
                    invoke(equality ? 'array_equality_step' : 'array_order_step', value.name),
                  )
                } else {
                  // A record field comparison defers on database state only when its portable
                  // comparator lacks the collation provider.
                  const contextField =
                    field.identity === other.identity &&
                    !!selected &&
                    !!selectedType &&
                    !!otherType &&
                    metadata?.kind === 'function' &&
                    metadata.strict &&
                    !metadata.returnsSet &&
                    metadata.volatility === 'i' &&
                    checkRustCallableNames().has(metadata.rustName) &&
                    text &&
                    !supportsTextCallableCollation(selected, collation)
                  const userComparator = !!selected && !metadata
                  scalarLines.assign(
                    compared,
                    invoke('int4_unresolved', int(contextField || userComparator ? 1 : 2)),
                  )
                }
              }
              if (
                selected &&
                order !== null &&
                metadata &&
                supportsTextCallableCollation(selected, 'C') !==
                  supportsTextCallableCollation(selected, 'deterministic')
              )
                branchOnSetting(order, scalarLines, compareField)
              else compareField(scalarLines)
              lines.when(invoke('array_pair_requires_scalar', pair), scalarLines)
              lines.assign(result, compared)
              ready.when(invoke('row_compare_continues', result), lines)
            }
            const completed = fresh('record_completed')
            ready.let(completed, invoke('finish_record_comparison', borrow(payload), result))
            ready.assign(resolved, completed)
            destination.when(invoke('record_comparison_ready', borrow(payload)), ready)
          }
        const name = fresh('record_result')
        destination.let(name, invoke(implementation.rustName, resolved))
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      if (
        isArrayComparison(implementation) ||
        arrayExtremum ||
        arrayBucket ||
        arraySearch ||
        arrayRewrite ||
        arraySort
      ) {
        const arrayType = operands[arrayBucket ? 1 : 0]?.type
        if (
          !arrayType?.startsWith('array:') ||
          (arrayBucket
            ? operands.length !== 2 ||
              operands[0]?.type !== arrayElementBaseType(arrayType.slice(6))
            : arraySort
              ? operands.slice(1).some((operand) => operand.type !== 'pg_catalog.bool')
              : arrayRewrite
                ? operands
                    .slice(1)
                    .some((operand) => operand.type !== arrayElementBaseType(arrayType.slice(6)))
                : arraySearch
                  ? operands[1]?.type !== arrayElementBaseType(arrayType.slice(6))
                  : operands.length !== 2 || operands[1]?.type !== arrayType)
        )
          throw new UnsupportedCheckRustExpression(
            'Array comparison requires one concrete array identity',
          )
        const elementType = arrayType.slice(6),
          family = arrayElementFamily(elementType)
        const membership = ['arraycontains', 'arraycontained', 'arrayoverlap'].includes(
          implementation.name,
        )
        const equality =
          arraySearch ||
          arrayRewrite ||
          membership ||
          ['array_eq', 'array_ne'].includes(implementation.name)
        const captured = scope.comparisonProfile?.graph.definitions.find(
          (n) => compositeFieldType(scope.comparisonProfile!, n.identity, true) === elementType,
        )?.comparison
        const defaults = captured
          ? { ...captured, equality: captured.equalityImplementation }
          : arrayElementComparison(elementType)
        if (family === null || !defaults)
          throw new UnsupportedCheckRustExpression(
            'Array comparison requires captured element comparison metadata',
          )
        const selected = equality ? defaults.equality : defaults.comparator
        const available = captured
          ? equality
            ? captured.equalityAvailable
            : captured.comparisonAvailable
          : arrayElementComparisonAvailable(elementType, equality)
        const emitPair = (
          left: string,
          right: string,
          result: string,
          scalarLines: Block,
        ): void => {
          const scalar = selected ? builtinCallable(selected) : null
          const actual =
            scalar?.kind === 'operator' ? builtinMetadata(scalar.implementation) : scalar
          const text = scalar?.args.some((type) =>
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(type),
          )
          const portableElement =
            !!actual &&
            actual.kind === 'function' &&
            actual.strict &&
            !actual.returnsSet &&
            actual.volatility === 'i' &&
            checkRustCallableNames().has(actual.rustName)
          const jsonbOrdering =
            !equality && arrayElementBaseType(elementType) === 'pg_catalog.jsonb'
          const comparePair = (scalarLines: Block): void => {
            const order = callOrder(call)
            const effectiveCollation = callCollation(call, byCodePoint(order))
            // Ordering that waits only on the collation provider or the jsonb ordering
            // context names a database fact; any other deferral is an implementation gap.
            const contextOrdering =
              (!!text && !supportsTextCallableCollation(selected!, effectiveCollation)) ||
              (!equality &&
                arrayElementBaseType(elementType) === 'pg_catalog.jsonb' &&
                known.jsonbOrder !== true)
            const deferred = !portableElement || contextOrdering
            // A comparator outside the builtins is a database function.
            const orderFlavor =
              (portableElement && contextOrdering) || (!!selected && !scalar) ? 1 : 2
            const emitElement = (selected: string, scalar: ReturnType<typeof builtinMetadata>) => {
              const baseType = arrayElementBaseType(elementType)
              const prefix = rustValuePrefix(rustType(elementType))
              const args = [left, right].map((element, position) => {
                const name = fresh('array_comparison_scalar')
                scalarLines.let(name, invoke(`array_element_to_${prefix}`, element))
                const target = scalar.args[position]
                if (
                  target === baseType ||
                  (target === 'pg_catalog.record' &&
                    (compositeProfile(baseType) || anonymousRecordProfile(baseType))) ||
                  target === 'pg_catalog.anyenum' ||
                  (target === 'pg_catalog.anyrange' && isRangeType(baseType)) ||
                  (target === 'pg_catalog.anymultirange' && isMultirangeType(baseType)) ||
                  (target === 'pg_catalog.anyarray' && isArrayLikeType(baseType))
                )
                  return { name, type: baseType }
                if (!target || builtinCast(baseType, target)?.method !== 'b')
                  throw new UnsupportedCheckRustExpression(
                    'Array element comparison requires its catalog binary relabel',
                  )
                return emitCall(
                  scope,
                  { kind: 'cast', signature: null, type: target },
                  [{ name, type: baseType }],
                  scalarLines,
                )
              })
              const normalizedComparison = portableComparison(baseType, selected)
              if (normalizedComparison) {
                const name = fresh('array_comparison_value')
                scalarLines.let(
                  name,
                  invoke(
                    normalizedComparison,
                    ...args.map((operand) => ownedOperand(operand)),
                    ...(normalizedComparison === 'tsquery_order' ? [setting('server_utf8')] : []),
                  ),
                )
                return { name, type: 'pg_catalog.int4' }
              }
              return emitCall(
                scope,
                {
                  kind: scalar.kind as 'operator' | 'function',
                  signature: selected,
                  type: scalar.result,
                  // An element that is a container finds what its own elements' comparison turns on.
                  ...(order !== null && known[order] === undefined && call.kind !== 'cast'
                    ? {
                        collation: call.collation,
                        collationDefault: call.collationDefault,
                        order: call.order,
                      }
                    : { collation: effectiveCollation }),
                },
                args,
                scalarLines,
              )
            }
            if (scope.comparisonCollationInvalid && text) {
              scalarLines.assign(result, invoke('record_invalid_collation'))
            } else if (!deferred && scalar && selected) {
              const compared = emitElement(selected, scalar)
              scalarLines.assign(
                result,
                invoke(equality ? 'array_equality_step' : 'array_order_step', compared.name),
              )
            } else {
              const eq = defaults.equality ? builtinCallable(defaults.equality) : null
              const eqActual = eq?.kind === 'operator' ? builtinMetadata(eq.implementation) : eq
              if (
                !equality &&
                !compositeProfile(arrayElementBaseType(elementType)) &&
                actual?.kind === 'function' &&
                actual.schema === 'pg_catalog' &&
                selected &&
                eq &&
                defaults.equality &&
                eqActual?.kind === 'function' &&
                eqActual.strict &&
                !eqActual.returnsSet &&
                eqActual.volatility === 'i' &&
                checkRustCallableNames().has(eqActual.rustName) &&
                (!text || supportsTextCallableCollation(defaults.equality, effectiveCollation))
              ) {
                const compared = emitElement(defaults.equality, eq)
                scalarLines.assign(
                  result,
                  invoke('array_order_from_equality', compared.name, int(orderFlavor)),
                )
              } else scalarLines.assign(result, invoke('int4_unresolved', int(orderFlavor)))
            }
          }
          const turnsOnCollation = (signature: string | null | undefined): boolean =>
            !!signature &&
            supportsTextCallableCollation(signature, callCollation(call, true)) !==
              supportsTextCallableCollation(signature, callCollation(call, false))
          if (jsonbOrdering) branchOnSetting('jsonbOrder', scalarLines, comparePair)
          else if (
            text &&
            callOrder(call) !== null &&
            !scope.comparisonCollationInvalid &&
            (turnsOnCollation(selected) || turnsOnCollation(defaults.equality))
          )
            branchOnSetting(callOrder(call)!, scalarLines, comparePair)
          else comparePair(scalarLines)
        }
        if (arrayBucket) {
          const prefix = rustValuePrefix(rustType(elementType))
          // width_bucket_array_fixed indexes the thresholds by the type's length: where it is no
          // multiple of the alignment, what it reads crosses the stored elements, whose bytes are
          // in the server's order. Where the order is not known, the search is made in each and
          // its result is known where the two agree.
          const storage = builtinTypeResolution(arrayElementBaseType(elementType))
          const length = storage?.length ?? -1,
            alignment = { c: 1, s: 2, i: 4, d: 8 }[storage?.alignment ?? 'c']
          const orders = length > 0 && length % alignment !== 0 ? byteOrders() : [int(1)]
          const search = (order: OperandLike): string => {
            const needle = fresh('array_bucket_needle'),
              payload = fresh('array_bucket'),
              low = fresh('array_bucket_low'),
              high = fresh('array_bucket_high'),
              midpoint = fresh('array_bucket_midpoint'),
              left = fresh('array_bucket_operand'),
              right = fresh('array_bucket_threshold'),
              compared = fresh('array_bucket_compared')
            destination.let(
              needle,
              invoke(`array_element_from_${prefix}`, ownedOperand(operands[0]!)),
            )
            destination.let(
              payload,
              invoke(
                'prepare_array_bucket',
                needle,
                ownedOperand(operands[1]!),
                bool(available),
                int(length),
                int(alignment),
                order,
              ),
            )
            destination.declare(
              low,
              'Int4Value',
              invoke('array_comparison_initial', borrow(payload)),
            )
            destination.declare(high, 'Int4Value', invoke('array_bucket_limit', borrow(payload)))
            const scalarLines = block()
            emitPair(left, right, compared, scalarLines)
            const pair = fresh('array_bucket_pair')
            destination.loop(invoke('array_bucket_continues', low, high), (body) => {
              body.let(midpoint, invoke('array_bucket_midpoint', low, high))
              body.let(left, invoke('array_bucket_operand', borrow(payload)))
              body.let(
                right,
                invoke('array_comparison_element_at', borrow(payload), midpoint, bool(false)),
              )
              body.let(
                pair,
                invoke('array_comparison_pair', cloned(left), cloned(right), bool(false)),
              )
              body.declare(compared, 'Int4Value', pair)
              body.when(invoke('array_pair_requires_scalar', pair), scalarLines)
              body.assign(low, invoke('array_bucket_lower', low, high, compared))
              body.assign(high, invoke('array_bucket_upper', low, high, compared))
            })
            return low
          }
          const [first, second] = orders.map(search)
          const found =
            second === undefined
              ? first!
              : destination.bind('value', invoke('array_bucket_orders_agree', first!, second))
          const name = fresh('value')
          destination.let(name, invoke(implementation.rustName, found))
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        if (arraySort) {
          const initial = fresh('array_sort_initial'),
            plan = fresh('array_sort_plan')
          const zero = fresh('array_sort_zero'),
            result = fresh('array_sort_result')
          const index = fresh('array_sort_index'),
            left = fresh('array_sort_left'),
            right = fresh('array_sort_right')
          const pair = fresh('array_sort_pair'),
            compared = fresh('array_sort_compared')
          const direction = operands[1]?.name ?? fresh('array_sort_direction')
          if (!operands[1]) destination.let(direction, invoke('make_bool_value', bool(false)))
          const nullsFirst = operands[2]?.name ?? direction
          destination.let(
            initial,
            invoke(
              'prepare_array_sort',
              ownedOperand(operands[0]!),
              direction,
              nullsFirst,
              bool(available),
            ),
          )
          destination.declare(plan, 'ArraySortPayload', initial)
          destination.let(zero, invoke('make_int4_value', int(0)))
          const scalarLines = block()
          emitPair(left, right, compared, scalarLines)
          destination.loop(invoke('array_sort_continues', borrow(plan)), (sorting) => {
            sorting.declare(result, 'Int4Value', zero)
            sorting.when(invoke('array_sort_needs_pair', borrow(plan)), (needed) => {
              needed.declare(index, 'Int4Value', zero)
              needed.loop(
                invoke('array_sort_pair_continues', borrow(plan), index, result),
                (pairs) => {
                  pairs.let(left, invoke('array_sort_element_at', borrow(plan), index, bool(false)))
                  pairs.let(right, invoke('array_sort_element_at', borrow(plan), index, bool(true)))
                  pairs.let(
                    pair,
                    invoke('array_sort_cell_pair', borrow(plan), cloned(left), cloned(right)),
                  )
                  pairs.declare(compared, 'Int4Value', pair)
                  pairs.when(invoke('array_pair_requires_scalar', pair), scalarLines)
                  pairs.assign(result, compared)
                  pairs.assign(index, invoke('array_text_next_index', index))
                },
              )
            })
            sorting.assign(plan, invoke('array_sort_step', plan, result))
          })
          const sorted = fresh('array_sorted'),
            name = fresh('array_sort')
          destination.let(sorted, invoke('finish_array_sort', plan))
          destination.let(name, invoke(implementation.rustName, sorted))
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        if (arrayRewrite) {
          const remove = implementation.name === 'array_remove',
            prefix = rustValuePrefix(rustType(elementType)),
            needle = fresh('array_rewrite_needle'),
            replacement = fresh('array_rewrite_replacement')
          destination.let(
            needle,
            invoke(`array_element_from_${prefix}`, ownedOperand(operands[1]!)),
          )
          if (operands[2])
            destination.let(
              replacement,
              invoke(`array_element_from_${prefix}`, ownedOperand(operands[2])),
            )
          else {
            const empty = fresh('array_rewrite_null')
            destination.let(empty, invoke(`${prefix}_null`))
            destination.let(replacement, invoke(`array_element_from_${prefix}`, empty))
          }
          const payload = fresh('array_rewrite'),
            initial = fresh('array_rewrite_initial'),
            first = fresh('array_rewrite_first'),
            result = fresh('array_rewrite_result'),
            index = fresh('array_rewrite_index'),
            empty = fresh('array_rewrite_empty'),
            builder = fresh('array_rewrite_builder')
          const changed = fresh('array_rewrite_changed'),
            change = fresh('array_rewrite_change')
          destination.let(
            payload,
            invoke(
              'prepare_array_rewrite',
              ownedOperand(operands[0]!),
              needle,
              replacement,
              bool(remove),
              bool(available),
            ),
          )
          destination.let(initial, invoke('array_search_initial', borrow(payload)))
          destination.let(first, invoke('make_int4_value', int(0)))
          destination.declare(result, 'Int4Value', initial)
          destination.declare(index, 'Int4Value', first)
          destination.let(
            empty,
            invoke('make_array_arguments', str(arrayElementIdentity(elementType)), int(family)),
          )
          destination.declare(builder, 'ArrayArguments', empty)
          destination.declare(changed, 'BoolValue', invoke('make_bool_value', bool(false)))
          const left = fresh('array_rewrite_cell'),
            right = fresh('array_rewrite_query'),
            pair = fresh('array_rewrite_pair'),
            compared = fresh('array_rewrite_compared'),
            scalarLines = block()
          emitPair(left, right, compared, scalarLines)
          destination.loop(
            invoke('array_rewrite_continues', borrow(payload), index, result),
            (body) => {
              body.let(
                left,
                invoke('array_membership_element_at', borrow(payload), index, bool(false)),
              )
              body.let(right, invoke('array_rewrite_needle', borrow(payload)))
              body.let(
                pair,
                invoke('array_comparison_pair', cloned(left), cloned(right), bool(true)),
              )
              body.declare(compared, 'Int4Value', pair)
              body.when(invoke('array_pair_requires_scalar', pair), scalarLines)
              body.assign(
                builder,
                invoke(
                  'array_rewrite_step',
                  builder,
                  borrow(payload),
                  index,
                  compared,
                  bool(remove),
                ),
              )
              body.let(
                change,
                invoke('array_rewrite_changed', borrow(payload), compared, bool(remove)),
              )
              body.assign(changed, invoke('array_bitmap_union', changed, change))
              body.assign(result, compared)
              body.assign(index, invoke('array_text_next_index', index))
            },
          )
          const finished = fresh('array_rewrite_finished'),
            name = fresh('value')
          destination.let(
            finished,
            invoke(
              'finish_array_rewrite',
              ownedOperand(operands[0]!),
              borrow(payload),
              builder,
              bool(remove),
              changed,
            ),
          )
          destination.let(name, invoke(implementation.rustName, finished))
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        if (arraySearch) {
          const all = implementation.name === 'array_positions'
          const needle = fresh('array_search_needle')
          const prefix = rustValuePrefix(rustType(elementType))
          destination.let(
            needle,
            invoke(`array_element_from_${prefix}`, ownedOperand(operands[1]!)),
          )
          const start = operands[2] ?? {
            name: fresh('array_search_default_start'),
            type: 'pg_catalog.int4',
          }
          if (!operands[2]) destination.let(start.name, invoke('make_int4_value', int(0)))
          const payload = fresh('array_search'),
            initial = fresh('array_search_initial'),
            first = fresh('array_search_first'),
            result = fresh('array_search_result'),
            index = fresh('array_search_index')
          destination.let(
            payload,
            invoke(
              'prepare_array_search',
              ownedOperand(operands[0]!),
              needle,
              start.name,
              bool(operands.length === 3),
              bool(available),
            ),
          )
          destination.let(initial, invoke('array_search_initial', borrow(payload)))
          destination.let(first, invoke('array_search_start', borrow(payload)))
          destination.declare(result, 'Int4Value', initial)
          destination.declare(index, 'Int4Value', first)
          const builder = all ? fresh('array_search_positions') : null
          if (builder) {
            const empty = fresh('array_search_empty')
            destination.let(empty, invoke('make_array_arguments', str('pg_catalog.int4'), int(2)))
            destination.declare(builder, 'ArrayArguments', empty)
          }
          const left = fresh('array_search_query'),
            right = fresh('array_search_cell'),
            pair = fresh('array_search_pair'),
            compared = fresh('array_search_compared')
          const scalarLines = block()
          emitPair(left, right, compared, scalarLines)
          destination.loop(
            invoke('array_search_continues', borrow(payload), index, result, bool(all)),
            (body) => {
              body.let(left, invoke('array_search_needle', borrow(payload)))
              body.let(
                right,
                invoke('array_membership_element_at', borrow(payload), index, bool(false)),
              )
              body.let(
                pair,
                invoke('array_comparison_pair', cloned(left), cloned(right), bool(true)),
              )
              body.declare(compared, 'Int4Value', pair)
              body.when(invoke('array_pair_requires_scalar', pair), scalarLines)
              body.assign(
                result,
                invoke('array_search_result_step', borrow(payload), index, compared),
              )
              if (builder) body.assign(builder, invoke('array_search_append', builder, result))
              body.assign(index, invoke('array_text_next_index', index))
            },
          )
          let finished = result
          if (builder) {
            finished = fresh('array_search_finished')
            destination.let(
              finished,
              invoke('finish_array_search_positions', borrow(payload), builder, result),
            )
          }
          const name = fresh('value')
          destination.let(name, invoke(implementation.rustName, finished))
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        if (membership) {
          const all = implementation.name !== 'arrayoverlap',
            reverse = implementation.name === 'arraycontains'
          const payload = fresh('array_membership'),
            initial = fresh('array_membership_start'),
            first = fresh('array_membership_first'),
            result = fresh('array_membership_result'),
            index = fresh('array_membership_index'),
            scan = fresh('array_membership_scan'),
            matched = fresh('array_membership_matched')
          destination.let(
            payload,
            invoke(
              'prepare_array_membership',
              ownedOperand(operands[0]!),
              ownedOperand(operands[1]!),
              bool(reverse),
              bool(available),
            ),
          )
          destination.let(initial, invoke('array_membership_initial', borrow(payload), bool(all)))
          destination.let(first, invoke('make_int4_value', int(0)))
          destination.declare(result, 'BoolValue', initial)
          destination.declare(index, 'Int4Value', first)
          const left = fresh('array_membership_left'),
            right = fresh('array_membership_right'),
            pair = fresh('array_membership_pair'),
            comparison = fresh('array_membership_comparison')
          const scalarLines = block()
          emitPair(left, right, comparison, scalarLines)
          const name = fresh('value')
          destination.loop(
            invoke('array_membership_continues', borrow(payload), index, result, bool(all)),
            (body) => {
              body.declare(scan, 'Int4Value', first)
              body.declare(
                matched,
                'BoolValue',
                invoke('array_membership_match_initial', borrow(payload), index),
              )
              body.loop(
                invoke('array_membership_scan_continues', borrow(payload), index, scan, matched),
                (scanning) => {
                  scanning.let(
                    left,
                    invoke('array_membership_element_at', borrow(payload), index, bool(false)),
                  )
                  scanning.let(
                    right,
                    invoke('array_membership_element_at', borrow(payload), scan, bool(true)),
                  )
                  scanning.let(pair, invoke('array_membership_pair', cloned(left), cloned(right)))
                  scanning.declare(comparison, 'Int4Value', pair)
                  scanning.when(invoke('array_pair_requires_scalar', pair), scalarLines)
                  scanning.assign(
                    matched,
                    invoke('array_membership_match_step', matched, comparison),
                  )
                  scanning.assign(scan, invoke('array_text_next_index', scan))
                },
              )
              body.assign(
                result,
                invoke('array_membership_finish_step', result, matched, bool(all)),
              )
              body.assign(index, invoke('array_text_next_index', index))
            },
          )
          destination.let(name, invoke(implementation.rustName, result))
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        const payload = fresh('array_comparison')
        destination.let(
          payload,
          invoke(
            'prepare_array_comparison',
            ownedOperand(operands[0]!),
            ownedOperand(operands[1]!),
            bool(equality),
            bool(available),
          ),
        )
        const initial = fresh('array_comparison_start'),
          first = fresh('array_comparison_first')
        const result = fresh('array_comparison_result'),
          index = fresh('array_comparison_index')
        destination.let(initial, invoke('array_comparison_initial', borrow(payload)))
        destination.let(first, invoke('make_int4_value', int(0)))
        destination.declare(result, 'Int4Value', initial)
        destination.declare(index, 'Int4Value', first)
        const left = fresh('array_comparison_left'),
          right = fresh('array_comparison_right'),
          pair = fresh('array_comparison_pair')
        const scalarLines = block()
        emitPair(left, right, result, scalarLines)
        destination.loop(
          invoke('array_comparison_continues', borrow(payload), index, result),
          (body) => {
            body.let(
              left,
              invoke('array_comparison_element_at', borrow(payload), index, bool(false)),
            )
            body.let(
              right,
              invoke('array_comparison_element_at', borrow(payload), index, bool(true)),
            )
            body.let(
              pair,
              invoke('array_comparison_pair', cloned(left), cloned(right), bool(equality)),
            )
            body.when(invoke('array_pair_requires_scalar', pair), scalarLines, (equal) =>
              equal.assign(result, pair),
            )
            body.assign(index, invoke('array_text_next_index', index))
          },
        )
        const completed = fresh('array_comparison_completed'),
          name = fresh('value')
        destination.let(completed, invoke('finish_array_comparison', borrow(payload), result))
        destination.let(
          name,
          invoke(
            implementation.rustName,
            ...(arrayExtremum ? operands.map((operand) => ownedOperand(operand)) : []),
            completed,
          ),
        )
        callables.add(implementation.rustName)
        return { name, type: call.type }
      }
      let arguments_: OperandLike[] = operands.map((operand) => ownedOperand(operand))
      if (
        implementation.kind === 'function' &&
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'name' &&
        implementation.result === 'pg_catalog.name' &&
        implementation.args.length === 1 &&
        ['pg_catalog.text', 'pg_catalog.bpchar', 'pg_catalog."varchar"'].includes(
          implementation.args[0]!,
        )
      ) {
        let argument = ownedOperand(operands[0]!)
        if (implementation.args[0] === 'pg_catalog.bpchar') {
          const text = fresh('value')
          destination.let(text, invoke('sql__pg_catalog__text__vc4r', argument))
          argument = text
        }
        const clipped = fresh('value')
        destination.let(
          clipped,
          invoke(
            'name_from_text_context',
            argument,
            setting('identifier_limit'),
            setting('server_utf8'),
          ),
        )
        return { name: clipped, type: call.type }
      }
      if (isIdentifierParseCallable(call.signature)) arguments_.push(setting('server_utf8'))
      if (jsonbConversion || jsonConversion || (builder && operands.length > 0)) {
        const scalarInput = (
          scope: LoweringScope,
          original: { name: string; type: string },
          key: boolean | string,
          lines: Block,
          enumOverride?: EnumDefinition,
        ): string => {
          const keyOperand = typeof key === 'string' ? key : bool(key)
          let operand = { ...original, type: arrayElementBaseType(original.type) }
          if (isCatalogVectorType(operand.type))
            operand = { ...operand, type: arrayPhysicalType(operand.type)! }
          if (operand.type.startsWith('array:'))
            return arrayValueInput(scope, operand, key === true, lines, enumOverride)
          if (compositeProfile(operand.type) || anonymousRecordProfile(operand.type)) {
            if (key === true) {
              const carrier = fresh('json_record_key')
              lines.let(carrier, invoke('json_record_key_input', ownedOperand(operand)))
              return carrier
            }
            const pretty = fresh('json_record_compact')
            lines.let(pretty, invoke('make_bool_value', bool(false)))
            const plan = recordInputs(scope, operand, pretty, lines),
              carrier = fresh('json_record_value')
            lines.let(
              carrier,
              invoke(
                rawJson ? 'json_record_input' : 'jsonb_record_input',
                plan,
                ...(rawJson ? [setting('server_utf8')] : []),
              ),
            )
            return carrier
          }
          const range = rangeTypeProfile(operand.type),
            multirange = multirangeTypeProfile(operand.type),
            profile = range ?? multirange
          if (profile && !profile.captured && usesTypedRangeOutput(profile)) {
            if (profile.subtypeOutput !== rangeSubtypeOutput(profile))
              throw new UnsupportedCheckRustExpression(
                'JSON range output requires its selected subtype output',
              )
            const rendered = renderRangeOutput(scope, operand.name, profile, !!multirange, lines),
              text = fresh('json_builtin_range_text'),
              carrier = fresh('json_builtin_range_input')
            lines.let(text, rendered)
            lines.let(carrier, invoke('jsonb_input_from_text', text))
            return carrier
          }
          if (profile?.captured) {
            const conversion = range ? profile.jsonConversion : profile.multirangeJsonConversion,
              cast = range ? profile.jsonCast : profile.multirangeJsonCast,
              rangeOutput = builtinTypeIO('pg_catalog.int4range')?.output,
              multirangeOutput = builtinTypeIO('pg_catalog.int4multirange')?.output,
              outputKnown =
                profile.output === rangeOutput &&
                (!multirange || profile.multirangeOutput === multirangeOutput) &&
                profile.subtypeOutput === rangeSubtypeOutput(profile),
              category =
                conversion === 'cast' && cast !== null
                  ? 2
                  : conversion === 'output' && cast === null && outputKnown
                    ? 1
                    : 0,
              carrier = fresh('jsonb_range_input'),
              helper = range ? 'jsonb_range_input_category' : 'jsonb_multirange_input_category'
            if (category === 1 && usesTypedRangeOutput(profile)) {
              const rendered = renderRangeOutput(scope, operand.name, profile, !!multirange, lines),
                text = fresh('json_record_range_text')
              lines.let(text, rendered)
              lines.let(carrier, invoke('jsonb_input_from_text', text))
            } else
              lines.let(carrier, invoke(helper, ownedOperand(operand), int(category), keyOperand))
            return carrier
          }
          const definition =
            enumOverride ??
            (call.kind === 'cast'
              ? undefined
              : call.inputEnums?.find((item) => enumType(item) === operand.type))
          if (
            operand.type.startsWith('enum:') &&
            definition &&
            (definition.jsonConversion === 'label' ||
              (definition.jsonConversion === 'cast' && key === true))
          ) {
            const text = fresh('jsonb_enum_label')
            const output = arrayElementOutput(operand.type, definition, '', operand.name, setting)
            lines.let(text, output.conversion)
            if (definition.jsonConversion === 'cast') {
              const input = fresh('jsonb_enum_key_input'),
                value = fresh('jsonb_enum_key_value'),
                marker = fresh('jsonb_enum_key_marker')
              const conversion = builtinMetadata(
                'function:["pg_catalog","to_jsonb"](pg_catalog.anyelement)',
              )
              if (conversion.kind !== 'function')
                throw new UnsupportedCheckRustExpression(
                  'JSON cast keys require the JSONB conversion function',
                )
              lines.let(input, invoke('jsonb_input_from_text', text))
              lines.let(value, invoke(conversion.rustName, input))
              lines.let(marker, invoke('jsonb_input_from_jsonb', value))
              return marker
            }
            operand = { name: text, type: 'pg_catalog.text' }
          }
          if (['pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8'].includes(operand.type)) {
            const conversion = builtinCast(operand.type, 'pg_catalog."numeric"')
            if (conversion?.method !== 'f' || !conversion.implementation)
              throw new UnsupportedCheckRustExpression(
                'JSONB integer conversion requires its catalog numeric cast',
              )
            operand = emitCall(
              scope,
              { kind: 'cast', signature: conversion.implementation, type: 'pg_catalog."numeric"' },
              [operand],
              lines,
            )
          }
          if (
            !operand.type.startsWith('enum:') &&
            ![
              'pg_catalog.bool',
              'pg_catalog."numeric"',
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
              'pg_catalog.refcursor',
              'pg_catalog."json"',
              'pg_catalog.jsonb',
              'pg_catalog.jsonpath',
              'pg_catalog.float4',
              'pg_catalog.float8',
            ].includes(operand.type)
          ) {
            const output = builtinTypeIO(operand.type)?.output
            const metadata = output ? builtinMetadata(output) : null
            if (
              !metadata ||
              metadata.kind !== 'function' ||
              !metadata.strict ||
              (metadata.volatility !== 'i' && metadata.volatility !== 's') ||
              metadata.returnsSet ||
              metadata.args.length !== 1 ||
              !(
                metadata.args[0] === operand.type ||
                (metadata.args[0] === 'pg_catalog.anyrange' && isRangeType(operand.type)) ||
                (metadata.args[0] === 'pg_catalog.anymultirange' && isMultirangeType(operand.type))
              ) ||
              metadata.result !== 'pg_catalog.cstring'
            )
              throw new UnsupportedCheckRustExpression(
                'JSONB string conversion requires its catalog output identity',
              )
          }
          const floatOutput = [
              'pg_catalog.float4',
              'pg_catalog.float8',
              'pg_catalog.point',
              'pg_catalog.line',
              'pg_catalog.lseg',
              'pg_catalog.box',
              'pg_catalog.circle',
              'pg_catalog.path',
              'pg_catalog.polygon',
            ].includes(operand.type),
            helper = floatOutput
              ? jsonbConversionHelper(operand.type) + '_context'
              : operand.type === 'pg_catalog.money'
                ? 'jsonb_input_from_money_context'
                : operand.type === 'pg_catalog.bytea'
                  ? 'jsonb_input_from_bytea_context'
                  : operand.type === 'pg_catalog."interval"'
                    ? 'jsonb_input_from_interval_context'
                    : rawJson && operand.type === 'pg_catalog."numeric"'
                      ? 'json_input_from_numeric'
                      : operand.type === 'pg_catalog."json"' && !rawJson
                        ? 'jsonb_input_from_json_context'
                        : jsonbConversionHelper(operand.type)
          if (!helper)
            throw new UnsupportedCheckRustExpression(
              `JSONB conversion requires a supported concrete input category: ${operand.type}`,
            )
          const carrier = fresh('jsonb_input')
          const args: OperandLike[] = [ownedOperand(operand)]
          if (operand.type === 'pg_catalog.timestamptz') args.push(setting('time_zone'))
          if (operand.type === 'pg_catalog.money') args.push(setting('money_locale_c'))
          if (operand.type === 'pg_catalog."interval"') args.push(setting('interval_style'))
          if (operand.type === 'pg_catalog.bytea') args.push(setting('bytea_output'))
          if (operand.type === 'pg_catalog."json"' && !rawJson) args.push(setting('server_utf8'))
          if (floatOutput) args.push(setting('float_digits'), setting('float_digits_known'))
          if (['pg_catalog.float4', 'pg_catalog.float8'].includes(operand.type))
            args.push(rawJson ? bool(true) : keyOperand)
          const contextualHelper =
            operand.type === 'pg_catalog.timestamptz'
              ? 'jsonb_input_from_timestamptz_context'
              : helper
          lines.let(carrier, invoke(contextualHelper, ...args))
          return carrier
        }
        const arrayInputs = (
          scope: LoweringScope,
          operand: { name: string; type: string },
          object: boolean,
          lines = destination,
          enumOverride?: EnumDefinition,
        ): string => {
          const elementType = operand.type.slice(6)
          const baseType = arrayElementBaseType(elementType)
          if (!operand.type.startsWith('array:') || arrayElementFamily(elementType) === null)
            throw new UnsupportedCheckRustExpression(
              'JSONB array conversion requires a concrete element identity',
            )
          const initial = fresh('jsonb_array_initial'),
            cursor = fresh('jsonb_array_cursor'),
            element = fresh('jsonb_array_element'),
            scalar = fresh('jsonb_array_scalar')
          lines.let(initial, invoke('prepare_jsonb_array_input', ownedOperand(operand)))
          lines.declare(cursor, 'JsonbArrayInputPayload', initial)
          const body = block()
          body.let(element, invoke('jsonb_array_input_element', borrow(cursor)))
          body.let(
            scalar,
            invoke(`array_element_to_${rustValuePrefix(rustType(elementType))}`, element),
          )
          const input = { name: scalar, type: baseType }
          const castEnum =
            call.kind !== 'cast' &&
            (enumOverride?.jsonConversion === 'cast' ||
              call.inputEnums?.some(
                (item) => enumType(item) === baseType && item.jsonConversion === 'cast',
              ))
          if (
            object &&
            (baseType.startsWith('array:') ||
              compositeProfile(baseType) ||
              anonymousRecordProfile(baseType) ||
              castEnum ||
              rangeTypeProfile(baseType)?.captured ||
              multirangeTypeProfile(baseType)?.captured)
          ) {
            const keyLines = block(),
              valueLines = block()
            const keyCarrier = scalarInput(scope, input, true, keyLines, enumOverride)
            const valueCarrier = scalarInput(scope, input, false, valueLines, enumOverride)
            keyLines.assign(cursor, invoke('append_jsonb_array_input', cursor, keyCarrier))
            valueLines.assign(cursor, invoke('append_jsonb_array_input', cursor, valueCarrier))
            body.when(invoke('jsonb_array_input_is_key', borrow(cursor)), keyLines, valueLines)
          } else {
            let key: boolean | string = false
            if (
              !rawJson &&
              object &&
              ['pg_catalog.float4', 'pg_catalog.float8'].includes(baseType)
            ) {
              key = fresh('jsonb_array_key')
              body.let(key, invoke('jsonb_array_input_is_key', borrow(cursor)))
            }
            const carrier = scalarInput(scope, input, key, body, enumOverride)
            body.assign(cursor, invoke('append_jsonb_array_input', cursor, carrier))
          }
          lines.loop(invoke('jsonb_array_input_continues', borrow(cursor)), body)
          return cursor
        }
        const arrayValueInput = (
          scope: LoweringScope,
          operand: { name: string; type: string },
          key: boolean,
          lines: Block,
          enumOverride?: EnumDefinition,
        ): string => {
          const carrier = fresh('jsonb_array_input')
          if (key) {
            lines.let(carrier, invoke('jsonb_array_key_input', ownedOperand(operand)))
            return carrier
          }
          const cursor = arrayInputs(scope, operand, false, lines, enumOverride),
            value = fresh('jsonb_array_value')
          if (rawJson) {
            const compact = fresh('json_array_compact')
            lines.let(compact, invoke('make_bool_value', bool(false)))
            lines.let(
              value,
              invoke('json_array_input_value', cursor, compact, setting('server_utf8')),
            )
            lines.let(carrier, invoke('json_array_value_input', ownedOperand(operand), value))
          } else {
            lines.let(value, invoke('jsonb_array_input_value', cursor))
            lines.let(carrier, invoke('jsonb_array_value_input', ownedOperand(operand), value))
          }
          return carrier
        }
        const recordInputs = (
          scope: LoweringScope,
          operand: { name: string; type: string },
          pretty: string,
          lines: Block,
        ): string => {
          const namedLayout = (type: string) => {
            const profile = compositeProfile(type),
              definition = profile?.graph.definitions.find((n) => n.identity === profile.identity)
            return profile && definition
              ? {
                  identity: profile.identity,
                  fields: definition.fields.map((field) => {
                    let leaf = compositePhysicalType(profile, field.type)
                    while (leaf?.element) leaf = compositePhysicalType(profile, leaf.element)
                    const enumDefinition: EnumDefinition | undefined =
                      leaf?.kind === 'e' && leaf.jsonCast !== undefined
                        ? {
                            schema: leaf.schema,
                            name: leaf.name,
                            values: leaf.enumLabels ?? [],
                            outputFunction: leaf.output ?? undefined,
                            jsonConversion: leaf.jsonCast === null ? 'label' : 'cast',
                          }
                        : undefined
                    return {
                      name: field.name,
                      type: compositeFieldType(profile, field.type),
                      enum: enumDefinition,
                    }
                  }),
                }
              : null
          }
          const anonymous = anonymousRecordProfile(operand.type),
            named = namedLayout(operand.type),
            layouts =
              anonymous?.map((layout) =>
                layout.namedType
                  ? namedLayout(layout.namedType)!
                  : {
                      identity: layout.identity,
                      fields: layout.fields.map((field, index) => ({
                        name: 'f' + (index + 1),
                        type: field.type as string | null,
                        enum: field.enum as EnumDefinition | undefined,
                      })),
                    },
              ) ?? (named ? [named] : null)
          if (!layouts)
            throw new UnsupportedCheckRustExpression(
              'JSON record conversion requires field descriptors',
            )
          const initial = fresh('json_record_initial'),
            cursor = fresh('json_record_cursor')
          lines.let(initial, invoke('prepare_json_record_pending', ownedOperand(operand), pretty))
          lines.declare(cursor, 'JsonRecordInputPayload', initial)
          for (const layout of layouts) {
            lines.when(
              invoke(
                'json_record_layout_matches',
                borrow(cursor),
                str(layout.identity),
                int(layout.fields.length),
              ),
              (matches) =>
                matches.assign(
                  cursor,
                  invoke(
                    'select_json_record_layout',
                    cursor,
                    str(layout.identity),
                    int(layout.fields.length),
                  ),
                ),
            )
            for (const field of layout.fields) {
              const cell = fresh('json_record_field'),
                scalar = fresh('json_record_scalar'),
                body = block(),
                type = field.type
              body.let(cell, invoke('json_record_field', borrow(cursor)))
              let carrier: string | undefined
              if (type) {
                try {
                  const prefix = rustValuePrefix(rustType(type)),
                    conversion = block()
                  conversion.let(scalar, invoke(`array_element_to_${prefix}`, cloned(cell)))
                  carrier = scalarInput(
                    { ...scope, validity: null },
                    { name: scalar, type },
                    false,
                    conversion,
                    field.enum,
                  )
                  body.append(conversion)
                } catch (error) {
                  if (!(error instanceof UnsupportedCheckRustExpression)) throw error
                }
              }
              if (!carrier) {
                carrier = fresh('json_record_unknown')
                body.let(carrier, invoke('json_record_opaque_input', cell))
              }
              const found = carrier
              lines.append(body)
              lines.when(invoke('json_record_has_field', borrow(cursor)), (present) =>
                present.assign(
                  cursor,
                  invoke('append_json_record', cursor, str(field.name), found),
                ),
              )
            }
          }
          return cursor
        }
        if (jsonConversion && implementation.name === 'row_to_json') {
          const pretty = operands[1]?.name ?? fresh('json_record_pretty')
          if (!operands[1]) destination.let(pretty, invoke('make_bool_value', bool(false)))
          const cursor = recordInputs(scope, operands[0]!, pretty, destination),
            plan = fresh('json_record_plan'),
            name = fresh('value')
          destination.let(plan, invoke('finish_json_record_plan', cursor))
          destination.let(
            name,
            invoke(
              implementation.rustName,
              plan,
              ...(operands[1] ? [pretty] : []),
              setting('server_utf8'),
            ),
          )
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        if (jsonConversion && implementation.name === 'array_to_json') {
          const cursor = arrayInputs(scope, operands[0]!, false)
          const prepared = fresh('json_array_prepared')
          const name = fresh('value')
          destination.let(prepared, invoke('json_array_input_plan', cursor))
          destination.let(
            name,
            invoke(
              implementation.rustName,
              prepared,
              ...operands.slice(1).map((operand) => ownedOperand(operand)),
              setting('server_utf8'),
            ),
          )
          callables.add(implementation.rustName)
          return { name, type: call.type }
        }
        const variadic = builder && call.kind !== 'cast' && call.variadic === true
        const carriers: string[] = []
        if (variadic) {
          if (operands.length !== 1 || !operands[0]!.type.startsWith('array:'))
            throw new UnsupportedCheckRustExpression(
              'Explicit JSONB VARIADIC calls require one concrete array',
            )
          const cursor = arrayInputs(
              scope,
              operands[0]!,
              ['json_build_object', 'jsonb_build_object'].includes(implementation.name),
            ),
            batch = fresh('jsonb_array_arguments')
          destination.let(batch, invoke('jsonb_array_input_arguments', cursor))
          arguments_ = [batch]
        } else
          for (const [index, operand] of operands.entries()) {
            const key =
              builder &&
              ['json_build_object', 'jsonb_build_object'].includes(implementation.name) &&
              index % 2 === 0
            carriers.push(scalarInput(scope, operand, key, destination))
          }
        if (builder && !variadic) {
          let batch = fresh('jsonb_arguments')
          destination.let(batch, invoke('make_jsonb_arguments'))
          for (const carrier of carriers) {
            const next = fresh('jsonb_arguments')
            destination.let(next, invoke('append_jsonb_argument', batch, carrier))
            batch = next
          }
          arguments_ = [batch]
        } else if (!variadic) arguments_ = carriers
        if (rawJson) arguments_.push(setting('server_utf8'))
      }
      callables.add(implementation.rustName)
      const name = fresh('value')
      const jsonpathExecution =
        jsonpathTimezone ||
        (implementation.schema === 'pg_catalog' &&
          [
            'jsonb_path_exists',
            'jsonb_path_exists_opr',
            'jsonb_path_match',
            'jsonb_path_match_opr',
            'jsonb_path_query_array',
            'jsonb_path_query_first',
          ].includes(implementation.name))
      const characterContext = characterEncodingContext(implementation)
      const jsonExtraction = jsonScalarExtractionContext(implementation)
      const textSend =
        implementation.schema === 'pg_catalog' &&
        implementation.result === 'pg_catalog.bytea' &&
        implementation.args.length === 1 &&
        implementation.args[0] ===
          (
            {
              namesend: 'pg_catalog.name',
              textsend: 'pg_catalog.text',
              varcharsend: 'pg_catalog."varchar"',
              bpcharsend: 'pg_catalog.bpchar',
            } as Record<string, string>
          )[implementation.name]
      const identifierQuote = isIdentifierQuote(implementation)
      const callable = identifierQuote
        ? 'quote_ident_context'
        : textSend
          ? 'text_wire_context'
          : characterContext
            ? characterContext + '_context'
            : jsonSend
              ? 'json_send_context'
              : jsonpathSend
                ? 'jsonpath_send_context'
                : jsonbSend
                  ? 'jsonb_send_context'
                  : jsonExtraction
                    ? implementation.name + '_context'
                    : jsonpathExecution
                      ? implementation.name.replace('jsonb_path_', 'jsonpath_') + '_session'
                      : profiledCtype
                        ? regexProfiledName(implementation.rustName)
                        : implementation.rustName
      if (characterContext) arguments_.push(setting('server_utf8'))
      if (identifierQuote) arguments_.push(setting('quote_identifiers'))
      if (textSend) arguments_.push(setting('client_utf8'))
      if (jsonExtraction) arguments_.push(setting('server_utf8'))
      // musl's trigonometry is fdlibm's, so a declared musl library also pins it down.
      if (trigonometryContext(implementation)) arguments_.push(setting('fdlibm'))
      if (floatMathLibrary(implementation) || numericMathLibrary(implementation))
        arguments_.push(setting('musl'))
      for (const parameter of checkRustRuntimeParameters(implementation.rustName))
        if (parameter === 'memcmp_musl') arguments_.push(setting('musl'))
        else if (parameter === 'sign_only') arguments_.push(bool(!valueCalls.has(call)))
        else if (parameter === 'identifier_limit') arguments_.push(setting('identifier_limit'))
        else if (parameter === 'identifier_utf8' || parameter === 'character_utf8')
          arguments_.push(setting('server_utf8'))
        else if (parameter === 'identifier_input') arguments_.push(setting('identifier_input'))
        else if (parameter === 'element_oid') {
          // The OID the catalog fixes for the built-in element type of the vector sent.
          const element = arrayLikeElementType(implementation.args[0])
          arguments_.push(
            int((element === null ? null : builtinTypeResolution(element)?.oid) ?? -1, 'i64'),
          )
        }
      if (profiledCtype)
        arguments_.push(ctypeOf(call), setting('regex_ranges'), setting('regex_cases'))
      if (jsonbTextRenderingContext(implementation)) arguments_.push(setting('server_utf8'))
      if (
        implementation.schema === 'pg_catalog' &&
        ((['json_extract_path', 'json_extract_path_text'].includes(implementation.name) &&
          implementation.args.length === 2 &&
          implementation.args[0] === 'pg_catalog."json"' &&
          implementation.args[1] === 'pg_catalog._text') ||
          (implementation.name === 'json_strip_nulls' &&
            implementation.args.join(',') === 'pg_catalog."json",pg_catalog.bool'))
      )
        arguments_.push(setting('server_utf8'))
      if (jsonpathExecution)
        arguments_.push(setting('default_order_codepoint'), setting('server_utf8'), defaultCtype())
      if (jsonpathExecution)
        arguments_.push(
          setting('time_zone'),
          setting('zone_abbreviations'),
          setting('time_locale_c'),
          setting('regex_ranges'),
          setting('regex_cases'),
        )
      if (isMoneyNumericConversion(implementation)) arguments_.push(setting('money_digits'))
      // The suffix must fit the server's identifier limit, clipped in the server's encoding.
      if (
        implementation.kind === 'function' &&
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'nameconcatoid'
      )
        arguments_.push(setting('identifier_limit'), setting('server_utf8'))
      if (isTemporalDatePart(implementation))
        arguments_.push(setting('identifier_limit'), setting('server_utf8'))
      if (isTemporalTemplateParsing(implementation))
        arguments_.push(
          setting('time_zone'),
          setting('time_locale_c'),
          // The names are those of C, found in the input by the case mappings of the character type.
          derived('setting_ctype_names', ctypeOf(call), setting('regex_cases')),
          setting('server_utf8'),
          setting('zone_abbreviations'),
        )
      if (isNumberFormatting(implementation))
        arguments_.push(setting('numeric_locale_c'), setting('money_locale_c'))
      if (isTemporalTimestampFormatting(implementation)) {
        if (implementation.args[0] === 'pg_catalog.timestamptz')
          arguments_.push(setting('time_zone'))
        arguments_.push(
          setting('time_locale_c'),
          // C time-locale names are ASCII, which some character types case as C does not.
          derived('setting_ctype_names', ctypeOf(call), setting('regex_cases')),
        )
      }

      if (
        isTemporalContextCast(implementation) ||
        isTemporalContextArithmetic(implementation) ||
        isTemporalContextComparison(implementation) ||
        isTemporalInstantPeriod(implementation) ||
        isTemporalInstantAge(implementation) ||
        (isTemporalLocalTimezone(implementation) &&
          implementation.args[0] !== 'pg_catalog.timetz') ||
        (isTemporalInstantConstructor(implementation) && implementation.args.length !== 7)
      )
        arguments_.push(setting('time_zone'))
      if (
        isTemporalSessionTruncation(implementation) ||
        isTemporalSessionExtraction(implementation)
      )
        arguments_.push(setting('time_zone'), setting('identifier_limit'), setting('server_utf8'))
      if (
        isTemporalExplicitZoneLookup(implementation) ||
        (isTemporalLocalTimezone(implementation) && implementation.args[0] === 'pg_catalog.timetz')
      )
        arguments_.push(
          setting('time_zone'),
          setting('identifier_limit'),
          setting('server_utf8'),
          setting('zone_abbreviations'),
        )
      if (xmlCast || xmlPredicate) arguments_.push(setting('xml_option'))
      if (xmlCast) arguments_.push(setting('server_utf8'))
      if (xmlSend) arguments_.push(setting('client_utf8'))
      if (jsonbSend) arguments_.push(setting('server_utf8'))
      if (jsonSend || jsonbSend || jsonpathSend) arguments_.push(setting('client_utf8'))
      if (tsqueryComparison || tsqueryRewrite) arguments_.push(setting('server_utf8'))
      if (tsvectorSend || tsquerySend) arguments_.push(setting('client_utf8'))
      if (
        implementation.schema === 'pg_catalog' &&
        implementation.name === 'array_to_tsvector' &&
        implementation.args.join(',') === 'pg_catalog._text'
      )
        arguments_.push(setting('server_utf8'))
      if (isXmlXPathCallable(implementation))
        arguments_.push(
          setting('server_utf8'),
          setting('xpath_recursion'),
          setting('float_digits'),
          setting('float_digits_known'),
          setting('xpath_power_bits'),
          setting('musl'),
        )
      const hashContext = nativeHashContext(implementation)
      if (hashContext) {
        arguments_.push(setting('native_byte_order'))
        if (hashContext === 'text') arguments_.push(setting('server_utf8'))
      }
      if (diagnostics.enabled && !folded && isXmlXPathCallable(implementation)) {
        const args = [...arguments_]
        if (operands.length === 2) {
          const namespaces = fresh('xpath_namespaces')
          destination.let(namespaces, invoke('xpath_diagnostic_namespaces'))
          args.splice(2, 0, namespaces)
        }
        args.push(bool(implementation.name === 'xpath'))
        const plan = fresh('xpath_diagnostic'),
          requirement = fresh('_xpath_requirement')
        destination.let(plan, invoke('xpath_diagnostic_execute', ...args))
        destination.let(requirement, invoke('xpath_diagnostic_requirement', borrow(plan)))
        destination.let(
          name,
          invoke(
            implementation.name === 'xpath' ? 'xpath_diagnostic_array' : 'xpath_diagnostic_exists',
            plan,
          ),
        )
        diagnostics.set(name, bindingReason(requirement))
      } else destination.let(name, invoke(callable, ...arguments_))
      return { name, type: call.type }
    }
    if (node.kind === 'array-io-coerce') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const family = arrayElementFamily(node.elementType)
      const castLink = builtinCast(node.sourceElementType, node.elementType)
      const input = builtinCallable(node.input)
      if (!input)
        throw new UnsupportedCheckRustExpression(
          'Array I/O coercion requires a supported captured input implementation',
        )
      const output =
        node.sourceEnum?.outputFunction ??
        rangeTypeOutput(node.sourceElementType) ??
        builtinTypeIO(node.sourceElementType)?.output
      const expectedInput = node.enum
        ? input.kind === 'function' &&
          input.schema === 'pg_catalog' &&
          input.name === 'enum_in' &&
          input.args.join(',') === 'pg_catalog.cstring,pg_catalog.oid'
        : (rangeTypeInput(node.elementType) ?? builtinTypeIO(node.elementType)?.input) ===
          node.input
      if (
        arrayPhysicalType(operand.type) !== `array:${node.sourceElementType}` ||
        node.type !== `array:${node.elementType}` ||
        family === null ||
        !Number.isInteger(node.modifier) ||
        node.modifier < -1 ||
        node.modifier > 2147483647 ||
        output !== node.output ||
        !expectedInput ||
        input.kind !== 'function' ||
        !input.strict ||
        input.args[0] !== 'pg_catalog.cstring' ||
        input.result !==
          (node.enum
            ? 'pg_catalog.anyenum'
            : isMultirangeType(node.elementType)
              ? 'pg_catalog.anymultirange'
              : isRangeType(node.elementType)
                ? 'pg_catalog.anyrange'
                : node.elementType === 'pg_catalog.refcursor'
                  ? 'pg_catalog.text'
                  : node.elementType) ||
        (node.enum &&
          (enumType(node.enum) !== node.elementType ||
            node.enum.values.some((label) => label.includes('\0')))) ||
        !(
          castLink?.method === 'i' ||
          (!castLink &&
            [node.sourceElementType, node.elementType].some(
              (type) => builtinTypeResolution(type)?.category === 'S',
            ))
        )
      )
        throw new UnsupportedCheckRustExpression(
          'Array I/O coercion requires its concrete catalog identities',
        )
      const payload = bindValue(invoke('prepare_array_output', ownedOperand(operand)))
      const initial = bindValue(invoke('make_array_conversion'))
      const first = bindValue(invoke('make_int4_value', int(0)))
      const builder = fresh('array_io_builder'),
        index = fresh('array_io_index'),
        element = fresh('array_io_element'),
        scalar = fresh('array_io_scalar'),
        event = fresh('array_io_text')
      const rendered = arrayElementOutput(
        node.sourceElementType,
        node.sourceEnum,
        element,
        scalar,
        setting,
      )
      const lines = block()
      if (rendered.scalarRequired)
        lines.let(scalar, invoke(`array_element_to_${rendered.prefix}`, element))
      let converted: string
      if (
        node.sourceElementType === 'pg_catalog.jsonb' &&
        node.elementType === 'pg_catalog."json"' &&
        !node.inputConversion
      ) {
        const value = fresh('array_io_json_value')
        converted = fresh('array_io_json_element')
        lines.let(value, invoke('jsonb_to_json_context', scalar, setting('server_utf8')))
        lines.let(converted, invoke('array_element_from_json', value))
      } else {
        lines.let(
          event,
          node.sourceElementType === 'pg_catalog.jsonb'
            ? invoke('jsonb_text_context', scalar, setting('server_utf8'))
            : rendered.conversion,
        )
        converted = renderArrayInputElement(
          scope,
          node.elementType,
          node.enum,
          event,
          false,
          lines,
          undefined,
          node.inputConversion,
          used,
        )
      }
      if (node.modifier >= 0) {
        const modified = fresh('array_io_modified')
        lines.let(
          modified,
          invoke(
            'array_element_typmod',
            converted,
            str(arrayElementIdentity(node.elementType)),
            int(node.modifier),
          ),
        )
        converted = modified
      }
      const unknownValid =
        builtinTypeResolution(node.elementType)?.category === 'S' ||
        (node.sourceElementType === 'pg_catalog.jsonb' && node.elementType === 'pg_catalog."json"')
      bindings.declare(builder, 'ArrayOutputPayload', initial)
      bindings.declare(index, 'Int4Value', first)
      bindings.loop(invoke('array_output_has_element', borrow(payload), index), (body) => {
        body.let(element, invoke('array_output_element_at', borrow(payload), index))
        body.append(lines)
        body.assign(
          builder,
          invoke('append_array_conversion', builder, converted, bool(unknownValid)),
        )
        body.assign(index, invoke('array_text_next_index', index))
      })
      const arguments_ = bindValue(
        invoke(
          'array_conversion_arguments',
          builder,
          str(arrayElementIdentity(node.elementType)),
          int(family),
        ),
      )
      return {
        name: bindValue(invoke('finish_array_coercion', payload, arguments_, bool(false))),
        type: node.type,
      }
    }
    if (node.kind === 'array-domain-coerce') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const family = arrayElementFamily(node.elementType)
      if (arrayPhysicalType(operand.type) !== 'array:' + node.sourceElementType || family === null)
        throw new UnsupportedCheckRustExpression(
          'Domain array conversion requires concrete element carriers',
        )
      const payload = bindValue(invoke('prepare_array_output', ownedOperand(operand)))
      const initial = bindValue(invoke('make_array_conversion'))
      const first = bindValue(invoke('make_int4_value', int(0)))
      const builder = fresh('domain_array_builder'),
        index = fresh('domain_array_index')
      const element = fresh('domain_array_element'),
        scalar = fresh('domain_array_scalar')
      const lines = block()
      const sourceType = arrayElementBaseType(node.sourceElementType)
      const prefix = rustValuePrefix(rustType(sourceType))
      lines.let(scalar, invoke(`array_element_to_${prefix}`, cloned(element)))
      const converted = emitScalar(
        withLocalInput(
          { ...scope, validity: null },
          {
            name: '__pgsid_domain_element',
            type: sourceType,
            rustName: scalar,
            rustType: rustType(sourceType),
          },
        ),
        node.conversion,
        lines,
        used,
      )
      const targetPrefix = rustValuePrefix(rustType(arrayElementBaseType(node.elementType)))
      const result = fresh('domain_array_converted')
      bindings.declare(builder, 'ArrayOutputPayload', initial)
      bindings.declare(index, 'Int4Value', first)
      bindings.loop(invoke('array_output_has_element', borrow(payload), index), (body) => {
        body.let(element, invoke('array_output_element_at', borrow(payload), index))
        body.append(lines)
        body.let(result, invoke(`array_element_from_${targetPrefix}`, ownedOperand(converted)))
        body.assign(
          builder,
          invoke(
            'append_array_conversion',
            builder,
            result,
            cannotFail((context) => rustScalarOwnCanFail(node.conversion, context)),
          ),
        )
        body.assign(index, invoke('array_text_next_index', index))
      })
      const arguments_ = bindValue(
        invoke(
          'array_conversion_arguments',
          builder,
          str(arrayElementIdentity(node.elementType)),
          int(family),
        ),
      )
      return {
        name: bindValue(invoke('finish_array_coercion', payload, arguments_, bool(false))),
        type: node.type,
      }
    }
    if (node.kind === 'array-coerce') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const sourceType = `array:${node.sourceElementType}`
      const family = arrayElementFamily(node.elementType)
      const castLink = builtinCast(node.sourceElementType, node.elementType)
      if (
        arrayPhysicalType(operand.type) !== sourceType ||
        node.type !== `array:${node.elementType}` ||
        family === null ||
        node.conversion.kind !== 'cast' ||
        node.conversion.type !== node.elementType ||
        !Number.isInteger(node.modifier) ||
        node.modifier < -1 ||
        node.modifier > 2147483647 ||
        (node.conversion.signature === null
          ? castLink?.method !== 'b'
          : castLink?.method !== 'f' || castLink.implementation !== node.conversion.signature)
      )
        throw new UnsupportedCheckRustExpression(
          'Array coercion requires matching concrete element types',
        )
      const payload = bindValue(invoke('prepare_array_output', ownedOperand(operand)))
      const initial = bindValue(invoke('make_array_conversion'))
      const first = bindValue(invoke('make_int4_value', int(0)))
      const builder = fresh('array_coercion_builder'),
        index = fresh('array_coercion_index'),
        element = fresh('array_coercion_element')
      const scalar = fresh('array_coercion_scalar'),
        converted = fresh('array_coercion_converted')
      const lines = block()
      const length = builtinCastLengthCoercion(
        node.elementType,
        node.conversion.signature,
        node.modifier,
      )
      let conversion: Value
      try {
        for (const signature of [node.conversion.signature, length]) {
          if (signature === null) continue
          const callable = builtinMetadata(signature)
          if (callable.kind !== 'function' || !checkRustCallableNames().has(callable.rustName))
            throw new UnsupportedCheckRustExpression(
              'Array element cast implementation is unavailable',
            )
        }
        const sourcePrefix = rustValuePrefix(rustType(node.sourceElementType))
        lines.let(scalar, invoke(`array_element_to_${sourcePrefix}`, cloned(element)))
        const convert = (
          signature: string | null,
          input: { name: string; type: string },
        ): { name: string; type: string } => {
          const args = [input]
          const parameters = signature === null ? 0 : builtinMetadata(signature).args.length
          if (parameters > 1) {
            const modifier = fresh('array_coercion_modifier')
            lines.let(modifier, invoke('make_int4_value', int(node.modifier)))
            args.push({ name: modifier, type: 'pg_catalog.int4' })
          }
          if (parameters > 2) {
            const explicit = fresh('array_coercion_explicit')
            lines.let(explicit, invoke('make_bool_value', bool(node.explicit)))
            args.push({ name: explicit, type: 'pg_catalog.bool' })
          }
          return emitCall(
            { ...scope, validity: null },
            signature !== null && parameters > 1
              ? { kind: 'function', signature, type: node.elementType }
              : node.conversion,
            args,
            lines,
          )
        }
        const relabelled =
          castLink?.method === 'b' && arrayElementFamily(node.sourceElementType) === family
            ? { name: scalar, type: node.elementType }
            : convert(node.conversion.signature, { name: scalar, type: node.sourceElementType })
        const value = length === null ? relabelled : convert(length, relabelled)
        const targetPrefix = rustValuePrefix(rustType(node.elementType))
        conversion = invoke(`array_element_from_${targetPrefix}`, ownedOperand(value))
      } catch (error) {
        if (!(error instanceof UnsupportedCheckRustExpression)) throw error
        lines.rollback({ position: 0 })
        conversion = invoke('array_coercion_deferred', cloned(element))
      }
      const validity = fresh('array_cast_validity')
      const alwaysValid = rustArrayCastAlwaysValid(node)
      bindings.declare(builder, 'ArrayOutputPayload', initial)
      bindings.declare(index, 'Int4Value', first)
      bindings.loop(invoke('array_output_has_element', borrow(payload), index), (body) => {
        body.let(element, invoke('array_output_element_at', borrow(payload), index))
        body.append(lines)
        body.let(converted, conversion)
        body.let(
          validity,
          invoke(
            'array_cast_validity',
            element,
            str(arrayElementIdentity(node.sourceElementType)),
            str(arrayElementIdentity(node.elementType)),
            bool(alwaysValid),
          ),
        )
        body.assign(builder, invoke('append_array_cast_conversion', builder, converted, validity))
        body.assign(index, invoke('array_text_next_index', index))
      })
      const arguments_ = bindValue(
        invoke(
          'array_conversion_arguments',
          builder,
          str(arrayElementIdentity(node.elementType)),
          int(family),
        ),
      )
      return {
        name: bindValue(
          invoke(
            'finish_array_coercion',
            payload,
            arguments_,
            bool(node.conversion.signature === null && node.modifier < 0),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'check') {
      if (node.expression.kind === 'eval-scalar')
        return emitScalar(scope, node.expression.expression, bindings, used)
      if (node.expression.kind === 'certain')
        return emitScalar(
          scope,
          { kind: 'certain', expression: node.expression.expression },
          bindings,
          used,
        )
      if (node.expression.kind === 'uncertain') {
        const flavor = node.expression.reason === 'context' ? 1 : 2
        if (node.expression.preparation !== 'runtime') prepareOpaque(scope, flavor)
        return { name: bindValue(invoke('bool_unresolved', int(flavor))), type: 'pg_catalog.bool' }
      }
      return booleanOutcome(emit(scope, node.expression), bindings, used)
    }
    // A transaction's date or time is a value the database has where the node runs.
    if (node.kind === 'session-value')
      return {
        name: bindValue(invoke(`${rustValuePrefix(rustType(node.type))}_unknown`)),
        type: node.type,
      }
    if (node.kind === 'input') {
      const item = input(scope, node.name, node.type, false, node.enum)
      used.add(item.name)
      if (isCatalogVectorType(node.type))
        return {
          name: bindValue(
            invoke(
              'catalog_vector_from_coerced',
              cloned(item.rustName),
              bool(node.type === 'pg_catalog.oidvector'),
            ),
          ),
          type: node.type,
        }
      if (compositeProfile(node.type)) {
        const plan = compositePlanExpression(node.type, rangeComparison, bindValue)
        if (!plan)
          throw new UnsupportedCheckRustExpression(
            'Composite input requires captured field profiles',
          )
        return {
          name: bindValue(invoke('composite_from_coerced_plan', cloned(item.rustName), plan)),
          type: node.type,
        }
      }
      const multirange = multirangeTypeProfile(node.type)
      if (multirange?.captured) {
        const support = rangeProfileSupport(multirange)
        return {
          name: bindValue(
            invoke(
              `multirange_from_coerced_${rangeContainerKind(multirange.elementType) !== null ? 'typed_profile' : multirange.subtypeEnum ? 'defined_profile' : 'profile'}`,
              cloned(item.rustName),
              str(multirange.multirange),
              str(multirange.identity),
              str(multirange.subtype),
              int(arrayElementFamily(multirange.elementType)!),
              rangeComparison(support.comparison),
              int(support.canonical),
              ...rangeDefinitionArguments(multirange, rangeComparison, bindValue),
            ),
          ),
          type: node.type,
        }
      }
      if (multirange)
        return {
          name: bindValue(
            invoke(
              'multirange_require_type',
              cloned(item.rustName),
              str(multirange.multirange),
              str(multirange.identity),
              str(multirange.subtype),
              int(arrayElementFamily(multirange.subtype)!),
            ),
          ),
          type: node.type,
        }
      const range = rangeTypeProfile(node.type)
      if (range?.captured) {
        const support = rangeProfileSupport(range)
        return {
          name: bindValue(
            invoke(
              `range_from_coerced_${rangeContainerKind(range.elementType) !== null ? 'typed_profile' : range.subtypeEnum ? 'defined_profile' : 'profile'}`,
              cloned(item.rustName),
              str(range.identity),
              str(range.subtype),
              int(arrayElementFamily(range.elementType)!),
              rangeComparison(support.comparison),
              int(support.canonical),
              ...rangeDefinitionArguments(range, rangeComparison, bindValue),
            ),
          ),
          type: node.type,
        }
      }
      if (range)
        return {
          name: bindValue(
            invoke(
              'range_require_type',
              cloned(item.rustName),
              str(range.identity),
              str(range.subtype),
              int(arrayElementFamily(range.subtype)!),
            ),
          ),
          type: node.type,
        }
      const arrayMulti = node.type.startsWith('array:') ? arrayMultirangeProfile(node.type) : null
      const arrayComposite = node.type.startsWith('array:')
        ? compositeContainerProfile(node.type.slice(6))
        : null
      if (arrayComposite) {
        const plan = compositePlanExpression(node.type.slice(6), rangeComparison, bindValue)
        if (!plan)
          throw new UnsupportedCheckRustExpression(
            'Composite array input requires captured field profiles',
          )
        return {
          name: bindValue(
            invoke(
              'array_from_coerced_composite_plan',
              cloned(item.rustName),
              str(arrayElementIdentity(node.type.slice(6))),
              plan,
            ),
          ),
          type: node.type,
        }
      }
      if (arrayMulti) {
        const plan = arrayIdentityPlan(node.type)!
        return {
          name: bindValue(
            invoke(
              `array_from_coerced_multirange${arrayMulti.captured ? (rangeContainerKind(arrayMulti.elementType) !== null ? '_typed_profile' : arrayMulti.subtypeEnum ? '_defined_profile' : '_profile') : ''}_tree`,
              cloned(item.rustName),
              str(plan.types),
              str(plan.kinds),
              str(arrayMulti.multirange),
              str(arrayMulti.identity),
              str(arrayMulti.subtype),
              int(arrayElementFamily(arrayMulti.elementType)!),
              ...(arrayMulti.captured
                ? [
                    rangeComparison(rangeProfileSupport(arrayMulti).comparison),
                    int(rangeProfileSupport(arrayMulti).canonical),
                    ...rangeDefinitionArguments(arrayMulti, rangeComparison, bindValue),
                  ]
                : []),
            ),
          ),
          type: node.type,
        }
      }
      const arrayRange = node.type.startsWith('array:') ? arrayRangeProfile(node.type) : null
      if (arrayRange) {
        const plan = arrayIdentityPlan(node.type)!
        return {
          name: bindValue(
            invoke(
              `array_from_coerced_range${arrayRange.captured ? (rangeContainerKind(arrayRange.elementType) !== null ? '_typed_profile' : arrayRange.subtypeEnum ? '_defined_profile' : '_profile') : ''}_tree`,
              cloned(item.rustName),
              str(plan.types),
              str(plan.kinds),
              str(arrayRange.identity),
              str(arrayRange.subtype),
              int(arrayElementFamily(arrayRange.elementType)!),
              ...(arrayRange.captured
                ? [
                    rangeComparison(rangeProfileSupport(arrayRange).comparison),
                    int(rangeProfileSupport(arrayRange).canonical),
                    ...rangeDefinitionArguments(arrayRange, rangeComparison, bindValue),
                  ]
                : []),
            ),
          ),
          type: node.type,
        }
      }
      return { name: item.rustName, type: node.type }
    }
    if (node.kind === 'uncertain') {
      const flavor = node.reason === 'context' ? 1 : 2
      if (node.preparation === 'constant' && node.literal !== true) {
        const status = scope.preparation.bind(
          'unavailable_constant',
          invoke('check_unresolved', int(flavor)),
        )
        finishPreparation(status, scope.preparation)
      }
      if (node.literal !== true && node.preparation !== 'runtime') prepareOpaque(scope, flavor)
      const kind = rustType(node.type)
      const name = bindValue(invoke(`${rustValuePrefix(kind)}_unresolved`, int(flavor)))
      if (node.reason === 'context' && node.requirement !== undefined)
        diagnostics.set(name, codeReason(node.requirement))
      return { name, type: node.type }
    }
    if (node.kind === 'bit-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog."bit"' && operand.type !== 'pg_catalog.varbit')
        throw new UnsupportedCheckRustExpression('A bit output cast requires a bit value')
      return {
        name: bindValue(invoke('bit_to_text', ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'refcursor-text-coercion') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const cursorIO = builtinTypeIO('pg_catalog.refcursor'),
        textIO = builtinTypeIO('pg_catalog.text')
      if (
        !cursorIO ||
        !textIO ||
        cursorIO.input !== textIO.input ||
        cursorIO.output !== textIO.output ||
        !(
          (node.type === 'pg_catalog.text' && operand.type === 'pg_catalog.refcursor') ||
          (node.type === 'pg_catalog.refcursor' &&
            [
              'pg_catalog.text',
              'pg_catalog."varchar"',
              'pg_catalog.bpchar',
              'pg_catalog.name',
            ].includes(operand.type))
        )
      )
        throw new UnsupportedCheckRustExpression(
          'Refcursor conversion requires its shared text I/O identity',
        )
      return { ...operand, type: node.type }
    }
    if (node.kind === 'io-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const output =
        node.enum?.outputFunction ??
        rangeTypeOutput(operand.type) ??
        builtinTypeIO(operand.type)?.output
      if (!output || output !== node.output)
        throw new UnsupportedCheckRustExpression('Text output needs its catalog I/O identity')
      if (operand.type === 'pg_catalog.tsvector')
        return {
          name: bindValue(invoke('tsvector_to_text', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.tsquery')
        return {
          name: bindValue(invoke('tsquery_to_text', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.aclitem')
        return {
          name: bindValue(invoke('aclitem_to_text', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.money')
        return {
          name: bindValue(
            invoke('money_to_text_context', ownedOperand(operand), setting('money_locale_c')),
          ),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.xml') {
        const result = {
          name: bindValue(invoke('xml_to_output_text', ownedOperand(operand))),
          type: node.type,
        }
        diagnostics.flow(result, [operand], bindings)
        return result
      }
      const range = rangeTypeProfile(operand.type)
      const multirange = multirangeTypeProfile(operand.type)
      if (
        (range && output !== builtinTypeIO('pg_catalog.int4range')?.output) ||
        (multirange && output !== builtinTypeIO('pg_catalog.int4multirange')?.output)
      )
        throw new UnsupportedCheckRustExpression(
          'Range text output needs its selected catalog implementation',
        )
      const metadata = builtinMetadata(output)
      if (
        metadata.kind !== 'function' ||
        metadata.result !== 'pg_catalog.cstring' ||
        !metadata.strict ||
        metadata.args.length !== 1 ||
        metadata.args[0] !==
          (node.enum
            ? 'pg_catalog.anyenum'
            : isRangeType(operand.type)
              ? 'pg_catalog.anyrange'
              : isMultirangeType(operand.type)
                ? 'pg_catalog.anymultirange'
                : operand.type)
      )
        throw new UnsupportedCheckRustExpression('Unsupported text output function')
      if (isGeometryConstantType(operand.type))
        return {
          type: node.type,
          name: bindValue(
            invoke(
              `geometry_${rustValuePrefix(rustType(operand.type))}_output_context`,
              ownedOperand(operand),
              setting('float_digits'),
              setting('float_digits_known'),
            ),
          ),
        }
      if (operand.type === 'pg_catalog.float4' || operand.type === 'pg_catalog.float8')
        return {
          type: node.type,
          name: bindValue(
            invoke(
              `${rustValuePrefix(rustType(operand.type))}_output_context`,
              operand.name,
              setting('float_digits'),
              setting('float_digits_known'),
            ),
          ),
        }
      if (operand.type === 'pg_catalog.date' || operand.type === 'pg_catalog."timestamp"')
        return {
          type: node.type,
          name: bindValue(
            invoke(
              `${operand.type === 'pg_catalog.date' ? 'date' : 'timestamp'}_output_context`,
              operand.name,
              setting('date_output'),
            ),
          ),
        }
      if (operand.type === 'pg_catalog.timestamptz')
        return {
          type: node.type,
          name: bindValue(
            invoke(
              'timestamptz_output_context',
              operand.name,
              setting('date_output'),
              setting('time_zone'),
              bool(false),
            ),
          ),
        }
      if (operand.type === 'pg_catalog."interval"')
        return {
          type: node.type,
          name: bindValue(
            invoke('interval_output_context', ownedOperand(operand), setting('interval_style')),
          ),
        }
      if (operand.type === 'pg_catalog.bytea')
        return {
          type: node.type,
          name: bindValue(
            invoke(
              'bytea_output_context',
              ownedOperand(operand),
              setting('bytea_output'),
              bool(true),
            ),
          ),
        }
      if (isCatalogVectorType(operand.type))
        return {
          name: bindValue(
            invoke(
              'catalog_vector_to_text',
              ownedOperand(operand),
              bool(operand.type === 'pg_catalog.oidvector'),
            ),
          ),
          type: node.type,
        }
      if (multirange) {
        const memberOutput = multirange.output
        const subtypeOutput = multirange.subtypeOutput
        if (
          memberOutput !== builtinTypeIO('pg_catalog.int4range')?.output ||
          subtypeOutput !== rangeSubtypeOutput(multirange)
        )
          throw new UnsupportedCheckRustExpression(
            'Multirange text output needs selected range and subtype implementations',
          )
        const member = memberOutput ? builtinMetadata(memberOutput) : null
        const subtype = subtypeOutput ? builtinMetadata(subtypeOutput) : null
        if (
          metadata.schema !== 'pg_catalog' ||
          metadata.name !== 'multirange_out' ||
          metadata.volatility !== 's' ||
          metadata.returnsSet ||
          member?.kind !== 'function' ||
          member.schema !== 'pg_catalog' ||
          member.name !== 'range_out' ||
          member.volatility !== 's' ||
          member.returnsSet ||
          !member.strict ||
          member.args.length !== 1 ||
          member.args[0] !== 'pg_catalog.anyrange' ||
          member.result !== 'pg_catalog.cstring' ||
          subtype?.kind !== 'function' ||
          !subtype.strict ||
          subtype.returnsSet ||
          subtype.args.length !== 1 ||
          subtype.args[0] !==
            (rangeContainerKind(multirange.elementType) !== null &&
            !isCatalogVectorType(multirange.elementType)
              ? {
                  41: 'pg_catalog.anyarray',
                  42: 'pg_catalog.anyrange',
                  43: 'pg_catalog.anymultirange',
                  44: 'pg_catalog.record',
                }[rangeContainerKind(multirange.elementType)!]
              : multirange.subtypeEnum
                ? 'pg_catalog.anyenum'
                : multirange.elementType) ||
          subtype.result !== 'pg_catalog.cstring'
        )
          throw new UnsupportedCheckRustExpression(
            'Multirange output requires captured multirange, range and subtype I/O identities',
          )
        return {
          name: bindings.bind(
            'value',
            renderRangeOutput(scope, operand.name, multirange, true, bindings),
          ),
          type: node.type,
        }
      }
      if (range) {
        const subtypeOutput = range.subtypeOutput
        if (subtypeOutput !== rangeSubtypeOutput(range))
          throw new UnsupportedCheckRustExpression(
            'Range text output needs its selected subtype implementation',
          )
        const subtype = subtypeOutput ? builtinMetadata(subtypeOutput) : null
        if (
          metadata.name !== 'range_out' ||
          metadata.schema !== 'pg_catalog' ||
          metadata.volatility !== 's' ||
          metadata.returnsSet ||
          subtype?.kind !== 'function' ||
          !subtype.strict ||
          subtype.returnsSet ||
          subtype.args.length !== 1 ||
          subtype.args[0] !==
            (rangeContainerKind(range.elementType) !== null &&
            !isCatalogVectorType(range.elementType)
              ? {
                  41: 'pg_catalog.anyarray',
                  42: 'pg_catalog.anyrange',
                  43: 'pg_catalog.anymultirange',
                  44: 'pg_catalog.record',
                }[rangeContainerKind(range.elementType)!]
              : range.subtypeEnum
                ? 'pg_catalog.anyenum'
                : range.elementType) ||
          subtype.result !== 'pg_catalog.cstring'
        )
          throw new UnsupportedCheckRustExpression(
            'Range output requires captured range and subtype output identities',
          )
        return {
          name: bindings.bind(
            'value',
            renderRangeOutput(scope, operand.name, range, false, bindings),
          ),
          type: node.type,
        }
      }
      if (node.enum) {
        if (
          operand.type !== enumType(node.enum) ||
          node.enum.values.length > 2147483647 ||
          node.enum.values.some((label) => label.includes('\0'))
        )
          throw new UnsupportedCheckRustExpression(
            'Enum text output needs its concrete label definition',
          )
        return {
          name: bindValue(
            invoke(
              'enum_to_text',
              operand.name,
              str(node.enum.values.join('\0')),
              int(node.enum.values.length),
            ),
          ),
          type: node.type,
        }
      }
      if (
        (!isOidAliasType(operand.type) &&
          ![
            'pg_catalog.int2',
            'pg_catalog.int4',
            'pg_catalog.int8',
            'pg_catalog."numeric"',
            'pg_catalog.oid',
            'pg_catalog.xid',
            'pg_catalog.cid',
            'pg_catalog.pg_lsn',
            'pg_catalog.tid',
            'pg_catalog."char"',
            'pg_catalog.xid8',
            'pg_catalog.pg_snapshot',
            'pg_catalog.txid_snapshot',
            'pg_catalog."json"',
            'pg_catalog.jsonb',
            'pg_catalog.jsonpath',
          ].includes(operand.type)) ||
        (metadata.volatility !== 'i' && !isOidAliasType(operand.type))
      )
        throw new UnsupportedCheckRustExpression('Unsupported scalar text output')
      if (isOidAliasType(operand.type))
        return {
          name: bindValue(
            invoke(
              'oid_alias_to_text',
              operand.name,
              bool(!['pg_catalog.regoper', 'pg_catalog.regoperator'].includes(operand.type)),
            ),
          ),
          type: node.type,
        }
      if (isSnapshotType(operand.type))
        return {
          name: bindValue(invoke('snapshot_to_text', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog."numeric"')
        return {
          name: bindValue(invoke('array_numeric_output', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.jsonpath')
        return {
          name: bindValue(invoke('jsonpath_to_text', ownedOperand(operand))),
          type: node.type,
        }
      if (operand.type === 'pg_catalog.jsonb')
        return {
          name: bindValue(
            invoke('jsonb_text_context', ownedOperand(operand), setting('server_utf8')),
          ),
          type: node.type,
        }
      if (operand.type === 'pg_catalog."json"')
        return {
          name: bindValue(invoke('json_to_text', ownedOperand(operand))),
          type: node.type,
        }
      // For pg_catalog."char" this name keeps the type's quotes, which no identifier allows:
      // `invoke` throws there, where the text emitter wrote Rust that could not compile.
      const helper = operand.type.slice('pg_catalog.'.length) + '_to_text'
      return { name: bindValue(invoke(helper, operand.name)), type: node.type }
    }
    if (node.kind === 'text-to-tsquery') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (!io || builtinMetadata(io).args[0] !== 'pg_catalog.cstring')
        throw new UnsupportedCheckRustExpression('Tsquery input requires its catalog I/O identity')
      if (scope.storedArrayInput)
        return {
          name: renderStoredTsquery(scope, ownedOperand(operand), bindings),
          type: node.type,
        }
      return {
        name: bindValue(
          invoke('tsquery_from_text_context', ownedOperand(operand), setting('server_utf8')),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-tsvector') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (!io || builtinMetadata(io).args[0] !== 'pg_catalog.cstring')
        throw new UnsupportedCheckRustExpression('Tsvector input requires its catalog I/O identity')
      const value = bindValue(
        invoke(
          scope.storedArrayInput
            ? 'tsvector_from_stored_text_context'
            : 'tsvector_from_text_context',
          ownedOperand(operand),
          setting('server_utf8'),
        ),
      )
      return {
        name: scope.storedArrayInput ? applyTsvectorStorage(scope, value, bindings) : value,
        type: node.type,
      }
    }
    if (node.kind === 'text-to-aclitem') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      return {
        name: bindValue(
          invoke(
            'aclitem_from_text_context',
            ownedOperand(operand),
            setting('identifier_limit'),
            setting('server_utf8'),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-money') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Money input requires text and its catalog I/O identity',
        )
      const literals = node.moneyLiterals
      const value = literals?.length
        ? invoke(
            'money_from_captured_text',
            ownedOperand(operand),
            str(literals.map((literal) => literal.text).join('\0')),
            str(literals.map((literal) => literal.units).join('\0')),
            int(literals.length),
          )
        : invoke('money_from_text_context', ownedOperand(operand), setting('money_locale_c'))
      return { name: bindValue(value), type: node.type }
    }
    if (node.kind === 'text-to-xid') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Xid input requires text and its catalog I/O identity',
        )
      return {
        name: bindValue(
          invoke(
            'xid_from_text',
            ownedOperand(operand),
            identifierReading(node.type, { stored: scope.storedArrayInput, text: node.operand }),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-cid') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Cid input requires text and its catalog I/O identity',
        )
      return {
        name: bindValue(
          invoke(
            'cid_from_text',
            ownedOperand(operand),
            identifierReading(node.type, { stored: scope.storedArrayInput, text: node.operand }),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-pg_lsn') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'PgLsn input requires text and its catalog I/O identity',
        )
      return {
        name: bindValue(invoke('pg_lsn_from_text', ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-tid') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Tid input requires text and its catalog I/O identity',
        )
      return {
        name: bindValue(
          invoke(
            'tid_from_text',
            ownedOperand(operand),
            identifierReading(node.type, { stored: scope.storedArrayInput, text: node.operand }),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-snapshot') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type) ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring' ||
        builtinMetadata(io).result !== node.type
      )
        throw new UnsupportedCheckRustExpression('Snapshot input requires its catalog I/O identity')
      return {
        name: bindValue(invoke('snapshot_from_text', ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-json') {
      if (
        node.type === 'pg_catalog."json"' &&
        node.operand.kind === 'io-to-text' &&
        scalarType(node.operand.operand) === 'pg_catalog.jsonb' &&
        node.operand.output === builtinTypeIO('pg_catalog.jsonb')?.output
      ) {
        const value = emitScalar(scope, node.operand.operand, bindings, used)
        return {
          name: bindValue(
            invoke('jsonb_to_json_context', ownedOperand(value), setting('server_utf8')),
          ),
          type: node.type,
        }
      }
      if (
        node.type === 'pg_catalog.jsonb' &&
        scope.jsonPopulateInput &&
        node.operand.kind === 'input' &&
        node.operand.name === '__pgsid_composite_text_field' &&
        scope.localInputs.get(JSON.stringify(['__pgsid_composite_text_field', false]))?.rustName ===
          scope.jsonPopulateInput.text
      )
        return {
          name: bindValue(
            invoke(
              'json_populate_jsonb',
              cloned(scope.jsonPopulateInput.input),
              setting('server_utf8'),
            ),
          ),
          type: node.type,
        }
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type) ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring' ||
        builtinMetadata(io).result !== node.type
      )
        throw new UnsupportedCheckRustExpression('JSON input requires its catalog I/O identity')
      if (node.type === 'pg_catalog.jsonpath') {
        requiresRegex = true
        return {
          name: bindValue(
            invoke('jsonpath_from_text', ownedOperand(operand), setting('server_utf8')),
          ),
          type: node.type,
        }
      }
      return {
        name: bindValue(
          node.type === 'pg_catalog.jsonb'
            ? invoke('jsonb_from_text_context', ownedOperand(operand), setting('server_utf8'))
            : invoke('json_from_text', ownedOperand(operand)),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-xid8') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Xid8 input requires text and its catalog I/O identity',
        )
      return {
        name: bindValue(
          invoke(
            'xid8_from_text',
            ownedOperand(operand),
            identifierReading(node.type, { stored: scope.storedArrayInput, text: node.operand }),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-oid') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Oid input requires text and its catalog I/O identity',
        )
      const reading = identifierReading(node.type, {
        stored: scope.storedArrayInput,
        text: node.operand,
      })
      return {
        name: bindValue(
          isOidAliasType(node.type)
            ? oidAliasFromText(ownedOperand(operand), node.type, reading)
            : invoke('oid_from_text', ownedOperand(operand), reading),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-vector') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const identity = builtinTypeIO(node.type)?.input
      const callable = identity ? builtinMetadata(identity) : null
      if (
        callable?.kind !== 'function' ||
        callable.result !== node.type ||
        callable.args.join(',') !== 'pg_catalog.cstring' ||
        !callable.strict ||
        callable.returnsSet
      )
        throw new UnsupportedCheckRustExpression('Vector input requires its catalog I/O identity')
      return {
        name: bindValue(
          invoke(
            'catalog_vector_from_text',
            ownedOperand(operand),
            bool(node.type === 'pg_catalog.oidvector'),
            identifierReading(node.type, { stored: scope.storedArrayInput, text: node.operand }),
          ),
        ),
        type: node.type,
      }
    }
    if (
      node.kind === 'text-to-point' ||
      node.kind === 'text-to-line' ||
      node.kind === 'text-to-lseg' ||
      node.kind === 'text-to-polygon' ||
      node.kind === 'text-to-path' ||
      node.kind === 'text-to-circle' ||
      node.kind === 'text-to-box'
    ) {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      if (
        operand.type !== 'pg_catalog.text' ||
        !io ||
        builtinMetadata(io).args[0] !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Geometric input requires text and its catalog I/O identity',
        )
      const helper =
        node.kind === 'text-to-polygon'
          ? 'polygon_from_text'
          : node.kind === 'text-to-path'
            ? 'path_from_text'
            : node.kind === 'text-to-circle'
              ? 'circle_from_text'
              : node.kind === 'text-to-box'
                ? 'box_from_text'
                : node.kind === 'text-to-lseg'
                  ? 'lseg_from_text'
                  : node.kind === 'text-to-line'
                    ? 'line_from_text'
                    : 'point_from_text'
      return {
        name: bindValue(invoke(helper, ownedOperand(operand))),
        type: node.type,
      }
    }
    // `constant` where the text is the catalog's print of a constant, read as a scalar literal is.
    const emitRangeInput = (
      scope: LoweringScope,
      operand: { name: string; type: string },
      type: string,
      conversion?: EvalExpression,
      stored = false,
      constant = false,
    ) => {
      const range = rangeTypeProfile(type)
      const signature = stored ? builtinTypeIO('pg_catalog.int4range')?.input : range?.input
      if (signature !== builtinTypeIO('pg_catalog.int4range')?.input)
        throw new UnsupportedCheckRustExpression(
          'Range input requires its selected catalog implementation',
        )
      const input = signature ? builtinMetadata(signature) : null
      if (
        !range ||
        input?.kind !== 'function' ||
        input.schema !== 'pg_catalog' ||
        input.name !== 'range_in' ||
        input.args.join(',') !== 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4' ||
        input.result !== 'pg_catalog.anyrange' ||
        !input.strict ||
        input.volatility !== 's' ||
        input.returnsSet ||
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type)
      )
        throw new UnsupportedCheckRustExpression(
          'Range input requires its captured type and catalog I/O identity',
        )
      if (range.captured) {
        const subtype = range.subtypeInput ? builtinCallable(range.subtypeInput) : null
        const domain = rangeSubtypeIsDomain(range)
        const validSubtype = stored
          ? range.output === builtinTypeIO('pg_catalog.int4range')?.output &&
            range.subtypeOutput === rangeSubtypeOutput(range)
          : subtype?.kind === 'function' &&
            !(domain
              ? subtype.schema !== 'pg_catalog' ||
                subtype.name !== 'domain_in' ||
                subtype.args.join(',') !== 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4' ||
                subtype.result !== 'pg_catalog."any"' ||
                subtype.strict ||
                subtype.volatility !== 's'
              : range.subtypeEnum
                ? subtype.schema !== 'pg_catalog' ||
                  subtype.name !== 'enum_in' ||
                  subtype.args.join(',') !== 'pg_catalog.cstring,pg_catalog.oid' ||
                  subtype.result !== 'pg_catalog.anyenum' ||
                  !subtype.strict ||
                  subtype.volatility !== 's'
                : range.subtypeInput !==
                  builtinTypeIO(
                    rangeContainerKind(range.elementType) !== null &&
                      !isCatalogVectorType(range.elementType)
                      ? {
                          41: 'pg_catalog._int4',
                          42: 'pg_catalog.int4range',
                          43: 'pg_catalog.int4multirange',
                          44: 'pg_catalog.record',
                        }[rangeContainerKind(range.elementType)!]
                      : range.elementType,
                  )?.input) &&
            !subtype.returnsSet
        if (!conversion || !validSubtype)
          throw new UnsupportedCheckRustExpression(
            'Custom range input requires its captured subtype conversion',
          )
        const support = rangeProfileSupport(range)
        const profile = bindValue(
          invoke('make_range_support', rangeComparison(support.comparison), int(support.canonical)),
        )
        const plan = bindValue(invoke('prepare_range_text', ownedOperand(operand)))
        const metadata = [
          str(range.identity),
          str(range.subtype),
          int(arrayElementFamily(range.elementType)!),
          profile,
        ]
        const result = fresh('range_input_result')
        const initialHelper = stored ? 'range_stored_text_initial' : 'range_text_initial'
        const finishHelper =
          (stored ? 'finish_range_stored_text' : 'finish_range_text') +
          (rangeContainerKind(range.elementType) !== null
            ? '_typed'
            : range.subtypeEnum
              ? '_defined'
              : '')
        const definition = rangeDefinitionArguments(range, rangeComparison, bindValue)
        const initialExpression = invoke(initialHelper, cloned(plan), ...metadata)
        const hasDefinition =
          range.subtypeEnum !== undefined || rangeContainerKind(range.elementType) !== null
        bindings.declare(
          result,
          'RangeValue',
          hasDefinition
            ? invoke(
                rangeContainerKind(range.elementType) !== null
                  ? 'range_with_bound_profile'
                  : 'range_with_enum_definition',
                bindValue(initialExpression),
                ...definition,
              )
            : initialExpression,
        )
        const inner = block()
        const bound = (upper: boolean, destination: Block): string => {
          const element = fresh('range_input_bound')
          const prefix = rustValuePrefix(rustType(range.elementType))
          const boundValue = fresh('range_input_bound_value')
          destination.declare(boundValue, rustType(range.elementType), invoke(`${prefix}_null`))
          const text = fresh('range_input_text'),
            status = fresh('range_input_prepared'),
            initial = fresh('range_input_preparation_start')
          const prepared = block(),
            lines = block()
          const domainInput = { lines: prepared, status }
          const value =
            stored && range.elementType === 'pg_catalog.name'
              ? { name: text, type: range.elementType }
              : emitScalar(
                  withLocalInput(
                    {
                      ...scope,
                      validity: null,
                      storedArrayInput: stored || scope.storedArrayInput,
                      domainInput,
                      preparing: false,
                      failureOnlyText: failureOnly(scope, operand.name) ? text : null,
                    },
                    {
                      name: '__pgsid_range_text_bound',
                      type: 'pg_catalog.text',
                      rustName: text,
                      rustType: 'TextValue',
                    },
                  ),
                  conversion,
                  lines,
                  used,
                )
          if (value.type !== range.elementType)
            throw new UnsupportedCheckRustExpression(
              'Range bound input requires its concrete scalar carrier',
            )
          const scalar = fresh('range_input_converted')
          const finished = fresh('range_input_finished')
          const decoded = fresh('range_input_decoded')
          destination.when(
            invoke('range_text_bound_present', cloned(plan), bool(upper)),
            (present) => {
              present.let(text, invoke('range_text_bound', cloned(plan), bool(upper)))
              present.let(initial, invoke('make_bool_value', bool(true)))
              present.declare(status, 'CheckOutcome', invoke('check_from_bool', initial))
              present.append(prepared)
              present.append(lines)
              present.let(
                scalar,
                invoke(
                  `array_element_from_${rustValuePrefix(rustType(range.elementType))}`,
                  ownedOperand(value),
                ),
              )
              if (stored) present.let(decoded, invoke('range_stored_text_bound', scalar))
              present.let(
                finished,
                invoke('finish_domain_conversion', stored ? decoded : scalar, status),
              )
              present.assign(boundValue, invoke(`array_element_to_${prefix}`, finished))
            },
          )
          destination.let(
            element,
            invoke(
              `array_element_from_${prefix}`,
              ownedOperand({ name: boundValue, type: range.elementType }),
            ),
          )
          return element
        }
        const lower = bound(false, inner)
        if (!stored) {
          const unknown = fresh('range_input_unknown'),
            unknownElement = fresh('range_input_unknown_element')
          inner.let(unknown, invoke(`${rustValuePrefix(rustType(range.elementType))}_unknown`))
          inner.let(
            unknownElement,
            invoke(
              `array_element_from_${rustValuePrefix(rustType(range.elementType))}`,
              ownedOperand({ name: unknown, type: range.elementType }),
            ),
          )
          inner.assign(
            result,
            invoke(
              finishHelper,
              cloned(plan),
              ...metadata,
              cloned(lower),
              unknownElement,
              ...definition,
            ),
          )
        }
        const upperLines = block()
        const upper = bound(true, upperLines)
        const finished = invoke(
          finishHelper,
          cloned(plan),
          ...metadata,
          lower,
          upper,
          ...definition,
        )
        if (stored) {
          inner.append(upperLines)
          inner.assign(result, finished)
        } else
          inner.when(invoke('range_text_bound_continues', cloned(lower)), (continues) => {
            continues.append(upperLines)
            continues.assign(result, finished)
          })
        bindings.when(invoke('range_text_needs_bounds', cloned(plan)), inner)
        return { name: result, type }
      }
      return {
        name: bindValue(
          rangeTextInput(
            ownedOperand(operand),
            range,
            null,
            setting,
            stored || scope.storedArrayInput ? 'stored' : constant ? 'constant' : 'input',
            failureOnly(scope, operand.name),
          ),
        ),
        type,
      }
    }
    if (node.kind === 'text-to-range') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      return emitRangeInput(scope, operand, node.type, node.conversion, node.origin === 'stored')
    }
    const emitMultirangeInput = (
      scope: LoweringScope,
      operand: { name: string; type: string },
      type: string,
      conversion?: EvalExpression,
      stored = false,
      constant = false,
    ) => {
      const multirange = multirangeTypeProfile(type)
      const signature = stored
        ? builtinTypeIO('pg_catalog.int4multirange')?.input
        : multirange?.multirangeInput
      const rangeSignature = stored
        ? builtinTypeIO('pg_catalog.int4range')?.input
        : multirange?.input
      if (
        signature !== builtinTypeIO('pg_catalog.int4multirange')?.input ||
        rangeSignature !== builtinTypeIO('pg_catalog.int4range')?.input
      )
        throw new UnsupportedCheckRustExpression(
          'Multirange input requires its selected catalog implementations',
        )
      const metadata = signature ? builtinMetadata(signature) : null
      const rangeInput = rangeSignature ? builtinMetadata(rangeSignature) : null
      const inputTypes = 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4'
      if (
        !multirange ||
        metadata?.kind !== 'function' ||
        metadata.schema !== 'pg_catalog' ||
        metadata.name !== 'multirange_in' ||
        metadata.args.join(',') !== inputTypes ||
        metadata.result !== 'pg_catalog.anymultirange' ||
        !metadata.strict ||
        metadata.volatility !== 's' ||
        metadata.returnsSet ||
        rangeInput?.kind !== 'function' ||
        rangeInput.schema !== 'pg_catalog' ||
        rangeInput.name !== 'range_in' ||
        rangeInput.args.join(',') !== inputTypes ||
        rangeInput.result !== 'pg_catalog.anyrange' ||
        !rangeInput.strict ||
        rangeInput.volatility !== 's' ||
        rangeInput.returnsSet ||
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type)
      )
        throw new UnsupportedCheckRustExpression(
          'Multirange input requires its captured multirange/range profiles and catalog I/O identities',
        )
      if (multirange.captured) {
        if (
          !conversion ||
          (stored &&
            multirange.multirangeOutput !== builtinTypeIO('pg_catalog.int4multirange')?.output)
        )
          throw new UnsupportedCheckRustExpression(
            'Custom multirange input requires its captured member conversion and I/O identities',
          )
        const initial = bindValue(invoke('prepare_multirange_text', ownedOperand(operand)))
        const cursor = fresh('multirange_input_cursor')
        bindings.declare(cursor, 'MultirangeTextPayload', initial)
        const text = fresh('multirange_input_member')
        const body = block()
        body.let(text, invoke('multirange_text_member', borrow(cursor)))
        const member = emitScalar(
          withLocalInput(
            {
              ...scope,
              validity: null,
              domainInput: null,
              preparing: false,
              failureOnlyText: failureOnly(scope, operand.name) ? text : null,
            },
            {
              name: '__pgsid_multirange_text_member',
              type: 'pg_catalog.text',
              rustName: text,
              rustType: 'TextValue',
            },
          ),
          {
            kind: 'text-to-range',
            type: multirange.rangeType,
            operand: {
              kind: 'input',
              type: 'pg_catalog.text',
              name: '__pgsid_multirange_text_member',
            },
            conversion,
            ...(stored ? { origin: 'stored' } : {}),
          },
          body,
          used,
        )
        body.assign(cursor, invoke('append_multirange_text', cursor, ownedOperand(member)))
        bindings.loop(invoke('multirange_text_has_member', borrow(cursor)), body)
        const support = rangeProfileSupport(multirange)
        const profile = bindValue(
          invoke('make_range_support', rangeComparison(support.comparison), int(support.canonical)),
        )
        return {
          name: bindValue(
            invoke(
              stored ? 'finish_multirange_stored_text' : 'finish_multirange_text',
              cursor,
              str(multirange.multirange),
              str(multirange.identity),
              str(multirange.subtype),
              int(arrayElementFamily(multirange.elementType)!),
              profile,
            ),
          ),
          type,
        }
      }
      return {
        name: bindValue(
          rangeTextInput(
            ownedOperand(operand),
            multirange,
            multirange.multirange,
            setting,
            stored || scope.storedArrayInput ? 'stored' : constant ? 'constant' : 'input',
            failureOnly(scope, operand.name),
          ),
        ),
        type,
      }
    }
    if (node.kind === 'text-to-multirange') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      return emitMultirangeInput(
        scope,
        operand,
        node.type,
        node.conversion,
        node.origin === 'stored',
      )
    }
    if (node.kind === 'text-to-boolean') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      const input = io ? builtinMetadata(io) : null
      if (
        input?.kind !== 'function' ||
        input.args.join(',') !== 'pg_catalog.cstring' ||
        input.result !== node.type ||
        !input.strict ||
        input.volatility !== 'i' ||
        input.returnsSet ||
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type)
      )
        throw new UnsupportedCheckRustExpression('Boolean input requires a character value')
      return {
        name: bindValue(invoke('scalar_boolean_from_text', ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-enum') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const input = node.enum.inputFunction ? builtinMetadata(node.enum.inputFunction) : null
      if (
        input?.kind !== 'function' ||
        input.schema !== 'pg_catalog' ||
        input.name !== 'enum_in' ||
        input.args.join(',') !== 'pg_catalog.cstring,pg_catalog.oid' ||
        !input.strict ||
        input.returnsSet ||
        (!node.literal && !node.enum.inputSources?.includes(operand.type)) ||
        enumType(node.enum) !== node.type ||
        node.enum.values.length > 2147483647 ||
        node.enum.values.some((label) => label.includes('\0')) ||
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type)
      )
        throw new UnsupportedCheckRustExpression(
          'Enum input requires captured labels and a character input',
        )
      return {
        name: bindValue(
          invoke(
            'scalar_enum_from_text',
            ownedOperand(operand),
            str(node.enum.values.join('\0')),
            int(node.enum.values.length),
            str(formatSqlTypeBe(node.type)),
          ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-integer') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      const input = io ? builtinMetadata(io) : null
      const output = builtinTypeIO(operand.type)?.output
      const source = output ? builtinMetadata(output) : null
      if (
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type) ||
        input?.kind !== 'function' ||
        input.args.join(',') !== 'pg_catalog.cstring' ||
        input.result !== node.type ||
        !input.strict ||
        input.volatility !== 'i' ||
        source?.kind !== 'function' ||
        source.args.length !== 1 ||
        source.args[0] !== operand.type ||
        source.result !== 'pg_catalog.cstring' ||
        !source.strict ||
        source.volatility !== 'i'
      )
        throw new UnsupportedCheckRustExpression(
          'Integer input requires its catalog I/O identities',
        )
      const bits = node.type === 'pg_catalog.int2' ? 16 : node.type === 'pg_catalog.int4' ? 32 : 64
      const parsed = {
        name: bindValue(invoke('scalar_integer_from_text', ownedOperand(operand), int(bits))),
        type: 'pg_catalog.int8',
      }
      if (node.type === 'pg_catalog.int8') return parsed
      const cast = builtinCast('pg_catalog.int8', node.type)
      if (cast?.method !== 'f' || !cast.implementation)
        throw new UnsupportedCheckRustExpression(
          'Integer input requires a catalog width conversion',
        )
      return emitCall(scope, { kind: 'cast', signature: cast.implementation, type: node.type }, [
        parsed,
      ])
    }
    if (node.kind === 'text-to-numeric') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      const io = builtinTypeIO(node.type)?.input
      const input = io ? builtinMetadata(io) : null
      const output = builtinTypeIO(operand.type)?.output
      const source = output ? builtinMetadata(output) : null
      if (
        ![
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(operand.type) ||
        input?.kind !== 'function' ||
        input.args.join(',') !== 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4' ||
        input.result !== node.type ||
        !input.strict ||
        input.volatility !== 'i' ||
        source?.kind !== 'function' ||
        source.args.length !== 1 ||
        source.args[0] !== operand.type ||
        source.result !== 'pg_catalog.cstring' ||
        !source.strict ||
        source.volatility !== 'i'
      )
        throw new UnsupportedCheckRustExpression(
          'Numeric input requires its catalog I/O identities',
        )
      return {
        name: bindValue(invoke('scalar_numeric_from_text', ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-float') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog.text')
        throw new UnsupportedCheckRustExpression('A floating-point input cast requires text')
      const io = builtinTypeIO(node.type)?.input
      if (!io || builtinMetadata(io).args[0] !== 'pg_catalog.cstring')
        throw new UnsupportedCheckRustExpression(
          'A floating-point input cast needs its catalog I/O identity',
        )
      const prefix = node.type === 'pg_catalog.float4' ? 'float4' : 'float8'
      return {
        name: bindValue(invoke(`${prefix}_from_text`, ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-bit') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog.text')
        throw new UnsupportedCheckRustExpression('A bit input cast requires text')
      return {
        name: bindValue(
          node.inputModifier === undefined
            ? invoke('bit_from_text', ownedOperand(operand))
            : invoke(
                'bit_from_text_modifier',
                ownedOperand(operand),
                int(node.inputModifier),
                bool(node.type === 'pg_catalog.varbit'),
                setting('server_utf8'),
              ),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'interval-literal') {
      const type = node.type
      const conversion = builtinCast(type, type)
      if (conversion?.method !== 'f' || !conversion.implementation)
        throw new UnsupportedCheckRustExpression('Interval precision needs its catalog identity')
      const metadata = builtinMetadata(conversion.implementation)
      if (
        metadata.kind !== 'function' ||
        metadata.result !== type ||
        metadata.args[0] !== type ||
        metadata.args[1] !== 'pg_catalog.int4' ||
        metadata.args.length !== 2
      )
        throw new UnsupportedCheckRustExpression('Invalid interval precision identity')
      callables.add(metadata.rustName)
      const text = bindValue(invoke('make_text_value', str(node.value)))
      const fields = bindValue(invoke('make_int4_value', int(Math.floor(node.modifier / 65536))))
      const parsed = bindValue(invoke('interval_from_text_fields', text, fields))
      const modifier = bindValue(invoke('make_int4_value', int(node.modifier)))
      return { name: bindValue(invoke(metadata.rustName, parsed, modifier)), type }
    }
    if (node.kind === 'clock-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog."time"' && operand.type !== 'pg_catalog.timetz')
        throw new UnsupportedCheckRustExpression('Clock output requires time or timetz')
      const helper =
        operand.type === 'pg_catalog."time"' ? 'clock_time_to_text' : 'clock_timetz_to_text'
      return { name: bindValue(invoke(helper, operand.name)), type: node.type }
    }
    if (node.kind === 'uuid-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog.uuid')
        throw new UnsupportedCheckRustExpression('A UUID output cast requires a UUID value')
      return { name: bindValue(invoke('uuid_to_text', operand.name)), type: node.type }
    }
    if (node.kind === 'mac-to-text') {
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (operand.type !== 'pg_catalog.macaddr' && operand.type !== 'pg_catalog.macaddr8')
        throw new UnsupportedCheckRustExpression('A MAC output cast requires a MAC value')
      const helper = operand.type === 'pg_catalog.macaddr' ? 'macaddr_to_text' : 'macaddr8_to_text'
      return { name: bindValue(invoke(helper, operand.name)), type: node.type }
    }
    if (
      node.kind === 'text-to-interval' ||
      node.kind === 'text-to-clock' ||
      node.kind === 'text-to-date' ||
      node.kind === 'text-to-timestamp' ||
      node.kind === 'text-to-timestamptz' ||
      node.kind === 'text-to-network' ||
      node.kind === 'text-to-mac' ||
      node.kind === 'text-to-uuid' ||
      node.kind === 'text-to-bytea'
    ) {
      let intervalOutput = node.operand
      while (
        intervalOutput.kind === 'call' &&
        intervalOutput.call.kind === 'cast' &&
        intervalOutput.call.signature === null &&
        intervalOutput.call.type === 'pg_catalog.text' &&
        intervalOutput.operands.length === 1 &&
        scalarType(intervalOutput.operands[0]!) === 'pg_catalog.text'
      )
        intervalOutput = intervalOutput.operands[0]!
      if (
        node.kind === 'text-to-interval' &&
        intervalOutput.kind === 'io-to-text' &&
        intervalOutput.operand.kind === 'text-to-interval' &&
        intervalOutput.output === builtinTypeIO('pg_catalog."interval"')?.output
      ) {
        const original = intervalOutput.operand,
          operand = emitScalar(scope, original.operand, bindings, used)
        if (operand.type !== 'pg_catalog.text')
          throw new UnsupportedCheckRustExpression('An interval round trip requires text')
        const firstFields = bindValue(
            invoke(
              'make_int4_value',
              int(Math.floor((original.inputModifier ?? 32767 * 65536 + 65535) / 65536)),
            ),
          ),
          lastFields = bindValue(
            invoke(
              'make_int4_value',
              int(Math.floor((node.inputModifier ?? 32767 * 65536 + 65535) / 65536)),
            ),
          )
        return {
          name: bindValue(
            invoke(
              'interval_text_roundtrip_context',
              ownedOperand(operand),
              firstFields,
              lastFields,
              scope.storedArrayInput ? int(0) : setting('interval_style'),
            ),
          ),
          type: node.type,
        }
      }
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (
        operand.type !== 'pg_catalog.text' &&
        !(node.kind === 'text-to-bytea' && operand.type === 'pg_catalog.bpchar')
      )
        throw new UnsupportedCheckRustExpression('A SQL text cast requires text')
      if (node.kind === 'text-to-interval') {
        const fields = bindValue(
          invoke(
            'make_int4_value',
            int(Math.floor((node.inputModifier ?? 32767 * 65536 + 65535) / 65536)),
          ),
        )
        return {
          name: bindValue(
            invoke(
              'interval_from_text_fields_context',
              ownedOperand(operand),
              fields,
              scope.storedArrayInput ? int(0) : setting('interval_style'),
            ),
          ),
          type: node.type,
        }
      }
      if (
        node.kind === 'text-to-date' ||
        node.kind === 'text-to-timestamp' ||
        node.kind === 'text-to-timestamptz' ||
        node.kind === 'text-to-clock'
      )
        return {
          name: bindValue(
            calendarTextInput(
              node.type,
              ownedOperand(operand),
              setting,
              scope.storedArrayInput,
              failureOnly(scope, operand.name),
            ),
          ),
          type: node.type,
        }
      const helper =
        node.kind === 'text-to-bytea'
          ? 'bytea_from_text'
          : node.kind === 'text-to-uuid'
            ? 'uuid_from_text'
            : node.kind === 'text-to-mac'
              ? node.type === 'pg_catalog.macaddr'
                ? 'macaddr_from_text'
                : 'macaddr8_from_text'
              : node.type === 'pg_catalog.cidr'
                ? 'cidr_from_text'
                : 'network_from_text'
      return {
        name: bindValue(invoke(helper, ownedOperand(operand))),
        type: node.type,
      }
    }
    if (node.kind === 'certain') {
      const value = node.expression
      // A constant read from text: the text bound first, then its input function applied.
      const fromText = (text: string, helper: string): string =>
        bindValue(invoke(helper, bindValue(invoke('make_text_value', str(text)))))
      const identifierFromText = (text: string, type: string): string => {
        const input = bindValue(invoke('make_text_value', str(text)))
        const reading = identifierReading(type, { stored: scope.storedArrayInput, text })
        return bindValue(
          isOidAliasType(type)
            ? oidAliasFromText(input, type, reading)
            : invoke(`${rustValuePrefix(rustType(type))}_from_text`, input, reading),
        )
      }
      if (value.kind === 'snapshot-storage') {
        if (!validSnapshotConstantStorage(value))
          throw new UnsupportedCheckRustExpression('Invalid captured snapshot payload')
        const bits = (word: string) => int(BigInt.asIntN(64, BigInt(word)), 'i64')
        let result = bindValue(invoke('start_stored_snapshot', bits(value.xmin), bits(value.xmax)))
        for (const word of value.xip)
          result = bindValue(invoke('append_stored_snapshot', result, bits(word)))
        return { type: value.type, name: result }
      }
      if (value.kind === 'system-storage') {
        if (!validSystemConstantStorage(value))
          throw new UnsupportedCheckRustExpression('Invalid captured system payload')
        const wide = value.type === 'pg_catalog.xid8' || value.type === 'pg_catalog.pg_lsn',
          word = wide ? BigInt.asIntN(64, BigInt(value.value)) : value.value,
          prefix = value.type.slice('pg_catalog.'.length)
        return {
          type: value.type,
          name: bindValue(invoke(`make_${prefix}_${wide ? 'bits' : 'value'}`, int(word, 'i64'))),
        }
      }
      if (value.kind === 'geometry-storage') {
        if (!validGeometryConstantStorage(value))
          throw new UnsupportedCheckRustExpression('Invalid captured geometry payload')
        const bits = (word: string) => int(BigInt.asIntN(64, BigInt('0x' + word)), 'i64'),
          words = value.words.map(bits),
          type = value.type,
          prefix = type.slice('pg_catalog.'.length)
        if (type === 'pg_catalog.path' || type === 'pg_catalog.polygon') {
          let result: string
          // The validator requires `closed` for a path.
          if (type === 'pg_catalog.path')
            result = bindValue(invoke('start_stored_path', bool(value.closed!)))
          else {
            const bounds = bindValue(invoke('make_box_bits', ...value.bounds!.map(bits)))
            result = bindValue(invoke('start_stored_polygon', bounds))
          }
          for (let i = 0; i < words.length; i += 2) {
            const point = bindValue(invoke('make_point_bits', words[i]!, words[i + 1]!))
            result = bindValue(invoke(`append_stored_${prefix}_point`, result, point))
          }
          return { type, name: result }
        }
        return {
          type,
          name: bindValue(
            invoke(`make_${type === 'pg_catalog.line' ? 'stored_line' : prefix}_bits`, ...words),
          ),
        }
      }
      if (value.kind === 'temporal-storage') {
        if (!validTemporalConstantStorage(value))
          throw new UnsupportedCheckRustExpression('Invalid captured temporal payload')
        const int4 = (field: number | string) =>
          String(field) === '-2147483648' ? int4Minimum() : int(field)
        if (value.type === 'pg_catalog.date')
          return {
            name: bindValue(invoke('make_stored_date_value', int4(value.value))),
            type: value.type,
          }
        if (value.type === 'pg_catalog.timetz')
          return {
            name: bindValue(invoke('make_timetz_value', int(value.value, 'i64'), int4(value.zone))),
            type: value.type,
          }
        if (value.type === 'pg_catalog."interval"')
          return {
            name: bindValue(
              invoke(
                'make_interval_value',
                int4(value.months),
                int4(value.days),
                int(value.value, 'i64'),
              ),
            ),
            type: value.type,
          }
        const prefix =
          value.type === 'pg_catalog."time"'
            ? 'time'
            : value.type === 'pg_catalog."timestamp"'
              ? 'stored_timestamp'
              : 'stored_timestamptz'
        return {
          name: bindValue(invoke(`make_${prefix}_value`, int(value.value, 'i64'))),
          type: value.type,
        }
      }
      if (value.kind === 'xml') {
        if (value.value === null) return { name: bindValue(invoke('xml_null')), type: value.type }
        if (value.storage !== undefined)
          return {
            name: bindValue(invoke('make_xml_value', str(value.storage))),
            type: value.type,
          }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return {
          name: bindValue(
            value.origin === 'stored'
              ? invoke('xml_from_rendered_text', text)
              : invoke(
                  'xml_from_text_context',
                  text,
                  setting('xml_option'),
                  setting('server_utf8'),
                ),
          ),
          type: value.type,
        }
      }
      if (value.kind === 'multirange') {
        if (value.value === null)
          return { name: bindValue(invoke('multirange_null')), type: value.type }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return emitMultirangeInput(
          scope,
          { name: text, type: 'pg_catalog.text' },
          value.type,
          undefined,
          false,
          true,
        )
      }
      if (value.kind === 'range') {
        if (value.value === null) return { name: bindValue(invoke('range_null')), type: value.type }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return emitRangeInput(
          scope,
          { name: text, type: 'pg_catalog.text' },
          value.type,
          undefined,
          false,
          true,
        )
      }
      if (
        value.kind === 'temporal' &&
        (value.type === 'pg_catalog."time"' ||
          value.type === 'pg_catalog.timetz' ||
          value.type === 'pg_catalog."interval"' ||
          value.type === 'pg_catalog.date' ||
          value.type === 'pg_catalog."timestamp"' ||
          value.type === 'pg_catalog.timestamptz')
      ) {
        const prefix =
          value.type === 'pg_catalog."time"'
            ? 'time'
            : value.type === 'pg_catalog.timetz'
              ? 'timetz'
              : value.type === 'pg_catalog."interval"'
                ? 'interval'
                : value.type === 'pg_catalog.date'
                  ? 'date'
                  : value.type === 'pg_catalog."timestamp"'
                    ? 'timestamp'
                    : 'timestamptz'
        if (value.value === null)
          return { name: bindValue(invoke(`${prefix}_null`)), type: value.type }
        if (prefix === 'interval')
          return { name: fromText(value.value, 'interval_from_text'), type: value.type }
        // A literal is the text the catalog prints of a constant: it is read with the zone tables,
        // the session's zone and its date order only where the reading without them is undecided.
        if (temporalLiteralNeedsZones(prefix, value.value)) {
          const text = bindValue(invoke('make_text_value', str(value.value))),
            dateOrder = scope.storedArrayInput ? int(0) : setting('date_order'),
            zone = scope.storedArrayInput ? str('') : setting('time_zone')
          const read =
            prefix === 'time' || prefix === 'timetz'
              ? invoke(`${prefix}_from_constant_text_zone`, text, zone)
              : invoke(`${prefix}_from_constant_text_zone`, text, dateOrder, zone)
          return { name: bindValue(read), type: value.type }
        }
        return { name: fromText(value.value, `${prefix}_from_constant_text`), type: value.type }
      }
      if (value.kind === 'enum') {
        if (value.enum && value.type !== enumType(value.enum))
          throw new UnsupportedCheckRustExpression('Rust CHECK enum literal identity mismatch')
        if (value.value === null) return { name: bindValue(invoke('enum_null')), type: value.type }
        const order = value.enum.values.indexOf(value.value)
        if (order < 0 || order > 2147483647)
          throw new UnsupportedCheckRustExpression(
            `Unsupported Rust CHECK enum label: ${value.value}`,
          )
        return { name: bindValue(invoke('make_enum_value', int(order))), type: value.type }
      }
      if (value.kind === 'boolean')
        return {
          name: bindValue(
            value.value === null
              ? invoke('bool_null')
              : invoke('make_bool_value', bool(value.value)),
          ),
          type: value.type,
        }
      if (value.kind === 'line') {
        if (value.value === null) return { name: bindValue(invoke('line_null')), type: value.type }
        return { name: fromText(value.value, 'line_from_text'), type: value.type }
      }
      if (value.kind === 'lseg') {
        if (value.value === null) return { name: bindValue(invoke('lseg_null')), type: value.type }
        return { name: fromText(value.value, 'lseg_from_text'), type: value.type }
      }
      if (value.kind === 'tsquery') {
        if (value.value === null)
          return { name: bindValue(invoke('tsquery_null')), type: value.type }
        if (value.stored && value.storage) {
          const storage = value.storage
          if (!validTsqueryConstantStorage(storage))
            throw new UnsupportedCheckRustExpression('Invalid stored tsquery tree metadata')
          let payload = bindValue(invoke('make_tsquery_payload', int(storage.nativeBytes)))
          for (const node of storage.nodes)
            payload = bindValue(
              invoke(
                'tsquery_append_node',
                payload,
                int(node.kind),
                str(node.text),
                int(node.weight),
                bool(node.prefix),
                int(node.distance),
                int(node.left),
                int(node.right),
              ),
            )
          return { name: bindValue(invoke('make_tsquery_value', payload)), type: value.type }
        }
        if (value.stored)
          throw new UnsupportedCheckRustExpression(
            'Stored tsquery constants require captured query trees',
          )
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return {
          name: bindValue(invoke('tsquery_from_text_context', text, setting('server_utf8'))),
          type: value.type,
        }
      }
      if (value.kind === 'tsvector') {
        if (value.value === null)
          return { name: bindValue(invoke('tsvector_null')), type: value.type }
        if (value.stored && value.storage?.lexemes !== undefined) {
          const storage = value.storage
          if (!validStoredTsvectorValue(storage))
            throw new UnsupportedCheckRustExpression('Invalid stored tsvector value')
          let payload = bindValue(invoke('make_stored_tsvector_payload', int(storage.nativeBytes)))
          for (const lexeme of storage.lexemes) {
            let word = bindValue(invoke('make_stored_tsvector_lexeme', str(lexeme.text)))
            for (const position of lexeme.positions)
              word = bindValue(
                invoke(
                  'tsvector_append_stored_position',
                  word,
                  int(position.position),
                  int(position.weight),
                ),
              )
            payload = bindValue(invoke('tsvector_append_stored_lexeme', payload, word))
          }
          return { type: value.type, name: bindValue(invoke('make_tsvector_value', payload)) }
        }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        const storage = value.stored ? value.storage : undefined
        if (
          storage &&
          (!Number.isInteger(storage.nativeBytes) ||
            storage.nativeBytes < 8 ||
            storage.nativeBytes > 1073741823 ||
            !Number.isInteger(storage.lexemeCount) ||
            storage.lexemeCount < 0 ||
            storage.lexemeCount > 1048575)
        )
          throw new UnsupportedCheckRustExpression('Invalid stored tsvector size metadata')
        const utf8 = setting('server_utf8')
        return {
          name: bindValue(
            storage
              ? invoke(
                  'tsvector_from_stored_text_native_context',
                  text,
                  utf8,
                  int(storage.nativeBytes),
                  int(storage.lexemeCount),
                )
              : invoke(
                  value.stored ? 'tsvector_from_stored_text_context' : 'tsvector_from_text_context',
                  text,
                  utf8,
                ),
          ),
          type: value.type,
        }
      }
      if (value.kind === 'aclitem') {
        if (value.storage !== undefined) {
          const storage = value.storage
          if (!validAclitemConstantKnowledge(storage))
            throw new UnsupportedCheckRustExpression('Invalid stored ACL knowledge')
          return {
            type: value.type,
            name: bindValue(
              invoke(
                'make_aclitem_catalog_value',
                int(storage.privileges, 'i64'),
                int(storage.grantOptions, 'i64'),
                bool(storage.publicGrantee),
                bool(storage.invalidGrantor),
              ),
            ),
          }
        }
        if (value.value === null)
          return { name: bindValue(invoke('aclitem_null')), type: value.type }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return {
          name: bindValue(
            invoke(
              'aclitem_from_text_context',
              text,
              setting('identifier_limit'),
              setting('server_utf8'),
            ),
          ),
          type: value.type,
        }
      }
      if (value.kind === 'money') {
        if (value.value === null) return { name: bindValue(invoke('money_null')), type: value.type }
        if (value.units !== undefined)
          return {
            name: bindValue(invoke('make_money_value', int(value.units, 'i64'))),
            type: value.type,
          }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return {
          name: bindValue(invoke('money_from_text_context', text, setting('money_locale_c'))),
          type: value.type,
        }
      }
      if (value.kind === 'xid') {
        if (value.value === null) return { name: bindValue(invoke('xid_null')), type: value.type }
        return { name: identifierFromText(value.value, value.type), type: value.type }
      }
      if (value.kind === 'cid') {
        if (value.value === null) return { name: bindValue(invoke('cid_null')), type: value.type }
        return { name: identifierFromText(value.value, value.type), type: value.type }
      }
      if (value.kind === 'pg_lsn') {
        if (value.value === null)
          return { name: bindValue(invoke('pg_lsn_null')), type: value.type }
        return { name: fromText(value.value, 'pg_lsn_from_text'), type: value.type }
      }
      if (value.kind === 'name') {
        if (value.value === null) return { name: bindValue(invoke('text_null')), type: value.type }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        if (value.stored) return { name: text, type: value.type }
        return {
          name: bindValue(
            invoke(
              'name_from_text_context',
              text,
              setting('identifier_limit'),
              setting('server_utf8'),
            ),
          ),
          type: value.type,
        }
      }
      if (value.kind === 'internal-char') {
        if (value.byte !== undefined) {
          if (!Number.isInteger(value.byte) || value.byte < 0 || value.byte > 255)
            throw new UnsupportedCheckRustExpression('Invalid stored PostgreSQL char byte')
          return {
            name: bindValue(invoke('make_internal_char_value', int(value.byte))),
            type: value.type,
          }
        }
        if (value.value === null)
          return { name: bindValue(invoke('internal_char_null')), type: value.type }
        return {
          name: bindValue(
            invoke(
              'internal_char_from_text_context',
              bindValue(invoke('make_text_value', str(value.value))),
              setting('server_utf8'),
            ),
          ),
          type: value.type,
        }
      }
      if (value.kind === 'tid') {
        if (value.value === null) return { name: bindValue(invoke('tid_null')), type: value.type }
        return { name: identifierFromText(value.value, value.type), type: value.type }
      }
      if (value.kind === 'xid8') {
        if (value.value === null) return { name: bindValue(invoke('xid8_null')), type: value.type }
        return { name: identifierFromText(value.value, value.type), type: value.type }
      }
      if (value.kind === 'snapshot') {
        if (value.value === null)
          return { name: bindValue(invoke('snapshot_null')), type: value.type }
        return { name: fromText(value.value, 'snapshot_from_text'), type: value.type }
      }
      if (value.kind === 'array' && value.elements === null)
        return { name: bindValue(invoke('array_null')), type: value.type }
      if (value.kind === 'jsonpath') {
        if (value.value === null)
          return { name: bindValue(invoke('jsonpath_null')), type: value.type }
        if (value.storage !== undefined) {
          if (!validJsonpathConstantStorage(value.storage))
            throw new UnsupportedCheckRustExpression('Invalid stored JSONPath graph')
          let payload = bindValue(
            invoke(
              'make_stored_jsonpath_payload',
              bool(value.storage.lax),
              int(value.storage.root),
            ),
          )
          for (const node of value.storage.nodes.slice(1))
            payload = bindValue(
              invoke(
                'append_stored_jsonpath_node',
                payload,
                int(node.kind),
                int(node.next),
                int(node.left),
                int(node.right),
                str(node.text),
                int(node.first),
                int(node.last),
                int(node.flags),
              ),
            )
          return {
            name: bindValue(invoke('make_stored_jsonpath_value', payload)),
            type: value.type,
          }
        }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        if (value.origin === 'stored')
          return { name: bindValue(invoke('jsonpath_from_stored_text', text)), type: value.type }
        requiresRegex = true
        return {
          name: bindValue(invoke('jsonpath_from_text', text, setting('server_utf8'))),
          type: value.type,
        }
      }
      if (value.kind === 'jsonb') {
        if (value.value === null) return { name: bindValue(invoke('jsonb_null')), type: value.type }
        const text = bindValue(invoke('make_text_value', str(value.value)))
        return {
          name: bindValue(invoke('jsonb_from_text_context', text, setting('server_utf8'))),
          type: value.type,
        }
      }
      if (value.kind === 'json') {
        if (value.value === null) return { name: bindValue(invoke('json_null')), type: value.type }
        return { name: fromText(value.value, 'json_from_text'), type: value.type }
      }
      if (value.kind === 'oid') {
        if (value.stored) {
          if (!isOidAliasType(value.type) || value.value !== '0')
            throw new UnsupportedCheckRustExpression('Invalid stored OID alias sentinel')
          return { type: value.type, name: bindValue(invoke('make_oid_value', int(0, 'i64'))) }
        }
        if (value.value === null) return { name: bindValue(invoke('oid_null')), type: value.type }
        return { name: identifierFromText(value.value, value.type), type: value.type }
      }
      if (value.kind === 'polygon') {
        if (value.value === null)
          return { name: bindValue(invoke('polygon_null')), type: value.type }
        return { name: fromText(value.value, 'polygon_from_text'), type: value.type }
      }
      if (value.kind === 'path') {
        if (value.value === null) return { name: bindValue(invoke('path_null')), type: value.type }
        return { name: fromText(value.value, 'path_from_text'), type: value.type }
      }
      if (value.kind === 'circle') {
        if (value.value === null)
          return { name: bindValue(invoke('circle_null')), type: value.type }
        return { name: fromText(value.value, 'circle_from_text'), type: value.type }
      }
      if (value.kind === 'box') {
        if (value.value === null) return { name: bindValue(invoke('box_null')), type: value.type }
        return { name: fromText(value.value, 'box_from_text'), type: value.type }
      }
      if (value.kind === 'point') {
        if (value.value === null) return { name: bindValue(invoke('point_null')), type: value.type }
        return { name: fromText(value.value, 'point_from_text'), type: value.type }
      }
      if (value.kind === 'uuid') {
        if (value.value === null) return { name: bindValue(invoke('uuid_null')), type: value.type }
        return { name: fromText(value.value, 'uuid_from_text'), type: value.type }
      }
      if (value.kind === 'mac') {
        const prefix = value.type === 'pg_catalog.macaddr' ? 'macaddr' : 'macaddr8'
        if (value.value === null)
          return { name: bindValue(invoke(`${prefix}_null`)), type: value.type }
        return { name: fromText(value.value, `${prefix}_from_text`), type: value.type }
      }
      if (value.kind === 'network')
        return {
          name: bindValue(
            value.value === null
              ? invoke('network_null')
              : invoke(
                  value.type === 'pg_catalog.cidr' ? 'make_cidr_value' : 'make_network_value',
                  str(value.value),
                ),
          ),
          type: value.type,
        }
      if (value.kind === 'float') {
        const single = value.type === 'pg_catalog.float4'
        const prefix = single ? 'float4' : 'float8'
        if (value.bits === null)
          return { name: bindValue(invoke(`${prefix}_null`)), type: value.type }
        if (!(single ? /^[0-9a-f]{8}$/u : /^[0-9a-f]{16}$/u).test(value.bits))
          throw new UnsupportedCheckRustExpression('Invalid floating-point literal bits')
        const bits = BigInt.asIntN(single ? 32 : 64, BigInt('0x' + value.bits))
        const literal = single
          ? bits === -2147483648n
            ? int4Minimum()
            : int(bits)
          : int(bits, 'i64')
        return {
          name: bindValue(
            invoke(`make_${prefix}_${value.exact ? 'bits' : 'literal_bits'}`, literal),
          ),
          type: value.type,
        }
      }
      // A decimal constant is read as numeric_in reads its text, which fails past numeric's range.
      if (value.kind === 'decimal')
        return {
          name: bindValue(
            value.value === null
              ? invoke('numeric_null')
              : invoke(
                  'scalar_numeric_from_text',
                  bindValue(invoke('make_text_value', str(value.value))),
                ),
          ),
          type: value.type,
        }
      if (value.kind === 'bit')
        return {
          name: bindValue(
            value.value === null
              ? invoke('bit_null')
              : invoke('bit_from_literal', str(value.value)),
          ),
          type: value.type,
        }
      if (value.kind === 'bytea')
        return {
          name: bindValue(
            value.value === null
              ? invoke('bytea_null')
              : invoke('make_bytea_value', str(value.value)),
          ),
          type: value.type,
        }
      if (value.kind === 'refcursor')
        return {
          name: bindValue(
            value.value === null
              ? invoke('text_null')
              : invoke('make_refcursor_text_value', str(value.value)),
          ),
          type: value.type,
        }
      if (value.kind === 'text')
        return {
          name: bindValue(
            value.value === null
              ? invoke('text_null')
              : invoke('make_text_value', str(value.value)),
          ),
          type: value.type,
        }
      if (value.kind === 'integer' && value.type === 'pg_catalog.int8') {
        if (value.value === null) return { name: bindValue(invoke('int8_null')), type: value.type }
        if (!/^-?(?:0|[1-9][0-9]*)$/u.test(value.value))
          throw new UnsupportedCheckRustExpression(
            `Unsupported Rust CHECK int8 literal: ${value.value}`,
          )
        const integer = BigInt(value.value)
        if (integer < -9223372036854775808n || integer > 9223372036854775807n)
          throw new UnsupportedCheckRustExpression(
            `Unsupported Rust CHECK int8 literal: ${value.value}`,
          )
        return {
          name: bindValue(invoke('make_int8_value', int(integer, 'i64'))),
          type: value.type,
        }
      }
      if (
        value.kind === 'integer' &&
        (value.type === 'pg_catalog.int2' || value.type === 'pg_catalog.int4')
      ) {
        const prefix = value.type === 'pg_catalog.int2' ? 'int2' : 'int4'
        const limit = value.type === 'pg_catalog.int2' ? 32767n : 2147483647n
        if (value.value === null)
          return { name: bindValue(invoke(`${prefix}_null`)), type: value.type }
        if (!/^-?(?:0|[1-9][0-9]*)$/u.test(value.value))
          throw new UnsupportedCheckRustExpression(
            `Unsupported Rust CHECK ${prefix} literal: ${value.value}`,
          )
        const integer = BigInt(value.value)
        if (integer < -limit - 1n || integer > limit)
          throw new UnsupportedCheckRustExpression(
            `Unsupported Rust CHECK ${prefix} literal: ${value.value}`,
          )
        const literal = integer === -2147483648n ? int4Minimum() : int(integer)
        return { name: bindValue(invoke(`make_${prefix}_value`, literal)), type: value.type }
      }
      throw new UnsupportedCheckRustExpression(`Unsupported Rust CHECK constant: ${value.kind}`)
    }
    if (node.kind === 'input-null-test') {
      const item = input(scope, node.name, node.type, true, node.enum)
      used.add(item.name)
      return {
        name: node.negated ? bindValue(invoke('bool_not_value', item.rustName)) : item.rustName,
        type: node.type,
      }
    }
    if (node.kind === 'composite-coerce') {
      const profile = compositeProfile(node.type)
      if (!profile) throw new UnsupportedCheckRustExpression('Missing ancestor record profile')
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (node.mapping === null)
        return {
          name: bindValue(invoke('invalid_composite_row_coercion', ownedOperand(operand))),
          type: node.type,
        }
      let value = bindValue(
        invoke('prepare_composite_row_coercion', ownedOperand(operand), str(profile.identity)),
      )
      for (const index of node.mapping) {
        const position = bindValue(invoke('make_int4_value', int(index))),
          cell = bindValue(invoke('composite_field_at', ownedOperand(operand), position))
        value = bindValue(invoke('append_composite_field', value, cell))
      }
      return { name: value, type: node.type }
    }
    if (node.kind === 'composite-field') {
      if (
        node.operand.kind === 'composite-constructor' &&
        node.operand.projectable[node.index] === null
      )
        throw new UnsupportedCheckRustExpression(
          'Composite projection requires captured field-expression collation identity',
        )
      if (node.operand.kind === 'composite-constructor' && node.operand.projectable[node.index]) {
        let selected: { name: string; type: string } | undefined
        const fieldsScope = { ...scope, validity: null }
        for (const index of node.operand.physical?.discarded ?? [])
          prepareCompositeOperand(fieldsScope, node.operand.physical!.operands[index]!)
        for (const [index, operand] of node.operand.operands.entries()) {
          if (index === node.index)
            selected = emitPreparedOperand(fieldsScope, operand, bindings, used)
          else prepareCompositeOperand(fieldsScope, operand)
        }
        if (!selected)
          throw new UnsupportedCheckRustExpression('Missing composite constructor field')
        return selected
      }
      const value = emitScalar(scope, node.operand, bindings, used)
      const index = bindValue(invoke('make_int4_value', int(node.index)))
      const cell = bindValue(invoke('composite_field_at', ownedOperand(value), index))
      return {
        name: bindValue(invoke(`array_element_to_${rustValuePrefix(rustType(node.type))}`, cell)),
        type: node.type,
      }
    }
    if (node.kind === 'text-to-composite') {
      if (node.anonymous) {
        const operand = emitScalar(scope, node.operand, bindings, used)
        return {
          name: bindValue(invoke('record_anonymous_input', ownedOperand(operand))),
          type: node.type,
        }
      }
      const profile = compositeProfile(node.type)
      const definition = profile?.graph.definitions.find((n) => n.identity === profile.identity)
      const stored = node.origin === 'stored'
      const selected = stored ? definition?.output : definition?.input
      const io = selected ? builtinCallable(selected) : null
      if (
        !profile ||
        !definition ||
        io?.kind !== 'function' ||
        io.schema !== 'pg_catalog' ||
        io.name !== (stored ? 'record_out' : 'record_in') ||
        !io.strict ||
        io.returnsSet ||
        io.volatility !== 's' ||
        io.args.join(',') !==
          (stored ? 'pg_catalog.record' : 'pg_catalog.cstring,pg_catalog.oid,pg_catalog.int4') ||
        io.result !== (stored ? 'pg_catalog.cstring' : 'pg_catalog.record') ||
        definition.fields.length !== node.conversions.length
      )
        throw new UnsupportedCheckRustExpression(
          'Composite input requires captured record and field I/O identities',
        )
      const operand = emitScalar(scope, node.operand, bindings, used)
      const populateScope =
        node.origin !== 'stored' && scope.jsonPopulateInput?.text === operand.name
          ? scope.jsonPopulateInput
          : null
      if (populateScope) {
        const value = fresh('json_populate_record'),
          nested = block(),
          fallback = block()
        const bindNested = (source: Value): string => nested.bind('json_populate_nested', source)
        const base = populateScope.base ?? bindNested(invoke('composite_null'))
        const initial = bindNested(
          invoke(
            'prepare_json_populate',
            cloned(base),
            cloned(populateScope.input),
            str(profile.identity),
            int(definition.fields.length),
            setting('server_utf8'),
          ),
        )
        const state = renderJsonPopulateFields(
          scope,
          initial,
          profile,
          node,
          nested,
          used,
          failureOnly(scope, operand.name),
        )
        if (scope.jsonPopulateHardError) {
          const hard = bindNested(invoke('json_populate_nested_hard', borrow(state)))
          nested.assign(
            scope.jsonPopulateHardError,
            invoke('json_populate_hard_error', scope.jsonPopulateHardError, hard),
          )
        }
        const populated = bindNested(invoke('finish_json_populate', state))
        const name = '__pgsid_json_record_text'
        const converted = emitScalar(
          withLocalInput(
            { ...scope, jsonPopulateInput: null },
            { name, type: 'pg_catalog.text', rustName: operand.name, rustType: 'TextValue' },
          ),
          { ...node, operand: { kind: 'input', type: 'pg_catalog.text', name } },
          fallback,
          used,
        )
        bindings.declare(value, 'CompositeValue', invoke('composite_unknown'))
        bindings.when(
          invoke('json_populate_record_object', cloned(populateScope.input)),
          (object) => {
            object.append(nested)
            object.assign(value, populated)
          },
          (other) => {
            other.append(fallback)
            other.assign(value, ownedOperand(converted))
          },
        )
        return { name: value, type: node.type }
      }
      let plan = bindValue(
        invoke('prepare_composite_text', ownedOperand(operand), int(definition.fields.length)),
      )
      for (const [index, conversion] of node.conversions.entries()) {
        const fieldType = compositeFieldType(profile, definition.fields[index]!.type)
        const declared = profile.graph.definitions.find(
          (n) => n.identity === definition.fields[index]!.type,
        )
        const physical = compositePhysicalType(profile, definition.fields[index]!.type)
        if (!fieldType)
          throw new UnsupportedCheckRustExpression('Missing composite field input carrier')
        if (node.origin !== 'stored') {
          const name =
            declared?.kind === 'd'
              ? 'domain_in'
              : physical?.kind === 'e'
                ? 'enum_in'
                : physical?.kind === 'c'
                  ? 'record_in'
                  : physical?.element && !isCatalogVectorType(arrayElementBaseType(fieldType))
                    ? 'array_in'
                    : null
          const selected = name
            ? builtinCallables().find(
                (n) =>
                  n.kind === 'function' &&
                  n.schema === 'pg_catalog' &&
                  n.name === name &&
                  n.args[0] === 'pg_catalog.cstring',
              )
            : null
          const expected = selected
            ? callableIdentity(selected)
            : (rangeTypeInput(fieldType) ?? builtinTypeIO(fieldType)?.input)
          if (!expected || declared?.input !== expected)
            throw new UnsupportedCheckRustExpression(
              'Composite field input requires its selected catalog implementation',
            )
        } else {
          const name =
            physical?.kind === 'e'
              ? 'enum_out'
              : physical?.kind === 'c'
                ? 'record_out'
                : physical?.element && !isCatalogVectorType(arrayElementBaseType(fieldType))
                  ? 'array_out'
                  : null
          const selected = name
            ? builtinCallables().find(
                (n) => n.kind === 'function' && n.schema === 'pg_catalog' && n.name === name,
              )
            : null
          const expected = selected
            ? callableIdentity(selected)
            : (rangeTypeOutput(fieldType) ?? builtinTypeIO(fieldType)?.output)
          if (!expected || physical?.output !== expected)
            throw new UnsupportedCheckRustExpression(
              'Stored composite fields require their selected catalog output implementation',
            )
        }
        const kind = rustType(fieldType),
          prefix = rustValuePrefix(kind),
          value = fresh('record_field_value')
        bindings.declare(value, kind, invoke(`${prefix}_unknown`))
        const text = fresh('record_field_text'),
          status = fresh('record_field_preparation'),
          start = fresh('record_field_start')
        const prepared = block(),
          lines = block()
        const domainInput = { lines: prepared, status }
        const converted = emitScalar(
          withLocalInput(
            {
              ...scope,
              validity: null,
              domainInput,
              preparing: false,
              storedArrayInput: node.origin === 'stored' || scope.storedArrayInput,
              storedArrayXmlStorage: node.xmlStorage === true || scope.storedArrayXmlStorage,
              failureOnlyText: failureOnly(scope, operand.name) ? text : null,
            },
            {
              name: '__pgsid_composite_text_field',
              type: 'pg_catalog.text',
              rustName: text,
              rustType: 'TextValue',
            },
          ),
          conversion,
          lines,
          used,
        )
        const cell = fresh('record_field_cell'),
          finished = fresh('record_field_finished')
        bindings.when(invoke('composite_text_has_field', cloned(plan)), (field) => {
          field.let(text, invoke('composite_text_field', cloned(plan)))
          field.let(start, invoke('make_bool_value', bool(true)))
          field.declare(status, 'CheckOutcome', invoke('check_from_bool', start))
          field.append(prepared)
          field.append(lines)
          field.let(cell, invoke(`array_element_from_${prefix}`, ownedOperand(converted)))
          field.let(finished, invoke('finish_domain_conversion', cell, status))
          field.assign(value, invoke(`array_element_to_${prefix}`, finished))
        })
        const element = bindValue(
          invoke(`array_element_from_${prefix}`, ownedOperand({ name: value, type: fieldType })),
        )
        const decoded =
          node.origin === 'stored' ? bindValue(invoke('range_stored_text_bound', element)) : element
        plan = bindValue(
          invoke('append_composite_text', plan, decoded, bool(node.origin === 'stored')),
        )
      }
      return {
        name: bindValue(invoke('finish_composite_text', plan, str(profile.identity))),
        type: node.type,
      }
    }
    if (node.kind === 'composite-to-text') {
      const type = scalarType(node.operand),
        profile = compositeProfile(type),
        anonymous = anonymousRecordProfile(type)
      const definition = profile?.graph.definitions.find((n) => n.identity === profile.identity)
      const outputIdentity = anonymous
        ? builtinTypeIO('pg_catalog.record')?.output
        : definition?.output
      const io = outputIdentity ? builtinCallable(outputIdentity) : null
      if (
        ((!profile || !definition) && !anonymous) ||
        io?.kind !== 'function' ||
        io.schema !== 'pg_catalog' ||
        io.name !== 'record_out' ||
        !io.strict ||
        io.returnsSet ||
        io.volatility !== 's' ||
        io.args.join(',') !== 'pg_catalog.record' ||
        io.result !== 'pg_catalog.cstring'
      )
        throw new UnsupportedCheckRustExpression(
          'Composite output requires its captured record I/O identity',
        )
      const operand = emitScalar(scope, node.operand, bindings, used)
      if (anonymous)
        return { name: renderAnonymousRecordOutput(scope, operand, bindings), type: node.type }
      if (!profile || !definition)
        throw new UnsupportedCheckRustExpression('Composite output requires its captured layout')
      let output = bindValue(
        invoke(
          'prepare_composite_output',
          ownedOperand(operand),
          str(profile.identity),
          int(definition.fields.length),
        ),
      )
      for (const [index, field] of definition.fields.entries()) {
        const fieldType = compositeFieldType(profile, field.type),
          physical = compositePhysicalType(profile, field.type)
        if (!fieldType || !physical)
          throw new UnsupportedCheckRustExpression('Missing composite output field carrier')
        const lines = block(),
          position = fresh('record_output_position'),
          cell = fresh('record_output_cell'),
          scalar = fresh('record_output_scalar'),
          rendered = fresh('record_output_text')
        lines.let(position, invoke('make_int4_value', int(index)))
        lines.let(cell, invoke('composite_field_at', ownedOperand(operand), position))
        let result: Value
        if (usesTypedRangeOutput(rangeTypeProfile(fieldType) ?? multirangeTypeProfile(fieldType))) {
          if (physical.output !== rangeTypeOutput(fieldType))
            throw new UnsupportedCheckRustExpression(
              'Composite range field output requires its captured implementation',
            )
          result = renderTypedOutput(scope, cell, fieldType, lines)
        } else if (compositeProfile(fieldType) || fieldType.startsWith('array:')) {
          const prefix = rustValuePrefix(rustType(fieldType)),
            name = '__pgsid_composite_output_field'
          lines.let(scalar, invoke(`array_element_to_${prefix}`, cell))
          result = emitScalar(
            withLocalInput(scope, {
              name,
              type: fieldType,
              rustName: scalar,
              rustType: rustType(fieldType),
            }),
            compositeProfile(fieldType)
              ? {
                  kind: 'composite-to-text',
                  type: 'pg_catalog.text',
                  operand: { kind: 'input', type: fieldType, name },
                }
              : {
                  kind: 'array-to-text',
                  type: 'pg_catalog.text',
                  operand: { kind: 'input', type: fieldType, name },
                  elementType: fieldType.slice(6) as ArrayElementType,
                  output: physical.output!,
                  ...(physical.element &&
                  compositePhysicalType(profile, physical.element)?.kind === 'e'
                    ? {
                        enum: (() => {
                          const n = compositePhysicalType(profile, physical.element!)!
                          return {
                            schema: n.schema,
                            name: n.name,
                            values: n.enumLabels ?? [],
                            outputFunction: n.output ?? undefined,
                          }
                        })(),
                      }
                    : {}),
                },
            lines,
            used,
          ).name
        } else {
          const enumDefinition =
            physical.kind === 'e'
              ? {
                  schema: physical.schema,
                  name: physical.name,
                  values: physical.enumLabels ?? [],
                  outputFunction: physical.output ?? undefined,
                }
              : undefined
          const conversion = arrayElementOutput(fieldType, enumDefinition, cell, scalar, setting)
          if (
            physical.output !==
            (enumDefinition?.outputFunction ??
              rangeTypeOutput(fieldType) ??
              builtinTypeIO(fieldType)?.output)
          )
            throw new UnsupportedCheckRustExpression(
              'Composite field output requires its selected catalog implementation',
            )
          if (conversion.scalarRequired)
            lines.let(scalar, invoke(`array_element_to_${conversion.prefix}`, cell))
          result =
            fieldType === 'pg_catalog.jsonb'
              ? invoke('jsonb_text_context', scalar, setting('server_utf8'))
              : conversion.conversion
        }
        const value = fresh('record_output_field')
        bindings.declare(value, 'TextValue', invoke('text_unknown'))
        bindings.when(invoke('composite_output_has_field', cloned(output)), (field) => {
          field.append(lines)
          field.let(rendered, result)
          field.assign(value, rendered)
        })
        output = bindValue(invoke('append_composite_output', output, value, bool(index === 0)))
      }
      return { name: bindValue(invoke('finish_composite_output', output)), type: node.type }
    }
    if (node.kind === 'composite-null')
      return { name: bindValue(invoke('composite_null')), type: node.type }
    if (node.kind === 'composite-constructor') {
      for (const index of node.physical?.discarded ?? [])
        prepareCompositeOperand(scope, node.physical!.operands[index]!)
      const profile = compositeProfile(node.type)
      const anonymous = anonymousRecordProfile(node.type)
      const identity =
        profile?.identity ??
        anonymous?.find((layout) => layout.identity === node.anonymousIdentity)?.identity
      if (!identity)
        throw new UnsupportedCheckRustExpression('Missing composite constructor profile')
      const operands = node.operands.map((operand) =>
        emitPreparedOperand(scope, operand, bindings, used),
      )
      let value = bindValue(invoke('make_composite_fields', str(identity)))
      for (const operand of operands) {
        const cell = bindValue(
          invoke(
            `array_element_from_${rustValuePrefix(rustType(operand.type))}`,
            ownedOperand(operand),
          ),
        )
        value = bindValue(invoke('append_composite_field', value, cell))
      }
      return { name: value, type: node.type }
    }
    if (
      node.kind === 'null-test' &&
      !node.datum &&
      (compositeProfile(scalarType(node.operand)) ||
        anonymousRecordProfile(scalarType(node.operand)))
    ) {
      if (
        node.operand.kind === 'composite-constructor' &&
        !node.operand.wholeRow &&
        !constantScalarExpression(node.operand)
      ) {
        const profile = compositeProfile(node.operand.type)
        const definition = profile?.graph.definitions.find(
          (node) => node.identity === profile.identity,
        ) ?? {
          attributeCount: node.operand.operands.length,
          fields: node.operand.operands.map((_, index) => ({ position: index + 1 })),
        }
        if (
          typeof definition.attributeCount !== 'number' ||
          !Number.isInteger(definition.attributeCount) ||
          definition.attributeCount < definition.fields.length ||
          definition.attributeCount > 2147483647 ||
          definition.fields.some(
            (field) =>
              !Number.isInteger(field.position) ||
              field.position < 1 ||
              field.position > definition.attributeCount!,
          ) ||
          new Set(definition.fields.map((field) => field.position)).size !==
            definition.fields.length
        )
          throw new UnsupportedCheckRustExpression(
            'Composite constructor NULL tests require physical attribute counts',
          )
        for (const operand of node.operand.physical?.operands ?? node.operand.operands)
          prepareCompositeOperand(scope, operand)
        const operands: EvalExpression[] = []
        const rowOperands = node.operand.operands
        const physical =
          node.operand.physical?.operands ??
          Array.from({ length: definition.attributeCount }, (_, index) => {
            const field = definition.fields.findIndex((field) => field.position === index + 1)
            return field >= 0
              ? rowOperands[field]!
              : {
                  kind: 'certain' as const,
                  expression: {
                    kind: 'integer' as const,
                    type: 'pg_catalog.int4' as const,
                    value: null,
                  },
                }
          })
        for (const operand of physical) {
          operands.push({
            kind: 'null-test',
            type: 'pg_catalog.bool',
            negated: node.negated,
            datum: true,
            operand,
          })
        }
        const ordered = [
          ...operands.filter((operand) => constantScalarExpression(operand)),
          ...operands.filter((operand) => !constantScalarExpression(operand)),
        ]
        const conjunction = ordered.reduce<EvalExpression | null>(
          (left, right) =>
            left
              ? {
                  kind: 'boolean-logic',
                  type: 'pg_catalog.bool',
                  operation: 'and',
                  operands: [left, right],
                }
              : right,
          null,
        )
        return conjunction
          ? emitScalar(scope, conjunction, bindings, used)
          : { name: bindValue(invoke('make_bool_value', bool(true))), type: node.type }
      }
      const value = emitScalar(scope, node.operand, bindings, used)
      return {
        name: bindValue(
          invoke(`composite_row_is_${node.negated ? 'not_null' : 'null'}`, ownedOperand(value)),
        ),
        type: node.type,
      }
    }
    if (node.kind === 'null-test') {
      if (
        node.operand.kind === 'input' &&
        !scope.localInputs.has(JSON.stringify([node.operand.name, false])) &&
        !compositeProfile(node.operand.type) &&
        !node.operand.type.startsWith('enum:') &&
        !isOidType(node.operand.type) &&
        !isRangeType(node.operand.type) &&
        !isMultirangeType(node.operand.type) &&
        ![
          'pg_catalog.inet',
          'pg_catalog.cidr',
          'pg_catalog.int2',
          'pg_catalog.int4',
          'pg_catalog.int8',
          'pg_catalog.float4',
          'pg_catalog.float8',
          'pg_catalog.point',
          'pg_catalog.line',
          'pg_catalog.lseg',
          'pg_catalog.money',
          'pg_catalog.tsvector',
          'pg_catalog.tsquery',
          'pg_catalog.aclitem',
          'pg_catalog.xid',
          'pg_catalog.cid',
          'pg_catalog.pg_lsn',
          'pg_catalog.tid',
          'pg_catalog."char"',
          'pg_catalog.xid8',
          'pg_catalog.pg_snapshot',
          'pg_catalog.txid_snapshot',
          'pg_catalog."json"',
          'pg_catalog.jsonb',
          'pg_catalog.jsonpath',
          'pg_catalog.xml',
          'pg_catalog.oid',
          'pg_catalog.polygon',
          'pg_catalog.path',
          'pg_catalog.circle',
          'pg_catalog.box',
          'pg_catalog."numeric"',
          'pg_catalog.uuid',
          'pg_catalog."time"',
          'pg_catalog.timetz',
          'pg_catalog."interval"',
          'pg_catalog.date',
          'pg_catalog."timestamp"',
          'pg_catalog.timestamptz',
          'pg_catalog.refcursor',
          'pg_catalog.name',
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.bool',
        ].includes(node.operand.type)
      ) {
        const item = input(scope, node.operand.name, node.operand.type, true)
        used.add(item.name)
        return {
          name: node.negated ? bindValue(invoke('bool_not_value', item.rustName)) : item.rustName,
          type: node.type,
        }
      }
      const operand = emitPreparedOperand(scope, node.operand, bindings, used)
      // Whether a value is NULL is unknown for the value's own reason, where that is tracked.
      const nullTested = (name: string, from: string): void => {
        if (!diagnostics.tracks(from)) return
        const value = { name, type: 'pg_catalog.bool' }
        diagnostics.set(name, diagnostics.filtered(value, diagnostics.reference(from), bindings))
      }
      const kind = rustType(operand.type)
      const helper = rustValuePrefix(kind) + '_is_null'
      const result = bindValue(invoke(helper, ownedOperand(operand)))
      if (!node.negated) {
        nullTested(result, operand.name)
        return { name: result, type: 'pg_catalog.bool' }
      }
      const present = bindValue(invoke('bool_not_value', result))
      nullTested(present, operand.name)
      return { name: present, type: 'pg_catalog.bool' }
    }
    if (node.kind === 'call') {
      // A comparator's result compared with zero is read for its sign alone, as tuple routing
      // reads a partition key's support function.
      const signTest = signComparison(node)
      if (signTest) signCalls.add(signTest)
      // age() of an instant against the transaction's current date, as the one-argument form's
      // body reads it: that date is finite, which the one-argument form's runtime answers from.
      const currentAge = currentDateAge(node)
      if (currentAge)
        return emitCall(
          scope,
          valueCall({ kind: 'function', signature: currentAge, type: node.call.type }),
          [emitScalar(scope, node.operands[1]!, bindings, used)],
        )
      // A jsonb subscript computes its container first, and its subscripts only where that is not
      // NULL; a constant subscript is computed while the server plans, whatever the container.
      if (node.subscript && node.operands.length === 2) {
        const container = emitScalar(scope, node.operands[0]!, bindings, used)
        const kind = rustType(node.call.type)
        const prefix = rustValuePrefix(kind)
        const nullness = bindValue(
          invoke(`${rustValuePrefix(rustType(container.type))}_is_null`, ownedOperand(container)),
        )
        const state = bindValue(invoke('check_from_bool', nullness))
        const name = fresh('subscript_fetch')
        const target = diagnostics.declared(name, bindings, codeReason(0))
        bindings.declare(name, kind, invoke(`${prefix}_null`))
        const selected = block()
        const path = node.operands[1]!
        const subscripts = emitPreparedOperand(
          scope,
          path,
          scope.preparing && constantScalarExpression(path) ? bindings : selected,
          used,
        )
        const value = emitCall(scope, valueCall(node.call), [container, subscripts], selected)
        if (diagnostics.enabled)
          selected.assign(
            requirementBinding(target),
            requirementValue(diagnostics.reason(value, selected)),
          )
        selected.assign(name, ownedOperand(value))
        bindings.when(isFalse(invoke('case_guard_takes', state)), selected)
        bindings.when(invoke('case_guard_stops', state), (stops) =>
          stops.assign(name, invoke(`${prefix}_from_case_guard`, state)),
        )
        return { name, type: node.call.type }
      }
      const preparation = strictNullPreparation(node)
      if (preparation) {
        const folded = emitConstantNull(scope, node.call.type, preparation)
        return emitCall(
          scope,
          valueCall(node.call),
          node.operands.map((operand) => ({
            name: 'constant_operand',
            type: scalarType(operand),
          })),
          bindings,
          folded,
        )
      }
      if (
        node.call.signature ===
          builtinCast('pg_catalog."interval"', 'pg_catalog."interval"')?.implementation &&
        node.operands.length === 2 &&
        node.operands[0]?.kind === 'text-to-interval'
      ) {
        const original = node.operands[0],
          operand = emitScalar(scope, original.operand, bindings, used),
          modifier = emitScalar(scope, node.operands[1]!, bindings, used)
        if (operand.type !== 'pg_catalog.text' || modifier.type !== 'pg_catalog.int4')
          throw new UnsupportedCheckRustExpression('Interval precision requires text and int4')
        const fields = bindValue(
          invoke(
            'make_int4_value',
            int(Math.floor((original.inputModifier ?? 32767 * 65536 + 65535) / 65536)),
          ),
        )
        const selected = builtinMetadata(node.call.signature!)
        if (selected.kind !== 'function')
          throw new UnsupportedCheckRustExpression('Interval precision requires its function')
        callables.add(selected.rustName)
        return {
          name: bindValue(
            invoke(
              'interval_text_precision_context',
              ownedOperand(operand),
              fields,
              modifier.name,
              scope.storedArrayInput ? int(0) : setting('interval_style'),
            ),
          ),
          type: 'pg_catalog."interval"',
        }
      }
      if (
        !scope.preparing &&
        node.operands.some(
          (operand) => operand.kind !== 'certain' && constantScalarExpression(operand),
        )
      ) {
        const callable = node.call.signature === null ? null : builtinMetadata(node.call.signature)
        const implementation =
          callable?.kind === 'operator' ? builtinMetadata(callable.implementation) : callable
        const strict =
          node.call.signature === null ||
          (implementation?.kind === 'function' && implementation.strict)
        const guard = fresh('constant_operand_null')
        declareConstant(guard, 'CheckOutcome', invoke('check_unknown'))
        const initial = scope.preparation.bind(
          'constant_operand_start',
          invoke('make_bool_value', bool(false)),
        )
        scope.preparation.assign(guard, invoke('check_from_bool', initial))
        const selected = block()
        const operands = node.operands.map((operand) => {
          if (!constantScalarExpression(operand)) return emitScalar(scope, operand, selected, used)
          const value = emitScalar({ ...scope, preparing: true }, operand, scope.preparation, used)
          const kind = rustType(value.type)
          const prefix = rustValuePrefix(kind)
          const name = fresh('constant_argument')
          declareConstant(name, kind, invoke(`${prefix}_unknown`))
          scope.preparation.assign(name, ownedOperand(value))
          carryPreparedRequirement(name, value, scope.preparation)
          if (strict) {
            const nullness = fresh('constant_argument_nullness')
            const state = fresh('constant_argument_state')
            scope.preparation.let(
              nullness,
              invoke(`${prefix}_is_null`, ownedOperand({ name, type: value.type })),
            )
            scope.preparation.let(state, invoke('check_from_bool', nullness))
            scope.preparation.assign(guard, invoke('or_finish', guard, state))
          }
          return { name, type: value.type }
        })
        const value = emitCall(scope, valueCall(node.call), operands, selected)
        const kind = rustType(value.type)
        const prefix = rustValuePrefix(kind)
        const name = fresh('prepared_call')
        const requirement = diagnostics.declared(name, bindings, codeReason(0))
        const selectedRequirement = diagnostics.reason(value, selected)
        bindings.declare(name, kind, invoke(`${prefix}_null`))
        bindings.when(isFalse(invoke('case_guard_takes', guard)), (taken) => {
          taken.append(selected)
          taken.assign(name, ownedOperand(value))
          if (diagnostics.enabled)
            taken.assign(requirementBinding(requirement), requirementValue(selectedRequirement))
        })
        return { name, type: value.type }
      }
      return emitCall(
        scope,
        valueCall(node.call),
        node.operands.map((operand) =>
          scalarType(operand).startsWith('array:')
            ? emitPreparedOperand(scope, operand, bindings, used)
            : emitScalar(scope, operand, bindings, used),
        ),
      )
    }
    if (node.kind === 'array-constructor') {
      if (node.dimensions !== undefined && node.multidimensional)
        throw new UnsupportedCheckRustExpression('Explicit array dimensions require flat cells')
      const family = arrayElementFamily(node.elementType)
      if (family === null)
        throw new UnsupportedCheckRustExpression(
          'Missing array element carrier: ' + node.elementType,
        )
      const initial = bindValue(invoke('make_bool_value', bool(true))),
        validity = fresh('array_constructor_validity')
      bindings.declare(validity, 'CheckOutcome', invoke('check_from_bool', initial))
      const operands = node.operands.map((operand) =>
        emitPreparedOperand({ ...scope, validity }, operand, bindings, used),
      )
      let builder = bindValue(
        invoke(
          node.multidimensional ? 'make_array_children' : 'make_array_arguments',
          str(arrayElementIdentity(node.elementType)),
          int(family),
        ),
      )
      for (const dimension of node.dimensions ?? [])
        builder = bindValue(
          invoke('append_array_dimension', builder, int(dimension.lower), int(dimension.length)),
        )
      for (const operand of operands) {
        if (node.multidimensional)
          builder = bindValue(invoke('append_array_child', builder, ownedOperand(operand)))
        else {
          const prefix = rustValuePrefix(rustType(node.elementType))
          const element = bindValue(invoke(`array_element_from_${prefix}`, ownedOperand(operand)))
          builder = bindValue(invoke('append_array_argument', builder, element))
        }
      }
      const finished = bindValue(
        invoke(
          node.multidimensional
            ? 'finish_array_children'
            : node.dimensions !== undefined
              ? 'finish_array_arguments'
              : 'finish_array_constructor',
          builder,
        ),
      )
      return {
        name: bindValue(invoke('array_constructor_from_validity', finished, validity)),
        type: node.type,
      }
    }
    if (node.kind === 'boolean-logic') {
      return booleanOutcome(
        emit(scope, {
          kind: 'eval-boolean-logic',
          operation: node.operation,
          operands: node.operands.map((expression) => ({ kind: 'eval-scalar', expression })),
        }),
        bindings,
        used,
      )
    }
    if (node.kind === 'distinct') {
      const operands = node.operands.map((operand) =>
        emitPreparedOperand(scope, operand, bindings, used),
      )
      const nulls = operands.map((operand) => {
        const helper = rustValuePrefix(rustType(operand.type)) + '_is_null'
        return bindValue(invoke(helper, ownedOperand(operand)))
      })
      const name = fresh('distinct_result')
      const inputRequirement = diagnostics.merge(operands, bindings)
      const requirement = diagnostics.declared(name, bindings, inputRequirement)
      bindings.declare(name, 'CheckOutcome', invoke('distinct_nulls_finish', ...nulls))
      const compared = block()
      const comparison = emitCall(scope, node.comparison, operands, compared)
      const outcome = fresh('distinct_comparison')
      const comparisonRequirement = diagnostics.reason(comparison, compared)
      bindings.when(invoke('distinct_needs_comparison', ...nulls), (needed) => {
        needed.append(compared)
        needed.let(outcome, invoke('check_from_bool', comparison.name))
        needed.assign(name, invoke('not_finish', outcome))
        if (diagnostics.enabled)
          needed.assign(requirementBinding(requirement), requirementValue(comparisonRequirement))
      })
      const result = node.negated ? bindValue(invoke('not_finish', name)) : name
      const value = { name: bindValue(invoke('bool_from_check', result)), type: node.type }
      if (diagnostics.enabled)
        diagnostics.set(value.name, diagnostics.filtered(value, requirement, bindings))
      return value
    }
    if (node.kind === 'nullif') {
      if (scalarType(node.operands[0]) !== node.type)
        throw new UnsupportedCheckRustExpression(
          'NULLIF result type must match its coerced first operand',
        )
      const preparation = nullifNullPreparation(node)
      if (preparation) {
        emitCall(
          scope,
          node.comparison,
          node.operands.map((operand) => ({ name: 'constant_operand', type: scalarType(operand) })),
          block(),
          { name: 'constant_comparison', type: 'pg_catalog.bool' },
        )
        return emitConstantNull(scope, node.type, preparation)
      }
      const first = emitPreparedOperand(scope, node.operands[0], bindings, used)
      const lines = block()
      const second = emitPreparedOperand(scope, node.operands[1], lines, used)
      const comparison = emitCall(scope, node.comparison, [first, second], lines)
      const guard = fresh('nullif_comparison')
      lines.let(guard, invoke('check_from_bool', comparison.name))
      const kind = rustType(node.type)
      const prefix = rustValuePrefix(kind)
      const name = fresh('nullif_result')
      lines.when(
        invoke('case_guard_stops', guard),
        (stopped) =>
          stopped.assign(
            name,
            invoke(prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`, guard),
          ),
        elseWhen(invoke('case_guard_takes', guard), (taken) =>
          taken.assign(name, invoke(`${prefix}_null`)),
        ),
      )
      bindings.declare(name, kind, ownedOperand(first))
      if (!scope.preparing && constantScalarExpression(node.operands[0])) {
        const nullness = bindings.bind('value', invoke(`${prefix}_is_null`, ownedOperand(first)))
        const guard = bindings.bind('value', invoke('check_from_bool', nullness))
        bindings.when(isFalse(invoke('case_guard_takes', guard)), lines)
      } else bindings.append(lines)
      return { name, type: node.type }
    }
    if (node.kind === 'array-quantifier') {
      if (node.comparison.signature === null)
        throw new UnsupportedCheckRustExpression('Array quantifiers require a resolved operator')
      const metadata = builtinMetadata(node.comparison.signature)
      const implementation =
        metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
      if (
        metadata.kind !== 'operator' ||
        metadata.result !== 'pg_catalog.bool' ||
        implementation.kind !== 'function'
      )
        throw new UnsupportedCheckRustExpression('Array quantifiers require a Boolean operator')
      const initial = bindValue(invoke('make_bool_value', bool(true))),
        validity = fresh('array_quantifier_validity')
      bindings.declare(validity, 'CheckOutcome', invoke('check_from_bool', initial))
      const outer = scope.validity
      const subject = emitPreparedOperand({ ...scope, validity }, node.operands[0], bindings, used)
      const array = emitPreparedOperand({ ...scope, validity }, node.operands[1], bindings, used)
      if (arrayLikeElementType(array.type) !== node.elementType)
        throw new UnsupportedCheckRustExpression('Array quantifier element identity differs')
      const nullness = bindValue(
        invoke(`${rustValuePrefix(rustType(subject.type))}_is_null`, ownedOperand(subject)),
      )
      const payload = bindValue(
        invoke('prepare_array_quantifier', nullness, ownedOperand(array), bool(metadata.strict)),
      )
      const first = bindValue(invoke('array_quantifier_initial', borrow(payload), bool(node.any)))
      const start = bindValue(invoke('make_int4_value', int(0))),
        index = fresh('array_quantifier_index'),
        result = fresh('array_quantifier_result')
      bindings.declare(index, 'Int4Value', start)
      bindings.declare(result, 'CheckOutcome', first)
      const element = fresh('array_quantifier_element'),
        value = fresh('array_quantifier_value'),
        cellNull = fresh('array_quantifier_null'),
        pair = fresh('array_quantifier_pair')
      const prefix = rustValuePrefix(rustType(node.elementType))
      const body = block()
      body.let(element, invoke('array_comparison_element_at', borrow(payload), index, bool(false)))
      body.let(value, invoke(`array_element_to_${prefix}`, element))
      body.let(
        cellNull,
        invoke(`${prefix}_is_null`, ownedOperand({ name: value, type: node.elementType })),
      )
      body.declare(
        pair,
        'BoolValue',
        invoke('array_quantifier_cell', cellNull, bool(metadata.strict)),
      )
      const comparisonLines = block()
      const safe = cannotFail((context) =>
        rustCallCanFail(
          node.comparison,
          [subject.type, arrayElementBaseType(node.elementType)],
          context,
        ),
      )
      const comparisonScope = { ...scope, validity }
      try {
        if (!checkRustCallableNames().has(implementation.rustName))
          throw new UnsupportedCheckRustExpression(
            'Array quantifier scalar implementation unavailable',
            implementation.volatility !== 'i',
          )
        const compared = emitCall(
          comparisonScope,
          node.comparison,
          [subject, { name: value, type: arrayElementBaseType(node.elementType) }],
          comparisonLines,
        )
        comparisonLines.assign(pair, compared.name)
      } catch (error) {
        if (!(error instanceof UnsupportedCheckRustExpression)) throw error
        comparisonLines.rollback({ position: 0 })
        comparisonLines.assign(pair, invoke('bool_unresolved', int(error.context ? 1 : 2)))
        appendArrayValidity(comparisonScope, { name: pair, type: node.type }, safe, comparisonLines)
      }
      body.when(invoke('array_quantifier_needs_call', pair), comparisonLines)
      body.assign(result, invoke('array_quantifier_step', result, pair, bool(node.any)))
      body.assign(index, invoke('array_text_next_index', index))
      bindings.loop(
        invoke('array_quantifier_continues', borrow(payload), index, result, bool(node.any), safe),
        body,
      )
      if (outer && !scope.preparing) {
        bindings.assign(outer, invoke('array_validity_finish', outer, validity))
        appendValidityRequirement(outer, validity, diagnostics.reference(validity), bindings)
      }
      return {
        name: bindValue(invoke('array_quantifier_finish', result, validity)),
        type: node.type,
      }
    }
    if (node.kind === 'membership') {
      if (!node.groups.length || node.groups.some((group) => !group.length))
        throw new UnsupportedCheckRustExpression('Expected a membership list')
      const subject = emitScalar(scope, node.subject, bindings, used)
      const finish = node.operation === 'or' ? 'or_finish' : 'and_finish'
      const stop = node.operation === 'or' ? 'or_stops' : 'and_stops'
      const emitGroup = (
        scope: LoweringScope,
        group: readonly EvalExpression[],
        lines: Block,
        groupIndex: number,
      ): string => {
        const members = group.map((member) => emitScalar(scope, member, lines, used))
        const call = node.groupComparisons?.[groupIndex] ?? node.comparison
        let result: string | null = null
        for (const member of members) {
          const comparison = emitCall(scope, call, [subject, member], lines)
          const outcome = fresh('membership_comparison')
          lines.let(outcome, invoke('check_from_bool', comparison.name))
          if (result === null) result = outcome
          else {
            const combined = fresh('membership_group')
            lines.let(combined, invoke(finish, result, outcome))
            result = combined
          }
        }
        return result!
      }
      const first = emitGroup(scope, node.groups[0]!, bindings, 0)
      if (node.groups.length === 1)
        return { name: bindValue(invoke('bool_from_check', first)), type: node.type }
      const name = fresh('membership_result')
      bindings.declare(name, 'CheckOutcome', first)
      for (const [offset, group] of node.groups.slice(1).entries()) {
        const lines = block()
        const outer = scope.validity
        const validity = outer && !scope.preparing ? fresh('array_member_validity') : null
        if (validity) {
          const initial = fresh('array_member_start')
          lines.let(initial, invoke('make_bool_value', bool(true)))
          lines.declare(validity, 'CheckOutcome', invoke('check_from_bool', initial))
        }
        const selected = emitGroup(
          validity ? { ...scope, validity } : scope,
          group,
          lines,
          offset + 1,
        )
        if (validity && outer) {
          const possible = fresh('array_member_possible')
          lines.when(
            invoke('array_validity_unknown', name),
            (unknown) => {
              unknown.let(possible, invoke('array_validity_possible_under', validity, name))
              unknown.assign(outer, invoke('array_validity_finish', outer, possible))
              appendValidityRequirement(outer, possible, diagnostics.reference(validity), unknown)
            },
            (known) => {
              known.assign(outer, invoke('array_validity_finish', outer, validity))
              appendValidityRequirement(outer, validity, diagnostics.reference(validity), known)
            },
          )
        }
        bindings.when(isFalse(invoke(stop, name)), (running) => {
          running.append(lines)
          running.assign(name, invoke(finish, name, selected))
        })
      }
      return { name: bindValue(invoke('bool_from_check', name)), type: node.type }
    }
    if (node.kind === 'row-compare') {
      if (node.pairs.length < 2)
        throw new UnsupportedCheckRustExpression('Row ordering needs multiple fields')
      const pairs = node.pairs.map((pair) => ({
        ...pair,
        operands: pair.operands.map((operand) => {
          const lines = block()
          const prepared = capturePreparation(scope, (scope) =>
            emitPreparedOperand(scope, operand, lines, used),
          )
          scope.preparation.append(prepared.preparation)
          if (constantScalarExpression(operand)) {
            bindings.append(lines)
            lines.rollback({ position: 0 })
          }
          return { value: prepared.value, lines }
        }),
      }))
      const name = fresh('row_ordering')
      bindings.declare(name, 'Int4Value', invoke('make_int4_value', int(0)))
      for (const [index, pair] of pairs.entries()) {
        if (scope.validity !== null && index > 0) {
          const nullness = bindValue(invoke('int4_is_null', name))
          const guard = bindValue(invoke('check_from_bool', nullness))
          // An unknown ordering so far leaves every later guard unknown too, so each of those
          // probes its own pair.
          unresolvedArrayChoice(
            scope,
            guard,
            [
              {
                kind: 'call',
                call: node.pairs[index]!.comparison,
                operands: node.pairs[index]!.operands,
              },
            ],
            bindings,
            used,
          )
        }
        const lines = block()
        for (const operand of pair.operands) lines.append(operand.lines)
        const comparison = emitCall(
          scope,
          pair.comparison,
          pair.operands.map((operand) => operand.value),
          lines,
        )
        if (comparison.type !== 'pg_catalog.int4')
          throw new UnsupportedCheckRustExpression('Row comparator must return int4')
        bindings.when(invoke('row_compare_continues', name), (continued) => {
          continued.append(lines)
          continued.assign(name, comparison.name)
        })
      }
      return {
        name: bindValue(invoke('row_compare_finish', name, int(node.strategy))),
        type: node.type,
      }
    }
    if (node.kind === 'minmax') {
      if (
        !node.operands.length ||
        node.operands.some((operand) => scalarType(operand) !== node.type)
      )
        throw new UnsupportedCheckRustExpression('Invalid GREATEST/LEAST arguments')
      const kind = rustType(node.type)
      const prefix = rustValuePrefix(kind)
      const operands = node.operands.map((operand) =>
        emitPreparedOperand(scope, operand, bindings, used),
      )
      if (operands.length === 1) return operands[0]!
      const name = fresh('minmax_result')
      const selected = { name, type: node.type }
      bindings.declare(name, kind, ownedOperand(operands[0]!))
      for (const operand of operands.slice(1)) {
        const leftNull = bindings.bind('value', invoke(`${prefix}_is_null`, ownedOperand(selected)))
        const rightNull = bindings.bind('value', invoke(`${prefix}_is_null`, ownedOperand(operand)))
        const guard = fresh('minmax_choice')
        bindings.declare(
          guard,
          'CheckOutcome',
          invoke('minmax_nulls_choose_right', leftNull, rightNull),
        )
        const lines = block()
        const metadata =
          node.comparison.signature === null ? null : builtinMetadata(node.comparison.signature)
        if (!metadata || metadata.args.length !== 2)
          throw new UnsupportedCheckRustExpression('GREATEST/LEAST needs catalog ordering')
        const compared = [selected, operand].map((value, index) => {
          const type = [
            'pg_catalog.anyenum',
            'pg_catalog.anyarray',
            'pg_catalog.anyrange',
            'pg_catalog.anymultirange',
            'pg_catalog.record',
          ].includes(metadata.args[index]!)
            ? node.type
            : metadata.args[index]!
          return type === value.type
            ? value
            : emitCall(
                scope,
                { kind: 'cast', signature: null, type: type as typeof node.type },
                [value],
                lines,
              )
        })
        const comparison = emitCall(scope, node.comparison, compared, lines)
        bindings.when(invoke('distinct_needs_comparison', leftNull, rightNull), (needed) => {
          needed.append(lines)
          needed.assign(guard, invoke('check_from_bool', comparison.name))
        })
        bindings.when(
          invoke('case_guard_stops', guard),
          (stopped) =>
            stopped.assign(
              name,
              invoke(prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`, guard),
            ),
          elseWhen(invoke('case_guard_takes', guard), (taken) =>
            taken.assign(name, ownedOperand(operand)),
          ),
        )
      }
      return selected
    }
    if (node.kind === 'coalesce') {
      if (!node.operands.length)
        throw new UnsupportedCheckRustExpression('Expected a COALESCE argument')
      const kind = rustType(node.type)
      const prefix = rustValuePrefix(kind)
      const operands = node.operands.map((operand) => {
        const lines = block()
        const prepared = capturePreparation(scope, (scope) =>
          emitScalar(scope, operand, lines, used),
        )
        if (prepared.value.type !== node.type)
          throw new UnsupportedCheckRustExpression('COALESCE argument type mismatch')
        return { value: prepared.value, lines, preparation: prepared.preparation }
      })
      // Hoists each constant operand's preparation, nesting the rest under the guard that the
      // operand was NULL, so a later operand is prepared only when every earlier one is NULL.
      const prepareOperand = (position: number): Block => {
        if (position === operands.length) return block()
        const operand = operands[position]!
        const rest = prepareOperand(position + 1)
        if (rest.isEmpty() || !constantScalarExpression(node.operands[position]!))
          return blockOf((prepared) => {
            prepared.append(operand.preparation)
            prepared.append(rest)
          })
        const name = fresh('prepared_coalesce')
        declareConstant(name, kind, invoke(`${prefix}_unknown`))
        const nullness = fresh('prepared_nullness')
        const guard = fresh('prepared_null_guard')
        const prepared = block()
        prepared.append(operand.preparation)
        prepared.append(operand.lines)
        prepared.assign(name, ownedOperand(operand.value))
        prepared.let(nullness, invoke(`${prefix}_is_null`, ownedOperand({ name, type: node.type })))
        prepared.let(guard, invoke('check_from_bool', nullness))
        carryPreparedRequirement(name, operand.value, prepared)
        finishPreparation(guard, prepared, diagnostics.reference(name))
        prepared.when(invoke('case_guard_takes', guard), rest)
        operand.value = { name, type: node.type }
        operand.lines = block()
        return prepared
      }
      scope.preparation.append(prepareOperand(0))
      const first = operands[0]!.value
      bindings.append(operands[0]!.lines)
      if (node.operands.length === 1) return first
      const name = fresh('coalesce_result')
      const firstRequirement = diagnostics.reason(first, bindings)
      const requirement = diagnostics.declared(name, bindings, firstRequirement)
      bindings.declare(name, kind, ownedOperand(first))
      for (const [index, operand] of operands.slice(1).entries()) {
        const nullness = bindings.bind(
          'value',
          invoke(`${prefix}_is_null`, ownedRustType(kind) ? cloned(name) : name),
        )
        const guard = bindings.bind('value', invoke('check_from_bool', nullness))
        // Whether this operand runs is unknown where the value so far is, which leaves every later
        // guard unknown too, so each of those probes its own operand.
        unresolvedArrayChoice(scope, guard, [node.operands[index + 1]], bindings, used)
        const nextRequirement = diagnostics.reason(operand.value, operand.lines)
        bindings.when(invoke('case_guard_takes', guard), (taken) => {
          taken.append(operand.lines)
          if (diagnostics.enabled)
            taken.assign(requirementBinding(requirement), requirementValue(nextRequirement))
          taken.assign(name, ownedOperand(operand.value))
        })
      }
      return { name, type: node.type }
    }
    if (node.kind === 'sublink' && node.initPlan && !ledInitPlans.has(node)) {
      if (!node.combine) throw new UnsupportedCheckRustExpression('Missing sublink comparison')
      const inputs = new Set(node.combine.inputs)
      // An initplan none of whose values the comparison reads is never run.
      if (initPlanReads(node.combine.comparison, inputs).size === 0)
        return emitScalar(scope, node.combine.comparison, bindings, used)
      const lead = initPlanLead(node.combine.comparison, inputs)
      const scanned = { ...node }
      ledInitPlans.add(scanned)
      if (!lead.length) return emitScalar(scope, scanned, bindings, used)
      // What the comparison computes before it first reads a value of the rows is computed
      // first, and a failure there ends it before the rows are read.
      const result = fresh('initplan_result')
      bindings.declare(result, rustType(node.type), invoke('bool_null'))
      const chain = (index: number, lines: Block): void => {
        if (index === lead.length) {
          lines.assign(result, ownedOperand(emitScalar(scope, scanned, lines, used)))
          return
        }
        const value = emitScalar(scope, lead[index]!, lines, used)
        const nullness = fresh('initplan_lead_nullness'),
          status = fresh('initplan_lead')
        lines.let(
          nullness,
          invoke(`${rustValuePrefix(rustType(value.type))}_is_null`, ownedOperand(value)),
        )
        lines.let(status, invoke('check_from_bool', nullness))
        lines.when(
          invoke('case_guard_stops', status),
          (stops) => stops.assign(result, invoke('bool_from_check', status)),
          (goes) => chain(index + 1, goes),
        )
      }
      chain(0, bindings)
      return { name: result, type: node.type }
    }
    if (node.kind === 'sublink') {
      const kind = rustType(node.type)
      const prefix = rustValuePrefix(kind)
      const fromGuard = prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`
      const result = fresh('sublink_result'),
        running = fresh('sublink_running'),
        scanning = fresh('sublink_scanning'),
        flag = fresh('sublink_flag')
      const stopped = fresh('sublink_stopped'),
        proceeds = fresh('sublink_proceeds')
      const initial =
        node.sublink === 'exists' || node.sublink === 'any'
          ? invoke('make_bool_value', bool(false))
          : node.sublink === 'all'
            ? invoke('make_bool_value', bool(true))
            : invoke(`${prefix}_null`)
      const collecting = collectors.get(node)
      const no = fresh('sublink_no'),
        yes = fresh('sublink_yes')
      bindings.let(no, invoke('make_bool_value', bool(false)))
      bindings.let(stopped, invoke('check_from_bool', no))
      bindings.let(yes, invoke('make_bool_value', bool(true)))
      bindings.let(proceeds, invoke('check_from_bool', yes))
      bindings.declare(result, kind, initial)
      // Whether the scan fetches another row: the consumer stopping, an error or a limit
      // reached ends it, though only the first two decide the result.
      bindings.declare(scanning, 'CheckOutcome', proceeds)
      // Whether the consumer still decides the result, read only by the forms that finish one.
      const finishes =
        node.sublink === 'any' ||
        node.sublink === 'all' ||
        node.sublink === 'array' ||
        !!node.initPlan ||
        (node.rows.aggregates?.length ?? 0) > 0
      if (finishes) bindings.declare(running, 'CheckOutcome', proceeds)
      const stopAll = (lines: Block): void => {
        if (finishes) lines.assign(running, stopped)
        lines.assign(scanning, stopped)
      }
      // A second row for EXPR and ROWCOMPARE, a NULL comparison for ANY and ALL.
      if (node.sublink !== 'exists' && node.sublink !== 'array' && !collecting)
        bindings.declare(flag, 'CheckOutcome', stopped)
      // An initplan holds the first row's values its comparison reads, NULLs until one is read.
      const held = new Map<string, { name: string; type: string }>()
      if (node.initPlan && node.combine)
        for (const [input, type] of initPlanReads(
          node.combine.comparison,
          new Set(node.combine.inputs),
        )) {
          const cell = fresh('initplan_held')
          bindings.declare(cell, rustType(type), invoke(`${rustValuePrefix(rustType(type))}_null`))
          held.set(input, { name: cell, type })
        }
      let builder: string | null = null
      if (node.sublink === 'array') {
        const element = node.type.slice(6) as ArrayElementType
        const family = arrayElementFamily(element)
        if (family === null)
          throw new UnsupportedCheckRustExpression('Missing array element carrier: ' + element)
        builder = fresh('sublink_array')
        bindings.declare(
          builder,
          'ArrayArguments',
          invoke('make_array_arguments', str(arrayElementIdentity(element)), int(family)),
        )
      }
      // Each step runs only while the scan goes on; a value that stops evaluation ends it.
      type Step = (lines: Block) => void
      const nest = (steps: readonly Step[]): Block => {
        const lines = block()
        if (!steps.length) return lines
        steps[0]!(lines)
        const rest = nest(steps.slice(1))
        if (!rest.isEmpty()) lines.when(invoke('case_guard_takes', scanning), rest)
        return lines
      }
      const stopOn = (value: { name: string; type: string }, lines: Block): void => {
        const status = fresh('sublink_status'),
          nullness = fresh('sublink_nullness')
        lines.let(
          nullness,
          invoke(`${rustValuePrefix(rustType(value.type))}_is_null`, ownedOperand(value)),
        )
        lines.let(status, invoke('check_from_bool', nullness))
        lines.when(invoke('case_guard_stops', status), (stops) => {
          stops.assign(result, invoke(fromGuard, status))
          stopAll(stops)
        })
      }
      // The values the scan holds for the names its rows bind, rebound as it reads each row; the
      // lowering of the rows and of the comparison over them reads them through its scope.
      const rowInputs = new Map(scope.localInputs)
      const bindLocal = (name: string, value: { name: string; type: string }): void => {
        rowInputs.set(JSON.stringify([name, false]), {
          name,
          type: value.type,
          rustName: value.name,
          rustType: rustType(value.type),
        })
      }
      const rowsScope = { ...scope, validity: null, localInputs: rowInputs }
      // LIMIT and OFFSET, computed once on the first fetch, offset first, as recompute_limits does.
      let limit: { offset: string; count: string; position: string } | null = null
      if (node.rows.limit) {
        const position = fresh('sublink_position')
        const offset = node.rows.limit.offset
          ? emitScalar(rowsScope, node.rows.limit.offset, bindings, used)
          : null
        const offsetValue = fresh('sublink_offset')
        if (offset) bindings.let(offsetValue, invoke('limit_offset_value', offset.name))
        else bindings.let(offsetValue, invoke('make_int8_value', int(0, 'i64')))
        stopOn({ name: offsetValue, type: 'pg_catalog.int8' }, bindings)
        const count = node.rows.limit.count
          ? emitScalar(rowsScope, node.rows.limit.count, bindings, used)
          : null
        const countValue = fresh('sublink_count_limit')
        if (count) bindings.let(countValue, invoke('limit_count_value', count.name))
        else bindings.let(countValue, invoke('int8_null'))
        stopOn({ name: countValue, type: 'pg_catalog.int8' }, bindings)
        // The start is named after the position rather than drawn, as it always was.
        const positionStart = `${position}_start`
        bindings.let(positionStart, invoke('make_int8_value', int(0, 'i64')))
        bindings.declare(position, 'Int8Value', positionStart)
        bindings.when(invoke('limit_reached', position, offsetValue, countValue), (reached) =>
          reached.assign(scanning, stopped),
        )
        limit = { offset: offsetValue, count: countValue, position }
      }
      // How many values each row of a set yields: a set operation's arms all yield as many.
      const outputWidth = (set: RowSet): number =>
        set.union
          ? outputWidth(set.union[0]!)
          : set.setOperation
            ? outputWidth(set.setOperation.arms[0])
            : set.targets.length
      // A sorted set holds every row, its targets and then its keys' extra values, until the
      // scan ends. Where a set-returning output waits for the sort, the row's columns sit
      // between the two, for the call to read once the row is reached, and the output itself
      // holds a NULL.
      const order = node.rows.order
      const sorter = order ? fresh('sublink_sort') : null
      const hasPostponed = !!node.rows.expandAfterSort || (node.rows.postponed?.length ?? 0) > 0
      const shift = hasPostponed ? node.rows.columns.length : 0
      const cellOf = (cell: number): number => (cell < outputWidth(node.rows) ? cell : cell + shift)
      const cellTypes: string[] = []
      if (sorter) {
        const empty = fresh('sublink_sort_empty')
        bindings.let(
          empty,
          invoke('row_buffer_start', int(outputWidth(node.rows) + shift + order!.extras.length)),
        )
        bindings.declare(sorter, 'RowSortPayload', empty)
      }
      // The sets the server may stop reading after their first row, each with whether a row of
      // it has passed the filter and been fed on.
      const pasts = new Map<RowSet, string>()
      const chosen = rowOrder === 'sorted'
      // Whether the consumer reads the order the rows reach it in: an array holds it, ANY and
      // ALL stop at the row that decides, and a limit passes on the rows it reaches first, all
      // but under EXISTS, which passes on as many rows whatever their order.
      const orderSensitive =
        node.sublink === 'array' ||
        node.sublink === 'any' ||
        node.sublink === 'all' ||
        (!!node.rows.limit && node.sublink !== 'exists')
      // An ANY the server may hash reads on past its match, which rows that compute nothing as
      // they are read have nothing to fail at. The evaluator's own choice is the hashed plan, the
      // server's only one for rows few enough; otherwise whether the match has been found tells a
      // failure that parts the plans.
      const hashed = node.sublink === 'any' ? node.combine?.hashed : undefined
      const drains = !!hashed && computesPerRow(node.rows)
      const matched =
        drains && (hashed === 'unmodelled' || !chosen) ? fresh('sublink_matched') : null
      if (matched) bindings.declare(matched, 'CheckOutcome', proceeds)
      // A failure past where a plan that stops early stops is computed only by a plan that reads
      // on: the result is then the plan's, or, where which plans the server has is not modelled,
      // not computed.
      const leaveLate = (past: string, unmodelled: boolean): void => {
        const nullness = fresh('sublink_late_nullness'),
          failed = fresh('sublink_late')
        bindings.when(isFalse(invoke('case_guard_takes', past)), (late) => {
          late.let(
            nullness,
            invoke(`${prefix}_is_null`, ownedOperand({ name: result, type: node.type })),
          )
          late.let(failed, invoke('check_from_bool', nullness))
          late.when(invoke('case_guard_stops', failed), (open) =>
            open.assign(
              result,
              unmodelled ? invoke(`${prefix}_unresolved`, int(2)) : invoke(`${prefix}_unknown`),
            ),
          )
        })
      }
      const hold = (lines: Block, values: readonly { name: string; type: string }[]): void => {
        values.forEach((value, index) => {
          if (arrayElementFamily(value.type as ArrayElementType) === null)
            throw new UnsupportedCheckRustExpression('Missing row cell carrier: ' + value.type)
          if (cellTypes[index] === undefined) cellTypes[index] = value.type
          else if (cellTypes[index] !== value.type)
            throw new UnsupportedCheckRustExpression('Row cell type mismatch')
          const cell = fresh('sublink_held')
          lines.let(
            cell,
            invoke(
              `array_element_from_${rustValuePrefix(rustType(value.type))}`,
              ownedOperand(value),
            ),
          )
          lines.assign(sorter!, invoke('row_buffer_push', sorter!, cell))
        })
      }
      // Below a limit, a row past the offset reaches the consumer, and the scan ends once the rows
      // reaching it make the count.
      const deliver = (lines: Block, targets: readonly { name: string; type: string }[]) => {
        if (!limit) return consumeRow(lines, targets)
        const row = block()
        consumeRow(row, targets)
        lines.assign(limit.position, invoke('limit_position_next', limit.position))
        lines.when(invoke('limit_reached', limit.position, limit.offset, limit.count), (reached) =>
          reached.assign(scanning, stopped),
        )
        lines.when(invoke('limit_passes', limit.position, limit.offset), row)
      }
      // What a row that passes the filter does: compute the targets, then feed the consumer, or
      // hold them with the keys' extra values for the sort.
      const consume = (set: RowSet): Step[] => {
        const steps: Step[] = []
        const targets: { name: string; type: string }[] = []
        const extras = set === node.rows ? (order?.extras ?? []) : []
        const waiting = set.expandAfterSort ? set.expand!.column : null
        const postponedSet = new Set(set.postponed ?? [])
        set.targets.forEach((target, index) =>
          steps.push((lines) => {
            if (
              (waiting && target.kind === 'input' && target.name === waiting.name) ||
              postponedSet.has(index)
            ) {
              const absent = fresh('sublink_unexpanded')
              const type =
                waiting && target.kind === 'input' && target.name === waiting.name
                  ? waiting.type
                  : irType(target)
              if (type === null)
                throw new UnsupportedCheckRustExpression('Missing postponed target type')
              lines.let(absent, invoke(`${rustValuePrefix(rustType(type))}_null`))
              targets.push({ name: absent, type })
              return
            }
            const value = emitScalar(rowsScope, target, lines, used)
            targets.push(value)
            stopOn(value, lines)
          }),
        )
        if (waiting || postponedSet.size > 0)
          for (const column of set.columns)
            steps.push((lines) =>
              targets.push(emitScalar(rowsScope, { kind: 'input', ...column }, lines, used)),
            )
        for (const target of extras)
          steps.push((lines) => {
            const value = emitScalar(rowsScope, target, lines, used)
            targets.push(value)
            stopOn(value, lines)
          })
        for (const junk of set.junk ?? [])
          steps.push((lines) => stopOn(emitScalar(rowsScope, junk, lines, used), lines))
        steps.push((lines) => {
          const feed = (target: Block): void =>
            sorter ? hold(target, targets) : deliver(target, targets)
          const past = pasts.get(set)
          if (!past) return feed(lines)
          // Only the first row is fed on; the plan that stops there is the evaluator's own choice,
          // or the server's only one.
          if (set.firstOnly)
            return lines.when(invoke('case_guard_takes', past), (first) => {
              feed(first)
              first.assign(past, stopped)
              if (chosen || !set.lazy) first.assign(scanning, stopped)
            })
          feed(lines)
          lines.assign(past, stopped)
        })
        return steps
      }
      const consumeRow = (
        lines: Block,
        targets: readonly { name: string; type: string }[],
      ): void => {
        {
          // A set operation's arm holds every row it yields, each cell in turn.
          if (collecting) {
            targets.forEach((value, index) => {
              if (arrayElementFamily(value.type as ArrayElementType) === null)
                throw new UnsupportedCheckRustExpression('Missing row cell carrier: ' + value.type)
              if (collecting.types[index] === undefined) collecting.types[index] = value.type
              else if (collecting.types[index] !== value.type)
                throw new UnsupportedCheckRustExpression('Row cell type mismatch')
              const cell = fresh('setop_cell')
              lines.let(
                cell,
                invoke(
                  `array_element_from_${rustValuePrefix(rustType(value.type))}`,
                  ownedOperand(value),
                ),
              )
              lines.assign(collecting.buffer, invoke('row_buffer_push', collecting.buffer, cell))
            })
            return
          }
          if (node.sublink === 'exists') {
            lines.assign(result, invoke('make_bool_value', bool(true)))
            stopAll(lines)
            return
          }
          if (node.sublink === 'rowcompare') {
            const combine = node.combine
            if (!combine) throw new UnsupportedCheckRustExpression('Missing sublink comparison')
            const violation = fresh('sublink_violation')
            lines.let(violation, invoke('sublink_cardinality_violation'))
            lines.when(
              invoke('case_guard_takes', flag),
              (second) => {
                second.assign(result, invoke(fromGuard, violation))
                stopAll(second)
              },
              (first) => {
                first.assign(flag, proceeds)
                if (node.initPlan) {
                  for (const [index, input] of combine.inputs.entries()) {
                    const cell = held.get(input)
                    if (!cell) continue
                    if (targets[index]!.type !== cell.type)
                      throw new UnsupportedCheckRustExpression('Row cell type mismatch')
                    first.assign(cell.name, ownedOperand(targets[index]!))
                  }
                  return
                }
                // A subplan compares the first row as it is read, before it reads the next.
                targets.forEach((target, index) => bindLocal(combine.inputs[index]!, target))
                const comparison = emitScalar(rowsScope, combine.comparison, first, used)
                first.assign(result, ownedOperand(comparison))
                stopOn({ name: result, type: node.type }, first)
              },
            )
            return
          }
          const value = targets[0]!
          if (node.sublink === 'expr') {
            const violation = fresh('sublink_violation')
            lines.let(violation, invoke('sublink_cardinality_violation'))
            lines.when(
              invoke('case_guard_takes', flag),
              (second) => {
                second.assign(result, invoke(fromGuard, violation))
                stopAll(second)
              },
              (first) => {
                first.assign(result, ownedOperand(value))
                first.assign(flag, proceeds)
              },
            )
            return
          }
          if (node.sublink === 'array') {
            const element = fresh('sublink_element')
            lines.let(
              element,
              invoke(
                `array_element_from_${rustValuePrefix(rustType(value.type))}`,
                ownedOperand(value),
              ),
            )
            lines.assign(builder!, invoke('append_array_argument', builder!, element))
            return
          }
          if (!node.combine) throw new UnsupportedCheckRustExpression('Missing sublink comparison')
          targets.forEach((target, index) => bindLocal(node.combine!.inputs[index]!, target))
          // Past the match a row is only read, as a hashed plan reads it into its table.
          const compared = drains ? block() : lines
          const comparison = emitScalar(rowsScope, node.combine.comparison, compared, used)
          const outcome = fresh('sublink_comparison'),
            decisive = fresh('sublink_decisive'),
            nullness = fresh('sublink_null_row'),
            absent = fresh('sublink_absent')
          // ANY stops at the first true row and ALL at the first false one; a NULL row only
          // decides the result when no row does.
          compared.let(outcome, invoke('check_from_bool', comparison.name))
          compared.let(decisive, node.sublink === 'any' ? outcome : invoke('not_finish', outcome))
          compared.let(nullness, invoke('bool_is_null', comparison.name))
          compared.let(absent, invoke('check_from_bool', nullness))
          compared.when(
            invoke('case_guard_stops', outcome),
            (stops) => {
              stops.assign(result, invoke('bool_from_check', outcome))
              stopAll(stops)
            },
            elseWhen(
              invoke('case_guard_takes', decisive),
              (decided) => {
                decided.assign(result, invoke('make_bool_value', bool(node.sublink === 'any')))
                if (!drains) return stopAll(decided)
                decided.assign(running, stopped)
                if (matched) decided.assign(matched, stopped)
              },
              elseWhen(invoke('case_guard_takes', absent), (nullRow) =>
                nullRow.assign(flag, proceeds),
              ),
            ),
          )
          if (drains) lines.when(invoke('case_guard_takes', running), compared)
        }
      }
      // A set-returning call's rows, fetched one at a time while the consumer wants another,
      // each bound to the call's column before the body runs.
      const functionRows =
        (source: FunctionRows, column: { name: string; type: string }, body: () => Step[]): Step =>
        (lines) => {
          if (source.kind === 'series') {
            const prefix = source.type === 'pg_catalog.int4' ? 'int4' : 'int8'
            const start = emitScalar(rowsScope, source.start, lines, used),
              finish = emitScalar(rowsScope, source.finish, lines, used),
              step = emitScalar(rowsScope, source.step, lines, used)
            if ([start, finish, step].some((value) => value.type !== source.type))
              throw new UnsupportedCheckRustExpression('Series argument type mismatch')
            const current = fresh('sublink_series')
            lines.declare(
              current,
              rustType(source.type),
              invoke(`series_${prefix}_start`, start.name, finish.name, step.name),
            )
            stopOn({ name: current, type: source.type }, lines)
            bindLocal(column.name, { name: current, type: source.type })
            lines.loop(invoke(`row_series_${prefix}_more`, scanning, current), (series) => {
              series.append(nest(body()))
              series.assign(
                current,
                invoke(`series_${prefix}_next`, current, finish.name, step.name),
              )
            })
            return
          }
          const array = emitScalar(rowsScope, source.array, lines, used)
          if (!array.type.startsWith('array:'))
            throw new UnsupportedCheckRustExpression('Unnest needs an array')
          const count = fresh('sublink_count'),
            index = fresh('sublink_index'),
            element = fresh('sublink_cell'),
            value = fresh('sublink_unnested')
          const prefix = rustValuePrefix(rustType(column.type))
          lines.let(count, invoke('array_flat_count', ownedOperand(array)))
          stopOn({ name: count, type: 'pg_catalog.int4' }, lines)
          const zero = fresh('sublink_zero')
          lines.let(zero, invoke('make_int4_value', int(0)))
          lines.declare(index, 'Int4Value', zero)
          lines.loop(invoke('row_index_more', scanning, index, count), (rows) => {
            rows.let(element, invoke('array_flat_element', ownedOperand(array), index))
            rows.let(value, invoke(`array_element_to_${prefix}`, element))
            stopOn({ name: value, type: column.type }, rows)
            bindLocal(column.name, { name: value, type: column.type })
            rows.when(invoke('case_guard_takes', scanning), nest(body()))
            rows.assign(index, invoke('array_text_next_index', index))
          })
        }
      // Each aggregate's state, and whether it has a value yet, as the executor keeps them.
      const aggregates = (node.rows.aggregates ?? []).map((aggregation) => {
        const state = fresh('sublink_state'),
          empty = fresh('sublink_empty')
        const stateType = rustType(aggregation.state)
        const initial = aggregation.initial
          ? ownedOperand(emitScalar(rowsScope, aggregation.initial, bindings, used))
          : invoke(`${rustValuePrefix(stateType)}_null`)
        bindings.declare(state, stateType, initial)
        if (aggregation.transition.strict && !aggregation.initial)
          bindings.declare(empty, 'CheckOutcome', proceeds)
        return { aggregation, state, empty }
      })
      // One row advances every aggregate in turn: a strict transition skips a NULL argument and
      // takes the first argument as a state with no value yet, and keeps a NULL state.
      const advance = (): Step[] =>
        aggregates.map(({ aggregation, state, empty }) => (lines) => {
          const values = aggregation.arguments.map((argument) => {
            const value = emitScalar(rowsScope, argument, lines, used)
            stopOn(value, lines)
            return value
          })
          const stateInput = fresh('sublink_state_input')
          const argumentInputs = values.map(() => fresh('sublink_argument'))
          bindLocal(stateInput, { name: state, type: aggregation.state })
          values.forEach((value, index) => bindLocal(argumentInputs[index]!, value))
          const step = block()
          const next = emitScalar(
            rowsScope,
            {
              kind: 'call',
              call: aggregation.transition.call,
              operands: [
                { kind: 'input', name: stateInput, type: aggregation.state },
                ...values.map((value, index): EvalExpression => ({
                  kind: 'input',
                  name: argumentInputs[index]!,
                  type: value.type as ScalarType,
                })),
              ],
            },
            step,
            used,
          )
          step.assign(state, ownedOperand(next))
          if (!aggregation.transition.strict) {
            lines.append(step)
            stopOn({ name: state, type: aggregation.state }, lines)
            return
          }
          const stateNull = fresh('sublink_state_null'),
            stateNullness = fresh('sublink_state_nullness')
          const advanced = blockOf((advancing) => {
            advancing.let(
              stateNullness,
              invoke(`${rustValuePrefix(rustType(aggregation.state))}_is_null`, cloned(state)),
            )
            advancing.let(stateNull, invoke('check_from_bool', stateNullness))
            advancing.when(isFalse(invoke('case_guard_takes', stateNull)), step)
          })
          let body = aggregation.initial
            ? advanced
            : blockOf((choosing) =>
                choosing.when(
                  invoke('case_guard_takes', empty),
                  (first) => {
                    first.assign(state, ownedOperand(values[0]!))
                    first.assign(empty, stopped)
                  },
                  advanced,
                ),
              )
          for (const value of [...values].reverse()) {
            const absent = fresh('sublink_argument_null'),
              nullness = fresh('sublink_argument_nullness'),
              inner = body
            body = blockOf((present) => {
              present.let(
                nullness,
                invoke(`${rustValuePrefix(rustType(value.type))}_is_null`, ownedOperand(value)),
              )
              present.let(absent, invoke('check_from_bool', nullness))
              present.when(isFalse(invoke('case_guard_takes', absent)), inner)
            })
          }
          lines.append(body)
          stopOn({ name: state, type: aggregation.state }, lines)
        })
      // A source row that passes the filter advances the aggregates, or is expanded, when an
      // output returns a set, and consumed.
      const passing = (set: RowSet): Step[] =>
        aggregates.length
          ? advance()
          : set.expand && !set.expandAfterSort
            ? [functionRows(set.expand.source, set.expand.column, () => consume(set))]
            : consume(set)
      // An aggregating query's one row: each aggregate's final value, then the outputs over them.
      const finish = (): Step[] => [
        (lines) => {
          for (const { aggregation, state } of aggregates) {
            let value = { name: state, type: aggregation.state as string }
            if (aggregation.final) {
              const stateInput = fresh('sublink_final_input')
              bindLocal(stateInput, value)
              value = emitScalar(
                rowsScope,
                {
                  kind: 'call',
                  call: aggregation.final.call,
                  operands: [{ kind: 'input', name: stateInput, type: aggregation.state }],
                },
                lines,
                used,
              )
            }
            if (value.type !== aggregation.type)
              throw new UnsupportedCheckRustExpression('Aggregate result type mismatch')
            stopOn(value, lines)
            bindLocal(aggregation.name, value)
          }
        },
        ...consume(node.rows),
      ]
      const rowBody = (set: RowSet): Step[] => {
        if (!set.filter) return passing(set)
        const filter = set.filter
        return [
          (lines) => {
            const value = emitScalar(rowsScope, filter, lines, used)
            const guard = fresh('sublink_filter')
            lines.let(guard, invoke('check_from_bool', value.name))
            lines.when(invoke('case_guard_stops', guard), (stops) => {
              stops.assign(result, invoke(fromGuard, guard))
              stopAll(stops)
            })
            lines.when(invoke('case_guard_takes', guard), nest(passing(set)))
          },
        ]
      }
      // A set's rows in order: its written rows or its call's, each arm's in turn, or a set
      // operation's. `visible`: whether the consumer reads the order they come in.
      const scan = (set: RowSet, visible: boolean): void => {
        if (set.union) {
          for (const arm of set.union) scan(arm, visible && !set.order)
          return
        }
        if (set.setOperation) return scanSetOperation(set, visible && !set.order)
        // A late failure parts the plans, but the evaluator's own choice of one plan decides it.
        const parting = !!set.lazy && !chosen
        const past = set.firstOnly || parting ? fresh('sublink_past') : null
        if (past) {
          bindings.declare(past, 'CheckOutcome', proceeds)
          pasts.set(set, past)
        }
        if (set.oneTimeFilter) {
          const oneTime = set.oneTimeFilter
          bindings.when(invoke('case_guard_takes', scanning), (gated) => {
            const value = emitScalar(rowsScope, oneTime, gated, used)
            const guard = fresh('sublink_onetime')
            gated.let(guard, invoke('check_from_bool', value.name))
            gated.when(invoke('case_guard_stops', guard), (stops) => {
              stops.assign(result, invoke(fromGuard, guard))
              stopAll(stops)
            })
            gated.when(invoke('case_guard_takes', guard), (passes) => scanRows(set, passes))
          })
        } else {
          scanRows(set, bindings)
        }
        if (past && parting) leaveLate(past, false)
      }
      const scanRows = (set: RowSet, target: Block): void => {
        const source = set.source
        if (source.kind === 'rows')
          for (const row of source.rows) {
            const steps: Step[] = set.columns.map((column, index) => (lines) => {
              const value = emitScalar(rowsScope, row[index]!, lines, used)
              if (value.type !== column.type)
                throw new UnsupportedCheckRustExpression('Row column type mismatch')
              bindLocal(column.name, value)
              stopOn(value, lines)
            })
            steps.push(...rowBody(set))
            target.when(invoke('case_guard_takes', scanning), nest(steps))
          }
        else {
          const lines = block()
          functionRows(source, set.columns[0]!, () => rowBody(set))(lines)
          target.append(lines)
        }
      }
      // Two rows compared key by key until one orders them: each key's cells are fetched from
      // the left row and the right, NULLs placed by the key, two values by its comparison's sign,
      // reversed for a descending key. `compared` takes the sign, and `level`, where given, how
      // many leading keys the rows share, which tells rows that differ only past the keys ORDER BY
      // wrote from rows it orders.
      const compareRows = (
        keys: readonly SortKey[],
        cellOf: (cell: number) => number,
        types: readonly string[],
        fetch: (cell: number, right: boolean) => Call,
        compared: string,
        level: string | null,
      ): Block => {
        const chain = (index: number): Block => {
          const key = keys[index]!
          const cell = cellOf(key.cell)
          if (types[cell] !== key.type)
            throw new UnsupportedCheckRustExpression('Sort key type mismatch')
          const left = fresh('sublink_sort_left'),
            right = fresh('sublink_sort_right'),
            pair = fresh('sublink_sort_pair'),
            outcome = fresh('sublink_sort_key')
          const leftValue = fresh('sublink_sort_left_value'),
            rightValue = fresh('sublink_sort_right_value')
          const prefix = rustValuePrefix(rustType(key.type))
          const scalar = block()
          scalar.let(leftValue, invoke(`array_element_to_${prefix}`, left))
          scalar.let(rightValue, invoke(`array_element_to_${prefix}`, right))
          bindLocal(key.inputs[0], { name: leftValue, type: key.type })
          bindLocal(key.inputs[1], { name: rightValue, type: key.type })
          // Sorting reads each comparison's sign alone, reversed for a descending key.
          if (key.comparison.kind === 'call') signCalls.add(key.comparison.call)
          const value = emitScalar(rowsScope, key.comparison, scalar, used)
          if (value.type !== 'pg_catalog.int4')
            throw new UnsupportedCheckRustExpression('Sort comparison must return int4')
          scalar.assign(
            outcome,
            key.descending ? invoke('row_sort_reverse', value.name) : value.name,
          )
          return blockOf((keyed) => {
            keyed.let(left, fetch(cell, false))
            keyed.let(right, fetch(cell, true))
            keyed.let(
              pair,
              invoke('row_sort_null_pair', cloned(left), cloned(right), bool(key.nullsFirst)),
            )
            keyed.declare(outcome, 'Int4Value', pair)
            keyed.when(invoke('array_pair_requires_scalar', pair), scalar)
            keyed.assign(compared, outcome)
            keyed.when(invoke('row_sort_equal', compared), (equal) => {
              if (level !== null) equal.assign(level, invoke('make_int4_value', int(index + 1)))
              if (index + 1 < keys.length) equal.append(chain(index + 1))
            })
          })
        }
        return chain(0)
      }
      // A buffer's rows sorted by these keys, then each compared with the one before it.
      const sortBuffer = (
        buffer: string,
        keys: readonly SortKey[],
        cellOf: (cell: number) => number,
        types: readonly string[],
        lines: Block,
      ): void => {
        const zero = fresh('sublink_sort_zero'),
          compared = fresh('sublink_sort_compared'),
          level = fresh('sublink_sort_level')
        lines.assign(buffer, invoke('row_sort_begin', buffer))
        lines.let(zero, invoke('make_int4_value', int(0)))
        lines.loop(invoke('row_sort_continues', borrow(buffer)), (sorting) => {
          sorting.declare(compared, 'Int4Value', zero)
          sorting.declare(level, 'Int4Value', zero)
          sorting.when(
            invoke('row_sort_needs_pair', borrow(buffer)),
            compareRows(
              keys,
              cellOf,
              types,
              (cell, right) => invoke('row_sort_cell', borrow(buffer), int(cell), bool(right)),
              compared,
              level,
            ),
          )
          sorting.assign(buffer, invoke('row_sort_step', buffer, compared, level))
        })
        const status = fresh('sublink_sort_status')
        lines.let(status, invoke('row_sort_status', borrow(buffer)))
        stopOn({ name: status, type: 'pg_catalog.int4' }, lines)
      }
      // The rows a set operation yields, each a row of its first arm, sorted and held there.
      const yieldRows = (
        lines: Block,
        buffer: string,
        row: string,
        types: readonly string[],
      ): { name: string; type: string }[] =>
        types.map((type, index) => {
          const cell = fresh('setop_cell'),
            value = fresh('setop_value')
          lines.let(cell, invoke('row_sorted_cell', borrow(buffer), row, int(index)))
          lines.let(value, invoke(`array_element_to_${rustValuePrefix(rustType(type))}`, cell))
          return { name: value, type }
        })
      // INTERSECT and EXCEPT as nodeSetOp.c's sorted strategy runs them: the first arm's rows are
      // all read, and the second's where the first has one; each arm's rows are sorted by every
      // column, and the two merge group by group, each group of the first arm yielding its first
      // row as many times as the operation counts it, in the keys' order. The server may hash
      // instead, which yields the groups in another order and keeps a group's first row as read,
      // and for INTERSECT it reads first the arm it estimates has fewer groups, keeping that
      // arm's rows (generate_nonunion_paths). The evaluator's own choice is the sorted plan over
      // the arms as written; otherwise a result those choices change is unknown.
      const scanSetOperation = (set: RowSet, visible: boolean): void => {
        const operation = set.setOperation!
        const types = operation.keys.map((key) => key.type as string)
        const intersect = operation.operation === 'intersect'
        const command = (intersect ? 0 : 2) + (operation.all ? 1 : 0)
        const buffer = (prefix: string): string => {
          const buffer = fresh(prefix),
            empty = fresh(`${prefix}_empty`)
          bindings.let(empty, invoke('row_buffer_start', int(types.length)))
          bindings.declare(buffer, 'RowSortPayload', empty)
          return buffer
        }
        const left = buffer('setop_left'),
          right = buffer('setop_right')
        // An arm's rows, each held in its buffer; the arm's outcome is NULL where it yields them
        // all, or what stopped it.
        const fill = (arm: RowSet, held: string, lines: Block) => {
          const scanned: { buffer: string; types: string[] } = { buffer: held, types: [] }
          const collector: EvalExpression = {
            kind: 'sublink',
            type: 'pg_catalog.int4',
            sublink: 'expr',
            rows: arm,
          }
          collectors.set(collector, scanned)
          const status = emitScalar(rowsScope, collector, lines, used)
          if (scanned.types.some((type, index) => type !== types[index]))
            throw new UnsupportedCheckRustExpression('Row cell type mismatch')
          const guard = fresh('setop_arm')
          const nullness = fresh('setop_arm_nullness')
          lines.let(nullness, invoke('int4_is_null', ownedOperand(status)))
          lines.let(guard, invoke('check_from_bool', nullness))
          return guard
        }
        const stopWith = (lines: Block, guard: string): void => {
          lines.assign(result, invoke(fromGuard, guard))
          stopAll(lines)
        }
        const leaveOpen = (lines: Block): void => {
          lines.assign(result, invoke(`${prefix}_unknown`))
          stopAll(lines)
        }
        bindings.when(invoke('case_guard_takes', scanning), (lines) => {
          const first = fill(operation.arms[0], left, lines)
          if (!intersect || chosen) {
            lines.when(invoke('case_guard_stops', first), (stops) => stopWith(stops, first))
            lines.when(invoke('case_guard_takes', scanning), (reading) =>
              reading.when(isFalse(invoke('row_buffer_empty', borrow(left))), (second) => {
                const guard = fill(operation.arms[1], right, second)
                second.when(invoke('case_guard_stops', guard), (stops) => stopWith(stops, guard))
              }),
            )
            return
          }
          // Where either arm may be read first, a failure stands only where the other order
          // reaches it too: the arm read first then has a row, so the other is read.
          const second = fill(operation.arms[1], right, lines)
          lines.when(
            invoke('case_guard_stops', first),
            (failed) =>
              failed.when(
                invoke('case_guard_stops', second),
                leaveOpen,
                elseWhen(invoke('row_buffer_empty', borrow(right)), leaveOpen, (stands) =>
                  stopWith(stands, first),
                ),
              ),
            elseWhen(invoke('case_guard_stops', second), (failed) =>
              failed.when(invoke('row_buffer_empty', borrow(left)), leaveOpen, (stands) =>
                stopWith(stands, second),
              ),
            ),
          )
        })
        bindings.when(invoke('case_guard_takes', scanning), (lines) => {
          sortBuffer(left, operation.keys, (cell) => cell, types, lines)
          lines.when(invoke('case_guard_takes', scanning), (sorted) =>
            sortBuffer(right, operation.keys, (cell) => cell, types, sorted),
          )
        })
        const state = fresh('setop_state'),
          started = fresh('setop_start'),
          zero = fresh('setop_zero'),
          compared = fresh('setop_compared'),
          status = fresh('setop_status'),
          position = fresh('setop_position')
        bindings.when(invoke('case_guard_takes', scanning), (lines) => {
          lines.let(started, invoke('set_operation_start', int(command), borrow(left)))
          lines.declare(state, 'SetOpPayload', started)
          lines.let(zero, invoke('make_int4_value', int(0)))
          lines.loop(invoke('set_operation_continues', borrow(state)), (merging) => {
            merging.declare(compared, 'Int4Value', zero)
            const leftRow = fresh('setop_left_row'),
              rightRow = fresh('setop_right_row')
            const pair = blockOf((paired) => {
              paired.let(leftRow, invoke('set_operation_left', borrow(state)))
              paired.let(rightRow, invoke('set_operation_right', borrow(state)))
              paired.append(
                compareRows(
                  operation.keys,
                  (cell) => cell,
                  types,
                  (cell, fromRight) =>
                    fromRight
                      ? invoke('row_sorted_cell', borrow(right), rightRow, int(cell))
                      : invoke('row_sorted_cell', borrow(left), leftRow, int(cell)),
                  compared,
                  null,
                ),
              )
            })
            merging.when(invoke('set_operation_needs_pair', borrow(state), borrow(right)), pair)
            merging.assign(
              state,
              invoke('set_operation_step', state, borrow(left), borrow(right), compared),
            )
          })
          lines.let(status, invoke('set_operation_status', borrow(state)))
          stopOn({ name: status, type: 'pg_catalog.int4' }, lines)
          // A consumer that reads no value of the rows reads neither which row a group keeps nor,
          // reading none of their order, the order of the groups.
          if (!chosen && node.sublink !== 'exists')
            lines.when(invoke('case_guard_takes', scanning), (open) => {
              open.when(
                invoke(
                  'set_operation_ambiguous',
                  borrow(state),
                  borrow(left),
                  borrow(right),
                  bool(intersect),
                ),
                leaveOpen,
              )
              if (visible) open.when(invoke('set_operation_order_open', borrow(state)), leaveOpen)
            })
          lines.declare(position, 'Int4Value', zero)
          lines.loop(invoke('set_operation_more', scanning, position, borrow(state)), (rows) => {
            // EXISTS reads only that a row arrives, unless a sort holds the row first.
            let values: { name: string; type: string }[] = []
            if (sorter || node.sublink !== 'exists') {
              const row = fresh('setop_row')
              rows.let(row, invoke('set_operation_row', borrow(state), position))
              values = yieldRows(rows, left, row, types)
            }
            if (sorter) hold(rows, values)
            else deliver(rows, values)
            rows.assign(position, invoke('array_text_next_index', position))
          })
        })
      }
      // The held rows sorted, each comparison computed key by key until one orders the two rows,
      // then fed to the consumer in that order.
      const sortRows = (): void => {
        const keys = order!.keys
        const width = outputWidth(node.rows)
        if (cellTypes.length !== width + shift + order!.extras.length)
          throw new UnsupportedCheckRustExpression('Missing sorted row cells')
        const lines = block()
        sortBuffer(sorter!, keys, cellOf, cellTypes, lines)
        const zero = fresh('sublink_sort_zero')
        lines.let(zero, invoke('make_int4_value', int(0)))
        // The server's plan need not leave rows that tie in this sort's order, nor keep the
        // same one of the rows DISTINCT makes one. A consumer that reads their order, or a value
        // of the one kept, then reads what the plan chose. EXISTS reads neither, even below a
        // limit, which passes on as many rows whatever their order. DISTINCT ON keeps the first
        // of the rows its keys make one, in the order every key gives them, which leaves open
        // only which of the rows tying on every key comes first.
        const distinct = order!.distinct
        const on = distinct?.on
        const open: Call[] = []
        if (rowOrder !== 'sorted') {
          if (on !== undefined) {
            if (node.sublink !== 'exists')
              open.push(
                invoke('row_sort_kept_ambiguous', borrow(sorter!), int(width + shift), int(on)),
              )
          } else {
            if (distinct ? node.sublink !== 'exists' : orderSensitive)
              open.push(invoke('row_sort_ambiguous', borrow(sorter!), int(width + shift)))
            if (distinct && orderSensitive)
              open.push(invoke('row_sort_order_open', borrow(sorter!), int(distinct.written)))
          }
        }
        // Only a sort that ended with every row in place has ties to read; one that failed or
        // waited keeps the result it stopped with.
        if (open.length)
          lines.when(invoke('case_guard_takes', scanning), (sorted) => {
            for (const condition of open)
              sorted.when(condition, (unknown) => {
                unknown.assign(result, invoke(`${prefix}_unknown`))
                stopAll(unknown)
              })
          })
        const position = fresh('sublink_sorted_position')
        const body = block()
        // EXISTS reads only that a row arrives.
        const read = node.sublink === 'exists' ? 0 : width
        const fetch = (index: number, type: string): { name: string; type: string } => {
          const cell = fresh('sublink_sorted_cell'),
            value = fresh('sublink_sorted_value')
          body.let(cell, invoke('row_sorted_cell', borrow(sorter!), position, int(index)))
          body.let(value, invoke(`array_element_to_${rustValuePrefix(rustType(type))}`, cell))
          return { name: value, type }
        }
        const waiting = node.rows.expandAfterSort ? node.rows.expand! : null
        const postponedSet = new Set(node.rows.postponed ?? [])
        const isPostponed = (index: number): boolean => {
          const target = node.rows.targets[index]!
          return (
            postponedSet.has(index) ||
            (!!waiting && target.kind === 'input' && target.name === waiting.column.name)
          )
        }
        const values = cellTypes
          .slice(0, read)
          .map((type, index) => (isPostponed(index) ? null : fetch(index, type)))
        if (!waiting && postponedSet.size === 0)
          deliver(body, values as { name: string; type: string }[])
        else {
          // The row's columns come back for postponed outputs (set-returning, volatile, or
          // expensive expressions), evaluated only for rows the consumer reaches.
          node.rows.columns.forEach((column, index) =>
            bindLocal(column.name, fetch(width + index, column.type)),
          )
          const emitPostponed = (): Step[] => {
            const completed: ({ name: string; type: string } | null)[] = [...values]
            const steps: Step[] = []
            values.forEach((value, index) => {
              if (value !== null) return
              steps.push((lines) => {
                const computed = emitScalar(rowsScope, node.rows.targets[index]!, lines, used)
                completed[index] = computed
                stopOn(computed, lines)
              })
            })
            steps.push((lines) => deliver(lines, completed as { name: string; type: string }[]))
            return steps
          }
          if (waiting) {
            functionRows(waiting.source, waiting.column, emitPostponed)(body)
          } else {
            body.append(nest(emitPostponed()))
          }
        }
        lines.declare(position, 'Int4Value', zero)
        lines.loop(invoke('row_sorted_more', scanning, position, borrow(sorter!)), (sorted) => {
          // Under DISTINCT a row equal to the one before it is not a row of its own, nor under
          // DISTINCT ON one sharing its leading keys.
          if (on !== undefined)
            sorted.when(
              isFalse(invoke('row_sorted_repeats', borrow(sorter!), position, int(on))),
              body,
            )
          else if (distinct)
            sorted.when(isFalse(invoke('row_sorted_tie', borrow(sorter!), position)), body)
          else sorted.append(body)
          sorted.assign(position, invoke('array_text_next_index', position))
        })
        bindings.when(invoke('case_guard_takes', scanning), lines)
      }
      scan(node.rows, orderSensitive)
      if (sorter) sortRows()
      if (aggregates.length) bindings.when(invoke('case_guard_takes', running), nest(finish()))
      // An initplan's comparison runs once every row is read, over the first row's values.
      const combine = node.combine
      if (node.initPlan && combine)
        bindings.when(invoke('case_guard_takes', running), (compared) => {
          for (const [input, cell] of held) bindLocal(input, cell)
          const comparison = emitScalar(rowsScope, combine.comparison, compared, used)
          compared.assign(result, ownedOperand(comparison))
        })
      if (matched) leaveLate(matched, hashed === 'unmodelled')
      if (node.sublink === 'any' || node.sublink === 'all')
        bindings.when(invoke('case_guard_takes', running), (decided) =>
          decided.when(invoke('case_guard_takes', flag), (nullRow) =>
            nullRow.assign(result, invoke('bool_null')),
          ),
        )
      if (builder !== null) {
        const built = builder,
          finished = fresh('sublink_finished')
        bindings.when(invoke('case_guard_takes', running), (decided) => {
          decided.let(finished, invoke('finish_array_constructor', built))
          decided.assign(result, invoke('array_constructor_from_validity', finished, proceeds))
        })
      }
      return { name: result, type: node.type }
    }
    if (node.kind === 'case') {
      if (!node.branches.length) throw new UnsupportedCheckRustExpression('Expected a CASE branch')
      const kind = rustType(node.type)
      const prefix = rustValuePrefix(kind)
      const scrutineeLines = block()
      const emittedScrutinee = node.scrutinee
        ? emitScalar(scope, node.scrutinee.expression, scrutineeLines, used)
        : null
      // A constant test value may be computed in a preparation that runs under an enclosing
      // guard, while the WHENs that compare it run in the body, so the WHENs read it under a
      // name of its own, bound where the value is computed.
      const constantScrutinee =
        node.scrutinee !== undefined && constantScalarExpression(node.scrutinee.expression)
      const scrutinee =
        emittedScrutinee && constantScrutinee
          ? { name: fresh('case_scrutinee'), type: emittedScrutinee.type }
          : emittedScrutinee
      const name = fresh('case_result')
      const requirement = diagnostics.declared(name, bindings)
      bindings.declare(name, kind, invoke(`${prefix}_unknown`))
      const binding = node.scrutinee?.binding
      const branchScope =
        binding && scrutinee
          ? withLocalInput(scope, {
              name: binding,
              type: scrutinee.type,
              rustName: scrutinee.name,
              rustType: rustType(scrutinee.type),
            })
          : scope
      const undecided = undecidedChoice(
        branchScope,
        caseParts(node),
        node.branches.map((_, position) => 2 * position),
        bindings,
        used,
      )
      const branchLines = (scope: LoweringScope, position: number): Block => {
        const lines = block()
        if (position === node.branches.length) {
          const otherwise = emitScalar(scope, node.otherwise, lines, used)
          if (otherwise.type !== node.type)
            throw new UnsupportedCheckRustExpression('CASE result type mismatch')
          const reason = diagnostics.reason(otherwise, lines)
          lines.assign(name, ownedOperand(otherwise))
          if (diagnostics.enabled)
            lines.assign(requirementBinding(requirement), requirementValue(reason))
          return lines
        }
        const branch = node.branches[position]!
        const when =
          node.scrutinee?.binding && constantScalarExpression(node.scrutinee.expression)
            ? caseBoundExpression(node, branch.when)
            : branch.when
        let condition = emitScalar(scope, when, lines, used)
        if (scrutinee && node.scrutinee && !node.scrutinee.binding) {
          if (!branch.equality)
            throw new UnsupportedCheckRustExpression('Simple CASE needs equality for each WHEN')
          const equality = branch.equality
          const compared = condition
          condition = emitCall(scope, equality, [scrutinee, compared], lines)
        }
        if (condition.type !== 'pg_catalog.bool')
          throw new UnsupportedCheckRustExpression('CASE guard must return bool')
        const guard = lines.bind('case_guard', invoke('check_from_bool', condition.name))
        diagnostics.follow(guard, condition.name)
        const selectedLines = block()
        const selectedPreparation = capturePreparation(scope, (scope) =>
          emitScalar(scope, branch.then, selectedLines, used),
        )
        const selected = selectedPreparation.value
        if (selected.type !== node.type)
          throw new UnsupportedCheckRustExpression('CASE result type mismatch')
        const otherwise = capturePreparation(scope, (scope) => branchLines(scope, position + 1))
        const prepared = prepareBranches(
          scope,
          constantScalarExpression(caseBoundExpression(node, branch.when)) &&
            (!node.scrutinee || constantScalarExpression(node.scrutinee.expression)),
          lines,
          guard,
          selectedPreparation.preparation,
          otherwise.preparation,
        )
        const conditionGuard = prepared ?? guard
        // A hoisted condition's reason stays in the preparation, so the branch reports none.
        const conditionRequirement = requirementValue(
          prepared ? codeReason(-1) : diagnostics.reason(condition, lines),
        )
        const selectedRequirement = diagnostics.reason(selected, selectedLines)
        const branchBlock = block()
        if (!prepared) branchBlock.append(lines)
        undecided?.stop(position, conditionGuard, branchBlock)
        branchBlock.when(
          invoke('case_guard_stops', conditionGuard),
          (stopped) => {
            stopped.assign(
              name,
              invoke(
                prefix === 'bool' ? 'bool_from_check' : `${prefix}_from_case_guard`,
                conditionGuard,
              ),
            )
            if (diagnostics.enabled)
              stopped.assign(requirementBinding(requirement), conditionRequirement)
          },
          elseWhen(
            invoke('case_guard_takes', conditionGuard),
            (taken) => {
              taken.append(selectedLines)
              taken.assign(name, ownedOperand(selected))
              if (diagnostics.enabled)
                taken.assign(requirementBinding(requirement), requirementValue(selectedRequirement))
            },
            otherwise.value,
          ),
        )
        return branchBlock
      }
      const branches = capturePreparation(branchScope, (scope) => branchLines(scope, 0))
      if (!branches.preparation.isEmpty() && constantScrutinee) {
        // Declared for the whole function, as the preparation's branches are scopes of their own.
        const carried = rustType(scrutinee!.type)
        declareConstant(scrutinee!.name, carried, invoke(`${rustValuePrefix(carried)}_unknown`))
        scrutineeLines.assign(scrutinee!.name, ownedOperand(emittedScrutinee!))
        scope.preparation.append(scrutineeLines)
      } else {
        if (constantScrutinee && emittedScrutinee)
          scrutineeLines.let(scrutinee!.name, ownedOperand(emittedScrutinee))
        bindings.append(scrutineeLines)
      }
      scope.preparation.append(branches.preparation)
      bindings.append(branches.value)
      undecided?.probe(bindings)
      return { name, type: node.type }
    }
    throw new UnsupportedCheckRustExpression(
      `Unsupported Rust CHECK scalar: ${(node as { kind: string }).kind}`,
    )
  }

  type Emitted = { block: Block; name: string; inputs: Set<string> }
  // A CHECK's outcome read as a boolean value, unknown for the outcome's own reason.
  const booleanOutcome = (
    outcome: Emitted,
    bindings: Block,
    used: Set<string>,
  ): { name: string; type: string } => {
    bindings.append(outcome.block)
    for (const input of outcome.inputs) used.add(input)
    const result = {
      name: bindings.bind('value', invoke('bool_from_check', outcome.name)),
      type: 'pg_catalog.bool',
    }
    if (diagnostics.enabled)
      diagnostics.set(
        result.name,
        diagnostics.filtered(result, diagnostics.reference(outcome.name), bindings),
      )
    return result
  }
  const emit = (scope: LoweringScope, node: EvalBoolExpression): Emitted => {
    const value = emitWithValidity(
      scope.validity !== null && constantCheckExpression(node)
        ? { ...scope, validity: null }
        : scope,
      node,
    )
    diagnostics.outcome(value.name, diagnostics.reference(value.name), value.block)
    return value
  }
  const emitWithValidity = (scope: LoweringScope, node: EvalBoolExpression): Emitted => {
    if (node.kind === 'eval-test') {
      const operand = emit(scope, node.operand)
      const tested = fresh('test_result')
      const name = node.negated ? fresh('negated_test_result') : tested
      diagnostics.set(name, diagnostics.reference(operand.name))
      operand.block.let(tested, invoke(`is_${node.test}_finish`, operand.name))
      if (node.negated) operand.block.let(name, invoke('not_finish', tested))
      return { block: operand.block, name, inputs: operand.inputs }
    }
    if (node.kind === 'eval-boolean-logic') {
      if (node.operation === 'not') {
        if (node.operands.length !== 1)
          throw new UnsupportedCheckRustExpression('Expected unary NOT')
        const operand = emit(scope, node.operands[0]!)
        const name = fresh('not_result')
        diagnostics.set(name, diagnostics.reference(operand.name))
        operand.block.let(name, invoke('not_finish', operand.name))
        return { block: operand.block, name, inputs: operand.inputs }
      }
      if (node.operands.length !== 2)
        throw new UnsupportedCheckRustExpression('Expected binary Boolean operation')
      const operand = (scope: LoweringScope, expression: EvalBoolExpression): Emitted =>
        expression.kind === 'eval-scalar' && expression.expression.kind === 'call'
          ? emit(scope, {
              ...expression,
              expression: { ...expression.expression, strictNull: true },
            })
          : emit(scope, expression)
      const left = operand(scope, node.operands[0]!)
      const name = fresh(node.operation === 'and' ? 'and_result' : 'or_result')
      const outerValidity = scope.validity
      const rightValidity = outerValidity && !scope.preparing ? fresh('array_right_validity') : null
      const rightPreparation = capturePreparation(
        rightValidity ? { ...scope, validity: rightValidity } : scope,
        (scope) => operand(scope, node.operands[1]!),
      )
      const right = rightPreparation.value
      const stop = node.operation === 'and' ? 'and_stops' : 'or_stops'
      const finish = node.operation === 'and' ? 'and_finish' : 'or_finish'
      let leftName = left.name
      let leftLines = left.block
      if (!rightPreparation.preparation.isEmpty() && constantCheckExpression(node.operands[0]!)) {
        // The right operand's preparation runs only when the hoisted left operand does not
        // already decide the result.
        const guard = preparedGuard(scope, left.block, left.name)
        leftName = guard
        leftLines = block()
        scope.preparation.when(isFalse(invoke('case_guard_stops', guard)), (running) =>
          running.when(isFalse(invoke(stop, guard)), rightPreparation.preparation),
        )
      } else scope.preparation.append(rightPreparation.preparation)
      const decided = leftName
      const rightLines = block()
      if (rightValidity) {
        const start = rightLines.bind('array_right_start', invoke('make_bool_value', bool(true)))
        rightLines.declare(rightValidity, 'CheckOutcome', invoke('check_from_bool', start))
      }
      rightLines.append(right.block)
      if (rightValidity && outerValidity) {
        const possible = fresh('array_right_possible')
        rightLines.when(
          invoke('array_validity_unknown', decided),
          (unknown) => {
            unknown.let(possible, invoke('array_validity_possible_under', rightValidity, decided))
            unknown.assign(outerValidity, invoke('array_validity_finish', outerValidity, possible))
            appendValidityRequirement(
              outerValidity,
              possible,
              diagnostics.reference(rightValidity),
              unknown,
            )
          },
          (known) => {
            known.assign(
              outerValidity,
              invoke('array_validity_finish', outerValidity, rightValidity),
            )
            appendValidityRequirement(
              outerValidity,
              rightValidity,
              diagnostics.reference(rightValidity),
              known,
            )
          },
        )
      }
      const diagnosticLines = block()
      const leftRequirement = diagnostics.enabled
        ? bindingReason(fresh('left_requirement'))
        : codeReason(0)
      if (diagnostics.enabled)
        diagnosticLines.let(
          requirementBinding(leftRequirement),
          invoke(
            'check_requirement_for_outcome',
            decided,
            reasonOperand(
              decided === left.name ? diagnostics.reference(left.name) : codeReason(-1),
            ),
          ),
        )
      const requirement = diagnostics.declared(name, diagnosticLines, leftRequirement)
      if (diagnostics.enabled)
        rightLines.assign(
          requirementBinding(requirement),
          invoke(
            'check_requirement_merge',
            reasonOperand(leftRequirement),
            reasonOperand(diagnostics.reference(right.name)),
          ),
        )
      const lines = block()
      lines.append(leftLines)
      lines.append(diagnosticLines)
      lines.declare(name, 'CheckOutcome', decided)
      lines.when(isFalse(invoke(stop, decided)), (undecided) => {
        undecided.append(rightLines)
        undecided.assign(name, invoke(finish, decided, right.name))
      })
      return { block: lines, name, inputs: new Set([...left.inputs, ...right.inputs]) }
    }
    if (node.kind === 'eval-case') {
      if (node.branches.length === 0)
        throw new UnsupportedCheckRustExpression('Expected a CASE branch')
      const name = fresh('case_result')
      const lines = block()
      const requirement = diagnostics.declared(name, lines)
      const used = new Set<string>()
      const undecided = undecidedChoice(
        scope,
        caseParts(node),
        node.branches.map((_, position) => 2 * position),
        lines,
        used,
      )
      const branchLines = (scope: LoweringScope, position: number): Block => {
        if (position === node.branches.length) {
          const otherwise = emit(scope, node.otherwise)
          for (const input of otherwise.inputs) used.add(input)
          otherwise.block.assign(name, otherwise.name)
          if (diagnostics.enabled)
            otherwise.block.assign(
              requirementBinding(requirement),
              requirementValue(diagnostics.reference(otherwise.name)),
            )
          return otherwise.block
        }
        const branch = node.branches[position]!
        const condition = emit(scope, branch.when)
        const selectedPreparation = capturePreparation(scope, (scope) => emit(scope, branch.then))
        const selected = selectedPreparation.value
        const otherwise = capturePreparation(scope, (scope) => branchLines(scope, position + 1))
        for (const input of condition.inputs) used.add(input)
        for (const input of selected.inputs) used.add(input)
        const prepared = prepareBranches(
          scope,
          constantCheckExpression(branch.when),
          condition.block,
          condition.name,
          selectedPreparation.preparation,
          otherwise.preparation,
        )
        const guard = prepared ?? condition.name
        const branchBlock = block()
        if (!prepared) branchBlock.append(condition.block)
        undecided?.stop(position, guard, branchBlock)
        branchBlock.when(
          invoke('case_guard_stops', guard),
          (stopped) => {
            stopped.assign(name, guard)
            if (diagnostics.enabled)
              stopped.assign(
                requirementBinding(requirement),
                // A hoisted condition's reason stays in the preparation.
                requirementValue(prepared ? codeReason(-1) : diagnostics.reference(condition.name)),
              )
          },
          elseWhen(
            invoke('case_guard_takes', guard),
            (taken) => {
              taken.append(selected.block)
              taken.assign(name, selected.name)
              if (diagnostics.enabled)
                taken.assign(
                  requirementBinding(requirement),
                  requirementValue(diagnostics.reference(selected.name)),
                )
            },
            otherwise.value,
          ),
        )
        return branchBlock
      }
      lines.declare(name, 'CheckOutcome', invoke('check_unknown'))
      lines.append(branchLines(scope, 0))
      undecided?.probe(lines)
      return { block: lines, name, inputs: used }
    }
    if (node.kind === 'eval-scalar' || node.kind === 'certain') {
      const used = new Set<string>()
      const lines = block()
      const result = emitScalar(
        scope,
        node.kind === 'certain'
          ? { kind: 'certain', expression: node.expression }
          : node.expression,
        lines,
        used,
      )
      if (result.type !== 'pg_catalog.bool')
        throw new UnsupportedCheckRustExpression(
          node.kind === 'certain'
            ? 'A Rust CHECK constant must be bool'
            : 'A Rust CHECK scalar must return bool',
        )
      const name = fresh(node.kind === 'certain' ? 'constant_result' : 'scalar_result')
      diagnostics.set(name, diagnostics.reason(result, lines))
      lines.let(name, invoke('check_from_bool', result.name))
      return { block: lines, name, inputs: used }
    }
    if (node.kind === 'parse-error') {
      const { literals, ...failure } = node
      // The parser computes the literals first, each to a value whose NULL-ness is never NULL,
      // so only a failure among them stops it before the error.
      if (literals?.length)
        return emit(scope, {
          kind: 'eval-scalar',
          expression: {
            kind: 'case',
            type: 'pg_catalog.bool',
            branches: literals.map((literal) => ({
              when: {
                kind: 'null-test',
                type: 'pg_catalog.bool',
                negated: false,
                operand: {
                  kind: 'null-test',
                  type: 'pg_catalog.bool',
                  negated: false,
                  datum: true,
                  operand: literal,
                },
              },
              then: {
                kind: 'certain',
                expression: { kind: 'boolean', type: 'pg_catalog.bool', value: null },
              },
            })),
            otherwise: { kind: 'check', type: 'pg_catalog.bool', expression: failure },
          },
        })
      const name = fresh('parse_error_result')
      const lines = block()
      lines.let(name, invoke('check_sql_error', int(parseInt(node.state, 36)), str(node.message)))
      return { block: lines, name, inputs: new Set() }
    }
    if (node.kind === 'uncertain') {
      if ('refused' in node && node.refused !== undefined)
        throw new UnsupportedCheckRustExpression(node.refused)
      const name = fresh('unknown_result')
      if (node.preparation !== 'runtime') prepareOpaque(scope, node.reason === 'context' ? 1 : 2)
      // An unbound expression is unimplemented unless its binder found it needs database context.
      const lines = block()
      lines.let(name, invoke('check_unresolved', int(node.reason === 'context' ? 1 : 2)))
      if (node.reason === 'context' && node.requirement !== undefined)
        diagnostics.set(name, codeReason(node.requirement))
      return { block: lines, name, inputs: new Set() }
    }
    throw new UnsupportedCheckRustExpression(
      `Unsupported Rust CHECK expression: ${(node as { kind: string }).kind}`,
    )
  }

  // An entry of a body: what the body derives from settings comes first, and the entry takes the
  // settings either names after its inputs.
  const settingsOf = (
    body: Block,
    tail: Value,
  ): { statements: RustStatement[]; settings: SettingName[] } => {
    let statements = usedStatements(body.statements(), tail)
    // A derived value is bound after those it is itself derived from.
    for (const { name, value } of [...derivedSettings.values()].reverse())
      if (usedNames(statements, tail).has(name))
        statements = [...blockOf((line) => line.let(name, value)).statements(), ...statements]
    const names = usedNames(statements, tail)
    return { statements, settings: settingNames.filter((name) => names.has(settingBinding(name))) }
  }
  const settingParameters = (names: readonly SettingName[]) =>
    names.map((name) => ({ name: settingBinding(name), type: settingParameter(name).type }))
  const entryParameters = (names: ReadonlySet<string>): { name: string; type: string }[] =>
    ordered(names).map((item) => ({ name: item.rustName, type: item.rustType }))
  const validityStart = fresh('expression_validity_start')
  const validity = fresh('expression_validity')
  const validityDiagnosticLines = block()
  const validityRequirement = diagnostics.declared(validity, validityDiagnosticLines, codeReason(0))
  if (valueEntry) {
    if (expression.kind !== 'eval-scalar' || preparationOnly)
      throw new UnsupportedCheckRustExpression('A Rust value entry needs a bound scalar')
    const used = new Set<string>()
    const bindings = block()
    readParsedLiterals(expression, used)
    const result = emitScalar({ ...rootScope, validity }, expression.expression, bindings, used)
    if (result.type !== valueEntry.type)
      throw new UnsupportedCheckRustExpression(
        `A Rust value entry of ${valueEntry.type} computed ${result.type}`,
      )
    // The requirement the value's evaluation tracks, kept beside the value as a CHECK keeps its own.
    const requirement = diagnostics.enabled ? fresh('entry_requirement') : null
    const valueReason = diagnostics.reason(result, bindings)
    const valueType = rustType(result.type)
    const fromGuard = `${rustValuePrefix(valueType)}_from_case_guard`
    const resultName = fresh('entry_result')
    const valueNull = fresh('entry_value_null')
    const valueState = fresh('entry_value_state')
    const merged = fresh('entry_validity')
    // The CHECK entry's own merge, over the value's state: an unimplemented value outranks a
    // validity that is only unknown, any other stopping validity replaces the value, and a value
    // that is itself unresolved or an error stops on its own.
    const evaluation = block()
    evaluation.let(validityStart, invoke('make_bool_value', bool(true)))
    evaluation.declare(validity, 'CheckOutcome', invoke('check_from_bool', validityStart))
    evaluation.append(validityDiagnosticLines)
    evaluation.append(bindings)
    evaluation.let(
      valueNull,
      invoke(
        `${rustValuePrefix(valueType)}_is_null`,
        ownedOperand({ name: result.name, type: result.type }),
      ),
    )
    evaluation.let(valueState, invoke('check_from_bool', valueNull))
    evaluation.let(merged, invoke('array_validity_result', validity, valueState))
    if (requirement !== null) {
      evaluation.assign(requirement, reasonOperand(valueReason))
      evaluation.when(invoke('case_guard_stops', validity), (stopped) =>
        stopped.assign(
          requirement,
          invoke('check_requirement_merge', reasonOperand(validityRequirement), requirement),
        ),
      )
    }
    const settle = (settled: Block): void =>
      settled.when(invoke('case_guard_stops', merged), (stopped) =>
        stopped.assign(resultName, invoke(fromGuard, merged)),
      )
    const start = fresh('preparation_start')
    const body = block()
    if (requirement !== null)
      body.declare(requirement, 'i32', invoke('check_requirement_code', int(-1)))
    // A stopped preparation is the result; otherwise the evaluation replaces it.
    if (!constantLines.isEmpty() || !literalLines.isEmpty()) {
      body.append(constantDeclarations)
      body.append(preparationDiagnosticDeclarations)
      body.let(start, invoke('make_bool_value', bool(true)))
      body.declare(preparationState, 'CheckOutcome', invoke('check_from_bool', start))
      if (domainPreparationState) body.assign(domainPreparationState, preparationState)
      body.append(literalLines)
      body.append(constantLines)
      if (domainPreparationState)
        body.assign(
          preparationState,
          invoke('array_validity_finish', domainPreparationState, preparationState),
        )
      body.declare(resultName, valueType, invoke(fromGuard, preparationState))
      if (requirement !== null) body.assign(requirement, reasonOperand(preparationRequirement))
      body.when(isFalse(invoke('case_guard_stops', preparationState)), (prepared) => {
        prepared.append(evaluation)
        prepared.assign(resultName, result.name)
        settle(prepared)
      })
    } else {
      body.append(evaluation)
      body.declare(resultName, valueType, result.name)
      settle(body)
    }
    const { statements, settings } = settingsOf(body, resultName)
    const parameters = [...entryParameters(used), ...settingParameters(settings)]
    const entry = entryFunction(entryName, parameters, valueType, statements, resultName)
    // The same evaluation again, answering with the requirement code of an unknown value, as a
    // CHECK's diagnostic entry answers for an unknown outcome.
    const requirementItems: RustFunction[] = []
    if (requirement !== null) {
      const detail = block()
      detail.append(body)
      // Only a value left unknown keeps the requirement, as a CHECK's unknown outcome does.
      const finished = diagnostics.filtered(
        { name: resultName, type: result.type },
        bindingReason(requirement),
        detail,
      )
      const tail = reasonOperand(finished)
      const explained = settingsOf(detail, tail)
      if (explained.settings.some((name) => !settings.includes(name)))
        throw new Error('A requirement turns on a setting its value does not read')
      requirementItems.push(
        entryFunction(
          valueEntry.requirementEntryName,
          parameters,
          'i32',
          explained.statements,
          tail,
        ),
      )
    }
    return {
      items: [entry, ...requirementItems, ...domainHelpers],
      sharedDeclarations: [...sharedDeclarations.values()],
      entryName,
      ...(requirementItems.length ? { requirementEntryName: valueEntry.requirementEntryName } : {}),
      inputs: ordered(used),
      settings,
      callables: [...callables],
      requiresRegex,
    }
  }
  const literalInputs = new Set<string>()
  readParsedLiterals(expression, literalInputs)
  const emitted = emit({ ...rootScope, validity }, expression)
  for (const input of literalInputs) emitted.inputs.add(input)
  const validated = fresh('validated_expression')
  const entryRequirement = diagnostics.enabled
    ? bindingReason(fresh('entry_requirement'))
    : codeReason(0)
  const entryLines = block()
  entryLines.let(validityStart, invoke('make_bool_value', bool(true)))
  entryLines.declare(validity, 'CheckOutcome', invoke('check_from_bool', validityStart))
  entryLines.append(validityDiagnosticLines)
  entryLines.append(emitted.block)
  entryLines.declare(validated, 'CheckOutcome', emitted.name)
  entryLines.when(invoke('case_guard_stops', validity), (stopped) =>
    stopped.assign(validated, invoke('array_validity_result', validity, validated)),
  )
  if (diagnostics.enabled) {
    const target = requirementBinding(entryRequirement)
    entryLines.assign(target, reasonOperand(diagnostics.reference(emitted.name)))
    entryLines.when(invoke('case_guard_stops', validity), (stopped) =>
      stopped.assign(
        target,
        invoke('check_requirement_merge', reasonOperand(validityRequirement), target),
      ),
    )
  }
  let lines = entryLines
  let resultName = validated
  if (!constantLines.isEmpty() || !literalLines.isEmpty() || preparationOnly) {
    const start = fresh('preparation_start')
    resultName = fresh('prepared_result')
    const observed = block()
    if (preparationOnly)
      for (const binding of constantBindings) {
        const nullness = fresh('prepared_binding_nullness')
        const status = fresh('prepared_binding_status')
        observed.let(nullness, preparedBindingNullness(binding))
        observed.let(status, invoke('array_value_validity', nullness, bool(true)))
        finishPreparation(status, observed)
      }
    const domainPreparation = block()
    if (domainPreparationState) {
      domainPreparation.assign(
        preparationState,
        invoke('array_validity_finish', domainPreparationState, preparationState),
      )
      appendValidityRequirement(
        preparationState,
        domainPreparationState,
        codeReason(-1),
        domainPreparation,
      )
    }
    const body = block()
    body.append(constantDeclarations)
    body.append(preparationDiagnosticDeclarations)
    body.let(start, invoke('make_bool_value', bool(true)))
    body.declare(preparationState, 'CheckOutcome', invoke('check_from_bool', start))
    if (domainPreparationState) body.assign(domainPreparationState, preparationState)
    body.append(literalLines)
    body.append(constantLines)
    body.append(observed)
    if (hasPreparedXml && !domainPreparation.isEmpty())
      body.when(isFalse(invoke('case_guard_stops', preparationState)), domainPreparation)
    else body.append(domainPreparation)
    body.declare(resultName, 'CheckOutcome', preparationState)
    if (diagnostics.enabled)
      body.assign(requirementBinding(entryRequirement), requirementValue(preparationRequirement))
    if (!preparationOnly)
      body.when(isFalse(invoke('case_guard_stops', preparationState)), (prepared) => {
        prepared.append(entryLines)
        prepared.assign(resultName, validated)
      })
    lines = body
  }
  const diagnosticEntryName = diagnostics.enabled ? entryNames.diagnostic : undefined
  const items: RustFunction[] = []
  const entered = entryParameters(emitted.inputs)
  let settings: SettingName[]
  if (diagnosticEntryName) {
    const finished = fresh('final_requirement')
    const detail = block()
    detail.declare(
      requirementBinding(entryRequirement),
      'i32',
      invoke('check_requirement_code', int(-1)),
    )
    detail.append(lines)
    detail.let(
      finished,
      invoke('check_requirement_for_outcome', resultName, reasonOperand(entryRequirement)),
    )
    const tail = invoke('make_check_evaluation_result', resultName, finished)
    const explained = settingsOf(detail, tail)
    settings = explained.settings
    const parameters = [...entered, ...settingParameters(settings)]
    const wrapper = block()
    wrapper.let('result', invoke(diagnosticEntryName, ...parameters.map((item) => item.name)))
    items.push(
      entryFunction(
        entryName,
        parameters,
        'CheckOutcome',
        wrapper.statements(),
        invoke('check_evaluation_outcome', 'result'),
      ),
      entryFunction(
        diagnosticEntryName,
        parameters,
        'CheckEvaluationResult',
        explained.statements,
        tail,
      ),
    )
  } else {
    const evaluated = settingsOf(lines, resultName)
    settings = evaluated.settings
    items.push(
      entryFunction(
        entryName,
        [...entered, ...settingParameters(settings)],
        'CheckOutcome',
        evaluated.statements,
        resultName,
      ),
    )
  }
  const valueItems: RustFunction[] = []
  if (value) {
    const parameters = [...entered, ...settingParameters(settings)]
    const wrapper = block()
    wrapper.let('outcome', invoke(entryName, ...parameters.map((item) => item.name)))
    valueItems.push(
      entryFunction(
        value.entryName,
        parameters,
        'BoolValue',
        wrapper.statements(),
        invoke('bool_from_check', 'outcome'),
      ),
    )
  }
  return {
    items: [...items, ...domainHelpers, ...valueItems],
    sharedDeclarations: [...sharedDeclarations.values()],
    entryName: value?.entryName ?? entryName,
    ...(diagnosticEntryName ? { diagnosticEntryName } : {}),
    inputs: ordered(emitted.inputs),
    settings,
    callables: [...callables],
    requiresRegex,
  }
}
