import {
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import {
  goArrayRuntimeFile,
  goFailureInterfaceName,
  goFailureMembers,
  goProjectAlias,
  goProjectImportPath,
} from './nulls.js'
import { goRuntimeModule, runtimeSourceBody } from './runtime-source.js'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, GoTypeImport } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  holdsPayload,
  plannedExpressionFunction,
  type ExpressionFunction,
  type PlannedExpressionFunction,
} from '../../query/expression-functions.js'
import { normalizeQueryName } from '../../query-file.js'
import {
  settingConstant,
  settingNames,
  settingsReadBy,
  settingsWaitedOn,
  type SettingName,
} from '../shared/check-settings.js'
import { settingFields } from '../shared/settings.js'
import { goSettingArgument, goSettings, goSettingsParameter } from './setting-parameter.js'
import { checkRustValueEntryNames } from '../shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../shared/check-rust-source.js'
import {
  createExpressionModuleOutcomeAnalyzer,
  isFallibleOutcome,
  isFullyOpenOutcome,
  unwrapDomainBaseType,
  type EncodedTextFact,
  type TextParameterInputFact,
} from '../shared/expression-outcomes.js'
import { parameterTextConversion, textReadsEncoding } from '../shared/parameter-text.js'
import {
  go,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoStatement,
} from './ast.js'
import type { GoEvaluatorUse } from './evaluator.js'
import { normalizeGoImports } from './imports.js'
import { goCallable } from './sql/check-public-inputs.js'
import { assertUniqueGoNames, GeneratedGoNameCollisionError, goName } from './names.js'
import { PGX_DEFAULT_TYPES } from './pgx-types.generated.js'
import { goDeclaredNames } from '../shared/check-rust-transpile.js'
import {
  addGoNullImport,
  goEncodedReached,
  goTypeIsMapped,
  nullableGoType,
  resolveGoPgType,
  type GoTypeContext,
} from './type-mapping.js'

export interface GoExpressionDiagnostic {
  code: 'expression-unsupported' | 'generated-name-collision' | 'invalid-type-mapping'
  severity: 'error'
  queryId: string
  message: string
}

export interface GoExpressionPackage {
  // Files relative to the package directory.
  files: readonly { path: string; content: string }[]
  // The expressions' entries, for the caller to write with the evaluator they use; their path is
  // relative to the package directory too.
  evaluatorUse: GoEvaluatorUse | null
  // The names the package's files select from the runtime package and the project's own.
  values: ReadonlySet<string>
  // Sealed per-expression failure interfaces to emit in the project's own package.
  failures: ReadonlyMap<string, readonly string[]>
  diagnostics: readonly GoExpressionDiagnostic[]
}

// A parameter reaches the evaluator as the text pgx would send for it, and the value comes back as
// the text the server would send, which pgx reads into the type a query would scan. The type map
// is pgx's own, with the user-defined types the expressions reach registered as a connection
// would load them; their OIDs only key this map.
const supportSource = (packageName: string) => `package ${packageName}

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "${goRuntimeModule}"
	checkruntime "${goRuntimeModule}/checkruntime"
)

var expressionTypes = expressionTypeMap()

// pgx writes nested slices of a plain type as text with the array's dimensions, but a named
// member of a dimension union as one dimension of slices, so an array is written as the plain type.
func expressionPlainArray(value any) any {
	array := reflect.ValueOf(value)
	if !array.IsValid() || array.Kind() != reflect.Slice {
		return value
	}
	return array.Convert(expressionPlainSlice(array.Type())).Interface()
}

func expressionPlainSlice(kind reflect.Type) reflect.Type {
	if kind.Kind() != reflect.Slice {
		return kind
	}
	return reflect.SliceOf(expressionPlainSlice(kind.Elem()))
}

// A parameter as the bytes of the text pgx would send for it. A parameter its Go value cannot be
// sent as fails as a query sending it would, with pgx's error.
func expressionInput(oid uint32, value any) (checkruntime.ByteaValue, pgsid.ExpressionFailure) {
	text, err := expressionTypes.Encode(oid, pgtype.TextFormatCode, value, []byte{})
	if err != nil {
		return checkruntime.ByteaValue{}, pgsid.NewConversionError(err)
	}
	if text == nil {
		return checkruntime.ByteaNull(), nil
	}
	return checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: text}, nil
}
// An array parameter its declared dimensions refuse fails as a query sending it would.
func expressionArrayInput(value any, err error) (any, pgsid.ExpressionFailure) {
	if err != nil {
		return nil, pgsid.NewConversionError(err)
	}
	return value, nil
}
// The text of the value of the expression named. A value the evaluator does not answer panics,
// saying why and naming the settings it waits on: those the evaluation tells through the
// requirement code given, or where it tells none, the absent ones among those it reads.
func expressionText(name string, value checkruntime.TextValue, requirement func() int, absent func() []string) (*string, pgsid.ExpressionFailure) {
	switch value.Kind {
	case checkruntime.TextValueValue:
		return &value.Value, nil
	case checkruntime.TextValueNull:
		return nil, nil
	case checkruntime.TextValueError:
		code := strings.ToUpper(strconv.FormatInt(int64(value.Error.State), 36))
		for len(code) < 5 {
			code = "0" + code
		}
		return nil, pgsid.NewSQLError(code, checkruntime.SqlErrorMessage(value.Error).Message)
	case checkruntime.TextValueUnimplemented:
		panic(pgsid.UnansweredError{Function: name, Reason: "The evaluator does not implement the behaviour the value needs."})
	}
	reason := -1
	if requirement != nil {
		reason = requirement()
	}
	var settings []string
	for _, wait := range checkruntime.CheckRequirementWaits(reason) {
		if wait.Kind == checkruntime.TextValueValue {
			settings = append(settings, wait.Value)
		}
	}
	if len(settings) == 0 && absent != nil {
		settings = absent()
	}
	why := "The value depends on the database or the session."
	if description := checkruntime.CheckRequirementMessage(reason); description.Kind == checkruntime.TextValueValue {
		why = strings.TrimRightFunc(description.Value, unicode.IsSpace)
	}
	panic(pgsid.UnansweredError{Function: name, Reason: why, Settings: settings})
}
// A NULL where the analysis proves the value present is no value of the value's type.
func expressionNull() pgsid.ExpressionFailure {
	return pgsid.NewConversionError(errors.New("pgsid: The value is NULL, which its type cannot hold"))
}
// A value its Go type cannot hold, such as an array with a NULL element read into a slice of
// values, fails as a query reading it would: with pgx's scan error.
func expressionScan(oid uint32, text string, target any) pgsid.ExpressionFailure {
	if err := expressionTypes.Scan(oid, pgtype.TextFormatCode, []byte(text), target); err != nil {
		return pgsid.NewConversionError(err)
	}
	return nil
}
func expressionType(m *pgtype.Map, oid uint32) *pgtype.Type {
	t, ok := m.TypeForOID(oid)
	if !ok {
		panic(fmt.Sprintf("pgsid: no codec for type %d", oid))
	}
	return t
}
func expressionTextType(m *pgtype.Map, name string, oid uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.TextFormatOnlyCodec{Codec: pgtype.TextCodec{}}})
}
func expressionEnum(m *pgtype.Map, name string, oid uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.EnumCodec{}})
}
func expressionDomain(m *pgtype.Map, name string, oid, base uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: expressionType(m, base).Codec})
}
func expressionArray(m *pgtype.Map, name string, oid, element uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.ArrayCodec{ElementType: expressionType(m, element)}})
}
func expressionComposite(m *pgtype.Map, name string, oid uint32, names []string, types []uint32) {
	fields := make([]pgtype.CompositeCodecField, len(names))
	for i := range names {
		fields[i] = pgtype.CompositeCodecField{Name: names[i], Type: expressionType(m, types[i])}
	}
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.CompositeCodec{Fields: fields}})
}
func expressionRange(m *pgtype.Map, name string, oid, subtype uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.RangeCodec{ElementType: expressionType(m, subtype)}})
}
func expressionMultirange(m *pgtype.Map, name string, oid, rangeType uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.MultirangeCodec{ElementType: expressionType(m, rangeType)}})
}`

