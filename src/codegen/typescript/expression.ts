import ts from 'typescript'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, TypeImport } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import { plannedExpressionFunction } from '../../query/expression-functions.js'
import {
  settingConstant,
  settingNames,
  settingsReadBy,
  settingsWaitedOn,
  type SettingName,
} from '../shared/check-settings.js'
import { checkRustValueEntryNames } from '../shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../shared/check-rust-source.js'
import { typescriptRuntimeName } from '../shared/check-rust-transpile.js'
import {
  createExpressionModuleOutcomeAnalyzer,
  isFallibleOutcome,
  isFullyOpenOutcome,
  type EncodedTextFact,
  type ExpressionOutcomeSummary,
  type TextParameterInputFact,
} from '../shared/expression-outcomes.js'
import { parameterTextConversion, textReadsEncoding } from '../shared/parameter-text.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import {
  typescriptArrayDimensions,
  typescriptCodec,
  withTypescriptValueTypes,
  type TypescriptCodec,
} from './sql/codecs.js'
import {
  exportModifier,
  factory,
  globalValue,
  importDeclarations,
  nullableType,
  printFile,
  printUsedFile,
} from './ast.js'
import {
  camelCase,
  decodeExpression,
  encodeExpression,
  globalThisCollision,
  namedImport,
  objectType,
  pascalCase,
  type TypescriptQueryDiagnostic,
} from './query.js'
import { enumDeclarations, type DeclaredEnums } from './enum-types.js'
import { resolveTypescriptPgType, type TypescriptTypeContext } from './type-mapping.js'
import { withSharedRuntimeHelpers } from './runtime-helpers.js'
import {
  typescriptEvaluatorModule,
  typescriptQueryableModule,
  typescriptSettingsModule,
} from './runtime-package.js'

export interface RenderTypescriptExpressionOptions {
  catalog?: CatalogSnapshot
  nativeModuleSpecifier?: TypescriptTypeContext['nativeModuleSpecifier']
  typesModuleSpecifier: string
  // The module of the project's evaluations, which holds the expression's.
  checkRustModuleSpecifier: string
  // The expression's file, which its evaluator entries are named by where one evaluator holds the
  // entries of several files.
  module?: string
}

export interface TypescriptExpressionArtifacts {
  types: string | null
  runtime: string | null
  checkRustParts: CheckRustParts | null
  diagnostics: readonly TypescriptQueryDiagnostic[]
}

// The runtime package's reader of a setting as the evaluator takes it.
const typescriptSettingArgument = (name: SettingName): string => `${camelCase(name)}Argument`

// A payload's type where it is an object of the evaluator's, which the codec tells.
const objectPayload = (name: string): { name: string; payload: ts.TypeNode } => ({
  name,
  payload: factory.createIndexedAccessTypeNode(
    factory.createTypeReferenceNode('Parameters', [
      factory.createTypeQueryNode(factory.createIdentifier(`unwrap${name}`)),
    ]),
    factory.createLiteralTypeNode(factory.createNumericLiteral(0)),
  ),
})

