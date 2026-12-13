// ---------------------------------------------------------------------------
// Subtree evaluation — the pre-walk rounds' one entry into the expression
// evaluator. A round hands it a root; it returns an answer for every
// outermost subtree under that root which names nothing and which the
// evaluator decides, keyed by node identity over the caller's own AST, so
// the walk reads answers as data and stays synchronous.
//
// A missing answer is always sound: a consumer that finds no entry keeps its
// symbolic reading.
// ---------------------------------------------------------------------------

import type { Node } from 'libpg-query'
import type { SubtreeEvaluationCatalog } from './types.js'
import type { ExpressionEvaluator } from './expression-evaluation.js'
import type { PlanningError } from '../sql-semantics/expression-simplification.js'

export type { ExpressionEvaluator } from './expression-evaluation.js'

export type { SubtreeEvaluationCatalog } from './types.js'

/** One closed subtree's answer. `type` is the binder's spelling of the type the expression
 *  resolved to; `value` is a boolean or a string where a consumer reads one, and an array's
 *  element presence for an array. */
export interface EvalResult {
  isNull: boolean
  value: unknown
  type: string
}

/** Every outermost closed subtree under `root`, computed by the CHECK evaluator inside the
 *  generator, keyed by node identity over the caller's own AST. A subtree the evaluator cannot
 *  decide contributes nothing; one whose planning fails goes to `planningFails` instead; an
 *  evaluator that throws fails the statement. */
export function evaluateClosedSubtrees(
  root: Node,
  catalog: SubtreeEvaluationCatalog,
  evaluator: ExpressionEvaluator,
  planningFails?: Map<Node, PlanningError>,
): Map<Node, EvalResult> {
  return evaluator.evaluateClosed(root, catalog, planningFails)
}
