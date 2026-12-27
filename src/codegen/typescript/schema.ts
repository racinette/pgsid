import { join, resolve } from 'node:path'
import ts from 'typescript'
import type {
  CatalogSnapshot,
  ColumnInfo,
  DomainInfo,
  TableInfo,
  ViewInfo,
} from '../../catalog/types.js'
import type { Config, JsonSchemaDocument, TypeImport } from '../../config/schema.js'
import { interpretValueLineage } from '../../query/value-lineage.js'
import { unreadCasesCode, unreadCasesMessages } from '../shared/unread-cases.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import type { SchemaRelationAnalyses } from '../../schema-analysis.js'
import { renderTypescriptEvaluations, type TypescriptEvaluationsConsumer } from './evaluator.js'
import { checkRustParses } from '../shared/check-rust-transpile.js'
import {
  typescriptCheckResultTypeStatements,
  renderTypescriptSchemaCheckArtifacts,
} from './sql/catalog-checks.js'
import { withTypescriptValueTypes } from './sql/codecs.js'
import { enumDeclaration } from './enum-types.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import {
  exportModifier,
  factory,
  importDeclarations,
  intersectionType,
  nullableType,
  printFile,
  propertyName,
  unionType,
} from './ast.js'
import type { OutputCheckCases } from '../../query/check-cases.js'
import { checkCaseRefinements, checkLiteralType, intersectableGroups } from './check-case-types.js'
import { typescriptJsonSchemaBindings } from './json-schema-bindings.js'
import { renderTypescriptColumns } from './columns.js'
import { domainSet, tableSets } from '../shared/literal-sets.js'
import {
  columnParserNames,
  declaredElementTypes,
  elementTypeNames,
  renderTypescriptElementTypes,
  rowTypesName,
} from './element-types.js'
import {
  uncheckedDomainMessages,
  unlistedDomainChecks,
  type RenderedDomainChecks,
} from '../shared/domain-constructors.js'
import { domainChain } from '../shared/type-operators.js'
import {
  printedTypeName,
  uncheckedRangeMessage,
  uncheckedRangeTypes,
} from '../shared/range-support.js'
import { typescriptColumnNullability } from './columns.js'
import { renderTypescriptZodSchemas } from './zod.js'
import { shareSchemaCheckHelpers } from './schema-check-helpers.js'
import {
  resolveTypescriptColumnType,
  resolveTypescriptDomainBase,
  textSet,
  typeName,
  type ResolvedTypescriptType,
} from './type-mapping.js'
import {
  createTypescriptJsonSchemaGraphs,
  renderTypescriptJsonSchemaArtifacts,
} from './jsonschemas.js'
import { importedTypescriptType, type TypescriptTypeContext } from './type-mapping.js'
import { typescriptModuleSpecifier, typescriptNativeModule } from './paths.js'
import { typescriptEvaluationsModule } from './runtime-package.js'
import { resolveTypescriptValueType } from './value-type.js'

export interface TypescriptSchemaArtifact {
  path: string
  content: string
}

export interface TypescriptSchemaDiagnostic {
  code:
    | 'generated-name-collision'
    | 'invalid-type-mapping'
    | 'check-before-trigger'
    | typeof unreadCasesCode
    | 'unchecked-range-type'
    | 'unchecked-domain'
  severity: 'error' | 'warning' | 'info'
  message: string
}

// What the schemas' modules call of the project's evaluations, and what those are translated from.
export interface TypescriptSchemaEvaluatorUse {
  parts: readonly CheckRustParts[]
  consumers: readonly TypescriptEvaluationsConsumer[]
}

export interface TypescriptSchemaArtifacts {
  artifacts: readonly TypescriptSchemaArtifact[]
  diagnostics: readonly TypescriptSchemaDiagnostic[]
  evaluatorUse?: TypescriptSchemaEvaluatorUse
}

export interface RenderTypescriptSchemaArtifactsOptions {
  relations?: SchemaRelationAnalyses
  jsonSchemasDirectory?: string
  emitJsonSchemaTypes?: boolean
  // Leave the module of the schemas' evaluations out and return what it needs, so the target can
  // write one module for the schema, query and expression outputs.
  deferEvaluator?: boolean
}

