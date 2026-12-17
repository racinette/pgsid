import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { withGeneratedHeader } from '../generated-header.js'
import type { Config } from '../../config/schema.js'
import { go, printGoFile, type GoDeclaration, type GoExpression, type GoStatement } from './ast.js'
import { goNumericArtifacts } from './numeric.js'
import { goArrayUnionDimensions } from './type-mapping.js'
import type { ExpressionOutcomeSummary } from '../shared/expression-outcomes.js'

export type GoNulls = 'pointers' | 'structs'
export const goJsonNulls = (config: Config): GoNulls =>
  config.sql.codegen?.go?.jsonSchemas.nulls ?? config.sql.codegen?.go?.nulls ?? 'pointers'
export const usesGoNullStructs = (config: Config): boolean =>
  config.sql.codegen?.go?.nulls === 'structs' || goJsonNulls(config) === 'structs'
export const goNullsOutDir = (schemaOutDir: string): string => join(schemaOutDir, 'pgsid')
export const goNullsImportPath = (schemaImportPath: string): string =>
  posix.join(schemaImportPath.replace(/\/$/u, ''), 'pgsid')
// The package holding the CHECK readings a query output's statements share, beneath the output's
// root, where Go's internal rule lets the output's own packages, and none outside it, import it.
export const goCheckReadingImportPath = (helperImportPath: string): string =>
  helperImportPath.replace(/\/pgsid\/pgx$/u, '/internal/pgsidcheck')
export const goCheckReadingDirectory = (helperPath: string): string =>
  join(dirname(dirname(dirname(helperPath))), 'internal', 'pgsidcheck')
export const nullStruct = (
  kind: 'Null' | 'Undefined' | 'NullOrUndefined',
  type: GoExpression,
): GoExpression => go.index(go.selector(go.ident('pgsid'), kind), type)
export const runtimeSource = (
  name:
    | 'null.go'
    | 'null-pgx.go'
    | 'validation.go'
    | 'array.go'
    | 'temporal.go'
    | 'range.go'
    | 'json.go'
    | 'null-alias.go'
    | 'dimensions.go'
    | 'time.go'
    | 'geometry.go'
    | 'tsvector.go'
    | 'expression.go'
    | 'check.go'
    | 'vectors.go'
    | 'register.go',
): string => {
  // Beside the sources in a checkout; in `_go` beside the bundle, which the go tool skips.
  const source = new URL(`./assets/${name}`, import.meta.url)
  return readFileSync(
    existsSync(source) ? source : new URL(`./_go/${name}`, import.meta.url),
    'utf8',
  )
}
// The array dimension checks, copied whole into a package with their comments.
export const goArrayRuntimeFile = (packageName: string): string =>
  withGeneratedHeader(
    'go',
    runtimeSource('array.go').replace(/^package pgsidpgx\b/u, `package ${packageName}`),
  )
// The null wrappers' own package, beneath the pgsid package, which names the same types.
export const goNullWrappersImportPath = (nullsImportPath: string): string =>
  `${nullsImportPath}/null`
