import ts from 'typescript'
import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { JsonSchemaAlternative } from '../shared/json-schema-lineage.js'
import { createTypescriptJsonSchemaGraphs } from './jsonschemas.js'
import type { Config, JsonSchemaDocument, TypeImport } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import { interpretValueLineage } from '../../query/value-lineage.js'
import {
  planArrayDimensionInputs,
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import { planJsonSchemaInputs } from '../shared/json-schema-inputs.js'
import {
  checkInputCases,
  checkParameterTypes,
  domainMessageName,
  inParameterOrder,
  parameterDomainConstraints,
  planCheckInputs,
  type CheckInputPlan,
} from '../shared/check-inputs.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { renderTypescriptSchemaCheckArtifacts } from './sql/catalog-checks.js'
import {
  typescriptParameterParts,
  typescriptParameterPartsSource,
  type TypescriptParameterParts,
} from './parameter-parts.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import { queryZodSchema } from './query-zod.js'
import { parsedHelpers, runtimeHelpersUsed, withSharedRuntimeHelpers } from './runtime-helpers.js'
import type { OutputLiterals } from '../../query/check-cases.js'
import {
  parameterInputReading,
  typescriptDomainBase,
  typescriptPublicCheckInput,
  typescriptArrayDimensions,
  typescriptCodec,
  typescriptCodecNames,
  typescriptCodecSource,
  typescriptQueryableSource,
  withTypescriptJsonValue,
  type TypescriptCodec,
} from './sql/codecs.js'
import {
  asyncModifier,
  exportModifier,
  factory,
  globalType,
  importDeclarations,
  inlinedStatements,
  intersectionType,
  namespaceMembers,
  nullableType,
  parseType,
  printFile,
  printSharedFile,
  printUsedFile,
  propertyName,
  unionType,
} from './ast.js'
import { checkCaseRefinements, checkLiteralType } from './check-case-types.js'
import { typescriptJsonSchemaBindings } from './json-schema-bindings.js'
import {
  typescriptJsonSchemaLineageValidatorDeclaration,
  UnsupportedJsonSchemaError,
  type GenerateTypescriptJsonSchemaValidatorOptions,
} from './json-schema-validator.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import { queryValidationErrorDeclarations } from './validation-diagnostics.js'
import {
  resolveTypescriptPgType,
  importedTypescriptType,
  typeName,
  type TypescriptTypeContext,
} from './type-mapping.js'
import { resolveTypescriptValueType, type ResolvedTypescriptValueType } from './value-type.js'

export type TypescriptQueryDiagnosticCode =
  | 'duplicate-output-name'
  | 'generated-name-collision'
  | 'invalid-type-mapping'
  | 'json-schema-validator'
  | 'output-type-shape'
  | 'parameter-type-shape'
  | 'json-schema-input-unsupported'
  | 'check-before-trigger'
  | 'expression-unsupported'

export interface TypescriptQueryDiagnostic {
  code: TypescriptQueryDiagnosticCode
  severity: 'warning' | 'error'
  queryId: string
  message: string
}

export interface RenderTypescriptQueryArtifactsOptions {
  emitRuntime?: boolean
  typesModuleSpecifier?: string
  catalog?: CatalogSnapshot
  // Reads the CHECK cases parameter types narrow to.
  checkCases?: CheckCaseCatalog
  nativeModuleSpecifier?: TypescriptTypeContext['nativeModuleSpecifier']
  jsonSchemasModuleSpecifier?: string
  queryableModuleSpecifier?: string
  jsonSchemaRuntimeModuleSpecifier?: string
  jsonSchemaValidator?: (alternative: JsonSchemaAlternative) => string | undefined
  jsonSchemaValidation?: (alternative: JsonSchemaAlternative) => string | undefined
  jsonSchemaPredicate?: GenerateTypescriptJsonSchemaValidatorOptions['schemaPredicate']
  jsonSchemaDiagnostic?: GenerateTypescriptJsonSchemaValidatorOptions['schemaValidation']
  checkRustModuleSpecifier?: string
  // The CHECK evaluator is translated by the caller, with other queries' checks.
  deferCheckRust?: boolean
  // The module holding the checks of the tables and domains the runtime checks, which the caller
  // writes from checkModule with every other query's; without it, the runtime holds them itself.
  checksModuleSpecifier?: string
  // The module holding the codecs, parameter readers and zod helpers, which the caller writes from
  // runtimeHelpers with every other module's; without it, the runtime holds those it uses itself.
  runtimeHelpersModuleSpecifier?: string
  // Where the runtime finds the numeric module (pgsid/numeric.ts), which the caller writes when
  // usesNumeric is set; by default beside the runtime's support module.
  numericModuleSpecifier?: string
}

export interface TypescriptQueryArtifacts {
  types: string | null
  runtime: string | null
  checkRust: string | null
  checkRustFiles?: {
    regex: string
    operations: string
    runtime: string
    language: string
    checks: string
  } | null
  checkRustParts?: CheckRustParts | null
  // What the runtime calls of the module checksModuleSpecifier names, with the tables, by schema
  // and name, and the domains, by OID, whose checks the module renders it from; null where the
  // runtime calls none of it or holds its checks itself.
  checkModule?: TypescriptCheckModuleUse | null
  // What the runtime calls of the module runtimeHelpersModuleSpecifier names.
  runtimeHelpers?: readonly string[]
  // The runtime reads or sends numerics: the numeric module must be written where
  // numericModuleSpecifier points, for the runtime to read them and its caller to make them.
  usesNumeric?: boolean
  diagnostics: readonly TypescriptQueryDiagnostic[]
}

export interface TypescriptCheckModuleUse {
  readonly tables: readonly { readonly schema: string; readonly name: string }[]
  readonly domains: readonly number[]
  // What the runtime calls of the module.
  readonly names: readonly string[]
}

// The namespace a query module reaches the shared checks module through.
const typescriptChecksNamespace = '_pgsidChecks'

// The checks of the tables a module's statements write and of the domains its container
// parameters hold, which those statements read their parameters and rows through.
const queryCheckRuntime = (
  config: Config,
  catalog: CatalogSnapshot | undefined,
  tables: readonly TableInfo[],
  containerDomains: readonly DomainInfo[],
  rustModuleSpecifier: string | undefined,
  deferRust: boolean,
): ReturnType<typeof renderTypescriptSchemaCheckArtifacts> =>
  renderTypescriptSchemaCheckArtifacts(tables, catalog?.domains ?? [], containerDomains, {
    rustModuleSpecifier,
    executionContext: config.sql.codegen?.checks,
    enums: catalog?.enums,
    rangeTypes: catalog?.rangeTypes,
    compositeTypeGraph: catalog?.compositeTypeGraph,
    functions: catalog?.functions,
    ...(catalog ? { catalogTables: catalog.tables } : {}),
    parameterReads: tables.length > 0 || containerDomains.length > 0,
    parameterDomainReads: containerDomains.length > 0,
    columnMappings: config.sql.codegen?.typescript?.mappings.column,
    embedded: true,
    ...(deferRust ? { deferRust: true } : {}),
  })

// The module every query module of an output imports the checks of what it writes from, once for
// all of them: each table's and domain's checks that any of them calls, with the CHECK result types,
// keeping what they reach. Two tables or domains whose checks come out under one name cannot share
// the module, which is reported.
export function renderTypescriptQueryChecksModule(
  config: Config,
  catalog: CatalogSnapshot,
  uses: readonly TypescriptCheckModuleUse[],
  evaluatorModuleSpecifier = './evaluator/checks.js',
):
  | {
      readonly kind: 'rendered'
      readonly source: string
      readonly rustParts: CheckRustParts | null
    }
  | {
      readonly kind: 'collision'
      readonly sources: readonly [string, string]
      readonly name: string
    } {
  const key = (schema: string, name: string) => JSON.stringify([schema, name])
  const tableKeys = new Set(
    uses.flatMap((use) => use.tables.map((table) => key(table.schema, table.name))),
  )
  const domainOids = new Set(uses.flatMap((use) => use.domains))
  const byName = <T extends { schema: string; name: string }>(left: T, right: T): number =>
    compareCodeUnits(left.schema, right.schema) || compareCodeUnits(left.name, right.name)
  const tables = catalog.tables
    .filter((table) => tableKeys.has(key(table.schema, table.name)))
    .sort(byName)
  const domains = catalog.domains.filter((domain) => domainOids.has(domain.oid)).sort(byName)
  if (tables.length !== tableKeys.size || domains.length !== domainOids.size)
    throw new Error('A query checks a table or domain the catalog does not hold')
  const rendered = queryCheckRuntime(
    config,
    catalog,
    tables,
    domains,
    evaluatorModuleSpecifier,
    true,
  )
  const statements = synthesizedStatements(rendered.checks)
  const declared = new Set(
    statements.flatMap((statement) =>
      (ts.isFunctionDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
      statement.name
        ? [statement.name.text]
        : [],
    ),
  )
  const sources = new Map<string, string[]>()
  for (const { source, generated } of rendered.generated ?? [])
    if (declared.has(generated) && !sources.get(generated)?.includes(source))
      sources.set(generated, [...(sources.get(generated) ?? []), source])
  for (const [generated, owners] of [...sources].sort(([left], [right]) =>
    compareCodeUnits(left, right),
  ))
    if (owners.length > 1)
      return { kind: 'collision', sources: [owners[0]!, owners[1]!], name: generated }
  return {
    kind: 'rendered',
    source: printSharedFile(statements, new Set(uses.flatMap((use) => use.names))),
    rustParts: rendered.rustParts ?? null,
  }
}

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

interface RenderedQuery {
  typeDeclarations: ts.Statement[]
  runtimeDeclarations: ts.Statement[]
  wrapper: ts.FunctionDeclaration
  imports: TypeImport[]
  typeNames: string[]
  usesJsonSchemaRuntime: boolean
  codecNames: ReadonlySet<string>
  hasValidators: boolean
  checkInputs: readonly CheckInputPlan[]
  // Constrained domains reached inside container parameters, whose checks are generated too.
  containerDomains: readonly DomainInfo[]
  hasParameterParts: boolean
  // The query's zod schemas call the codecs' acceptance helper, or name zod at all.
  zod: { used: boolean; accepts: boolean }
}

interface RenderedValidator {
  statements: ts.Statement[]
  name: string
  validationName: string
  column: string
  value?: ts.Expression
  parameter?: number
  // A JSON container: the validator checks its value when the value is read.
  container?: boolean
}

// Whether a type is a JSON container.
const isJsonContainer = (type: ts.TypeNode): boolean =>
  ts.isTypeReferenceNode(type) &&
  ts.isIdentifier(type.typeName) &&
  type.typeName.text === '_PgsidJson' &&
  type.typeArguments?.length === 1

// The value a field's JSON container holds, read off the field's own type: `Row["payload"]`
// unwrapped, so the validator names no type the runtime module does not export.
const containedJson = (field: ts.TypeNode): ts.TypeNode =>
  factory.createConditionalTypeNode(
    globalType('NonNullable', [field]),
    factory.createTypeReferenceNode('_PgsidJson', [
      factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, 'T')),
    ]),
    factory.createTypeReferenceNode('T'),
    factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
  )

// Containers convert their public value for the CHECK evaluator as scalars do.
const publicContainer = (codec: TypescriptCodec): boolean => codec.kind !== 'scalar'

