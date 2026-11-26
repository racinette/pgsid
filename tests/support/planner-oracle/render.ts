import type { PGlite } from '@electric-sql/pglite'
import {
  boolField,
  field,
  intField,
  isNode,
  listField,
  nodeField,
  stringField,
  tokenStringNode,
  writeNodeString,
  type PgNode,
  type PgValue,
} from './node-string.js'
import {
  planExpressions,
  queryExpressions,
  type PlanExpressions,
  type PlanNodeExpressions,
  type QueryExpressions,
} from './extract.js'

// Catalog names and constant texts, all answered by the database the trees came from.
type Lookups = {
  operator(oid: number): string
  function(oid: number): string
  type(oid: number, typmod: number): string
  collation(oid: number): string
  constant(node: PgNode): string
}

// Names a Var by the range table entry it reads. A Query's Vars count levels up through
// enclosing queries; a plan's scan-level Vars index the statement's flat range table, and
// upper nodes' Vars name a column of a child's output.
export type VarScope =
  | { readonly kind: 'query'; readonly queries: readonly PgNode[] }
  | { readonly kind: 'plan'; readonly rangeTable: readonly PgNode[] }

const outerVar = -2
const specialVarnos: Record<number, string> = { [-1]: 'INNER', [outerVar]: 'OUTER', [-3]: 'INDEX' }
const paramKinds = ['extern', 'exec', 'sublink', 'multiexpr']
const subLinkTypes = ['EXISTS', 'ALL', 'ANY', 'ROWCOMPARE', 'EXPR', 'MULTIEXPR', 'ARRAY', 'CTE']
const nullTestTypes = ['IS NULL', 'IS NOT NULL']
const boolTestTypes = [
  'IS TRUE',
  'IS NOT TRUE',
  'IS FALSE',
  'IS NOT FALSE',
  'IS UNKNOWN',
  'IS NOT UNKNOWN',
]
const minMaxOps = ['greatest', 'least']
const sqlValueFunctionOps = [
  'CURRENT_DATE',
  'CURRENT_TIME',
  'CURRENT_TIME_N',
  'CURRENT_TIMESTAMP',
  'CURRENT_TIMESTAMP_N',
  'LOCALTIME',
  'LOCALTIME_N',
  'LOCALTIMESTAMP',
  'LOCALTIMESTAMP_N',
  'CURRENT_ROLE',
  'CURRENT_USER',
  'USER',
  'SESSION_USER',
  'CURRENT_CATALOG',
  'CURRENT_SCHEMA',
]

function enumName(names: readonly string[], value: number): string {
  return names[value] ?? `#${value}`
}

