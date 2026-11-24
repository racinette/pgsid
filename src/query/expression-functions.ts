import type { Node } from 'libpg-query'
import { parseSql } from '../ast.js'
import type { DescribedShape, DescribedType } from '../contract-gate.js'
import { builtinCast } from '../postgres/builtins/inventory.js'
import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { BinaryTypes } from '../sql-semantics/expressions.js'
import {
  callsAreImmutable,
  namesReachBuiltins,
  valueBinding,
  type NameResolution,
} from './expression-evaluation.js'

// An expression function as the generated code evaluates it: the value's text as the server would
// send it, computed from the parameters' texts as the server would receive them. Each input is a
// parameter's text, named `$<number>`, so every target reaches the evaluator through the same
// codecs its queries use.
export interface ExpressionFunction {
  expression: EvalBoolExpression
  inputs: readonly string[]
  // The type the expression binds to, before it is rendered as text.
  type: string
}

export type ExpressionFunctionBinding =
  { kind: 'bound'; function: ExpressionFunction } | { kind: 'refused'; reason: string }

// An expression function as a driver exchanging binary values evaluates it: the bytes the
// value's send function writes, computed from the parameters as their receive functions read
// them. Each input is the value a parameter's receive function returns, named `$<number>`; a
// domain's receive function reads its base type's form, so the input is of the base type and
// the expression casts it to the domain, which checks it as the server does.
export interface BinaryExpressionFunction {
  expression: EvalBoolExpression
  inputs: readonly string[]
  // The type the expression binds to, before its send function writes it.
  type: string
  parameters: readonly BinaryExpressionParameter[]
}

export interface BinaryExpressionParameter {
  number: number
  // The type the parameter's receive function reads, a domain's base type for a domain.
  type: DescribedType
}

export type BinaryExpressionFunctionBinding =
  { kind: 'bound'; function: BinaryExpressionFunction } | { kind: 'refused'; reason: string }

// Both forms, each refused or bound on its own: a target reads the form its driver exchanges.
export interface ExpressionFunctionBindings {
  text: ExpressionFunctionBinding
  binary: BinaryExpressionFunctionBinding
}

// The server sends a value as its type's output function writes it. A cast to text writes the
// same text unless the catalog casts the type through a function of its own, which may write
// another: a boolean's reads true where its output reads t, and a blank-padded string's drops the
// padding its output keeps. A boolean is rendered as its output writes it; any other type cast
// through a function is refused.
const castThroughFunction = (type: string): string | null => {
  const cast = builtinCast(type, 'pg_catalog.text')
  return cast?.method === 'f' ? (cast.implementation ?? 'a function') : null
}

