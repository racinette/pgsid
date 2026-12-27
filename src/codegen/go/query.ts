import { goJsonSchemaBindings } from './json-schema-bindings.js'
import { goValidationContract, goValidationSchema } from './json-schema-validation.js'
import { planJsonSchemaInputs } from '../shared/json-schema-inputs.js'
import { checkParameterTypes, planCheckInputs } from '../shared/check-inputs.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { goExecutorDeclaration, goQuerySettings, type GoCheckInputPlan } from './executor.js'
import { goCheckColumnType, goCheckDomainType } from './sql/catalog-checks.js'
import { goParameterParts } from './parameter-parts.js'
import {
  goColumnSetType,
  goEncodedReached,
  goSetHolds,
  type GoTypeContext,
} from './type-mapping.js'
import { goListNames } from './domain-types.js'
import { goListDeclarations } from './schema.js'
import { goDomainSet } from './schema-names.js'
import { listedSet, outputSetOwner, parameterSetColumns } from '../shared/literal-sets.js'
import { printedTypeName } from '../shared/range-support.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import { domainChainTypeMod } from '../shared/check-type-modifiers.js'
import type { Config, GoTypeImport, JsonSchemaDocument } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  catalogBaseScalarType,
  catalogArrayType,
  catalogBoxType,
  catalogCircleType,
  catalogJsonType,
  catalogJsonbType,
  catalogVectorType,
  catalogLineType,
  catalogLsegType,
  catalogMultirangeType,
  catalogPathType,
  catalogPointType,
  catalogPolygonType,
  catalogRangeType,
  catalogTemporalType,
  catalogTsqueryType,
  catalogTsvectorType,
  catalogXmlType,
} from '../../sql-semantics/catalog-types.js'
import {
  oidAliasTypes,
  arrayLikeElementType,
  domainElementDefinition,
  isArrayLikeType,
} from '../../sql-semantics/expressions.js'
import { compositeFieldType, compositeProfile } from '../../sql-semantics/composite-profiles.js'
import { multirangeTypeProfile, rangeTypeProfile } from '../../sql-semantics/range-profiles.js'
import {
  planArrayDimensionInputs,
  resolveArrayDimensions,
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import {
  go,
  goSelectedNames,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoField,
} from './ast.js'
import { outputCollation } from '../shared/column-collations.js'
import { outputValues } from '../shared/output-types.js'
import { outputRelations, rowGroups } from '../shared/row-groups.js'
import { renderGoRowGroups } from './row-groups.js'
import { normalizeGoImports } from './imports.js'
import { goRuntimeModule } from './runtime-source.js'
import { goCheckReadingImportPath } from './nulls.js'
import { assertUniqueGoNames, GeneratedGoNameCollisionError, goName } from './names.js'
import { queryExternalTypes, type externalTypeCode } from '../shared/external-types.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import {
  addGoNullImport,
  goArrayColumn,
  nullableGoType,
  resolveGoPgType,
  resolveGoValueType,
  goExternalTypeReports,
  type ResolvedGoType,
} from './type-mapping.js'

export interface GoQueryArtifacts {
  types: string | null
  // The pgsid value package's types the file names.
  values: ReadonlySet<string>
  diagnostics: readonly {
    code:
      | 'duplicate-output-name'
      | 'generated-name-collision'
      | 'invalid-type-mapping'
      | 'output-type-shape'
      | 'parameter-type-shape'
      | 'json-schema-input-unsupported'
      | 'check-before-trigger'
      | typeof externalTypeCode
    severity: 'error' | 'warning' | 'info'
    queryId: string
    message: string
  }[]
}

