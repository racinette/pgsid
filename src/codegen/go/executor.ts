import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  go,
  printGoFile,
  type GoDeclaration,
  type GoExpression,
  type GoField,
  type GoStatement,
} from './ast.js'
import { runtimeSource } from './nulls.js'
import { withGeneratedHeader } from '../generated-header.js'
import { goRowGroupLocal } from './row-groups.js'
import { goName } from './names.js'
import {
  domainMessageName,
  inParameterOrder,
  parameterDomainConstraints,
  type CheckInputPlan,
} from '../shared/check-inputs.js'

// A write's CHECK inputs, with each parameter of a column whose domain has CHECKs, as that
// domain's checks take it, each with the name a value its type cannot read is reported by. The
// table's inputs may be none where only its domains' checks take a parameter.
export interface GoCheckInputPlan extends CheckInputPlan {
  columns: readonly {
    name: string
    parameter: number
    parameterName: string
    value: GoExpression
  }[]
  domains: readonly { domain: DomainInfo; parameter: number; name: string; value: GoExpression }[]
  // The parameters of domain columns the table's checks do not read, as the table's input takes
  // them.
  rowDomains: readonly { name: string; value: GoExpression }[]
}

const id = go.ident
const field = (name: string, type: ReturnType<typeof id>): GoField => ({ names: [name], type })
const result = (type: ReturnType<typeof id>): GoField => ({ type })
const member = (value: string, name: string) => go.selector(id(value), name)

// The schema's own types RegisterTypes loads, as the server's regtype input spells them; their
// array types and every type they need come with them.
export function goRegisteredTypeNames(catalog?: CatalogSnapshot): string[] {
  return [
    ...new Set(
      (catalog
        ? [
            ...catalog.domains,
            ...catalog.enums,
            ...catalog.compositeTypes,
            ...catalog.rangeTypes.flatMap((range) => [
              range,
              { schema: range.multirangeSchema, name: range.multirangeName },
            ]),
          ]
        : []
      ).map(
        (item) => `"${item.schema.replaceAll('"', '""')}"."${item.name.replaceAll('"', '""')}"`,
      ),
    ),
  ].sort()
}

// The runtime that loads the types in the order pgx registers them, beside RegisterTypes.
export const goRegisterRuntimeFile = (): string =>
  withGeneratedHeader('go', runtimeSource('register.go'))

export function renderGoExecutorInterface(catalog?: CatalogSnapshot, structs = false): string {
  const parameters = [
    field('ctx', member('context', 'Context')),
    field('sql', id('string')),
    field('args', go.ellipsis(go.any())),
  ]
  const names = goRegisteredTypeNames(catalog)
  const registration = names.length
    ? [
        go.return(
          go.call(id('registerTypesInOrder'), [
            id('ctx'),
            id('conn'),
            go.composite(go.slice(id('string')), names.map(go.string)),
          ]),
        ),
      ]
    : [go.return(id('nil'))]
  return printGoFile({
    package: 'pgsidpgx',
    ...(structs ? { source: runtimeSource('null-pgx.go') } : {}),
    imports: [
      { path: 'context' },
      { path: 'github.com/jackc/pgx/v5' },
      { path: 'github.com/jackc/pgx/v5/pgconn' },
    ],
    declarations: [
      go.function(
        'RegisterTypes',
        [
          field('ctx', member('context', 'Context')),
          field('conn', go.pointer(member('pgx', 'Conn'))),
        ],
        [result(id('error'))],
        [
          ...(structs
            ? [go.expression(go.call(id('RegisterNulls'), [go.call(member('conn', 'TypeMap'))]))]
            : []),
          ...registration,
        ],
      ),
      go.type(
        'DBTX',
        go.interface([
          field(
            'Exec',
            go.functionType(parameters, [
              result(member('pgconn', 'CommandTag')),
              result(id('error')),
            ]),
          ),
          field(
            'Query',
            go.functionType(parameters, [result(member('pgx', 'Rows')), result(id('error'))]),
          ),
          field('QueryRow', go.functionType(parameters, [result(member('pgx', 'Row'))])),
        ]),
      ),
    ],
  })
}