// The payload types' names: a value of one crosses as the evaluator's own, with no text between.
const payloadNames: Readonly<Record<string, string>> = {
  'pg_catalog.date': 'Date',
  'pg_catalog."timestamp"': 'Timestamp',
  'pg_catalog.timestamptz': 'Timestamptz',
  'pg_catalog."interval"': 'Interval',
  'pg_catalog.inet': 'Inet',
  'pg_catalog.cidr': 'Cidr',
  'pg_catalog.macaddr': 'Macaddr',
  'pg_catalog.macaddr8': 'Macaddr8',
  'pg_catalog.money': 'Money',
  'pg_catalog."bit"': 'Bit',
  'pg_catalog.varbit': 'Varbit',
  'pg_catalog.point': 'Point',
  'pg_catalog.line': 'Line',
  'pg_catalog.lseg': 'Lseg',
  'pg_catalog.box': 'Box',
  'pg_catalog.path': 'Path',
  'pg_catalog.polygon': 'Polygon',
  'pg_catalog.circle': 'Circle',
  'pg_catalog.tsvector': 'Tsvector',
  'pg_catalog.tsquery': 'Tsquery',
  'pg_catalog."char"': 'Char',
  'pg_catalog.pg_lsn': 'LSN',
  'pg_catalog.tid': 'TID',
  'pg_catalog.pg_snapshot': 'PgSnapshot',
  'pg_catalog.txid_snapshot': 'TxidSnapshot',
  'pg_catalog.int2vector': 'Int2vector',
  'pg_catalog.oidvector': 'OIDVector',
  'pg_catalog.jsonpath': 'JSONPath',
  'pg_catalog.xml': 'XML',
  'pg_catalog."json"': 'JSON',
  'pg_catalog.jsonb': 'JSONB',
}

// The payload types that hold a document of any type, or a path into one, whose text beyond ASCII the evaluator reads as a
// UTF8 server holds it. Only a parameter of one is handed over so.
const documentPayloads: ReadonlySet<string> = new Set(['JSON', 'JSONB', 'JSONPath'])

// The evaluator's value of a payload type, where another type's is its too.
const payloadValueNames: Readonly<Record<string, string>> = {
  Inet: 'Network',
  Cidr: 'Network',
  Varbit: 'Bit',
  XML: 'Xml',
  JSON: 'Json',
  JSONB: 'Jsonb',
  Char: 'InternalChar',
  LSN: 'PgLsn',
  TID: 'Tid',
  PgSnapshot: 'Snapshot',
  TxidSnapshot: 'Snapshot',
  Int2vector: 'Array',
  OIDVector: 'Array',
  JSONPath: 'Jsonpath',
}