// A schema's checks module: its tables' and domains' validations and evaluations.
export function renderTypescriptSchemaChecks(
  schema: string,
  catalog: CatalogSnapshot,
  config: Config,
  // Where the module finds the evaluations its checks call.
  rustModuleSpecifier = './checks-rust/checks.js',
  // The module declaring the CHECK result types for every schema; by default the module declares
  // them itself.
  resultTypesModuleSpecifier?: string,
): ReturnType<typeof renderTypescriptSchemaCheckArtifacts> {
  return renderTypescriptSchemaCheckArtifacts(
    catalog.tables.filter((item) => item.schema === schema && item.relkind !== 'S'),
    catalog.domains,
    catalog.domains.filter((item) => item.schema === schema).sort(byName),
    {
      typedInputs: true,
      deferRust: true,
      rustModuleSpecifier,
      ...(resultTypesModuleSpecifier ? { resultTypesModuleSpecifier } : {}),
      enums: catalog.enums,
      rangeTypes: catalog.rangeTypes,
      compositeTypeGraph: catalog.compositeTypeGraph,
      functions: catalog.functions,
      catalogTables: catalog.tables,
      columnMappings: config.sql.codegen?.typescript?.mappings.column,
      moduleSchema: schema,
      domainTypesModules: new Map(
        catalog.domains.map((domain) => [
          domain.schema,
          `../${schemaDirectory(domain.schema)}/domains.js`,
        ]),
      ),
    },
  )
}