function renderExpression(value: PgValue, scope: VarScope, names: Lookups): string {
  const render = (child: PgValue): string => renderExpression(child, scope, names)
  const list = (node: PgNode, name: string): string => listField(node, name).map(render).join(', ')
  const child = (node: PgNode, name: string): string => {
    const found = nodeField(node, name)
    return found === null ? '<>' : render(found)
  }
  const type = (node: PgNode, oid: string, typmod?: string): string =>
    names.type(intField(node, oid), typmod === undefined ? -1 : intField(node, typmod))
  if (value.kind === 'null') return '<>'
  if (value.kind !== 'node') return writeNodeString(value)
  const node = value
  switch (node.name) {
    case 'CONST':
      return `CONST[${names.constant(node)}]`
    case 'VAR':
      return `VAR[${varName(node, scope)}]`
    case 'PARAM': {
      const kind = intField(node, 'paramkind')
      const id = intField(node, 'paramid')
      return kind === 0 ? `PARAM[$${id}]` : `PARAM[${enumName(paramKinds, kind)} ${id}]`
    }
    case 'OPEXPR':
    case 'DISTINCTEXPR':
    case 'NULLIFEXPR':
      return `${node.name}[${names.operator(intField(node, 'opno'))}](${list(node, 'args')})`
    case 'SCALARARRAYOPEXPR': {
      const quantifier = boolField(node, 'useOr') ? 'ANY' : 'ALL'
      const hashed = intField(node, 'hashfuncid') !== 0 ? ' hashed' : ''
      const operator = names.operator(intField(node, 'opno'))
      return `${node.name}[${operator} ${quantifier}${hashed}](${list(node, 'args')})`
    }
    case 'FUNCEXPR':
      return `FUNCEXPR[${names.function(intField(node, 'funcid'))}](${list(node, 'args')})`
    case 'AGGREF':
    case 'WINDOWFUNC': {
      const id = names.function(intField(node, node.name === 'AGGREF' ? 'aggfnoid' : 'winfnoid'))
      const filter = nodeField(node, 'aggfilter')
      const filtered = filter === null ? '' : ` filter: ${render(filter)}`
      return `${node.name}[${id}](${list(node, 'args')})${filtered}`
    }
    case 'TARGETENTRY':
      return child(node, 'expr')
    case 'BOOLEXPR':
      return `BOOLEXPR[${stringField(node, 'boolop')}](${list(node, 'args')})`
    case 'CASEEXPR': {
      const parts: string[] = []
      if (nodeField(node, 'arg') !== null) parts.push(`arg: ${child(node, 'arg')}`)
      for (const when of listField(node, 'args')) {
        parts.push(`when: ${child(when, 'expr')} then ${child(when, 'result')}`)
      }
      if (nodeField(node, 'defresult') !== null) parts.push(`else: ${child(node, 'defresult')}`)
      return `CASEEXPR(${parts.join(', ')})`
    }
    case 'CASETESTEXPR':
      return 'CASETESTEXPR'
    case 'COALESCEEXPR':
      return `COALESCEEXPR(${list(node, 'args')})`
    case 'MINMAXEXPR':
      return `MINMAXEXPR[${enumName(minMaxOps, intField(node, 'op'))}](${list(node, 'args')})`
    case 'ARRAYEXPR':
      return `ARRAYEXPR[${type(node, 'array_typeid')}](${list(node, 'elements')})`
    case 'ROWEXPR':
      return `ROWEXPR[${type(node, 'row_typeid')}](${list(node, 'args')})`
    case 'NULLTEST': {
      const test = enumName(nullTestTypes, intField(node, 'nulltesttype'))
      return `NULLTEST[${test}${boolField(node, 'argisrow') ? ' row' : ''}](${child(node, 'arg')})`
    }
    case 'BOOLEANTEST':
      return `BOOLEANTEST[${enumName(boolTestTypes, intField(node, 'booltesttype'))}](${child(node, 'arg')})`
    case 'RELABELTYPE': {
      const collation = intField(node, 'resultcollid')
      const collated = collation === 0 ? '' : ` collate ${names.collation(collation)}`
      return `RELABELTYPE[${type(node, 'resulttype', 'resulttypmod')}${collated}](${child(node, 'arg')})`
    }
    case 'COERCEVIAIO':
      return `COERCEVIAIO[${type(node, 'resulttype')}](${child(node, 'arg')})`
    case 'ARRAYCOERCEEXPR':
      return `ARRAYCOERCEEXPR[${type(node, 'resulttype', 'resulttypmod')}](${child(node, 'arg')}, elem: ${child(node, 'elemexpr')})`
    case 'COERCETODOMAIN':
      return `COERCETODOMAIN[${type(node, 'resulttype', 'resulttypmod')}](${child(node, 'arg')})`
    case 'COERCETODOMAINVALUE':
      return 'COERCETODOMAINVALUE'
    case 'CONVERTROWTYPEEXPR':
      return `CONVERTROWTYPEEXPR[${type(node, 'resulttype')}](${child(node, 'arg')})`
    case 'COLLATEEXPR':
      return `COLLATEEXPR[${names.collation(intField(node, 'collOid'))}](${child(node, 'arg')})`
    case 'FIELDSELECT':
      return `FIELDSELECT[${intField(node, 'fieldnum')}](${child(node, 'arg')})`
    case 'SUBSCRIPTINGREF': {
      const upper = listField(node, 'refupperindexpr').map(render).join(', ')
      return `SUBSCRIPTINGREF(${child(node, 'refexpr')}, [${upper}])`
    }
    case 'SQLVALUEFUNCTION':
      return `SQLVALUEFUNCTION[${enumName(sqlValueFunctionOps, intField(node, 'op'))}]`
    case 'SUBLINK': {
      const kind = enumName(subLinkTypes, intField(node, 'subLinkType'))
      const testexpr = nodeField(node, 'testexpr')
      return `SUBLINK[${kind}]${testexpr === null ? '' : `(${render(testexpr)})`}`
    }
    case 'SUBPLAN': {
      const kind = enumName(subLinkTypes, intField(node, 'subLinkType'))
      const parts = [nodeField(node, 'testexpr'), ...listField(node, 'args')].filter(
        (part) => part !== null,
      )
      const hashed = boolField(node, 'useHashTable') ? ' hashed' : ''
      const head = `SUBPLAN[${kind} plan ${intField(node, 'plan_id')}${hashed}]`
      return parts.length === 0 ? head : `${head}(${parts.map(render).join(', ')})`
    }
    default:
      return renderGeneric(node, render)
  }
}

