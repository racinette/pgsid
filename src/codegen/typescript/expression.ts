import { posix } from 'node:path'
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
import type { CheckExecutionContext } from '../shared/check-rust-evaluator.js'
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
import { parameterTextConversion } from '../shared/parameter-text.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import {
  typescriptArrayDimensions,
  typescriptCodec,
  withTypescriptJsonValue,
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
  codecStatements,
  decodeExpression,
  encodeExpression,
  globalThisCollision,
  namedImport,
  objectType,
  pascalCase,
  synthesizedStatements,
  type TypescriptQueryDiagnostic,
} from './query.js'
import { resolveTypescriptPgType, type TypescriptTypeContext } from './type-mapping.js'

export interface RenderTypescriptExpressionOptions {
  catalog?: CatalogSnapshot
  nativeModuleSpecifier?: TypescriptTypeContext['nativeModuleSpecifier']
  typesModuleSpecifier: string
  typesQueryableModuleSpecifier?: string
  queryableModuleSpecifier: string
  numericModuleSpecifier: string
  checkRustModuleSpecifier: string
  // The expression's file, which its evaluator entries are named by where one evaluator holds the
  // entries of several files.
  module?: string
}

export interface TypescriptExpressionArtifacts {
  types: string | null
  runtime: string | null
  checkRustParts: CheckRustParts | null
  usesNumeric: boolean
  diagnostics: readonly TypescriptQueryDiagnostic[]
}

// The evaluator reads each parameter as the text a query would send for it and answers with the
// text the server would send back, so an expression converts through the codecs its queries use.
const evaluatorTextSource = `// A parameter as the bytes of the text a query sends for it, which a driver writes as UTF-8, or why
// no driver sends its value, which fails as a query sending it would.
function expressionInput(text: string | null | { readonly refused: string }): pgsid.Result<_checkRust.ByteaValue, pgsid.ExpressionError> {
  if (text === null) return { ok: true, value: _checkRust.byteaNull() }
  if (typeof text !== 'string') return { ok: false, error: new pgsid.ConversionError(text.refused) }
  const bytes = new TextEncoder().encode(text)
  const blocks: string[] = []
  for (let start = 0; start < bytes.length; start += 65536) {
    let block = ''
    for (const byte of bytes.subarray(start, start + 65536)) block += byte.toString(16).padStart(2, '0')
    blocks.push(block)
  }
  let hex: string
  try {
    hex = blocks.join('')
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return { ok: false, error: new pgsid.UnsupportedError("A parameter's text is longer as hex digits than the longest string the JavaScript engine holds.") }
  }
  return { ok: true, value: _checkRust.makeByteaValue(hex) }
}
// A value only the database decides says why and names the declarable settings it waits on, as a
// CHECK's evaluation does, where the evaluation tells them through the requirement code given.
function expressionText(value: _checkRust.TextValue, requirement?: () => number): pgsid.Result<string | null, pgsid.ExpressionError> {
  switch (value.kind) {
    case 'Value': return { ok: true, value: value.value }
    case 'Null': return { ok: true, value: null }
    case 'Error': return { ok: false, error: new pgsid.SqlError(value.value.state.toString(36).toUpperCase().padStart(5, '0'), _checkRust.sqlErrorMessage(value.value).message) }
    case 'Unimplemented': return { ok: false, error: new pgsid.UnsupportedError('The evaluator does not implement the behaviour the value needs.') }
  }
  const reason = requirement === undefined ? -1 : requirement()
  const description = _checkRust.checkRequirementMessage(reason)
  const waits = _checkRust.checkRequirementWaits(reason).flatMap((wait) => (wait.kind === 'Value' ? [wait.value] : []))
  return { ok: false, error: new pgsid.UndecidedDatabaseError(description.kind === 'Value' ? description.value.trimEnd() : 'The value depends on the database or the session.', waits) }
}
// The value read from the text the server would send, by the value's codec, as a query reads a
// column: a text the codec cannot read, or a NULL the value's type cannot hold, fails as reading the
// server's value into that type would.
function expressionValue<T>(text: string | null, decode: (text: string | null) => unknown, nullness: 'value' | 'nullable' | 'null'): pgsid.Result<T, pgsid.ExpressionError> {
  let value: unknown
  try {
    value = decode(text)
  } catch (error) {
    return { ok: false, error: new pgsid.ConversionError(error instanceof Error ? error.message : String(error), error) }
  }
  if (value === null && nullness === 'value') return { ok: false, error: new pgsid.ConversionError('The value is NULL, which its type cannot hold') }
  if (value !== null && nullness === 'null') return { ok: false, error: new pgsid.ConversionError('The value is not NULL, which its type cannot hold') }
  return { ok: true, value: value as T }
}
function expectOk<T>(result: pgsid.Result<T, pgsid.ExpressionError>): T {
  if (!result.ok) throw result.error
  return result.value
}`