export const goNullArtifacts = (
  directory: string,
  nullsImportPath: string,
): { path: string; content: string }[] => [
  {
    path: join(directory, 'null', 'null.go'),
    content: printGoFile({
      package: 'null',
      imports: [],
      declarations: [],
      source: runtimeSource('null.go'),
    }),
  },
  {
    path: join(directory, 'null.go'),
    content: printGoFile({
      package: 'pgsid',
      imports: [{ path: goNullWrappersImportPath(nullsImportPath), alias: 'pgsidnull' }],
      declarations: [],
      source: runtimeSource('null-alias.go'),
    }),
  },
]
// The CHECK validators' inputs, results and the errors reading them reports.
export const goCheckValueTypes = [
  'CheckValue',
  'KnownCheckValue',
  'NullCheckValue',
  'CheckValueOf',
  'CheckValueOfNull',
  'CheckEvaluation',
  'NewCheckEvaluation',
  'NewFailedCheckEvaluation',
  'CheckInputError',
  'ParameterError',
  'ParameterReadingError',
  'NewParameterReadingError',
] as const
const goValueFiles = [
  { name: 'temporal.go', types: ['Timestamptz', 'Timestamp', 'Date', 'Interval'] },
  { name: 'check.go', types: goCheckValueTypes },
  { name: 'vectors.go', types: ['Oidvector', 'Int2vector'] },
  { name: 'range.go', types: ['Range', 'Multirange', 'Bound'] },
  { name: 'json.go', types: ['JSON'] },
  { name: 'time.go', types: ['Time', 'Timetz'] },
  { name: 'geometry.go', types: ['Point', 'Line', 'Lseg', 'Box', 'Path', 'Polygon', 'Circle'] },
  { name: 'tsvector.go', types: ['Tsvector'] },
  { name: 'dimensions.go', types: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'] },
  {
    name: 'expression.go',
    types: [
      'CheckFailure',
      'ExpressionFailure',
      'SQLError',
      'NewSQLError',
      'UndecidedDatabase',
      'NewUndecidedDatabase',
      'Unsupported',
      'NewUnsupported',
      'ConversionError',
      'NewConversionError',
      'CheckValidationFailure',
      'CheckViolation',
      'NewCheckViolation',
      'CheckEvaluationFailure',
      'NewCheckEvaluationFailure',
      'NotNullViolation',
      'NewNotNullViolation',
    ],
  },
] as const
// The pgsid package's value files holding the types generated Go names, each written once, and a
// file of its own for each set of array dimension counts named, so that renders naming different
// sets never write one file differently. An array interface is built from the dimension types.
// The null wrappers come with them where a name needs them, or where the caller asks for them.
const goSqlErrorCode = (name: string): string | null => {
  const match = /^(?:New)?SQLError([0-9A-Z]{5})$/u.exec(name)
  return match ? match[1]! : null
}

export function goFailureMembers(outcome: ExpressionOutcomeSummary): string[] {
  const members: string[] = []
  if (outcome.openSqlError) {
    members.push('SQLError')
  } else {
    for (const code of outcome.sqlCodes) members.push(`SQLError${code}`)
  }
  if (outcome.database) members.push('UndecidedDatabase')
  if (outcome.unsupported) members.push('Unsupported')
  if (outcome.conversion) members.push('ConversionError')
  return members
}

export function goFailureInterfaceName(outcome: ExpressionOutcomeSummary): string {
  const tags: string[] = []
  if (outcome.openSqlError) {
    tags.push('SQL')
  } else {
    for (const code of outcome.sqlCodes) tags.push(`SQL${code}`)
  }
  if (outcome.database) tags.push('Database')
  if (outcome.unsupported) tags.push('Unsupported')
  if (outcome.conversion) tags.push('Conversion')
  const joined = `Failure${tags.join('Or')}`
  if (joined.length <= 64) return joined
  const digest = createHash('sha256').update(tags.join(',')).digest('hex').slice(0, 12)
  return `FailureSet_${digest}`
}

export const goValueArtifacts = (
  directory: string,
  given: ReadonlySet<string>,
  importPath: string,
  nullWrappers = false,
  failures?: ReadonlyMap<string, readonly string[]>,
): { path: string; content: string }[] => {
  // The CHECK types name a result's value and failure.
  const names = goCheckValueTypes.some((name) => given.has(name))
    ? new Set([...given, 'Null', 'CheckFailure'])
    : given
  const unions = [...names].filter((name) => goArrayUnionDimensions(name) !== null).sort()
  const sqlCodes = [
    ...new Set([
      ...[...names].map(goSqlErrorCode).filter((c): c is string => c !== null),
      ...[...(failures?.values() ?? [])].flatMap((members) =>
        members.map(goSqlErrorCode).filter((c): c is string => c !== null),
      ),
    ]),
  ].sort()
  const failureEntries = [...(failures?.entries() ?? [])].sort(([a], [b]) => a.localeCompare(b))
  const needsExpressionBase = sqlCodes.length > 0 || failureEntries.length > 0
  return [
    ...(nullWrappers || ['Null', 'Undefined', 'NullOrUndefined'].some((name) => names.has(name))
      ? goNullArtifacts(directory, importPath)
      : []),
    ...(names.has('Numeric') ? goNumericArtifacts(directory, importPath) : []),
    ...goValueFiles
      .filter(
        (file) =>
          file.types.some((type) => names.has(type)) ||
          (file.name === 'dimensions.go' && unions.length > 0) ||
          (file.name === 'expression.go' && needsExpressionBase),
      )
      .map((file) => ({
        path: join(directory, file.name),
        content: printGoFile({
          package: 'pgsid',
          imports: [],
          declarations: [],
          source: runtimeSource(file.name),
        }),
      })),
    ...unions.map((name) => ({
      path: join(directory, `${name.toLowerCase()}.go`),
      content: printGoFile({
        package: 'pgsid',
        imports: [],
        declarations: goArrayUnionDeclarations(name),
      }),
    })),
    ...sqlCodes.map((code) => ({
      path: join(directory, `sql_error_${code.toLowerCase()}.go`),
      content: printGoFile({
        package: 'pgsid',
        imports: [],
        declarations: goSqlErrorDeclarations(code),
      }),
    })),
    ...failureEntries.map(([name, members]) => ({
      path: join(directory, `${name.toLowerCase()}.go`),
      content: printGoFile({
        package: 'pgsid',
        imports: [],
        declarations: goFailureInterfaceDeclarations(name, members),
      }),
    })),
  ]
}

const goSqlErrorDeclarations = (code: string): GoDeclaration[] => {
  const typeName = `SQLError${code}`
  return [
    go.type(typeName, go.struct([{ type: go.pointer(go.ident('SQLError')) }])),
    go.function(
      `New${typeName}`,
      [{ names: ['message'], type: go.ident('string') }],
      [{ type: go.pointer(go.ident(typeName)) }],
      [
        go.return(
          go.address(
            go.composite(go.ident(typeName), [
              go.keyValue(
                'SQLError',
                go.call(go.ident('NewSQLError'), [go.string(code), go.ident('message')]),
              ),
            ]),
          ),
        ),
      ],
    ),
    go.function(
      'Unwrap',
      [],
      [{ type: go.ident('error') }],
      [go.return(go.selector(go.ident('e'), 'SQLError'))],
      [{ names: ['e'], type: go.pointer(go.ident(typeName)) }],
    ),
  ]
}

const goFailureInterfaceDeclarations = (
  name: string,
  members: readonly string[],
): GoDeclaration[] => {
  const marker = `is${name}`
  const closedCodes = members.map(goSqlErrorCode).filter((code): code is string => code !== null)
  const narrowBody: GoStatement[] = [
    go.if(go.equal(go.ident('err'), go.ident('nil')), [go.return(go.ident('nil'))]),
    ...(closedCodes.length > 0
      ? [
          go.if(
            go.ident('ok'),
            closedCodes.map((code) =>
              go.if(
                go.equal(go.call(go.selector(go.ident('sqlErr'), 'SQLState')), go.string(code)),
                [
                  go.return(
                    go.call(go.ident(`NewSQLError${code}`), [
                      go.call(go.selector(go.ident('sqlErr'), 'Message')),
                    ]),
                  ),
                ],
              ),
            ),
            go.assign([go.ident('sqlErr'), go.ident('ok')], [go.parsed('err.(*SQLError)')]),
          ),
        ]
      : []),
    go.if(
      go.ident('ok'),
      [go.return(go.ident('narrowed'))],
      go.assign([go.ident('narrowed'), go.ident('ok')], [go.parsed(`err.(${name})`)]),
    ),
    go.expression(
      go.call(go.ident('panic'), [
        go.parsed('"pgsid: unexpected expression failure: " + err.Error()'),
      ]),
    ),
  ]
  return [
    go.type(
      name,
      go.interface([
        { type: go.ident('ExpressionFailure') },
        { names: [marker], type: go.functionType([], []) },
      ]),
    ),
    ...members.map((member) =>
      go.function(marker, [], [], [], [{ type: go.pointer(go.ident(member)) }]),
    ),
    go.function(
      `Narrow${name}`,
      [{ names: ['err'], type: go.ident('ExpressionFailure') }],
      [{ type: go.ident(name) }],
      narrowBody,
    ),
  ]
}

// An array of one of several dimension counts: a sealed interface over its element type that the
// array of each count implements. Its method takes the element type, so that an array of other
// elements is not one.
const goArrayUnionDeclarations = (name: string): GoDeclaration[] => {
  const element = go.ident('T')
  const typeParams = [{ names: ['T'], type: go.any() }]
  const method = `${name[0]!.toLowerCase()}${name.slice(1)}`
  return [
    go.type(
      name,
      go.interface([{ names: [method], type: go.functionType([{ type: element }], []) }]),
      typeParams,
    ),
    ...name
      .slice('Array'.length)
      .split('Or')
      .map((count) =>
        go.function(
          method,
          [{ type: element }],
          [],
          [],
          [{ type: go.index(go.ident(`D${count}`), element) }],
        ),
      ),
  ]
}

export const hasNullStruct = (type: GoExpression): boolean => {
  if (
    type.kind === 'index' &&
    type.left.kind === 'selector' &&
    type.left.left.kind === 'ident' &&
    type.left.left.name === 'pgsid'
  )
    return true
  return Object.values(type).some((value: unknown) => {
    if (Array.isArray(value))
      return value.some(
        (item: unknown) =>
          typeof item === 'object' &&
          item !== null &&
          'type' in item &&
          hasNullStruct((item as { type: GoExpression }).type),
      )
    return (
      typeof value === 'object' &&
      value !== null &&
      'kind' in value &&
      hasNullStruct(value as GoExpression)
    )
  })
}
