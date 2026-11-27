import type { PGlite } from '@electric-sql/pglite'
import {
  NodeStringError,
  intField,
  isNode,
  listField,
  nodeItems,
  parseNodeDump,
  planField,
  stringField,
  type PgNode,
  type PgValue,
} from './node-string.js'

// A node tree PostgreSQL printed: `text` is the node string with the log wrapping undone, `tree`
// is that string parsed.
export type NodeDump = { readonly text: string; readonly tree: PgValue }

export type OracleError = { readonly code: string; readonly message: string }

// Where the statement stopped, told by what was printed before the error: the rewritten tree
// is printed before planning starts and the plan as soon as planning ends.
export type OracleRun =
  | { readonly outcome: 'analysis-error'; readonly error: OracleError }
  | {
      readonly outcome: 'planning-error'
      readonly rewritten: NodeDump
      readonly query: PgNode
      readonly error: OracleError
    }
  | {
      readonly outcome: 'execution-error'
      readonly rewritten: NodeDump
      readonly query: PgNode
      readonly plan: NodeDump
      readonly statement: PgNode
      readonly error: OracleError
    }
  | {
      readonly outcome: 'rows'
      readonly rewritten: NodeDump
      readonly query: PgNode
      readonly plan: NodeDump
      readonly statement: PgNode
      readonly rows: readonly (readonly unknown[])[]
    }

const rewrittenMessage = 'rewritten parse tree:'
const planMessage = 'plan:'

export class OracleRefusal extends Error {}

// Runs one statement with the rewritten tree and the plan printed. `setup` runs first with
// nothing printed. A statement that runs further statements of its own (a SQL function executed
// while planning, or one not inlined when it runs) prints their trees too. Its own rewritten tree
// is printed first, since it is rewritten before anything runs. Its plan is the one printed whose
// top node has its target list's names and whose command is its own; where another printed plan
// has those too, which plan is the statement's is not told, and the statement is refused.
// With `generic`, the statement's parameters are bound to `params` only after it is planned
// without them, as its generic plan; otherwise their values are constants to the planner.
export async function runOracle(
  pg: PGlite,
  sql: string,
  options: {
    readonly setup?: string
    readonly params?: readonly unknown[]
    readonly generic?: boolean
  } = {},
): Promise<OracleRun> {
  if (options.setup !== undefined) await pg.exec(options.setup)
  const dumps: { message: string; detail: string | undefined }[] = []
  let rows: unknown[][] | undefined
  let error: OracleError | undefined
  await pg.exec(
    `SET client_min_messages = log; SET debug_print_rewritten = on; SET debug_print_plan = on; SET debug_pretty_print = off; SET plan_cache_mode = ${options.generic ? 'force_generic_plan' : 'force_custom_plan'}`,
  )
  try {
    const result = await pg.query<unknown[]>(sql, [...(options.params ?? [])], {
      rowMode: 'array',
      onNotice: (notice) => {
        if (notice.severity !== 'LOG') return
        if (notice.message !== rewrittenMessage && notice.message !== planMessage) return
        dumps.push({ message: notice.message, detail: notice.detail })
      },
    })
    rows = result.rows
  } catch (thrown) {
    const code = (thrown as { code?: unknown }).code
    if (typeof code !== 'string') throw thrown
    error = { code, message: (thrown as Error).message }
  } finally {
    await pg.exec(
      'RESET client_min_messages; RESET debug_print_rewritten; RESET debug_print_plan; RESET debug_pretty_print; RESET plan_cache_mode',
    )
  }
  const rewrittenDumps = dumps.filter((dump) => dump.message === rewrittenMessage)
  const planDumps = dumps.filter((dump) => dump.message === planMessage)
  if (rewrittenDumps.length === 0) {
    if (planDumps.length > 0) throw new OracleRefusal('a plan was printed without a rewritten tree')
    if (error === undefined) throw new OracleRefusal('statement printed nothing and did not fail')
    return { outcome: 'analysis-error', error }
  }
  if (dumps[0]!.message !== rewrittenMessage)
    throw new OracleRefusal('a plan was printed before the rewritten tree')
  const rewritten = readDump(rewrittenDumps[0]!.detail)
  const query = onlyQuery(rewritten.tree)
  const plans = planDumps.map((dump) => readDump(dump.detail))
  for (const plan of plans)
    if (!isNode(plan.tree, 'PLANNEDSTMT'))
      throw new NodeStringError('plan dump is not a PLANNEDSTMT')
  const own = plans.filter((plan) => plansQuery(plan.tree as PgNode, query))
  if (own.length > 1)
    throw new OracleRefusal(`statement printed ${own.length} plans with its own target names`)
  if (own.length === 0) {
    if (error === undefined) throw new OracleRefusal('statement printed no plan and did not fail')
    return { outcome: 'planning-error', rewritten, query, error }
  }
  const plan = own[0]!
  const statement = plan.tree as PgNode
  if (error !== undefined) {
    return { outcome: 'execution-error', rewritten, query, plan, statement, error }
  }
  return { outcome: 'rows', rewritten, query, plan, statement, rows: rows! }
}

// Whether a printed plan can be the query's: of its command, with its top node's targets named
// as the query's targets are.
function plansQuery(statement: PgNode, query: PgNode): boolean {
  if (intField(statement, 'commandType') !== intField(query, 'commandType')) return false
  const top = planField(statement, 'planTree')
  if (!isNode(top)) return false
  const names = (entries: readonly PgNode[]) =>
    entries.map((entry) => stringField(entry, 'resname'))
  return (
    JSON.stringify(names(nodeItems(planField(top, 'targetlist'), 'plan targetlist'))) ===
    JSON.stringify(names(listField(query, 'targetList')))
  )
}

function readDump(detail: string | undefined): NodeDump {
  if (detail === undefined) throw new OracleRefusal('a tree was logged without its node dump')
  const { source, value } = parseNodeDump(detail)
  return { text: source, tree: value }
}

// The rewriter's output is a list of queries; a rule could make it several.
function onlyQuery(tree: PgValue): PgNode {
  const only = tree.kind === 'list' && tree.form === 'nodes' ? tree.items : []
  if (only.length !== 1 || !isNode(only[0], 'QUERY')) {
    throw new NodeStringError('rewritten dump is not a list of one QUERY')
  }
  return only[0]
}
