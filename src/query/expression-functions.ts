import type { Node } from 'libpg-query'
import { parseSql } from '../ast.js'
import type { DomainInfo } from '../catalog/types.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'
import type { DescribedShape, DescribedType } from '../contract-gate.js'
import { builtinCallable, builtinCast } from '../postgres/builtins/inventory.js'
import { typeCollation, type CheckColumn } from '../sql-semantics/catalog-check-binder.js'
import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
import { catalogScalarType, type BinaryTypes } from '../sql-semantics/expressions.js'
import { createEvaluatorEngine, type EvaluatorEngine } from './constant-engine.js'
import {
  callsAreImmutable,
  namesReachBuiltins,
  planBound,
  valueBinding,
  type NameResolution,
} from './expression-evaluation.js'
import { computedFirst, renderedExpression, typedNull } from './planned-expression.js'

// An expression function as the generated code evaluates it: the value's text as the server would
// send it, computed from the parameters' texts as the server would receive them. Each input is a
// parameter's text, named `$<number>`, so every target reaches the evaluator through the same
// codecs its queries use.
export interface ExpressionFunction {
  planning: ExpressionPlanning
  inputs: readonly string[]
  // The type the expression binds to, before it is rendered as text.
  type: string
}

// What the server computes for an entry, prepared once and planned the way a generic plan plans
// it: each parameter is a Param, never a constant, since a generated function holds for every
// argument. The value is bound over the parameters as the server's Params, with and without the
// parse facts the planner's simplification reads; the rendering, the text or bytes the server
// sends, over the same parameters. Each parameter is read from the input the generated code
// passes as the server reads it when it binds the statement, in parameter order. `unplanned`
// says why the value could not be bound over Params.
export type ExpressionPlanning =
  | {
      readonly kind: 'planned'
      readonly value: EvalBoolExpression
      readonly withFacts: EvalBoolExpression
      readonly rendered: EvalBoolExpression
      readonly renderedType: string
      readonly parameters: readonly { readonly name: string; readonly read: EvalExpression }[]
      readonly domains: readonly DomainInfo[]
    }
  | { readonly kind: 'unplanned'; readonly renderedType: string; readonly reason: string }

export type ExpressionFunctionBinding =
  { kind: 'bound'; function: ExpressionFunction } | { kind: 'refused'; reason: string }

// An expression function as a driver exchanging binary values evaluates it: the bytes the
// value's send function writes, computed from the parameters as their receive functions read
// them. Each input is the value a parameter's receive function returns, named `$<number>`; a
// domain's receive function reads its base type's form, so the input is of the base type and
// the expression casts it to the domain, which checks it as the server does.
export interface BinaryExpressionFunction {
  planning: ExpressionPlanning
  inputs: readonly string[]
  // The type the expression binds to, before its send function writes it.
  type: string
  parameters: readonly BinaryExpressionParameter[]
  domainReads: readonly BinaryDomainRead[]
}

// A domain a parameter is, or holds inside an array, a record, a range or a multirange: the
// server receives such a value with domain_recv, which plans the domain's checks, then calls the
// base type's receive function, then checks the value; so the generated code checks each one it
// reads as `read` does, the value `$value` of the domain's base type cast to the domain, which
// plans the checks before it reads the value.
export interface BinaryDomainRead {
  oid: number
  read: EvalExpression
  // The evaluator's type of the domain's value.
  type: string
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
  description: DescribedShape,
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
  const value = bind(typed, names)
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
  const text = bind(rendered, names)
  if (text.expression.kind === 'uncertain' || text.type !== 'pg_catalog.text')
    return { kind: 'refused', reason: `its ${value.type} value cannot be rendered as text` }
  // The server reads a parameter sent as text through its type's input function.
  const reads = new Map<number, unknown>()
  for (const number of numbers)
    reads.set(number, {
      TypeCast: {
        arg: { ColumnRef: { fields: [{ String: { sval: `$${number}` } }] } },
        typeName: typeNames.get(number),
      },
    })
  const planning = await parameterPlanning(
    root,
    numbers,
    { columns, reads },
    description,
    names,
    { type: value.type, renderedType: 'pg_catalog.text' },
    (tree) => renderedAsText(tree, value.type === 'pg_catalog.bool'),
  )
  return {
    kind: 'bound',
    function: { planning, inputs: text.inputs, type: value.type },
  }
}