export function renderTypescriptSchemaArtifacts(
  catalog: CatalogSnapshot,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  outDir: string,
  options: RenderTypescriptSchemaArtifactsOptions = {},
): TypescriptSchemaArtifacts {
  const target = config.sql.codegen?.typescript
  if (!target?.schema) return { artifacts: [], diagnostics: [] }
  const diagnostics: TypescriptSchemaDiagnostic[] = []
  for (const table of catalog.tables.filter((item) => item.relkind !== 'S')) {
    const message = checkTriggerWarning(table)
    if (message) diagnostics.push({ code: 'check-before-trigger', severity: 'warning', message })
  }
  for (const message of unreadCasesMessages(options.relations ?? {}))
    diagnostics.push({ code: unreadCasesCode, severity: 'warning', message })
  for (const range of uncheckedRangeTypes(catalog))
    diagnostics.push({
      code: 'unchecked-range-type',
      severity: 'info',
      message: uncheckedRangeMessage(range),
    })
  const helpers = join(outDir, 'helpers.ts')
  const artifacts: TypescriptSchemaArtifact[] = [
    { path: helpers, content: printFile(helperDeclarations()) },
  ]
  const jsonSchemasDirectory = options.jsonSchemasDirectory ?? join(outDir, 'jsonschemas')
  let context: TypescriptTypeContext
  try {
    context = {
      jsonSchemaReference: (name) =>
        importedTypescriptType(
          typescriptModuleSpecifier(
            join(outDir, 'public', 'tables.ts'),
            join(jsonSchemasDirectory, 'index.ts'),
          ),
          name,
        ),
      jsonSchemaTypes: createTypescriptJsonSchemaGraphs(config, schemas),
    }
    if (options.emitJsonSchemaTypes !== false)
      artifacts.push(...renderTypescriptJsonSchemaArtifacts(config, schemas, jsonSchemasDirectory))
  } catch (error) {
    if (!(error instanceof InvalidTypeMappingError)) throw error
    return {
      artifacts: [],
      diagnostics: [{ code: 'invalid-type-mapping', severity: 'error', message: error.message }],
    }
  }
  const elementTypes = declaredElementTypes(catalog)
  const elementNames = elementTypeNames(
    elementTypes,
    new Map(
      catalog.domains.flatMap((domain) => {
        const set = domainSet(domain, catalog)
        return set ? [[printedTypeName(domain), set] as const] : []
      }),
    ),
  )
  const schemaNames = new Set([
    ...elementTypes.map((item) => item.schema),
    ...catalog.tables.filter((item) => item.relkind !== 'S').map((item) => item.schema),
    ...catalog.views.map((item) => item.schema),
    ...catalog.materializedViews.map((item) => item.schema),
    ...catalog.enums.map((item) => item.schema),
    ...catalog.domains.map((item) => item.schema),
  ])
  if (context.jsonSchemaTypes?.size)
    for (const schema of [...schemaNames].sort(compareText))
      if (resolve(outDir, schemaDirectory(schema)) === resolve(jsonSchemasDirectory))
        return {
          artifacts: [],
          diagnostics: [
            ...diagnostics,
            {
              code: 'generated-name-collision',
              severity: 'error',
              message: `Database schema ${JSON.stringify(schema)} and the JSON Schema types both generate ${jsonSchemasDirectory}; set sql.codegen.typescript.jsonSchemas.types`,
            },
          ],
        }
  // The directory every schema shares, with the evaluator their checks call.
  const support = join(outDir, 'pgsid')
  if (context.jsonSchemaTypes?.size && resolve(support) === resolve(jsonSchemasDirectory))
    return {
      artifacts: [],
      diagnostics: [
        ...diagnostics,
        {
          code: 'generated-name-collision',
          severity: 'error',
          message: `The schema output's support directory and the JSON Schema types both generate ${jsonSchemasDirectory}; set sql.codegen.typescript.jsonSchemas.types`,
        },
      ],
    }
  const evaluatorEntry = typescriptEvaluationsModule(support)
  // The CHECK result types, which every schema's checks name and re-export, and the helpers their
  // checks share.
  const resultTypesModule = join(support, 'check-runtime.ts')
  const checkModules: { path: string; content: string }[] = []
  const checkParts: CheckRustParts[] = []
  const checksModuleOf = (schema: string): string =>
    join(outDir, schemaDirectory(schema), 'checks.ts')
  const schemaChecks = new Map<string, ReturnType<typeof renderTypescriptSchemaChecks>>()
  const checksOf = (schema: string): ReturnType<typeof renderTypescriptSchemaChecks> => {
    const checks =
      schemaChecks.get(schema) ??
      renderTypescriptSchemaChecks(
        schema,
        catalog,
        config,
        typescriptModuleSpecifier(checksModuleOf(schema), evaluatorEntry),
        typescriptModuleSpecifier(checksModuleOf(schema), resultTypesModule),
      )
    schemaChecks.set(schema, checks)
    return checks
  }
  // What each domain's checks are, as the module of its schema evaluates them.
  const renderedChecks = new Map<DomainInfo, RenderedDomainChecks>()
  const domainChecks = (domain: DomainInfo): RenderedDomainChecks => {
    const own = (checksOf(domain.schema).evaluated ?? []).find(
      (item) =>
        item.kind === 'domain' && item.schema === domain.schema && item.name === domain.name,
    )
    const checks = renderedChecks.get(domain) ??
      own ?? {
        translated: 0,
        untranslated: unlistedDomainChecks(domainChain(domain, catalog)),
        settings: [],
      }
    renderedChecks.set(domain, checks)
    return checks
  }
  // The module of a type another module of the schema names.
  const nativeModuleOf =
    (schema: string): NonNullable<TypescriptTypeContext['nativeModuleSpecifier']> =>
    (sourceSchema, kind) =>
      `${sourceSchema === schema ? '.' : `../${schemaDirectory(sourceSchema)}`}/${typescriptNativeModule(kind)}.js`
  for (const schema of [...schemaNames].sort(compareText)) {
    try {
      const tables = catalog.tables.filter((item) => item.schema === schema && item.relkind !== 'S')
      const views = [...catalog.views, ...catalog.materializedViews].filter(
        (item) => item.schema === schema,
      )
      const enums = catalog.enums.filter((item) => item.schema === schema)
      const domains = catalog.domains.filter((item) => item.schema === schema)
      assertUniqueNames([...tables, ...views], schema, 'relation')
      assertUniqueNames(enums, schema, 'enum')
      assertUniqueNames(domains, schema, 'domain')

      const tableFile = renderRelations(
        schema,
        tables,
        views,
        catalog,
        config,
        schemas,
        options.relations ?? {},
        {
          ...context,
          nativeModuleSpecifier: nativeModuleOf(schema),
        },
        (message) => diagnostics.push({ code: unreadCasesCode, severity: 'warning', message }),
      )
      const enumFile = printFile(
        enums.sort(byName).flatMap((item) => enumDeclaration(item, typeName(item.name))),
      )
      const domainImports: TypeImport[] = []
      const domainReferences = new Map<string, Set<string>>()
      const domainDeclarations = domains.sort(byName).flatMap((item): ts.Statement[] => {
        const listed = textSet(item, catalog)
        if (listed) return enumDeclaration(listed, typeName(item.name))
        const resolved = resolveTypescriptDomainBase(item, catalog, config, {
          nativeModuleSpecifier: nativeModuleOf(schema),
        })
        collectTypeDependencies(schema, [resolved], domainImports, domainReferences, 'domain')
        return [
          factory.createTypeAliasDeclaration(
            [exportModifier],
            typeName(item.name),
            undefined,
            resolved.type,
          ),
        ]
      })
      const domainFile = printFile([
        ...referenceImports(domainReferences),
        ...importDeclarations(domainImports),
        ...domainDeclarations,
      ])
      const checksModule = checksModuleOf(schema)
      const checks = checksOf(schema)
      for (const domain of domains)
        for (const message of uncheckedDomainMessages(
          domain,
          catalog,
          domainChecks(domain).untranslated,
          domainSet(domain, catalog) !== null,
        ))
          diagnostics.push({ code: 'unchecked-domain', severity: 'info', message })
      if (checks.checks) checkModules.push({ path: checksModule, content: checks.checks })
      if (checks.rustParts) checkParts.push(checks.rustParts)
      const zodFile = config.sql.codegen?.typescript?.schema?.zod
        ? renderTypescriptZodSchemas({
            schema,
            tables,
            catalog,
            config,
            relations: options.relations ?? {},
            evaluated: checks.evaluated ?? [],
          })
        : ''
      // A relation's name is the only one its row type has in its module.
      const ownElementTypes = elementTypes.filter(
        ({ schema: owner, type }) =>
          owner === schema && !(type.kind === 'composite' && type.composite.row),
      )
      assertUniqueNames(ownElementTypes, schema, 'type')
      const native: TypescriptTypeContext = {
        nativeModuleSpecifier: nativeModuleOf(schema),
      }
      const columnValues = [...tables].sort(byName).flatMap((table) => {
        const sets = tableSets(
          table,
          options.relations?.[`${schema}.${table.name}`]?.outputCases,
          catalog,
        )
        return [...table.columns].sort(byName).flatMap((column) => {
          const set = sets.get(column.name)
          return set
            ? [
                {
                  table: table.name,
                  column: column.name,
                  type: column.typeName,
                  set,
                  value: checkLiteralType(
                    resolveTypescriptColumnType(
                      schema,
                      table.name,
                      column,
                      catalog,
                      config,
                      schemas,
                      native,
                    ),
                    { kind: set.kind, values: set.members.map((member) => member.value) },
                  ),
                },
              ]
            : []
        })
      })
      const parserNames = columnParserNames(
        columnValues,
        ownElementTypes.map((item) => elementNames.get(item)!),
      )
      const elementTypesModule = (rows: boolean): string =>
        withTypescriptValueTypes(
          renderTypescriptElementTypes(
            schema,
            rows,
            elementTypes,
            catalog,
            config,
            native,
            elementNames,
            (other, otherRows) => nativeModuleOf(schema)(other, otherRows ? 'row' : 'composite'),
            domainChecks,
            rows
              ? []
              : columnValues.map((values, index) => ({ ...values, parse: parserNames[index]! })),
          ),
        )
      const rowTypesFile = elementTypesModule(true)
      const files: [string, string][] = [
        ['tables.ts', withTypescriptValueTypes(tableFile)],
        ['enums.ts', enumFile],
        ['domains.ts', withTypescriptValueTypes(domainFile)],
        [
          'columns.ts',
          renderTypescriptColumns(
            [...[...tables].sort(byName), ...[...views].sort(byName)],
            catalog,
          ),
        ],
        ['types.ts', elementTypesModule(false)],
        ['checks.ts', checks.checks],
        ['zod.ts', withTypescriptValueTypes(zodFile)],
      ]
      const exported = files.filter(([, content]) => content.length > 0)
      const reexported = assertTypescriptSchemaNames(
        schema,
        exported,
        [
          ...tables.map((item) => ({ source: `table ${schema}.${item.name}`, item })),
          ...views.map((item) => ({ source: `view ${schema}.${item.name}`, item })),
          ...enums.map((item) => ({ source: `enum ${schema}.${item.name}`, item })),
          ...domains.map((item) => ({ source: `domain ${schema}.${item.name}`, item })),
        ].map(({ source, item }) => ({ source, generated: typeName(item.name) })),
        [
          ...ownElementTypes.flatMap((item) =>
            Object.values(elementNames.get(item)!).map((generated) => ({
              source: `type ${schema}.${item.name}`,
              generated,
            })),
          ),
          ...columnValues.map(({ table, column }, index) => ({
            source: `column ${schema}.${table}.${column}`,
            generated: parserNames[index]!,
          })),
        ],
        checks.generated ?? [],
      )
      if (rowTypesFile)
        artifacts.push({
          path: join(outDir, schemaDirectory(schema), 'row-types.ts'),
          content: rowTypesFile,
        })
      for (const [name, content] of exported) {
        artifacts.push({ path: join(outDir, schemaDirectory(schema), name), content })
      }
      artifacts.push({
        path: join(outDir, schemaDirectory(schema), 'index.ts'),
        content: printFile([
          ...exported.map(([name]) =>
            factory.createExportDeclaration(
              undefined,
              !valueFiles.has(name),
              undefined,
              factory.createStringLiteral(`./${name.replace(/(?:\.d)?\.ts$/u, '.js')}`),
            ),
          ),
          ...(rowTypesFile
            ? [
                factory.createExportDeclaration(
                  undefined,
                  false,
                  factory.createNamespaceExport(factory.createIdentifier(rowTypesName)),
                  factory.createStringLiteral('./row-types.js'),
                ),
              ]
            : []),
          // A name two modules export is the one's that the schema's index names; the other stays
          // its own module's.
          ...reexported.map(([file, names]) =>
            factory.createExportDeclaration(
              undefined,
              !valueFiles.has(file),
              factory.createNamedExports(
                names.map((name) => factory.createExportSpecifier(false, undefined, name)),
              ),
              factory.createStringLiteral(`./${file.replace(/(?:\.d)?\.ts$/u, '.js')}`),
            ),
          ),
        ]),
      })
    } catch (error) {
      if (!(
        error instanceof GeneratedNameCollisionError || error instanceof InvalidTypeMappingError
      ))
        throw error
      diagnostics.push({
        code:
          error instanceof GeneratedNameCollisionError
            ? 'generated-name-collision'
            : 'invalid-type-mapping',
        severity: 'error',
        message: error.message,
      })
    }
  }
  // The helpers every schema's checks declare alike go into one module beside the result types,
  // which each schema's checks call through it; the evaluations keep what they all call.
  const evaluated: TypescriptEvaluationsConsumer[] = []
  if (checkModules.length) {
    const sharing = shareSchemaCheckHelpers(
      checkModules,
      resultTypesModule,
      typescriptCheckResultTypeStatements(),
    )
    const contents = new Map(sharing.modules.map((module) => [module.path, module.content]))
    for (const [index, artifact] of artifacts.entries())
      if (contents.has(artifact.path))
        artifacts[index] = { path: artifact.path, content: contents.get(artifact.path)! }
    artifacts.push({ path: resultTypesModule, content: sharing.shared })
    evaluated.push(
      ...sharing.modules.map((module) => ({
        source: module.content,
        specifier: typescriptModuleSpecifier(module.path, evaluatorEntry),
      })),
      {
        source: sharing.shared,
        specifier: typescriptModuleSpecifier(resultTypesModule, evaluatorEntry),
      },
    )
  }
  const evaluatorUse: TypescriptSchemaEvaluatorUse | undefined = options.deferEvaluator
    ? { parts: checkParts, consumers: evaluated }
    : undefined
  if (!options.deferEvaluator && checkParts.length)
    artifacts.push({
      path: evaluatorEntry,
      content: renderTypescriptEvaluations(checkParts, evaluated, checkRustParses(catalog)),
    })
  // A schema's directory may be the support directory, whose files no schema's may take.
  const paths = new Set<string>()
  for (const { path } of artifacts) {
    if (paths.has(path))
      diagnostics.push({
        code: 'generated-name-collision',
        severity: 'error',
        message: `Two generated files take ${path}; a schema's directory holds a file of the support directory ${support}`,
      })
    paths.add(path)
  }
  return diagnostics.some((item) => item.severity === 'error')
    ? { artifacts: [], diagnostics }
    : { artifacts, diagnostics, ...(evaluatorUse ? { evaluatorUse } : {}) }
}

