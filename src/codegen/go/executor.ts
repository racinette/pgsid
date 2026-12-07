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
import { goRowGroupLocal } from './row-groups.js'
import { goName } from './names.js'
import { inParameterOrder, type CheckInputPlan } from '../shared/check-inputs.js'

// A write's CHECK inputs, with each parameter of a column whose domain has CHECKs, as that
// domain's checks take it, with the name a value its type cannot read is reported by. The table's
// inputs may be none where only its domains' checks take a parameter.
export interface GoCheckInputPlan extends CheckInputPlan {
  columns: readonly { name: string; parameter: number; value: GoExpression }[]
  domains: readonly { domain: DomainInfo; parameter: number; name: string; value: GoExpression }[]
}

const id = go.ident
const field = (name: string, type: ReturnType<typeof id>): GoField => ({ names: [name], type })
const result = (type: ReturnType<typeof id>): GoField => ({ type })
const member = (value: string, name: string) => go.selector(id(value), name)

export function renderGoExecutorInterface(catalog?: CatalogSnapshot, structs = false): string {
  const parameters = [
    field('ctx', member('context', 'Context')),
    field('sql', id('string')),
    field('args', go.ellipsis(go.any())),
  ]
  const names = [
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
  const registration = names.length
    ? [
        go.variable('names', go.slice(id('string'))),
        go.assign(
          [id('err')],
          [
            go.call(
              go.selector(
                go.call(member('conn', 'QueryRow'), [
                  id('ctx'),
                  go.string(`WITH requested AS (
  SELECT to_regtype(name)::oid AS oid FROM unnest($1::text[]) AS name
)
SELECT ARRAY(
  SELECT n.nspname || '.' || t.typname
  FROM pg_catalog.pg_type AS t
  JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
  WHERE t.oid IN (SELECT oid FROM requested)
     OR t.oid IN (
       SELECT base.typarray FROM pg_catalog.pg_type AS base
       JOIN requested ON requested.oid = base.oid
     )
  ORDER BY n.nspname, t.typname
)`),
                  go.composite(go.slice(id('string')), names.map(go.string)),
                ]),
                'Scan',
              ),
              [go.address(id('names'))],
            ),
          ],
        ),
        go.if(go.notEqual(id('err'), id('nil')), [go.return(id('err'))]),
        go.assign(
          [id('types'), id('err')],
          [go.call(member('conn', 'LoadTypes'), [id('ctx'), id('names')])],
        ),
        go.if(go.notEqual(id('err'), id('nil')), [go.return(id('err'))]),
        go.expression(
          go.call(go.selector(go.call(member('conn', 'TypeMap')), 'RegisterTypes'), [id('types')]),
        ),
        go.return(id('nil')),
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
  // A domain parameter meets its domain's checks first, as the server reads it through the
  // domain's input; the domain's validation reports a violation naming that domain. That input
  // reads the base type before any check, so a value it cannot read fails as the parameter.
  const domainStatements = inParameterOrder(checkInputs.flatMap((plan) => plan.domains)).map(
    ({ domain, name: parameter, value }) => {
      const domainName = goName(`${domain.schema}_${domain.name}`)
      return rejected(
        go.call(member('pgsidpgx', 'CheckParameter'), [
          go.string(parameter),
          go.call(member('pgsidpgx', `Validate${domainName}DomainChecks`), [
            go.composite(member('pgsidpgx', `${domainName}CheckInput`), [
              go.keyValue('Value', go.call(member('pgsidpgx', 'KnownCheckValue'), [value])),
            ]),
          ]),
        ]),
      )
    },
  )
  // A table's checks given none of its columns decide nothing, nor those of a row whose relation
  // only the stored data decides, as the server names that relation in a violation and runs its
  // checks.
  const tableStatements: GoStatement[] = checkInputs.flatMap((plan) => {
    if (!plan.columns.length || plan.relation === 'stored') return []
    const values = go.composite(
      member('pgsidpgx', `${goName(`${plan.table.schema}_${plan.table.name}`)}CheckInput`),
      plan.columns.map(({ name: column, value }) =>
        go.keyValue(goName(column), go.call(member('pgsidpgx', 'KnownCheckValue'), [value])),
      ),
    )
    const validation = go.call(
      member('pgsidpgx', `Validate${goName(`${plan.table.schema}_${plan.table.name}`)}Checks`),
      [values],
    )
    // A row routed to a partition its parameters do not decide may violate a check every
    // partition shares, which the server reports naming the partition.
    return [
      rejected(
        plan.table.relkind === 'p'
          ? go.call(member('pgsidpgx', 'CheckRejection'), [validation])
          : validation,
      ),
    ]
  })
  return go.function(
    name,
    parameters,
    results,
    [...inputChecks, ...domainStatements, ...tableStatements, ...body],
    [field('q', go.pointer(id('Queries')))],
  )
}