// Every field but the parse location, so a kind without its own form still shows all it holds.
function renderGeneric(node: PgNode, render: (value: PgValue) => string): string {
  const parts = Object.entries(node.fields)
    .filter(([name]) => name !== 'location')
    .map(([name, value]) => {
      if (value.kind === 'node') return `${name}=${render(value)}`
      if (value.kind === 'list' && value.form === 'nodes') {
        return `${name}=(${value.items.map(render).join(', ')})`
      }
      return `${name}=${writeNodeString(value)}`
    })
  return `${node.name}{${parts.join(' ')}}`
}

function varName(node: PgNode, scope: VarScope): string {
  const varno = intField(node, 'varno')
  const attno = intField(node, 'varattno')
  const levelsUp = intField(node, 'varlevelsup')
  if (varno < 0) return `${specialVarnos[varno] ?? `#${varno}`}.${attno}`
  let rangeTable: readonly PgNode[]
  if (scope.kind === 'query') {
    const query = scope.queries[levelsUp]
    if (query === undefined)
      throw new Error(`Var reaches ${levelsUp} levels up, past the outermost query`)
    rangeTable = listField(query, 'rtable')
  } else {
    rangeTable = scope.rangeTable
  }
  const entry = rangeTable[varno - 1]
  if (entry === undefined) throw new Error(`Var names range table entry ${varno}, which is absent`)
  const eref = nodeField(entry, 'eref')
  const relation = eref === null ? `#${varno}` : (stringField(eref, 'aliasname') ?? `#${varno}`)
  const columns: PgValue = eref === null ? { kind: 'null' } : field(eref, 'colnames')
  const column =
    attno === 0
      ? '*'
      : attno > 0 && columns.kind === 'list' && columns.form === 'nodes' && columns.items[attno - 1]
        ? tokenStringNode(columns.items[attno - 1]!)
        : `#${attno}`
  return `${levelsUp > 0 ? `^${levelsUp} ` : ''}${relation}.${column}`
}

// --- Statements -----------------------------------------------------------------------------

function renderQuery(extract: QueryExpressions, names: Lookups): string {
  return querySections(extract, names, '').join(' | ')
}

// The query's own expressions first, then each FROM entry and SubLink below it, labelled by the
// path that reaches it.
function querySections(extract: QueryExpressions, names: Lookups, path: string): string[] {
  const scope: VarScope = { kind: 'query', queries: extract.scopes }
  const render = (value: PgValue): string => renderExpression(value, scope, names)
  const parts: string[] = []
  const visible = extract.targets.filter((target) => !target.junk)
  if (visible.length > 0) parts.push(`targets: ${visible.map((t) => render(t.expr)).join(', ')}`)
  if (extract.where !== null) parts.push(`where: ${render(extract.where)}`)
  if (extract.joinQuals.length > 0) parts.push(`join: ${extract.joinQuals.map(render).join(', ')}`)
  if (extract.having !== null) parts.push(`having: ${render(extract.having)}`)
  if (extract.sortKeys.length > 0) {
    parts.push(`sort: ${extract.sortKeys.map((key) => render(key.target.expr)).join(', ')}`)
  }
  if (extract.limitCount !== null) parts.push(`limit: ${render(extract.limitCount)}`)
  if (extract.limitOffset !== null) parts.push(`offset: ${render(extract.limitOffset)}`)
  const sections = [`${path}${parts.join('; ')}`]
  const rangeTable = listField(extract.query, 'rtable')
  for (const entry of extract.from) {
    const eref = nodeField(rangeTable[entry.index - 1]!, 'eref')
    const alias = (eref === null ? null : stringField(eref, 'aliasname')) ?? `#${entry.index}`
    const label = `${path}from ${alias}: `
    if (entry.kind === 'subquery') sections.push(...querySections(entry.query, names, label))
    else if (entry.kind === 'values') {
      sections.push(
        `${label}values ${entry.rows.map((row) => `(${row.map(render).join(', ')})`).join(', ')}`,
      )
    } else sections.push(`${label}functions ${entry.calls.map(render).join(', ')}`)
  }
  for (const link of extract.subLinks) {
    sections.push(...querySections(link.query, names, `${path}sublink ${link.id}: `))
  }
  return sections
}