// The name the binder reads a parameter's type by. An array of an enum or a domain has no type of
// its own to the binder, which reads it as its element's name followed by [], as format_type
// names it; under the array type's own name it binds nothing.
const parameterTypeName = (
  type: DescribedType,
  types: ReadonlyMap<number, DescribedType>,
): string => {
  const element = type.kind === 'array' ? types.get(type.element) : undefined
  return element?.kind === 'enum' || element?.kind === 'domain' ? `${element.name}[]` : type.name
}

// A parameter as a column holding the server's Param: of the type the server resolved for it,
// with no type modifier and its type's collation, as parse analysis gives a Param.
function parameterColumn(
  number: number,
  type: DescribedType,
  types: ReadonlyMap<number, DescribedType>,
  domains: readonly DomainInfo[],
): CheckColumn {
  const domain = type.kind === 'domain' ? domains.find((item) => item.oid === type.oid) : undefined
  let collated: DescribedType | undefined = type
  while (collated?.kind === 'array') collated = types.get(collated.element)
  const fact = collated === undefined ? null : typeCollation(catalogScalarType(collated.name))
  const named = fact?.form === 'named' ? fact.names : null
  const own =
    domain !== undefined
      ? {
          collationIsC: domain.collationIsC === true,
          collationIsDefault: domain.collationIsDefault !== false,
          collationDeterministic: domain.collationDeterministic !== false,
          ...(typeof domain.collationOid === 'number' ? { collationOid: domain.collationOid } : {}),
        }
      : {
          collationIsC: named?.[0] === 'pg_catalog' && named[1] === 'C',
          collationIsDefault: named === null || named[1] === 'default',
          collationDeterministic: true,
        }
  return {
    name: `$${number}`,
    typeName: parameterTypeName(type, types),
    typeOid: type.oid,
    typeMod: -1,
    isRowType: type.kind === 'composite' || domain?.isRowType === true,
    parameter: true,
    ...own,
  }
}

// The planning of an entry over its parameters as Params, given how each parameter is read from
// the generated code's input over `reading.columns`, and how the value is rendered.
async function parameterPlanning(
  root: unknown,
  numbers: ReadonlySet<number>,
  reading: {
    readonly columns: readonly CheckColumn[]
    readonly reads: ReadonlyMap<number, unknown>
  },
  description: DescribedShape,
  names: NameResolution,
  value: { readonly type: string; readonly renderedType: string },
  render: (tree: unknown) => unknown,
  rendering: (rendered: EvalBoolExpression) => EvalBoolExpression = (rendered) => rendered,
): Promise<ExpressionPlanning> {
  const unplanned = (reason: string): ExpressionPlanning => ({
    kind: 'unplanned',
    renderedType: value.renderedType,
    reason,
  })
  const types = new Map((description.types ?? []).map((type) => [type.oid, type]))
  const domains = names.valueBindingCatalog().domains ?? []
  const ordered = [...numbers].sort((left, right) => left - right)
  const columns: CheckColumn[] = []
  for (const number of ordered) {
    const type = types.get(description.parameterTypeOids?.[number - 1] ?? -1)
    if (type === undefined) return unplanned(`the type of parameter $${number} is not described`)
    columns.push(parameterColumn(number, type, types, domains))
  }
  const asParams = valueBinding(columns)
  const fromInputs = valueBinding(reading.columns)
  const tree = withParameterColumns(root, new Map())
  const plain = asParams.bind(tree, names)
  const withFacts = asParams.bindWithFacts(tree, names)
  if (plain.type !== value.type || withFacts.type !== value.type)
    return unplanned('its value bound over its parameters has another type')
  const rendered = asParams.bind(await render(tree), names)
  if (rendered.type !== value.renderedType || rendered.expression.kind === 'uncertain')
    return unplanned('its value bound over its parameters cannot be rendered')
  const parameters: { name: string; read: EvalExpression }[] = []
  for (const number of ordered) {
    const name = `$${number}`
    const param = asParams.bind({ ColumnRef: { fields: [{ String: { sval: name } }] } }, names)
    const read = fromInputs.bind(reading.reads.get(number), names)
    if (param.type === null || read.type !== param.type || read.expression.kind !== 'eval-scalar')
      return unplanned(`parameter ${name} is not read as the type it binds to`)
    parameters.push({ name, read: read.expression.expression })
  }
  return {
    kind: 'planned',
    value: plain.expression,
    withFacts: withFacts.expression,
    rendered: rendering(rendered.expression),
    renderedType: value.renderedType,
    parameters,
    domains,
  }
}