const renderRelations = (
  schema: string,
  tables: readonly TableInfo[],
  views: readonly ViewInfo[],
  catalog: CatalogSnapshot,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  analyses: SchemaRelationAnalyses,
  context: TypescriptTypeContext,
  report: (message: string) => void,
): string => {
  const imports: TypeImport[] = []
  const references = new Map<string, Set<string>>()
  const declarations: ts.Statement[] = []
  for (const relation of [...tables].sort(byName)) {
    const type = { name: `${schema}.${relation.name}`, report }
    const columns = relation.columns.map((column) => ({
      column,
      resolved: resolveTypescriptColumnType(
        schema,
        relation.name,
        column,
        catalog,
        config,
        schemas,
        context,
      ),
      alwaysNull: false,
      ...typescriptColumnNullability(column, catalog),
    }))
    collectTypeDependencies(
      schema,
      columns.map((item) => item.resolved),
      imports,
      references,
    )
    const held = (hold: 'read' | 'written' | 'writtenTree' | 'domain') =>
      columns.map((item) => ({ ...item, notNull: item[hold] }))
    const analysis = analyses[`${schema}.${relation.name}`]
    // An UPDATE through a table with inheritance children may change a row a child stores, which
    // meets only what every relation of the tree holds, and no CHECK where a foreign table of the
    // tree may store it.
    const inherited = relation.relkind !== 'p' && relation.hasDescendants
    // A row the server hands a foreign-data wrapper meets none of the relation's NOT NULL, only a
    // domain's, which holds as the value is coerced: an INSERT may hand it to one through a foreign
    // table or a partitioned table with a foreign partition, an UPDATE wherever a foreign table of
    // the tree may store the row.
    const foreignInsert =
      relation.relkind === 'f' || (relation.relkind === 'p' && relation.foreignInTree)
    declarations.push(
      factory.createTypeAliasDeclaration(
        [exportModifier],
        typeName(relation.name),
        undefined,
        factory.createTypeReferenceNode(helperType('TableTypes'), [
          rowType(type, held('read'), 'select', analysis?.outputCases),
          rowType(type, held(foreignInsert ? 'domain' : 'written'), 'insert', analysis?.writeCases),
          inherited
            ? rowType(
                type,
                held(relation.foreignInTree ? 'domain' : 'writtenTree'),
                'update',
                relation.foreignInTree ? undefined : analysis?.outputCases,
              )
            : rowType(
                type,
                held(relation.foreignInTree ? 'domain' : 'written'),
                'update',
                analysis?.writeCases,
              ),
        ]),
      ),
    )
  }
  const bindings = typescriptJsonSchemaBindings(config, schemas)
  for (const relation of [...views].sort(byName)) {
    const analysis = analyses[`${schema}.${relation.name}`]
    const columns = relation.columns.map((column, index) => {
      const mapped =
        config.sql.codegen?.typescript?.mappings.column[`${schema}.${relation.name}.${column.name}`]
      const catalogType = resolveTypescriptColumnType(
        schema,
        relation.name,
        column,
        catalog,
        config,
        schemas,
        context,
      )
      const analyzed = analysis?.columns[index]
      const inferred =
        mapped === undefined && analyzed?.value
          ? resolveTypescriptValueType(
              interpretValueLineage(analyzed.value),
              config,
              bindings,
              catalog,
              context,
            )
          : null
      return {
        column,
        resolved: inferred ?? catalogType,
        notNull: analyzed?.notNull ?? column.notNull,
        alwaysNull: analyzed?.alwaysNull ?? false,
        hasDefault: column.hasDefault,
      }
    })
    collectTypeDependencies(
      schema,
      columns.map((item) => item.resolved),
      imports,
      references,
    )
    declarations.push(
      factory.createTypeAliasDeclaration(
        [exportModifier],
        typeName(relation.name),
        undefined,
        factory.createTypeReferenceNode(helperType('TableTypes'), [
          viewRowType(
            { name: `${schema}.${relation.name}`, report },
            columns,
            analysis?.outputPresenceGroups ?? [],
            analysis?.outputCases,
          ),
          factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
          factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
        ]),
      ),
    )
  }
  if (declarations.length === 0) return ''
  const generatedImports = [
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        true,
        undefined,
        factory.createNamespaceImport(factory.createIdentifier(helpersNamespace)),
      ),
      factory.createStringLiteral('../helpers.js'),
      undefined,
    ),
    ...referenceImports(references),
    ...importDeclarations(imports),
  ]
  return printFile([...generatedImports, ...declarations])
}

