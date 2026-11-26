import {
  NodeStringError,
  boolField,
  field,
  hasField,
  intField,
  isNode,
  isValueList,
  listField,
  nodeField,
  nodeItems,
  nodeOrNull,
  numberItems,
  planField,
  stringField,
  tokenBoolean,
  valueItems,
  walkNodes,
  type PgNode,
  type PgValue,
} from './node-string.js'

// The expressions of a rewritten Query: what the planner receives, before any step of its own.
export type QueryTarget = {
  readonly resno: number
  readonly name: string | null
  readonly junk: boolean
  readonly sortGroupRef: number
  readonly expr: PgNode
}

export type QuerySortKey = {
  readonly target: QueryTarget
  readonly sortOperator: number
  readonly nullsFirst: boolean
}

export type QuerySubLink = {
  readonly id: number
  readonly node: PgNode
  readonly query: QueryExpressions
}

// FROM-clause entries that hold expressions of their own. A subquery's Vars may reach this query
// only through LATERAL, so its scopes continue with this query's.
export type QueryRangeEntry =
  | { readonly kind: 'subquery'; readonly index: number; readonly query: QueryExpressions }
  | { readonly kind: 'values'; readonly index: number; readonly rows: readonly PgNode[][] }
  | { readonly kind: 'functions'; readonly index: number; readonly calls: readonly PgNode[] }

export type QueryExpressions = {
  readonly query: PgNode
  // Innermost first: a Var's varlevelsup indexes this list.
  readonly scopes: readonly PgNode[]
  readonly targets: readonly QueryTarget[]
  readonly where: PgNode | null
  readonly joinQuals: readonly PgNode[]
  readonly having: PgNode | null
  readonly sortKeys: readonly QuerySortKey[]
  readonly limitCount: PgNode | null
  readonly limitOffset: PgNode | null
  // Every SubLink below this query's own expressions, numbered from 1 in written order. A
  // SubLink inside a sub-select belongs to that sub-select's extract.
  readonly subLinks: readonly QuerySubLink[]
  readonly from: readonly QueryRangeEntry[]
}

const rteSubquery = 1
const rteFunction = 3
const rteValues = 5

export function queryExpressions(query: PgNode, outer: readonly PgNode[] = []): QueryExpressions {
  if (query.name !== 'QUERY') throw new NodeStringError(`expected a QUERY, found ${query.name}`)
  const scopes = [query, ...outer]
  const targets = listField(query, 'targetList').map(queryTarget)
  const jointree = nodeField(query, 'jointree')
  const joinQuals: PgNode[] = []
  for (const from of jointree === null ? [] : listField(jointree, 'fromlist')) {
    collectJoinQuals(from, joinQuals)
  }
  const sortKeys = listField(query, 'sortClause').map((clause) => {
    const ref = intField(clause, 'tleSortGroupRef')
    const target = targets.find((candidate) => candidate.sortGroupRef === ref)
    if (target === undefined) throw new NodeStringError(`no target has sortgroupref ${ref}`)
    return {
      target,
      sortOperator: intField(clause, 'sortop'),
      nullsFirst: boolField(clause, 'nulls_first'),
    }
  })
  const expressions = {
    query,
    scopes,
    targets,
    where: jointree === null ? null : nodeField(jointree, 'quals'),
    joinQuals,
    having: nodeField(query, 'havingQual'),
    sortKeys,
    limitCount: nodeField(query, 'limitCount'),
    limitOffset: nodeField(query, 'limitOffset'),
  }
  const roots: PgValue[] = [
    ...targets.map((target) => target.expr),
    ...[expressions.where, ...joinQuals, expressions.having].filter((qual) => qual !== null),
    ...[expressions.limitCount, expressions.limitOffset].filter((limit) => limit !== null),
  ]
  const from: QueryRangeEntry[] = []
  listField(query, 'rtable').forEach((entry, offset) => {
    const index = offset + 1
    const kind = intField(entry, 'rtekind')
    if (kind === rteSubquery) {
      const subquery = nodeField(entry, 'subquery')
      if (subquery !== null) {
        from.push({ kind: 'subquery', index, query: queryExpressions(subquery, scopes) })
      }
    } else if (kind === rteValues) {
      const rows = valueItems(field(entry, 'values_lists'), 'values_lists').map((row) =>
        nodeItems(row, 'VALUES row'),
      )
      from.push({ kind: 'values', index, rows })
    } else if (kind === rteFunction) {
      const calls = listField(entry, 'functions').map((call) => {
        const expr = nodeField(call, 'funcexpr')
        if (expr === null) throw new NodeStringError('RANGETBLFUNCTION without funcexpr')
        return expr
      })
      from.push({ kind: 'functions', index, calls })
    }
  })
  const subLinks: QuerySubLink[] = []
  for (const root of [...roots, ...from.flatMap(fromExpressions)]) {
    for (const node of ownSubLinks(root)) {
      const subselect = nodeField(node, 'subselect')
      if (subselect === null) throw new NodeStringError('SUBLINK without a subselect')
      subLinks.push({ id: subLinks.length + 1, node, query: queryExpressions(subselect, scopes) })
    }
  }
  return { ...expressions, subLinks, from }
}