// The engines expression functions are planned with, one per declared context: what one learns
// of a closed expression holds for every later one.
const planningEngines = new Map<string, EvaluatorEngine>()

// What a generated function evaluates for an entry under the context it declares: `reads`, what
// the server reads of each parameter when it binds the statement, before it plans or runs
// anything, each read an entry of its own, in parameter order, so that a parameter it cannot read
// fails the call first; then `value`, a failure while planning or the planned value, rendered as
// the server sends it. An entry computes its parts that read no parameter before the rest, which
// would put a failure while planning ahead of a parameter read before it: a domain's checks, which
// the server plans as it reads the domain's value, so a parameter read as a domain is read first
// as it is, which fails as its text does, then as the domain. `refused` where the evaluator could
// not compute the value for any argument, so that a generated function could only say it does not
// support it.
export type PlannedExpressionFunction =
  | {
      readonly kind: 'planned'
      readonly reads: readonly EvalBoolExpression[]
      readonly value: EvalBoolExpression
    }
  | { readonly kind: 'refused'; readonly reason: string }

export function plannedExpressionFunction(
  planning: ExpressionPlanning,
  context: CheckExecutionContext,
): PlannedExpressionFunction {
  const refused = (reason: string): PlannedExpressionFunction => ({ kind: 'refused', reason })
  if (planning.kind === 'unplanned') return refused(planning.reason)
  const key = JSON.stringify(context)
  let engine = planningEngines.get(key)
  if (engine === undefined) planningEngines.set(key, (engine = createEvaluatorEngine(context)))
  const planned = planBound(
    engine,
    [{ expression: planning.value, withFacts: planning.withFacts }],
    planning.domains,
  )[0]!.planned
  if (planned.kind === 'undecided' && planned.reason === 'unsupported')
    return refused(planned.detail)
  const body = renderedExpression(
    planned,
    planning.value,
    planning.rendered,
    planning.renderedType,
    engine.requirement,
  )
  if (body === null) return refused('the value is not found inside its rendering')
  const readsByName = new Map(planning.parameters.map((item) => [item.name, item.read]))
  const value = readParameters(body, readsByName) as EvalBoolExpression
  const none = typedNull(planning.renderedType)
  const reads: EvalBoolExpression[] = []
  for (const item of planning.parameters) {
    // An input tested for NULL alone is read as whether it was passed, so a parameter read as it
    // is is read through a COALESCE of itself, which is its value.
    const input = parameterInput(item.read, item.name)
    const parts: EvalExpression[] =
      item.read.kind === 'input'
        ? [{ kind: 'coalesce', type: item.read.type, operands: [item.read] }]
        : input && holdsDomainCast(item.read)
          ? [{ kind: 'coalesce', type: input.type, operands: [input] }, item.read]
          : [item.read]
    for (const part of parts) {
      const read =
        none === null ? null : computedFirst([part], { kind: 'eval-scalar', expression: none })
      if (read === null) return refused(`a ${planning.renderedType} value has no typed NULL`)
      reads.push(read)
    }
  }
  return { kind: 'planned', reads, value }
}