export function renderGoQueryArtifacts(
  analyses: readonly QueryAnalysisItem[],
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  catalog: CatalogSnapshot | undefined,
  packageName: string,
  context?: GoTypeContext,
  options: {
    executor?: boolean
    helperImportPath?: string
    checkCatalog?: CatalogSnapshot
    // The type context the helper's CHECK inputs are declared in, where it is not the queries'.
    checkContext?: GoTypeContext
    // What CHECKs admit, for a parameter written to a column with a list of values.
    checkCases?: CheckCaseCatalog
  } = {},
): GoQueryArtifacts {
  if (options.executor && !options.helperImportPath)
    throw new Error('Go executors require a helper import path')
  const diagnostics: GoQueryArtifacts['diagnostics'][number][] = []
  const declarations: GoDeclaration[] = []
  const imports: GoTypeImport[] = []
  if (options.executor) imports.push({ path: options.helperImportPath!, as: 'pgsidpgx' })
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  try {
    assertUniqueGoNames(
      ordered.map((item) => ({ source: item.query.name, generated: goName(item.query.name) })),
      'query',
    )
  } catch (error) {
    if (!(error instanceof GeneratedGoNameCollisionError)) throw error
    diagnostics.push({
      code: 'generated-name-collision',
      severity: 'error',
      queryId: ordered[0]?.query.id ?? '<queries>',
      message: error.message,
    })
    return { types: null, values: new Set(), diagnostics }
  }

  for (const analysis of ordered) {
    try {
      renderQuery(
        analysis,
        config,
        schemas,
        catalog,
        declarations,
        imports,
        diagnostics,
        context,
        options.executor ?? false,
        options.helperImportPath,
        options.checkCatalog ?? catalog,
        'checkContext' in options ? options.checkContext : context,
        options.checkCases,
      )
    } catch (error) {
      if (!(
        error instanceof GeneratedGoNameCollisionError || error instanceof InvalidTypeMappingError
      ))
        throw error
      diagnostics.push({
        code:
          error instanceof GeneratedGoNameCollisionError
            ? 'generated-name-collision'
            : 'invalid-type-mapping',
        severity: 'error',
        queryId: analysis.query.id,
        message: error.message,
      })
    }
  }
  if (diagnostics.some((item) => item.severity === 'error'))
    return { types: null, values: new Set(), diagnostics }
  try {
    return {
      types: printGoFile({
        package: packageName,
        // The helper package, for what struct nulls scan through, where a query reads any.
        imports: normalizeGoImports([
          ...imports.filter(
            (item) => item.as !== 'pgsidpgx' || goSelectedNames(declarations, 'pgsidpgx').size > 0,
          ),
          // The runtime writes names in the server's messages.
          ...(!imports.some((item) => item.path === goRuntimeModule) &&
          goSelectedNames(declarations, 'pgsid').has('CheckMessageName')
            ? [{ path: goRuntimeModule }]
            : []),
        ]),
        declarations,
      }),
      values: goValueNames(declarations),
      diagnostics,
    }
  } catch (error) {
    if (!(error instanceof InvalidTypeMappingError)) throw error
    return {
      types: null,
      values: new Set(),
      diagnostics: [
        {
          code: 'invalid-type-mapping',
          severity: 'error',
          queryId: ordered[0]?.query.id ?? '<queries>',
          message: error.message,
        },
      ],
    }
  }
}

// The server's own small types, whose values the runtime package's types hold.
const systemTypes: ReadonlySet<string> = new Set([
  'pg_catalog."char"',
  'pg_catalog.pg_lsn',
  'pg_catalog.tid',
  'pg_catalog.pg_snapshot',
  'pg_catalog.txid_snapshot',
  'pg_catalog.refcursor',
  'pg_catalog.int2vector',
  'pg_catalog.oidvector',
  'pg_catalog.jsonpath',
  'pg_catalog.aclitem',
  ...oidAliasTypes,
])

