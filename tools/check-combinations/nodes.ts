import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PGlite } from '@electric-sql/pglite'
import { parseSync } from 'libpg-query'
import { splitPsql } from '../../tests/unit/query/pg-regress/split.js' // espalier-debt: import_against_direction (the regression scripts need the same splitter; it could be one of the tools)
import { refusedExpressions } from './constructs.js'

// The positions an expression starts at: a target, a condition and a CHECK.
const expressionRoots = new Set([
  'ResTarget.val',
  'SelectStmt.whereClause',
  'DeleteStmt.whereClause',
  'UpdateStmt.whereClause',
  'Constraint.raw_expr',
])

const isTag = (key: string): boolean => /^[A-Z]/u.test(key)

// The tags of the nodes inside each expression of a parsed statement, the expression itself
// included. A subquery's own statement is no part of an expression: its own expressions are.
export function expressionNodes(statement: unknown, found = new Set<string>()): Set<string> {
  const visit = (value: unknown, parent: string, inside: boolean): void => {
    if (Array.isArray(value)) return value.forEach((item) => visit(item, parent, inside))
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (!isTag(key)) {
        const position = `${parent}.${key}`
        visit(child, position, inside || expressionRoots.has(position))
        continue
      }
      const statementNode = key === 'SelectStmt'
      if (inside && !statementNode) found.add(key)
      for (const [field, item] of Object.entries(child as object)) {
        const position = `${key}.${field}`
        visit(item, position, (inside && !statementNode) || expressionRoots.has(position))
      }
    }
  }
  visit(statement, '', false)
  return found
}

// Every node PostgreSQL's own regression tests put in an expression.
export function regressionExpressionNodes(postgres: string): Set<string> {
  const directory = join(postgres, 'src/test/regress/sql')
  if (!existsSync(directory)) throw new Error(`No PostgreSQL source tree at ${postgres}`)
  const found = new Set<string>()
  for (const file of readdirSync(directory).sort())
    if (file.endsWith('.sql'))
      for (const unit of splitPsql(readFileSync(join(directory, file), 'utf8'))) {
        if (unit.kind !== 'statement') continue
        let parsed: ReturnType<typeof parseSync>
        try {
          parsed = parseSync(unit.text)
        } catch {
          // A statement psql completes, or one the test expects the parser to refuse.
          continue
        }
        expressionNodes(parsed.stmts, found)
      }
  return found
}

export function nodesOfExpression(sql: string): Set<string> {
  return expressionNodes(parseSync(`SELECT ${sql}`).stmts)
}

export type NodeCoverage = {
  readonly constructed: readonly string[]
  // Each node the server refuses in a CHECK, with the SQLSTATE it gives.
  readonly refused: Readonly<Record<string, string>>
  // Nodes of neither: a run over these constructs would say nothing of them.
  readonly missing: readonly string[]
}

export async function nodeCoverage(
  pg: PGlite,
  nodes: ReadonlySet<string>,
  expressions: readonly string[],
): Promise<NodeCoverage> {
  const constructed = new Set<string>()
  for (const expression of expressions)
    for (const node of nodesOfExpression(expression)) constructed.add(node)
  const refused: Record<string, string> = {}
  for (const [node, { expression, statement }] of Object.entries(refusedExpressions)) {
    const made =
      statement === undefined
        ? nodesOfExpression(expression)
        : expressionNodes(parseSync(statement).stmts)
    if (!made.has(node))
      throw new Error(`The parser makes no ${node} of ${statement ?? expression}`)
    try {
      await pg.exec(`BEGIN; CREATE TABLE refused(x int4,y int4,CHECK (${expression}))`)
    } catch (cause) {
      refused[node] = (cause as { code: string }).code
    }
    await pg.exec('ROLLBACK')
    if (refused[node] === undefined)
      throw new Error(`The server takes a ${node} in a CHECK: ${expression}`)
  }
  return {
    constructed: [...nodes].filter((node) => constructed.has(node)).sort(),
    refused,
    missing: [...nodes]
      .filter((node) => !constructed.has(node) && refused[node] === undefined)
      .sort(),
  }
}