// The input a parameter's read reads.
const parameterInput = (
  read: EvalExpression,
  name: string,
): Extract<EvalExpression, { kind: 'input' }> | null => {
  let found: Extract<EvalExpression, { kind: 'input' }> | null = null
  const visit = (node: unknown): void => {
    if (found || node === null || typeof node !== 'object') return
    const fields = node as Record<string, unknown>
    if (fields['kind'] === 'input' && fields['name'] === name) {
      found = node as Extract<EvalExpression, { kind: 'input' }>
      return
    }
    for (const child of Object.values(fields)) visit(child)
  }
  visit(read)
  return found
}

// Whether a read casts to a domain anywhere.
const holdsDomainCast = (node: unknown): boolean =>
  node !== null &&
  typeof node === 'object' &&
  ((node as { kind?: unknown }).kind === 'domain-cast' || Object.values(node).some(holdsDomainCast))

// The tree with each parameter's input replaced by the parameter as read from the generated
// code's input.
function readParameters(node: unknown, reads: ReadonlyMap<string, EvalExpression>): unknown {
  const done = new Map<object, unknown>()
  const visit = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value
    const known = done.get(value)
    if (known !== undefined) return known
    const fields = value as Record<string, unknown>
    const name = typeof fields['name'] === 'string' ? fields['name'] : undefined
    const read = name === undefined ? undefined : reads.get(name)
    let result: unknown
    if (read !== undefined && fields['kind'] === 'input') result = read
    else if (read !== undefined && fields['kind'] === 'input-null-test')
      result = {
        kind: 'null-test',
        type: 'pg_catalog.bool',
        negated: fields['negated'],
        operand: read,
      }
    else if (Array.isArray(value)) {
      const items = value.map(visit)
      result = items.every((item, at) => item === value[at]) ? value : items
    } else {
      const entries = Object.entries(fields).map(([key, item]) => [key, visit(item)] as const)
      result = entries.every(([key, item]) => item === fields[key])
        ? value
        : Object.fromEntries(entries)
    }
    done.set(value, result)
    return result
  }
  return visit(node)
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
  const declaredTypes = new Map<number, DescribedType>()
  for (const number of [...numbers].sort((left, right) => left - right)) {
    const spelled = description.parameterTypes?.[number - 1]
    let type = types.get(description.parameterTypeOids?.[number - 1] ?? -1)
    if (spelled === undefined || type === undefined)
      return { kind: 'refused', reason: `the type of parameter $${number} is unknown` }
    declaredTypes.set(number, type)
    if (type.kind === 'domain') {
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
  // A domain parameter is received as domain_recv receives it, its checks planned, its base type
  // received and the value checked, by the generated code, which reads each parameter in turn; the
  // input is then of the domain.
  const columns = parameters.map(({ number, type }) => ({
    name: `$${number}`,
    typeName: parameterTypeName(declaredTypes.get(number)!, types),
    typeOid: declaredTypes.get(number)!.oid,
    collationIsC: false,
    collationIsDefault: true,
    collationDeterministic: true,
    isRowType: type.kind === 'composite',
  }))
  const { bind, typeOf } = valueBinding(columns)
  const typed = withParameterColumns(root, new Map())
  if (!namesReachBuiltins(typed, names, typeOf))
    return {
      kind: 'refused',
      reason: 'it calls a routine or operator the search path resolves outside pg_catalog',
    }
  const value = bind(typed, names)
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
  // The server describes a domain's value by its base type and calls that type's send function
  // on the value as it is, without the coercion a call in SQL would resolve: an enum's takes the
  // enum a domain over one is, and one declared over another type, as refcursor's is textsend,
  // takes the value as that type, which it has the bytes of.
  const sendCallable = builtinCallable(described.send!)
  const declared = sendCallable?.kind === 'function' ? sendCallable.args[0] : undefined
  const baseName =
    described.kind === 'enum'
      ? await typeNameNode(described.name)
      : declared !== undefined &&
          !declared.startsWith('pg_catalog.any') &&
          declared !== 'pg_catalog.record' &&
          catalogScalarType(declared) !== catalogScalarType(described.name)
        ? await typeNameNode(declared)
        : null
  const argument = (tree: unknown): unknown =>
    baseName === null ? tree : { TypeCast: { arg: tree, typeName: baseName } }
  const sent = {
    FuncCall: {
      funcname: [{ String: { sval: send.schema } }, { String: { sval: send.name } }],
      args: [argument(typed)],
      funcformat: 'COERCE_EXPLICIT_CALL',
    },
  }
  const bytes = bind(sent, names)
  if (bytes.expression.kind === 'uncertain' || bytes.type !== 'pg_catalog.bytea')
    return { kind: 'refused', reason: `the evaluator cannot write a ${value.type} value's bytes` }
  const named = binaryTypes(described.oid, types)
  // The send function's call names the types the bytes carry.
  const naming = (expression: EvalBoolExpression): EvalBoolExpression => {
    const written = expression.kind === 'eval-scalar' ? expression.expression : null
    return written?.kind === 'call' && written.call.kind !== 'cast' && named
      ? {
          kind: 'eval-scalar',
          expression: { ...written, call: { ...written.call, binaryTypes: named } },
        }
      : expression
  }
  const reads = new Map<number, unknown>()
  for (const { number } of parameters)
    reads.set(number, { ColumnRef: { fields: [{ String: { sval: `$${number}` } }] } })
  const planning = await parameterPlanning(
    root,
    numbers,
    { columns, reads },
    description,
    names,
    { type: value.type, renderedType: 'pg_catalog.bytea' },
    (tree) => ({ FuncCall: { ...sent.FuncCall, args: [argument(tree)] } }),
    naming,
  )
  const domainReads: BinaryDomainRead[] = []
  for (const oid of receivedDomains(
    parameters.map(({ number }) => description.parameterTypeOids?.[number - 1] ?? -1),
    types,
  )) {
    const domain = types.get(oid)!
    let base: DescribedType | undefined = domain
    const seen = new Set<number>()
    while (base?.kind === 'domain' && !seen.has(base.oid)) {
      seen.add(base.oid)
      base = types.get(base.base)
    }
    if (base === undefined) continue
    const column = { ColumnRef: { fields: [{ String: { sval: '$value' } }] } }
    const read = valueBinding([
      {
        name: '$value',
        typeName: parameterTypeName(base, types),
        typeOid: base.oid,
        collationIsC: false,
        collationIsDefault: true,
        collationDeterministic: true,
        isRowType: base.kind === 'composite',
      },
    ]).bind({ TypeCast: { arg: column, typeName: await typeNameNode(domain.name) } }, names)
    if (read.expression.kind === 'eval-scalar' && read.type !== null)
      domainReads.push({ oid, read: read.expression.expression, type: read.type })
  }
  return {
    kind: 'bound',
    function: { planning, inputs: bytes.inputs, type: value.type, parameters, domainReads },
  }
}

// The domains the parameters of the types are received as, a parameter's own and those it holds
// inside its arrays, records, ranges and multiranges and inside those domains' base types, each
// once.
const receivedDomains = (
  roots: readonly number[],
  types: ReadonlyMap<number, DescribedType>,
): number[] => {
  const found: number[] = []
  const visited = new Set<number>()
  const visit = (oid: number, received: boolean): void => {
    const type = types.get(oid)
    if (!type) return
    if (received && type.kind === 'domain' && !found.includes(oid)) found.push(oid)
    if (visited.has(oid)) return
    visited.add(oid)
    if (type.kind === 'domain') visit(type.base, false)
    else if (type.kind === 'array') visit(type.element, true)
    else if (type.kind === 'composite') for (const field of type.fields) visit(field.type, true)
    else if (type.kind === 'range') visit(type.subtype, true)
    else if (type.kind === 'multirange') visit(type.range, true)
  }
  for (const root of roots) visit(root, true)
  return found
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
const callableName = (key: string): { schema: string; name: string } => {
  const [schema, name] = JSON.parse(key.slice(key.indexOf(':') + 1, key.indexOf('](') + 1)) as [
    string,
    string,
  ]
  return { schema, name }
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