function fromExpressions(entry: QueryRangeEntry): PgNode[] {
  if (entry.kind === 'values') return entry.rows.flat()
  if (entry.kind === 'functions') return [...entry.calls]
  return []
}

function queryTarget(entry: PgNode): QueryTarget {
  const expr = nodeField(entry, 'expr')
  if (expr === null) throw new NodeStringError('TARGETENTRY without an expression')
  return {
    resno: intField(entry, 'resno'),
    name: stringField(entry, 'resname'),
    junk: boolField(entry, 'resjunk'),
    sortGroupRef: intField(entry, 'ressortgroupref'),
    expr,
  }
}

function collectJoinQuals(from: PgNode, into: PgNode[]): void {
  if (from.name !== 'JOINEXPR') return
  for (const side of ['larg', 'rarg']) {
    const child = nodeField(from, side)
    if (child !== null) collectJoinQuals(child, into)
  }
  const quals = nodeField(from, 'quals')
  if (quals !== null) into.push(quals)
}

// SubLinks of this level only: a SubLink's subselect is a Query with SubLinks of its own.
function* ownSubLinks(value: PgValue): Generator<PgNode> {
  if (value.kind === 'node') {
    if (value.name === 'SUBLINK') {
      yield value
      const testexpr = field(value, 'testexpr')
      yield* ownSubLinks(testexpr)
      return
    }
    if (value.name === 'QUERY') return
    for (const child of Object.values(value.fields)) yield* ownSubLinks(child)
  } else if (isValueList(value)) {
    for (const item of value.items) yield* ownSubLinks(item)
  }
}

// The expressions of one plan node, as the executor will evaluate them.
export type PlanTarget = {
  readonly resno: number
  readonly name: string | null
  readonly junk: boolean
  readonly expr: PgNode
}

export type PlanSortKey = {
  readonly column: number
  // The input's target that the column number names.
  readonly expr: PgNode
  readonly sortOperator: number
  readonly collation: number
  readonly nullsFirst: boolean
}

export type PlanNodeExpressions = {
  readonly node: PgNode
  readonly targets: readonly PlanTarget[]
  readonly quals: readonly PgNode[]
  readonly joinQuals: readonly PgNode[]
  // A Result's quals that read no input column, checked once before any row.
  readonly oneTimeQuals: readonly PgNode[]
  readonly sortKeys: readonly PlanSortKey[]
  readonly limitCount: PgNode | null
  readonly limitOffset: PgNode | null
  // A ValuesScan's rows and a FunctionScan's calls.
  readonly valuesRows: readonly PgNode[][]
  readonly functionCalls: readonly PgNode[]
  // SubPlan nodes this node runs before its first row.
  readonly initPlans: readonly PgNode[]
  readonly children: readonly PlanNodeExpressions[]
}

export type PlanExpressions = {
  readonly statement: PgNode
  readonly rangeTable: readonly PgNode[]
  readonly root: PlanNodeExpressions
  // Indexed by a SubPlan's plan_id minus one.
  readonly subplans: readonly PlanNodeExpressions[]
}