// The names a payload type's codec goes by, and its payload's TypeScript type.
const payloadCodecs: Readonly<Record<string, { name: string; payload: ts.TypeNode }>> = {
  'pg_catalog.date': {
    name: 'Date',
    payload: factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword),
  },
  'pg_catalog."timestamp"': {
    name: 'Timestamp',
    payload: factory.createKeywordTypeNode(ts.SyntaxKind.BigIntKeyword),
  },
  'pg_catalog.timestamptz': {
    name: 'Timestamptz',
    payload: factory.createKeywordTypeNode(ts.SyntaxKind.BigIntKeyword),
  },
  'pg_catalog."interval"': objectPayload('Interval'),
  'pg_catalog.inet': objectPayload('Inet'),
  'pg_catalog.cidr': objectPayload('Cidr'),
  'pg_catalog.macaddr': objectPayload('Macaddr'),
  'pg_catalog.macaddr8': objectPayload('Macaddr8'),
  'pg_catalog.money': objectPayload('Money'),
  'pg_catalog."bit"': objectPayload('Bit'),
  'pg_catalog.varbit': objectPayload('Varbit'),
  'pg_catalog.point': objectPayload('Point'),
  'pg_catalog.line': objectPayload('Line'),
  'pg_catalog.lseg': objectPayload('Lseg'),
  'pg_catalog.box': objectPayload('Box'),
  'pg_catalog.path': objectPayload('Path'),
  'pg_catalog.polygon': objectPayload('Polygon'),
  'pg_catalog.circle': objectPayload('Circle'),
  'pg_catalog.tsvector': objectPayload('Tsvector'),
  'pg_catalog.tsquery': objectPayload('Tsquery'),
  'pg_catalog."char"': objectPayload('Char'),
  'pg_catalog.pg_lsn': objectPayload('PgLsn'),
  'pg_catalog.tid': objectPayload('Tid'),
  'pg_catalog.pg_snapshot': objectPayload('PgSnapshot'),
  'pg_catalog.txid_snapshot': objectPayload('TxidSnapshot'),
  'pg_catalog.int2vector': objectPayload('Int2vector'),
  'pg_catalog.oidvector': objectPayload('Oidvector'),
  'pg_catalog.jsonpath': objectPayload('Jsonpath'),
  'pg_catalog.xml': objectPayload('Xml'),
  'pg_catalog."json"': objectPayload('Json'),
  'pg_catalog.jsonb': objectPayload('Jsonb'),
}

const documentPayloadTypes: ReadonlySet<string> = new Set([
  'pg_catalog."json"',
  'pg_catalog.jsonb',
  'pg_catalog.jsonpath',
])

function typescriptParameterInputFact(
  codec: TypescriptCodec,
  nullable: boolean,
): TextParameterInputFact {
  if (codec.kind === 'enum')
    return { nullable, textFact: 'utf8', canInputConversion: false, canInputUnsupported: true }
  if (codec.kind === 'scalar') {
    switch (codec.name) {
      case 'Bool':
        return {
          nullable,
          textFact: 'ascii-bool',
          canInputConversion: false,
          canInputUnsupported: false,
        }
      case 'Int2':
      case 'Int4':
      case 'Oid':
      case 'Xid':
      case 'Cid':
        return {
          nullable,
          textFact: 'ascii-safe-int',
          canInputConversion: true,
          canInputUnsupported: false,
        }
      case 'Int8':
      case 'Xid8':
        return {
          nullable,
          textFact: 'ascii-bigint',
          canInputConversion: false,
          canInputUnsupported: true,
        }
      case 'Float':
        return {
          nullable,
          textFact: 'ascii-float8',
          canInputConversion: false,
          canInputUnsupported: false,
        }
      case 'Float4':
        return {
          nullable,
          textFact: 'ascii-float4',
          canInputConversion: false,
          canInputUnsupported: false,
        }
      // A uuid is sent as its canonical text, read here as any text is.
      case 'Text':
      case 'Uuid':
        return { nullable, textFact: 'utf8', canInputConversion: true, canInputUnsupported: true }
    }
  }
  return {
    nullable,
    textFact: 'any' as EncodedTextFact,
    canInputConversion: true,
    canInputUnsupported: true,
  }
}

// The evaluator gives no label but those the code is generated with.
const typescriptOutputDecodeCanFail = (codec: TypescriptCodec): boolean =>
  codec.kind !== 'enum' &&
  !(
    codec.kind === 'scalar' &&
    [
      'Bool',
      'Int2',
      'Int4',
      'Int8',
      'Oid',
      'Xid',
      'Cid',
      'Xid8',
      'Float',
      'Float4',
      'Text',
      'Bytea',
      'Numeric',
      'Uuid',
      'Time',
      'Timetz',
      'Tsvector',
      'Tsquery',
      'Xml',
      'Json',
      'Jsonb',
      'Char',
      'PgLsn',
      'Tid',
      'PgSnapshot',
      'TxidSnapshot',
      'Jsonpath',
      'Refcursor',
      'Int2vector',
      'Oidvector',
      'Aclitem',
      'Regclass',
      'Regcollation',
      'Regconfig',
      'Regdictionary',
      'Regnamespace',
      'Regoper',
      'Regoperator',
      'Regproc',
      'Regprocedure',
      'Regrole',
      'Regtype',
    ].includes(codec.name)
  )