export function renderTypescriptQueryArtifacts(
  analyses: readonly QueryAnalysisItem[],
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  options: RenderTypescriptQueryArtifactsOptions = {},
): TypescriptQueryArtifacts {
  const diagnostics: TypescriptQueryDiagnostic[] = []
  const target = config.sql.codegen?.typescript
  if (!target) return { types: null, runtime: null, checkRust: null, diagnostics }
  const bindings = typescriptJsonSchemaBindings(config, schemas)
  const context: TypescriptTypeContext = {
    inlineNative: !options.nativeModuleSpecifier,
    nativeModuleSpecifier: options.nativeModuleSpecifier,
    ...(options.jsonSchemasModuleSpecifier
      ? {
          jsonSchemaReference: (name: string) =>
            importedTypescriptType(options.jsonSchemasModuleSpecifier!, name),
          jsonSchemaTypes: createTypescriptJsonSchemaGraphs(config, schemas),
        }
      : {}),
  }
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  const names = new Set<string>()
  const runtimeNames = new Set([
    'Queryable',
    'QueryValidationError',
    'ValidationIssue',
    'Result',
    'QueryText',
    'QueryError',
    'ParameterReadingFailure',
    'SqlError',
    'DriverError',
    'ConversionError',
    'queryResult',
    'queryRows',
    'queryFailure',
    'pgsid',
    '_jsonSchemas',
    ...ordered.flatMap((analysis) => [
      `${pascalCase(analysis.query.name)}Params`,
      `${pascalCase(analysis.query.name)}Row`,
      camelCase(analysis.query.name),
      `${camelCase(analysis.query.name)}Sql`,
    ]),
  ])
  const rendered: RenderedQuery[] = []
  for (const analysis of ordered) {
    const generatedName = pascalCase(analysis.query.name)
    if (names.has(generatedName)) {
      diagnostics.push({
        code: 'generated-name-collision',
        severity: 'error',
        queryId: analysis.query.id,
        message: `Query name ${JSON.stringify(analysis.query.name)} collides as ${generatedName}`,
      })
      continue
    }
    names.add(generatedName)
    if (camelCase(analysis.query.name) === 'globalThis') {
      diagnostics.push({
        code: 'generated-name-collision',
        severity: 'error',
        queryId: analysis.query.id,
        message: globalThisCollision('Query', analysis.query.name),
      })
      continue
    }
    try {
      const query = renderQuery(
        analysis,
        config,
        bindings,
        diagnostics,
        options,
        context,
        runtimeNames,
      )
      if (query) rendered.push(query)
    } catch (error) {
      if (!(error instanceof InvalidTypeMappingError)) throw error
      diagnostics.push({
        code: 'invalid-type-mapping',
        severity: 'error',
        queryId: analysis.query.id,
        message: error.message,
      })
    }
  }
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    return { types: null, runtime: null, checkRust: null, diagnostics }
  }

  const types = withTypescriptJsonValue(
    printFile([
      ...importDeclarations(rendered.flatMap((query) => query.imports)).map((declaration) =>
        factory.updateImportDeclaration(
          declaration,
          declaration.modifiers,
          declaration.importClause
            ? factory.updateImportClause(
                declaration.importClause,
                true,
                declaration.importClause.name,
                declaration.importClause.namedBindings,
              )
            : undefined,
          declaration.moduleSpecifier,
          declaration.attributes,
        ),
      ),
      ...rendered.flatMap((query) => query.typeDeclarations),
    ]),
    true,
  )
  const typeNames = [...new Set(rendered.flatMap((query) => query.typeNames))]
  const hasValidators = rendered.some((query) => query.hasValidators)
  const checkTables = [
    ...new Map(
      rendered.flatMap((query) =>
        query.checkInputs.map(({ table }) => [`${table.schema}.${table.name}`, table] as const),
      ),
    ).values(),
  ]
  const containerDomains = [
    ...new Map(
      rendered.flatMap((query) =>
        query.containerDomains.map((domain) => [domain.oid, domain] as const),
      ),
    ).values(),
  ]
  const hasParameterParts = rendered.some((query) => query.hasParameterParts)
  // Checks held by a shared module are rendered there, with every other query's.
  const sharedChecks = options.checksModuleSpecifier !== undefined
  const checkRuntime = sharedChecks
    ? { checks: '', rust: null, rustFiles: null, rustParts: null }
    : queryCheckRuntime(
        config,
        options.catalog,
        checkTables,
        containerDomains,
        options.checkRustModuleSpecifier,
        options.deferCheckRust ?? false,
      )
  const codecs = codecStatements(new Set(rendered.flatMap((query) => [...query.codecNames])))
  const emitsCodec = (name: string): boolean =>
    codecs.some((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  // Reading a numeric makes the numeric module's value, so the runtime imports that module; a
  // caller sending one makes it with that module too.
  const readsNumeric = emitsCodec('decodeNumeric')
  const usesNumeric = readsNumeric || emitsCodec('encodeNumeric')
  const zodImport = rendered.some((query) => query.zod.used)
    ? [
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamedImports([
              factory.createImportSpecifier(false, undefined, factory.createIdentifier('z')),
            ]),
          ),
          factory.createStringLiteral('zod/v4'),
        ),
      ]
    : []
  const zodHelpers = rendered.some((query) => query.zod.accepts)
    ? parsedHelpers().filter(
        (statement) =>
          ts.isFunctionDeclaration(statement) && statement.name?.text === 'pgsidAccepts',
      )
    : []
  const runtime = withTypescriptJsonValue(
    printUsedFile([
      ...zodImport,
      ...(typeNames.length
        ? [namedImport(typeNames, options.typesModuleSpecifier ?? './types.js', true)]
        : []),
      ...(typeNames.length
        ? [
            factory.createExportDeclaration(
              undefined,
              true,
              factory.createNamedExports(
                typeNames.map((name) => factory.createExportSpecifier(false, undefined, name)),
              ),
              factory.createStringLiteral(options.typesModuleSpecifier ?? './types.js'),
            ),
          ]
        : []),
      ...(options.queryableModuleSpecifier
        ? [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamespaceImport(factory.createIdentifier('pgsid')),
              ),
              factory.createStringLiteral(options.queryableModuleSpecifier),
            ),
          ]
        : synthesizedStatements(typescriptQueryableSource)),
      // An inlined runtime names the validation error in every query's error type.
      ...(options.queryableModuleSpecifier
        ? hasValidators
          ? [
              factory.createExportDeclaration(
                undefined,
                false,
                factory.createNamedExports([
                  factory.createExportSpecifier(false, undefined, 'QueryValidationError'),
                ]),
                factory.createStringLiteral(options.queryableModuleSpecifier),
              ),
            ]
          : []
        : queryValidationErrorDeclarations()),
      ...(options.jsonSchemaRuntimeModuleSpecifier &&
      rendered.some((query) => query.usesJsonSchemaRuntime)
        ? [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamespaceImport(factory.createIdentifier('_jsonSchemas')),
              ),
              factory.createStringLiteral(options.jsonSchemaRuntimeModuleSpecifier),
            ),
          ]
        : []),
      ...(readsNumeric
        ? [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamespaceImport(factory.createIdentifier('_numeric')),
              ),
              factory.createStringLiteral(options.numericModuleSpecifier ?? './pgsid/numeric.js'),
            ),
          ]
        : []),
      ...(sharedChecks && (checkTables.length || containerDomains.length)
        ? [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamespaceImport(factory.createIdentifier(typescriptChecksNamespace)),
              ),
              factory.createStringLiteral(options.checksModuleSpecifier!),
            ),
          ]
        : []),
      ...(options.runtimeHelpersModuleSpecifier
        ? withSharedRuntimeHelpers(
            [
              ...inlinedStatements(synthesizedStatements(checkRuntime.checks)),
              ...rendered.flatMap((query) => query.runtimeDeclarations),
              ...rendered.map((query) => query.wrapper),
            ],
            options.runtimeHelpersModuleSpecifier,
          )
        : [
            // Inlined checks export nothing, so the runtime keeps only what it calls of them.
            ...inlinedStatements(synthesizedStatements(checkRuntime.checks)),
            ...(hasParameterParts ? synthesizedStatements(typescriptParameterPartsSource) : []),
            ...codecs,
            ...zodHelpers,
            ...rendered.flatMap((query) => query.runtimeDeclarations),
            ...rendered.map((query) => query.wrapper),
          ]),
    ]),
  )
  // What the runtime calls of the shared checks module, and what the module renders it from.
  const checkNames = sharedChecks ? namespaceMembers(runtime, typescriptChecksNamespace) : []
  const checkModule = checkNames.length
    ? {
        tables: checkTables.map((table) => ({ schema: table.schema, name: table.name })),
        domains: containerDomains.map((domain) => domain.oid),
        names: checkNames,
      }
    : null
  return {
    types,
    runtime: options.emitRuntime === false ? null : runtime,
    checkRust: options.emitRuntime === false ? null : checkRuntime.rust,
    checkRustFiles: options.emitRuntime === false ? null : checkRuntime.rustFiles,
    checkRustParts: options.emitRuntime === false ? null : (checkRuntime.rustParts ?? null),
    checkModule: options.emitRuntime === false || !sharedChecks ? null : checkModule,
    runtimeHelpers:
      options.emitRuntime === false || !options.runtimeHelpersModuleSpecifier
        ? []
        : runtimeHelpersUsed(runtime),
    usesNumeric: options.emitRuntime !== false && usesNumeric,
    diagnostics,
  }
}