export function planExpressions(statement: PgNode): PlanExpressions {
  if (statement.name !== 'PLANNEDSTMT') {
    throw new NodeStringError(`expected a PLANNEDSTMT, found ${statement.name}`)
  }
  const root = nodeField(statement, 'planTree')
  if (root === null) throw new NodeStringError('PLANNEDSTMT without a plan tree')
  return {
    statement,
    rangeTable: listField(statement, 'rtable'),
    root: planNodeExpressions(root),
    subplans: listField(statement, 'subplans').map(planNodeExpressions),
  }
}

export function isPlanNode(value: PgValue | undefined): value is PgNode {
  return isNode(value) && Object.keys(value.fields).some((key) => /(^|\.)plan_node_id$/.test(key))
}

function planNodeExpressions(node: PgNode): PlanNodeExpressions {
  const name = node.name
  if (!isPlanNode(node)) throw new NodeStringError(`${name} is not a plan node`)
  const targets = nodeItems(planField(node, 'targetlist'), `${name} targetlist`).map((entry) => {
    const target = queryTarget(entry)
    return { resno: target.resno, name: target.name, junk: target.junk, expr: target.expr }
  })
  const children: PlanNodeExpressions[] = []
  for (const value of Object.values(node.fields)) {
    if (isPlanNode(value)) children.push(planNodeExpressions(value))
    else if (isValueList(value)) {
      for (const item of value.items) if (isPlanNode(item)) children.push(planNodeExpressions(item))
    }
  }
  return {
    node,
    targets,
    quals: nodeItems(planField(node, 'qual'), `${name} qual`),
    joinQuals: nodeItems(planField(node, 'joinqual'), `${name} joinqual`),
    oneTimeQuals: oneTimeQuals(node),
    sortKeys: sortKeys(node),
    limitCount: optionalNode(node, 'limitCount'),
    limitOffset: optionalNode(node, 'limitOffset'),
    valuesRows: hasField(node, 'values_lists')
      ? valueItems(field(node, 'values_lists'), 'values_lists').map((row) =>
          nodeItems(row, 'VALUES row'),
        )
      : [],
    functionCalls: hasField(node, 'functions')
      ? listField(node, 'functions').map((call) => {
          const expr = nodeField(call, 'funcexpr')
          if (expr === null) throw new NodeStringError('RANGETBLFUNCTION without funcexpr')
          return expr
        })
      : [],
    initPlans: nodeItems(planField(node, 'initPlan'), `${name} initPlan`),
    children,
  }
}

function optionalNode(node: PgNode, name: string): PgNode | null {
  const value = planField(node, name)
  return value === undefined ? null : nodeOrNull(value, `${node.name}.${name}`)
}

function oneTimeQuals(node: PgNode): PgNode[] {
  if (!hasField(node, 'resconstantqual')) return []
  const value = field(node, 'resconstantqual')
  if (value.kind === 'list') return nodeItems(value, 'resconstantqual')
  const single = nodeOrNull(value, 'resconstantqual')
  return single === null ? [] : [single]
}

function sortKeys(node: PgNode): PlanSortKey[] {
  const columns = planField(node, 'sortColIdx')
  if (columns === undefined) return []
  // A Sort's columns number its input's targets; a node merging several inputs numbers its own,
  // which every input matches.
  const input = nodeOrNull(planField(node, 'lefttree') ?? { kind: 'null' }, 'sort input') ?? node
  const inputTargets = nodeItems(planField(input, 'targetlist'), 'sort input targetlist')
  const operators = numberItems(planField(node, 'sortOperators'), 'sortOperators')
  const collations = numberItems(planField(node, 'collations'), 'collations')
  const firsts = valueItems(planField(node, 'nullsFirst'), 'nullsFirst').map((item) =>
    tokenBoolean(item, 'nullsFirst'),
  )
  return numberItems(columns, 'sortColIdx').map((column, index) => {
    const entry = inputTargets.find((candidate) => intField(candidate, 'resno') === column)
    const expr = entry === undefined ? null : nodeField(entry, 'expr')
    if (expr === null) throw new NodeStringError(`sort column ${column} names no input target`)
    return {
      column,
      expr,
      sortOperator: operators[index]!,
      collation: collations[index]!,
      nullsFirst: firsts[index]!,
    }
  })
}

// Every node of a kind below a value, for SubPlans, Params and the like inside expressions.
export function nodesNamed(value: PgValue, name: string): PgNode[] {
  return [...walkNodes(value)].filter((node) => node.name === name)
}