function typescriptParameterInputFact(
  codec: TypescriptCodec,
  nullable: boolean,
): TextParameterInputFact {
  if (codec.kind === 'scalar') {
    switch (codec.name) {
      case 'Bool':
        return {
          nullable,
          textFact: 'ascii-bool',
          canInputConversion: false,
          canInputUnsupported: false,
        }
      case 'Int':
        return {
          nullable,
          textFact: 'ascii-safe-int',
          canInputConversion: true,
          canInputUnsupported: false,
        }
      case 'Bigint':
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
      case 'Text':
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

const typescriptOutputDecodeCanFail = (codec: TypescriptCodec): boolean =>
  !(
    codec.kind === 'scalar' &&
    ['Bool', 'Int', 'Bigint', 'Float', 'Float4', 'Text', 'Bytea'].includes(codec.name)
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
  if (outcome.database) arms.push(pgsidRef('UndecidedDatabaseError'))
  if (outcome.unsupported) arms.push(pgsidRef('UnsupportedError'))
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
  if (outcome.database) declared.push(is(kind, 'database'))
  if (outcome.unsupported) declared.push(is(kind, 'unsupported'))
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
    usesNumeric: false,
    diagnostics: [{ code: 'expression-unsupported', severity: 'error', queryId, message }],
  })
  const binding = analysis.expressionBindings?.text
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
      usesNumeric: false,
      diagnostics: [
        {
          code: 'generated-name-collision',
          severity: 'error',
          queryId,
          message: globalThisCollision('Expression', analysis.query.name),
        },
      ],
    }
  // An expression function returns one answer, so rows whose order SQL leaves open take the
  // evaluator's.
  const executionContext: CheckExecutionContext = {
    ...config.sql.codegen?.checks,
    rowOrder: 'sorted',
  }
  const planned = plannedExpressionFunction(bound.planning, executionContext)
  if (planned.kind === 'refused')
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${planned.reason}`,
    )
  const group = prepareCheckRustValueGroup(
    [
      {
        expression: planned.value,
        type: 'pg_catalog.text',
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
    executionContext,
  )
  const [entry, ...bindEntries] = group.values
  const refused = [entry, ...bindEntries].find((item) => item?.kind !== 'supported')
  if (refused !== undefined || entry?.kind !== 'supported' || !group.parts)
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${refused?.kind === 'unsupported' ? refused.reason : 'the evaluator does not support it'}`,
    )
  const readings = bindEntries.flatMap((item) => (item.kind === 'supported' ? [item] : []))
  const conversion = parameterTextConversion(executionContext)
  if (typeof conversion === 'string')
    return failed(
      `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${conversion}`,
    )

  const context: TypescriptTypeContext = {
    inlineNative: !options.nativeModuleSpecifier,
    nativeModuleSpecifier: options.nativeModuleSpecifier,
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
  const outcome = createExpressionModuleOutcomeAnalyzer(group.parts).analyzeTextExpression({
    entry,
    bindEntries: readings,
    executionContext,
    parameters: parameters.map((parameter, index) =>
      typescriptParameterInputFact(
        parameter.codec,
        !(analysis.contract.params[index]?.notNull ?? false),
      ),
    ),
    outputNullness,
    canOutputDecodeConversion: typescriptOutputDecodeCanFail(valueCodec),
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
  const typeNames = fallible
    ? [`${name}Params`, `${name}Value`, `${name}Error`]
    : [`${name}Params`, `${name}Value`]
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
  const types = withTypescriptJsonValue(
    printFile([
      ...(fallible
        ? [
            typesNamespaceImport(
              'pgsid',
              options.typesQueryableModuleSpecifier ?? options.queryableModuleSpecifier,
            ),
          ]
        : []),
      ...importDeclarations(imports),
      factory.createTypeAliasDeclaration([exportModifier], typeNames[0]!, undefined, paramsType),
      factory.createTypeAliasDeclaration([exportModifier], typeNames[1]!, undefined, value),
      ...(fallible
        ? [
            factory.createTypeAliasDeclaration(
              [exportModifier],
              typeNames[2]!,
              undefined,
              typescriptErrorTypeNode(outcome),
            ),
          ]
        : []),
    ]),
    true,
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
        ...conversion.settings.map((setting) =>
          setting ? factory.createTrue() : factory.createFalse(),
        ),
      ],
    )
  const encoded = (input: string): ts.Expression => {
    const number = Number(input.slice(1))
    const parameter = parameters[number - 1]
    if (!parameter) throw new Error(`Expression input ${input} names no parameter`)
    const read = factory.createElementAccessExpression(
      factory.createIdentifier('params'),
      parameter.key === undefined
        ? factory.createNumericLiteral(number - 1)
        : factory.createStringLiteral(parameter.key),
    )
    return factory.createCallExpression(factory.createIdentifier('expressionInput'), undefined, [
      encodeExpression(parameter.codec, read, factory.createStringLiteral(parameter.key ?? input)),
    ])
  }
  const argument = (input: string): ts.Expression => received.get(input)!
  const encodings = inputNames.map(encoded)
  const args = entry.inputs.map((input) => argument(input.name))
  const text = factory.createIdentifier('text')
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
  // may name settings it waits on, the call giving the requirement code that names them.
  const textOf = (
    called: { entryName: string; requirementEntryName?: string },
    inputs: ts.Expression[],
  ): ts.Expression =>
    factory.createCallExpression(factory.createIdentifier('expressionText'), undefined, [
      entryCall(called.entryName, inputs),
      ...(called.requirementEntryName
        ? [
            factory.createArrowFunction(
              undefined,
              undefined,
              [],
              undefined,
              factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
              entryCall(called.requirementEntryName, inputs),
            ),
          ]
        : []),
    ])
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
          factory.createTypeReferenceNode(typeNames[1]!),
          factory.createTypeReferenceNode(typeNames[2]!),
        ],
      )
    : factory.createTypeReferenceNode(typeNames[1]!)
  // A failure the declared error type holds is returned; any other is a defect, thrown.
  const declaredFailure = factory.createIdentifier('declaredFailure')
  const narrowedFailure =
    fallible && !isFullyOpenOutcome(outcome)
      ? declaredFailureFunction(declaredFailure, typeNames[2]!, outcome)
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
    [factory.createTypeReferenceNode(typeNames[1]!)],
    [
      factory.createPropertyAccessExpression(text, 'value'),
      factory.createArrowFunction(
        undefined,
        undefined,
        [factory.createParameterDeclaration(undefined, undefined, decodedText)],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        decodeExpression(valueCodec, decodedText),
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
  const wrapper = factory.createFunctionDeclaration(
    [exportModifier],
    undefined,
    functionName,
    undefined,
    [
      factory.createParameterDeclaration(
        undefined,
        positional ? factory.createToken(ts.SyntaxKind.DotDotDotToken) : undefined,
        // Named so that a compiler checking for unused parameters passes over it where the value
        // reads none of them.
        inputNames.length ? 'params' : '_params',
        undefined,
        factory.createTypeReferenceNode(typeNames[0]!),
      ),
    ],
    resultType,
    factory.createBlock(
      [
        ...inputNames.flatMap((input, position) => [
          constant(inputs.get(input)!, encodings[position]!),
          failedWith(inputs.get(input)!),
          constant(received.get(input)!, receive(input)),
        ]),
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
        constant(text, textOf(entry, args)),
        failedWith(text),
        ...returned,
      ],
      true,
    ),
  )

  const codecNames = new Set<string>()
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) codecNames.add(node.text)
    ts.forEachChild(node, collect)
  }
  collect(wrapper)
  const codecs = codecStatements(codecNames)
  const emits = (codec: string): boolean =>
    codecs.some(
      (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === codec,
    )
  const readsNumeric = emits('decodeNumeric')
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
  const runtime = withTypescriptJsonValue(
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
      namespaceImport('pgsid', options.queryableModuleSpecifier),
      namespaceImport('_checkRust', options.checkRustModuleSpecifier),
      ...(inputNames.length
        ? [
            namespaceImport(
              '_checkRustOperations',
              `${posix.dirname(options.checkRustModuleSpecifier)}/pg_catalog/operations.js`,
            ),
          ]
        : []),
      ...(readsNumeric ? [namespaceImport('_numeric', options.numericModuleSpecifier)] : []),
      ...synthesizedStatements(evaluatorTextSource),
      ...codecs,
      wrapper,
      ...(narrowedFailure ? [narrowedFailure] : []),
    ]),
  )
  return {
    types,
    runtime,
    checkRustParts: group.parts,
    usesNumeric: readsNumeric || emits('encodeNumeric'),
    diagnostics: [],
  }
}
