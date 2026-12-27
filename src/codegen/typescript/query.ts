import ts from 'typescript'
import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { JsonSchemaAlternative, JsonSchemaLineage } from '../shared/json-schema-lineage.js'
import { createTypescriptJsonSchemaGraphs } from './jsonschemas.js'
import type { Config, JsonSchemaDocument, TypeImport } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import { outputCollation, type ColumnCollation } from '../shared/column-collations.js'
import { outputValues } from '../shared/output-types.js'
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
import {
  domainNull,
  domainPlanningMayFail,
  type DomainNull,
} from '../shared/domain-constructors.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import { unreadCasesMessage } from '../../query/check-cases.js'
import { unreadCasesCode } from '../shared/unread-cases.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { renderTypescriptSchemaCheckArtifacts } from './sql/catalog-checks.js'
import { typescriptParameterParts, type TypescriptParameterParts } from './parameter-parts.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import { queryZodSchema } from './query-zod.js'
import { typescriptRuntimeHelperRefuses, withSharedRuntimeHelpers } from './runtime-helpers.js'
import { typescriptQueryableModule } from './runtime-package.js'
import { typescriptSettingReaders } from './setting-parameter.js'
import type { CheckLiterals } from '../../query/check-cases.js'
import { literalsWithin } from '../shared/literal-sets.js'
import {
  parameterInputReading,
  typescriptDomainBase,
  typescriptJsonContainer,
  typescriptJsonContainerClass,
  typescriptPublicCheckInput,
  typescriptArrayDimensions,
  typescriptCodec,
  typescriptTypedParameter,
  withTypescriptValueTypes,
  type TypescriptCodec,
  type TypescriptRangeCodec,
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
  printNode,
  printSharedFile,
  printUsedFile,
  propertyName,
  unionType,
  synthesizedStatements,
} from './ast.js'
import {
  checkCaseRefinements,
  intersectableGroups,
  checkLiteralType,
  type CheckNarrowedType,
} from './check-case-types.js'
import { enumDeclarations, type DeclaredEnums, type LabelsType } from './enum-types.js'
import { typescriptJsonSchemaBindings } from './json-schema-bindings.js'
import {
  typescriptJsonSchemaLineageValidatorDeclaration,
  UnsupportedJsonSchemaError,
  type GenerateTypescriptJsonSchemaValidatorOptions,
} from './json-schema-validator.js'
import {
  externalTypeReports,
  queryExternalTypes,
  type externalTypeCode,
} from '../shared/external-types.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import {
  resolveTypescriptPgType,
  importedTypescriptType,
  typeName,
  type TypescriptTypeContext,
  type ResolvedTypescriptType,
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
  | typeof unreadCasesCode
  | 'expression-unsupported'
  | 'money-locale'
  | typeof externalTypeCode

export interface TypescriptQueryDiagnostic {
  code: TypescriptQueryDiagnosticCode
  severity: 'info' | 'warning' | 'error'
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
  jsonSchemaRuntimeModuleSpecifier?: string
  jsonSchemaValidator?: (alternative: JsonSchemaAlternative) => string | undefined
  jsonSchemaPredicate?: GenerateTypescriptJsonSchemaValidatorOptions['schemaPredicate']
  jsonSchemaDiagnostic?: GenerateTypescriptJsonSchemaValidatorOptions['schemaValidation']
  // The object holding a schema's guard and its diagnostic validator, where a module has it.
  jsonSchemaChecks?: (
    schema: JsonSchemaDocument,
    document: JsonSchemaDocument,
  ) => ts.Expression | undefined
  // The module of the project's evaluations, which the checks the runtime holds call.
  checkRustModuleSpecifier?: string
  // The evaluations are translated by the caller, with other queries'.
  deferCheckRust?: boolean
  // The module holding the checks of the tables and domains the runtime checks, which the caller
  // writes from checkModule with every other query's; without it, the runtime holds them itself.
  checksModuleSpecifier?: string
}

export interface TypescriptQueryArtifacts {
  types: string | null
  runtime: string | null
  checkRust: string | null
  checkRustFiles?: { checks: string } | null
  checkRustParts?: CheckRustParts | null
  // What the runtime calls of the module checksModuleSpecifier names, with the tables, by schema
  // and name, and the domains, by OID, whose checks the module renders it from; null where the
  // runtime calls none of it or holds its checks itself.
  checkModule?: TypescriptCheckModuleUse | null
  diagnostics: readonly TypescriptQueryDiagnostic[]
}

export interface TypescriptCheckModuleUse {
  readonly tables: readonly { readonly schema: string; readonly name: string }[]
  readonly domains: readonly number[]
  // What the runtime calls of the module.
  readonly names: readonly string[]
}

// The settings of the connection a generated function takes, and their readers.
const connectionSettings = (): ts.Expression =>
  factory.createPropertyAccessExpression(factory.createIdentifier('db'), 'settings')
