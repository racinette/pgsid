import { goJsonSchemaBindings } from './json-schema-bindings.js'
import { goValidationContract, goValidationSchema } from './json-schema-validation.js'
import { planJsonSchemaInputs } from '../shared/json-schema-inputs.js'
import { checkParameterTypes, planCheckInputs } from '../shared/check-inputs.js'
import { checkTriggerWarning } from '../shared/check-trigger-warning.js'
import { goExecutorDeclaration, type GoCheckInputPlan } from './executor.js'
import { goCheckColumnType, goCheckDomainType } from './sql/catalog-checks.js'
import { goParameterParts } from './parameter-parts.js'
import type { GoTypeContext } from './type-mapping.js'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import { domainChainTypeMod } from '../shared/check-type-modifiers.js'
import type { Config, GoTypeImport, JsonSchemaDocument } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  catalogArrayType,
  catalogBoxType,
  catalogCircleType,
  catalogJsonType,
  catalogJsonbType,
  catalogLineType,
  catalogLsegType,
  catalogMultirangeType,
  catalogPathType,
  catalogPointType,
  catalogPolygonType,
  catalogRangeType,
  catalogTemporalType,
} from '../../sql-semantics/catalog-types.js'
import {
  arrayLikeElementType,
  domainElementDefinition,
  isArrayLikeType,
} from '../../sql-semantics/expressions.js'
import { compositeFieldType, compositeProfile } from '../../sql-semantics/composite-profiles.js'
import { multirangeTypeProfile, rangeTypeProfile } from '../../sql-semantics/range-profiles.js'
import { interpretValueLineage } from '../../query/value-lineage.js'
import {
  planArrayDimensionInputs,
  resolveArrayDimensions,
  arrayDimensionsSetting,
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensionsSetting,
} from '../shared/array-dimensions.js'
import {
  go,
  goValueNames,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoField,
} from './ast.js'
import { outputRelations, rowGroups } from '../shared/row-groups.js'
import { renderGoRowGroups } from './row-groups.js'
import { normalizeGoImports } from './imports.js'
import { assertUniqueGoNames, GeneratedGoNameCollisionError, goName } from './names.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import {
  addGoNullImport,
  nullableGoType,
  nullableGoValue,
  resolveGoPgType,
  resolveGoValueType,
  storedGoColumnNotNull,
  storedGoDomainNotNull,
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
    severity: 'error' | 'warning'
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
  } = {},
): GoQueryArtifacts {
  if (options.executor && config.sql.codegen?.go?.nulls === 'structs') {
    if (!options.helperImportPath)
      throw new Error('Go struct null executors require a helper import path')
  }
  const diagnostics: GoQueryArtifacts['diagnostics'][number][] = []
  const declarations: GoDeclaration[] = []
  const imports: GoTypeImport[] = []
  if (options.executor && config.sql.codegen?.go?.nulls === 'structs')
    imports.push({ path: options.helperImportPath!, as: 'pgsidpgx' })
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
        imports: normalizeGoImports(imports),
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
): void => {
  const queryName = goName(analysis.query.name)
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
  const inputPlan = planJsonSchemaInputs(analysis.writeLineage ?? [], bindings)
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
            'pg_catalog."json"',
            'pg_catalog.jsonb',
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
            catalogJsonType(column.typeName, column.typeOid, domains) ||
            catalogJsonbType(column.typeName, column.typeOid, domains)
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
  const parameterFields: GoField[] = analysis.contract.params.map((parameter, index) => {
    const declared = declaredDimensions(definition, { parameter: index + 1 }, parameterTypes[index])
    const destinations = declared
      ? []
      : (inputPlan.parameters.get(index + 1) ?? arrayInputs.get(index + 1) ?? [])
    const destinationTypes = destinations.map((destination) =>
      resolveGoValueType(destination, config, schemas, catalog, context)!,
    )
    const destinationType = destinationTypes[0]
    let resolved = declared
      ? resolveGoPgType(
          parameterTypes[index]!,
          config,
          catalog,
          undefined,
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
        : resolveGoPgType(
            parameterTypes[index] ?? 'unknown',
            config,
            catalog,
            undefined,
            undefined,
            context,
          )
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
        undefined,
        context,
        common.length > 1 ? common : common[0]!,
      )
    }
    imports.push(...resolved.imports)
    addGoNullImport(
      imports,
      config,
      context,
      nullableGoType(resolved.type, parameter.notNull, config),
    )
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
      ...(executor && resolved.arrayDimensions
        ? {
            arrayValidation: {
              dimensions: resolved.arrayDimensions,
              element: resolved.arrayElementType!,
              // A parameter written to several columns takes the depths they share.
              setting:
                destinations.length > 1
                  ? arrayDimensionsSetting(undefined, 'go')
                  : entryDimensionsSetting(
                      definition,
                      { parameter: index + 1 },
                      destinations[0],
                      'go',
                      config.sql.codegen?.go?.mappings.column ?? {},
                    ),
              union: resolved.dimensionUnion ?? false,
              query: analysis.query.name,
              column: sourceName,
              nullable: !parameter.notNull,
            },
          }
        : {}),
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
      sqlNullable: !parameter.notNull && config.sql.codegen?.go?.nulls === 'structs',
      sqlJson:
        inputPlan.parameters.has(index + 1) ||
        /(?:^|\.)(?:json|jsonb)$/u.test(parameterTypes[index] ?? ''),
      type: nullableGoType(resolved.type, parameter.notNull, config),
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
    // Each parameter of a column the checks read, as the table's checks take it: the parameter's
    // own type, or that made nullable where only the parameter is known not to be NULL.
    const tableInputs = (written: readonly { name: string; parameter: number }[]) =>
      written.flatMap(({ name, parameter }) => {
        const column = plan.table.columns.find((item) => item.name === name)
        const target = parameterField(parameter)
        if (!column || !target) return []
        const inputType = nullableGoType(
          goCheckColumnType(plan.table, column, checkCatalog, config, checkContext).type,
          storedGoColumnNotNull(column, checkCatalog),
          config,
        )
        const parameterValue = go.selector(go.ident('params'), target.name)
        const parameterName = named.get(parameter) ?? `$${parameter}`
        if (JSON.stringify(inputType) === JSON.stringify(target.type))
          return [{ name, parameter, parameterName, value: parameterValue }]
        if (
          JSON.stringify(nullableGoType(target.type, false, config)) !== JSON.stringify(inputType)
        )
          return []
        addGoNullImport(imports, config, context, inputType)
        return [
          {
            name,
            parameter,
            parameterName,
            value: nullableGoValue(parameterValue, target.type, config),
          },
        ]
      })
    const columns = tableInputs(plan.columns)
    // A domain column's parameter, which the row's checks meet first, as the table's checks take it.
    const rowDomains = tableInputs(
      plan.domainColumns.filter(
        (column) => !plan.columns.some((item) => item.name === column.name),
      ),
    )
    // Each parameter of a column whose domain has CHECKs, as the domain's checks take it: the
    // parameter's own type, or that made nullable where only the column is NOT NULL.
    const domains = plan.domainColumns.flatMap(({ name: columnName, parameter }) => {
      const column = plan.table.columns.find((item) => item.name === columnName)
      const domain = checkCatalog.domains.find((item) => item.oid === column?.typeOid)
      const target = parameterField(parameter)
      if (!target || !domain) return []
      const domainType = nullableGoType(
        goCheckDomainType(domain, checkCatalog, config, checkContext).type,
        storedGoDomainNotNull(domain, checkCatalog),
        config,
      )
      const parameterValue = go.selector(go.ident('params'), target.name)
      const name = named.get(parameter) ?? `$${parameter}`
      if (JSON.stringify(domainType) === JSON.stringify(target.type))
        return [{ domain, parameter, name, value: parameterValue }]
      if (JSON.stringify(nullableGoType(target.type, false, config)) !== JSON.stringify(domainType))
        return []
      addGoNullImport(imports, config, context, domainType)
      return [
        { domain, parameter, name, value: nullableGoValue(parameterValue, target.type, config) },
      ]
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
    imports.push({ path: helperImportPath, as: 'pgsidpgx' })
  }
  if (parameterFields.some((field) => field.jsonValidation || field.arrayValidation)) {
    if (!helperImportPath) throw new Error('Go input validation requires a helper import path')
    imports.push({ path: helperImportPath, as: 'pgsidpgx' })
  }

  const command = analysis.query.definition.command
  if (executor) imports.push({ path: 'context' })
  const encodings = {
    clientUtf8: config.sql.codegen?.checks?.clientEncoding === 'UTF8',
    serverEncoding: config.sql.codegen?.checks?.serverEncoding ?? '',
    parts: new Map(
      checkCatalog && executor && checkPlans.length
        ? (analysis.description?.parameterTypeOids ?? []).flatMap((oid, index) => {
            const parts = goParameterParts(
              oid,
              analysis.description?.types ?? [],
              checkCatalog,
              config,
            )
            return parts ? [[index + 1, parts] as const] : []
          })
        : [],
    ),
    domains: checkCatalog?.domains ?? [],
    quoteAllIdentifiers: config.sql.codegen?.checks?.quoteAllIdentifiers,
  }
  if (command === 'exec' || command === 'execrows') {
    if (executor)
      declarations.push(
        goExecutorDeclaration(
          analysis,
          parameterFields,
          [],
          config.sql.codegen?.go?.nulls === 'structs',
          checkPlans,
          [],
          encodings,
        ),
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
  const lineage = analysis.rawLineage?.map((output) => interpretValueLineage(output.value))
  const setTypes: GoExpression[] = []
  const outputFields: GoField[] = outputNames.map((name, index) => {
    const declared = declaredDimensions(definition, { column: name }, outputTypes[index])
    const resolved =
      (declared
        ? resolveGoPgType(
            outputTypes[index]!,
            config,
            catalog,
            undefined,
            undefined,
            context,
            declared.dimensions,
          )
        : null) ??
      resolveGoValueType(lineage?.[index], config, schemas, catalog, context) ??
      resolveGoPgType(
        outputTypes[index] ?? 'unknown',
        config,
        catalog,
        undefined,
        undefined,
        context,
      )
    setTypes[index] = resolved.type
    imports.push(...resolved.imports)
    addGoNullImport(
      imports,
      config,
      context,
      nullableGoType(resolved.type, analysis.contract.outputs[index]?.notNull ?? false, config),
    )
    const validation = executor ? goValidationSchema(lineage?.[index], bindings) : undefined
    return {
      ...(executor && resolved.arrayDimensions
        ? {
            arrayValidation: {
              dimensions: resolved.arrayDimensions,
              element: resolved.arrayElementType!,
              setting: entryDimensionsSetting(
                definition,
                { column: name },
                lineage?.[index],
                'go',
                config.sql.codegen?.go?.mappings.column ?? {},
              ),
              union: resolved.dimensionUnion ?? false,
              query: analysis.query.name,
              column: name,
              nullable: !(analysis.contract.outputs[index]?.notNull ?? false),
            },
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
      sqlNullable:
        !(analysis.contract.outputs[index]?.notNull ?? false) &&
        config.sql.codegen?.go?.nulls === 'structs',
      type: nullableGoType(
        resolved.type,
        analysis.contract.outputs[index]?.notNull ?? false,
        config,
      ),
      tag: `db:${JSON.stringify(name)}`,
    }
  })
  if (outputFields.some((field) => field.jsonValidation || field.arrayValidation)) {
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
      structs: config.sql.codegen?.go?.nulls === 'structs',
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
        config.sql.codegen?.go?.nulls === 'structs',
        checkPlans,
        groups.fields.map(({ group, field, builder }) => ({
          field: field.names![0]!,
          builder,
          columns: group.columns,
        })),
        encodings,
      ),
    )
}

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