function isPassThrough(node: PlanNodeExpressions): boolean {
  return (
    node.children.length > 0 &&
    node.targets.every((target) => {
      const expr = target.expr
      return (
        isNode(expr, 'VAR') &&
        intField(expr, 'varno') === outerVar &&
        intField(expr, 'varattno') === target.resno
      )
    })
  )
}

function renderPlanNode(
  node: PlanNodeExpressions,
  rangeTable: readonly PgNode[],
  names: Lookups,
): string {
  const scope: VarScope = { kind: 'plan', rangeTable }
  const render = (value: PgValue): string => renderExpression(value, scope, names)
  const parts: string[] = []
  if (!isPassThrough(node) && node.targets.length > 0) {
    const targets = node.targets.map((target) =>
      target.junk ? `junk ${render(target.expr)}` : render(target.expr),
    )
    parts.push(`targets: ${targets.join(', ')}`)
  }
  if (node.quals.length > 0) parts.push(`filter: ${node.quals.map(render).join(', ')}`)
  if (node.joinQuals.length > 0) parts.push(`join: ${node.joinQuals.map(render).join(', ')}`)
  if (node.oneTimeQuals.length > 0) {
    parts.push(`one-time: ${node.oneTimeQuals.map(render).join(', ')}`)
  }
  if (node.sortKeys.length > 0) {
    const keys = node.sortKeys.map(
      (key) => `${render(key.expr)} ${names.operator(key.sortOperator)}`,
    )
    parts.push(`sort: ${keys.join(', ')}`)
  }
  if (node.limitCount !== null) parts.push(`limit: ${render(node.limitCount)}`)
  if (node.limitOffset !== null) parts.push(`offset: ${render(node.limitOffset)}`)
  if (node.valuesRows.length > 0) {
    parts.push(
      `values: ${node.valuesRows.map((row) => `(${row.map(render).join(', ')})`).join(', ')}`,
    )
  }
  if (node.functionCalls.length > 0) {
    parts.push(`functions: ${node.functionCalls.map(render).join(', ')}`)
  }
  if (node.initPlans.length > 0) parts.push(`init: ${node.initPlans.map(render).join(', ')}`)
  const children = node.children.map((child) => renderPlanNode(child, rangeTable, names))
  return `${node.node.name}{${parts.join('; ')}}${children.length > 0 ? `(${children.join(', ')})` : ''}`
}

function renderPlan(extract: PlanExpressions, names: Lookups): string {
  const root = renderPlanNode(extract.root, extract.rangeTable, names)
  const subplans = extract.subplans.map(
    (subplan, index) => `plan ${index + 1}: ${renderPlanNode(subplan, extract.rangeTable, names)}`,
  )
  return [root, ...subplans].join(' | ')
}

// --- Asking the database --------------------------------------------------------------------

type Needs = {
  operators: Set<number>
  functions: Set<number>
  types: Map<string, [number, number]>
  collations: Set<number>
  constants: Set<string>
}

function recordingLookups(needs: Needs): Lookups {
  return {
    operator: (oid) => (needs.operators.add(oid), ''),
    function: (oid) => (needs.functions.add(oid), ''),
    type: (oid, typmod) => (needs.types.set(`${oid}/${typmod}`, [oid, typmod]), ''),
    collation: (oid) => (needs.collations.add(oid), ''),
    constant: (node) => (needs.constants.add(writeNodeString(node)), ''),
  }
}