// The helpers module, imported whole under a name no table's, enum's or domain's type takes.
const helpersNamespace = 'helpers'
const helperType = (name: string): ts.EntityName =>
  factory.createQualifiedName(factory.createIdentifier(helpersNamespace), name)

interface NamedType {
  name: string
  /** Told what the type leaves out. */
  report: (message: string) => void
}

const rowType = (
  type: NamedType,
  columns: readonly {
    column: ColumnInfo
    resolved: ResolvedTypescriptType
    notNull: boolean
    alwaysNull: boolean
    hasDefault: boolean
  }[],
  operation: 'select' | 'insert' | 'update',
  // What CHECKs say about the rows read, or the rows a write stores.
  cases?: OutputCheckCases,
  // The combinations of the unions the type is intersected with besides.
  others = 1,
): ts.TypeNode => {
  const members: ts.TypeElement[] = []
  const excluded = columns.map(
    ({ column }) =>
      operation !== 'select' && (column.generated !== 'none' || column.identity === 'always'),
  )
  const defaulted = columns.map(
    ({ column, hasDefault }) => hasDefault || column.identity === 'byDefault',
  )
  const types = columns.map(({ resolved }, index) =>
    checkLiteralType(resolved, cases?.literals[index]),
  )
  columns.forEach(({ column, resolved, notNull, alwaysNull }, index) => {
    if (excluded[index]) return
    const optional =
      operation === 'update' || (operation === 'insert' && (defaulted[index] || !notNull))
    members.push(
      factory.createPropertySignature(
        undefined,
        propertyName(column.name),
        optional ? factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
        selectedColumnType({ resolved: { ...resolved, type: types[index]! }, notNull, alwaysNull }),
      ),
    )
  })
  const flat = factory.createTypeLiteralNode(members)
  // An update writes some columns only, so the rest come from the stored row.
  if (!cases || operation === 'update') return flat
  const groups = intersectableGroups(
    `the ${operation} type of ${type.name}`,
    columns.map(({ column }) => column.name),
    cases.groups.filter((group) => group.columns.every((index) => !excluded[index])),
    others,
    type.report,
  )
  return intersectionType([
    flat,
    ...checkCaseRefinements(
      columns.map(({ column }) => column.name),
      types.map((type, index) => ({ ...columns[index]!.resolved, type })),
      groups,
      // A column left out of an insert takes its default, or NULL without one.
      (index, item) =>
        operation === 'insert' && (defaulted[index]! || (item.null && !columns[index]!.notNull)),
    ),
  ])
}