export const synthesizedStatements = (source: string): ts.Statement[] => {
  if (!source) return []
  const parsed = ts.createSourceFile('checks.ts', source, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

const renderQuery = (
  analysis: QueryAnalysisItem,
  config: Config,
  bindings: ReturnType<typeof typescriptJsonSchemaBindings>,
  diagnostics: TypescriptQueryDiagnostic[],
  options: RenderTypescriptQueryArtifactsOptions,
  context: TypescriptTypeContext,
  runtimeNames: Set<string>,
): RenderedQuery | null => {
  const queryName = pascalCase(analysis.query.name)
  const functionName = camelCase(analysis.query.name)
  const outputNames =
    analysis.description?.columns ?? analysis.contract.outputs.map((output) => output.name)
  const duplicates = outputNames.filter((name, index) => outputNames.indexOf(name) !== index)
  if (duplicates.length) {
    diagnostics.push({
      code: 'duplicate-output-name',
      severity: 'error',
      queryId: analysis.query.id,
      message: `Duplicate output name ${JSON.stringify(duplicates[0])}; add an SQL alias`,
    })
    return null
  }

  const outputTypes = positionalTypes(
    analysis,
    analysis.description?.columnTypes,
    outputNames.length,
    'output-type-shape',
    diagnostics,
  )
  const parameterTypes = positionalTypes(
    analysis,
    analysis.description?.parameterTypes,
    analysis.contract.params.length,
    'parameter-type-shape',
    diagnostics,
  )
  const checkInputs = planCheckInputs(
    analysis.query.definition.stmt,
    analysis.writeLineage ?? [],
    options.catalog,
    checkParameterTypes(parameterTypes, analysis.description?.parameterTypeOids),
    (column) =>
      typescriptPublicCheckInput(typescriptDomainBase(column.typeName, options.catalog)) ||
      publicContainer(typescriptCodec(column.typeName, options.catalog))
        ? 'public'
        : typescriptCodec(column.typeName, options.catalog).kind === 'composite'
          ? 'skip'
          : undefined,
  )
  // An array keeps the dimensions its column declares, both on the way in and on the way out.
  const dimensionMappings = config.sql.codegen?.typescript?.mappings.column ?? {}
  const parameterDestinations = planArrayDimensionInputs(
    analysis.writeLineage ?? [],
    dimensionMappings,
    options.catalog,
  )
  const definition = analysis.query.definition
  assertDeclaredDimensionTargets(definition, analysis.contract.params.length, outputNames)
  const parameterCodecs = analysis.contract.params.map((_, index) => {
    const destination = parameterDestinations.get(index + 1)?.[0]
    const target = { parameter: index + 1 }
    return typescriptArrayDimensions(
      typescriptCodec(parameterTypes?.[index] ?? 'text', options.catalog),
      entryDimensions(definition, target, parameterTypes?.[index], destination, dimensionMappings)
        ?.dimensions,
      entryDimensionsSetting(definition, target, destination, 'typescript', dimensionMappings),
    )
  })
  const outputLineage = analysis.rawLineage?.map((output) => interpretValueLineage(output.value))
  const outputCodecs = outputNames.map((name, index) => ({
    name,
    codec: typescriptArrayDimensions(
      typescriptCodec(outputTypes?.[index] ?? 'text', options.catalog),
      entryDimensions(
        definition,
        { column: name },
        outputTypes?.[index],
        outputLineage?.[index],
        dimensionMappings,
      )?.dimensions,
      entryDimensionsSetting(
        definition,
        { column: name },
        outputLineage?.[index],
        'typescript',
        dimensionMappings,
      ),
    ),
  }))
  if (options.emitRuntime !== false)
    for (const message of new Set(
      checkInputs.flatMap((plan) =>
        plan.columns.length ? [checkTriggerWarning(plan.table, plan.operation)] : [],
      ),
    )) {
      if (message)
        diagnostics.push({
          code: 'check-before-trigger',
          severity: 'warning',
          queryId: analysis.query.id,
          message,
        })
    }
  const semanticLineage = outputLineage
  const imports: TypeImport[] = []
  const validators: RenderedValidator[] = []
  let usesJsonSchemaRuntime = false
  // Each column's non-NULL type, narrowed to its CHECK literals.
  const baseTypes: ts.TypeNode[] = []
  const rowTypes = outputNames.map((name, index) => {
    const declared = declaredDimensions(
      analysis.query.definition,
      { column: name },
      outputTypes[index],
    )
    const resolved: ResolvedTypescriptValueType =
      (declared
        ? resolveTypescriptPgType(
            outputTypes[index]!,
            config,
            options.catalog,
            undefined,
            context,
            declared.dimensions,
          )
        : null) ??
      resolveTypescriptValueType(
        semanticLineage?.[index],
        config,
        bindings,
        options.catalog,
        context,
      ) ??
      resolveTypescriptPgType(
        outputTypes[index] ?? 'unknown',
        config,
        options.catalog,
        undefined,
        context,
      )
    imports.push(...resolved.imports)
    const claim = analysis.contract.outputs[index]
    const base = checkLiteralType(resolved.type, analysis.contract.outputCases?.literals[index])
    baseTypes.push(base)
    const type = claim?.alwaysNull
      ? factory.createLiteralTypeNode(factory.createNull())
      : nullableType(base, claim?.notNull ?? false)
    if (resolved.lineage && options.emitRuntime !== false) {
      try {
        const stem = `${queryName}${pascalCase(name)}`
        let suffix = ''
        let attempt = 1
        while (
          runtimeNames.has(`is${stem}${suffix}`) ||
          runtimeNames.has(`validate${stem}${suffix}`)
        )
          suffix = String(++attempt)
        const validatorName = `is${stem}${suffix}`
        const validationName = `validate${stem}${suffix}`
        const field = factory.createIndexedAccessTypeNode(
          factory.createTypeReferenceNode(`${queryName}Row`),
          factory.createLiteralTypeNode(factory.createStringLiteral(name)),
        )
        const contained = isJsonContainer(resolved.type) ? containedJson(field) : null
        const statement = typescriptJsonSchemaLineageValidatorDeclaration(
          validatorName,
          contained ?? field,
          resolved.lineage,
          {
            nullable: !contained && !(claim?.notNull ?? false),
            helpers: options.jsonSchemaRuntimeModuleSpecifier
              ? factory.createPropertyAccessExpression(
                  factory.createIdentifier('_jsonSchemas'),
                  'jsonSchemaHelpers',
                )
              : undefined,
            schemaPredicate: options.jsonSchemaPredicate
              ? (schema, document, value) => {
                  const result = options.jsonSchemaPredicate!(schema, document, value)
                  if (result) usesJsonSchemaRuntime = true
                  return result
                }
              : undefined,
            predicate:
              options.jsonSchemaRuntimeModuleSpecifier && options.jsonSchemaValidator
                ? (alternative, value) => {
                    const name = options.jsonSchemaValidator!(alternative)
                    if (!name) return undefined
                    usesJsonSchemaRuntime = true
                    return factory.createCallExpression(
                      factory.createPropertyAccessExpression(
                        factory.createIdentifier('_jsonSchemas'),
                        name,
                      ),
                      undefined,
                      [value],
                    )
                  }
                : undefined,
          },
        )
        if (statement) {
          const validation = typescriptJsonSchemaLineageValidatorDeclaration(
            validationName,
            contained ?? type,
            resolved.lineage,
            {
              nullable: !contained && !(claim?.notNull ?? false),
              diagnostic: true,
              helpers: options.jsonSchemaRuntimeModuleSpecifier
                ? factory.createPropertyAccessExpression(
                    factory.createIdentifier('_jsonSchemas'),
                    'jsonSchemaHelpers',
                  )
                : undefined,
              schemaValidation: options.jsonSchemaDiagnostic
                ? (schema, document, value) => {
                    const result = options.jsonSchemaDiagnostic!(schema, document, value)
                    if (result) usesJsonSchemaRuntime = true
                    return result
                  }
                : undefined,
              validation:
                options.jsonSchemaRuntimeModuleSpecifier && options.jsonSchemaValidation
                  ? (alternative, value) => {
                      const name = options.jsonSchemaValidation!(alternative)
                      if (!name) return undefined
                      usesJsonSchemaRuntime = true
                      return factory.createCallExpression(
                        factory.createPropertyAccessExpression(
                          factory.createIdentifier('_jsonSchemas'),
                          name,
                        ),
                        undefined,
                        [value],
                      )
                    }
                  : undefined,
            },
          )!
          runtimeNames.add(validatorName)
          runtimeNames.add(validationName)
          validators.push({
            statements: [statement, validation],
            name: validatorName,
            validationName,
            column: name,
            ...(contained ? { container: true } : {}),
          })
          if (options.jsonSchemaRuntimeModuleSpecifier) usesJsonSchemaRuntime = true
        }
      } catch (error) {
        if (!(error instanceof UnsupportedJsonSchemaError)) throw error
        diagnostics.push({
          code: 'json-schema-validator',
          severity: 'error',
          queryId: analysis.query.id,
          message: error.message,
        })
      }
    }
    return type
  })
  const inputPlan = planJsonSchemaInputs(analysis.writeLineage ?? [], bindings)
  const arrayInputs = planArrayDimensionInputs(
    analysis.writeLineage ?? [],
    config.sql.codegen?.typescript?.mappings.column ?? {},
    options.catalog,
  )
  // Parameters written to CHECKed columns take the values those CHECKs admit.
  const parameterCases = options.checkCases
    ? checkInputCases(checkInputs, options.checkCases, analysis.contract.params.length)
    : undefined
  const parameterBases: ts.TypeNode[] = []
  const paramTypes = analysis.contract.params.map((param, index) => {
    const declared = declaredDimensions(
      analysis.query.definition,
      { parameter: index + 1 },
      parameterTypes[index],
    )
    const destinations = declared
      ? []
      : (inputPlan.parameters.get(index + 1) ?? arrayInputs.get(index + 1) ?? [])
    const destinationTypes = destinations.map((destination) =>
      resolveTypescriptValueType(destination, config, bindings, options.catalog, context)!,
    )
    const resolved = declared
      ? resolveTypescriptPgType(
          parameterTypes[index]!,
          config,
          options.catalog,
          undefined,
          context,
          declared.dimensions,
        )
      : destinationTypes.length
        ? {
            type: intersectionType(destinationTypes.map((item) => item.type)),
            imports: destinationTypes.flatMap((item) => item.imports),
          }
        : resolveTypescriptPgType(
            parameterTypes[index] ?? 'unknown',
            config,
            options.catalog,
            undefined,
            context,
          )
    imports.push(...resolved.imports)
    const base = checkLiteralType(resolved.type, parameterCases?.literals[index])
    parameterBases.push(base)
    return nullableType(base, param.notNull)
  })
  const inputValidators: RenderedValidator[] = []
  for (const unsupported of inputPlan.unsupported)
    diagnostics.push({
      code: 'json-schema-input-unsupported',
      severity: 'warning',
      queryId: analysis.query.id,
      message: `Cannot infer JSON Schema inputs for ${unsupported.column} through this write transformation (parameters ${unsupported.parameters.map((number) => `$${number}`).join(', ')})`,
    })
  if (options.emitRuntime !== false)
    for (const [number, destinations] of inputPlan.parameters) {
      const parameterName = analysis.query.definition.parameters.find(
        (parameter) => parameter.index === number,
      )?.name
      const value = factory.createElementAccessExpression(
        factory.createIdentifier('params'),
        parameterName
          ? factory.createStringLiteral(parameterName)
          : factory.createNumericLiteral(number - 1),
      )
      for (const destination of destinations) {
        const resolved = resolveTypescriptValueType(
          destination,
          config,
          bindings,
          options.catalog,
          context,
        )!
        const column =
          destination.kind === 'column'
            ? `${destination.column.schema}.${destination.column.relation}.${destination.column.column}`
            : ''
        const stem = `${queryName}Params${pascalCase(parameterName ?? `Param${number}`)}${pascalCase(column)}`
        let suffix = ''
        let attempt = 1
        while (
          runtimeNames.has(`is${stem}${suffix}`) ||
          runtimeNames.has(`validate${stem}${suffix}`)
        )
          suffix = String(++attempt)
        const name = `is${stem}${suffix}`
        const validationName = `validate${stem}${suffix}`
        const validatorOptions = {
          nullable: false,
          helpers: options.jsonSchemaRuntimeModuleSpecifier
            ? factory.createPropertyAccessExpression(
                factory.createIdentifier('_jsonSchemas'),
                'jsonSchemaHelpers',
              )
            : undefined,
          schemaPredicate: options.jsonSchemaPredicate
            ? (schema: JsonSchemaDocument, document: JsonSchemaDocument, value: ts.Expression) => {
                const result = options.jsonSchemaPredicate!(schema, document, value)
                if (result) usesJsonSchemaRuntime = true
                return result
              }
            : undefined,
          schemaValidation: options.jsonSchemaDiagnostic
            ? (schema: JsonSchemaDocument, document: JsonSchemaDocument, value: ts.Expression) => {
                const result = options.jsonSchemaDiagnostic!(schema, document, value)
                if (result) usesJsonSchemaRuntime = true
                return result
              }
            : undefined,
          predicate:
            options.jsonSchemaRuntimeModuleSpecifier && options.jsonSchemaValidator
              ? (alternative: JsonSchemaAlternative, value: ts.Expression) => {
                  const name = options.jsonSchemaValidator!(alternative)
                  if (!name) return undefined
                  usesJsonSchemaRuntime = true
                  return factory.createCallExpression(
                    factory.createPropertyAccessExpression(
                      factory.createIdentifier('_jsonSchemas'),
                      name,
                    ),
                    undefined,
                    [value],
                  )
                }
              : undefined,
          validation:
            options.jsonSchemaRuntimeModuleSpecifier && options.jsonSchemaValidation
              ? (alternative: JsonSchemaAlternative, value: ts.Expression) => {
                  const name = options.jsonSchemaValidation!(alternative)
                  if (!name) return undefined
                  usesJsonSchemaRuntime = true
                  return factory.createCallExpression(
                    factory.createPropertyAccessExpression(
                      factory.createIdentifier('_jsonSchemas'),
                      name,
                    ),
                    undefined,
                    [value],
                  )
                }
              : undefined,
        }
        const parameterType = factory.createIndexedAccessTypeNode(
          factory.createTypeReferenceNode(`${queryName}Params`),
          factory.createLiteralTypeNode(
            parameterName
              ? factory.createStringLiteral(parameterName)
              : factory.createNumericLiteral(number - 1),
          ),
        )
        // A JSON container's schema checks the value it sends.
        const contained = isJsonContainer(resolved.type) ? containedJson(parameterType) : null
        const statement = typescriptJsonSchemaLineageValidatorDeclaration(
          name,
          contained ?? parameterType,
          resolved.lineage!,
          validatorOptions,
        )
        if (!statement) continue
        const validation = typescriptJsonSchemaLineageValidatorDeclaration(
          validationName,
          contained ?? parameterType,
          resolved.lineage!,
          { ...validatorOptions, diagnostic: true },
        )!
        runtimeNames.add(name)
        runtimeNames.add(validationName)
        inputValidators.push({
          name,
          validationName,
          column: parameterName ?? `$${number}`,
          value,
          parameter: number,
          statements: [statement, validation],
        })
        if (options.jsonSchemaRuntimeModuleSpecifier) usesJsonSchemaRuntime = true
      }
    }
  const sqlName = `${functionName}Sql`
  const typeDeclarations: ts.Statement[] = [
    renderParams(queryName, analysis, paramTypes, parameterBases, parameterCases?.groups ?? []),
    renderRow(queryName, outputNames, rowTypes, analysis.contract.outputPresenceGroups, [
      ...checkCaseRefinements(outputNames, baseTypes, analysis.contract.outputCases?.groups ?? []),
    ]),
  ]
  // An enum's labels, which a zod field takes as its literals.
  const enumLiterals = (oid: number | undefined): OutputLiterals | undefined => {
    const labels = options.catalog?.enums.find((item) => item.oid === oid)?.values
    return labels ? { kind: 'string', values: labels } : undefined
  }
  // zod schemas of the parameters and the row, where the project asks for them.
  const zodSchemas =
    config.sql.codegen?.typescript?.queries.zod && options.emitRuntime !== false
      ? [
          ...(analysis.contract.params.length
            ? [
                queryZodSchema(
                  `${functionName}ParamsSchema`,
                  `${queryName}Params`,
                  analysis.contract.params.map((param, index) => {
                    const name = analysis.query.definition.parameters.find(
                      (item) => item.index === index + 1,
                    )?.name
                    return {
                      key: name ?? index,
                      codec: parameterCodecs[index]!,
                      base: parameterBases[index]!,
                      notNull: param.notNull,
                      literals:
                        parameterCases?.literals[index] ??
                        enumLiterals(analysis.description?.parameterTypeOids?.[index]),
                    }
                  }),
                  analysis.query.definition.parameters.length === 0,
                ),
              ]
            : []),
          ...(analysis.query.definition.command === 'one' ||
          analysis.query.definition.command === 'many'
            ? [
                queryZodSchema(
                  `${functionName}RowSchema`,
                  `${queryName}Row`,
                  outputCodecs.map(({ name, codec }, index) => ({
                    key: name,
                    codec,
                    base: baseTypes[index]!,
                    notNull: analysis.contract.outputs[index]?.notNull ?? false,
                    alwaysNull: analysis.contract.outputs[index]?.alwaysNull ?? false,
                    literals:
                      analysis.contract.outputCases?.literals[index] ??
                      enumLiterals(analysis.description?.columnTypeOids?.[index]),
                  })),
                  false,
                ),
              ]
            : []),
        ]
      : []
  const wrapper = renderWrapper(
    analysis,
    queryName,
    functionName,
    sqlName,
    validators,
    inputValidators,
    [...inputPlan.parameters.keys()],
    checkInputs,
    parameterCodecs,
    outputCodecs,
    options.queryableModuleSpecifier !== undefined,
    options.checksModuleSpecifier !== undefined,
    options.catalog,
    config,
    {
      clientUtf8: config.sql.codegen?.checks?.clientEncoding === 'UTF8',
      serverUtf8: config.sql.codegen?.checks?.serverEncoding === 'UTF8',
      serverEncoding: config.sql.codegen?.checks?.serverEncoding,
    },
  )
  const runtimeDeclarations: ts.Statement[] = [
    ...zodSchemas.map((schema) => schema.statement),
    factory.createVariableStatement(
      [exportModifier],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            sqlName,
            undefined,
            undefined,
            factory.createStringLiteral(analysis.query.definition.sql),
          ),
        ],
        ts.NodeFlags.Const,
      ),
    ),
    ...validators.flatMap((validator) => validator.statements),
    ...inputValidators.flatMap((validator) => validator.statements),
  ]
  return {
    typeDeclarations,
    runtimeDeclarations,
    usesJsonSchemaRuntime,
    hasValidators: validators.length + inputValidators.length > 0,
    checkInputs,
    containerDomains: wrapper.containerDomains,
    hasParameterParts: wrapper.hasParameterParts,
    codecNames: new Set([
      ...parameterCodecs.flatMap((codec) => [...typescriptCodecNames(codec, 'encode')]),
      ...outputCodecs.flatMap(({ codec }) => [...typescriptCodecNames(codec, 'decode')]),
      ...(validators.some((validator) => validator.container) ? ['checkedJson'] : []),
      ...zodSchemas.flatMap((schema) => schema.encoders),
      ...wrapper.readers,
    ]),
    zod: { used: zodSchemas.length > 0, accepts: zodSchemas.some((schema) => schema.accepts) },
    wrapper: wrapper.declaration,
    imports,
    typeNames: [
      `${queryName}Params`,
      ...(analysis.query.definition.command === 'exec' ||
      analysis.query.definition.command === 'execrows'
        ? []
        : [`${queryName}Row`]),
    ],
  }
}

