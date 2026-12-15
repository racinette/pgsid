import {
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import {
  goArrayRuntimeFile,
  goArrayRuntimeNames,
  goFailureInterfaceName,
  goFailureMembers,
} from './nulls.js'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, GoTypeImport } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  plannedExpressionFunction,
  type ExpressionFunction,
  type PlannedExpressionFunction,
} from '../../query/expression-functions.js'
import { normalizeQueryName } from '../../query-file.js'
import type { CheckExecutionContext } from '../shared/check-rust-evaluator.js'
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
import { parameterTextConversion } from '../shared/parameter-text.js'
import {
  go,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoStatement,
} from './ast.js'
import type { GoEvaluatorLocation, GoEvaluatorUse } from './evaluator.js'
import { normalizeGoImports } from './imports.js'
import { goCallable } from './sql/check-public-inputs.js'
import { assertUniqueGoNames, GeneratedGoNameCollisionError, goName } from './names.js'
import { PGX_DEFAULT_TYPES } from './pgx-types.generated.js'
import { goEnumDeclarations } from './schema.js'
import {
  addGoNullImport,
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
  // The pgsid value package's types the package names.
  values: ReadonlySet<string>
  // Sealed per-expression failure interfaces to emit in the pgsid value package.
  failures: ReadonlyMap<string, readonly string[]>
  diagnostics: readonly GoExpressionDiagnostic[]
}