const viewRowType = (
  type: NamedType,
  columns: readonly {
    column: ColumnInfo
    resolved: ResolvedTypescriptType
    notNull: boolean
    alwaysNull: boolean
    hasDefault: boolean
  }[],
  groups: readonly { columns: number[]; discriminants: number[] }[],
  cases?: OutputCheckCases,
): ts.TypeNode => {
  const flat = rowType(type, columns, 'select', cases, 2 ** groups.length)
  const refinements = groups.map((group) => {
    const present = factory.createTypeLiteralNode(
      group.columns.map((index) => {
        const column = columns[index]!
        const type = selectedColumnType(column)
        return factory.createPropertySignature(
          undefined,
          propertyName(column.column.name),
          undefined,
          group.discriminants.includes(index) ? withoutNull(type) : type,
        )
      }),
    )
    const absent = factory.createTypeLiteralNode(
      group.columns.map((index) =>
        factory.createPropertySignature(
          undefined,
          propertyName(columns[index]!.column.name),
          undefined,
          factory.createLiteralTypeNode(factory.createNull()),
        ),
      ),
    )
    return unionType([present, absent])
  })
  return intersectionType([flat, ...refinements])
}

const selectedColumnType = (column: {
  resolved: ResolvedTypescriptType
  notNull: boolean
  alwaysNull: boolean
}): ts.TypeNode =>
  column.alwaysNull
    ? factory.createLiteralTypeNode(factory.createNull())
    : nullableType(column.resolved.type, column.notNull)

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