const positionalTypes = (
  analysis: QueryAnalysisItem,
  types: readonly string[] | undefined,
  length: number,
  code: 'output-type-shape' | 'parameter-type-shape',
  diagnostics: TypescriptQueryDiagnostic[],
): readonly string[] => {
  if (!types) return Array.from({ length }, () => 'unknown')
  if (types.length === length) return types
  diagnostics.push({
    code,
    severity: 'error',
    queryId: analysis.query.id,
    message: `Expected ${length} described types but received ${types.length}`,
  })
  return Array.from({ length }, () => 'unknown')
}

const renderParams = (
  queryName: string,
  analysis: QueryAnalysisItem,
  types: readonly ts.TypeNode[],
  bases: readonly ts.TypeNode[],
  caseGroups: NonNullable<QueryAnalysisItem['contract']['outputCases']>['groups'],
): ts.TypeAliasDeclaration => {
  const named = analysis.query.definition.parameters
  let flat: ts.TypeNode
  let groups: ts.TypeNode[]
  if (named.length) {
    const names = new Map(named.map((parameter) => [parameter.index, parameter.name]))
    flat = objectType(types.map((type, index) => [names.get(index + 1) ?? `$${index + 1}`, type]))
    const keys = types.map((_, index) => names.get(index + 1) ?? `$${index + 1}`)
    groups = analysis.contract.paramRejectionSets.map((group) =>
      unionType(
        group.map((required) =>
          objectType(
            group.map((number) => [
              names.get(number) ?? `$${number}`,
              number === required ? withoutNull(types[number - 1]!) : types[number - 1]!,
            ]),
          ),
        ),
      ),
    )
    groups.push(...checkCaseRefinements(keys, bases, caseGroups))
  } else {
    const tuple = (members: readonly ts.TypeNode[]): ts.TypeNode =>
      factory.createTypeOperatorNode(
        ts.SyntaxKind.ReadonlyKeyword,
        factory.createTupleTypeNode(members),
      )
    flat = tuple(types)
    groups = analysis.contract.paramRejectionSets.map((group) =>
      unionType(
        group.map((required) =>
          tuple(types.map((type, index) => (index + 1 === required ? withoutNull(type) : type))),
        ),
      ),
    )
  }
  return factory.createTypeAliasDeclaration(
    [exportModifier],
    `${queryName}Params`,
    undefined,
    intersectionType([flat, ...groups]),
  )
}

const renderRow = (
  queryName: string,
  names: readonly string[],
  types: readonly ts.TypeNode[],
  groups: QueryAnalysisItem['contract']['outputPresenceGroups'],
  caseRefinements: readonly ts.TypeNode[],
): ts.TypeAliasDeclaration => {
  const flat = objectType(names.map((name, index) => [name, types[index]!]))
  const refinements = groups.map((group) => {
    const present = objectType(
      group.columns.map((index) => [
        names[index]!,
        group.discriminants.includes(index) ? withoutNull(types[index]!) : types[index]!,
      ]),
    )
    const absent = objectType(
      group.columns.map((index) => [
        names[index]!,
        factory.createLiteralTypeNode(factory.createNull()),
      ]),
    )
    return unionType([present, absent])
  })
  return factory.createTypeAliasDeclaration(
    [exportModifier],
    `${queryName}Row`,
    undefined,
    intersectionType([flat, ...refinements, ...caseRefinements]),
  )
}