export function renderGoExecutorBundle(
  packageName: string,
  helperImportPath: string,
  structs = false,
): string {
  return printGoFile({
    package: packageName,
    imports: [{ path: helperImportPath, alias: 'pgsid' }],
    declarations: [
      go.type('Queries', go.struct([field('db', member('pgsid', 'DBTX'))])),
      go.function(
        'New',
        [field('db', member('pgsid', 'DBTX'))],
        [result(go.pointer(id('Queries')))],
        [
          ...(structs ? [go.expression(go.call(member('pgsid', 'Prepare'), [id('db')]))] : []),
          go.return(go.address(go.composite(id('Queries'), [go.keyValue('db', id('db'))]))),
        ],
      ),
    ],
  })
}

const nullableDocument = (type: GoExpression): boolean =>
  type.kind === 'pointer' &&
  type.type.kind === 'index' &&
  type.type.left.kind === 'selector' &&
  type.type.left.name === 'JSON' &&
  type.type.left.left.kind === 'ident' &&
  type.type.left.left.name === 'pgsid'

export function goExecutorDeclaration(
  analysis: QueryAnalysisItem,
  parameterFields: readonly GoField[],
  outputFields: readonly GoField[],
  structs = false,
  checkInputs: readonly GoCheckInputPlan[] = [],
  // The row's groups: each field is built from its columns, which are scanned into locals.
  groups: readonly { field: string; builder: string; columns: readonly number[] }[] = [],
  // Whether the session's client encoding is declared UTF8, and its server encoding; by parameter,
  // how the server reads an array or composite parameter's parts, and whether pgx sends it in
  // binary; and the domains a parameter's type may be or hold.
  encodings: {
    readonly clientUtf8: boolean
    readonly serverEncoding: string
    readonly parts?: ReadonlyMap<
      number,
      { readonly part: GoExpression; readonly binary: boolean; readonly container: boolean }
    >
    // The catalog's domains, which the parameters' types may be or hold.
    readonly domains?: readonly DomainInfo[]
    readonly quoteAllIdentifiers?: boolean
  } = {
    clientUtf8: false,
    serverEncoding: '',
  },
): GoDeclaration {
  const grouped = new Set(groups.flatMap((group) => group.columns))
  const local = (column: number) => id(goRowGroupLocal(column))
  const name = goName(analysis.query.name)
  const parameters = [field('ctx', member('context', 'Context'))]
  if (parameterFields.length) parameters.push(field('params', id(`${name}Params`)))
  const args = [
    id('ctx'),
    id(`${name}SQL`),
    ...parameterFields.map((item, index) =>
      item.jsonValidation || item.arrayValidation
        ? id(`${item.arrayValidation ? 'array' : 'json'}Input${index + 1}`)
        : item.sqlNullable
          ? go.call(member('pgsidpgx', item.sqlJson ? 'JSONValue' : 'Value'), [
              member('params', item.names![0]!),
            ])
          : member('params', item.names![0]!),
    ),
  ]
  const query = (method: string) => go.call(go.selector(member('q', 'db'), method), args)
  const scanTarget = (item: GoField, index: number) => {
    const target = go.address(grouped.has(index) ? local(index) : member('row', item.names![0]!))
    if (item.arrayValidation)
      return go.call(go.index(member('pgsidpgx', 'ArrayTarget'), item.arrayValidation.element), [
        target,
        item.arrayValidation.union
          ? go.composite(
              go.slice(go.any()),
              item.arrayValidation.dimensions.map((count) =>
                go.call(go.index(member('pgsid', `D${count}`), item.arrayValidation!.element), [
                  id('nil'),
                ]),
              ),
            )
          : id('nil'),
        go.composite(go.slice(id('int')), item.arrayValidation.dimensions.map(go.number)),
        go.string(item.arrayValidation.setting),
        go.string(item.arrayValidation.query),
        go.string(item.arrayValidation.column),
        id(item.arrayValidation.nullable ? 'true' : 'false'),
      ])
    if (item.jsonValidation)
      return go.call(member('pgsidpgx', 'ValidatedJSON'), [
        target,
        go.string(item.jsonValidation.contract),
        go.string(item.jsonValidation.query),
        go.string(item.jsonValidation.column),
        id(item.sqlNullable ? 'true' : 'false'),
      ])
    if (item.sqlNullable) return go.call(member('pgsidpgx', 'Nullable'), [target])
    // pgx reads the null document into a pointer as nil, which would make it SQL NULL.
    return nullableDocument(item.type) ? go.call(member('pgsid', 'NullableJSON'), [target]) : target
  }
  const scan = (value: ReturnType<typeof id>) =>
    go.call(
      go.selector(value, 'Scan'),
      structs
        ? [go.call(member('pgsidpgx', 'ScanTargets'), outputFields.map(scanTarget))]
        : outputFields.map(scanTarget),
    )
  const locals: GoStatement[] = outputFields.flatMap((item, index) =>
    grouped.has(index) ? [go.variable(goRowGroupLocal(index), item.type)] : [],
  )
  // Each group's member, once its columns are scanned; `failure` returns the error.
  const assemble = (failure: (error: ReturnType<typeof id>) => GoStatement): GoStatement[] =>
    groups.map((group) =>
      go.if(
        go.notEqual(id('err'), id('nil')),
        [failure(id('err'))],
        go.assign(
          [member('row', group.field), id('err')],
          [go.call(id(group.builder), group.columns.map(local))],
          '=',
        ),
      ),
    )
  const body: GoStatement[] = []
  let results: GoField[]
  const command = analysis.query.definition.command
  if (command === 'exec') {
    results = [result(id('error'))]
    body.push(go.assign([id('_'), id('err')], [query('Exec')]), go.return(id('err')))
  } else if (command === 'execrows') {
    results = [result(id('int64')), result(id('error'))]
    body.push(
      go.assign([id('tag'), id('err')], [query('Exec')]),
      go.if(go.notEqual(id('err'), id('nil')), [go.return(go.number(0), id('err'))]),
      go.return(go.call(member('tag', 'RowsAffected')), id('nil')),
    )
  } else if (command === 'one') {
    results = [result(id(`${name}Row`)), result(id('error'))]
    body.push(
      go.variable('row', id(`${name}Row`)),
      ...locals,
      go.assign([id('err')], [scan(query('QueryRow'))]),
      ...(groups.length
        ? [
            go.if(go.notEqual(id('err'), id('nil')), [go.return(id('row'), id('err'))]),
            ...assemble((error) => go.return(go.composite(id(`${name}Row`), []), error)),
          ]
        : []),
      go.return(id('row'), id('err')),
    )
  } else {
    const rowsType = go.slice(id(`${name}Row`))
    results = [result(rowsType), result(id('error'))]
    body.push(
      go.assign([id('rows'), id('err')], [query('Query')]),
      go.if(go.notEqual(id('err'), id('nil')), [go.return(id('nil'), id('err'))]),
      go.defer(go.call(member('rows', 'Close'))),
      go.assign([id('items')], [go.call(id('make'), [rowsType, go.number(0)])]),
      go.for(go.call(member('rows', 'Next')), [
        go.variable('row', id(`${name}Row`)),
        ...locals,
        go.if(
          go.notEqual(id('err'), id('nil')),
          [go.return(id('nil'), id('err'))],
          go.assign([id('err')], [scan(id('rows'))]),
        ),
        ...assemble((error) => go.return(id('nil'), error)),
        go.assign([id('items')], [go.call(id('append'), [id('items'), id('row')])], '='),
      ]),
      go.if(
        go.notEqual(id('err'), id('nil')),
        [go.return(id('nil'), id('err'))],
        go.assign([id('err')], [go.call(member('rows', 'Err'))]),
      ),
      go.return(id('items'), id('nil')),
    )
  }
  const failure =
    command === 'exec'
      ? [id('err')]
      : command === 'execrows'
        ? [go.number(0), id('err')]
        : command === 'one'
          ? [go.composite(id(`${name}Row`), []), id('err')]
          : [id('nil'), id('err')]
  const inputChecks: GoStatement[] = parameterFields.flatMap((item, index) => {
    if (!item.jsonValidation && !item.arrayValidation) return []
    const value = item.sqlNullable
      ? go.call(member('pgsidpgx', item.arrayValidation ? 'Value' : 'JSONValue'), [
          member('params', item.names![0]!),
        ])
      : member('params', item.names![0]!)
    return [
      go.assign(
        [id(`${item.arrayValidation ? 'array' : 'json'}Input${index + 1}`), id('err')],
        [
          item.arrayValidation
            ? go.call(
                go.index(member('pgsidpgx', 'ValidateArrayInput'), item.arrayValidation.element),
                [
                  value,
                  go.composite(go.slice(id('int')), item.arrayValidation.dimensions.map(go.number)),
                  go.string(item.arrayValidation.setting),
                  go.string(item.arrayValidation.query),
                  go.string(item.arrayValidation.column),
                  id(item.arrayValidation.nullable ? 'true' : 'false'),
                ],
              )
            : go.call(member('pgsidpgx', 'ValidateJSONInput'), [
                value,
                go.string(item.jsonValidation!.contract),
                go.string(item.jsonValidation!.query),
                go.string(item.jsonValidation!.column),
                id(analysis.contract.params[index]?.notNull ? 'false' : 'true'),
              ]),
        ],
      ),
      go.if(go.notEqual(id('err'), id('nil')), [go.return(...failure)]),
    ]
  })
  if (inputChecks.length) {
    for (const statement of body) {
      if (
        statement.kind === 'assign' &&
        statement.operator === ':=' &&
        statement.targets.every(
          (target) => target.kind === 'ident' && ['_', 'err'].includes(target.name),
        )
      )
        statement.operator = '='
    }
  }
  const rejected = (call: GoExpression): GoStatement =>
    go.if(
      go.notEqual(id('err'), id('nil')),
      [go.return(...failure)],
      go.assign([id('err')], [call]),
    )
  const tablePlans = checkInputs.filter(
    (plan) =>
      (plan.columns.length > 0 || plan.notNullColumns.length > 0 || plan.nulls.length > 0) &&
      plan.relation !== 'stored',
  )
  const domainParameters = inParameterOrder(checkInputs.flatMap((plan) => plan.domains))
  // The last parameter a check runs after: every one where a table's checks run, else the last
  // domain parameter, whose domain's checks run as the server reads it.
  const lastChecked = tablePlans.length
    ? parameterFields.length
    : (domainParameters.at(-1)?.parameter ?? 0)
  // The server reads every parameter, in order, before the statement runs: it converts a string's
  // bytes from the client's encoding, which refuses some, then the parameter's input reads it, a
  // domain's checking the value. Reading a parameter through a table's checks finds what that input
  // raises; a domain's checks read it the way the server does. A value pgx cannot send leaves
  // nothing sent, whichever parameter holds it. Where reading a parameter is undecided here, the
  // server may fail it, so nothing after that rejects the statement: it is sent.
  const readingState = id('reading')
  const checked = (call: GoExpression): GoStatement =>
    rejected(go.call(go.selector(readingState, 'Check'), [call]))
  const readings: GoStatement[] = []
  const reads: GoExpression[] = []
  const parameterReads = new Map<number, GoStatement[]>()
  const reading = (parameter: number, statement: GoStatement) =>
    parameterReads.set(parameter, [...(parameterReads.get(parameter) ?? []), statement])
  // A parameter whose reading is undecided whatever it holds: nothing after its text is read.
  const unread: GoStatement = go.expression(id('unread'))
  const readThrough = (
    parameter: number,
    parameterName: string,
    group: string,
    suffix: string,
    fields: GoExpression[],
  ): GoExpression => {
    const read = id(`read${reads.length + 1}`)
    reads.push(read)
    readings.push(
      go.assign(
        [read],
        [
          go.call(member('pgsidcheck', 'ReadCheckParameter'), [
            go.string(parameterName),
            member('pgsidcheck', `Evaluate${group}${suffix}`),
            go.composite(member('pgsidcheck', `${group}CheckInput`), fields),
          ]),
        ],
      ),
    )
    if (!modified.has(parameter))
      reading(parameter, checked(go.call(go.selector(read, 'Failure'), [])))
    return read
  }
  // A parameter's value as a check input's field takes it.
  const checkInputOf = (value: GoExpression, input: string, field: string): GoExpression =>
    go.call(member('pgsidcheck', 'CheckInputOf'), [
      value,
      go.selector(go.composite(member('pgsidcheck', input), []), field),
    ])
  const tableRead = new Set(tablePlans.flatMap((plan) => plan.columns.map((c) => c.parameter)))
  const domainRead = new Set(domainParameters.map((item) => item.parameter))
  // A parameter carries no type modifier: the server reads it by its type, and applies a written
  // column's own modifier as the statement runs, once every parameter is read. A parameter
  // written to such a column is read here by its parts, and the column's modifier with the table's
  // checks.
  const modified = new Set(
    tablePlans.flatMap((plan) =>
      plan.columns.flatMap(({ name: column, parameter }) =>
        (plan.table.columns.find((item) => item.name === column)?.typeMod ?? -1) >= 0 &&
        encodings.parts?.get(parameter)
          ? [parameter]
          : [],
      ),
    ),
  )
  for (let parameter = 1; parameter <= lastChecked; parameter++) {
    const item = parameterFields[parameter - 1]
    if (!item?.names?.[0]) continue
    const value = member('params', item.names[0])
    const parameterName = go.string(
      analysis.query.definition.parameters.find((named) => named.index === parameter)?.name ??
        `$${parameter}`,
    )
    const {
      domain,
      checked: constrained,
      notNull,
      within,
    } = parameterDomainConstraints(
      analysis.description?.parameterTypeOids?.[parameter - 1],
      analysis.description?.types,
      encodings.domains ?? [],
    )
    const described = encodings.parts?.get(parameter)
    // A parameter no check reads is read by its type's receive function all the same, which may
    // refuse what pgx sends: as the parts of a container are.
    const untouched = !tableRead.has(parameter) && !domainRead.has(parameter) && !constrained
    const parts =
      modified.has(parameter) ||
      (!tableRead.has(parameter) &&
        !domainRead.has(parameter) &&
        (described?.container || untouched))
        ? described
        : undefined
    reading(
      parameter,
      parts
        ? checked(
            go.call(member('pgsidcheck', 'CheckParameterParts'), [
              parameterName,
              value,
              parts.part,
              id(parts.binary ? 'true' : 'false'),
              id(encodings.clientUtf8 ? 'true' : 'false'),
              go.string(encodings.serverEncoding),
            ]),
          )
        : untouched
          ? go.expression(go.call(go.selector(readingState, 'Given'), [value]))
          : checked(
              go.call(member('pgsidcheck', 'CheckParameterText'), [
                parameterName,
                value,
                id(encodings.clientUtf8 ? 'true' : 'false'),
                go.string(encodings.serverEncoding),
              ]),
            ),
    )
    // A domain parameter whose checks are not run here, as where its Go type is not the one they
    // take, may be refused by them.
    if (domain && constrained && !domainRead.has(parameter)) reading(parameter, unread)
    // Its domain's NOT NULL refuses NULL, naming the parameter's domain, where no checks of the
    // domain run here, which meet it in its place among them.
    else if (domain && notNull && !domainRead.has(parameter))
      reading(
        parameter,
        checked(
          go.call(member('pgsidcheck', 'CheckDomainNull'), [
            value,
            go.string(`${domain.schema}.${domain.name}`),
            go.string(domainMessageName(domain, encodings.quoteAllIdentifiers)),
          ]),
        ),
      )
    // A value holding a constrained domain's value within it, which no walk of its parts reads, is
    // read through that domain's input, which may refuse it, unless a table's checks read it.
    else if (!domain && within && !described?.container && !tableRead.has(parameter))
      reading(parameter, go.expression(go.call(go.selector(readingState, 'Given'), [value])))
  }
  for (const plan of tablePlans)
    for (const { name: column, parameter, parameterName, value } of plan.columns)
      readThrough(
        parameter,
        parameterName,
        goName(`${plan.table.schema}_${plan.table.name}`),
        'Checks',
        [
          go.keyValue(
            goName(column),
            checkInputOf(
              value,
              `${goName(`${plan.table.schema}_${plan.table.name}`)}CheckInput`,
              goName(column),
            ),
          ),
        ],
      )
  // A domain parameter meets its domain's checks as the server reads it through the domain's
  // input; the domain's validation reports a violation naming that domain. A check undecided here
  // before any rejects leaves the reading undecided.
  for (const { domain, parameter, name: parameterName, value } of domainParameters) {
    const read = readThrough(
      parameter,
      parameterName,
      goName(`${domain.schema}_${domain.name}`),
      'DomainConstraints',
      [
        go.keyValue(
          'Value',
          checkInputOf(value, `${goName(`${domain.schema}_${domain.name}`)}CheckInput`, 'Value'),
        ),
      ],
    )
    reading(
      parameter,
      checked(
        go.call(go.selector(read, 'DomainFailure'), [
          go.string(domainMessageName(domain, encodings.quoteAllIdentifiers)),
        ]),
      ),
    )
  }
  // The parameters' readings in order, up to one whose reading is undecided whatever it holds.
  const ordered: GoStatement[] = []
  let stopped = false
  for (const [, statements] of [...parameterReads].sort(([left], [right]) => left - right)) {
    const end = statements.indexOf(unread)
    ordered.push(...(end < 0 ? statements : statements.slice(0, end)))
    if (end >= 0) {
      stopped = true
      break
    }
  }
  // The tables' checks then run over each row in turn, as the server checks the rows in order: a
  // check undecided here before any rejects, or a violation in a partition the parameters do not
  // decide, which the server's message names, leaves the rest to the server. A table's checks
  // given none of its columns decide nothing, nor those of a row whose relation only the stored
  // data decides, as the server names that relation in a violation and runs its checks.
  const tableStatements: GoStatement[] = (stopped ? [] : tablePlans).map((plan) => {
    const input = member(
      'pgsidcheck',
      `${goName(`${plan.table.schema}_${plan.table.name}`)}CheckInput`,
    )
    // A column the statement writes as NULL takes NULL as its input field's type does. A NOT
    // NULL constraint reads only whether a value is NULL: one given in a column the row does not
    // otherwise hold is NULL there, or else filled, as is one the statement leaves to the database
    // where it is never NULL.
    const given = [...plan.columns, ...plan.rowDomains]
    const nullOnly = plan.notNullColumns.flatMap(({ name: column, parameter }) => {
      const field = parameterFields[parameter - 1]?.names?.[0]
      return field && !given.some((item) => item.name === column) && !plan.nulls.includes(column)
        ? [{ column, value: member('params', field) }]
        : []
    })
    const values = go.composite(input, [
      ...given.map(({ name: column, value }) =>
        go.keyValue(
          goName(column),
          go.call(member('pgsidcheck', 'CheckInputOf'), [
            value,
            go.selector(go.composite(input, []), goName(column)),
          ]),
        ),
      ),
      ...plan.nulls.map((column) =>
        go.keyValue(
          goName(column),
          go.call(member('pgsidcheck', 'NullCheckValueOf'), [
            go.selector(go.composite(input, []), goName(column)),
          ]),
        ),
      ),
      ...nullOnly.map(({ column, value }) =>
        go.keyValue(
          goName(column),
          go.call(member('pgsidcheck', 'NullCheckValueWhen'), [
            value,
            go.selector(go.composite(input, []), goName(column)),
          ]),
        ),
      ),
    ])
    const filled = nullOnly.reduce<GoExpression>(
      (list, { column, value }) =>
        go.call(member('pgsidcheck', 'CheckFilledWhen'), [list, go.string(column), value]),
      go.composite(
        go.slice(id('string')),
        plan.filled.map((column) => go.string(column)),
      ),
    )
    return checked(
      go.call(
        member('pgsidcheck', `Read${goName(`${plan.table.schema}_${plan.table.name}`)}Checks`),
        [values, filled, ...plan.kept.map((column) => go.string(column))],
      ),
    )
  })
  const readStatements: GoStatement[] = [
    ...readings,
    ...(reads.length ? [rejected(go.call(member('pgsidcheck', 'CheckUnsent'), reads))] : []),
    ...(ordered.length || tableStatements.length
      ? [go.variable('reading', member('pgsidcheck', 'ParameterReading'))]
      : []),
    ...ordered,
  ]
  return go.function(
    name,
    parameters,
    results,
    [...inputChecks, ...readStatements, ...tableStatements, ...body],
    [field('q', go.pointer(id('Queries')))],
  )
}
