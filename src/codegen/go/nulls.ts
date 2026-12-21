import { createHash } from 'node:crypto'
import { dirname, join, posix } from 'node:path'
import { withGeneratedHeader } from '../generated-header.js'
import type { Config } from '../../config/schema.js'
import { go, printGoFile, type GoDeclaration, type GoExpression, type GoStatement } from './ast.js'
import { goBindingPackage } from './binding.js'
import { goRuntimeModule, runtimeSource } from './runtime-source.js'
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
// The array dimension checks, copied whole into a package with their comments.
export const goArrayRuntimeFile = (packageName: string): string =>
  withGeneratedHeader(
    'go',
    runtimeSource('array.go').replace(/^package pgsidpgx\b/u, `package ${packageName}`),
  )
// The null wrappers' own package in the runtime module, which names no driver.
export const goNullWrappersImportPath = `${goRuntimeModule}/null`
// The package of a project's own declarations, beneath its value directory, and the name
// generated files import it by: the binding's package, whose own name a query's executor takes.
export const goProjectPackage = goBindingPackage
export const goProjectAlias = 'pgsiddb'
export const goProjectDirectory = (valueDirectory: string): string =>
  join(valueDirectory, goProjectPackage)
export const goProjectImportPath = (valueImportPath: string): string =>
  `${valueImportPath}/${goProjectPackage}`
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

// The runtime package's failures an expression's failure can be other than an error of one
// SQLSTATE, each of which a project's package wraps under the runtime's name for it.
const goFailureKinds = ['SQLError', 'UndecidedDatabase', 'Unsupported', 'ConversionError'] as const
const isFailureKind = (name: string): boolean =>
  (goFailureKinds as readonly string[]).includes(name)

const runtimeMember = (name: string): GoExpression => go.selector(go.ident('pgsid'), name)
const projectFile = (declarations: GoDeclaration[]): string =>
  printGoFile({
    package: goProjectPackage,
    imports: [{ alias: 'pgsid', path: goRuntimeModule }],
    declarations,
  })

/**
 * The files of a project's package that declare what generated Go names there, each written once
 * and the same by every render that names it: the error of one SQLSTATE, the failures of the
 * runtime package as the project's interfaces hold them, and each sealed interface of an
 * expression's failures.
 */
export const goValueArtifacts = (
  valueDirectory: string,
  given: ReadonlySet<string>,
  failures?: ReadonlyMap<string, readonly string[]>,
): { path: string; content: string }[] => {
  const directory = goProjectDirectory(valueDirectory)
  const members = [...(failures?.values() ?? [])].flat()
  const sqlCodes = [
    ...new Set([...given, ...members].map(goSqlErrorCode).filter((c): c is string => c !== null)),
  ].sort()
  const kinds = goFailureKinds.filter((kind) => members.includes(kind))
  const failureEntries = [...(failures?.entries() ?? [])].sort(([a], [b]) => a.localeCompare(b))
  return [
    ...sqlCodes.map((code) => ({
      path: join(directory, `sql_error_${code.toLowerCase()}.go`),
      content: projectFile(goSqlErrorDeclarations(code)),
    })),
    ...kinds.map((kind) => ({
      path: join(directory, `failure_kind_${kind.toLowerCase()}.go`),
      content: projectFile(goFailureKindDeclarations(kind)),
    })),
    ...failureEntries.map(([name, own]) => ({
      path: join(directory, `${name.toLowerCase()}.go`),
      content: projectFile(goFailureInterfaceDeclarations(name, own)),
    })),
  ]
}

const goSqlErrorDeclarations = (code: string): GoDeclaration[] => {
  const typeName = `SQLError${code}`
  return [
    go.type(typeName, go.struct([{ type: go.pointer(runtimeMember('SQLError')) }])),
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
                go.call(runtimeMember('NewSQLError'), [go.string(code), go.ident('message')]),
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

// A failure of the runtime package as a project's sealed interfaces hold it: Go lets a package
// give a method to its own types only, and each interface is sealed by a method of its own.
const goFailureKindDeclarations = (kind: string): GoDeclaration[] => [
  go.type(kind, go.struct([{ type: go.pointer(runtimeMember(kind)) }])),
  // Unwraps to the runtime package's failure, which unwraps on to whatever error it holds.
  go.function(
    'Unwrap',
    [],
    [{ type: go.ident('error') }],
    [go.return(go.selector(go.ident('e'), kind))],
    [{ names: ['e'], type: go.pointer(go.ident(kind)) }],
  ),
]

const goFailureInterfaceDeclarations = (
  name: string,
  members: readonly string[],
): GoDeclaration[] => {
  const marker = `is${name}`
  const closedCodes = members.map(goSqlErrorCode).filter((code): code is string => code !== null)
  const wrapped = (kind: string): GoStatement =>
    go.return(go.address(go.composite(go.ident(kind), [go.keyValue(kind, go.ident('failure'))])))
  const sqlArms: GoStatement[] = [
    ...closedCodes.map((code) =>
      go.if(go.equal(go.call(go.selector(go.ident('failure'), 'SQLState')), go.string(code)), [
        go.return(
          go.call(go.ident(`NewSQLError${code}`), [
            go.call(go.selector(go.ident('failure'), 'Message')),
          ]),
        ),
      ]),
    ),
    ...(members.includes('SQLError') ? [wrapped('SQLError')] : []),
  ]
  const kindArm = (kind: string, body: GoStatement[]): GoStatement =>
    go.if(
      go.ident('ok'),
      body,
      go.assign([go.ident('failure'), go.ident('ok')], [go.parsed(`err.(*pgsid.${kind})`)]),
    )
  const narrowBody: GoStatement[] = [
    go.if(go.equal(go.ident('err'), go.ident('nil')), [go.return(go.ident('nil'))]),
    ...(sqlArms.length ? [kindArm('SQLError', sqlArms)] : []),
    ...goFailureKinds
      .filter((kind) => kind !== 'SQLError' && members.includes(kind))
      .map((kind) => kindArm(kind, [wrapped(kind)])),
    go.expression(
      go.call(go.ident('panic'), [
        go.parsed('"pgsid: unexpected expression failure: " + err.Error()'),
      ]),
    ),
  ]
  for (const member of members)
    if (goSqlErrorCode(member) === null && !isFailureKind(member))
      throw new Error(`pgsid: ${member} is no failure a Go interface holds`)
  return [
    go.type(
      name,
      go.interface([
        { type: runtimeMember('ExpressionFailure') },
        { names: [marker], type: go.functionType([], []) },
      ]),
    ),
    ...members.map((member) =>
      go.function(marker, [], [], [], [{ type: go.pointer(go.ident(member)) }]),
    ),
    go.function(
      `Narrow${name}`,
      [{ names: ['err'], type: runtimeMember('ExpressionFailure') }],
      [{ type: go.ident(name) }],
      narrowBody,
    ),
  ]
}

// An array of one of several dimension counts: a sealed interface over its element type that the
// array of each count implements. Its method takes the element type, so that an array of other
// elements is not one.
export const goArrayUnionDeclarations = (name: string): GoDeclaration[] => {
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