const renderWrapper = (
  analysis: QueryAnalysisItem,
  queryName: string,
  functionName: string,
  sqlName: string,
  validators: readonly RenderedValidator[],
  inputValidators: readonly RenderedValidator[],
  jsonParameters: readonly number[],
  checkInputs: readonly CheckInputPlan[],
  parameterCodecs: readonly TypescriptCodec[],
  outputCodecs: readonly { name: string; codec: TypescriptCodec }[],
  importsRuntime: boolean,
  importsChecks: boolean,
  catalog: CatalogSnapshot | undefined,
  config: Config,
  // Whether the session's client encoding is declared UTF8, and its server encoding.
  encodings: {
    readonly clientUtf8: boolean
    readonly serverUtf8: boolean
    readonly serverEncoding?: 'UTF8' | 'SQL_ASCII' | 'LATIN1'
  },
): {
  declaration: ts.FunctionDeclaration
  readers: ReadonlySet<string>
  containerDomains: readonly DomainInfo[]
  hasParameterParts: boolean
} => {
  const domains = catalog?.domains ?? []
  const runtime = (name: string): ts.Expression =>
    importsRuntime
      ? factory.createPropertyAccessExpression(factory.createIdentifier('pgsid'), name)
      : factory.createIdentifier(name)
  const runtimeType = (name: string, types?: readonly ts.TypeNode[]): ts.TypeNode =>
    factory.createTypeReferenceNode(
      importsRuntime ? factory.createQualifiedName(factory.createIdentifier('pgsid'), name) : name,
      types,
    )
  // A function of the checks, from the shared module where the runtime imports them.
  const checkFunction = (name: string): ts.Expression =>
    importsChecks
      ? factory.createPropertyAccessExpression(
          factory.createIdentifier(typescriptChecksNamespace),
          name,
        )
      : factory.createIdentifier(name)
  const validationError = runtime('QueryValidationError')
  const named = analysis.query.definition.parameters
  const parameters = [
    factory.createParameterDeclaration(
      undefined,
      undefined,
      'db',
      undefined,
      runtimeType('Queryable'),
    ),
  ]
  if (named.length) {
    parameters.push(
      factory.createParameterDeclaration(
        undefined,
        undefined,
        'params',
        undefined,
        factory.createTypeReferenceNode(`${queryName}Params`),
      ),
    )
  } else if (analysis.contract.params.length) {
    parameters.push(
      factory.createParameterDeclaration(
        undefined,
        factory.createToken(ts.SyntaxKind.DotDotDotToken),
        'params',
        undefined,
        factory.createTypeReferenceNode(`${queryName}Params`),
      ),
    )
  }
  const inputStatements: ts.Statement[] = []
  const jsonValue = (number: number) => factory.createIdentifier(`jsonInput${number}Value`)
  const jsonEncoded = (number: number) => factory.createIdentifier(`jsonInput${number}`)
  const constant = (name: ts.Identifier, expression: ts.Expression) =>
    factory.createVariableStatement(
      undefined,
      factory.createVariableDeclarationList(
        [factory.createVariableDeclaration(name, undefined, undefined, expression)],
        ts.NodeFlags.Const,
      ),
    )
  // A value its type allows that no driver sends fails the query before anything is sent.
  const refusal = (encoded: ts.Identifier): ts.Statement =>
    factory.createIfStatement(
      factory.createLogicalAnd(
        factory.createStrictInequality(encoded, factory.createNull()),
        factory.createStrictInequality(
          factory.createTypeOfExpression(encoded),
          factory.createStringLiteral('string'),
        ),
      ),
      failure(
        factory.createNewExpression(runtime('ConversionError'), undefined, [
          factory.createPropertyAccessExpression(encoded, 'refused'),
        ]),
      ),
    )
  for (const number of jsonParameters) {
    const parameter = analysis.contract.params[number - 1]!
    const parameterName = named.find((item) => item.index === number)?.name
    const value = factory.createElementAccessExpression(
      factory.createIdentifier('params'),
      parameterName
        ? factory.createStringLiteral(parameterName)
        : factory.createNumericLiteral(number - 1),
    )
    // The container's text, exactly; a plain value is a type error.
    const encoded = factory.createCallExpression(
      factory.createIdentifier('encodeJson'),
      undefined,
      [value, factory.createStringLiteral(parameterName ?? `$${number}`)],
    )
    inputStatements.push(
      constant(
        jsonEncoded(number),
        parameter.notNull
          ? encoded
          : factory.createConditionalExpression(
              factory.createBinaryExpression(
                value,
                factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
                factory.createNull(),
              ),
              factory.createToken(ts.SyntaxKind.QuestionToken),
              factory.createNull(),
              factory.createToken(ts.SyntaxKind.ColonToken),
              encoded,
            ),
      ),
      refusal(jsonEncoded(number)),
    )
    if (!inputValidators.some((validator) => validator.parameter === number)) continue
    inputStatements.push(
      constant(
        jsonValue(number),
        factory.createConditionalExpression(
          factory.createBinaryExpression(
            jsonEncoded(number),
            factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
            factory.createNull(),
          ),
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createNull(),
          factory.createToken(ts.SyntaxKind.ColonToken),
          factory.createCallExpression(
            factory.createPropertyAccessExpression(factory.createIdentifier('JSON'), 'parse'),
            undefined,
            [jsonEncoded(number)],
          ),
        ),
      ),
    )
  }
  const raw = (parameter: number) => {
    const parameterName = named.find((item) => item.index === parameter)?.name
    return factory.createElementAccessExpression(
      factory.createIdentifier('params'),
      parameterName
        ? factory.createStringLiteral(parameterName)
        : factory.createNumericLiteral(parameter - 1),
    )
  }
  // A rejection as the server reports it: a false check as a violation naming the domain the
  // value is read as, qualified, or the relation the row is checked in, unqualified, and the check;
  // a check whose evaluation raises as that error, which names no check where reading an input
  // raised it, as the server reads a parameter before any check; a row no partition takes with the
  // server's message, or whose partition key raises an error, with that error; or an input no
  // driver sends, naming it, or the parameter where the input is one. A violation in a relation
  // the validation leaves undecided, as where a row's partition depends on a column the statement
  // does not set, is the server's to report, and nothing after it is checked: the statement is
  // sent. The failure is bound to a name of its own, which each
  // test narrows.
  // The server refusing to read a parameter fails the query naming the parameter. The query's
  // result names one only where a reading of it can fail so.
  const readingFailures = new Set<ts.Node>()
  const readingFailure = (parameter: string, error: ts.Expression): ts.Statement => {
    const statement = factory.createReturnStatement(
      factory.createObjectLiteralExpression([
        factory.createPropertyAssignment('ok', factory.createFalse()),
        factory.createPropertyAssignment('error', error),
        factory.createPropertyAssignment('parameter', factory.createStringLiteral(parameter)),
      ]),
    )
    readingFailures.add(statement)
    return statement
  }
  // Whether an error the server raises reading a value is a constraint's, SQLSTATE class 23, such
  // as a domain's check on a part of the value, which names no parameter.
  const constraintFailure = (code: ts.Expression): ts.Expression =>
    factory.createCallExpression(
      factory.createPropertyAccessExpression(code, 'startsWith'),
      undefined,
      [factory.createStringLiteral('23')],
    )
  const rejection = (call: ts.Expression, parameter?: string): ts.Statement => {
    const validation = factory.createIdentifier('validation')
    const failed = factory.createIdentifier('failed')
    const field = (name: string) => factory.createPropertyAccessExpression(failed, name)
    const kind = (value: string) =>
      factory.createStrictEquality(field('kind'), factory.createStringLiteral(value))
    const concatenated = (...parts: ts.Expression[]): ts.Expression =>
      parts.reduce((left, right) =>
        factory.createBinaryExpression(left, ts.SyntaxKind.PlusToken, right),
      )
    // The message after its subject, which a quote that closes the subject begins.
    const violated = (subject: ts.Expression, closing = ''): ts.Statement =>
      failure(
        factory.createNewExpression(runtime('SqlError'), undefined, [
          factory.createStringLiteral('23514'),
          concatenated(
            subject,
            factory.createStringLiteral(`${closing} violates check constraint "`),
            field('constraint'),
            factory.createStringLiteral('"'),
          ),
          field('owner'),
          field('constraint'),
        ]),
      )
    const has = (name: string) =>
      factory.createBinaryExpression(
        factory.createStringLiteral(name),
        ts.SyntaxKind.InKeyword,
        failed,
      )
    // The error an evaluation raised, naming what else the server's message names.
    const evaluationError = (...named: ts.Expression[]) =>
      factory.createNewExpression(runtime('SqlError'), undefined, [
        factory.createPropertyAccessExpression(field('error'), 'code'),
        factory.createPropertyAccessExpression(field('error'), 'message'),
        ...named,
      ])
    // A NOT NULL constraint's refusal names the relation or the domain, and no constraint.
    const constrained = () =>
      factory.createConditionalExpression(
        factory.createStrictEquality(field('column'), factory.createIdentifier('undefined')),
        factory.createToken(ts.SyntaxKind.QuestionToken),
        evaluationError(field('owner'), field('constraint')),
        factory.createToken(ts.SyntaxKind.ColonToken),
        evaluationError(field('owner')),
      )
    const block = factory.createBlock(
      [
        constant(validation, call),
        factory.createIfStatement(
          factory.createLogicalNot(factory.createPropertyAccessExpression(validation, 'ok')),
          factory.createBlock(
            [
              constant(failed, factory.createPropertyAccessExpression(validation, 'error')),
              factory.createIfStatement(
                kind('conversion'),
                failure(
                  factory.createNewExpression(runtime('ConversionError'), undefined, [
                    parameter === undefined
                      ? field('message')
                      : factory.createStringLiteral(
                          `Parameter ${parameter} holds a malformed value`,
                        ),
                    failed,
                  ]),
                ),
              ),
              factory.createIfStatement(
                kind('evaluation'),
                parameter === undefined
                  ? failure(
                      factory.createConditionalExpression(
                        factory.createStrictEquality(
                          field('read'),
                          factory.createIdentifier('undefined'),
                        ),
                        factory.createToken(ts.SyntaxKind.QuestionToken),
                        constrained(),
                        factory.createToken(ts.SyntaxKind.ColonToken),
                        evaluationError(),
                      ),
                    )
                  : factory.createBlock(
                      [
                        factory.createIfStatement(
                          factory.createStrictInequality(
                            field('read'),
                            factory.createIdentifier('undefined'),
                          ),
                          readingFailure(parameter, evaluationError()),
                        ),
                        failure(constrained()),
                      ],
                      true,
                    ),
              ),
              factory.createIfStatement(
                kind('partition'),
                failure(
                  factory.createNewExpression(runtime('SqlError'), undefined, [
                    factory.createStringLiteral('23514'),
                    field('message'),
                    field('owner'),
                  ]),
                ),
              ),
              factory.createIfStatement(
                kind('partition-key'),
                failure(
                  factory.createNewExpression(runtime('SqlError'), undefined, [
                    factory.createPropertyAccessExpression(field('error'), 'code'),
                    factory.createPropertyAccessExpression(field('error'), 'message'),
                    field('owner'),
                  ]),
                ),
              ),
              factory.createIfStatement(
                has('domain'),
                violated(
                  concatenated(factory.createStringLiteral('value for domain '), field('domain')),
                ),
              ),
              factory.createIfStatement(
                factory.createStrictInequality(field('relation'), factory.createNull()),
                violated(
                  concatenated(
                    factory.createStringLiteral('new row for relation "'),
                    field('relation'),
                  ),
                  '"',
                ),
              ),
              ...(parameter === undefined ? [undecided] : []),
            ],
            true,
          ),
        ),
      ],
      true,
    )
    return parameter === undefined ? leaves(block) : block
  }
  // The domain parameters, each with the domain its column reads it as.
  const domainParameters = inParameterOrder(
    checkInputs.flatMap((plan) =>
      plan.domainColumns.flatMap((column) => {
        const typeOid = plan.table.columns.find((item) => item.name === column.name)?.typeOid
        const domain = domains.find((item) => item.oid === typeOid)
        return domain ? [{ parameter: column.parameter, domain }] : []
      }),
    ),
  )
  // A table's checks given none of its columns decide nothing, nor those of a row whose relation
  // only the stored data decides, as the server names that relation in a violation and runs its
  // checks.
  const checkedTables = checkInputs.filter(
    (plan) =>
      (plan.columns.length > 0 || plan.notNullColumns.length > 0 || plan.nulls.length > 0) &&
      plan.relation !== 'stored',
  )
  // The domain constraints each parameter's type meets as the server reads it.
  const constraints = (parameter: number) =>
    parameterDomainConstraints(
      analysis.description?.parameterTypeOids?.[parameter - 1],
      analysis.description?.types,
      domains,
    )
  const tableRead = new Set(checkedTables.flatMap((plan) => plan.columns.map((c) => c.parameter)))
  const domainRead = new Set(domainParameters.map((item) => item.parameter))
  // A parameter carries no type modifier: the server reads it by its type, and applies a written
  // column's own modifier as the statement runs, once every parameter is read. A parameter
  // written to such a column is read here by its type, and the column's modifier with the table's
  // checks.
  const modifiedColumn = new Set(
    checkedTables.flatMap((plan) =>
      plan.columns.flatMap(({ name, parameter }) =>
        (plan.table.columns.find((item) => item.name === name)?.typeMod ?? -1) >= 0
          ? [parameter]
          : [],
      ),
    ),
  )
  // Container parameters holding a constrained domain that neither a table's checks nor a
  // top-level domain check reads: walked part by part through each inner domain's checks.
  const parameterParts = new Map<number, TypescriptParameterParts>()
  const containerDomainsMap = new Map<number, DomainInfo>()
  let lastContainerDomainParameter = 0
  if (catalog) {
    for (let parameter = 1; parameter <= analysis.contract.params.length; parameter++) {
      if (tableRead.has(parameter) || domainRead.has(parameter)) continue
      const { domain, checked, within } = constraints(parameter)
      if ((domain && checked) || !within) continue
      const parts = typescriptParameterParts(
        analysis.description?.parameterTypeOids?.[parameter - 1],
        parameterCodecs[parameter - 1],
        analysis.description?.types ?? [],
        catalog,
        config,
        checkFunction,
      )
      if (!parts?.container) continue
      parameterParts.set(parameter, parts)
      lastContainerDomainParameter = parameter
      for (const inner of parts.domains) containerDomainsMap.set(inner.oid, inner)
    }
  }
  // The last parameter a check runs after: every one where a table's checks run, else the last
  // domain or constrained-container parameter, whose checks run as the server reads it.
  const lastChecked = checkedTables.length
    ? analysis.contract.params.length
    : Math.max(domainParameters.at(-1)?.parameter ?? 0, lastContainerDomainParameter)
  // Unread container parameters ahead of a later check: walked part by part so valid containers
  // do not leave later checks undecided and invalid elements report the server's error.
  if (catalog) {
    for (let parameter = 1; parameter <= lastChecked; parameter++) {
      if (
        (tableRead.has(parameter) && !modifiedColumn.has(parameter)) ||
        domainRead.has(parameter) ||
        parameterParts.has(parameter)
      )
        continue
      const { domain, checked } = constraints(parameter)
      if (domain && checked) continue
      const parts = typescriptParameterParts(
        analysis.description?.parameterTypeOids?.[parameter - 1],
        parameterCodecs[parameter - 1],
        analysis.description?.types ?? [],
        catalog,
        config,
        checkFunction,
      )
      // A scalar is read by its parts where its type's input reading leaves it undecided, as that
      // of a domain whose chain applies a type modifier does.
      if (
        !parts ||
        (!parts.container &&
          parameterInputReading(
            analysis.description?.parameterTypeOids?.[parameter - 1],
            analysis.description?.types,
            domains,
          ).kind !== 'undecided')
      )
        continue
      parameterParts.set(parameter, parts)
      for (const inner of parts.domains) containerDomainsMap.set(inner.oid, inner)
    }
  }
  // Those read by their parts or their type's input; one neither reads is read through the table's
  // checks, its column's modifier too.
  const modified = new Set(
    [...modifiedColumn].filter(
      (parameter) =>
        parameterParts.has(parameter) ||
        parameterInputReading(
          analysis.description?.parameterTypeOids?.[parameter - 1],
          analysis.description?.types,
          domains,
        ).kind !== 'undecided',
    ),
  )
  const parameterName = (parameter: number) =>
    named.find((item) => item.index === parameter)?.name ?? `$${parameter}`
  // Each parameter is encoded in order, and one whose encoder may refuse its value is bound so a
  // refusal fails the query; so is one read before a check, whose text the server converts.
  const refusals: ts.Statement[] = []
  const encodedTexts = new Map<number, ts.Identifier>()
  const values = factory.createArrayLiteralExpression(
    analysis.contract.params.map((_, index) => {
      const value = raw(index + 1)
      if (jsonParameters.includes(index + 1)) return jsonEncoded(index + 1)
      const encoded = encodeExpression(
        parameterCodecs[index]!,
        value,
        factory.createStringLiteral(parameterName(index + 1)),
      )
      const refuses = encodeRefuses(parameterCodecs[index]!)
      const read = index + 1 <= lastChecked
      if (!refuses && !read) return encoded
      const input = factory.createIdentifier(`input${index + 1}`)
      refusals.push(constant(input, encoded), ...(refuses ? [refusal(input)] : []))
      if (read) encodedTexts.set(index + 1, input)
      return input
    }),
  )
  for (const number of jsonParameters)
    if (number <= lastChecked) encodedTexts.set(number, jsonEncoded(number))
  // The server reads every parameter, in order, before the statement runs: it converts the text
  // from the client's encoding, which refuses a NUL byte, then its type's input reads it, a
  // domain's checking the value. Reading a parameter the way a table's checks read it finds what
  // that input raises; a domain's checks read it the way the server does. A value no driver sends
  // leaves nothing sent, whichever parameter holds it. Where reading a parameter is undecided here,
  // the server may fail it, so no later check rejects the statement: it is sent.
  const reads: ts.Statement[] = []
  const readings = new Map<number, ts.Statement[]>()
  const reading = (parameter: number, ...statements: ts.Statement[]) =>
    readings.set(parameter, [...(readings.get(parameter) ?? []), ...statements])
  const label = factory.createIdentifier('reading')
  const undecided = factory.createBreakStatement(label)
  // The statements that may leave the readings.
  const leaving = new Set<ts.Statement>()
  const leaves = (statement: ts.Statement): ts.Statement => {
    leaving.add(statement)
    return statement
  }
  // A reading undecided where the condition holds.
  const undecidedWhen = (condition: ts.Expression): ts.Statement =>
    leaves(factory.createIfStatement(condition, undecided))
  // A parameter whose reading is undecided whatever it holds: nothing after its text is read.
  const unread = factory.createEmptyStatement()
  // A failure a helper finds, bound to a name of its own, fails the query with the error made of
  // it.
  const found = (
    failed: ts.Identifier,
    search: ts.Expression,
    missing: ts.Expression,
    error: ts.Expression,
  ): ts.Statement[] => [
    constant(failed, search),
    factory.createIfStatement(factory.createStrictInequality(failed, missing), failure(error)),
  ]
  const undefinedValue = factory.createIdentifier('undefined')
  const nullish = (value: ts.Expression) =>
    factory.createLogicalOr(
      factory.createStrictEquality(value, factory.createNull()),
      factory.createStrictEquality(value, undefinedValue),
    )
  // The codec runtime's readers the readings call.
  const readers = new Set<string>()
  const serverEncodingArg =
    encodings.serverEncoding === 'SQL_ASCII' || encodings.serverEncoding === 'LATIN1'
      ? factory.createStringLiteral(encodings.serverEncoding)
      : encodings.serverUtf8
        ? factory.createTrue()
        : factory.createFalse()
  for (const [parameter, text] of [...encodedTexts].sort(([left], [right]) => left - right)) {
    readers.add('encodedBytesRefusal')
    const refused = factory.createIdentifier(`refused${parameter}`)
    const sqlError =
      encodings.serverEncoding === 'LATIN1'
        ? factory.createConditionalExpression(
            factory.createStrictEquality(
              factory.createTypeOfExpression(refused),
              factory.createStringLiteral('string'),
            ),
            factory.createToken(ts.SyntaxKind.QuestionToken),
            factory.createNewExpression(runtime('SqlError'), undefined, [
              factory.createStringLiteral('22021'),
              refused,
            ]),
            factory.createToken(ts.SyntaxKind.ColonToken),
            factory.createNewExpression(runtime('SqlError'), undefined, [
              factory.createPropertyAccessExpression(refused, 'code'),
              factory.createPropertyAccessExpression(refused, 'message'),
            ]),
          )
        : factory.createNewExpression(runtime('SqlError'), undefined, [
            factory.createStringLiteral('22021'),
            factory.createAsExpression(
              refused,
              factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
            ),
          ])
    reading(
      parameter,
      constant(
        refused,
        factory.createCallExpression(factory.createIdentifier('encodedBytesRefusal'), undefined, [
          text,
          encodings.clientUtf8 ? factory.createTrue() : factory.createFalse(),
          serverEncodingArg,
        ]),
      ),
      undecidedWhen(factory.createStrictEquality(refused, undefinedValue)),
      factory.createIfStatement(
        factory.createStrictInequality(refused, factory.createNull()),
        readingFailure(parameterName(parameter), sqlError),
      ),
    )
  }
  // A parameter no check reads is read by its type's input all the same, which refuses some text a
  // driver sends: by the type's own rules where the generated code ports them, otherwise any value
  // but NULL leaves the reading undecided.
  const typeReading = (parameter: number): ts.Statement[] => {
    const text = encodedTexts.get(parameter)
    if (!text) return []
    const reading = parameterInputReading(
      analysis.description?.parameterTypeOids?.[parameter - 1],
      analysis.description?.types,
      domains,
    )
    if (reading.kind === 'accepts') return []
    if (reading.kind === 'label')
      return [
        undecidedWhen(
          factory.createLogicalAnd(
            factory.createStrictInequality(text, factory.createNull()),
            factory.createLogicalNot(
              factory.createCallExpression(
                factory.createPropertyAccessExpression(
                  factory.createArrayLiteralExpression(
                    reading.labels.map((label) => factory.createStringLiteral(label)),
                  ),
                  'includes',
                ),
                undefined,
                [text],
              ),
            ),
          ),
        ),
      ]
    if (reading.kind === 'undecided')
      return [undecidedWhen(factory.createStrictInequality(text, factory.createNull()))]
    const bigint = (value: bigint): ts.Expression =>
      value < 0n
        ? factory.createPrefixUnaryExpression(
            ts.SyntaxKind.MinusToken,
            factory.createBigIntLiteral(`${-value}n`),
          )
        : factory.createBigIntLiteral(`${value}n`)
    const [reader, code, args]: readonly [string, string | null, readonly ts.Expression[]] =
      reading.kind === 'integer'
        ? [
            'encodedIntegerRefusal',
            '22003',
            [bigint(reading.low), bigint(reading.high), factory.createStringLiteral(reading.type)],
          ]
        : reading.kind === 'identifier'
          ? ['encodedIdentifierRefusal', '22003', [factory.createStringLiteral(reading.type)]]
          : reading.kind === 'real'
            ? ['encodedRealRefusal', '22003', []]
            : reading.kind === 'uuid'
              ? ['encodedUuidRefusal', '22P02', []]
              : reading.kind === 'numeric'
                ? ['encodedNumericRefusal', '22003', []]
                : reading.kind === 'date'
                  ? ['encodedDateRefusal', '22008', []]
                  : reading.kind === 'timestamp'
                    ? ['encodedTimestampRefusal', '22008', []]
                    : reading.kind === 'time'
                      ? ['encodedTimeRefusal', '22008', []]
                      : reading.kind === 'timetz'
                        ? ['encodedTimetzRefusal', null, []]
                        : reading.kind === 'interval'
                          ? ['encodedIntervalRefusal', '22008', []]
                          : reading.kind === 'line'
                            ? ['encodedLineRefusal', '22P02', []]
                            : reading.kind === 'circle'
                              ? ['encodedCircleRefusal', '22P02', []]
                              : reading.kind === 'path'
                                ? ['encodedPathRefusal', '22P02', []]
                                : reading.kind === 'polygon'
                                  ? ['encodedPolygonRefusal', '22P02', []]
                                  : reading.kind === 'json'
                                    ? reading.binary
                                      ? [
                                          'encodedJsonbRefusal',
                                          null,
                                          [
                                            encodings.serverUtf8
                                              ? factory.createTrue()
                                              : factory.createFalse(),
                                          ],
                                        ]
                                      : ['encodedJsonRefusal', '22P02', []]
                                    : reading.kind === 'network'
                                      ? [
                                          'encodedNetworkRefusal',
                                          '22P02',
                                          [
                                            reading.cidr
                                              ? factory.createTrue()
                                              : factory.createFalse(),
                                          ],
                                        ]
                                      : [
                                          'encodedMacaddrRefusal',
                                          '22P02',
                                          [
                                            reading.eight
                                              ? factory.createTrue()
                                              : factory.createFalse(),
                                          ],
                                        ]
    readers.add(reader)
    const refused = factory.createIdentifier(`input${parameter}Refused`)
    return [
      constant(
        refused,
        factory.createCallExpression(factory.createIdentifier(reader), undefined, [text, ...args]),
      ),
      ...(reader === 'encodedUuidRefusal'
        ? []
        : [undecidedWhen(factory.createStrictEquality(refused, undefinedValue))]),
      factory.createIfStatement(
        factory.createStrictInequality(refused, factory.createNull()),
        readingFailure(
          parameterName(parameter),
          factory.createNewExpression(
            runtime('SqlError'),
            undefined,
            code === null
              ? [
                  factory.createPropertyAccessExpression(refused, 'code'),
                  factory.createPropertyAccessExpression(refused, 'message'),
                ]
              : [factory.createStringLiteral(code), refused],
          ),
        ),
      ),
    ]
  }
  for (let parameter = 1; parameter <= lastChecked; parameter++) {
    const parts = parameterParts.get(parameter)
    if (parts) {
      for (const reader of parts.readers) readers.add(reader)
      const outcome = factory.createIdentifier(`parts${parameter}`)
      reading(
        parameter,
        constant(
          outcome,
          factory.createCallExpression(factory.createIdentifier('checkParameterParts'), undefined, [
            raw(parameter),
            parts.expression,
          ]),
        ),
        undecidedWhen(
          factory.createStrictEquality(outcome, factory.createStringLiteral('undecided')),
        ),
        factory.createIfStatement(
          factory.createStrictInequality(outcome, undefinedValue),
          factory.createBlock(
            [
              factory.createIfStatement(
                factory.createStrictEquality(
                  factory.createPropertyAccessExpression(outcome, 'kind'),
                  factory.createStringLiteral('conversion'),
                ),
                failure(
                  factory.createNewExpression(runtime('ConversionError'), undefined, [
                    factory.createStringLiteral(
                      `Parameter ${parameterName(parameter)} holds a malformed value`,
                    ),
                    factory.createPropertyAccessExpression(outcome, 'error'),
                  ]),
                ),
              ),
              // A failure naming no domain, and no constraint's, is the reading of a part.
              factory.createIfStatement(
                factory.createLogicalAnd(
                  factory.createStrictEquality(
                    factory.createPropertyAccessExpression(outcome, 'owner'),
                    undefinedValue,
                  ),
                  factory.createLogicalNot(
                    constraintFailure(factory.createPropertyAccessExpression(outcome, 'code')),
                  ),
                ),
                readingFailure(
                  parameterName(parameter),
                  factory.createNewExpression(runtime('SqlError'), undefined, [
                    factory.createPropertyAccessExpression(outcome, 'code'),
                    factory.createPropertyAccessExpression(outcome, 'message'),
                  ]),
                ),
              ),
              failure(
                factory.createNewExpression(runtime('SqlError'), undefined, [
                  factory.createPropertyAccessExpression(outcome, 'code'),
                  factory.createPropertyAccessExpression(outcome, 'message'),
                  factory.createPropertyAccessExpression(outcome, 'owner'),
                  factory.createPropertyAccessExpression(outcome, 'constraint'),
                ]),
              ),
            ],
            true,
          ),
        ),
      )
      continue
    }
    const { domain, checked, notNull, within } = constraints(parameter)
    if (
      (!tableRead.has(parameter) || modified.has(parameter)) &&
      !domainRead.has(parameter) &&
      !(domain && checked)
    )
      reading(parameter, ...typeReading(parameter))
    // A domain parameter whose checks are not run here, as where the column's type maps to
    // another value, may be refused by them.
    if (domain && checked && !domainRead.has(parameter)) reading(parameter, unread)
    // Its domain's NOT NULL refuses NULL, naming the parameter's domain, where no checks of the
    // domain run here, which meet it in its place among them.
    else if (domain && notNull && !domainRead.has(parameter))
      reading(
        parameter,
        factory.createIfStatement(
          nullish(raw(parameter)),
          failure(
            factory.createNewExpression(runtime('SqlError'), undefined, [
              factory.createStringLiteral('23502'),
              factory.createStringLiteral(
                `domain ${domainMessageName(domain, config.sql.codegen?.checks?.quoteAllIdentifiers)} does not allow null values`,
              ),
              factory.createStringLiteral(`${domain.schema}.${domain.name}`),
            ]),
          ),
        ),
      )
    // A value holding a constrained domain's value within it is read through that domain's input,
    // which may refuse it, unless a table's checks read it the way the server does.
    else if (!domain && within && !tableRead.has(parameter))
      reading(parameter, undecidedWhen(factory.createLogicalNot(nullish(raw(parameter)))))
  }
  const unsentReads: ts.Statement[] = []
  let readCount = 0
  // A parameter read through a group's checks: a value no driver sends fails the query before
  // anything else, and the error the server's input raises reading it fails it in its turn, unless
  // that reading is undecided here.
  const readThrough = (
    parameter: number,
    evaluation: ts.Expression,
    withRow = false,
  ): ts.Identifier => {
    const number = ++readCount
    const evaluated = factory.createIdentifier(`read${number}`)
    const unsent = factory.createIdentifier(`unsent${number}`)
    const failed = factory.createIdentifier(`failed${number}`)
    reads.push(constant(evaluated, evaluation))
    unsentReads.push(
      ...found(
        unsent,
        factory.createCallExpression(checkFunction('checkUnsent'), undefined, [evaluated]),
        undefinedValue,
        factory.createNewExpression(runtime('ConversionError'), undefined, [
          factory.createStringLiteral(
            `Parameter ${parameterName(parameter)} holds a malformed value`,
          ),
          unsent,
        ]),
      ),
    )
    // A column's own modifier fails the value with the row's checks, after every parameter.
    if (withRow) return evaluated
    reading(
      parameter,
      constant(
        failed,
        factory.createCallExpression(checkFunction('checkReading'), undefined, [evaluated]),
      ),
      leaves(
        factory.createIfStatement(
          factory.createStrictInequality(failed, undefinedValue),
          factory.createBlock(
            [
              factory.createIfStatement(
                factory.createStrictInequality(
                  factory.createPropertyAccessExpression(failed, 'kind'),
                  factory.createStringLiteral('sql'),
                ),
                undecided,
              ),
              factory.createIfStatement(
                constraintFailure(factory.createPropertyAccessExpression(failed, 'code')),
                failure(
                  factory.createNewExpression(runtime('SqlError'), undefined, [
                    factory.createPropertyAccessExpression(failed, 'code'),
                    factory.createPropertyAccessExpression(failed, 'message'),
                    factory.createPropertyAccessExpression(failed, 'owner'),
                    factory.createPropertyAccessExpression(failed, 'constraint'),
                  ]),
                ),
              ),
              readingFailure(
                parameterName(parameter),
                factory.createNewExpression(runtime('SqlError'), undefined, [
                  factory.createPropertyAccessExpression(failed, 'code'),
                  factory.createPropertyAccessExpression(failed, 'message'),
                ]),
              ),
            ],
            true,
          ),
        ),
      ),
    )
    return evaluated
  }
  const checksOf = (schema: string, name: string, suffix: string) =>
    checkFunction(`evaluate${typeName(`${schema}_${name}`)}${suffix}`)
  for (const { parameter, table, name } of checkedTables
    .flatMap((plan) => plan.columns.map((column) => ({ ...column, table: plan.table })))
    .sort((left, right) => left.parameter - right.parameter))
    readThrough(
      parameter,
      factory.createCallExpression(checksOf(table.schema, table.name, 'Checks'), undefined, [
        factory.createObjectLiteralExpression([
          factory.createPropertyAssignment(factory.createStringLiteral(name), raw(parameter)),
        ]),
      ]),
      modified.has(parameter),
    )
  // A parameter of a domain column meets the domain's checks as the server reads it through the
  // domain's input, whose message names the column's domain however deep the domain declaring the
  // check lies. That input converts the value to the base type before any check reads it. A check
  // undecided here before any rejects leaves the reading undecided.
  for (const { parameter, domain } of domainParameters) {
    const evaluated = readThrough(
      parameter,
      factory.createCallExpression(
        checksOf(domain.schema, domain.name, 'DomainConstraints'),
        undefined,
        [
          factory.createObjectLiteralExpression([
            factory.createPropertyAssignment('value', raw(parameter)),
          ]),
        ],
      ),
    )
    reading(
      parameter,
      undecidedWhen(
        factory.createCallExpression(checkFunction('checkUndecided'), undefined, [evaluated]),
      ),
      rejection(
        factory.createCallExpression(checkFunction('checkFirstFailure'), undefined, [evaluated]),
        parameterName(parameter),
      ),
    )
  }
  if (lastChecked > 0) inputStatements.push(...refusals, ...reads, ...unsentReads)
  // The parameters' readings in order, up to one whose reading is undecided whatever it holds.
  const readStatements: ts.Statement[] = []
  let stopped = false
  for (const [, statements] of [...readings].sort(([left], [right]) => left - right)) {
    const end = statements.indexOf(unread)
    readStatements.push(...(end < 0 ? statements : statements.slice(0, end)))
    if (end >= 0) {
      stopped = true
      break
    }
  }
  // The tables' checks then run over each row in turn, as the server checks the rows in order: a
  // check undecided here before any rejects leaves the rest to the server, which may fail there.
  checkedTables.forEach((plan, index) => {
    if (stopped) return
    // The row holds every column the statement gives the table's checks or its domains, a domain
    // column's value too, which the row's checks meet first, and NULL where the statement writes it.
    // A NOT NULL constraint reads only whether a value is NULL: one given in a column the row does
    // not otherwise hold is NULL there, or else filled, as is one the statement leaves to the
    // database where it is never NULL.
    const given = [
      ...plan.columns,
      ...plan.domainColumns.filter(
        (column) => !plan.columns.some((item) => item.name === column.name),
      ),
    ]
    const nullOnly = plan.notNullColumns.filter(
      (column) =>
        !given.some((item) => item.name === column.name) && !plan.nulls.includes(column.name),
    )
    const row = factory.createObjectLiteralExpression([
      ...given.map(({ name, parameter }) =>
        factory.createPropertyAssignment(factory.createStringLiteral(name), raw(parameter)),
      ),
      ...plan.nulls.map((name) =>
        factory.createPropertyAssignment(factory.createStringLiteral(name), factory.createNull()),
      ),
      ...nullOnly.map(({ name, parameter }) =>
        factory.createPropertyAssignment(
          factory.createStringLiteral(name),
          factory.createConditionalExpression(
            nullish(raw(parameter)),
            factory.createToken(ts.SyntaxKind.QuestionToken),
            factory.createNull(),
            factory.createToken(ts.SyntaxKind.ColonToken),
            undefinedValue,
          ),
        ),
      ),
    ])
    const filled = factory.createArrayLiteralExpression([
      ...plan.filled.map((name) => factory.createStringLiteral(name)),
      ...nullOnly.map(({ name, parameter }) =>
        factory.createSpreadElement(
          factory.createConditionalExpression(
            nullish(raw(parameter)),
            factory.createToken(ts.SyntaxKind.QuestionToken),
            factory.createArrayLiteralExpression([]),
            factory.createToken(ts.SyntaxKind.ColonToken),
            factory.createArrayLiteralExpression([factory.createStringLiteral(name)]),
          ),
        ),
      ),
    ])
    const evaluated = factory.createIdentifier(`checked${index + 1}`)
    readStatements.push(
      constant(
        evaluated,
        factory.createCallExpression(
          checksOf(plan.table.schema, plan.table.name, 'ChecksFilled'),
          undefined,
          [
            row,
            filled,
            ...(plan.kept.length
              ? [
                  factory.createArrayLiteralExpression(
                    plan.kept.map((name) => factory.createStringLiteral(name)),
                  ),
                ]
              : []),
          ],
        ),
      ),
      undecidedWhen(
        factory.createCallExpression(checkFunction('checkUndecided'), undefined, [evaluated]),
      ),
      rejection(
        factory.createCallExpression(checkFunction('checkFirstFailure'), undefined, [evaluated]),
      ),
    )
  })
  inputStatements.push(
    ...(readStatements.some((statement) => leaving.has(statement))
      ? [factory.createLabeledStatement(label, factory.createBlock(readStatements, true))]
      : readStatements),
  )
  const decodedRow = (values: ts.Expression) =>
    factory.createObjectLiteralExpression(
      outputCodecs.map(({ name, codec }, index) =>
        factory.createPropertyAssignment(
          factory.createStringLiteral(name),
          decodeExpression(codec, factory.createElementAccessExpression(values, index)),
        ),
      ),
    )
  const command = analysis.query.definition.command
  const returnsRows = command !== 'exec' && command !== 'execrows'
  // A query returning rows reads each as a tuple of its columns' text, so every column it decodes
  // is one the row holds.
  const query = returnsRows
    ? factory.createCallExpression(
        runtime('queryRows'),
        [
          factory.createTypeOperatorNode(
            ts.SyntaxKind.ReadonlyKeyword,
            factory.createTupleTypeNode(
              outputCodecs.map(() =>
                unionType([
                  factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
                  factory.createLiteralTypeNode(factory.createNull()),
                ]),
              ),
            ),
          ),
        ],
        [
          factory.createIdentifier('db'),
          factory.createIdentifier(sqlName),
          values,
          factory.createNumericLiteral(outputCodecs.length),
        ],
      )
    : factory.createCallExpression(runtime('queryResult'), undefined, [
        factory.createIdentifier('db'),
        factory.createIdentifier(sqlName),
        values,
      ])
  const result = factory.createIdentifier('result')
  const text = factory.createPropertyAccessExpression(result, 'value')
  // A failed statement is returned as it is; its error is already one a query can return.
  const executed = [
    resultDeclaration(query),
    factory.createIfStatement(
      factory.createPrefixUnaryExpression(
        ts.SyntaxKind.ExclamationToken,
        factory.createPropertyAccessExpression(result, 'ok'),
      ),
      factory.createReturnStatement(result),
    ),
  ]
  let returnType: ts.TypeNode
  let statements: ts.Statement[]
  if (command === 'exec') {
    returnType = factory.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword)
    statements = [...executed, success(factory.createIdentifier('undefined'))]
  } else if (command === 'execrows') {
    returnType = factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword)
    statements = [
      ...executed,
      success(
        factory.createBinaryExpression(
          factory.createPropertyAccessExpression(text, 'rowCount'),
          factory.createToken(ts.SyntaxKind.QuestionQuestionToken),
          factory.createNumericLiteral(0),
        ),
      ),
    ]
  } else if (command === 'one') {
    const rowType = factory.createTypeReferenceNode(`${queryName}Row`)
    returnType = unionType([rowType, factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)])
    statements = [
      ...executed,
      factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
          [
            factory.createVariableDeclaration(
              'values',
              undefined,
              undefined,
              factory.createElementAccessExpression(text, 0),
            ),
          ],
          ts.NodeFlags.Const,
        ),
      ),
      factory.createIfStatement(
        factory.createBinaryExpression(
          factory.createIdentifier('values'),
          factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
          factory.createIdentifier('undefined'),
        ),
        success(factory.createIdentifier('undefined')),
      ),
      rowDeclaration(decodedRow(factory.createIdentifier('values'))),
      ...validatorStatements(validators, analysis.query.name, validationError),
      success(factory.createAsExpression(factory.createIdentifier('row'), rowType)),
    ]
  } else {
    const rowType = factory.createTypeReferenceNode(`${queryName}Row`)
    returnType = factory.createArrayTypeNode(rowType)
    const rows = factory.createIdentifier('rows')
    statements = [
      ...executed,
      factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
          [
            factory.createVariableDeclaration(
              rows,
              undefined,
              returnType,
              factory.createArrayLiteralExpression([]),
            ),
          ],
          ts.NodeFlags.Const,
        ),
      ),
      factory.createForOfStatement(
        undefined,
        factory.createVariableDeclarationList(
          [factory.createVariableDeclaration('values')],
          ts.NodeFlags.Const,
        ),
        text,
        factory.createBlock(
          [
            rowDeclaration(decodedRow(factory.createIdentifier('values'))),
            ...validatorStatements(validators, analysis.query.name, validationError),
            factory.createExpressionStatement(
              factory.createCallExpression(
                factory.createPropertyAccessExpression(rows, 'push'),
                undefined,
                [factory.createAsExpression(factory.createIdentifier('row'), rowType)],
              ),
            ),
          ],
          true,
        ),
      ),
      success(rows),
    ]
  }
  const declaration = factory.createFunctionDeclaration(
    [exportModifier, asyncModifier],
    undefined,
    functionName,
    undefined,
    parameters,
    globalType('Promise', [
      readStatements.some(function fails(node: ts.Node): boolean {
        return readingFailures.has(node) || ts.forEachChild(node, fails) === true
      })
        ? unionType([
            runtimeType('Result', [returnType, runtimeType('QueryError')]),
            runtimeType('ParameterReadingFailure'),
          ])
        : runtimeType('Result', [returnType, runtimeType('QueryError')]),
    ]),
    factory.createBlock(
      [
        ...inputStatements,
        ...inputValidators.flatMap((validator) => [
          factory.createIfStatement(
            factory.createBinaryExpression(
              jsonEncoded(validator.parameter!),
              factory.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
              factory.createNull(),
            ),
            factory.createBlock(
              validatorStatements(
                [{ ...validator, value: jsonValue(validator.parameter!) }],
                analysis.query.name,
                validationError,
              ),
              true,
            ),
          ),
        ]),
        ...(lastChecked > 0 ? [] : refusals),
        ...statements,
      ],
      true,
    ),
  )
  return {
    declaration,
    readers,
    containerDomains: [...containerDomainsMap.values()],
    hasParameterParts: parameterParts.size > 0,
  }
}