// The payload types that hold a value their input refuses, with the call that reads one: a date and
// the timestamps the server holds past their input's range, a circle of a negative radius, and the
// zero values that are no line, path or polygon. A snapshot's own wrap reads its zero value so.
const refusingInputs: Readonly<Record<string, string>> = {
  Date: 'checkruntime.MakeDateValue(pgsid.WrapDate(value).Value)',
  Timestamp: 'checkruntime.MakeTimestampValue(pgsid.WrapTimestamp(value).Value)',
  Timestamptz: 'checkruntime.MakeTimestamptzValue(pgsid.WrapTimestamptz(value).Value)',
  Line: 'pgsid.InputLine(value)',
  Path: 'pgsid.InputPath(value)',
  Polygon: 'pgsid.InputPolygon(value)',
  Circle: 'pgsid.InputCircle(value)',
}
// The payload types whose zero value is none of the type's, which no other target has.
const zeroRefusals: ReadonlySet<string> = new Set([
  'Line',
  'Path',
  'Polygon',
  'PgSnapshot',
  'TxidSnapshot',
])

// A parameter of a payload type as the evaluator's value, for one its input refuses the failure
// the server reads it with; and the value of the expression named, or its failure, as
// expressionText gives a text's.
const payloadSource = (name: string): string => {
  const held = payloadValueNames[name] ?? name
  // An array's kinds are numbered in another order from its error on.
  const kind =
    held === 'Array'
      ? 'map[checkruntime.ArrayValueKind]checkruntime.TextValueKind{checkruntime.ArrayValueNull: checkruntime.TextValueNull, checkruntime.ArrayValueError: checkruntime.TextValueError, checkruntime.ArrayValueUnimplemented: checkruntime.TextValueUnimplemented}[value.Kind]'
      : 'checkruntime.TextValueKind(value.Kind)'
  if (documentPayloads.has(name))
    return `
func expressionInput${name}(value pgsid.${name === 'JSONPath' ? '' : 'Any'}${name}, valid, serverUTF8 bool) checkruntime.${held}Value {
	if !valid {
		return checkruntime.${held}Null()
	}
	return pgsid.Input${name}(pgsid.DocumentText(value, serverUTF8), value)
}`
  return `
func expressionInput${name}(value pgsid.${name}, valid bool) checkruntime.${held}Value {
	if !valid {
		return checkruntime.${held}Null()
	}
	return ${refusingInputs[name] ?? `pgsid.Wrap${name}(value)`}
}
func expression${name}(name string, value checkruntime.${held}Value, requirement func() int, absent func() []string) (*pgsid.${name}, pgsid.ExpressionFailure) {
	if value.Kind == checkruntime.${held}ValueValue {
		payload := pgsid.Unwrap${name}(value.Value)
		return &payload, nil
	}
	_, err := expressionText(name, checkruntime.TextValue{Kind: ${kind}, Error: value.Error}, requirement, absent)
	return nil, err
}`
}

// The value package types the support source names.
const supportValues = ['ExpressionFailure', 'NewConversionError', 'NewSQLError', 'UnansweredError']

const id = go.ident

// The OIDs of the types this package has a codec for and pgx has none, and of their arrays: money,
// tsquery, and the system types.
const moneyOid = 790
const ownOids: ReadonlySet<number> = new Set([
  ...[moneyOid, 791, 3615, 3645],
  ...[3220, 3221, 5038, 5039, 2970, 2949, 1790, 2201, 22, 1006, 30, 1013],
  ...[24, 1008, 2202, 2207, 2203, 2208, 2204, 2209, 2205, 2210, 2206, 2211],
  ...[3734, 3735, 3769, 3770, 4089, 4090, 4096, 4097, 4191, 4192],
])
const pgxKnows = (oid: number): boolean => PGX_DEFAULT_TYPES.has(oid) || ownOids.has(oid)

// A type map whose codecs are being used is not given other settings, so there is one for each that values carry.
const encodedSource = `
var expressionEncodedTypes sync.Map

// expressionEncodedScan reads a value as expressionScan does, with what values carry of the settings
// in those that do.
func expressionEncodedScan(settings pgsid.Settings, oid uint32, text string, target any) pgsid.ExpressionFailure {
	key := pgsid.CarriedSettingsKey(settings)
	types, ok := expressionEncodedTypes.Load(key)
	if !ok {
		m := expressionTypeMap()
		pgsid.RegisterCarriedSettings(m, settings)
		types, _ = expressionEncodedTypes.LoadOrStore(key, m)
	}
	if err := types.(*pgtype.Map).Scan(oid, pgtype.TextFormatCode, []byte(text), target); err != nil {
		return pgsid.NewConversionError(err)
	}
	return nil
}`

// How a described type reaches the map: pgx's own codec or this package's, or one registered from
// its catalog row. A base type pgx has no codec for is registered as text, as pgx registers its own
// text-only types, so its value passes through the Go type's text reading and writing. A pseudo
// type has no values to carry.
const registration = (type: DescribedType): 'known' | 'registered' | 'unsupported' =>
  pgxKnows(type.oid) ? 'known' : type.kind === 'pseudo' ? 'unsupported' : 'registered'