const connectionReaders = typescriptSettingReaders(connectionSettings, (name) =>
  factory.createIdentifier(name),
)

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
  // Whether the project has the domains' constructors, which made each value of one.
  constructed: boolean,
): ReturnType<typeof renderTypescriptSchemaCheckArtifacts> =>
  renderTypescriptSchemaCheckArtifacts(tables, catalog?.domains ?? [], containerDomains, {
    rustModuleSpecifier,
    enums: catalog?.enums,
    rangeTypes: catalog?.rangeTypes,
    compositeTypeGraph: catalog?.compositeTypeGraph,
    functions: catalog?.functions,
    ...(catalog ? { catalogTables: catalog.tables } : {}),
    parameterReads: tables.length > 0 || containerDomains.length > 0,
    parameterDomainReads: containerDomains.length > 0,
    columnMappings: config.sql.codegen?.typescript?.mappings.column,
    embedded: true,
    ...(constructed && catalog ? { domainNull: (domain) => domainNull(domain, catalog) } : {}),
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
  evaluatorModuleSpecifier = './evaluations.js',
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
    config.sql.codegen?.typescript?.schema !== undefined,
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
  hasValidators: boolean
  checkInputs: readonly CheckInputPlan[]
  // Constrained domains reached inside container parameters, whose checks are generated too.
  containerDomains: readonly DomainInfo[]
  // The query has zod schemas, which name zod.
  zod: { used: boolean }
}

interface RenderedValidator {
  statements: ts.Statement[]
  name: string
  validationName: string
  column: string
  value?: ts.Expression
  parameter?: number
  // The checks a json or jsonb value is given: those its document passes when it is read from a
  // column, or before it is sent.
  checks?: ts.Expression
}

// The document a field's json or jsonb value holds, read off the field's own type: `Row["payload"]`
// unwrapped, so the validator names no type the runtime module does not export.
const containedJson = (container: 'Json' | 'Jsonb', field: ts.TypeNode): ts.TypeNode =>
  factory.createConditionalTypeNode(
    globalType('NonNullable', [field]),
    typescriptJsonContainer(
      container,
      factory.createInferTypeNode(factory.createTypeParameterDeclaration(undefined, 'T')),
    ),
    factory.createTypeReferenceNode('T'),
    factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
  )

// Containers convert their public value for the CHECK evaluator as scalars do.
const publicContainer = (codec: TypescriptCodec): boolean =>
  codec.kind !== 'scalar' && codec.kind !== 'enum' && codec.kind !== 'external'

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
  const declaredEnums: DeclaredEnums = new Map()
  const context: TypescriptTypeContext = {
    ...(options.nativeModuleSpecifier
      ? { nativeModuleSpecifier: options.nativeModuleSpecifier }
      : { inlineNative: declaredEnums }),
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
    'Connection',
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

  const types = withTypescriptValueTypes(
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
      ...enumDeclarations(declaredEnums, pascalCase(ordered[0]?.query.name ?? '')),
      ...rendered.flatMap((query) => query.typeDeclarations),
    ]),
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
        options.nativeModuleSpecifier !== undefined,
      )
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
  const runtime = withTypescriptValueTypes(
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
      factory.createImportDeclaration(
        undefined,
        factory.createImportClause(
          false,
          undefined,
          factory.createNamespaceImport(factory.createIdentifier('pgsid')),
        ),
        factory.createStringLiteral(typescriptQueryableModule),
      ),
      ...(hasValidators
        ? [
            factory.createExportDeclaration(
              undefined,
              false,
              factory.createNamedExports([
                factory.createExportSpecifier(false, undefined, 'QueryValidationError'),
              ]),
              factory.createStringLiteral(typescriptQueryableModule),
            ),
          ]
        : []),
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
      ...withSharedRuntimeHelpers([
        // Inlined checks export nothing, so the runtime keeps only what it calls of them.
        ...inlinedStatements(synthesizedStatements(checkRuntime.checks)),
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
    diagnostics,
  }
}

// The labels of a parameter written to several columns, whose type is that of all of them.
const sharedLabels = (types: readonly ResolvedTypescriptType[]): { labels?: LabelsType } => {
  const [first] = types
  if (!first || !types.some(({ labels }) => labels)) return {}
  const type = intersectionType(types.map((item) => item.type))
  return {
    labels:
      first.labels && printNode(type) === printNode(first.type)
        ? first.labels
        : {
            type,
            members: false,
            values: types
              .map(({ labels }) => labels?.values)
              .reduce((left, right) =>
                left && right ? left.filter((label) => right.includes(label)) : (left ?? right),
              )!,
          },
  }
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
  const outputs = outputValues(
    analysis,
    outputNames,
    outputTypes,
    dimensionMappings,
    options.catalog,
  )
  const outputCodecs = outputNames.map((name, index) => ({
    name,
    codec: collatedArray(
      typescriptArrayDimensions(
        typescriptCodec(outputTypes?.[index] ?? 'text', options.catalog),
        entryDimensions(
          definition,
          { column: name },
          outputTypes?.[index],
          outputs[index],
          dimensionMappings,
        )?.dimensions,
        entryDimensionsSetting(
          definition,
          { column: name },
          outputs[index],
          'typescript',
          dimensionMappings,
        ),
      ),
      outputCollation(outputs[index], options.catalog),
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
  diagnostics.push(...externalTypeReports(queryExternalTypes(analysis, options.catalog)))
  if (options.emitRuntime !== false && exchangesMoney(analysis))
    diagnostics.push({
      code: 'money-locale',
      severity: 'info',
      queryId: analysis.query.id,
      message:
        'The query exchanges money as text, which it reads and sends only where the connection has moneyLocale "C"; elsewhere, exchange the amount as numeric, as in amount::numeric and $1::numeric::money',
    })
  const imports: TypeImport[] = []
  const validators: RenderedValidator[] = []
  let usesJsonSchemaRuntime = false
  // The checks of a value's schema: the generated schema's own object where the value has one schema,
  // which every query then shares, so that a value one of them checked is not checked again. Of
  // several schemas they are the query's.
  const schemaChecks = (
    lineage: JsonSchemaLineage,
    predicate: string,
    validation: string,
  ): ts.Expression => {
    const [schema, ...others] = lineage.alternatives
    const own =
      schema?.representation === 'json' &&
      others.every(
        (other) =>
          other.representation === 'json' &&
          other.schema === schema.schema &&
          other.document === schema.document,
      )
        ? options.jsonSchemaChecks?.(schema.schema, schema.document)
        : undefined
    if (own) usesJsonSchemaRuntime = true
    return (
      own ??
      factory.createObjectLiteralExpression([
        factory.createPropertyAssignment('is', factory.createIdentifier(predicate)),
        factory.createPropertyAssignment('validate', factory.createIdentifier(validation)),
      ])
    )
  }
  // Each column's non-NULL type, narrowed to its CHECK literals.
  const baseTypes: CheckNarrowedType[] = []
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
      resolveTypescriptValueType(outputs[index], config, bindings, options.catalog, context) ??
      resolveTypescriptPgType(
        outputTypes[index] ?? 'unknown',
        config,
        options.catalog,
        undefined,
        context,
      )
    imports.push(...resolved.imports)
    const claim = analysis.contract.outputs[index]
    const base = checkLiteralType(resolved, analysis.contract.outputCases?.literals[index])
    baseTypes.push({ ...resolved, type: base })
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
        const container = typescriptJsonContainerClass(resolved.type)
        const contained = container ? containedJson(container, field) : null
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
            },
          )!
          runtimeNames.add(validatorName)
          runtimeNames.add(validationName)
          validators.push({
            statements: [statement, validation],
            name: validatorName,
            validationName,
            column: name,
            ...(contained
              ? { checks: schemaChecks(resolved.lineage, validatorName, validationName) }
              : {}),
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
  const inputPlan = planJsonSchemaInputs(analysis.writeLineage ?? [], bindings, parameterTypes)
  const arrayInputs = planArrayDimensionInputs(
    analysis.writeLineage ?? [],
    config.sql.codegen?.typescript?.mappings.column ?? {},
    options.catalog,
  )
  // Parameters written to CHECKed columns take the values those CHECKs admit.
  const parameterCases = options.checkCases
    ? checkInputCases(checkInputs, options.checkCases, analysis.contract.params.length)
    : undefined
  for (const cases of parameterCases?.unread ?? [])
    diagnostics.push({
      code: unreadCasesCode,
      severity: 'warning',
      queryId: analysis.query.id,
      message: unreadCasesMessage(cases),
    })
  const parameterBases: CheckNarrowedType[] = []
  // The parameters that take a typed value, by number.
  const typedParameters = new Set<number>()
  // The parameters whose type is its own domains', a value of which a constructor or the server made:
  // not one a JSON Schema or the literals of its column's checks give a type.
  const constructedParameters = new Set<number>()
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
            ...sharedLabels(destinationTypes),
          }
        : resolveTypescriptPgType(
            parameterTypes[index] ?? 'unknown',
            config,
            options.catalog,
            undefined,
            context,
          )
    imports.push(...resolved.imports)
    const base = checkLiteralType(resolved, parameterCases?.literals[index])
    parameterBases.push({ ...resolved, type: base })
    if (
      options.nativeModuleSpecifier &&
      !(inputPlan.parameters.get(index + 1) && !declared) &&
      (base === resolved.type || resolved.labels)
    )
      constructedParameters.add(index + 1)
    // A parameter of a native type takes its plain value or the typed value of its own type, and
    // a nullable one also that type's NULL; one of a domain or a literal set takes its own values.
    const typed = typescriptTypedParameter(parameterTypes[index])
    if (!typed || printNode(base) !== typed.value) return nullableType(base, param.notNull)
    typedParameters.add(index + 1)
    const typedValue = (value: ts.TypeNode) =>
      factory.createTypeReferenceNode(
        factory.createQualifiedName(factory.createIdentifier('_PgsidPg'), 'Typed'),
        [factory.createLiteralTypeNode(factory.createStringLiteral(typed.name)), value],
      )
    return param.notNull
      ? unionType([base, typedValue(base)])
      : unionType([
          base,
          typedValue(base),
          factory.createLiteralTypeNode(factory.createNull()),
          typedValue(factory.createLiteralTypeNode(factory.createNull())),
        ])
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
        }
        const parameterType = factory.createIndexedAccessTypeNode(
          factory.createTypeReferenceNode(`${queryName}Params`),
          factory.createLiteralTypeNode(
            parameterName
              ? factory.createStringLiteral(parameterName)
              : factory.createNumericLiteral(number - 1),
          ),
        )
        // A json or jsonb value's schema checks the document it sends.
        const container = typescriptJsonContainerClass(resolved.type)
        const contained = container ? containedJson(container, parameterType) : null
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
          checks: schemaChecks(resolved.lineage!, name, validationName),
          statements: [statement, validation],
        })
        if (options.jsonSchemaRuntimeModuleSpecifier) usesJsonSchemaRuntime = true
      }
    }
  const sqlName = `${functionName}Sql`
  const reportLeftOut = (message: string) =>
    diagnostics.push({
      code: unreadCasesCode,
      severity: 'warning',
      queryId: analysis.query.id,
      message,
    })
  const parameterNames = new Map(
    analysis.query.definition.parameters.map(({ index, name }) => [index, name]),
  )
  const parameterGroups = intersectableGroups(
    `${queryName}Params`,
    paramTypes.map((_, index) => parameterNames.get(index + 1) ?? `$${index + 1}`),
    parameterCases?.groups ?? [],
    analysis.contract.paramRejectionSets.reduce((product, set) => product * set.length, 1),
    reportLeftOut,
  )
  const outputCaseGroups = intersectableGroups(
    `${queryName}Row`,
    outputNames,
    analysis.contract.outputCases?.groups ?? [],
    2 ** analysis.contract.outputPresenceGroups.length,
    reportLeftOut,
  )
  const typeDeclarations: ts.Statement[] = [
    renderParams(queryName, analysis, paramTypes, parameterBases, parameterGroups),
    renderRow(
      queryName,
      outputNames,
      rowTypes,
      analysis.contract.outputPresenceGroups,
      checkCaseRefinements(outputNames, baseTypes, outputCaseGroups),
    ),
  ]
  // The values of a field, an enum's labels and a domain's own literals too, which zod takes as its literals.
  const fieldLiterals = (
    literals: CheckLiterals | null | undefined,
    oid: number | undefined,
  ): CheckLiterals | null => {
    const catalog = options.catalog
    const labels = catalog?.enums.find((item) => item.oid === oid)?.values
    if (labels) return literals ?? { kind: 'string', values: labels }
    return catalog
      ? literalsWithin(
          literals,
          catalog.domains.find((item) => item.oid === oid),
          catalog,
        )
      : (literals ?? null)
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
                      base: parameterBases[index]!.type,
                      notNull: param.notNull,
                      typed: typedParameters.has(index + 1),
                      literals: fieldLiterals(
                        parameterCases?.literals[index],
                        analysis.description?.parameterTypeOids?.[index],
                      ),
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
                    base: baseTypes[index]!.type,
                    notNull: analysis.contract.outputs[index]?.notNull ?? false,
                    alwaysNull: analysis.contract.outputs[index]?.alwaysNull ?? false,
                    literals: fieldLiterals(
                      analysis.contract.outputCases?.literals[index],
                      analysis.description?.columnTypeOids?.[index],
                    ),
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
    checkInputs,
    parameterCodecs,
    outputCodecs,
    options.checksModuleSpecifier !== undefined,
    options.catalog,
    typedParameters,
    options.nativeModuleSpecifier ? constructedParameters : null,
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
    zod: { used: zodSchemas.length > 0 },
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
  bases: readonly CheckNarrowedType[],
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
    // `{}` would admit any value but null and undefined.
    names.length
      ? intersectionType([flat, ...refinements, ...caseRefinements])
      : factory.createTypeReferenceNode('Record', [
          factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
        ]),
  )
}