const outcome = (ok: boolean, name: 'value' | 'error', value: ts.Expression): ts.Statement =>
  factory.createReturnStatement(
    factory.createObjectLiteralExpression([
      factory.createPropertyAssignment('ok', ok ? factory.createTrue() : factory.createFalse()),
      factory.createPropertyAssignment(name, value),
    ]),
  )
const success = (value: ts.Expression): ts.Statement => outcome(true, 'value', value)
const failure = (error: ts.Expression): ts.Statement => outcome(false, 'error', error)

const rowDeclaration = (row: ts.Expression): ts.Statement =>
  factory.createVariableStatement(
    undefined,
    factory.createVariableDeclarationList(
      [factory.createVariableDeclaration('row', undefined, undefined, row)],
      ts.NodeFlags.Const,
    ),
  )

const codecName = (codec: TypescriptCodec, direction: 'decode' | 'encode'): string =>
  `${direction}${
    codec.kind === 'scalar'
      ? codec.name
      : codec.kind === 'array'
        ? 'Array'
        : codec.kind === 'range'
          ? 'Range'
          : codec.kind === 'multirange'
            ? 'Multirange'
            : 'Composite'
  }`

// A container converts its elements through a function, so a nested codec becomes a closure.
const codecFunction = (codec: TypescriptCodec, direction: 'decode' | 'encode'): ts.Expression => {
  if (codec.kind === 'scalar') return factory.createIdentifier(codecName(codec, direction))
  const item = factory.createIdentifier('item')
  const name = factory.createIdentifier('name')
  return factory.createArrowFunction(
    undefined,
    undefined,
    [
      factory.createParameterDeclaration(
        undefined,
        undefined,
        item,
        undefined,
        direction === 'decode'
          ? parseType('string | null')
          : factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
      ),
      ...(direction === 'encode'
        ? [
            factory.createParameterDeclaration(
              undefined,
              undefined,
              name,
              undefined,
              factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
            ),
          ]
        : []),
    ],
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    direction === 'decode' ? decodeExpression(codec, item) : encodeExpression(codec, item, name),
  )
}