export function renderGoExpressionPackage(
  analyses: readonly QueryAnalysisItem[],
  config: Config,
  catalog: CatalogSnapshot | undefined,
  options: {
    packageName: string
    importPath: string
    // The value directory the project's own package lies in.
    valueImportPath: string
    context: GoTypeContext | undefined
  },
): GoExpressionPackage {
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  const failure = (
    code: GoExpressionDiagnostic['code'],
    message: string,
    queryId: string,
  ): GoExpressionPackage => ({
    files: [],
    evaluatorUse: null,
    values: new Set(),
    failures: new Map(),
    diagnostics: [{ code, severity: 'error', queryId, message }],
  })
  try {
    assertUniqueGoNames(
      ordered.map((item) => ({ source: item.query.name, generated: goName(item.query.name) })),
      'expression',
    )
  } catch (error) {
    if (!(error instanceof GeneratedGoNameCollisionError)) throw error
    return failure(
      'generated-name-collision',
      error.message,
      ordered[0]?.query.id ?? '<expressions>',
    )
  }
  const bound: ExpressionFunction[] = []
  for (const analysis of ordered) {
    // A payload type the config maps to a Go type of its own passes through that type's texts.
    const described = new Map((analysis.description?.types ?? []).map((type) => [type.oid, type]))
    const mapped = [...described.values()].some(
      (type) => holdsPayload(type, described) && goTypeIsMapped(type.name, config),
    )
    const binding = analysis.expressionBindings?.[mapped ? 'text' : 'payload']
    if (binding?.kind !== 'bound')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${binding?.reason ?? 'it did not bind'}`,
        analysis.query.id,
      )
    bound.push(binding.function)
  }
  const types = new Map<number, DescribedType>()
  for (const analysis of ordered) {
    for (const type of analysis.description?.types ?? []) {
      if (registration(type) === 'unsupported')
        return failure(
          'expression-unsupported',
          `Expression ${JSON.stringify(analysis.query.name)} reaches the pseudo-type ${type.name}, which has no values`,
          analysis.query.id,
        )
      types.set(type.oid, type)
    }
  }
  const conversion = parameterTextConversion()
  if (typeof conversion === 'string')
    return failure(
      'expression-unsupported',
      `Expression ${JSON.stringify(ordered[0]!.query.name)} cannot be evaluated outside the database: ${conversion}`,
      ordered[0]!.query.id,
    )
  const planned: Extract<PlannedExpressionFunction, { kind: 'planned' }>[] = []
  for (const [index, item] of bound.entries()) {
    const plan = plannedExpressionFunction(item.planning)
    if (plan.kind === 'refused')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${plan.reason}`,
        ordered[index]!.query.id,
      )
    planned.push(plan)
  }
  // Each entry's value, then the parameter reads of those that have parameters, each recording
  // which entry it reads for.
  const reads = planned.flatMap((item, index) =>
    item.reads.map((bind, at) => ({ index, at, bind })),
  )
  const group = prepareCheckRustValueGroup(
    [
      ...ordered.map((analysis, index) => ({
        expression: planned[index]!.value,
        type: bound[index]!.valueType,
        ...checkRustValueEntryNames('expression', analysis.query.name),
      })),
      ...reads.map(({ index, at, bind }) => ({
        expression: bind,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames('bind', ordered[index]!.query.name, String(at)),
      })),
    ],
    // An expression function returns one answer, so rows whose order SQL leaves open take the
    // evaluator's.
    { rowOrder: 'sorted' },
  )
  // Each entry's parameter reads, in parameter order.
  const bindEntries = new Map<number, (typeof group.values)[number][]>()
  for (const [at, { index }] of reads.entries())
    bindEntries.set(index, [...(bindEntries.get(index) ?? []), group.values[ordered.length + at]!])
  for (const [position, entry] of group.values.entries()) {
    const index = position < ordered.length ? position : reads[position - ordered.length]!.index
    if (entry.kind === 'unsupported')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${entry.reason}`,
        ordered[index]!.query.id,
      )
  }
  if (!group.parts)
    return {
      files: [],
      evaluatorUse: null,
      values: new Set(),
      failures: new Map(),
      diagnostics: [],
    }

  const outcomeAnalyzer = createExpressionModuleOutcomeAnalyzer(group.parts)
  const goScalarTextFact = (
    oid: number,
    isArray: boolean,
    goType: GoExpression,
  ): {
    textFact: EncodedTextFact
    canInputConversion: boolean
    canOutputDecodeConversion: boolean
  } => {
    const unwrapGoScalarName = (expr: GoExpression): string | null => {
      if (expr.kind === 'ident') return expr.name
      if (expr.kind === 'parsed') return expr.value.replace(/^\*/u, '')
      if (expr.kind === 'pointer') return unwrapGoScalarName(expr.type)
      if (
        expr.kind === 'index' &&
        expr.left.kind === 'selector' &&
        expr.left.left.kind === 'ident' &&
        expr.left.left.name === 'pgsid'
      ) {
        return unwrapGoScalarName(expr.right)
      }
      return null
    }
    if (isArray) {
      return { textFact: 'any', canInputConversion: true, canOutputDecodeConversion: true }
    }
    const base = unwrapDomainBaseType(oid, types)
    const scalarName = unwrapGoScalarName(goType)
    if (base?.kind === 'base') {
      if (base.name === 'pg_catalog.bool' && scalarName === 'bool') {
        return {
          textFact: 'ascii-bool',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (base.name === 'pg_catalog.int2' && scalarName === 'int16') {
        return {
          textFact: 'ascii-int2',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (base.name === 'pg_catalog.int4' && scalarName === 'int32') {
        return {
          textFact: 'ascii-int4',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (base.name === 'pg_catalog.int8' && scalarName === 'int64') {
        return {
          textFact: 'ascii-int8',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (base.name === 'pg_catalog.float4' && scalarName === 'float32') {
        return {
          textFact: 'ascii-float4',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (base.name === 'pg_catalog.float8' && scalarName === 'float64') {
        return {
          textFact: 'ascii-float8',
          canInputConversion: false,
          canOutputDecodeConversion: false,
        }
      }
      if (
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
        ].includes(base.name) &&
        scalarName === 'string'
      ) {
        return { textFact: 'utf8', canInputConversion: false, canOutputDecodeConversion: false }
      }
    }
    return { textFact: 'any', canInputConversion: true, canOutputDecodeConversion: true }
  }

  // The names the expressions' files declare, which share the package's scope.
  const packageNames: { source: string; generated: string }[] = []

  const values = new Set<string>(supportValues)
  const failures = new Map<string, readonly string[]>()
  const files: { path: string; content: string }[] = []
  let arrays = false
  const payloadsUsed = new Set<string>()
  // Whether a value is read with the encoding of the settings.
  let encodedUsed = false
  for (const [index, analysis] of ordered.entries()) {
    const entry = group.values[index]!
    if (entry.kind !== 'supported') continue
    const { valueType: evaluated, payloadInputs } = bound[index]!
    const payload = payloadNames[evaluated]
    if (payload !== undefined) payloadsUsed.add(payload)
    const name = goName(analysis.query.name)
    const parameterTypes = analysis.description?.parameterTypes ?? []
    const parameterOids = analysis.description?.parameterTypeOids ?? []
    const valueOid = analysis.description?.columnTypeOids?.[0]
    if (valueOid === undefined || parameterOids.length !== analysis.contract.params.length)
      return failure(
        'invalid-type-mapping',
        `Expression ${JSON.stringify(analysis.query.name)} has no described type OIDs`,
        analysis.query.id,
      )
    const named = new Map(
      analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
    )
    const imports: GoTypeImport[] = []
    // An array takes the dimensions its entry declares, and one dimension otherwise.
    const definition = analysis.query.definition
    const valueName = analysis.description?.columns?.[0] ?? ''
    assertDeclaredDimensionTargets(definition, analysis.contract.params.length, [valueName])
    const fields = analysis.contract.params.map((parameter, position) => {
      const resolved = resolveGoPgType(
        parameterTypes[position] ?? 'unknown',
        config,
        catalog,
        undefined,
        options.context,
        declaredDimensions(definition, { parameter: position + 1 }, parameterTypes[position])
          ?.dimensions,
      )
      imports.push(...resolved.imports)
      const source = named.get(position + 1) ?? `param_${position + 1}`
      const type = nullableGoType(resolved.type, parameter.notNull)
      addGoNullImport(imports, options.context, type)
      return {
        source,
        field: goName(source),
        nullStruct: !parameter.notNull,
        oid: parameterOids[position]!,
        type,
        // An array of declared dimensions is checked against them as a query's input is.
        array: resolved.arrayDimensions
          ? {
              dimensions: resolved.arrayDimensions,
              element: resolved.arrayElementType!,
              setting: entryDimensionsSetting(
                definition,
                { parameter: position + 1 },
                undefined,
                'go',
              ),
              nullable: !parameter.notNull,
            }
          : undefined,
      }
    })
    const valueType = resolveGoPgType(
      analysis.description?.columnTypes?.[0] ?? 'unknown',
      config,
      catalog,
      undefined,
      options.context,
      declaredDimensions(definition, { column: valueName }, analysis.description?.columnTypes?.[0])
        ?.dimensions,
    )
    imports.push(...valueType.imports)
    if (valueType.arrayDimensions || fields.some((field) => field.array)) arrays = true
    const notNull = analysis.contract.outputs[0]?.notNull ?? false
    const result = nullableGoType(valueType.type, notNull)
    addGoNullImport(imports, options.context, result)
    const readings = (bindEntries.get(index) ?? []).flatMap((item) =>
      item.kind === 'supported' ? [item] : [],
    )
    const outcome = outcomeAnalyzer.analyzeTextExpression({
      entry,
      bindEntries: readings,
      parameters: fields.map((field, position): TextParameterInputFact => {
        const nullable = !(analysis.contract.params[position]?.notNull ?? false)
        const received = payloadInputs[`$${position + 1}`]
        if (received !== undefined)
          return {
            nullable,
            textFact: 'any',
            canInputConversion: false,
            canInputUnsupported: false,
            payload: received,
            ...(zeroRefusals.has(payloadNames[received]!) ? { payloadRefusal: '22P02' } : {}),
          }
        const info = goScalarTextFact(field.oid, Boolean(field.array), field.type)
        return {
          nullable,
          textFact: info.textFact,
          canInputConversion: info.canInputConversion,
          canInputUnsupported: false,
        }
      }),
      outputNullness: analysis.contract.outputs[0]?.alwaysNull
        ? 'null'
        : notNull
          ? 'value'
          : 'nullable',
      canOutputDecodeConversion:
        payload === undefined &&
        goScalarTextFact(valueOid, Boolean(valueType.arrayDimensions), result)
          .canOutputDecodeConversion,
    })
    const fallible = isFallibleOutcome(outcome)
    const fullyOpen = isFullyOpenOutcome(outcome)
    const failureInterfaceName = fallible && !fullyOpen ? goFailureInterfaceName(outcome) : null
    if (failureInterfaceName) {
      const members = goFailureMembers(outcome)
      failures.set(failureInterfaceName, members)
      values.add(failureInterfaceName)
      values.add(`Narrow${failureInterfaceName}`)
      for (const member of members) values.add(member)
    }
    // Every parameter an entry reads, each converted once for both entries.
    const inputNames = [
      ...new Set(
        [...readings.flatMap((item) => item.inputs), ...entry.inputs].map((input) => input.name),
      ),
    ]
    const inputs = inputNames.map((input, position) => {
      const field = fields[Number(input.slice(1)) - 1]
      if (!field) throw new Error(`Expression input ${input} names no parameter`)
      return {
        field,
        variable: `input${position + 1}`,
        received: `received${position + 1}`,
        converted: payloadInputs[input] === undefined && textReadsEncoding(field.oid, types),
        payload: payloadNames[payloadInputs[input] ?? ''],
      }
    })
    // The settings that reading an entry's parameters takes, before the entry's own.
    const readingSettings = (names: readonly { name: string }[]): SettingName[] => {
      const read = inputs.filter((_, position) =>
        names.some(({ name }) => name === inputNames[position]),
      )
      return [
        ...(read.some((input) => input.converted) ? conversion.settings : []),
        ...(read.some(({ payload }) => documentPayloads.has(payload ?? ''))
          ? ['server_utf8' as const]
          : []),
      ]
    }
    // The settings the evaluation reads: those of the entries and, where a parameter's text can
    // hold a character other than an ASCII one, those its conversion reads.
    const settingsRead = settingNames.filter(
      (setting) =>
        [entry, ...readings].some((item) => item.settings.includes(setting)) ||
        readingSettings(inputNames.map((name) => ({ name }))).includes(setting),
    )
    // Each parameter's text as the server converts it from the client's encoding before the
    // type's input reads it; a failure there stays in the value, raised where the server reads it.
    const variables = new Map(
      inputNames.map((input, position) => [input, inputs[position]!.received]),
    )
    const entryCall = (
      entryName: string,
      called: {
        inputs: readonly { name: string }[]
        settings: readonly SettingName[]
      },
    ) =>
      go.call(
        go.selector(
          id('evaluator'),
          entryName.replace(/(^|_)([a-z0-9])/gu, (_, _separator, part: string) =>
            part.toUpperCase(),
          ),
        ),
        [
          ...called.inputs.map((input) => id(variables.get(input.name)!)),
          ...called.settings.map((setting) => id(settingConstant(setting))),
        ],
      )
    // An entry's text, and where its value can name settings it waits on, the function giving the
    // requirement code that names them; and the one giving the absent ones among those the entry
    // and its inputs' conversions read.
    const textOf = (
      called: {
        entryName: string
        requirementEntryName?: string
        inputs: readonly { name: string }[]
        settings: readonly SettingName[]
      },
      reader = 'expressionText',
    ): GoExpression => {
      const read = settingsWaitedOn([...called.settings, ...readingSettings(called.inputs)])
      return go.call(id(reader), [
        go.string(analysis.query.name),
        entryCall(called.entryName, called),
        called.requirementEntryName === undefined
          ? id('nil')
          : {
              kind: 'function-literal',
              parameters: [],
              results: [{ type: id('int') }],
              body: [go.return(entryCall(called.requirementEntryName, called))],
            },
        read.length === 0
          ? id('nil')
          : {
              kind: 'function-literal',
              parameters: [],
              results: [{ type: go.slice(id('string')) }],
              body: [
                go.return(
                  go.call(go.selector(id('pgsid'), 'AbsentSettings'), [
                    goSettings(),
                    ...read.map(go.string),
                  ]),
                ),
              ],
            },
      ])
    }
    const textName = payload === undefined ? 'text' : 'payload'
    const text = id(textName)
    const reader = `read${name}`
    const encoded =
      payload === undefined &&
      settingsRead.length > 0 &&
      goEncodedReached(analysis.description?.types, valueOid)
    encodedUsed ||= encoded
    const scan = (target: GoExpression): GoStatement =>
      go.assign(
        [id('err')],
        [
          go.call(id(encoded ? 'expressionEncodedScan' : 'expressionScan'), [
            ...(encoded ? [goSettings()] : []),
            go.number(valueOid),
            go.dereference(text),
            target,
          ]),
        ],
        '=',
      )
    const declared = (dimensions: readonly number[]) =>
      go.composite(go.slice(id('int')), dimensions.map(go.number))
    const rawErr = id('rawErr')
    const onRawErr = (): GoStatement =>
      go.if(go.notEqual(rawErr, id('nil')), [
        fallible
          ? go.return(
              id('value'),
              failureInterfaceName
                ? go.call(go.selector(id(goProjectAlias), `Narrow${failureInterfaceName}`), [
                    rawErr,
                  ])
                : rawErr,
            )
          : go.expression(go.call(id('panic'), [rawErr])),
      ])
    const body: GoStatement[] = [
      ...settingsRead.map((setting) =>
        go.assign([id(settingConstant(setting))], [goSettingArgument(setting)]),
      ),
      go.variable('rawErr', go.selector(id('pgsid'), 'ExpressionFailure')),
      ...inputs.flatMap(({ field, variable, received, converted, payload }) => {
        const selected = go.selector(id('params'), field.field)
        if (payload !== undefined) {
          payloadsUsed.add(payload)
          return [
            go.assign(
              [id(received)],
              [
                go.call(id(`expressionInput${payload}`), [
                  ...(field.nullStruct
                    ? [go.selector(selected, 'V'), go.selector(selected, 'Valid')]
                    : [selected, id('true')]),
                  ...(documentPayloads.has(payload) ? [id(settingConstant('server_utf8'))] : []),
                ]),
              ],
            ),
          ]
        }
        const value = field.nullStruct ? go.call(go.selector(selected, 'SQLValue')) : selected
        const checked = id(`${variable}Array`)
        return [
          ...(field.array
            ? [
                go.assign(
                  [checked, rawErr],
                  [
                    go.call(id('expressionArrayInput'), [
                      go.call(go.index(id('ValidateArrayInput'), field.array.element), [
                        value,
                        declared(field.array.dimensions),
                        go.string(field.array.setting),
                        go.string(analysis.query.name),
                        go.string(field.source),
                        id(field.array.nullable ? 'true' : 'false'),
                      ]),
                    ]),
                  ],
                ),
                onRawErr(),
              ]
            : []),
          go.assign(
            [id(variable), rawErr],
            [
              go.call(id('expressionInput'), [
                go.number(field.oid),
                field.array ? go.call(id('expressionPlainArray'), [checked]) : value,
              ]),
            ],
          ),
          onRawErr(),
          go.assign(
            [id(received)],
            [
              go.call(go.selector(id('pg_catalog'), goCallable(conversion.rustName)), [
                id(variable),
                // An ASCII text is the same in every encoding, so its conversion is told none.
                ...conversion.settings.map((setting) =>
                  id(converted ? settingConstant(setting) : 'false'),
                ),
              ]),
            ],
          ),
        ]
      }),
      // The server reads every parameter, in turn, before it plans the statement.
      ...readings.flatMap((reading) => [
        go.assign([id('_'), rawErr], [textOf(reading)], '='),
        onRawErr(),
      ]),
      go.assign(
        [text, rawErr],
        [textOf(entry, payload === undefined ? 'expressionText' : `expression${payload}`)],
      ),
      onRawErr(),
      go.assign(
        [id('value'), rawErr],
        [go.call(id(reader), [...(encoded ? [goSettings()] : []), text])],
        '=',
      ),
      onRawErr(),
      go.return(),
    ]
    // The value read from the text the server would send, as a query reads its column; a NULL is
    // a failure where the analysis that types the value proves it present.
    const read: GoStatement[] = [
      go.if(go.equal(text, id('nil')), [
        ...(notNull ? [go.assign([id('err')], [go.call(id('expressionNull'))], '=')] : []),
        go.return(),
      ]),
      // A value the analysis proves present, or one whose type is nil when NULL, is read in place;
      // otherwise it is read into the null wrapper or a new pointer.
      // An array of declared dimensions is read through their check, as a query's column is.
      ...(payload !== undefined
        ? notNull
          ? [go.assign([id('value')], [go.dereference(text)], '=')]
          : [
              go.assign([go.selector(id('value'), 'V')], [go.dereference(text)], '='),
              go.assign([go.selector(id('value'), 'Valid')], [id('true')], '='),
            ]
        : valueType.arrayDimensions
          ? [
              scan(
                go.call(go.index(id('ArrayTarget'), valueType.arrayElementType!), [
                  go.address(id('value')),
                  valueType.dimensionUnion
                    ? go.composite(
                        go.slice(go.any()),
                        valueType.arrayDimensions.map((count) =>
                          go.call(
                            go.index(
                              go.selector(id('pgsid'), `D${count}`),
                              valueType.arrayElementType!,
                            ),
                            [id('nil')],
                          ),
                        ),
                      )
                    : id('nil'),
                  declared(valueType.arrayDimensions),
                  go.string(
                    entryDimensionsSetting(definition, { column: valueName }, undefined, 'go'),
                  ),
                  go.string(analysis.query.name),
                  go.string(valueName),
                  id(notNull ? 'false' : 'true'),
                ]),
              ),
            ]
          : notNull
            ? [scan(go.address(id('value')))]
            : [
                go.assign([go.selector(id('value'), 'Valid')], [id('true')], '='),
                scan(go.address(go.selector(id('value'), 'V'))),
              ]),
      go.return(),
    ]
    const declarations: GoDeclaration[] = [
      go.type(
        `${name}Params`,
        go.struct(
          fields.map((field) => ({
            names: [field.field],
            type: field.type,
            tag: `db:${JSON.stringify(field.source)}`,
          })),
        ),
      ),
      ...(fallible
        ? [
            go.alias(
              `${name}Failure`,
              failureInterfaceName
                ? go.selector(id(goProjectAlias), failureInterfaceName)
                : go.selector(id('pgsid'), 'ExpressionFailure'),
            ),
          ]
        : []),
      go.function(
        name,
        [
          ...(settingsRead.length ? [goSettingsParameter()] : []),
          { names: ['params'], type: id(`${name}Params`) },
        ],
        fallible
          ? [
              { names: ['value'], type: result },
              { names: ['err'], type: id(`${name}Failure`) },
            ]
          : [{ names: ['value'], type: result }],
        body,
        undefined,
        undefined,
        settingsRead.length
          ? `${name} reads the settings ${settingsReadBy(settingsRead)
              .map((setting) => settingFields.find((item) => item.name === setting)!.go)
              .join(', ')}.`
          : undefined,
      ),
      go.function(
        reader,
        [
          ...(encoded ? [goSettingsParameter()] : []),
          {
            names: [textName],
            type: go.pointer(
              payload === undefined ? id('string') : go.selector(id('pgsid'), payload),
            ),
          },
        ],
        [
          { names: ['value'], type: result },
          { names: ['err'], type: go.selector(id('pgsid'), 'ExpressionFailure') },
        ],
        read,
      ),
    ]
    for (const value of goValueNames(declarations)) values.add(value)
    for (const declaration of declarations)
      packageNames.push({
        source: `expression ${analysis.query.name}`,
        generated: declaration.name,
      })
    files.push({
      path: `${normalizeQueryName(analysis.query.name)}.go`,
      content: printGoFile({
        package: options.packageName,
        imports: normalizeGoImports([
          ...imports,
          { path: goRuntimeModule, as: 'pgsid' },
          ...(failureInterfaceName
            ? [{ path: goProjectImportPath(options.valueImportPath), as: goProjectAlias }]
            : []),
          { path: `${options.importPath}/internal/evaluator`, as: 'evaluator' },
          ...(inputs.some((input) => input.payload === undefined)
            ? [{ path: `${goRuntimeModule}/pg_catalog`, as: 'pg_catalog' }]
            : []),
        ]),
        declarations,
      }),
    })
  }

  // Each registered type follows the types it is built from, as the description orders them.
  const registrations = [...types.values()]
    .filter((type) => registration(type) === 'registered')
    .map((type) => {
      const call = (helper: string, ...rest: GoExpression[]) =>
        go.expression(
          go.call(id(helper), [id('m'), go.string(type.name), go.number(type.oid), ...rest]),
        )
      switch (type.kind) {
        case 'base':
          return call('expressionTextType')
        case 'enum':
          return call('expressionEnum')
        case 'domain':
          return call('expressionDomain', go.number(type.base))
        case 'array':
          return call('expressionArray', go.number(type.element))
        case 'range':
          return call('expressionRange', go.number(type.subtype))
        case 'multirange':
          return call('expressionMultirange', go.number(type.range))
        case 'composite':
          return call(
            'expressionComposite',
            go.composite(
              go.slice(id('string')),
              type.fields.map((field) => go.string(field.name)),
            ),
            go.composite(
              go.slice(id('uint32')),
              type.fields.map((field) => go.number(field.type)),
            ),
          )
        default:
          throw new Error(`No codec registration for ${type.name}`)
      }
    })
  const support = printGoFile({
    package: options.packageName,
    imports: normalizeGoImports([
      { path: 'github.com/jackc/pgx/v5/pgtype' },
      ...(encodedUsed ? [{ path: 'sync' }] : []),
      ...(types.has(moneyOid) ? [{ path: goRuntimeModule, as: 'pgsid' }] : []),
    ]),
    declarations: [
      go.function(
        'expressionTypeMap',
        [],
        [{ type: go.pointer(go.selector(id('pgtype'), 'Map')) }],
        [
          go.assign([id('m')], [go.call(go.selector(id('pgtype'), 'NewMap'))]),
          go.expression(go.call(id('registerNulls'), [id('m')])),
          // The evaluator writes and reads a container's money as the C locale does.
          ...(types.has(moneyOid)
            ? [
                go.expression(
                  go.call(go.selector(id('pgsid'), 'RegisterSettings'), [
                    id('m'),
                    go.composite(go.selector(id('pgsid'), 'Settings'), [
                      go.keyValue(
                        'MoneyLocale',
                        go.composite(
                          go.index(
                            go.selector(id('pgsid'), 'Null'),
                            go.selector(id('pgsid'), 'MoneyLocale'),
                          ),
                          [
                            go.keyValue('V', go.selector(id('pgsid'), 'MoneyLocaleC')),
                            go.keyValue('Valid', go.ident('true')),
                          ],
                        ),
                      ),
                    ]),
                  ]),
                ),
              ]
            : []),
          ...registrations,
          go.return(id('m')),
        ],
      ),
    ],
    // The null wrappers inside an array or a composite are read and written by the same plans a
    // query's connection is given.
    source: `${supportSource(options.packageName)}${[...payloadsUsed].sort().map(payloadSource).join('')}${encodedUsed ? encodedSource : ''}\n${runtimeSourceBody('null-plans.go')}`,
  })
  // The package's support, and the array dimension checks queries use for entries that declare
  // dimensions.
  const runtimes = [
    { path: 'pgsid.go', content: support, source: "the expressions' support" },
    ...(arrays
      ? [
          {
            path: 'pgsid_array.go',
            content: goArrayRuntimeFile(options.packageName),
            source: 'the array dimension checks',
          },
        ]
      : []),
  ]
  try {
    const declared = goDeclaredNames(runtimes.map((file) => file.content))
    assertUniqueGoNames(
      [
        ...packageNames,
        ...runtimes.flatMap(({ source }, index) =>
          declared[index]!.map((generated) => ({ source, generated })),
        ),
      ],
      'declaration in Go expression package',
    )
  } catch (error) {
    if (!(error instanceof GeneratedGoNameCollisionError)) throw error
    return failure('generated-name-collision', error.message, ordered[0]!.query.id)
  }
  files.push(...runtimes.map(({ path, content }) => ({ path, content })))
  return {
    files,
    evaluatorUse: {
      kind: 'evaluator',
      checks: { path: 'internal/evaluator/checks.go', parts: group.parts },
      // The expressions' files convert their parameters' texts through the evaluator too.
      sources: files.map((file) => file.content),
    },
    values,
    failures,
    diagnostics: [],
  }
}