const collectTypeDependencies = (
  currentSchema: string,
  types: readonly ResolvedTypescriptType[],
  imports: TypeImport[],
  references: Map<string, Set<string>>,
  localKind?: 'domain' | 'enum',
): void => {
  for (const resolved of types) {
    imports.push(...resolved.imports)
    if (!resolved.reference) continue
    if (resolved.reference.schema === currentSchema && resolved.reference.kind === localKind) {
      continue
    }
    const suffix = resolved.reference.kind === 'domain' ? 'domains' : 'enums'
    const module =
      resolved.reference.schema === currentSchema
        ? `./${suffix}.js`
        : `../${schemaDirectory(resolved.reference.schema)}/${suffix}.js`
    const names = references.get(module) ?? new Set<string>()
    names.add(typeName(resolved.reference.name))
    references.set(module, names)
  }
}

const referenceImports = (
  references: ReadonlyMap<string, ReadonlySet<string>>,
): ts.ImportDeclaration[] =>
  [...references]
    .sort(([left], [right]) => compareText(left, right))
    .map(([module, names]) =>
      factory.createImportDeclaration(
        undefined,
        factory.createImportClause(
          true,
          undefined,
          factory.createNamedImports(
            [...names]
              .sort(compareText)
              .map((name) =>
                factory.createImportSpecifier(false, undefined, factory.createIdentifier(name)),
              ),
          ),
        ),
        factory.createStringLiteral(module),
        undefined,
      ),
    )

const helperDeclarations = (): ts.Statement[] => {
  const parameters = ['Select', 'Insert', 'Update'].map((name) =>
    factory.createTypeParameterDeclaration(undefined, name),
  )
  const table = factory.createInterfaceDeclaration(
    [exportModifier],
    'TableTypes',
    parameters,
    undefined,
    ['select', 'insert', 'update'].map((name, index) =>
      factory.createPropertySignature(
        [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
        name,
        undefined,
        factory.createTypeReferenceNode(parameters[index]!.name),
      ),
    ),
  )
  const infer = (name: string, property: string): ts.TypeAliasDeclaration =>
    factory.createTypeAliasDeclaration(
      [exportModifier],
      name,
      [
        factory.createTypeParameterDeclaration(
          undefined,
          'Table',
          factory.createTypeReferenceNode('TableTypes', [
            factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
            factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
            factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
          ]),
        ),
      ],
      factory.createIndexedAccessTypeNode(
        factory.createTypeReferenceNode('Table'),
        factory.createLiteralTypeNode(factory.createStringLiteral(property)),
      ),
    )
  return [
    table,
    infer('InferSelect', 'select'),
    infer('InferInsert', 'insert'),
    infer('InferUpdate', 'update'),
  ]
}

// The modules of a schema that hold values, which its index exports beside the others' types.
const valueFiles = new Set(['columns.ts', 'types.ts', 'checks.ts', 'zod.ts'])

class GeneratedNameCollisionError extends Error {}

const assertUniqueNames = (
  values: readonly { name: string }[],
  schema: string,
  kind: string,
): void => {
  const names = new Map<string, string>()
  for (const value of values) {
    const generated = typeName(value.name)
    const previous = names.get(generated)
    if (previous) {
      throw new GeneratedNameCollisionError(
        `${kind} names ${JSON.stringify(previous)} and ${JSON.stringify(value.name)} in schema ${JSON.stringify(schema)} both generate ${generated}`,
      )
    }
    names.set(generated, value.name)
  }
}

// The names a module declares in its scope, and those it exports.
const typescriptModuleNames = (content: string): { declared: string[]; exported: Set<string> } => {
  const file = ts.createSourceFile('module.ts', content, ts.ScriptTarget.Latest, false)
  const declared: string[] = []
  const exported = new Set<string>()
  for (const statement of file.statements) {
    // A name re-exported from another module is exported here, and declares nothing.
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) exported.add(element.name.text)
      continue
    }
    const names = ts.isImportDeclaration(statement)
      ? [
          statement.importClause?.name,
          ...(statement.importClause?.namedBindings
            ? ts.isNamespaceImport(statement.importClause.namedBindings)
              ? [statement.importClause.namedBindings.name]
              : statement.importClause.namedBindings.elements.map((element) => element.name)
            : []),
        ]
      : ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((declaration) => declaration.name)
        : 'name' in statement
          ? [statement.name as ts.Node | undefined]
          : []
    const isExported =
      ts.canHaveModifiers(statement) &&
      (ts.getModifiers(statement) ?? []).some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      )
    for (const name of names)
      if (name && ts.isIdentifier(name)) {
        declared.push(name.text)
        if (isExported) exported.add(name.text)
      }
  }
  return { declared, exported }
}