const codecArguments = (codec: TypescriptCodec, direction: 'decode' | 'encode') =>
  codec.kind === 'scalar'
    ? []
    : codec.kind === 'composite'
      ? [
          factory.createArrayLiteralExpression(
            codec.fields.map((field) =>
              factory.createArrayLiteralExpression([
                factory.createStringLiteral(field.name),
                codecFunction(field.codec, direction),
              ]),
            ),
          ),
        ]
      : [
          codecFunction(codec.element, direction),
          ...(codec.kind === 'array'
            ? [
                factory.createStringLiteral(codec.delimiter),
                factory.createArrayLiteralExpression(
                  codec.dimensions.map((depth) => factory.createNumericLiteral(depth)),
                ),
                ...(direction === 'decode' ? [factory.createStringLiteral(codec.setting)] : []),
              ]
            : []),
        ]

export const decodeExpression = (codec: TypescriptCodec, value: ts.Expression): ts.Expression =>
  factory.createCallExpression(factory.createIdentifier(codecName(codec, 'decode')), undefined, [
    value,
    ...codecArguments(codec, 'decode'),
  ])

// Whether a codec's encoder may refuse a value its type allows, as the encoder's declared result
// says.
let encoderResults: ReadonlyMap<string, ts.TypeNode | undefined> | undefined
export const encodeRefuses = (codec: TypescriptCodec): boolean => {
  encoderResults ??= new Map(
    synthesizedStatements(typescriptCodecSource).flatMap((statement) =>
      ts.isFunctionDeclaration(statement) && statement.name
        ? [[statement.name.text, statement.type] as const]
        : [],
    ),
  )
  const result = encoderResults.get(codecName(codec, 'encode'))
  return (
    result !== undefined && ts.isUnionTypeNode(result) && result.types.some(ts.isTypeLiteralNode)
  )
}

