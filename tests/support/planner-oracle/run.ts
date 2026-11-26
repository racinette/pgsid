import type { PGlite } from '@electric-sql/pglite'
import { NodeStringError, isNode, parseNodeDump, type PgNode, type PgValue } from './node-string.js'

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
// nothing printed. A statement that runs further statements of its own (a non-inlined SQL or
// PL/pgSQL function) prints their trees too, and nothing in the log says which tree is whose,
// so such a statement is refused.
export async function runOracle(
  pg: PGlite,
  sql: string,
  options: { readonly setup?: string; readonly params?: readonly unknown[] } = {},
): Promise<OracleRun> {
  if (options.setup !== undefined) await pg.exec(options.setup)
  const dumps: { message: string; detail: string | undefined }[] = []
  let rows: unknown[][] | undefined
  let error: OracleError | undefined
  await pg.exec(
    'SET client_min_messages = log; SET debug_print_rewritten = on; SET debug_print_plan = on; SET debug_pretty_print = off',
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
      'RESET client_min_messages; RESET debug_print_rewritten; RESET debug_print_plan; RESET debug_pretty_print',
    )
  }
  const rewrittenDumps = dumps.filter((dump) => dump.message === rewrittenMessage)
  const planDumps = dumps.filter((dump) => dump.message === planMessage)
  if (rewrittenDumps.length > 1 || planDumps.length > 1) {
    throw new OracleRefusal(
      `statement printed ${rewrittenDumps.length} rewritten trees and ${planDumps.length} plans`,
    )
  }
  if (rewrittenDumps.length === 0) {
    if (planDumps.length > 0) throw new OracleRefusal('a plan was printed without a rewritten tree')
    if (error === undefined) throw new OracleRefusal('statement printed nothing and did not fail')
    return { outcome: 'analysis-error', error }
  }
  const rewritten = readDump(rewrittenDumps[0]!.detail)
  const query = onlyQuery(rewritten.tree)
  if (planDumps.length === 0) {
    if (error === undefined) throw new OracleRefusal('statement printed no plan and did not fail')
    return { outcome: 'planning-error', rewritten, query, error }
  }
  const plan = readDump(planDumps[0]!.detail)
  const statement = plan.tree
  if (!isNode(statement, 'PLANNEDSTMT')) {
    throw new NodeStringError('plan dump is not a PLANNEDSTMT')
  }
  if (error !== undefined) {
    return { outcome: 'execution-error', rewritten, query, plan, statement, error }
  }
  return { outcome: 'rows', rewritten, query, plan, statement, rows: rows! }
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