const renderQuery = (
  analysis: QueryAnalysisItem,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  catalog: CatalogSnapshot | undefined,
  declarations: GoDeclaration[],
  imports: GoTypeImport[],
  diagnostics: GoQueryArtifacts['diagnostics'][number][],
  context: GoTypeContext | undefined,
  executor: boolean,
  helperImportPath: string | undefined,
  checkCatalog: CatalogSnapshot | undefined,
  checkContext: GoTypeContext | undefined,
  checkCases: CheckCaseCatalog | undefined,
): void => {
  const queryName = goName(analysis.query.name)
  diagnostics.push(...goExternalTypeReports(queryExternalTypes(analysis, checkCatalog), config))
  declarations.push(go.const(`${queryName}SQL`, go.string(analysis.query.definition.sql)))

  const parameterTypes = positionalTypes(
    analysis,
    analysis.description?.parameterTypes,
    analysis.contract.params.length,
    'parameter-type-shape',
    diagnostics,
  )
  const named = new Map(
    analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
  )
  const bindings = goJsonSchemaBindings(config, schemas)
  const inputPlan = planJsonSchemaInputs(analysis.writeLineage ?? [], bindings, parameterTypes)
  // The columns' types are the catalog's whether or not a schema package declares them.
  const arrayInputs = planArrayDimensionInputs(
    analysis.writeLineage ?? [],
    config.sql.codegen?.go?.mappings.column ?? {},
    checkCatalog,
  )
  const checkInputs = executor
    ? planCheckInputs(
        analysis.query.definition.stmt,
        analysis.writeLineage ?? [],
        checkCatalog,
        checkParameterTypes(parameterTypes, analysis.description?.parameterTypeOids),
        // A column whose CHECK input reads the public value as the server reads what pgx sends of
        // it, and calls malformed only the value pgx refuses to send.
        (column) => {
          const domains = checkCatalog?.domains ?? []
          const enums = checkCatalog?.enums ?? []
          const rangeTypes = checkCatalog?.rangeTypes ?? []
          const compositeGraph = checkCatalog?.compositeTypeGraph
          const supportedScalars = new Set([
            'pg_catalog.int2',
            'pg_catalog.int4',
            'pg_catalog.int8',
            'pg_catalog.float8',
            'pg_catalog.bool',
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog."numeric"',
            'pg_catalog.bytea',
            'pg_catalog.uuid',
            'pg_catalog.inet',
            'pg_catalog.cidr',
            'pg_catalog.macaddr',
            'pg_catalog.macaddr8',
            'pg_catalog.money',
            'pg_catalog."bit"',
            'pg_catalog.varbit',
            'pg_catalog."interval"',
            'pg_catalog."time"',
            'pg_catalog.timetz',
            'pg_catalog.date',
            'pg_catalog."timestamp"',
            'pg_catalog.timestamptz',
            'pg_catalog.point',
            'pg_catalog.lseg',
            'pg_catalog.box',
            'pg_catalog.line',
            'pg_catalog.circle',
            'pg_catalog.path',
            'pg_catalog.polygon',
            'pg_catalog.tsvector',
            'pg_catalog.tsquery',
            'pg_catalog.xml',
            'pg_catalog."json"',
            'pg_catalog.jsonb',
            ...systemTypes,
          ])
          const typeSupported = (
            type: string,
            typeMod: number,
            seen: ReadonlySet<string>,
          ): boolean => {
            if (seen.has(type)) return false
            const next = new Set([...seen, type])
            const dom = domainElementDefinition(type)
            if (dom) {
              if (typeMod >= 0) return false
              const info = domains.find(
                (item) => item.schema === dom.schema && item.name === dom.name,
              )
              const chain: DomainInfo[] = []
              for (
                let layer = info;
                layer && !chain.includes(layer);
                layer = domains.find((item) => item.oid === layer!.baseTypeOid)
              )
                chain.push(layer)
              // The base type's input reads the value under the modifier the chain applies.
              const baseTypeMod = domainChainTypeMod(chain)
              if (!info || baseTypeMod === null) return false
              return typeSupported(dom.base, baseTypeMod, next)
            }
            if (isArrayLikeType(type)) {
              const element = arrayLikeElementType(type)
              return element !== null && typeSupported(element, typeMod, next)
            }
            const multirange = multirangeTypeProfile(type)
            if (multirange) return typeSupported(multirange.elementType, -1, next)
            const range = rangeTypeProfile(type)
            if (range) return typeSupported(range.elementType, -1, next)
            const composite = compositeProfile(type)
            if (composite) {
              const def = composite.graph.definitions.find(
                (item) => item.identity === composite.identity,
              )
              if (!def) return false
              return def.fields.every((field) => {
                const fieldType = compositeFieldType(composite, field.name)
                return fieldType !== null && typeSupported(fieldType, field.typeMod ?? -1, next)
              })
            }
            if (type.startsWith('enum:')) return true
            return supportedScalars.has(type)
          }
          if (
            catalogTemporalType(column.typeName, column.typeOid, domains) ||
            catalogPointType(column.typeName, column.typeOid, domains) ||
            catalogLsegType(column.typeName, column.typeOid, domains) ||
            catalogBoxType(column.typeName, column.typeOid, domains) ||
            catalogLineType(column.typeName, column.typeOid, domains) ||
            catalogCircleType(column.typeName, column.typeOid, domains) ||
            catalogPathType(column.typeName, column.typeOid, domains) ||
            catalogPolygonType(column.typeName, column.typeOid, domains) ||
            catalogTsvectorType(column.typeName, column.typeOid, domains) ||
            catalogTsqueryType(column.typeName, column.typeOid, domains) ||
            catalogXmlType(column.typeName, column.typeOid, domains) ||
            catalogJsonType(column.typeName, column.typeOid, domains) ||
            catalogJsonbType(column.typeName, column.typeOid, domains) ||
            catalogVectorType(column.typeName, column.typeOid, domains) ||
            systemTypes.has(catalogBaseScalarType(column.typeName, column.typeOid, domains) ?? '')
          )
            return 'public'
          const range = catalogRangeType(column.typeName, column.typeOid, domains, rangeTypes)
          if (range) return typeSupported(range, -1, new Set()) ? 'public' : undefined
          const multirange = catalogMultirangeType(
            column.typeName,
            column.typeOid,
            domains,
            rangeTypes,
          )
          if (multirange) return typeSupported(multirange, -1, new Set()) ? 'public' : undefined
          const array = catalogArrayType(
            column.typeName,
            column.typeOid,
            domains,
            enums,
            rangeTypes,
            undefined,
            compositeGraph,
          )
          if (array) {
            return typeSupported(array, column.typeMod ?? -1, new Set()) ? 'public' : undefined
          }
          return undefined
        },
      )
    : []
  for (const unsupported of inputPlan.unsupported)
    diagnostics.push({
      code: 'json-schema-input-unsupported',
      severity: 'warning',
      queryId: analysis.query.id,
      message: `Cannot infer JSON Schema inputs for ${unsupported.column} through this write transformation (parameters ${unsupported.parameters.map((number) => `$${number}`).join(', ')})`,
    })
  const definition = analysis.query.definition
  assertDeclaredDimensionTargets(
    definition,
    analysis.contract.params.length,
    analysis.description?.columns ?? analysis.contract.outputs.map((output) => output.name),
  )
  const writtenSets =
    catalog && checkCases && context?.columnSets
      ? parameterSetColumns(
          planCheckInputs(
            definition.stmt,
            analysis.writeLineage ?? [],
            catalog,
            checkParameterTypes(parameterTypes, analysis.description?.parameterTypeOids),
            () => 'public',
          ),
          checkCases,
          analysis.contract.params.length,
          context.columnSets.columns,
        )
      : []
  const parameterFields: GoField[] = analysis.contract.params.map((parameter, index) => {
    const declared = declaredDimensions(definition, { parameter: index + 1 }, parameterTypes[index])
    const destinations = declared
      ? []
      : (inputPlan.parameters.get(index + 1) ?? arrayInputs.get(index + 1) ?? [])
    const destinationTypes = destinations.map((destination) =>
      resolveGoValueType(destination, config, schemas, catalog, context)!,
    )
    const destinationType = destinationTypes[0]
    let resolved: ResolvedGoType = declared
      ? resolveGoPgType(
          parameterTypes[index]!,
          config,
          catalog,
          undefined,
          context,
          declared.dimensions,
        )
      : destinationType
        ? destinationTypes.every(
            (item) => JSON.stringify(item.type) === JSON.stringify(destinationType.type),
          )
          ? destinationType
          : { type: go.any(), imports: [] }
        : resolveGoPgType(parameterTypes[index] ?? 'unknown', config, catalog, undefined, context)
    if (arrayInputs.has(index + 1) && destinations.length > 1) {
      const constraints = destinations.map(
        (destination) =>
          resolveArrayDimensions(destination, config.sql.codegen?.go?.mappings.column ?? {})!
            .dimensions,
      )
      const depths = constraints.map((dimensions) =>
        typeof dimensions === 'number' ? [dimensions] : dimensions,
      )
      const common = [...depths[0]!]
        .filter((depth) => depths.every((allowed) => allowed.includes(depth)))
        .sort((a, b) => a - b)
      if (!common.length)
        throw new InvalidTypeMappingError(
          `Conflicting array dimension mappings for parameter $${index + 1}`,
        )
      resolved = resolveGoPgType(
        parameterTypes[index] ?? 'unknown',
        config,
        catalog,
        undefined,
        context,
        common.length > 1 ? common : common[0]!,
      )
    }
    // One written to a column of a list has the column's type.
    resolved = goColumnSetType(writtenSets[index] ?? undefined, resolved, context)
    imports.push(...resolved.imports)
    addGoNullImport(imports, context, nullableGoType(resolved.type, parameter.notNull))
    const sourceName = named.get(index + 1) ?? `param_${index + 1}`
    const validations =
      executor && inputPlan.parameters.has(index + 1)
        ? destinations.flatMap((destination) => {
            const validation = goValidationSchema(destination, bindings)
            if (!validation) return []
            return [validation.schema]
          })
        : []
    return {
      ...(resolved.arrayDimensions ? { array: true } : {}),
      ...(validations.length
        ? {
            jsonValidation: {
              contract: goValidationContract(
                validations.length === 1 ? validations[0]! : { allOf: validations },
              ),
              query: analysis.query.name,
              column: sourceName,
            },
          }
        : {}),
      names: [goName(sourceName)],
      sqlNullable: !parameter.notNull,
      sqlJson:
        inputPlan.parameters.has(index + 1) ||
        /(?:^|\.)(?:json|jsonb)$/u.test(parameterTypes[index] ?? ''),
      type: nullableGoType(resolved.type, parameter.notNull),
      tag: `db:${JSON.stringify(sourceName)}`,
    }
  })
  assertUniqueFields(parameterFields, analysis.query.name, 'parameter')
  declarations.push(go.type(`${queryName}Params`, go.struct(parameterFields)))
  // A parameter reaches a CHECK input given in the parameter's own type: the table's, or its
  // column domain's, which the server checks reading the parameter, before the row exists.
  const checkPlans: GoCheckInputPlan[] = checkInputs.flatMap((plan) => {
    if (!checkCatalog) return []
    const parameterField = (parameter: number) => {
      const field = parameterFields[parameter - 1]
      return field?.names?.[0] ? { name: field.names[0], type: field.type } : undefined
    }
    // Whether a parameter of a type holds a value of another, or its nullable form.
    const holds = (type: GoExpression, parameter: GoExpression): boolean =>
      [type, nullableGoType(type, false)].some(
        (item) => JSON.stringify(item) === JSON.stringify(parameter),
      )
    // Each parameter of a column the checks read, as the table's checks take it: the parameter's
    // own type, or that made nullable where only the parameter is known not to be NULL.
    const tableInputs = (written: readonly { name: string; parameter: number }[]) =>
      written.flatMap(({ name, parameter }) => {
        const column = plan.table.columns.find((item) => item.name === name)
        const target = parameterField(parameter)
        if (!column || !target) return []
        // The input takes the column's value in its Go type; a parameter holds it so, or as the
        // nullable form of it, which the input reads as NULL or the value.
        const input = goCheckColumnType(plan.table, column, checkCatalog, config, checkContext)
        const inputType = input.type
        const given = input.domain?.column && holds(input.domain.base.type, target.type)
        if (given) imports.push(...input.imports, { path: goRuntimeModule, as: 'pgsid' })
        const parameterValue = go.selector(go.ident('params'), target.name)
        const parameterName = named.get(parameter) ?? `$${parameter}`
        return holds(inputType, target.type)
          ? [{ name, parameter, parameterName, value: parameterValue }]
          : given && input.domain
            ? [
                {
                  name,
                  parameter,
                  parameterName,
                  // One of the type beneath a column's list is the column's where it is of the list.
                  value: go.call(
                    go.indexList(go.selector(go.ident('pgsid'), 'GivenMember'), [
                      inputType,
                      input.domain.base.type,
                    ]),
                    [parameterValue],
                  ),
                },
              ]
            : []
      })
    const columns = tableInputs(plan.columns)
    // A domain column's parameter, which the row's checks meet first, as the table's checks take it.
    const rowDomains = tableInputs(
      plan.domainColumns.filter(
        (column) => !plan.columns.some((item) => item.name === column.name),
      ),
    )
    // Each parameter of a column whose domain has CHECKs, which the domain's checks take in the
    // domain's Go type, the parameter holding it so or as its nullable form.
    const domains = plan.domainColumns.flatMap(({ name: columnName, parameter }) => {
      const column = plan.table.columns.find((item) => item.name === columnName)
      const domain = checkCatalog.domains.find((item) => item.oid === column?.typeOid)
      const target = parameterField(parameter)
      if (!target || !domain) return []
      const resolved = goCheckDomainType(domain, checkCatalog, config, checkContext)
      const domainType = resolved.type
      const parameterValue = go.selector(go.ident('params'), target.name)
      const name = named.get(parameter) ?? `$${parameter}`
      return holds(domainType, target.type)
        ? [{ domain, parameter, name, value: parameterValue, made: resolved.domain !== undefined }]
        : []
    })
    return columns.length || domains.length || plan.notNullColumns.length || plan.nulls.length
      ? [{ ...plan, columns, domains, rowDomains }]
      : []
  })
  for (const message of new Set(
    checkPlans.flatMap((plan) =>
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
  // The checks of a row whose relation only the stored data decides are the server's.
  if (
    checkPlans.some(
      (plan) =>
        plan.domains.length ||
        ((plan.columns.length || plan.notNullColumns.length || plan.nulls.length) &&
          plan.relation !== 'stored'),
    )
  ) {
    if (!helperImportPath)
      throw new Error('Go CHECK input validation requires a helper import path')
    imports.push({ path: goCheckReadingImportPath(helperImportPath), as: 'pgsidcheck' })
  }
  if (parameterFields.some((field) => field.jsonValidation)) {
    if (!helperImportPath) throw new Error('Go input validation requires a helper import path')
    imports.push({ path: helperImportPath, as: 'pgsidpgx' })
  }

  const command = analysis.query.definition.command
  if (executor) imports.push({ path: 'context' })
  const reading = {
    parts: new Map(
      checkCatalog && executor && checkPlans.length
        ? (analysis.description?.parameterTypeOids ?? []).flatMap((oid, index) => {
            const parts = goParameterParts(
              oid,
              analysis.description?.types ?? [],
              checkCatalog,
              goQuerySettings,
            )
            return parts ? [[index + 1, parts] as const] : []
          })
        : [],
    ),
    domains: checkCatalog?.domains ?? [],
  }
  if (command === 'exec' || command === 'execrows') {
    if (executor)
      declarations.push(
        goExecutorDeclaration(analysis, parameterFields, [], checkPlans, [], reading),
      )
    return
  }
  const outputNames =
    analysis.description?.columns ?? analysis.contract.outputs.map((output) => output.name)
  const duplicate = outputNames.find((name, index) => outputNames.indexOf(name) !== index)
  if (duplicate !== undefined) {
    diagnostics.push({
      code: 'duplicate-output-name',
      severity: 'error',
      queryId: analysis.query.id,
      message: `Duplicate output name ${JSON.stringify(duplicate)}; add an SQL alias`,
    })
    return
  }
  const outputTypes = positionalTypes(
    analysis,
    analysis.description?.columnTypes,
    outputNames.length,
    'output-type-shape',
    diagnostics,
  )
  const values = outputValues(
    analysis,
    outputNames,
    outputTypes,
    config.sql.codegen?.go?.mappings.column ?? {},
    catalog,
  )
  // The type of a column that holds one of a list: that of the column or the domain that has the list, and its own
  // where none has.
  const listed = (name: string, index: number, type: ResolvedGoType): ResolvedGoType => {
    const literals = analysis.contract.outputCases?.literals[index]
    if (!catalog || !context?.columnSets || !literals || literals.kind === 'boolean') return type
    const kind = (['string', 'number', 'bigint'] as const).find((item) =>
      goSetHolds(listedSet(item, []), type),
    )
    if (!kind || (kind === 'string') !== (literals.kind === 'string')) return type
    const owner = outputSetOwner(
      analysis.contract.outputs[index]?.origins,
      literals,
      catalog,
      context.columnSets.columns,
    )
    if (owner?.kind === 'column') return goColumnSetType(owner.column, type, context)
    if (owner && goDomainSet(owner.domain, config, catalog))
      return resolveGoPgType(
        printedTypeName(owner.domain),
        config,
        catalog,
        owner.domain.oid,
        context,
      )
    const set = listedSet(kind, literals.written)
    const names = goListNames(`${queryName}${goName(name)}`, set)
    imports.push({ path: goRuntimeModule, as: 'pgsid' })
    declarations.push(
      ...goListDeclarations(names, set, `column ${name} of ${queryName}`, type.type),
    )
    return { type: go.ident(names.type), imports: [], domain: { base: type, column: true } }
  }
  const setTypes: GoExpression[] = []
  const outputTests: ((value: GoExpression) => GoExpression)[] = []
  const outputFields: GoField[] = outputNames.map((name, index) => {
    const declared = declaredDimensions(definition, { column: name }, outputTypes[index])
    const own =
      (declared
        ? resolveGoPgType(
            outputTypes[index]!,
            config,
            catalog,
            undefined,
            context,
            declared.dimensions,
          )
        : null) ??
      resolveGoValueType(values[index], config, schemas, catalog, context) ??
      resolveGoPgType(outputTypes[index] ?? 'unknown', config, catalog, undefined, context)
    const resolved = declared ? own : listed(name, index, own)
    setTypes[index] = resolved.type
    outputTests[index] = goTested(resolved)
    imports.push(...resolved.imports)
    addGoNullImport(
      imports,
      context,
      nullableGoType(resolved.type, analysis.contract.outputs[index]?.notNull ?? false),
    )
    const validation = executor ? goValidationSchema(values[index], bindings) : undefined
    if (executor && resolved.arrayDimensions) imports.push({ path: goRuntimeModule, as: 'pgsid' })
    return {
      ...(executor && resolved.arrayDimensions
        ? {
            arrayColumn: goArrayColumn(
              resolved,
              {
                query: analysis.query.name,
                column: name,
                setting: entryDimensionsSetting(
                  definition,
                  { column: name },
                  values[index],
                  'go',
                  config.sql.codegen?.go?.mappings.column ?? {},
                ),
              },
              outputCollation(values[index], checkCatalog),
            ),
          }
        : {}),
      ...(validation
        ? {
            jsonValidation: {
              contract: goValidationContract(validation.schema),
              query: analysis.query.name,
              column: name,
            },
          }
        : {}),
      names: [goName(name)],
      sqlNullable: !(analysis.contract.outputs[index]?.notNull ?? false),
      type: nullableGoType(resolved.type, analysis.contract.outputs[index]?.notNull ?? false),
      tag: `db:${JSON.stringify(name)}`,
    }
  })
  if (outputFields.some((field) => field.jsonValidation)) {
    if (!helperImportPath) throw new Error('Go output validation requires a helper import path')
    imports.push({ path: helperImportPath, as: 'pgsidpgx' })
  }
  assertUniqueFields(outputFields, analysis.query.name, 'output')
  const outputs = analysis.contract.outputs
  const model = rowGroups({
    names: outputNames,
    notNull: outputNames.map((_, index) => outputs[index]?.notNull ?? false),
    presence: analysis.contract.outputPresenceGroups,
    cases: analysis.contract.outputCases,
    relations: outputRelations(
      analysis.query.definition.stmt,
      outputNames.map((_, index) => outputs[index]?.origins?.[0]?.table ?? null),
    ),
  })
  // A group's columns leave the flat row, so only the columns left reserve their names.
  const grouped = new Set(model.flatMap((group) => group.columns))
  const groups = renderGoRowGroups(
    model,
    queryName,
    new Set([
      `${queryName}Row`,
      `${queryName}Params`,
      `${queryName}SQL`,
      ...outputFields.flatMap((field, index) => (grouped.has(index) ? [] : [field.names![0]!])),
    ]),
    {
      names: outputNames,
      scanned: outputFields.map((field) => field.type),
      set: setTypes,
      notNull: outputNames.map((_, index) => outputs[index]?.notNull ?? false),
      tested: outputTests,
    },
  )
  // A group's field takes the place of its first column.
  const rowFields = outputFields.flatMap((field, index) => [
    ...groups.fields.filter(({ group }) => group.columns[0] === index).map(({ field }) => field),
    ...(grouped.has(index) ? [] : [field]),
  ])
  if (groups.formatsErrors) imports.push({ path: 'fmt' })
  declarations.push(go.type(`${queryName}Row`, go.struct(rowFields)))
  declarations.push(...groups.declarations)
  if (executor)
    declarations.push(
      goExecutorDeclaration(
        analysis,
        parameterFields,
        outputFields,
        checkPlans,
        groups.fields.map(({ group, field, builder }) => ({
          field: field.names![0]!,
          builder,
          columns: group.columns,
        })),
        reading,
        (analysis.description?.columnTypeOids ?? []).some((oid) =>
          goEncodedReached(analysis.description?.types, oid),
        ),
      ),
    )
}

// A value as a literal is compared with it: a domain's as the type beneath, and an enum's as its label.
const goTested =
  (type: ResolvedGoType) =>
  (value: GoExpression): GoExpression =>
    type.domain
      ? goTested(type.domain.base)(go.call(go.selector(value, 'Base'), []))
      : type.enumeration
        ? go.call(go.selector(value, 'String'), [])
        : value

const positionalTypes = (
  analysis: QueryAnalysisItem,
  types: readonly string[] | undefined,
  length: number,
  code: 'output-type-shape' | 'parameter-type-shape',
  diagnostics: GoQueryArtifacts['diagnostics'][number][],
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

const assertUniqueFields = (fields: readonly GoField[], query: string, kind: string): void =>
  assertUniqueGoNames(
    fields.map((field) => {
      const name = field.names?.[0] ?? 'Unnamed'
      return { source: name, generated: name }
    }),
    `${kind} in query ${query}`,
  )