export const encodeExpression = (
  codec: TypescriptCodec,
  value: ts.Expression,
  name: ts.Expression,
): ts.Expression =>
  factory.createCallExpression(factory.createIdentifier(codecName(codec, 'encode')), undefined, [
    value,
    ...codecArguments(codec, 'encode'),
    name,
  ])

// A codec can rely on shared helpers, so every function an emitted one names is emitted with it.
export const codecStatements = (names: ReadonlySet<string>): ts.Statement[] => {
  if (!names.size) return []
  const functions = synthesizedStatements(typescriptCodecSource).filter(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name !== undefined,
  )
  const emitted = new Set(names)
  for (let index = 0; index < functions.length; index++) {
    const statement = functions[index]!
    if (!emitted.has(statement.name!.text)) continue
    const before = emitted.size
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && functions.some((item) => item.name!.text === node.text))
        emitted.add(node.text)
      ts.forEachChild(node, visit)
    }
    visit(statement)
    if (emitted.size !== before) index = -1
  }
  return functions.filter((statement) => emitted.has(statement.name!.text))
}

const validatorStatements = (
  validators: readonly RenderedValidator[],
  queryName: string,
  validationError: ts.Expression,
): ts.Statement[] =>
  validators.map((validator) =>
    validator.container
      ? lazyValidatorStatement(validator, queryName, validationError)
      : factory.createIfStatement(
          factory.createPrefixUnaryExpression(
            ts.SyntaxKind.ExclamationToken,
            factory.createCallExpression(factory.createIdentifier(validator.name), undefined, [
              validator.value ??
                factory.createElementAccessExpression(
                  factory.createIdentifier('row'),
                  factory.createStringLiteral(validator.column),
                ),
            ]),
          ),
          failure(
            factory.createNewExpression(validationError, undefined, [
              factory.createStringLiteral(queryName),
              factory.createStringLiteral(validator.column),
              factory.createPropertyAccessExpression(
                factory.createCallExpression(
                  factory.createIdentifier(validator.validationName),
                  undefined,
                  [
                    validator.value ??
                      factory.createElementAccessExpression(
                        factory.createIdentifier('row'),
                        factory.createStringLiteral(validator.column),
                      ),
                  ],
                ),
                'issues',
              ),
            ]),
          ),
        ),
  )

// A JSON column's schema is checked when its value is read: the container is replaced by one that
// checks it then.
const lazyValidatorStatement = (
  validator: RenderedValidator,
  queryName: string,
  validationError: ts.Expression,
): ts.Statement => {
  const column = factory.createElementAccessExpression(
    factory.createIdentifier('row'),
    factory.createStringLiteral(validator.column),
  )
  const value = factory.createIdentifier('value')
  return factory.createExpressionStatement(
    factory.createAssignment(
      column,
      factory.createCallExpression(factory.createIdentifier('checkedJson'), undefined, [
        column,
        factory.createArrowFunction(
          undefined,
          undefined,
          [
            factory.createParameterDeclaration(
              undefined,
              undefined,
              value,
              undefined,
              factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
            ),
          ],
          undefined,
          factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
          factory.createConditionalExpression(
            factory.createCallExpression(factory.createIdentifier(validator.name), undefined, [
              value,
            ]),
            undefined,
            factory.createNull(),
            undefined,
            factory.createNewExpression(validationError, undefined, [
              factory.createStringLiteral(queryName),
              factory.createStringLiteral(validator.column),
              factory.createPropertyAccessExpression(
                factory.createCallExpression(
                  factory.createIdentifier(validator.validationName),
                  undefined,
                  [value],
                ),
                'issues',
              ),
            ]),
          ),
        ),
      ]),
    ),
  )
}

const resultDeclaration = (query: ts.Expression): ts.VariableStatement =>
  factory.createVariableStatement(
    undefined,
    factory.createVariableDeclarationList(
      [
        factory.createVariableDeclaration(
          'result',
          undefined,
          undefined,
          factory.createAwaitExpression(query),
        ),
      ],
      ts.NodeFlags.Const,
    ),
  )

export const renderTypescriptQueryHelpers = (validationModuleSpecifier?: string): string =>
  printFile([
    ...(validationModuleSpecifier
      ? [namedImport(['QueryValidationError'], validationModuleSpecifier, true)]
      : []),
    ...synthesizedStatements(typescriptQueryableSource),
    ...(validationModuleSpecifier
      ? [
          factory.createExportDeclaration(
            undefined,
            false,
            factory.createNamedExports([
              factory.createExportSpecifier(false, undefined, 'QueryValidationError'),
              factory.createExportSpecifier(true, undefined, 'ValidationIssue'),
            ]),
            factory.createStringLiteral(validationModuleSpecifier),
          ),
        ]
      : queryValidationErrorDeclarations()),
  ])

export const namedImport = (
  names: readonly string[],
  module: string,
  typeOnly = false,
): ts.ImportDeclaration =>
  factory.createImportDeclaration(
    undefined,
    factory.createImportClause(
      typeOnly,
      undefined,
      factory.createNamedImports(
        names.map((name) =>
          factory.createImportSpecifier(false, undefined, factory.createIdentifier(name)),
        ),
      ),
    ),
    factory.createStringLiteral(module),
    undefined,
  )

export const objectType = (fields: readonly (readonly [string, ts.TypeNode])[]): ts.TypeNode =>
  factory.createTypeLiteralNode(
    fields.map(([name, type]) =>
      factory.createPropertySignature(undefined, propertyName(name), undefined, type),
    ),
  )

const withoutNull = (type: ts.TypeNode): ts.TypeNode => {
  if (!ts.isUnionTypeNode(type)) return type
  const members = type.types.filter(
    (member) =>
      !(ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword),
  )
  return members.length
    ? unionType(members)
    : factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
}

const words = (name: string): string[] => name.split(/[^A-Za-z0-9]+/u).filter(Boolean)
export const pascalCase = (name: string): string =>
  words(name)
    .map((word) => `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`)
    .join('')

// A query's or expression's function would shadow `globalThis`, which its module names the globals
// through.
export const globalThisCollision = (kind: string, name: string): string =>
  `${kind} name ${JSON.stringify(name)} generates the function globalThis, which the module names the globals through`

export const camelCase = (name: string): string => {
  const pascal = pascalCase(name)
  return `${pascal[0]?.toLowerCase() ?? ''}${pascal.slice(1)}`
}