// A Const is deparsed by pg_get_expr, which takes a pg_node_tree. That type's input function
// rejects every value, so the node string reaches it through a cast that calls no function.
const nodeTreeCast = `DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_cast WHERE castsource = 'text'::regtype AND casttarget = 'pg_node_tree'::regtype) THEN
    CREATE CAST (text AS pg_node_tree) WITHOUT FUNCTION;
  END IF;
END $$`

async function answer(pg: PGlite, needs: Needs): Promise<Lookups> {
  const lookup = async (sql: string, keys: readonly unknown[]): Promise<string[]> => {
    if (keys.length === 0) return []
    const result = await pg.query<{ text: string }>(sql, [keys])
    return result.rows.map((row) => row.text)
  }
  const operators = [...needs.operators]
  const functions = [...needs.functions]
  const types = [...needs.types.values()]
  const collations = [...needs.collations]
  const constants = [...needs.constants]
  if (constants.length > 0) await pg.exec(nodeTreeCast)
  const ordered = (expression: string, type: string): string =>
    `SELECT ${expression} AS text FROM unnest($1::${type}[]) WITH ORDINALITY AS u(k, n) ORDER BY n`
  const operatorNames = await lookup(ordered('k::regoperator::text', 'oid'), operators)
  const functionNames = await lookup(ordered('k::regprocedure::text', 'oid'), functions)
  const typeNames =
    types.length === 0
      ? []
      : (
          await pg.query<{ text: string }>(
            'SELECT format_type(t, m) AS text FROM unnest($1::oid[], $2::int[]) WITH ORDINALITY AS u(t, m, n) ORDER BY n',
            [types.map(([oid]) => oid), types.map(([, typmod]) => typmod)],
          )
        ).rows.map((row) => row.text)
  const collationNames = await lookup(
    `SELECT coalesce((SELECT quote_ident(collname) FROM pg_collation WHERE oid = k), '#' || k) AS text FROM unnest($1::oid[]) WITH ORDINALITY AS u(k, n) ORDER BY n`,
    collations,
  )
  const constantTexts = await lookup(ordered('pg_get_expr(k::pg_node_tree, 0)', 'text'), constants)
  const table = <K>(keys: readonly K[], values: readonly string[]): Map<K, string> =>
    new Map(keys.map((key, index) => [key, values[index]!]))
  const operatorTable = table(operators, operatorNames)
  const functionTable = table(functions, functionNames)
  const typeTable = table([...needs.types.keys()], typeNames)
  const collationTable = table(collations, collationNames)
  const constantTable = table(constants, constantTexts)
  const get = <K>(map: Map<K, string>, key: K): string => {
    const found = map.get(key)
    if (found === undefined) throw new Error(`no name was fetched for ${String(key)}`)
    return found
  }
  return {
    operator: (oid) => get(operatorTable, oid),
    function: (oid) => get(functionTable, oid),
    type: (oid, typmod) => get(typeTable, `${oid}/${typmod}`),
    collation: (oid) => get(collationTable, oid),
    constant: (node) => get(constantTable, writeNodeString(node)),
  }
}

// Renders with names the database supplies: each rendering runs once to learn which names it
// needs, those are fetched in one query per kind, and it runs again with the answers.
async function withNames<T>(pg: PGlite, render: (names: Lookups) => T): Promise<T> {
  const needs: Needs = {
    operators: new Set(),
    functions: new Set(),
    types: new Map(),
    collations: new Set(),
    constants: new Set(),
  }
  render(recordingLookups(needs))
  return render(await answer(pg, needs))
}

export function renderQueryTree(pg: PGlite, query: PgNode): Promise<string> {
  return withNames(pg, (names) => renderQuery(queryExpressions(query), names))
}

export function renderPlanTree(pg: PGlite, statement: PgNode): Promise<string> {
  return withNames(pg, (names) => renderPlan(planExpressions(statement), names))
}

export function renderExpressions(
  pg: PGlite,
  expressions: readonly { readonly expr: PgValue; readonly scope: VarScope }[],
): Promise<string[]> {
  return withNames(pg, (names) =>
    expressions.map(({ expr, scope }) => renderExpression(expr, scope, names)),
  )
}
