import type { CatalogSnapshot, DomainInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import type { CheckCaseCatalog } from '../../query/types.js'
import {
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensions,
  planArrayDimensionInputs,
  resolveArrayDimensions,
} from '../shared/array-dimensions.js'
import {
  externalType,
  externalTypeReports,
  queryExternalTypes,
  type externalTypeCode,
} from '../shared/external-types.js'
import { domainNull } from '../shared/domain-constructors.js'
import {
  domainSet,
  outputSetOwner,
  parameterSetColumns,
  setColumns,
  storedCases,
  type LiteralSet,
  type SetColumn,
} from '../shared/literal-sets.js'
import { outputRelations, rowGroups } from '../shared/row-groups.js'
import {
  checkParameterTypes,
  domainChecked,
  domainMessageName,
  parameterDomainConstraints,
  planCheckInputs,
  serverCheckGroups,
} from '../shared/check-inputs.js'
import { rustParameterReading, rustXmlUnrefused } from './checks.js'
import {
  isRustStd,
  printRustFile,
  printRustType,
  rust,
  type RustExpression,
  type RustField,
  type RustItem,
  type RustPattern,
  type RustStatement,
  rustStdPath,
  type RustType,
} from './ast.js'
import {
  assertUniqueRustNames,
  GeneratedRustNameCollisionError,
  rustEnumVariants,
  rustFieldName,
  rustTypeName,
} from './names.js'
import { rustMessageName } from './setting-parameter.js'
import { renderRustRowGroups, rustRowGroupLocal, rustRowGroupTestable } from './row-groups.js'
import { carriedValue } from './schema.js'
import {
  rustColumnSetItems,
  rustColumnTypeNames,
  rustListedSet,
  rustSetPattern,
} from './literal-sets.js'
import { outputCollation } from '../shared/column-collations.js'
import { outputValues } from '../shared/output-types.js'
import {
  nullableRustType,
  resolveRustColumnType,
  rustDeclaredCopy,
  rustDeclaredType,
  rustTypeIsCopy,
  rustXmlReached,
  rustValues,
  UnsupportedRustTypeError,
  type RustTypeContext,
  rustValueDerive,
  rustEncodedReached,
} from './type-mapping.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'
import { reachedTypes } from '../shared/reached-types.js'

// The settings of the connection a query's function takes.
const connectionSettings = (): RustExpression => rust.method(rust.ident('client'), 'settings')

export interface RustQueryDiagnostic {
  code:
    | 'duplicate-output-name'
    | 'generated-name-collision'
    | 'invalid-type-mapping'
    | 'output-type-shape'
    | 'parameter-type-shape'
    | typeof externalTypeCode
  severity: 'error' | 'info'
  queryId: string
  message: string
}

/**
 * The module of one query file: for each query its SQL, a struct of its parameters, a struct of
 * its row with an enum for each row group, and an async function running it through the values
 * module's client, which wraps any tokio-postgres client or transaction. `root` is the generated
 * schema tree's path in the crate.
 */
export function renderRustQueryModule(
  analyses: readonly QueryAnalysisItem[],
  catalog: CatalogSnapshot,
  config: Config,
  root: readonly string[],
  checkCases?: CheckCaseCatalog,
  // Where the parameter types the functions read by their readers are told, by OID.
  reads?: Map<number, ParameterType>,
): { content: string | null; diagnostics: RustQueryDiagnostic[] } {
  const diagnostics: RustQueryDiagnostic[] = []
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  try {
    assertUniqueRustNames(
      ordered.map((item) => ({
        source: item.query.name,
        generated: rustFieldName(item.query.name),
      })),
      'query',
    )
  } catch (error) {
    if (!(error instanceof GeneratedRustNameCollisionError)) throw error
    return {
      content: null,
      diagnostics: [
        {
          code: 'generated-name-collision',
          severity: 'error',
          queryId: ordered[0]?.query.id ?? '<queries>',
          message: error.message,
        },
      ],
    }
  }
  const context: RustTypeContext = {
    depth: 0,
    root,
    modules: config.sql.codegen?.rust?.schema?.names ?? {},
  }
  const taken = new Set<string>()
  const items: RustItem[] = []
  const sets = checkCases ? columnTypes(catalog, context, checkCases) : undefined
  const inputs = checkCases && sets ? checkInputs(catalog, config, context, sets) : undefined
  for (const analysis of ordered) {
    try {
      items.push(
        ...queryItems(analysis, catalog, config, context, taken, diagnostics, sets, inputs, reads),
      )
    } catch (error) {
      if (!(
        error instanceof GeneratedRustNameCollisionError ||
        error instanceof InvalidTypeMappingError ||
        error instanceof UnsupportedRustTypeError
      ))
        throw error
      diagnostics.push({
        code:
          error instanceof GeneratedRustNameCollisionError
            ? 'generated-name-collision'
            : 'invalid-type-mapping',
        severity: 'error',
        queryId: analysis.query.id,
        message: error.message,
      })
    }
  }
  if (diagnostics.some(({ severity }) => severity === 'error'))
    return { content: null, diagnostics }
  // A crate calls some of its queries, so the rest are not reported as unused.
  return {
    content: printRustFile(items, [{ path: 'allow', arguments: ['dead_code'] }]),
    diagnostics,
  }
}

// Whether the given types are built from a multirange type a schema declares, which tokio-postgres
// knows only by its name. It knows the six built-in ones.
const declaredMultirange = (analysis: QueryAnalysisItem, roots: readonly number[]): boolean =>
  reachedTypes(analysis.description?.types ?? [], roots).some(
    (type) => type.kind === 'multirange' && !type.name.startsWith('pg_catalog.'),
  )

// The name of a type without its schema where that is the server's own.
const spelledType = (name: string): string => name.replace(/^pg_catalog\./u, '')

// A column as an expression names it, where its label is a name.
const castColumn = (label: string | undefined): string =>
  label === undefined || label === '?column?'
    ? 'value'
    : /^[a-z_][a-z0-9_]*$/u.test(label)
      ? label
      : `"${label.replaceAll('"', '""')}"`

// The type a described one is built from, itself included, that the server has no binary form of; null for none.
const withoutBinary = (
  analysis: QueryAnalysisItem,
  catalog: CatalogSnapshot,
  oid: number,
): string | null => {
  const found = reachedTypes(analysis.description?.types ?? [], [oid]).find(
    ({ name }) =>
      name === 'pg_catalog.aclitem' || externalType(name, catalog)?.binaryOutput === false,
  )
  return found ? spelledType(found.name) : null
}

// tokio-postgres reads every column in binary, and sends in binary what holds a value of a type without such a form;
// the server fails each such query (42883), so it is refused here. An aclitem alone is sent as its text, and no
// other such type has a value in Rust, whose values the server alone makes.
const refuseWithoutBinary = (analysis: QueryAnalysisItem, catalog: CatalogSnapshot): void => {
  const { columnTypeOids = [], parameterTypeOids = [], columns, types } = analysis.description ?? {}
  for (const [index, oid] of columnTypeOids.entries()) {
    const type = withoutBinary(analysis, catalog, oid)
    const name = columns?.[index]
    if (type)
      throw new InvalidTypeMappingError(
        `Column ${JSON.stringify(name ?? `${index + 1}`)} of ${analysis.query.name} holds a value of type ${type}, which the server has no binary output for, and tokio-postgres reads every column in binary. Read its text, as in ${castColumn(name)}::text`,
      )
  }
  for (const [index, oid] of parameterTypeOids.entries()) {
    const type = withoutBinary(analysis, catalog, oid)
    const own = types?.find((item) => item.oid === oid)?.name
    if (type && own !== 'pg_catalog.aclitem')
      throw new InvalidTypeMappingError(
        `Parameter $${index + 1} of ${analysis.query.name} holds a value of type ${type}, which tokio-postgres sends in binary, and the server has no binary input for it. Send a text, as in $${index + 1}::text::${spelledType(own ?? type)}`,
      )
  }
}

/** A type a query parameter has, as the server describes it. */
export interface ParameterType {
  typeName: string
  typeOid: number
}

/**
 * The parameter types the functions of the queries read through the readers the schema tree holds,
 * each once, in OID order: what rendering each query alone reads.
 */
export function rustParameterReads(
  analyses: readonly QueryAnalysisItem[],
  catalog: CatalogSnapshot,
  config: Config,
  root: readonly string[],
  checkCases?: CheckCaseCatalog,
): ParameterType[] {
  const reads = new Map<number, ParameterType>()
  for (const analysis of analyses)
    renderRustQueryModule([analysis], catalog, config, root, checkCases, reads)
  return [...reads.values()].sort((left, right) => left.typeOid - right.typeOid)
}

const values = (context: RustTypeContext, name: string): string[] =>
  (rustValues(context, name) as { path: string[] }).path

function queryItems(
  analysis: QueryAnalysisItem,
  catalog: CatalogSnapshot,
  config: Config,
  context: RustTypeContext,
  taken: Set<string>,
  diagnostics: RustQueryDiagnostic[],
  sets: ColumnTypes | undefined,
  inputs: CheckInputs | undefined,
  reads: Map<number, ParameterType> | undefined,
): RustItem[] {
  const mappings = config.sql.codegen?.rust?.mappings.column ?? {}
  const name = rustTypeName(analysis.query.name)
  const items: RustItem[] = []
  refuseWithoutBinary(analysis, catalog)
  diagnostics.push(...externalTypeReports(queryExternalTypes(analysis, catalog)))
  const claim = (type: string) => {
    if (taken.has(type))
      throw new GeneratedRustNameCollisionError(
        `Query ${analysis.query.name} generates ${type} twice`,
      )
    taken.add(type)
    return type
  }
  const sqlName = `${rustFieldName(analysis.query.name).toUpperCase()}_SQL`
  items.push({
    kind: 'const',
    name: claim(sqlName),
    visibility: 'pub',
    type: rust.ref(rust.path('str')),
    value: rust.string(analysis.query.definition.sql),
    doc: `The SQL of ${analysis.query.name}.`,
  })

  const parameterTypes = positional(
    analysis,
    analysis.description?.parameterTypes,
    analysis.contract.params.length,
    'parameter-type-shape',
    diagnostics,
  )
  const named = new Map(
    analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
  )
  const arrayInputs = planArrayDimensionInputs(analysis.writeLineage ?? [], mappings, catalog)
  const definition = analysis.query.definition
  assertDeclaredDimensionTargets(
    definition,
    analysis.contract.params.length,
    analysis.description?.columns ?? analysis.contract.outputs.map((output) => output.name),
  )
  const setColumnsWritten = sets
    ? parameterSetColumns(
        writePlans(analysis, catalog, parameterTypes),
        sets.cases,
        analysis.contract.params.length,
        sets.columns,
      )
    : []
  const parameters = analysis.contract.params.map((parameter, index) => {
    const type = parameterTypes[index] ?? 'unknown'
    const destinations = arrayInputs.get(index + 1) ?? []
    let dimensions: number | number[] | undefined = declaredDimensions(
      definition,
      { parameter: index + 1 },
      parameterTypes[index],
    )?.dimensions
    if (dimensions === undefined && destinations.length) {
      const counts = destinations.map((destination) => {
        const declared = resolveArrayDimensions(destination, mappings)!.dimensions
        return typeof declared === 'number' ? [declared] : declared
      })
      const common = [...counts[0]!]
        .filter((count) => counts.every((allowed) => allowed.includes(count)))
        .sort((a, b) => a - b)
      if (!common.length)
        throw new InvalidTypeMappingError(
          `Conflicting array dimension mappings for parameter $${index + 1}`,
        )
      dimensions = common.length > 1 ? common : common[0]!
    }
    const own = resolveRustColumnType({ typeName: type, typeOid: 0 }, dimensions, catalog, context)
    // One written to a column of a list has the column's type.
    const column = setColumnsWritten[index]
    const listed = column && sets!.held(column, own) ? sets!.type(column) : null
    return {
      field: rustFieldName(named.get(index + 1) ?? `param_${index + 1}`),
      source: named.get(index + 1) ?? `param_${index + 1}`,
      listed: listed !== null,
      type: nullableRustType(listed ?? own, parameter.notNull),
    }
  })
  assertUniqueRustNames(
    parameters.map((item) => ({ source: item.source, generated: item.field })),
    `parameter in query ${analysis.query.name}`,
  )
  const paramsName = `${name}Params`
  if (parameters.length)
    items.push({
      kind: 'struct',
      name: claim(paramsName),
      visibility: 'pub',
      attributes: [
        rustValueDerive(
          parameters.map(({ type }) => type),
          'Debug',
          'Clone',
          'PartialEq',
        ),
      ],
      doc: `The parameters of ${analysis.query.name}.`,
      fields: {
        kind: 'struct',
        items: parameters.map((item) => ({ name: item.field, type: item.type, visibility: 'pub' })),
      },
    })

  const queryError = rust.path(...values(context, 'QueryError'))
  // A multirange type a schema declares is one tokio-postgres knows only by its name. The client
  // runs the statement with its types, looking such a type up where they lack it, and a row
  // holding one is read through the client.
  const columnOids = analysis.description?.columnTypeOids ?? []
  const declaredColumn = (index: number) =>
    columnOids[index] !== undefined && declaredMultirange(analysis, [columnOids[index]])
  // A value that carries the server's encoding is read with the client's.
  const columnTypes = analysis.description?.columnTypes ?? []
  const encodedColumn = (index: number) =>
    rustEncodedReached(columnTypes[index] ?? 'unknown', catalog, columnOids[index]) ||
    (columnOids[index] !== undefined &&
      reachedTypes(analysis.description?.types ?? [], [columnOids[index]]).some(
        (type) => type.kind === 'base' && rustEncodedReached(type.name, catalog),
      ))
  const checks = inputs
    ? writeChecks(analysis, catalog, context, inputs, parameters, parameterTypes, reads)
    : []
  const command = analysis.query.definition.command
  const call = (method: string): RustExpression =>
    rust.try(
      rust.await(
        rust.method(
          rust.ident('client'),
          method,
          rust.ident(sqlName),
          rust.ref_({
            kind: 'array',
            items: parameters.map((item) =>
              rust.ref_(rust.field(rust.ident('params'), item.field)),
            ),
          }),
        ),
      ),
    )
  const clientParameter = {
    pattern: rust.binding('client'),
    type: rust.ref({
      kind: 'path',
      path: values(context, 'Client'),
      generics: [{ kind: 'impl', bounds: [rust.path(...values(context, 'AsClient'))] }],
    }),
  }
  const functionItem = (
    result: RustType,
    body: RustExpression[],
    doc: string,
    statements: RustStatement[] = [],
  ): RustItem => ({
    kind: 'fn',
    name: rustFieldName(analysis.query.name),
    visibility: 'pub',
    async: true,
    doc,
    parameters: [
      clientParameter,
      ...(parameters.length
        ? [{ pattern: rust.binding('params'), type: rust.ref(rust.path(paramsName)) }]
        : []),
    ],
    result: rust.result(result, queryError),
    body: [
      ...checks,
      ...statements,
      ...body.map((expression, index) =>
        index === body.length - 1 ? rust.return(expression) : rust.expression(expression),
      ),
    ],
  })
  if (command === 'exec') {
    items.push(
      functionItem(
        { kind: 'tuple', items: [] },
        [call('execute'), rust.call(rust.stdValue('Ok'), { kind: 'tuple', items: [] })],
        `Runs ${analysis.query.name}.`,
      ),
    )
    return items
  }
  if (command === 'execrows') {
    items.push(
      functionItem(
        rust.path('u64'),
        [rust.call(rust.stdValue('Ok'), call('execute'))],
        `Runs ${analysis.query.name} and returns the number of rows it affected.`,
      ),
    )
    return items
  }

  const outputNames =
    analysis.description?.columns ?? analysis.contract.outputs.map((output) => output.name)
  const duplicate = outputNames.find((item, index) => outputNames.indexOf(item) !== index)
  if (duplicate !== undefined) {
    diagnostics.push({
      code: 'duplicate-output-name',
      severity: 'error',
      queryId: analysis.query.id,
      message: `Duplicate output name ${JSON.stringify(duplicate)}; add an SQL alias`,
    })
    return items
  }
  const outputTypes = positional(
    analysis,
    analysis.description?.columnTypes,
    outputNames.length,
    'output-type-shape',
    diagnostics,
  )
  const outputs = analysis.contract.outputs
  const notNull = outputNames.map((_, index) => outputs[index]?.notNull ?? false)
  // The columns that hold one of a list, each with its type's path.
  const listed = new Map<number, { set: LiteralSet; path: readonly string[] }>()
  const traced = outputValues(analysis, outputNames, outputTypes, mappings, catalog)
  const setTypes = outputNames.map((column, index): RustType => {
    const dimensions = entryDimensions(
      definition,
      { column },
      outputTypes[index],
      traced[index],
      mappings,
    )?.dimensions
    const type = resolveRustColumnType(
      { typeName: traced[index]?.resolvedType ?? 'unknown', typeOid: 0 },
      dimensions,
      catalog,
      context,
    )
    const domain = catalog.domains.find(
      (item) =>
        printRustType(rustDeclaredType(item.schema, item.name, context)) === printRustType(type),
    )
    const typed = (set: LiteralSet, of: RustType): RustType => {
      listed.set(index, { set, path: (of as { path: string[] }).path })
      return of
    }
    if (domain) {
      const set = domainSet(domain, catalog)
      return set ? typed(set, type) : type
    }
    const literals = analysis.contract.outputCases?.literals[index]
    const set = literals && rustListedSet(type, literals)
    if (!set) return type
    // One that a column or a domain has the list of has its type, and any other a type of its own.
    const owner = outputSetOwner(outputs[index]?.origins, literals, catalog, sets?.columns ?? [])
    if (owner?.kind === 'domain')
      return typed(
        domainSet(owner.domain, catalog)!,
        rustDeclaredType(owner.domain.schema, owner.domain.name, context),
      )
    if (owner && sets!.held(owner.column, type))
      return typed(owner.column.set, sets!.type(owner.column))
    const enumName = claim(`${name}${rustTypeName(column)}`)
    items.push(
      ...rustColumnSetItems(enumName, `column ${column} of ${analysis.query.name}`, set, type),
    )
    return typed(set, rust.path(enumName))
  })
  const fieldNames = outputNames.map((column) => rustFieldName(column))
  assertUniqueRustNames(
    outputNames.map((column, index) => ({ source: column, generated: fieldNames[index]! })),
    `output in query ${analysis.query.name}`,
  )

  const enumOf = (type: RustType) =>
    catalog.enums.find(
      (item) =>
        printRustType(rustDeclaredType(item.schema, item.name, context)) === printRustType(type),
    )
  // How a discriminant's value is matched: an enum by its variant, an integer or boolean by its
  // literal, text and floats by comparison. Other types are not tested, and their groups stay flat.
  const valueTest = (
    column: number,
    value: string,
    binding: string,
  ): { pattern: RustPattern; guard?: RustExpression } | null => {
    const list = listed.get(column)
    if (list) {
      const pattern = rustSetPattern(list.set, list.path, value)
      return pattern && { pattern }
    }
    const type = setTypes[column]!
    if (type.kind !== 'path' || type.generics) return null
    const enumeration = enumOf(type)
    if (enumeration) {
      const index = enumeration.values.indexOf(value)
      return index < 0
        ? null
        : {
            pattern: {
              kind: 'path',
              path: [...type.path, rustEnumVariants(enumeration.values)[index]!],
            },
          }
    }
    const guard = (right: RustExpression) => ({
      pattern: rust.binding(binding),
      guard: { kind: 'binary', operator: '==', left: rust.ident(binding), right } as RustExpression,
    })
    if (isRustStd(type, 'String')) return guard(rust.string(value))
    if (type.path.length !== 1) return null
    switch (type.path[0]) {
      case 'i16':
      case 'i32':
      case 'i64':
        return /^-?\d+$/u.test(value)
          ? { pattern: { kind: 'literal', value: rust.number(value) } }
          : null
      case 'bool':
        return value === 'true' || value === 'false'
          ? { pattern: { kind: 'literal', value: rust.bool(value === 'true') } }
          : null
      case 'f32':
      case 'f64':
        return /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/u.test(value)
          ? guard(rust.number(/[.eE]/u.test(value) ? value : `${value}.0`))
          : null
      default:
        return null
    }
  }
  const domain = (column: number): readonly string[] | null => {
    const list = listed.get(column)
    if (list) return list.set.members.map(({ value }) => value)
    const type = setTypes[column]!
    if (type.kind !== 'path' || type.generics) return null
    if (type.path.length === 1 && type.path[0] === 'bool') return ['true', 'false']
    return enumOf(type)?.values ?? null
  }
  const groupColumns = {
    names: outputNames,
    values: values(context, 'QueryError').slice(0, -1),
    set: setTypes,
    notNull,
    value: valueTest,
    domain,
  }
  const model = rowGroups({
    names: outputNames,
    notNull,
    presence: analysis.contract.outputPresenceGroups,
    cases: analysis.contract.outputCases,
    relations: outputRelations(
      analysis.query.definition.stmt,
      outputNames.map((_, index) => outputs[index]?.origins?.[0]?.table ?? null),
    ),
  }).filter((group) => rustRowGroupTestable(group, groupColumns))
  // A group's columns leave the flat row, so only the columns left reserve their names.
  const grouped = new Set(model.flatMap((group) => group.columns))
  const rowName = claim(`${name}Row`)
  const groups = renderRustRowGroups(
    model,
    name,
    taken,
    new Set(fieldNames.filter((_, index) => !grouped.has(index))),
    groupColumns,
  )
  const columnType = (index: number) => nullableRustType(setTypes[index]!, notNull[index]!)
  // A row with a column built from a multirange type a schema declares is read through the
  // client, which looks the row's types up where its types lack them.
  const typed = outputNames.some((_, index) => declaredColumn(index))
  const throughClient = typed || outputNames.some((_, index) => encodedColumn(index))
  const readColumn = (index: number): RustExpression => {
    const value = rust.try(
      declaredColumn(index)
        ? rust.await(
            rust.method(rust.ident('client'), 'read_column', rust.ident('row'), rust.number(index)),
          )
        : rust.method(rust.ident('row'), 'try_get', rust.number(index)),
    )
    return encodedColumn(index)
      ? carriedValue(
          value,
          { typeName: columnTypes[index] ?? 'unknown', typeOid: columnOids[index] },
          outputCollation(traced[index], catalog),
          catalog,
          context,
        )
      : value
  }
  // A group's field takes the place of its first column.
  const rowFields: (RustField & { value: RustExpression })[] = outputNames.flatMap((_, index) => [
    ...groups.fields
      .filter((field) => field.group.columns[0] === index)
      .map((field) => ({
        name: field.name,
        type: field.type,
        visibility: 'pub' as const,
        value: field.value,
      })),
    ...(grouped.has(index)
      ? []
      : [
          {
            name: fieldNames[index]!,
            type: columnType(index),
            visibility: 'pub' as const,
            value: readColumn(index),
          },
        ]),
  ])
  items.push(
    {
      kind: 'struct',
      name: rowName,
      visibility: 'pub',
      attributes: [
        rustValueDerive(
          outputNames.flatMap((_, index) => setTypes[index] ?? []),
          'Debug',
          'Clone',
          'PartialEq',
        ),
      ],
      doc: `A row of ${analysis.query.name}.`,
      fields: { kind: 'struct', items: rowFields.map(({ value: _, ...field }) => field) },
    },
    ...groups.items,
    {
      kind: 'impl',
      type: rust.path(rowName),
      items: [
        {
          kind: 'fn',
          name: 'from_row',
          visibility: 'pub',
          async: typed,
          doc: typed
            ? "Reads a row of the query, by position, looking its types up through the client where the client's types lack them."
            : throughClient
              ? "Reads a row of the query, by position, its values with what they carry of the client's settings."
              : 'Reads a row of the query, by position.',
          parameters: [
            ...(throughClient ? [clientParameter] : []),
            { pattern: rust.binding('row'), type: rust.ref(rust.path('tokio_postgres', 'Row')) },
          ],
          result: rust.result(rust.path('Self'), queryError),
          body: [
            // The row's types are looked up at once, so reading each column looks nothing up.
            ...(typed
              ? [
                  rust.expression(
                    rust.try(
                      rust.await(
                        rust.method(rust.ident('client'), 'look_up_row', rust.ident('row')),
                      ),
                    ),
                  ),
                ]
              : []),
            ...[...grouped]
              .sort((left, right) => left - right)
              .map((index) => ({
                kind: 'let' as const,
                pattern: rust.binding(rustRowGroupLocal(index)),
                type: columnType(index),
                value: readColumn(index),
              })),
            rust.return(
              rust.call(rust.stdValue('Ok'), {
                kind: 'struct',
                path: ['Self'],
                fields: rowFields.map((field) => ({ name: field.name!, value: field.value })),
              }),
            ),
          ],
        },
      ],
    },
  )
  const row = rust.path(rowName)
  const fromRow = rust.expressionPath(rowName, 'from_row')
  const eachRow: RustExpression =
    throughClient && !typed
      ? {
          kind: 'closure',
          parameters: [{ pattern: rust.binding('row') }],
          body: rust.call(fromRow, rust.ident('client'), rust.ident('row')),
        }
      : fromRow
  // A row read through the client is read in turn, each awaited.
  const readRow = (value: RustExpression): RustExpression =>
    rust.try(rust.await(rust.call(fromRow, rust.ident('client'), value)))
  const rows = rust.let('rows', call('query'))
  if (command === 'one') {
    items.push(
      typed
        ? functionItem(
            rust.option(row),
            [
              {
                kind: 'match',
                value: rust.method(rust.ident('rows'), 'first'),
                arms: [
                  {
                    pattern: {
                      kind: 'tuple-struct',
                      path: rustStdPath('Some'),
                      items: [rust.binding('row')],
                    },
                    body: rust.call(
                      rust.stdValue('Ok'),
                      rust.call(rust.stdValue('Some'), readRow(rust.ident('row'))),
                    ),
                  },
                  {
                    pattern: { kind: 'path', path: rustStdPath('None') },
                    body: rust.call(rust.stdValue('Ok'), rust.stdValue('None')),
                  },
                ],
              },
            ],
            `Runs ${analysis.query.name} and reads its first row, if it returns one.`,
            [rows],
          )
        : functionItem(
            rust.option(row),
            [
              rust.method(
                rust.method(rust.method(call('query'), 'first'), 'map', eachRow),
                'transpose',
              ),
            ],
            `Runs ${analysis.query.name} and reads its first row, if it returns one.`,
          ),
    )
  } else {
    items.push(
      typed
        ? functionItem(
            rust.vec(row),
            [rust.call(rust.stdValue('Ok'), rust.ident('read'))],
            `Runs ${analysis.query.name} and reads its rows.`,
            [
              rows,
              rust.let(
                'read',
                rust.call(
                  rust.stdValue('Vec', 'with_capacity'),
                  rust.method(rust.ident('rows'), 'len'),
                ),
                undefined,
                true,
              ),
              {
                kind: 'for',
                pattern: rust.binding('row'),
                iterable: rust.ref_(rust.ident('rows')),
                body: [
                  rust.expression(
                    rust.method(rust.ident('read'), 'push', readRow(rust.ident('row'))),
                  ),
                ],
              },
            ],
          )
        : functionItem(
            rust.vec(row),
            [
              rust.method(
                rust.method(rust.method(call('query'), 'iter'), 'map', eachRow),
                'collect',
              ),
            ],
            `Runs ${analysis.query.name} and reads its rows.`,
          ),
    )
  }
  return items
}

// A table's CHECK input, as the schema tree declares it: its path, and the type of each column it
// takes a value of; or none where the table has no input. `beneath` is the type a column of a list is of, and `copy`
// says a column's type is `Copy`.
interface CheckInput {
  path: string[]
  fieldCount: number
  column: (name: string) => RustType | null
  beneath: (name: string) => RustType | null
  copy: (name: string) => boolean
}
type CheckInputs = (table: TableInfo) => CheckInput | null

// The types the schema tree declares of the columns that hold one of a list.
interface ColumnTypes {
  cases: CheckCaseCatalog
  columns: readonly SetColumn[]
  type: (column: SetColumn) => RustType
  // Whether a value of a type is one of the column's, but for its list.
  held: (column: SetColumn, type: RustType) => boolean
}

const columnTypes = (
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  cases: CheckCaseCatalog,
): ColumnTypes => {
  const casesOf = storedCases(cases)
  const names = new Map<string, ReturnType<typeof rustColumnTypeNames>>()
  return {
    cases,
    columns: setColumns(catalog, casesOf),
    type: (column) => {
      const named = names.get(column.schema) ?? rustColumnTypeNames(column.schema, catalog, casesOf)
      names.set(column.schema, named)
      const row = rustDeclaredType(column.schema, column.table, context) as { path: string[] }
      return rust.path(...row.path.slice(0, -1), named(column))
    },
    held: ({ schema, table, column }, type) => {
      const declared = catalog.tables
        .find((item) => item.schema === schema && item.name === table)!
        .columns.find((item) => item.name === column)!
      return (
        printRustType(resolveRustColumnType(declared, undefined, catalog, context)) ===
        printRustType(type)
      )
    },
  }
}

const writePlans = (
  analysis: QueryAnalysisItem,
  catalog: CatalogSnapshot,
  parameterTypes: readonly string[],
) =>
  planCheckInputs(
    analysis.query.definition.stmt,
    analysis.writeLineage ?? [],
    catalog,
    checkParameterTypes(parameterTypes, analysis.description?.parameterTypeOids),
    () => 'public',
  )

const checkInputs = (
  catalog: CatalogSnapshot,
  config: Config,
  context: RustTypeContext,
  sets: ColumnTypes,
): CheckInputs => {
  const mappings = config.sql.codegen?.rust?.mappings.column ?? {}
  const found = new Map<TableInfo, CheckInput | null>()
  const copy = rustDeclaredCopy(catalog, context)
  return (table) => {
    if (found.has(table)) return found.get(table)!
    const types = table.columns.map((column) =>
      resolveRustColumnType(
        column,
        mappings[`${table.schema}.${table.name}.${column.name}`]?.dimensions,
        catalog,
        context,
      ),
    )
    const listed = new Map(
      sets.columns
        .filter((item) => item.schema === table.schema && item.table === table.name)
        .map((item) => [item.column, sets.type(item)]),
    )
    // A table has an input where it has CHECKs, a partitioned table's routing, or a column of a
    // domain with CHECKs.
    const group = serverCheckGroups(
      [table],
      catalog.domains,
      [],
      catalog.enums,
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      {},
      catalog.functions,
      catalog.tables,
    ).find(
      (item) =>
        item.kind === 'table' &&
        item.source.schema === table.schema &&
        item.source.name === table.name,
    )
    const domainColumns = table.columns.some((column) => {
      const domain = catalog.domains.find((item) => item.oid === column.typeOid)
      return domain && domainChecked(domain, catalog.domains)
    })
    const declared = rustDeclaredType(table.schema, table.name, context) as { path: string[] }
    const own = (name: string) =>
      types[table.columns.findIndex((item) => item.name === name)] ?? null
    const column = (name: string) => listed.get(name) ?? own(name)
    const input: CheckInput | null =
      group?.checks.length || group?.routing || domainColumns
        ? {
            path: [...declared.path.slice(0, -1), `${declared.path.at(-1)!}CheckInput`],
            fieldCount: table.columns.length,
            column,
            beneath: (name) => (listed.has(name) ? own(name) : null),
            copy: (name) => {
              if (listed.has(name)) return true
              const type = column(name)
              return (
                !!type && rustTypeIsCopy(type, values(context, 'QueryError').slice(0, -1), copy)
              )
            },
          }
        : null
    found.set(table, input)
    return input
  }
}

// The checks a write makes before it sends its statement, in the order the server meets them:
// each parameter read in order by its type's input, a domain asked of a NULL alone, then each row
// the statement writes against its table's constraints. Each is a step of the statement's reading,
// which rejects the statement where it is decided to fail and leaves every step after it to the
// server where it is undecided.
function writeChecks(
  analysis: QueryAnalysisItem,
  catalog: CatalogSnapshot,
  context: RustTypeContext,
  inputs: CheckInputs,
  parameters: readonly { field: string; source: string; listed: boolean; type: RustType }[],
  parameterTypes: readonly string[],
  reads: Map<number, ParameterType> | undefined,
): RustStatement[] {
  const oids = analysis.description?.parameterTypeOids
  const plans = writePlans(analysis, catalog, parameterTypes)
  if (!plans.length) return []
  const pgsid = (...names: string[]): RustExpression =>
    rust.expressionPath(...values(context, 'QueryError').slice(0, -1), ...names)
  const parameter = (number: number) =>
    rust.field(rust.ident('params'), parameters[number - 1]!.field)
  const printed = (type: RustType) => printRustType(type)
  // A parameter as an input of `type` takes it: its value, or its value or NULL; none where the
  // parameter has another type.
  // A value the input owns is the parameter's copy where its type is `Copy`, else its clone.
  const given = (number: number, type: RustType, copy: boolean): RustExpression | null => {
    const item = parameters[number - 1]
    if (!item) return null
    const owned = copy ? parameter(number) : rust.method(parameter(number), 'clone')
    if (printed(item.type) === printed(type)) return rust.call(pgsid('CheckValue', 'Value'), owned)
    if (printed(item.type) === printed(rust.option(type)))
      return rust.call(pgsid('CheckValue', 'from'), owned)
    return null
  }
  const optional = (number: number) => {
    const type = parameters[number - 1]?.type
    return isRustStd(type, 'Option')
  }
  // Whether the parameter holds a value: an optional one where it is set.
  const set = (number: number): RustExpression =>
    optional(number) ? rust.method(parameter(number), 'is_some') : rust.bool(true)
  // A parameter as a failure names it: by the query's name for it, else as the server does.
  const names = new Map(
    analysis.query.definition.parameters.map((item) => [item.index, item.name] as const),
  )
  const name = (number: number) => names.get(number) ?? `$${number}`
  const tablePlans = plans.flatMap((plan) => {
    const input = inputs(plan.table)
    return input &&
      plan.relation !== 'stored' &&
      (plan.columns.length || plan.notNullColumns.length || plan.nulls.length)
      ? [{ plan, input }]
      : []
  })
  // Each parameter given to a column of a table's input, as that input takes it.
  const columnValues = (
    input: CheckInput,
    columns: readonly { name: string; parameter: number }[],
  ) =>
    columns.flatMap(({ name: column, parameter: number }) => {
      const type = input.column(column)
      const beneath = input.beneath(column)
      const whole =
        beneath && given(number, beneath, input.copy(column) && !isRustStd(beneath, 'String'))
      // A value of the type beneath a column's list is the column's where it is one of it, and is left to the server
      // where it is none.
      const value =
        (type && given(number, type, input.copy(column))) ??
        (whole && rust.call(pgsid('literal_set', 'given'), whole))
      return value ? [{ column, parameter: number, value }] : []
    })
  const inputOf = (input: CheckInput, fields: { name: string; value: RustExpression }[]) => ({
    kind: 'struct' as const,
    path: input.path,
    fields: fields.map(({ name: column, value }) => ({ name: rustFieldName(column), value })),
    ...(fields.length < input.fieldCount
      ? { base: rust.call(rust.stdValue('Default', 'default')) }
      : {}),
  })
  const refuseNull = (number: number, domain: DomainInfo): RustExpression =>
    rust.call(
      pgsid('refuse_domain_null'),
      rust.method(parameter(number), 'is_none'),
      rust.string(`${domain.schema}.${domain.name}`),
      rustMessageName(
        `domain ${domainMessageName(domain)} does not allow null values`,
        `domain ${domainMessageName(domain, true)} does not allow null values`,
        connectionSettings(),
      ),
    )
  // What a NULL given for a parameter of a domain with CHECKs meets. Any other value of the domain is
  // one its constructor or the server made.
  const domainNulls = new Map(
    parameters.flatMap((_, index) => {
      const number = index + 1
      const { domain, checked } = parameterDomainConstraints(
        oids?.[index],
        analysis.description?.types,
        catalog.domains,
      )
      if (!domain || !checked || !optional(number)) return []
      const answer = domainNull(domain, catalog)
      if (answer === 'accepts') return []
      if (answer === 'refuses') return [[number, refuseNull(number, domain)] as const]
      const type = rustDeclaredType(domain.schema, domain.name, context) as { path: string[] }
      return [
        [
          number,
          rust.call(
            pgsid('read_domain_parameter'),
            rust.string(name(number)),
            rustMessageName(
              domainMessageName(domain),
              domainMessageName(domain, true),
              connectionSettings(),
            ),
            {
              kind: 'if',
              condition: rust.method(parameter(number), 'is_none'),
              then: [
                rust.return(
                  rust.call(
                    rust.expressionPath(...type.path, 'check_constraints'),
                    connectionSettings(),
                    pgsid('CheckValue', 'Null'),
                  ),
                ),
              ],
              else: [rust.return(rust.call(rust.stdValue('Vec', 'new')))],
            } satisfies RustExpression,
          ),
        ] as const,
      ]
    }),
  )
  // A parameter read by its type's input, through the reader the schema holds for the type.
  const typeRead = (number: number, oid: number, settings: RustExpression): RustExpression =>
    rust.call(
      rust.expressionPath(...values(context, 'parameters'), `read_${oid}`),
      settings,
      rust.string(name(number)),
      optional(number)
        ? rust.call(pgsid('CheckValue', 'from'), rust.method(parameter(number), 'as_ref'))
        : rust.call(pgsid('CheckValue', 'Value'), rust.ref_(parameter(number))),
    )
  // The last parameter a check runs after: every one where a row is checked, else the last whose
  // NULL a domain is asked of.
  const last = tablePlans.length ? parameters.length : Math.max(0, ...domainNulls.keys())
  const tableRead = new Set(
    tablePlans.flatMap(({ plan }) => plan.columns.map(({ parameter: number }) => number)),
  )
  const steps: RustExpression[] = []
  for (let number = 1; number <= last; number++) {
    const oid = oids?.[number - 1]
    const { domain, checked, notNull } = parameterDomainConstraints(
      oid,
      analysis.description?.types,
      catalog.domains,
    )
    if (domain && checked) {
      const step = domainNulls.get(number)
      if (step) steps.push(step)
      continue
    }
    // One of a column's list is a value the server has read before.
    if (parameters[number - 1]!.listed) continue
    const type = { typeName: parameterTypes[number - 1] ?? 'unknown', typeOid: oid ?? 0 }
    const reading =
      oid === undefined ? ({ kind: 'unread' } as const) : rustParameterReading(type, catalog)
    // Xml no check reads is refused by the server alone, where the session's `xmloption` refuses it.
    const xmlUnread = !tableRead.has(number) && rustXmlReached(type.typeName, catalog, type.typeOid)
    const unrefused =
      xmlUnread && reading.kind === 'reader' && reading.resolved.rustType === 'XmlValue'
    if (reading.kind === 'reader' && !unrefused) {
      reads?.set(type.typeOid, type)
      const settings = connectionSettings()
      steps.push(typeRead(number, type.typeOid, xmlUnread ? rustXmlUnrefused(settings) : settings))
    } else if (reading.kind !== 'infallible' && !unrefused)
      steps.push(rust.call(pgsid('given_parameter'), set(number)))
    if (domain && notNull && optional(number)) steps.push(refuseNull(number, domain))
  }
  // Then each row against its table's constraints, a column given a value, NULL where the
  // statement writes NULL, or, where a NOT NULL constraint reads only whether it is NULL, NULL or
  // filled as its parameter is.
  for (const { plan, input } of tablePlans) {
    const values = columnValues(input, plan.written)
    const fields = [
      ...values.map(({ column, value }) => ({ name: column, value })),
      ...plan.nulls
        .filter((column) => !values.some((item) => item.column === column))
        .map((column) => ({ name: column, value: pgsid('CheckValue', 'Null') })),
    ]
    const nullOnly = plan.notNullColumns.filter(
      ({ name: column }) => !fields.some((item) => item.name === column),
    )
    const optionalNulls = nullOnly.filter(({ parameter: number }) => optional(number))
    const filled = rust.call(
      pgsid('filled_when'),
      rust.ref_({
        kind: 'array',
        items: [
          ...plan.filled,
          ...nullOnly
            .filter(({ parameter: number }) => !optional(number))
            .map(({ name: column }) => column),
        ].map((column) => rust.string(column)),
      }),
      rust.ref_({
        kind: 'array',
        items: optionalNulls.map(({ name: column, parameter: number }) => ({
          kind: 'tuple' as const,
          items: [rust.string(column), set(number)],
        })),
      }),
    )
    const row = inputOf(input, [
      ...fields,
      ...optionalNulls.map(({ name: column, parameter: number }) => ({
        name: column,
        value: {
          kind: 'if' as const,
          condition: rust.method(parameter(number), 'is_none'),
          then: [rust.return(pgsid('CheckValue', 'Null'))],
          else: [rust.return(pgsid('CheckValue', 'Omitted'))],
        } satisfies RustExpression,
      })),
    ])
    steps.push(
      rust.method(
        rust.method(
          row,
          'validate_written',
          connectionSettings(),
          rust.ref_(filled),
          rust.ref_({ kind: 'array', items: plan.kept.map((column) => rust.string(column)) }),
        ),
        'map_err',
        pgsid('QueryError', 'Check'),
      ),
    )
  }
  if (!steps.length) return []
  return [
    rust.let('reading', rust.call(pgsid('ParameterReading', 'default')), undefined, true),
    ...steps.map((step) =>
      rust.expression(rust.try(rust.method(rust.ident('reading'), 'check', step))),
    ),
  ]
}

const positional = (
  analysis: QueryAnalysisItem,
  types: readonly string[] | undefined,
  length: number,
  code: 'output-type-shape' | 'parameter-type-shape',
  diagnostics: RustQueryDiagnostic[],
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

// Every set of dimension counts a query may name: the sets the mappings and the entries declare,
// and the counts shared between them, which a parameter written to several columns takes.
export const rustDimensionUnions = (
  config: Config,
  entries: readonly (number | readonly number[])[] = [],
): string[] => {
  const declared = [
    ...Object.values(config.sql.codegen?.rust?.mappings.column ?? {}).map(
      (mapping) => mapping.dimensions,
    ),
    ...entries,
  ].flatMap((dimensions) =>
    typeof dimensions === 'number' ? [] : [[...new Set(dimensions)].sort((a, b) => a - b)],
  )
  const sets = new Map(declared.map((set) => [set.join(','), set]))
  for (let changed = true; changed;) {
    changed = false
    for (const left of [...sets.values()])
      for (const right of [...sets.values()]) {
        const common = left.filter((count) => right.includes(count))
        if (common.length > 1 && !sets.has(common.join(','))) {
          sets.set(common.join(','), common)
          changed = true
        }
      }
  }
  return [...sets.values()].filter((set) => set.length > 1).map((set) => `Array${set.join('Or')}`)
}