// A schema's modules, each declaring every name once: a table's, enum's or domain's type is
// distinct from every other generated name in its module. Across the schema's index, a generated
// name two modules export is a collision too, with two exceptions: of a table's, enum's or domain's
// type and a CHECK runtime type of its name the index exports the former, and of a constant of a
// relation's columns and any other the latter. Returns those the index exports, by the module
// declaring them.
const assertTypescriptSchemaNames = (
  schema: string,
  files: readonly (readonly [string, string])[],
  objects: readonly { source: string; generated: string }[],
  elementTypes: readonly { source: string; generated: string }[],
  checks: readonly { source: string; generated: string }[],
): [string, string[]][] => {
  const objectSources = new Map(objects.map((item) => [item.generated, item.source]))
  const elementSources = new Map(elementTypes.map((item) => [item.generated, item.source]))
  const owned = new Map<string, string[]>()
  for (const { source, generated } of checks)
    owned.set(generated, [...(owned.get(generated) ?? []), source])
  const typeFiles = new Set(['tables.ts', 'enums.ts', 'domains.ts'])
  const sourceOf = (file: string, name: string): string =>
    (typeFiles.has(file) ? objectSources.get(name) : undefined) ??
    (file === 'types.ts' ? elementSources.get(name) : undefined) ??
    (file === 'checks.ts' ? owned.get(name)?.[0] : undefined) ??
    (file === 'checks.ts' ? 'the CHECK runtime' : `pgsid's ${file}`)
  const collision = (first: string, second: string, name: string, where: string) =>
    new GeneratedNameCollisionError(
      `${first} and ${second} both generate the TypeScript name ${name} in ${where} of schema ${JSON.stringify(schema)}`,
    )
  const modules = files.map(([file, content]) => ({ file, ...typescriptModuleNames(content) }))
  for (const { file, declared } of modules) {
    const seen = new Map<string, string>()
    for (const name of declared) {
      // A function's overloads are one runtime name.
      const previous = seen.get(name)
      if (previous !== undefined && previous !== sourceOf(file, name))
        throw collision(previous, sourceOf(file, name), name, file)
      seen.set(name, sourceOf(file, name))
    }
    for (const name of file === 'checks.ts' ? declared : [])
      if ((owned.get(name)?.length ?? 0) > 1)
        throw collision(owned.get(name)![0]!, owned.get(name)![1]!, name, file)
  }
  const exporters = new Map<string, string[]>()
  for (const { file, exported } of modules)
    for (const name of exported) exporters.set(name, [...(exporters.get(name) ?? []), file])
  const reexported = new Map<string, string[]>()
  for (const [name, all] of exporters) {
    const exporting = all.length > 1 ? all.filter((file) => file !== 'columns.ts') : all
    if (exporting.length < all.length && exporting.length === 1)
      reexported.set(exporting[0]!, [...(reexported.get(exporting[0]!) ?? []), name])
    if (exporting.length < 2) continue
    const own = exporting.filter(
      (file) =>
        (typeFiles.has(file) && objectSources.has(name)) ||
        (file === 'types.ts' && elementSources.has(name)),
    )
    const runtime = exporting.filter((file) => file === 'checks.ts' && !owned.has(name))
    if (own.length === 1 && own.length + runtime.length === exporting.length) {
      reexported.set(own[0]!, [...(reexported.get(own[0]!) ?? []), name])
      continue
    }
    throw collision(sourceOf(exporting[0]!, name), sourceOf(exporting[1]!, name), name, 'the index')
  }
  return [...reexported].map(([file, names]) => [file, names.sort(compareText)])
}

const byName = <T extends { name: string }>(left: T, right: T): number =>
  compareText(left.name, right.name)
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const schemaDirectory = (schema: string): string =>
  encodeURIComponent(schema).replaceAll('.', '%2E')