function typescriptErrorTypeNode(outcome: ExpressionOutcomeSummary): ts.TypeNode {
  const pgsidRef = (name: string, typeArgs?: ts.TypeNode[]): ts.TypeNode =>
    factory.createTypeReferenceNode(
      factory.createQualifiedName(factory.createIdentifier('pgsid'), name),
      typeArgs,
    )
  if (isFullyOpenOutcome(outcome)) return pgsidRef('ExpressionError')
  const arms: ts.TypeNode[] = []
  if (outcome.openSqlError) {
    arms.push(pgsidRef('SqlError'))
  } else if (outcome.sqlCodes.length > 0) {
    const codeNodes = outcome.sqlCodes.map((code) =>
      factory.createLiteralTypeNode(factory.createStringLiteral(code)),
    )
    const codeType = codeNodes.length === 1 ? codeNodes[0]! : factory.createUnionTypeNode(codeNodes)
    arms.push(pgsidRef('SqlError', [codeType]))
  }
  if (outcome.conversion) arms.push(pgsidRef('ConversionError'))
  return arms.length === 1 ? arms[0]! : factory.createUnionTypeNode(arms)
}

// The failure as the declared error type, which holds every failure the evaluator can return. Any
// other is a defect of that claim and is thrown, as a panic.
function declaredFailureFunction(
  name: ts.Identifier,
  errorType: string,
  outcome: ExpressionOutcomeSummary,
): ts.FunctionDeclaration {
  const error = factory.createIdentifier('error')
  const kind = factory.createPropertyAccessExpression(error, 'kind')
  const is = (left: ts.Expression, value: string): ts.Expression =>
    factory.createBinaryExpression(
      left,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      factory.createStringLiteral(value),
    )
  const either = (conditions: readonly ts.Expression[]): ts.Expression =>
    conditions.reduce((all, condition) =>
      factory.createBinaryExpression(all, ts.SyntaxKind.BarBarToken, condition),
    )
  const declared: ts.Expression[] = []
  if (outcome.openSqlError) declared.push(is(kind, 'sql'))
  else if (outcome.sqlCodes.length > 0)
    declared.push(
      factory.createBinaryExpression(
        is(kind, 'sql'),
        ts.SyntaxKind.AmpersandAmpersandToken,
        factory.createParenthesizedExpression(
          either(
            outcome.sqlCodes.map((code) =>
              is(factory.createPropertyAccessExpression(error, 'code'), code),
            ),
          ),
        ),
      ),
    )
  if (outcome.conversion) declared.push(is(kind, 'conversion'))
  return factory.createFunctionDeclaration(
    undefined,
    undefined,
    name,
    undefined,
    [
      factory.createParameterDeclaration(
        undefined,
        undefined,
        error,
        undefined,
        factory.createTypeReferenceNode(
          factory.createQualifiedName(factory.createIdentifier('pgsid'), 'ExpressionError'),
        ),
      ),
    ],
    factory.createTypeReferenceNode(errorType),
    factory.createBlock(
      [
        factory.createIfStatement(
          either(declared),
          factory.createReturnStatement(
            factory.createAsExpression(error, factory.createTypeReferenceNode(errorType)),
          ),
        ),
        factory.createThrowStatement(
          factory.createNewExpression(globalValue('Error'), undefined, [
            factory.createBinaryExpression(
              factory.createStringLiteral('pgsid: unexpected expression failure: '),
              ts.SyntaxKind.PlusToken,
              factory.createPropertyAccessExpression(error, 'message'),
            ),
          ]),
        ),
      ],
      true,
    ),
  )
}