const renderWrapper = (
  analysis: QueryAnalysisItem,
  queryName: string,
  functionName: string,
  sqlName: string,
  validators: readonly RenderedValidator[],
  inputValidators: readonly RenderedValidator[],
  checkInputs: readonly CheckInputPlan[],
  parameterCodecs: readonly TypescriptCodec[],
  outputCodecs: readonly { name: string; codec: TypescriptCodec }[],
  importsChecks: boolean,
  catalog: CatalogSnapshot | undefined,
  // The parameters that take a typed value, which every reading of them reads the value of.
  typedParameters: ReadonlySet<number>,
  // The parameters each domain of whose type is given as a value of it, which its constructor or the
  // server made; null where the project has no constructors.
  constructed: ReadonlySet<number> | null,
): {
  declaration: ts.FunctionDeclaration
  readers: ReadonlySet<string>
  containerDomains: readonly DomainInfo[]
} => {
  const domains = catalog?.domains ?? []
  const runtime = (name: string): ts.Expression =>
    factory.createPropertyAccessExpression(factory.createIdentifier('pgsid'), name)
  const runtimeType = (name: string, types?: readonly ts.TypeNode[]): ts.TypeNode =>
    factory.createTypeReferenceNode(
      factory.createQualifiedName(factory.createIdentifier('pgsid'), name),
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
      runtimeType('Connection'),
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
  const constant = (name: ts.Identifier, expression: ts.Expression) =>
    factory.createVariableStatement(
      undefined,
      factory.createVariableDeclarationList(
        [factory.createVariableDeclaration(name, undefined, undefined, expression)],
        ts.NodeFlags.Const,
      ),
    )
  const inputStatements: ts.Statement[] = []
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
  const raw = (parameter: number) => {
    const parameterName = named.find((item) => item.index === parameter)?.name
    const access = factory.createElementAccessExpression(
      factory.createIdentifier('params'),
      parameterName
        ? factory.createStringLiteral(parameterName)
        : factory.createNumericLiteral(parameter - 1),
    )
    return typedParameters.has(parameter)
      ? factory.createCallExpression(factory.createIdentifier('plainValue'), undefined, [access])
      : access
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
            ],
            true,
          ),
        ),
      ],
      true,
    )
    return block
  }
  // What the server checks of a domain's value given for a parameter that is one already: of a NULL what the
  // domain does, and of any other value nothing.
  const givenNull = (parameter: number, domain: DomainInfo): DomainNull | undefined =>
    catalog && constructed?.has(parameter) ? domainNull(domain, catalog) : undefined
  // The domain parameters, each with the domain its column reads it as.
  const domainInputs = inParameterOrder(
    checkInputs.flatMap((plan) =>
      plan.domainColumns.flatMap((column) => {
        const typeOid = plan.table.columns.find((item) => item.name === column.name)?.typeOid
        const domain = domains.find((item) => item.oid === typeOid)
        return domain ? [{ parameter: column.parameter, domain }] : []
      }),
    ),
  ).map((item) => ({ ...item, given: givenNull(item.parameter, item.domain) }))
  // Those the domain's checks are evaluated for.
  const domainParameters = domainInputs.filter(
    ({ given }) => given === undefined || given === 'evaluated',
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
  const constraints = (parameter: number) => {
    const read = parameterDomainConstraints(
      analysis.description?.parameterTypeOids?.[parameter - 1],
      analysis.description?.types,
      domains,
    )
    if (!constructed?.has(parameter)) return read
    const notNull = read.domain !== null && givenNull(parameter, read.domain) === 'refuses'
    return { ...read, checked: false, notNull, within: false }
  }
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
      // A table's checks read the domains within a value as checked, where they are their constructors'.
      if ((tableRead.has(parameter) && !constructed) || domainRead.has(parameter)) continue
      const { domain, checked, within } = constraints(parameter)
      if ((domain && checked) || !within) continue
      const parts = typescriptParameterParts(
        analysis.description?.parameterTypeOids?.[parameter - 1],
        parameterCodecs[parameter - 1],
        analysis.description?.types ?? [],
        catalog,
        connectionSettings,
        connectionReaders,
        checkFunction,
        constructed?.has(parameter),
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
    : Math.max(
        domainInputs.filter(({ given }) => given !== 'accepts').at(-1)?.parameter ?? 0,
        lastContainerDomainParameter,
      )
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
        connectionSettings,
        connectionReaders,
        checkFunction,
        constructed?.has(parameter),
      )
      // A scalar is read by its parts where its type's input reading leaves it undecided, as that
      // of a domain whose chain applies a type modifier does.
      if (
        !parts ||
        (!parts.container &&
          (constructed?.has(parameter) ||
            parameterInputReading(
              analysis.description?.parameterTypeOids?.[parameter - 1],
              analysis.description?.types,
              domains,
            ).kind !== 'undecided'))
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
      const encoded = encodeExpression(
        parameterCodecs[index]!,
        value,
        factory.createStringLiteral(parameterName(index + 1)),
        connectionSettings,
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
  // The server reads every parameter, in order, before the statement runs: it converts the text
  // from the client's encoding, which refuses a NUL byte, then its type's input reads it, a
  // domain's checking the value. Reading a parameter the way a table's checks read it finds what
  // that input raises; a domain's checks read it the way the server does. A value no driver sends
  // leaves nothing sent, whichever parameter holds it. Undecided readings and checks are skipped
  // so any definite failure is still caught before sending.
  const reads: ts.Statement[] = []
  const readings = new Map<number, ts.Statement[]>()
  const reading = (parameter: number, ...statements: ts.Statement[]) =>
    readings.set(parameter, [...(readings.get(parameter) ?? []), ...statements])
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
  for (const [parameter, text] of [...encodedTexts].sort(([left], [right]) => left - right)) {
    readers.add('encodedBytesRefusal')
    const refused = factory.createIdentifier(`refused${parameter}`)
    const sqlError = factory.createNewExpression(runtime('SqlError'), undefined, [
      factory.createPropertyAccessExpression(refused, 'code'),
      factory.createPropertyAccessExpression(refused, 'message'),
    ])
    reading(
      parameter,
      constant(
        refused,
        factory.createCallExpression(factory.createIdentifier('encodedBytesRefusal'), undefined, [
          text,
          ...connectionReaders.encodings(),
        ]),
      ),
      factory.createIfStatement(
        factory.createLogicalAnd(
          factory.createStrictInequality(refused, factory.createNull()),
          factory.createStrictInequality(refused, undefinedValue),
        ),
        readingFailure(parameterName(parameter), sqlError),
      ),
    )
  }
  // A parameter no check reads is read by its type's input all the same, which refuses some text a
  // driver sends: by the type's own rules where the generated code ports them, otherwise any value
  // but NULL leaves the reading undecided.
  const typeReading = (parameter: number): ts.Statement[] => {
    if (!encodedTexts.has(parameter)) return []
    const reading = parameterInputReading(
      analysis.description?.parameterTypeOids?.[parameter - 1],
      analysis.description?.types,
      domains,
    )
    if (reading.kind === 'accepts' || reading.kind === 'undecided') return []
    // The server may fail as it plans a domain's checks, before it reads the value.
    const { domain } = constraints(parameter)
    if (domain && catalog && domainPlanningMayFail(domain, catalog)) return []
    const [reader, code] =
      reading.kind === 'date'
        ? ['dateRefusal', '22008']
        : reading.kind === 'timestamp'
          ? [`${reading.type}Refusal`, '22008']
          : ['circleRefusal', '22P02']
    readers.add(reader)
    const refused = factory.createIdentifier(`input${parameter}Refused`)
    return [
      constant(
        refused,
        factory.createCallExpression(factory.createIdentifier(reader), undefined, [raw(parameter)]),
      ),
      factory.createIfStatement(
        factory.createLogicalAnd(
          factory.createStrictInequality(refused, factory.createNull()),
          factory.createStrictInequality(refused, undefinedValue),
        ),
        readingFailure(
          parameterName(parameter),
          factory.createNewExpression(runtime('SqlError'), undefined, [
            factory.createStringLiteral(code),
            refused,
          ]),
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
        factory.createIfStatement(
          factory.createLogicalAnd(
            factory.createStrictInequality(outcome, undefinedValue),
            factory.createStrictInequality(outcome, factory.createStringLiteral('undecided')),
          ),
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
    const { domain, checked, notNull } = constraints(parameter)
    if (
      (!tableRead.has(parameter) || modified.has(parameter)) &&
      (!domainRead.has(parameter) || constructed?.has(parameter)) &&
      !(domain && checked)
    )
      reading(parameter, ...typeReading(parameter))
    // Its domain's NOT NULL refuses NULL, naming the parameter's domain, where no checks of the
    // domain run here, which meet it in its place among them.
    if (domain && notNull && !(domain && checked) && !domainRead.has(parameter))
      reading(
        parameter,
        factory.createIfStatement(
          nullish(raw(parameter)),
          failure(
            factory.createNewExpression(runtime('SqlError'), undefined, [
              factory.createStringLiteral('23502'),
              connectionReaders.messageName(
                `domain ${domainMessageName(domain)} does not allow null values`,
                `domain ${domainMessageName(domain, true)} does not allow null values`,
              ),
              factory.createStringLiteral(`${domain.schema}.${domain.name}`),
            ]),
          ),
        ),
      )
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
      factory.createIfStatement(
        factory.createStrictInequality(failed, undefinedValue),
        factory.createBlock(
          [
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
        connectionSettings(),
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
  // One that is a value of the domain already is evaluated as NULL alone.
  for (const { parameter, domain, given } of domainParameters) {
    const constrained = (value: ts.Expression) =>
      factory.createCallExpression(
        checksOf(domain.schema, domain.name, 'DomainConstraints'),
        undefined,
        [
          connectionSettings(),
          factory.createObjectLiteralExpression([factory.createPropertyAssignment('value', value)]),
        ],
      )
    const evaluated = readThrough(
      parameter,
      given === undefined
        ? constrained(raw(parameter))
        : factory.createConditionalExpression(
            nullish(raw(parameter)),
            factory.createToken(ts.SyntaxKind.QuestionToken),
            constrained(factory.createNull()),
            factory.createToken(ts.SyntaxKind.ColonToken),
            factory.createAsExpression(
              factory.createObjectLiteralExpression([
                factory.createPropertyAssignment('ok', factory.createTrue()),
                factory.createPropertyAssignment('value', factory.createArrayLiteralExpression([])),
              ]),
              factory.createTypeReferenceNode('const'),
            ),
          ),
    )
    reading(
      parameter,
      rejection(
        factory.createCallExpression(checkFunction('checkFirstFailure'), undefined, [evaluated]),
        parameterName(parameter),
      ),
    )
  }
  if (lastChecked > 0) inputStatements.push(...refusals, ...reads, ...unsentReads)
  // The parameters' readings in order; undecided readings are skipped.
  const readStatements: ts.Statement[] = []
  for (const [, statements] of [...readings].sort(([left], [right]) => left - right)) {
    readStatements.push(...statements)
  }
  // The tables' checks then run over each row in turn; undecided checks are skipped.
  checkedTables.forEach((plan, index) => {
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
            connectionSettings(),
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
      rejection(
        factory.createCallExpression(checkFunction('checkFirstFailure'), undefined, [evaluated]),
      ),
    )
  })
  inputStatements.push(...readStatements)
  // The row its columns' text decodes to, or the error of a column whose text is not read under the
  // session's settings or holds a label the code was not generated with.
  const decodedRow = (values: ts.Expression): ts.Statement[] => {
    const read = factory.createObjectLiteralExpression(
      outputCodecs.map(({ name, codec }, index) =>
        factory.createPropertyAssignment(
          factory.createStringLiteral(name),
          decodeExpression(
            codec,
            factory.createElementAccessExpression(values, index),
            connectionSettings,
          ),
        ),
      ),
    )
    if (!outputCodecs.some(({ codec }) => readsStyle(codec) || holdsLabel(codec)))
      return [rowDeclaration(read)]
    const decoded = factory.createIdentifier('decoded')
    return [
      constant(
        decoded,
        factory.createCallExpression(factory.createIdentifier('decodedRow'), undefined, [
          factory.createArrowFunction(
            undefined,
            undefined,
            [],
            undefined,
            undefined,
            factory.createParenthesizedExpression(read),
          ),
        ]),
      ),
      factory.createIfStatement(
        factory.createLogicalNot(factory.createPropertyAccessExpression(decoded, 'ok')),
        factory.createReturnStatement(decoded),
      ),
      rowDeclaration(factory.createPropertyAccessExpression(decoded, 'value')),
    ]
  }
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
      ...decodedRow(factory.createIdentifier('values')),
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
            ...decodedRow(factory.createIdentifier('values')),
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
        ...inputValidators.flatMap((validator, index) => {
          const invalid = factory.createIdentifier(`invalid${index + 1}`)
          return [
            constant(
              invalid,
              factory.createCallExpression(
                factory.createIdentifier('jsonSchemaRefusal'),
                undefined,
                [
                  factory.createStringLiteral(analysis.query.name),
                  factory.createStringLiteral(validator.column),
                  validator.value!,
                  validator.checks!,
                ],
              ),
            ),
            factory.createIfStatement(
              factory.createStrictInequality(invalid, factory.createNull()),
              failure(invalid),
            ),
          ]
        }),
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
            : codec.kind === 'enum'
              ? 'Enum'
              : codec.kind === 'external'
                ? 'External'
                : 'Composite'
  }`

// A container converts its elements through a function, so a nested codec becomes a closure.
const codecFunction = (
  codec: TypescriptCodec,
  direction: 'decode' | 'encode',
  settings?: () => ts.Expression,
  carried?: () => ts.Expression,
): ts.Expression => {
  if (
    codec.kind === 'scalar' &&
    !(settings && (direction === 'decode' ? codecStyle(codec) : writesStyle(codec))) &&
    !(direction === 'decode' && carried && carriesSettings(codec))
  )
    return factory.createIdentifier(codecName(codec, direction))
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
    direction === 'decode'
      ? decodeExpression(codec, item, settings, carried)
      : encodeExpression(codec, item, name, settings),
  )
}

const collatedArray = (
  codec: TypescriptCodec,
  collation: ColumnCollation | null,
): TypescriptCodec =>
  codec.kind === 'array' && codec.text && collation ? { ...codec, collation } : codec

const dimensionCounts = (dimensions: readonly number[]): ts.Expression =>
  factory.createArrayLiteralExpression(
    dimensions.map((count) => factory.createNumericLiteral(count)),
  )

const codecArguments = (
  codec: TypescriptCodec,
  direction: 'decode' | 'encode',
  settings?: () => ts.Expression,
  carried?: () => ts.Expression,
) =>
  codec.kind === 'scalar'
    ? []
    : codec.kind === 'enum'
      ? [
          factory.createStringLiteral(codec.type),
          factory.createArrayLiteralExpression(
            codec.labels.map((label) => factory.createStringLiteral(label)),
          ),
        ]
      : codec.kind === 'external'
        ? [factory.createStringLiteral(codec.type)]
        : codec.kind === 'composite'
          ? [
              factory.createStringLiteral(codec.type),
              factory.createArrayLiteralExpression(
                codec.fields.map((field) => {
                  const read = codecFunction(field.codec, direction, settings, carried)
                  const print = direction === 'decode' ? elementPrinter(field.codec) : undefined
                  return direction === 'encode'
                    ? read
                    : factory.createArrayLiteralExpression([
                        factory.createStringLiteral(field.name),
                        read,
                        ...(print ? [factory.createIdentifier(print)] : []),
                      ])
                }),
              ),
              // One with a text field carries the encoding and the default collation.
              ...(direction === 'decode' && codec.fields.some((field) => field.text)
                ? [
                    factory.createObjectLiteralExpression([
                      factory.createPropertyAssignment('text', factory.createTrue()),
                      ...(carried ? [factory.createPropertyAssignment('settings', carried())] : []),
                    ]),
                  ]
                : []),
            ]
          : [
              ...(direction === 'decode' && codec.kind !== 'array' ? rangeNames(codec) : []),
              codecFunction(codec.element, direction, settings, carried),
              ...(codec.kind === 'array' ? [dimensionCounts(codec.dimensions)] : []),
              ...(direction === 'decode' && codec.kind !== 'array'
                ? rangeReading(codec, carried)
                : []),
            ]

// Whether a parameter or an output of the query holds money, alone or in a type built from it.
const exchangesMoney = (analysis: QueryAnalysisItem): boolean =>
  analysis.description?.types?.some((type) => type.name === 'pg_catalog.money') ?? false

// The helper that gives a scalar's text where the session writes it in a style its decoder reads;
// none where no setting changes the text its decoder reads.
const codecStyle = (codec: TypescriptCodec): string | undefined =>
  codec.kind !== 'scalar'
    ? undefined
    : codec.name === 'Date' || codec.name === 'Timestamp' || codec.name === 'Timestamptz'
      ? 'dateStyleText'
      : codec.name === 'Interval'
        ? 'intervalStyleText'
        : codec.name === 'Money'
          ? 'moneyLocaleText'
          : undefined
// Whether a scalar's encoder reads the settings too, as its text is another where they differ.
const writesStyle = (codec: TypescriptCodec): boolean =>
  codec.kind === 'scalar' && codec.name === 'Money'
const readsStyle = (codec: TypescriptCodec): boolean =>
  codec.kind === 'scalar' || codec.kind === 'enum' || codec.kind === 'external'
    ? codecStyle(codec) !== undefined
    : codec.kind === 'composite'
      ? codec.fields.some((field) => readsStyle(field.codec))
      : readsStyle(codec.element)

// Whether a value is or holds a label, which may be one the code was not generated with.
const holdsLabel = (codec: TypescriptCodec): boolean =>
  codec.kind === 'enum' ||
  (codec.kind === 'composite'
    ? codec.fields.some((field) => holdsLabel(field.codec))
    : codec.kind !== 'scalar' && codec.kind !== 'external' && holdsLabel(codec.element))

// Whether a value holds an array beneath it, in whose text a session reads the word NULL its own way.
const holdsArray = (codec: TypescriptCodec): boolean =>
  codec.kind === 'array' ||
  (codec.kind === 'composite'
    ? codec.fields.some((field) => holdsArray(field.codec))
    : codec.kind !== 'scalar' &&
      codec.kind !== 'enum' &&
      codec.kind !== 'external' &&
      holdsArray(codec.element))

const rangeNames = ({ kind, type, range }: TypescriptRangeCodec): ts.Expression[] => [
  factory.createStringLiteral(type),
  ...(kind === 'multirange' ? [factory.createStringLiteral(range)] : []),
]

// How the range's bounds are read where it is not as those of a type no setting changes. One over text
// carries its bounds' encoding and collation.
const rangeReading = (
  { element, unchecked, collation }: TypescriptRangeCodec,
  carried: (() => ts.Expression) | undefined,
): ts.Expression[] => {
  const print = elementPrinter(element)
  const entries: ts.PropertyAssignment[] = [
    ...(unchecked ? [factory.createPropertyAssignment('unchecked', factory.createTrue())] : []),
    ...(readsStyle(element) || holdsArray(element)
      ? [factory.createPropertyAssignment('session', factory.createTrue())]
      : []),
    ...(print ? [factory.createPropertyAssignment('print', factory.createIdentifier(print))] : []),
    ...(collation
      ? [
          factory.createPropertyAssignment('collation', collationParts(collation)),
          ...(carried ? [factory.createPropertyAssignment('settings', carried())] : []),
        ]
      : []),
  ]
  return entries.length ? [factory.createObjectLiteralExpression(entries)] : []
}

// Whether a value keeps a part of the settings it was read under, for its operations.
const carriesSettings = (codec: TypescriptCodec): boolean =>
  codec.kind === 'scalar' &&
  ['Json', 'Jsonb', 'Jsonpath', 'Tsvector', 'Tsquery', 'Xml', 'Aclitem'].includes(codec.name)

// A value decoded from its text, which a session with the settings wrote; without them, from text
// written in the styles the decoders read. A value that keeps a part of its settings takes it from
// those carried.
export const decodeExpression = (
  codec: TypescriptCodec,
  value: ts.Expression,
  settings?: () => ts.Expression,
  carried: (() => ts.Expression) | undefined = settings,
): ts.Expression => {
  if (codec.kind === 'array') return decodeArrayExpression(codec, value, settings, carried)
  const style = settings && codecStyle(codec)
  return factory.createCallExpression(
    factory.createIdentifier(codecName(codec, 'decode')),
    undefined,
    [
      style
        ? factory.createCallExpression(factory.createIdentifier(style), undefined, [
            settings(),
            value,
          ])
        : value,
      ...codecArguments(codec, 'decode', settings, carried),
      ...(carried && carriesSettings(codec) ? [carried()] : []),
    ],
  )
}

// The printer of an element whose value has no text of its own.
const elementPrinter = (element: TypescriptCodec): string | undefined => {
  switch (element.kind) {
    case 'scalar':
      return element.name === 'Float'
        ? 'printFloat8'
        : element.name === 'Float4'
          ? 'printFloat4'
          : undefined
    case 'composite':
      return 'printComposite'
    case 'enum':
    case 'external':
    case 'range':
    case 'multirange':
    case 'array':
      return undefined
  }
}

// How the array's elements are read where it is not as the text of a type no setting changes.
const arrayReading = (
  codec: Extract<TypescriptCodec, { kind: 'array' }>,
  settings: (() => ts.Expression) | undefined,
): ts.Expression[] => {
  const { element } = codec
  const print = elementPrinter(element)
  const entries: ts.PropertyAssignment[] = [
    ...(codec.delimiter === ','
      ? []
      : [
          factory.createPropertyAssignment(
            'delimiter',
            factory.createStringLiteral(codec.delimiter),
          ),
        ]),
    ...(readsStyle(element) || holdsArray(element)
      ? [factory.createPropertyAssignment('session', factory.createTrue())]
      : []),
    ...((readsStyle(element) && settings) || holdsLabel(element)
      ? [factory.createPropertyAssignment('eager', factory.createTrue())]
      : []),
    ...(print ? [factory.createPropertyAssignment('print', factory.createIdentifier(print))] : []),
  ]
  return entries.length ? [factory.createObjectLiteralExpression(entries)] : []
}

const collationParts = (collation: ColumnCollation): ts.Expression => {
  const { name, deterministic, order } =
    typeof collation === 'string'
      ? { name: collation, deterministic: true, order: undefined }
      : collation
  const boolean = (value: boolean) => (value ? factory.createTrue() : factory.createFalse())
  return factory.createObjectLiteralExpression([
    factory.createPropertyAssignment('name', factory.createStringLiteral(name)),
    factory.createPropertyAssignment('isDefault', boolean(collation === 'default')),
    factory.createPropertyAssignment('deterministic', boolean(deterministic)),
    ...(order === undefined
      ? []
      : [factory.createPropertyAssignment('order', factory.createStringLiteral(order))]),
  ])
}

// An array keeps the server's text, whose elements are read when one is asked for. One of text
// carries its elements' encoding and collation.
const decodeArrayExpression = (
  codec: Extract<TypescriptCodec, { kind: 'array' }>,
  value: ts.Expression,
  settings: (() => ts.Expression) | undefined,
  carried: (() => ts.Expression) | undefined,
): ts.Expression => {
  const shape = [dimensionCounts(codec.dimensions), factory.createStringLiteral(codec.setting)]
  const type = factory.createStringLiteral(codec.type)
  return codec.text
    ? factory.createCallExpression(factory.createIdentifier('decodeTextArray'), undefined, [
        value,
        type,
        ...shape,
        ...(carried ? [carried()] : codec.collation ? [factory.createIdentifier('undefined')] : []),
        ...(codec.collation ? [collationParts(codec.collation)] : []),
      ])
    : factory.createCallExpression(factory.createIdentifier('decodeArray'), undefined, [
        value,
        type,
        codecFunction(codec.element, 'decode', settings, carried),
        ...shape,
        ...arrayReading(codec, settings),
      ])
}

// Whether a codec's encoder may refuse a value its type allows.
export const encodeRefuses = (codec: TypescriptCodec): boolean =>
  typescriptRuntimeHelperRefuses(codecName(codec, 'encode'))

// A value's text for a session with the settings; without them, in the styles the evaluator reads.
export const encodeExpression = (
  codec: TypescriptCodec,
  value: ts.Expression,
  name: ts.Expression,
  settings?: () => ts.Expression,
): ts.Expression =>
  factory.createCallExpression(factory.createIdentifier(codecName(codec, 'encode')), undefined, [
    value,
    ...codecArguments(codec, 'encode', settings),
    name,
    ...(settings && (codec.kind === 'array' || writesStyle(codec)) ? [settings()] : []),
  ])

const validatorStatements = (
  validators: readonly RenderedValidator[],
  queryName: string,
  validationError: ts.Expression,
): ts.Statement[] =>
  validators.map((validator) =>
    validator.checks
      ? boundSchemaStatement(validator, queryName, validator.checks)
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

// The schema of a json or jsonb column is checked when its value's document is asked for.
const boundSchemaStatement = (
  validator: RenderedValidator,
  queryName: string,
  checks: ts.Expression,
): ts.Statement =>
  factory.createExpressionStatement(
    factory.createCallExpression(factory.createIdentifier('bindJsonSchema'), undefined, [
      factory.createStringLiteral(queryName),
      factory.createStringLiteral(validator.column),
      factory.createElementAccessExpression(
        factory.createIdentifier('row'),
        factory.createStringLiteral(validator.column),
      ),
      checks,
    ]),
  )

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
  const isNull = (member: ts.TypeNode) =>
    ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword
  // A typed NULL is NULL too.
  const members = type.types.filter(
    (member) =>
      !isNull(member) &&
      !(
        ts.isTypeReferenceNode(member) &&
        ts.isQualifiedName(member.typeName) &&
        member.typeName.right.text === 'Typed' &&
        member.typeArguments?.length === 2 &&
        isNull(member.typeArguments[1]!)
      ),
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