export async function bindExpressionFunction(
  stmt: Node,
  parameterTypes: readonly string[] | undefined,
  names: NameResolution,
): Promise<ExpressionFunctionBinding> {
  const root = (stmt as { SelectStmt?: { targetList?: { ResTarget?: { val?: unknown } }[] } })
    .SelectStmt?.targetList?.[0]?.ResTarget?.val
  if (root === undefined) return { kind: 'refused', reason: 'it is not a single expression' }
  const numbers = new Set<number>()
  collectParameters(root, numbers)
  const typeNames = new Map<number, unknown>()
  for (const number of numbers) {
    const spelled = parameterTypes?.[number - 1]
    if (spelled === undefined)
      return { kind: 'refused', reason: `the type of parameter $${number} is unknown` }
    typeNames.set(number, await typeNameNode(spelled))
  }
  const columns = [...numbers].map((number) => ({
    name: `$${number}`,
    typeName: 'pg_catalog.text',
    // A parameter's text takes the database's collation, which is never nondeterministic.
    collationIsC: false,
    collationIsDefault: true,
    collationDeterministic: true,
    isRowType: false,
  }))
  const { bind, typeOf } = valueBinding(columns)
  const typed = withParameterTexts(root, typeNames)
  if (!namesReachBuiltins(typed, names, typeOf))
    return {
      kind: 'refused',
      reason: 'it calls a routine or operator the search path resolves outside pg_catalog',
    }
  let value: ReturnType<typeof bind>
  try {
    value = bind(typed, names)
  } catch (error) {
    return { kind: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (value.expression.kind === 'uncertain' || value.type === null)
    return { kind: 'refused', reason: 'the evaluator does not support every part of it' }
  if (!callsAreImmutable(value.expression))
    return {
      kind: 'refused',
      reason:
        'it calls a routine that is not immutable, so its value depends on the database or the session',
    }
  const castFunction = value.type === 'pg_catalog.bool' ? null : castThroughFunction(value.type)
  if (castFunction)
    return {
      kind: 'refused',
      reason: `a ${value.type} value's cast to text runs ${castFunction}, whose text can differ from what the server sends`,
    }
  const rendered = await renderedAsText(typed, value.type === 'pg_catalog.bool')
  let text: ReturnType<typeof bind>
  try {
    text = bind(rendered, names)
  } catch (error) {
    return { kind: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (text.expression.kind === 'uncertain' || text.type !== 'pg_catalog.text')
    return { kind: 'refused', reason: `its ${value.type} value cannot be rendered as text` }
  return {
    kind: 'bound',
    function: { expression: text.expression, inputs: text.inputs, type: value.type },
  }
}

export async function bindBinaryExpressionFunction(
  stmt: Node,
  description: DescribedShape,
  names: NameResolution,
): Promise<BinaryExpressionFunctionBinding> {
  const root = (stmt as { SelectStmt?: { targetList?: { ResTarget?: { val?: unknown } }[] } })
    .SelectStmt?.targetList?.[0]?.ResTarget?.val
  if (root === undefined) return { kind: 'refused', reason: 'it is not a single expression' }
  const types = new Map((description.types ?? []).map((type) => [type.oid, type]))
  const numbers = new Set<number>()
  collectParameters(root, numbers)
  const parameters: BinaryExpressionParameter[] = []
  const domains = new Map<number, unknown>()
  for (const number of [...numbers].sort((left, right) => left - right)) {
    const spelled = description.parameterTypes?.[number - 1]
    let type = types.get(description.parameterTypeOids?.[number - 1] ?? -1)
    if (spelled === undefined || type === undefined)
      return { kind: 'refused', reason: `the type of parameter $${number} is unknown` }
    if (type.kind === 'domain') {
      domains.set(number, await typeNameNode(spelled))
      const seen = new Set<number>()
      while (type?.kind === 'domain' && !seen.has(type.oid)) {
        seen.add(type.oid)
        type = types.get(type.base)
      }
      if (type === undefined)
        return { kind: 'refused', reason: `the base type of parameter $${number} is unknown` }
    }
    parameters.push({ number, type })
  }
  const columns = parameters.map(({ number, type }) => ({
    name: `$${number}`,
    typeName: type.name,
    typeOid: type.oid,
    collationIsC: false,
    collationIsDefault: true,
    collationDeterministic: true,
    isRowType: type.kind === 'composite',
  }))
  const { bind, typeOf } = valueBinding(columns)
  const typed = withParameterColumns(root, domains)
  if (!namesReachBuiltins(typed, names, typeOf))
    return {
      kind: 'refused',
      reason: 'it calls a routine or operator the search path resolves outside pg_catalog',
    }
  let value: ReturnType<typeof bind>
  try {
    value = bind(typed, names)
  } catch (error) {
    return { kind: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (value.expression.kind === 'uncertain' || value.type === null)
    return { kind: 'refused', reason: 'the evaluator does not support every part of it' }
  if (!callsAreImmutable(value.expression))
    return {
      kind: 'refused',
      reason:
        'it calls a routine that is not immutable, so its value depends on the database or the session',
    }
  const described = types.get(description.columnTypeOids?.[0] ?? -1)
  const send = described?.send ? callableName(described.send) : null
  if (!described || !send)
    return {
      kind: 'refused',
      reason: `a ${value.type} value has no binary output for the server to send`,
    }
  if (send.schema !== 'pg_catalog')
    return {
      kind: 'refused',
      reason: `a ${value.type} value is sent by ${send.schema}.${send.name}`,
    }
  const sent = {
    FuncCall: {
      funcname: [{ String: { sval: send.schema } }, { String: { sval: send.name } }],
      args: [typed],
      funcformat: 'COERCE_EXPLICIT_CALL',
    },
  }
  let bytes: ReturnType<typeof bind>
  try {
    bytes = bind(sent, names)
  } catch (error) {
    return { kind: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (bytes.expression.kind === 'uncertain' || bytes.type !== 'pg_catalog.bytea')
    return { kind: 'refused', reason: `the evaluator cannot write a ${value.type} value's bytes` }
  const written = bytes.expression.kind === 'eval-scalar' ? bytes.expression.expression : null
  const named = binaryTypes(described.oid, types)
  const expression: EvalBoolExpression =
    written?.kind === 'call' && written.call.kind !== 'cast' && named
      ? {
          kind: 'eval-scalar',
          expression: { ...written, call: { ...written.call, binaryTypes: named } },
        }
      : bytes.expression
  return {
    kind: 'bound',
    function: { expression, inputs: bytes.inputs, type: value.type, parameters },
  }
}

// The types a value's bytes name: an array's element type and a record's field types, by the
// OIDs of the catalog rows the statement reaches. A domain is named by its own OID, as the server
// names an element or a field's declared type, and its base type's elements or fields follow.
const binaryTypes = (
  oid: number,
  types: ReadonlyMap<number, DescribedType>,
  seen: ReadonlySet<number> = new Set(),
): BinaryTypes | undefined => {
  let type = types.get(oid)
  const visited = new Set(seen)
  while (type?.kind === 'domain' && !visited.has(type.oid)) {
    visited.add(type.oid)
    type = types.get(type.base)
  }
  if (!type || visited.has(type.oid)) return undefined
  visited.add(type.oid)
  if (type.kind === 'array') return { oid, element: binaryTypes(type.element, types, visited) }
  if (type.kind === 'composite')
    return { oid, fields: type.fields.map((field) => binaryTypes(field.type, types, visited)) }
  return { oid }
}

// The schema and name of a callable an inventory key names.
const callableName = (key: string): { schema: string; name: string } | null => {
  const names = key.slice(key.indexOf(':') + 1, key.indexOf('](') + 1)
  try {
    const [schema, name] = JSON.parse(names) as [string, string]
    return { schema, name }
  } catch {
    return null
  }
}

// Each parameter becomes the input its receive function fills, cast to its domain where it has
// one.
const withParameterColumns = (node: unknown, domains: ReadonlyMap<number, unknown>): unknown => {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => withParameterColumns(child, domains))
  const parameter = (node as { ParamRef?: { number?: number } }).ParamRef
  if (parameter?.number !== undefined) {
    const column = { ColumnRef: { fields: [{ String: { sval: `$${parameter.number}` } }] } }
    const domain = domains.get(parameter.number)
    return domain === undefined ? column : { TypeCast: { arg: column, typeName: domain } }
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [key, withParameterColumns(child, domains)]),
  )
}

const collectParameters = (node: unknown, numbers: Set<number>): void => {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.forEach((child) => collectParameters(child, numbers))
  const parameter = (node as { ParamRef?: { number?: number } }).ParamRef
  if (parameter?.number !== undefined) numbers.add(parameter.number)
  for (const child of Object.values(node)) collectParameters(child, numbers)
}

// Each parameter becomes its text cast to the type PostgreSQL resolved for it, which is what the
// server does with a parameter sent as text.
const withParameterTexts = (node: unknown, typeNames: ReadonlyMap<number, unknown>): unknown => {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => withParameterTexts(child, typeNames))
  const parameter = (node as { ParamRef?: { number?: number } }).ParamRef
  if (parameter?.number !== undefined)
    return {
      TypeCast: {
        arg: { ColumnRef: { fields: [{ String: { sval: `$${parameter.number}` } }] } },
        typeName: typeNames.get(parameter.number),
      },
    }
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [key, withParameterTexts(child, typeNames)]),
  )
}

const typeNameNode = async (spelled: string): Promise<unknown> =>
  ((await selectedExpression(`NULL::${spelled}`)) as { TypeCast: { typeName: unknown } }).TypeCast
    .typeName

// A boolean is rendered as its output function writes it, t or f.
const renderedAsText = async (node: unknown, boolean: boolean): Promise<unknown> => {
  if (!boolean) {
    const cast = (await selectedExpression('CAST(NULL AS pg_catalog.text)')) as {
      TypeCast: Record<string, unknown>
    }
    return { TypeCast: { ...cast.TypeCast, arg: node } }
  }
  const choice = (await selectedExpression(
    "CASE NULL::pg_catalog.bool WHEN true THEN 't' WHEN false THEN 'f' END",
  )) as { CaseExpr: Record<string, unknown> }
  return { CaseExpr: { ...choice.CaseExpr, arg: node } }
}

const selectedExpression = async (sql: string): Promise<unknown> => {
  const parsed = (await parseSql(`SELECT ${sql}`)) as unknown as {
    stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
  }
  return parsed.stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val
}