export function renderTypescriptExpressionArtifacts(
  analysis: QueryAnalysisItem,
  config: Config,
  options: RenderTypescriptExpressionOptions,
): TypescriptExpressionArtifacts {
  const queryId = analysis.query.id
  const failed = (message: string): TypescriptExpressionArtifacts => ({
    types: null,
    runtime: null,
    checkRustParts: null,
    diagnostics: [{ code: 'expression-unsupported', severity: 'error', queryId, message }],
  })
  const binding = analysis.expressionBindings?.payload
  if (!binding) return failed(`Expression ${JSON.stringify(analysis.query.name)} did not bind`)
  if (binding.kind === 'refused')
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${binding.reason}`,
    )
  const bound = binding.function
  const name = pascalCase(analysis.query.name)
  const functionName = camelCase(analysis.query.name)
  if (functionName === 'globalThis')
    return {
      types: null,
      runtime: null,
      checkRustParts: null,
      diagnostics: [
        {
          code: 'generated-name-collision',
          severity: 'error',
          queryId,
          message: globalThisCollision('Expression', analysis.query.name),
        },
      ],
    }
  const planned = plannedExpressionFunction(bound.planning)
  if (planned.kind === 'refused')
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${planned.reason}`,
    )
  const group = prepareCheckRustValueGroup(
    [
      {
        expression: planned.value,
        type: bound.valueType,
        ...checkRustValueEntryNames(
          'expression',
          ...(options.module === undefined ? [] : [options.module]),
          analysis.query.name,
        ),
      },
      ...planned.reads.map((read, at) => ({
        expression: read,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames(
          'bind',
          ...(options.module === undefined ? [] : [options.module]),
          analysis.query.name,
          String(at),
        ),
      })),
    ],
    // An expression function returns one answer, so rows whose order SQL leaves open take the
    // evaluator's.
    { rowOrder: 'sorted' },
  )
  const [entry, ...bindEntries] = group.values
  const refused = [entry, ...bindEntries].find((item) => item?.kind !== 'supported')
  if (refused !== undefined || entry?.kind !== 'supported' || !group.parts)
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${refused?.kind === 'unsupported' ? refused.reason : 'the evaluator does not support it'}`,
    )
  const readings = bindEntries.flatMap((item) => (item.kind === 'supported' ? [item] : []))
  const conversion = parameterTextConversion()
  if (typeof conversion === 'string')
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${conversion}`,
    )

  const declaredEnums: DeclaredEnums = new Map()
  const context: TypescriptTypeContext = {
    ...(options.nativeModuleSpecifier
      ? { nativeModuleSpecifier: options.nativeModuleSpecifier }
      : { inlineNative: declaredEnums }),
  }
  const imports: TypeImport[] = []
  const parameterTypes = analysis.description?.parameterTypes ?? []
  const named = new Map(
    analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
  )
  // An array takes the dimensions its entry declares, and one dimension otherwise.
  const definition = analysis.query.definition
  const valueName = analysis.description?.columns?.[0] ?? ''
  assertDeclaredDimensionTargets(definition, analysis.contract.params.length, [valueName])
  const parameters = analysis.contract.params.map((parameter, index) => {
    const type = parameterTypes[index] ?? 'unknown'
    const target = { parameter: index + 1 }
    const dimensions = declaredDimensions(definition, target, type)?.dimensions
    const resolved = resolveTypescriptPgType(
      type,
      config,
      options.catalog,
      undefined,
      context,
      dimensions,
    )
    imports.push(...resolved.imports)
    return {
      number: index + 1,
      key: named.get(index + 1),
      type: nullableType(resolved.type, parameter.notNull),
      codec: typescriptArrayDimensions(
        typescriptCodec(type, options.catalog),
        dimensions,
        entryDimensionsSetting(definition, target, undefined, 'typescript'),
      ),
    }
  })
  const valueType = analysis.description?.columnTypes?.[0] ?? 'unknown'
  const valueTarget = { column: valueName }
  const valueDimensions = declaredDimensions(definition, valueTarget, valueType)?.dimensions
  const resolvedValue = resolveTypescriptPgType(
    valueType,
    config,
    options.catalog,
    undefined,
    context,
    valueDimensions,
  )
  imports.push(...resolvedValue.imports)
  const valueCodec = typescriptArrayDimensions(
    typescriptCodec(valueType, options.catalog),
    valueDimensions,
    entryDimensionsSetting(definition, valueTarget, undefined, 'typescript'),
  )
  const claim = analysis.contract.outputs[0]
  const value = claim?.alwaysNull
    ? factory.createLiteralTypeNode(factory.createNull())
    : nullableType(resolvedValue.type, claim?.notNull ?? false)

  const outputNullness: 'value' | 'nullable' | 'null' = claim?.alwaysNull
    ? 'null'
    : (claim?.notNull ?? false)
      ? 'value'
      : 'nullable'
  const payload = payloadCodecs[bound.valueType]
  const outcome = createExpressionModuleOutcomeAnalyzer(group.parts).analyzeTextExpression({
    entry,
    bindEntries: readings,
    parameters: parameters.map((parameter, index) => {
      const nullable = !(analysis.contract.params[index]?.notNull ?? false)
      const received = bound.payloadInputs[`$${index + 1}`]
      return received === undefined
        ? typescriptParameterInputFact(parameter.codec, nullable)
        : {
            nullable,
            textFact: 'any',
            canInputConversion: false,
            canInputUnsupported: false,
            payload: received,
          }
    }),
    outputNullness,
    canOutputDecodeConversion: payload === undefined && typescriptOutputDecodeCanFail(valueCodec),
  })
  const fallible = isFallibleOutcome(outcome)

  const positional = named.size === 0
  const paramsType = positional
    ? factory.createTypeOperatorNode(
        ts.SyntaxKind.ReadonlyKeyword,
        factory.createTupleTypeNode(parameters.map((parameter) => parameter.type)),
      )
    : objectType(
        parameters.map((parameter) => [parameter.key ?? `$${parameter.number}`, parameter.type]),
      )
  // The settings the evaluation reads: those of the entries and, where a parameter's text can hold
  // a character other than an ASCII one, those its conversion reads.
  const describedTypes = new Map(
    (analysis.description?.types ?? []).map((type) => [type.oid, type]),
  )
  const convertedInput = (input: string): boolean =>
    !Object.hasOwn(bound.payloadInputs, input) &&
    textReadsEncoding(
      analysis.description?.parameterTypeOids?.[Number(input.slice(1)) - 1] ?? 0,
      describedTypes,
    )
  // A json, jsonb or jsonpath parameter is handed over as its document or path, whose text beyond ASCII
  // the evaluator reads as a UTF8 server holds it.
  const documentInput = (input: string): boolean =>
    documentPayloadTypes.has(bound.payloadInputs[input] ?? '')
  // The settings that reading an entry's parameters takes, before the entry's own.
  const readingSettings = (item: { inputs: readonly { name: string }[] }): SettingName[] => [
    ...(item.inputs.some((input) => convertedInput(input.name)) ? conversion.settings : []),
    ...(item.inputs.some((input) => documentInput(input.name)) ? ['server_utf8' as const] : []),
  ]
  const entriesRead = [entry, ...readings]
  const settingsRead = settingNames.filter((setting) =>
    entriesRead.some(
      (item) => item.settings.includes(setting) || readingSettings(item).includes(setting),
    ),
  )
  const typeNames = [`${name}Params`, `${name}Value`, ...(fallible ? [`${name}Error`] : [])]
  const paramsName = `${name}Params`
  const valueTypeName = `${name}Value`
  const errorName = `${name}Error`
  const typesNamespaceImport = (alias: string, specifier: string): ts.ImportDeclaration =>
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        true,
        undefined,
        factory.createNamespaceImport(factory.createIdentifier(alias)),
      ),
      factory.createStringLiteral(specifier),
    )
  const types = withTypescriptValueTypes(
    printFile([
      ...(fallible ? [typesNamespaceImport('pgsid', typescriptQueryableModule)] : []),
      ...importDeclarations(imports),
      ...enumDeclarations(declaredEnums, name),
      factory.createTypeAliasDeclaration([exportModifier], paramsName, undefined, paramsType),
      factory.createTypeAliasDeclaration([exportModifier], valueTypeName, undefined, value),
      ...(fallible
        ? [
            factory.createTypeAliasDeclaration(
              [exportModifier],
              errorName,
              undefined,
              typescriptErrorTypeNode(outcome),
            ),
          ]
        : []),
    ]),
  )

  // Every parameter an entry reads is encoded first, in order, as a query sends them all; the
  // entry takes them in the order the evaluator declares them.
  const inputNames = [
    ...new Set(
      [...readings.flatMap((item) => item.inputs), ...entry.inputs].map((input) => input.name),
    ),
  ]
  const inputs = new Map(
    inputNames.map((input, position) => [input, factory.createIdentifier(`input${position + 1}`)]),
  )
  // Each parameter's text as the server converts it from the client's encoding before the type's
  // input reads it; a failure there stays in the value, raised where the server reads it.
  const received = new Map(
    inputNames.map((input, position) => [
      input,
      factory.createIdentifier(`received${position + 1}`),
    ]),
  )
  const receive = (input: string): ts.Expression =>
    factory.createCallExpression(
      factory.createPropertyAccessExpression(
        factory.createIdentifier('_checkRustOperations'),
        typescriptRuntimeName(conversion.rustName),
      ),
      undefined,
      [
        factory.createPropertyAccessExpression(inputs.get(input)!, 'value'),
        // An ASCII text is the same in every encoding, so its conversion is told none.
        ...conversion.settings.map((setting) =>
          convertedInput(input)
            ? factory.createIdentifier(settingConstant(setting))
            : factory.createFalse(),
        ),
      ],
    )
  const parameterRead = (
    input: string,
  ): { codec: TypescriptCodec; read: ts.Expression; name: ts.Expression } => {
    const number = Number(input.slice(1))
    const parameter = parameters[number - 1]
    if (!parameter) throw new Error(`Expression input ${input} names no parameter`)
    const read = factory.createElementAccessExpression(
      factory.createIdentifier('params'),
      parameter.key === undefined
        ? factory.createNumericLiteral(number - 1)
        : factory.createStringLiteral(parameter.key),
    )
    return {
      codec: parameter.codec,
      read,
      name: factory.createStringLiteral(parameter.key ?? input),
    }
  }
  const encoded = (input: string): ts.Expression => {
    const { codec, read, name } = parameterRead(input)
    return factory.createCallExpression(factory.createIdentifier('expressionInput'), undefined, [
      encodeExpression(codec, read, name),
    ])
  }
  // A payload type's parameter is handed over as the evaluator's value, with no text between.
  const receivedPayload = (input: string, type: string): ts.Expression => {
    const { read, name } = parameterRead(input)
    return factory.createCallExpression(
      factory.createIdentifier(`received${payloadCodecs[type]!.name}`),
      undefined,
      [
        read,
        name,
        ...(documentPayloadTypes.has(type)
          ? [factory.createIdentifier(settingConstant('server_utf8'))]
          : []),
      ],
    )
  }
  const argument = (input: string): ts.Expression => received.get(input)!
  const args = entry.inputs.map((input) => argument(input.name))
  const text = factory.createIdentifier(payload === undefined ? 'text' : 'payload')
  const entryCall = (entryName: string, inputs: ts.Expression[]): ts.Expression =>
    factory.createCallExpression(
      factory.createPropertyAccessExpression(
        factory.createIdentifier('_checkRust'),
        typescriptRuntimeName(entryName),
      ),
      undefined,
      inputs,
    )
  // The call of an entry, its text read as the server would send it, and where the entry's value
  // may name settings it waits on, the call giving the requirement code that names them; and the
  // absent ones among those the entry and its inputs' conversions read. A value the evaluator does
  // not answer is thrown under the expression's name.
  const textOf = (
    called: {
      entryName: string
      requirementEntryName?: string
      inputs: readonly { name: string }[]
      settings: readonly SettingName[]
    },
    given: ts.Expression[],
    reader = 'expressionText',
  ): ts.Expression => {
    const inputs = [
      ...given,
      ...called.settings.map((setting) => factory.createIdentifier(settingConstant(setting))),
    ]
    const read = settingsWaitedOn([...called.settings, ...readingSettings(called)])
    const lazily = (value: ts.Expression): ts.Expression =>
      factory.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        value,
      )
    return factory.createCallExpression(factory.createIdentifier(reader), undefined, [
      factory.createStringLiteral(analysis.query.name),
      entryCall(called.entryName, inputs),
      ...(called.requirementEntryName
        ? [lazily(entryCall(called.requirementEntryName, inputs))]
        : read.length
          ? [factory.createIdentifier('undefined')]
          : []),
      ...(read.length
        ? [
            lazily(
              factory.createCallExpression(factory.createIdentifier('absentSettings'), undefined, [
                factory.createIdentifier('settings'),
                factory.createArrayLiteralExpression(
                  read.map((setting) => factory.createStringLiteral(setting)),
                ),
              ]),
            ),
          ]
        : []),
    ])
  }
  const constant = (identifier: ts.Identifier, value: ts.Expression): ts.Statement =>
    factory.createVariableStatement(
      undefined,
      factory.createVariableDeclarationList(
        [factory.createVariableDeclaration(identifier, undefined, undefined, value)],
        ts.NodeFlags.Const,
      ),
    )
  const resultType: ts.TypeNode = fallible
    ? factory.createTypeReferenceNode(
        factory.createQualifiedName(factory.createIdentifier('pgsid'), 'Result'),
        [
          factory.createTypeReferenceNode(valueTypeName),
          factory.createTypeReferenceNode(errorName),
        ],
      )
    : factory.createTypeReferenceNode(valueTypeName)
  // A failure the declared error type holds is returned; any other is a defect, thrown.
  const declaredFailure = factory.createIdentifier('declaredFailure')
  const narrowedFailure =
    fallible && !isFullyOpenOutcome(outcome)
      ? declaredFailureFunction(declaredFailure, errorName, outcome)
      : null
  const failure = (error: ts.Expression): ts.Statement =>
    factory.createReturnStatement(
      factory.createObjectLiteralExpression([
        factory.createPropertyAssignment('ok', factory.createFalse()),
        factory.createPropertyAssignment(
          'error',
          narrowedFailure
            ? factory.createCallExpression(declaredFailure, undefined, [error])
            : error,
        ),
      ]),
    )
  const failedWith = (identifier: ts.Identifier): ts.Statement =>
    fallible
      ? factory.createIfStatement(
          factory.createPrefixUnaryExpression(
            ts.SyntaxKind.ExclamationToken,
            factory.createPropertyAccessExpression(identifier, 'ok'),
          ),
          failure(factory.createPropertyAccessExpression(identifier, 'error')),
        )
      : factory.createIfStatement(
          factory.createPrefixUnaryExpression(
            ts.SyntaxKind.ExclamationToken,
            factory.createPropertyAccessExpression(identifier, 'ok'),
          ),
          factory.createThrowStatement(factory.createPropertyAccessExpression(identifier, 'error')),
        )
  const decodedText = factory.createIdentifier('value')
  const decoded = factory.createCallExpression(
    factory.createIdentifier('expressionValue'),
    [
      factory.createTypeReferenceNode(valueTypeName),
      ...(payload === undefined ? [] : [payload.payload]),
    ],
    [
      factory.createPropertyAccessExpression(text, 'value'),
      factory.createArrowFunction(
        undefined,
        undefined,
        [factory.createParameterDeclaration(undefined, undefined, decodedText)],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        payload === undefined
          ? decodeExpression(
              valueCodec,
              decodedText,
              undefined,
              settingsRead.length ? () => factory.createIdentifier('settings') : undefined,
            )
          : factory.createConditionalExpression(
              factory.createStrictEquality(decodedText, factory.createNull()),
              undefined,
              factory.createNull(),
              undefined,
              factory.createCallExpression(
                factory.createIdentifier(`unwrap${payload.name}`),
                undefined,
                [decodedText],
              ),
            ),
      ),
      factory.createStringLiteral(outputNullness),
    ],
  )
  const result = factory.createIdentifier('result')
  const returned: ts.Statement[] = fallible
    ? [constant(result, decoded), failedWith(result), factory.createReturnStatement(result)]
    : [
        factory.createReturnStatement(
          factory.createCallExpression(factory.createIdentifier('expectOk'), undefined, [decoded]),
        ),
      ]
  const declaration = factory.createFunctionDeclaration(
    [exportModifier],
    undefined,
    functionName,
    undefined,
    [
      ...(settingsRead.length
        ? [
            factory.createParameterDeclaration(
              undefined,
              undefined,
              'settings',
              undefined,
              factory.createTypeReferenceNode(
                factory.createQualifiedName(factory.createIdentifier('pgsidSettings'), 'Settings'),
              ),
            ),
          ]
        : []),
      factory.createParameterDeclaration(
        undefined,
        positional ? factory.createToken(ts.SyntaxKind.DotDotDotToken) : undefined,
        // Named so that a compiler checking for unused parameters passes over it where the value
        // reads none of them.
        inputNames.length ? 'params' : '_params',
        undefined,
        factory.createTypeReferenceNode(paramsName),
      ),
    ],
    resultType,
    factory.createBlock(
      [
        ...settingsRead.map((setting) =>
          constant(
            factory.createIdentifier(settingConstant(setting)),
            factory.createCallExpression(
              factory.createIdentifier(typescriptSettingArgument(setting)),
              undefined,
              [factory.createIdentifier('settings')],
            ),
          ),
        ),
        ...inputNames.flatMap((input) => {
          const payload = bound.payloadInputs[input]
          return payload !== undefined
            ? [constant(received.get(input)!, receivedPayload(input, payload))]
            : [
                constant(inputs.get(input)!, encoded(input)),
                failedWith(inputs.get(input)!),
                constant(received.get(input)!, receive(input)),
              ]
        }),
        // The server reads every parameter, in turn, before it plans the statement.
        ...readings.flatMap((reading, at) => {
          const read = factory.createIdentifier(`read${at + 1}`)
          return [
            constant(
              read,
              textOf(
                reading,
                reading.inputs.map((input) => argument(input.name)),
              ),
            ),
            failedWith(read),
          ]
        }),
        constant(
          text,
          textOf(entry, args, payload === undefined ? 'expressionText' : 'expressionPayload'),
        ),
        failedWith(text),
        ...returned,
      ],
      true,
    ),
  )
  const wrapper = settingsRead.length
    ? ts.addSyntheticLeadingComment(
        declaration,
        ts.SyntaxKind.MultiLineCommentTrivia,
        `* Reads the settings ${settingsReadBy(settingsRead).join(', ')}. `,
        true,
      )
    : declaration

  const namespaceImport = (alias: string, specifier: string): ts.ImportDeclaration =>
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        false,
        undefined,
        factory.createNamespaceImport(factory.createIdentifier(alias)),
      ),
      factory.createStringLiteral(specifier),
    )
  const runtime = withTypescriptValueTypes(
    printUsedFile([
      namedImport(typeNames, options.typesModuleSpecifier, true),
      factory.createExportDeclaration(
        undefined,
        true,
        factory.createNamedExports(
          typeNames.map((type) => factory.createExportSpecifier(false, undefined, type)),
        ),
        factory.createStringLiteral(options.typesModuleSpecifier),
      ),
      namespaceImport('pgsid', typescriptQueryableModule),
      ...(settingsRead.length
        ? [typesNamespaceImport('pgsidSettings', typescriptSettingsModule)]
        : []),
      namespaceImport('_checkRust', options.checkRustModuleSpecifier),
      ...(inputNames.some((input) => !Object.hasOwn(bound.payloadInputs, input))
        ? [
            namespaceImport(
              '_checkRustOperations',
              typescriptEvaluatorModule('pg_catalog/operations.ts'),
            ),
          ]
        : []),
      ...withSharedRuntimeHelpers([wrapper, ...(narrowedFailure ? [narrowedFailure] : [])]),
    ]),
  )
  return {
    types,
    runtime,
    checkRustParts: group.parts,
    diagnostics: [],
  }
}