// A parameter reaches the evaluator as the text pgx would send for it, and the value comes back as
// the text the server would send, which pgx reads into the type a query would scan. The type map
// is pgx's own, with the user-defined types the expressions reach registered as a connection
// would load them; their OIDs only key this map.
const supportSource = (
  packageName: string,
  valueImportPath: string,
  evaluatorImportPath: string,
) => `package ${packageName}

import (
	"encoding/hex"
	"errors"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "${valueImportPath}"
	checkruntime "${evaluatorImportPath}/checkruntime"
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
	return checkruntime.MakeByteaValue(hex.EncodeToString(text)), nil
}
// An array parameter its declared dimensions refuse fails as a query sending it would.
func expressionArrayInput(value any, err error) (any, pgsid.ExpressionFailure) {
	if err != nil {
		return nil, pgsid.NewConversionError(err)
	}
	return value, nil
}
// A value only the database decides says why and names the declarable settings it waits on, as a
// CHECK's evaluation does, where the evaluation tells them through the requirement code given.
func expressionText(value checkruntime.TextValue, requirement func() int) (*string, pgsid.ExpressionFailure) {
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
		return nil, pgsid.NewUnsupported("The evaluator does not implement the behaviour the value needs.")
	}
	reason := -1
	if requirement != nil {
		reason = requirement()
	}
	var waits []string
	for _, wait := range checkruntime.CheckRequirementWaits(reason) {
		if wait.Kind == checkruntime.TextValueValue {
			waits = append(waits, wait.Value)
		}
	}
	description := checkruntime.CheckRequirementMessage(reason)
	if description.Kind == checkruntime.TextValueValue {
		return nil, pgsid.NewUndecidedDatabase(strings.TrimRightFunc(description.Value, unicode.IsSpace), waits)
	}
	return nil, pgsid.NewUndecidedDatabase("The value depends on the database or the session.", waits)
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

// The value package types the support source names.
const supportValues = [
  'ExpressionFailure',
  'NewConversionError',
  'NewSQLError',
  'NewUnsupported',
  'NewUndecidedDatabase',
]

const id = go.ident

// How a described type reaches the map: pgx's own codec, or one registered from its catalog
// row. A base type pgx has no codec for is registered as text, as pgx registers its own
// text-only types, so its value passes through the Go type's text reading and writing. A pseudo
// type has no values to carry.
const registration = (type: DescribedType): 'known' | 'registered' | 'unsupported' =>
  PGX_DEFAULT_TYPES.has(type.oid) ? 'known' : type.kind === 'pseudo' ? 'unsupported' : 'registered'

export function renderGoExpressionPackage(
  analyses: readonly QueryAnalysisItem[],
  config: Config,
  catalog: CatalogSnapshot | undefined,
  options: {
    packageName: string
    importPath: string
    valueImportPath: string
    evaluator: GoEvaluatorLocation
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
    const binding = analysis.expressionBindings?.text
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
  // An expression function returns one answer, so rows whose order SQL leaves open take the
  // evaluator's.
  const executionContext: CheckExecutionContext = {
    ...config.sql.codegen?.checks,
    rowOrder: 'sorted',
  }
  const conversion = parameterTextConversion(executionContext)
  if (typeof conversion === 'string')
    return failure(
      'expression-unsupported',
      `Expression ${JSON.stringify(ordered[0]!.query.name)} cannot be evaluated outside the database: ${conversion}`,
      ordered[0]!.query.id,
    )
  const planned: Extract<PlannedExpressionFunction, { kind: 'planned' }>[] = []
  for (const [index, item] of bound.entries()) {
    const plan = plannedExpressionFunction(item.planning, executionContext)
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
  const reads = planned.flatMap((item, index) => (item.bind ? [{ index, bind: item.bind }] : []))
  const group = prepareCheckRustValueGroup(
    [
      ...ordered.map((analysis, index) => ({
        expression: planned[index]!.value,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames('expression', analysis.query.name),
      })),
      ...reads.map(({ index, bind }) => ({
        expression: bind,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames('bind', ordered[index]!.query.name),
      })),
    ],
    executionContext,
  )
  const bindEntries = new Map(
    reads.map(({ index }, at) => [index, group.values[ordered.length + at]!] as const),
  )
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

  // The enums the values and parameters are, as themselves, as an array's elements or as a
  // domain's base. Where no schema package declares them, the package declares these itself.
  const reached = new Set<number>()
  const reach = (oid: number | undefined): void => {
    const type = oid === undefined ? undefined : types.get(oid)
    if (type === undefined || reached.has(type.oid)) return
    reached.add(type.oid)
    if (type.kind === 'array') reach(type.element)
    if (type.kind === 'domain') reach(type.base)
  }
  for (const analysis of ordered) {
    for (const oid of analysis.description?.parameterTypeOids ?? []) reach(oid)
    reach(analysis.description?.columnTypeOids?.[0])
  }
  const enumerations = (options.context?.localEnums ?? [])
    .filter((item) => item.oid !== undefined && reached.has(item.oid))
    .sort((left, right) => {
      const [first, second] = [left, right].map((item) => `${item.schema}.${item.name}`)
      return first! < second! ? -1 : first! > second! ? 1 : 0
    })
  const context: GoTypeContext | undefined = options.context?.localEnums
    ? { ...options.context, localEnums: enumerations }
    : options.context
  let enums: { source: string; declarations: GoDeclaration[] }[]
  try {
    enums = enumerations.map((item) => ({
      source: `enum ${item.schema}.${item.name}`,
      declarations: goEnumDeclarations(item),
    }))
  } catch (error) {
    if (!(error instanceof GeneratedGoNameCollisionError)) throw error
    return failure('generated-name-collision', error.message, ordered[0]!.query.id)
  }
  // The names the package's files declare, which share its scope.
  const packageNames = enums.flatMap(({ source, declarations }) =>
    declarations.map((declaration) => ({ source, generated: declaration.name })),
  )

  const structs = config.sql.codegen?.go?.nulls === 'structs'
  const values = new Set<string>(supportValues)
  const failures = new Map<string, readonly string[]>()
  const files: { path: string; content: string }[] = []
  let arrays = false
  for (const [index, analysis] of ordered.entries()) {
    const entry = group.values[index]!
    if (entry.kind !== 'supported') continue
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
        undefined,
        context,
        declaredDimensions(definition, { parameter: position + 1 }, parameterTypes[position])
          ?.dimensions,
      )
      imports.push(...resolved.imports)
      const source = named.get(position + 1) ?? `param_${position + 1}`
      const type = nullableGoType(resolved.type, parameter.notNull, config)
      addGoNullImport(imports, config, context, type)
      return {
        source,
        field: goName(source),
        nullStruct: structs && !parameter.notNull,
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
      undefined,
      context,
      declaredDimensions(definition, { column: valueName }, analysis.description?.columnTypes?.[0])
        ?.dimensions,
    )
    imports.push(...valueType.imports)
    if (valueType.arrayDimensions || fields.some((field) => field.array)) arrays = true
    const notNull = analysis.contract.outputs[0]?.notNull ?? false
    const result = nullableGoType(valueType.type, notNull, config)
    addGoNullImport(imports, config, context, result)
    const bindEntry = bindEntries.get(index)
    const reading = bindEntry?.kind === 'supported' ? bindEntry : null
    const outcome = outcomeAnalyzer.analyzeTextExpression({
      entry,
      bindEntry: reading,
      executionContext,
      parameters: fields.map((field, position): TextParameterInputFact => {
        const info = goScalarTextFact(field.oid, Boolean(field.array), field.type)
        return {
          nullable: !(analysis.contract.params[position]?.notNull ?? false),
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
      canOutputDecodeConversion: goScalarTextFact(
        valueOid,
        Boolean(valueType.arrayDimensions),
        result,
      ).canOutputDecodeConversion,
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
      ...new Set([...(reading?.inputs ?? []), ...entry.inputs].map((input) => input.name)),
    ]
    const inputs = inputNames.map((input, position) => {
      const field = fields[Number(input.slice(1)) - 1]
      if (!field) throw new Error(`Expression input ${input} names no parameter`)
      return { field, variable: `input${position + 1}`, received: `received${position + 1}` }
    })
    // Each parameter's text as the server converts it from the client's encoding before the
    // type's input reads it; a failure there stays in the value, raised where the server reads it.
    const variables = new Map(
      inputNames.map((input, position) => [input, inputs[position]!.received]),
    )
    const entryCall = (entryName: string, called: { inputs: readonly { name: string }[] }) =>
      go.call(
        go.selector(
          id('checkrust'),
          entryName.replace(/(^|_)([a-z0-9])/gu, (_, _separator, part: string) =>
            part.toUpperCase(),
          ),
        ),
        called.inputs.map((input) => id(variables.get(input.name)!)),
      )
    // An entry's text, and where its value can name settings it waits on, the function giving the
    // requirement code that names them.
    const textOf = (called: {
      entryName: string
      requirementEntryName?: string
      inputs: readonly { name: string }[]
    }): GoExpression =>
      go.call(id('expressionText'), [
        entryCall(called.entryName, called),
        called.requirementEntryName === undefined
          ? id('nil')
          : {
              kind: 'function-literal',
              parameters: [],
              results: [{ type: id('int') }],
              body: [go.return(entryCall(called.requirementEntryName, called))],
            },
      ])
    const text = id('text')
    const reader = `read${name}`
    const scan = (target: GoExpression): GoStatement =>
      go.assign(
        [id('err')],
        [go.call(id('expressionScan'), [go.number(valueOid), go.dereference(text), target])],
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
                ? go.call(go.selector(id('pgsid'), `Narrow${failureInterfaceName}`), [rawErr])
                : rawErr,
            )
          : go.expression(go.call(id('panic'), [rawErr])),
      ])
    const body: GoStatement[] = [
      go.variable('rawErr', go.selector(id('pgsid'), 'ExpressionFailure')),
      ...inputs.flatMap(({ field, variable, received }) => {
        const selected = go.selector(id('params'), field.field)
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
                ...conversion.settings.map((setting) => id(setting ? 'true' : 'false')),
              ]),
            ],
          ),
        ]
      }),
      // The server reads every parameter before it plans the statement.
      ...(reading ? [go.assign([id('_'), rawErr], [textOf(reading)], '='), onRawErr()] : []),
      go.assign([text, rawErr], [textOf(entry)]),
      onRawErr(),
      go.assign([id('value'), rawErr], [go.call(id(reader), [text])], '='),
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
      ...(valueType.arrayDimensions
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
        : notNull || result.kind === 'slice' || result.kind === 'map'
          ? [scan(go.address(id('value')))]
          : structs
            ? [
                go.assign([go.selector(id('value'), 'Valid')], [id('true')], '='),
                scan(go.address(go.selector(id('value'), 'V'))),
              ]
            : [
                go.assign([id('value')], [go.call(id('new'), [valueType.type])], '='),
                scan(id('value')),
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
              go.selector(id('pgsid'), failureInterfaceName ?? 'ExpressionFailure'),
            ),
          ]
        : []),
      go.function(
        name,
        [{ names: ['params'], type: id(`${name}Params`) }],
        fallible
          ? [
              { names: ['value'], type: result },
              { names: ['err'], type: id(`${name}Failure`) },
            ]
          : [{ names: ['value'], type: result }],
        body,
      ),
      go.function(
        reader,
        [{ names: ['text'], type: go.pointer(id('string')) }],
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
          { path: options.valueImportPath, as: 'pgsid' },
          { path: `${options.importPath}/checkrust`, as: 'checkrust' },
          ...(inputs.length
            ? [{ path: `${options.evaluator.importPath}/pg_catalog`, as: 'pg_catalog' }]
            : []),
        ]),
        declarations,
      }),
    })
  }

  try {
    assertUniqueGoNames(
      [
        ...packageNames,
        ...(arrays
          ? goArrayRuntimeNames.map((name) => ({
              source: 'the array dimension checks',
              generated: name,
            }))
          : []),
      ],
      'declaration in Go expression package',
    )
  } catch (error) {
    if (!(error instanceof GeneratedGoNameCollisionError)) throw error
    return failure('generated-name-collision', error.message, ordered[0]!.query.id)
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
    imports: normalizeGoImports([{ path: 'github.com/jackc/pgx/v5/pgtype' }]),
    declarations: [
      ...enums.flatMap((item) => item.declarations),
      go.function(
        'expressionTypeMap',
        [],
        [{ type: go.pointer(go.selector(id('pgtype'), 'Map')) }],
        [
          go.assign([id('m')], [go.call(go.selector(id('pgtype'), 'NewMap'))]),
          ...registrations,
          go.return(id('m')),
        ],
      ),
    ],
    source: supportSource(
      options.packageName,
      options.valueImportPath,
      options.evaluator.importPath,
    ),
  })
  files.push(
    { path: 'pgsid.go', content: support },
    // The array dimension checks queries use, for entries that declare dimensions.
    ...(arrays
      ? [
          {
            path: 'pgsid_array.go',
            content: goArrayRuntimeFile(options.packageName),
          },
        ]
      : []),
  )
  return {
    files,
    evaluatorUse: {
      location: options.evaluator,
      checks: { path: 'checkrust/checks.go', parts: group.parts },
      // The expressions' files convert their parameters' texts through the evaluator too.
      sources: files.map((file) => file.content),
    },
    values,
    failures,
    diagnostics: [],
  }
}
