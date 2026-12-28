import type { FunctionInfo } from '../catalog/types.js'
import { keyEntails, keyEntailsColumns, subtreePreserves } from './relation-keys.js'
import {
  type JoinSides,
  type KeyedRelation,
  REQUIRED,
  type RowWitness,
  type Scope,
  entryCatalogColumn,
} from './scope.js'
import {
  type FuncCall,
  type InsertStmt,
  type JoinExpr,
  type RangeFunction,
  type RangeVar,
  type SelectStmt,
  constantIntegerValue,
  equalityColumnRefConjuncts,
  equalityColumnRefs,
  funcName,
  funcSchema,
  sameExpression,
  singleRowInsertValue,
  statementWriteTarget,
  stringVal,
  unwrapResTarget,
} from './statement-nodes.js'
import type { NullabilityCatalog } from './types.js'
import { checkDepth } from './walk-errors.js'
import type { Node } from 'libpg-query'

// How many rows can a query or a set-returning call give?

interface RowBounds {
  min: number
  max: number
}

const UNBOUNDED_ROWS: RowBounds = { min: 0, max: Infinity }

/** One join of a scalar subquery's FROM, as `subqueryFromTree` reads it. */
interface SubqueryJoin extends JoinSides {
  quals: Node
}

/** One relation of a scalar subquery's FROM, as `subqueryFromTree` reads it. */
interface SubqueryRelation extends KeyedRelation {
  alias: string
  schemaname?: string
  relname: string
  /**
   * The relation's alias COLUMN LIST, if it carries one. The subquery paths
   * work on this reduced structure rather than on a `RelationEntry`, so
   * without the list here a rename inside a correlated subquery reaches
   * nothing — the key is recorded in `pg_constraint` under catalog names and
   * the WHERE is written in the query's.
   */
  columnAliases?: string[]
  /** The resolved catalog column order, for translating through that list. */
  catalogColumns?: readonly string[]
}

/**
 * Which raw target entries are subject to SRF lockstep padding. TWO OR MORE
 * set-returning calls in one target list expand in lockstep to the
 * LONGEST one's row count, and every shorter one is NULL-padded AFTER it
 * returned (adversarial-2 finding 7, measured: a SETOF <NOT NULL domain>
 * came back NULL through the padding, while a scalar call in the same
 * position repeats; `generate_series(1,3)` beside `generate_series(1,6)`
 * gives six rows with three NULLs, not the cycled LCM this comment used
 * to claim — adversarial-3 finding 1's aside). The padding is
 * manufactured by the projection, so
 * no per-call reasoning survives it — EXCEPT on an entry the padding cannot
 * reach, which is one whose own row count covers every other entry's
 * maximum (`unpaddedParticipants`). Null when fewer than two SRFs — a
 * single SRF has nothing to pad against and keeps its precision.
 *
 * An entry carrying NO set-returning call REPEATS rather than pads
 * (measured) and takes no part in the comparison at all: it is neither
 * padded nor a source of rows anyone else is padded against.
 *
 * An ORDER BY or DISTINCT ON expression that is not in the target list is
 * an entry of it that is not returned, and expands with the others.
 */
export function srfPaddedTargets(
  catalog: NullabilityCatalog,
  select: SelectStmt,
  depth: number,
): boolean[] | null {
  const values = (select.targetList ?? []).map((t) => unwrapResTarget(t).val)
  const unreturned = [...(select.sortClause ?? []), ...(select.distinctClause ?? [])]
    .map((term) => (term as { SortBy?: { node?: Node } }).SortBy?.node ?? term)
    .filter((term) => !values.some((value) => value && sameExpression(value, term)))
  const calls = [...values, ...unreturned].map((val) =>
    val ? setReturningCallsIn(catalog, val) : [],
  )
  const total = calls.reduce((a, c) => a + c.length, 0)
  if (total < 2) return null
  // Two SRFs in ONE entry (`f(generate_series(...))`) expand against each
  // other inside it, and no bound here describes the result — unknown, which
  // pads the entry and every other entry alike, the answer this rule gave
  // everywhere before there were bounds at all.
  const bounds = calls.map((c) =>
    c.length === 0 ? null : c.length === 1 ? armRowBounds(catalog, c[0]!, depth) : UNBOUNDED_ROWS,
  )
  const unpadded = unpaddedParticipants(bounds)
  return calls.map((c, i) => c.length > 0 && !unpadded[i])
}

/**
 * Set-returning FuncCalls under `node`, SubLink subtrees excluded — an
 * SRF inside a subquery expands in that query's own projection and takes
 * no part in this list's lockstep.
 */
function setReturningCallsIn(catalog: NullabilityCatalog, node: Node): FuncCall[] {
  const rec = node as Record<string, unknown>
  if ('SubLink' in rec) return []
  const found: FuncCall[] = []
  if ('FuncCall' in rec) {
    const fc = rec['FuncCall'] as FuncCall
    if (!fc.over && isSetReturningCall(catalog, fc)) found.push(fc)
  }
  for (const value of Object.values(rec)) {
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v && typeof v === 'object') found.push(...setReturningCallsIn(catalog, v as Node))
      }
    } else if (value && typeof value === 'object') {
      found.push(...setReturningCallsIn(catalog, value as Node))
    }
  }
  return found
}

/**
 * Whether a set-returning call outside FROM decides how many rows a SELECT has, down to none:
 * one in its target list, ORDER BY, GROUP BY or DISTINCT ON.
 */
export function setReturningOutsideFrom(catalog: NullabilityCatalog, select: SelectStmt): boolean {
  return [
    ...(select.targetList ?? []),
    ...(select.sortClause ?? []),
    ...(select.groupClause ?? []),
    ...(select.distinctClause ?? []),
  ].some((term) => setReturningCallsIn(catalog, term).length > 0)
}

/**
 * Which lockstep participants the padding CANNOT reach.
 *
 * The expansion runs to the LONGEST participant's row count and pads every
 * shorter one after it has returned, so a participant is never padded when
 * its own row count is at least every other one's maximum. `null` marks a
 * non-participant — it neither pads nor is padded, and is left out of the
 * comparison in both directions.
 *
 * A lone participant falls out of the same arithmetic rather than needing
 * its own rule: with no others, the maximum to cover is zero.
 */
export function unpaddedParticipants(bounds: (RowBounds | null)[]): boolean[] {
  return bounds.map((b, i) => {
    if (!b) return true
    let othersMax = 0
    for (let j = 0; j < bounds.length; j++) {
      const other = bounds[j]
      if (j !== i && other) othersMax = Math.max(othersMax, other.max)
    }
    return b.min >= othersMax
  })
}

/**
 * Whether a `TABLESAMPLE` clause provably keeps EVERY row, so the alias
 * still stands for the whole relation and the `sampled` flag would be a
 * refusal with nothing behind it.
 *
 * A percentage of exactly 100 does, for both built-in methods (measured
 * over repeated executions). Nothing else qualifies, and the neighbouring
 * value is the argument for why: `BERNOULLI (99)` really drops rows — 489
 * to 497 of 500 across twelve runs — while `SYSTEM (99)` kept all 500 of
 * them, because SYSTEM samples by PAGE and a small table is one page. Read
 * as "a high fraction keeps everything", SYSTEM (99) would look like the
 * evidence; it is an artifact of the table's size, and the same clause on a
 * larger one drops whole pages.
 *
 * So the test is EQUALITY WITH 100, not a threshold, and the two are not
 * neighbouring readings of one rule — one is a fact about the clause, the
 * other a guess about the data. `100.0` counts: the fraction is a
 * percentage, and the parser spills it to `fval` rather than `ival`.
 *
 * The method name is checked because TABLESAMPLE is EXTENSIBLE. A custom
 * method's argument need not even be a percentage — `tsm_system_rows` takes
 * a ROW COUNT, where 100 means a hundred rows and not all of them.
 */
export function tableSampleKeepsEveryRow(
  method: Node[] | undefined,
  args: Node[] | undefined,
): boolean {
  const parts = (method ?? []).map((n) => stringVal(n)).filter((p): p is string => !!p)
  const name = parts[parts.length - 1]?.toLowerCase()
  if (name !== 'bernoulli' && name !== 'system') return false
  if ((args ?? []).length !== 1) return false
  const ac = (args![0] as Record<string, unknown>)['A_Const'] as
    { ival?: { ival?: number }; fval?: { fval?: string }; isnull?: boolean } | undefined
  if (!ac || ac.isnull) return false
  if ('ival' in ac) return (ac.ival?.ival ?? 0) === 100
  if ('fval' in ac) return Number(ac.fval?.fval) === 100
  return false
}

/**
 * Whether a table-function FROM item provably emits at least one row.
 *
 * The arms of a `ROWS FROM` expand in LOCKSTEP to the longest one, padding
 * the rest — so the item's row count is the MAXIMUM over the arms, and one
 * arm with a guaranteed row carries the whole item. That is the same
 * `armRowBounds` the padding rule already computes, read for its minimum
 * instead of compared against the others' maximum.
 *
 * `WITH ORDINALITY` is irrelevant here: the counter is a column of the item,
 * not a participant, so it cannot add a row to an item that has none.
 */
export function rangeFunctionGuaranteesRow(
  catalog: NullabilityCatalog,
  rf: RangeFunction,
  depth: number,
): boolean {
  return (rf.functions ?? []).some((fnItem) => {
    const items = (fnItem as Record<string, unknown>)['List'] as { items?: Node[] } | undefined
    const fc = (items?.items?.[0] as Record<string, unknown> | undefined)?.['FuncCall'] as
      FuncCall | undefined
    return !!fc && armRowBounds(catalog, fc, depth).min >= 1
  })
}

/**
 * How many rows one lockstep participant emits — a `ROWS FROM` arm, or a
 * target-list entry's set-returning call. Only what can be PROVED: the
 * default is "none guaranteed, no ceiling", which pads everything, as the
 * rule did uniformly before.
 *
 * Three readings, and the asymmetry between them is the whole point — a
 * participant survives on its MINIMUM and pads others on their MAXIMUM.
 *
 *   - A call that returns ONE VALUE contributes exactly ONE ROW. That
 *     includes a strict function handed NULL, which still emits its row,
 *     of NULLs (measured — it is why the strict short-circuit exists).
 *   - `generate_series` over constant integer bounds emits exactly
 *     `hi - lo + 1` rows, and NONE when the range runs backwards. Both
 *     halves are needed: the count is this rule's only source of a minimum
 *     above one.
 *   - A SETOF function whose body provably yields a single row emits AT
 *     MOST one — and possibly none, because a STRICT one handed NULL never
 *     runs its body at all. `guaranteesSingleRow` is the same predicate the
 *     scalar-sublink path uses, asked of the body rather than the subquery.
 */
export function armRowBounds(catalog: NullabilityCatalog, fc: FuncCall, depth: number): RowBounds {
  if (!isSetReturningCall(catalog, fc)) return { min: 1, max: 1 }

  const name = funcName(fc)
  const schema = funcSchema(fc)
  const meta = catalog.resolveFunctionMetadata(schema, name)
  if (meta) {
    if (!sqlBodyGuaranteesSingleRow(catalog, meta, depth)) return UNBOUNDED_ROWS
    // The body runs on every call unless STRICTNESS can stop it, and it can
    // only stop it through an argument — so a strict call with arguments is
    // the one shape whose minimum stays zero. Nothing here reads the
    // arguments themselves; a strict call whose arguments are all provably
    // non-null does run, and would raise the minimum to one, but no bound in
    // this rule needs it yet.
    const canBeSkipped = meta.strict && meta.args.length > 0
    return { min: canBeSkipped ? 0 : 1, max: 1 }
  }
  // No user metadata: an OVERLOADED user name, or a builtin.
  //
  // An overloaded name is answered by CONSENSUS over its candidates — the
  // same quantifier the shape and flag rules take, and for the same reason:
  // whichever overload PostgreSQL picks, a bound every candidate satisfies
  // holds. It is a question the body map could not be asked until it was
  // keyed by SIGNATURE (2026-08-22); under the name key an overloaded name's
  // bodies collided, and one candidate's body would have answered for all of
  // them. srf-padding-overloaded-user-fn.sql is the claim, and
  // body-shape-overload-collision.sql the neighbouring shape that must not
  // move — consensus over the candidates is not the same permission as
  // reading ONE candidate's body for its flags.
  const candidates = catalog.resolveFunctionShapes(schema, name)
  if (candidates.length > 0) {
    if (!candidates.every((c) => sqlBodyGuaranteesSingleRow(catalog, c, depth)))
      return UNBOUNDED_ROWS
    const canBeSkipped = candidates.some((c) => c.strict && c.args.length > 0)
    return { min: canBeSkipped ? 0 : 1, max: 1 }
  }
  // The series count is a pg_catalog fact and must not be read off a name
  // the user catalog claims — the same precedence
  // `resolveBuiltinFunctionShape` sits behind one branch over, which the
  // empty candidate list above has already established.
  const series = constantSeriesLength(fc, name, schema)
  return series === null ? UNBOUNDED_ROWS : { min: series, max: series }
}

/**
 * `generate_series(lo, hi)` over constant integers — the two-argument form
 * only, whose step is 1. A three-argument call carries its own step and a
 * backwards one is legal, so the count is not this expression; the other
 * overloads (numeric, timestamp) are not integer arithmetic at all.
 */
function constantSeriesLength(
  fc: FuncCall,
  name: string,
  schema: string | undefined,
): number | null {
  if (name !== 'generate_series') return null
  if (schema !== undefined && schema !== 'pg_catalog') return null
  const args = fc.args ?? []
  if (args.length !== 2) return null
  const lo = constantIntegerValue(args[0]!)
  const hi = constantIntegerValue(args[1]!)
  if (lo === null || hi === null) return null
  return Math.max(0, hi - lo + 1)
}

/**
 * Whether a `LANGUAGE sql` function's body provably yields exactly one row.
 * Shape only — no target analysis, so no recursion into the body's own
 * expressions and no `fnCtx` to establish.
 */
function sqlBodyGuaranteesSingleRow(
  catalog: NullabilityCatalog,
  meta: FunctionInfo,
  depth: number,
): boolean {
  if (meta.language !== 'sql' || meta.isAggregate) return false
  checkDepth(depth)
  const bodyAst = catalog.fnBodyAsts.get(`${meta.schema}.${meta.name}(${meta.argTypes})`)
  const node = bodyAst as Record<string, unknown> | undefined
  if (!node || !('SelectStmt' in node)) return false
  return guaranteesSingleRow(catalog, node['SelectStmt'] as SelectStmt)
}

/**
 * Whether a call returns a set. Two catalog answers, both measured rather
 * than curated (adversarial-3 findings 1 and 2): `pg_proc.proretset` by
 * CONSENSUS over the name's candidates, and the snapshot's pg_catalog SRF
 * name set for a name the user catalog does not carry.
 *
 * Both replace a question asked of a smaller universe than it ranges
 * over. The single-candidate shortcut answered null for any OVERLOADED
 * name, so two overloads of one SETOF function were invisible here while
 * the notNull rule read both of their return types; and the hand-curated
 * builtin table held 21 of PG18's 71 non-pg_stat/pg_ls SRFs. Neither
 * under-report cost the unrecognised call anything it had — but
 * `srfPaddedTargets` needs a count of two, so one of them turned the
 * padding rule off for the ENTIRE target list and left the recognised
 * call carrying a notNull PostgreSQL pads away.
 */
function isSetReturningCall(catalog: NullabilityCatalog, fc: FuncCall): boolean {
  const name = funcName(fc)
  const schema = funcSchema(fc)
  const known = catalog.functionReturnsSet(schema, name)
  if (known !== null) return known
  return (schema === undefined || schema === 'pg_catalog') && catalog.isSetReturningBuiltin(name)
}

/**
 * An ungrouped aggregate query (or HAVING without GROUP BY) emits its row
 * even over zero input rows, so its output rows do not imply the WHERE
 * ever evaluated TRUE. Syntactic scan of the target list; SubLinks are NOT
 * descended into — an aggregate inside a subquery belongs to the
 * subquery's scope, not this one. Window invocations (`over` present) are
 * per-row and do not make the query aggregate, but their arguments can
 * still contain a plain aggregate, so recursion continues through them.
 */
export function selectEmitsRowsWithoutInput(
  catalog: NullabilityCatalog,
  stmt: SelectStmt,
): boolean {
  if (stmt.havingClause) return true
  const containsAggregate = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(containsAggregate)
    if (!node || typeof node !== 'object') return false
    const obj = node as Record<string, unknown>
    if ('SubLink' in obj) return false
    if ('FuncCall' in obj) {
      const fc = obj['FuncCall'] as FuncCall & { agg_star?: boolean; agg_within_group?: boolean }
      if (!fc.over) {
        if (fc.agg_star || fc.agg_within_group || fc.agg_filter) return true
        const parts = (fc.funcname ?? []).map((f) => stringVal(f))
        const name = parts[parts.length - 1] ?? ''
        const schema = parts.length >= 2 ? parts[parts.length - 2] : undefined
        if (name && isAggregateByName(catalog, name, schema)) return true
      }
      return containsAggregate(fc.args)
    }
    return Object.values(obj).some(containsAggregate)
  }
  return containsAggregate(stmt.targetList)
}

/**
 * Whether a scalar subquery provably returns AT LEAST ONE ROW because a
 * UNION branch does.
 *
 *   (SELECT count(*) FROM reviews r WHERE r.product_id = p.id UNION SELECT 7)
 *
 * A UNION is non-empty as soon as ONE branch is: deduplication removes
 * duplicates, never the last row. So a branch that is itself exactly-one — a
 * bare `SELECT 7` — settles the whole node whatever the other branch scans,
 * and no fact about the scanned relation is needed. INTERSECT and EXCEPT are
 * rejected because either can delete every row the left branch produced,
 * which is what `except_empties` and `intersect_empties` witness.
 *
 * At-least-one is the right predicate here for the same reason it is in
 * `subqueryKeyEntailedNonEmpty` below: several rows RAISE rather than
 * evaluating to NULL, and a raise returns nothing to contradict anything.
 *
 * This settles the ROW COUNT only. What that row CONTAINS is
 * `combineSetOperation`'s answer, and it takes the AND across branches — so
 * `SELECT NULL UNION SELECT NULL` is guaranteed its row and still nullable,
 * decided by the branches rather than by the count.
 *
 * LIMIT and OFFSET sit on the set-operation node itself and can strip the
 * row back off after the union produced it, so they are rejected here rather
 * than inside a branch.
 */
export function unionArmEntailsNonEmpty(catalog: NullabilityCatalog, select: SelectStmt): boolean {
  if (select.op !== 'SETOP_UNION') return false
  if (select.limitCount || select.limitOffset) return false
  // `A UNION B UNION C` nests to the left, so a branch may be a set
  // operation in its own right and answers for itself.
  return [select.larg, select.rarg].some(
    (arm) => !!arm && (guaranteesSingleRow(catalog, arm) || unionArmEntailsNonEmpty(catalog, arm)),
  )
}

/**
 * A scalar subquery proven non-empty by an `EXISTS` the STATEMENT'S OWN
 * WHERE already carries — the third route to at-least-one, after the key
 * and the UNION arm.
 *
 * `UPDATE products p … WHERE … AND EXISTS (SELECT 1 FROM categories c
 * WHERE c.id = p.category_id AND c.deleted_at IS NULL) … RETURNING
 * (SELECT c.name FROM categories c WHERE c.id = p.category_id)`. Every row
 * that survives to RETURNING passed that EXISTS, so a categories row with
 * that id exists, so the RETURNING subquery finds one.
 *
 * A KEY cannot reach this. There IS a foreign key from products.category_id
 * to categories.id, and it entails nothing, because the column is NULLABLE —
 * a product with no category dangles legitimately. The EXISTS is what rules
 * that row out, and it rules it out per-row rather than per-schema.
 *
 * The direction of the two WHEREs is the whole subtlety, and they are held
 * to different standards on purpose:
 *
 *   The EXISTS may carry EXTRA conjuncts. `AND c.deleted_at IS NULL` makes
 *     it harder to satisfy, so a row passing it still witnesses the weaker
 *     "a row with this id exists". A stronger premise is free.
 *   The SUBQUERY may not. Its WHERE must be EXACTLY the correlation
 *     equality — an extra conjunct there could exclude the very row the
 *     EXISTS witnessed, and then non-emptiness is not entailed at all.
 *
 * A subquery that locks the row may lose it: it can be deleted, or be skipped.
 *
 * `rowsImplyWhere` is required because that is the flag saying every
 * emitted row passed this WHERE. Without it the WHERE is a filter applied
 * somewhere else in the statement and proves nothing about these rows.
 */
export function existsWitnessEntailsSubquery(select: SelectStmt, scope: Scope): boolean {
  if (!scope.rowsImplyWhere || !scope.whereClause) return false
  if (select.lockingClause?.length) return false
  const want = correlatedScanWitness(select)
  if (!want) return false
  // The WHERE tested the row before the write.
  const set = scope.dmlSetColumns
  if (set?.alias === want.outerAlias && set.columns.has(want.outerColumn)) return false

  const conjuncts: Node[] = []
  const flatten = (n: Node | undefined): void => {
    if (!n) return
    const be = (n as Record<string, unknown>)['BoolExpr'] as
      { boolop?: string; args?: Node[] } | undefined
    if (be?.boolop === 'AND_EXPR') {
      for (const a of be.args ?? []) flatten(a)
      return
    }
    conjuncts.push(n)
  }
  flatten(scope.whereClause)

  for (const c of conjuncts) {
    const sl = (c as Record<string, unknown>)['SubLink'] as
      { subLinkType?: string; subselect?: Node } | undefined
    if (sl?.subLinkType !== 'EXISTS_SUBLINK' || !sl.subselect) continue
    const sub = (sl.subselect as Record<string, unknown>)['SelectStmt'] as SelectStmt | undefined
    if (!sub) continue
    const got = correlatedScanWitness(sub, true)
    if (
      got &&
      got.schema === want.schema &&
      got.relation === want.relation &&
      got.column === want.column &&
      got.outerAlias === want.outerAlias &&
      got.outerColumn === want.outerColumn
    ) {
      return true
    }
  }
  return false
}

/**
 * The row a single-relation correlated scan is keyed on, as a `RowWitness`.
 *
 * `extraQuals` says which side is being read. False is the CONSUMER, whose
 * WHERE must be the correlation equality and nothing else. True is the
 * WITNESS, where further conjuncts only narrow what it took to get here and
 * the equality need only be one of them.
 */
function correlatedScanWitness(select: SelectStmt, extraQuals = false): RowWitness | null {
  if (select.op && select.op !== 'SETOP_NONE') return null
  if (select.limitCount || select.limitOffset) return null
  if (select.havingClause || select.groupClause?.length || select.withClause) return null
  if ((select.fromClause?.length ?? 0) !== 1 || !select.whereClause) return null
  const rv = (select.fromClause![0] as Record<string, unknown>)['RangeVar'] as RangeVar | undefined
  if (!rv?.relname) return null
  const inner = rv.alias?.aliasname ?? rv.relname

  let eq = equalityColumnRefs(select.whereClause)
  if (!eq && extraQuals) {
    const be = (select.whereClause as Record<string, unknown>)['BoolExpr'] as
      { boolop?: string; args?: Node[] } | undefined
    if (be?.boolop === 'AND_EXPR') {
      for (const a of be.args ?? []) {
        const candidate = equalityColumnRefs(a)
        if (candidate && candidate.some((r) => r.alias === inner)) {
          eq = candidate
          break
        }
      }
    }
  }
  if (!eq) return null

  for (const [self, outer] of [
    [eq[0], eq[1]],
    [eq[1], eq[0]],
  ] as const) {
    if (self.alias !== inner || outer.alias === inner) continue
    return {
      schema: rv.schemaname,
      relation: rv.relname,
      column: self.column,
      outerAlias: outer.alias,
      outerColumn: outer.column,
    }
  }
  return null
}

/**
 * Whether a scalar subquery provably returns AT LEAST ONE ROW because its
 * WHERE keys into a relation a key guarantees a match in.
 *
 *   (SELECT p2.name FROM products p2 WHERE p2.id = p.id) FROM products p
 *   (SELECT o.customer_id FROM orders o WHERE o.id = s.order_id)
 *
 * At-least-one is the right predicate here, not exactly-one: a scalar
 * subquery returning several rows RAISES rather than evaluating to NULL
 * (measured, through an inheritance tree with duplicate keys), and a raise
 * returns no rows to contradict anything. That is why this sits BESIDE
 * `guaranteesSingleRow` rather than inside it — the two license the same
 * propagation for different reasons.
 *
 * Two ways to have the match, and the first needs no constraint at all:
 *
 *   - SELF-LOOKUP. The subquery scans the relation the OUTER query is
 *     scanning and keys on the same column, so the outer row itself is in
 *     the scanned set and matches. The only catalog fact needed is that the
 *     column is NOT NULL, since a NULL key matches nothing — not even
 *     itself. What does need care is the scan MODE: an `ONLY` subquery under
 *     a tree-scanning outer reads a SUBSET, and the outer row may be the
 *     child row it excludes.
 *   - FOREIGN KEY. The outer column is a NOT NULL key referencing exactly
 *     the subquery's relation and column, with the adapter's gates.
 *
 * Either way that settles ONE relation — the ANCHOR, the one the WHERE keys
 * into. A subquery whose FROM carries JOINs needs the anchor row to reach
 * the output through them as well, which is `anchorSurvivesJoins`.
 *
 * The outer relation must be PRESENT — a NULL-extended slice has a NULL key
 * — and both relations must be plain tables. The WHERE must be exactly the
 * equality: another conjunct can empty the result, which is the whole claim.
 * GROUP BY, HAVING, LIMIT, OFFSET and set operations are rejected for the
 * same reason `guaranteesSingleRow` rejects them.
 */
export function subqueryKeyEntailedNonEmpty(
  catalog: NullabilityCatalog,
  select: SelectStmt,
  scope: Scope,
): boolean {
  if (select.op && select.op !== 'SETOP_NONE') return false
  if (select.limitCount || select.limitOffset) return false
  if (select.havingClause || select.groupClause?.length) return false
  if ((select.fromClause?.length ?? 0) !== 1 || !select.whereClause) return false
  // A row that is locked may be gone by then, or skipped.
  if (select.lockingClause?.length) return false

  const from = subqueryFromTree(select.fromClause![0]!)
  if (!from) return false
  const rels: SubqueryRelation[] = []
  for (const r of from.rels) {
    const resolved = catalog.resolveTable(r.schemaname, r.relname)
    if (!resolved) return false
    rels.push({
      ...r,
      schema: resolved.schema,
      name: resolved.name,
      catalogColumns: resolved.columns,
    })
  }

  const equalities = equalityColumnRefConjuncts(select.whereClause)
  if (!equalities) return false

  for (const anchor of rels) {
    for (const [outerAlias, outer] of scope.aliases) {
      if (outer.kind !== 'table' || !outer.table) continue
      if (outer.joinState !== REQUIRED || outer.reread) continue
      const oriented = equalities.map((eq) => {
        if (eq[0].alias === anchor.alias && eq[1].alias === outerAlias) {
          return { inner: eq[0], outer: eq[1] }
        }
        if (eq[1].alias === anchor.alias && eq[0].alias === outerAlias) {
          return { inner: eq[1], outer: eq[0] }
        }
        return null
      })
      if (oriented.some((pair) => pair === null)) continue

      // Both sides of the correlation may be renamed by an alias column list,
      // and the outer and inner ones live in different structures — a
      // RelationEntry out here, the reduced SubqueryRelation in there. Every
      // catalog question below is keyed by the catalog's names.
      const columns = oriented.map((pair) => {
        const outerCol = entryCatalogColumn(outer, pair!.outer.column)
        const innerCol = subqueryCatalogColumn(anchor, pair!.inner.column)
        return outerCol === undefined || innerCol === undefined
          ? null
          : ([outerCol, innerCol] as const)
      })
      if (columns.some((pair) => pair === null)) continue
      const resolvedColumns = columns as readonly (readonly [string, string])[]

      const outerScansTree = outer.scanInh !== false
      const selfLookup =
        outer.table.schema === anchor.schema &&
        outer.table.name === anchor.name &&
        resolvedColumns.every(([outerCol, innerCol]) => outerCol === innerCol) &&
        (anchor.scansTree || !outerScansTree) &&
        resolvedColumns.every(([outerCol]) =>
          outerScansTree
            ? catalog.resolveColumnNotNullTree(outer.table!.schema, outer.table!.name, outerCol)
            : catalog.resolveColumnNotNull(outer.table!.schema, outer.table!.name, outerCol),
        )
      const keyed =
        selfLookup ||
        keyEntailsColumns(
          catalog,
          { schema: outer.table.schema, name: outer.table.name, scansTree: outerScansTree },
          anchor,
          resolvedColumns,
        )
      if (!keyed) continue
      if (anchorSurvivesJoins(catalog, rels, from.joins, anchor)) return true
    }
  }
  return false
}

/**
 * The catalog name behind a column a correlated subquery's WHERE or ON
 * names, through that relation's alias column list. `undefined` when the
 * relation does not answer to the name at all — which PostgreSQL rejects,
 * and which must not silently read the catalog's column of the same name.
 */
function subqueryCatalogColumn(r: SubqueryRelation, used: string): string | undefined {
  const cols = r.catalogColumns ?? []
  if (!r.columnAliases) return cols.includes(used) ? used : undefined
  const i = cols.map((c, k) => r.columnAliases![k] ?? c).indexOf(used)
  return i >= 0 ? cols[i] : undefined
}

/**
 * A subquery FROM item flattened into its relations and its joins, or null
 * for anything the reading cannot see through. Join TYPES are kept: which
 * side a join preserves is half of what `anchorSurvivesJoins` asks.
 *
 * Every leaf must be a plain relation and every join must carry an ON
 * clause: a subquery, a VALUES list or a function has rows this reasoning
 * knows nothing about, and a CROSS join (or a USING/NATURAL one, whose
 * equality is implied rather than written) ends the read rather than being
 * guessed at.
 */
function subqueryFromTree(
  item: Node,
): { rels: Omit<SubqueryRelation, 'schema' | 'name'>[]; joins: SubqueryJoin[] } | null {
  const node = item as Record<string, unknown>
  if ('RangeVar' in node) {
    const rv = node['RangeVar'] as {
      schemaname?: string
      relname?: string
      inh?: boolean
      alias?: { aliasname?: string; colnames?: Node[] }
    }
    if (!rv.relname) return null
    return {
      rels: [
        {
          alias: rv.alias?.aliasname ?? rv.relname,
          schemaname: rv.schemaname,
          relname: rv.relname,
          scansTree: rv.inh === true,
          ...(rv.alias?.colnames && rv.alias.colnames.length > 0
            ? { columnAliases: rv.alias.colnames.map((n) => stringVal(n)) }
            : {}),
        },
      ],
      joins: [],
    }
  }
  if ('JoinExpr' in node) {
    const j = node['JoinExpr'] as JoinExpr
    if (!j.quals || j.usingClause?.length || j.isNatural) return null
    const left = j.larg ? subqueryFromTree(j.larg) : null
    const right = j.rarg ? subqueryFromTree(j.rarg) : null
    if (!left || !right) return null
    return {
      rels: [...left.rels, ...right.rels],
      joins: [
        ...left.joins,
        ...right.joins,
        {
          jointype: j.jointype ?? 'JOIN_INNER',
          quals: j.quals,
          leftAliases: left.rels.map((r) => r.alias),
          rightAliases: right.rels.map((r) => r.alias),
        },
      ],
    }
  }
  return null
}

/**
 * Whether the ANCHOR row is guaranteed to reach the subquery's output —
 * the composition step, and the whole of what a FROM with joins adds over
 * a FROM with one relation.
 *
 *   (SELECT c.email FROM customers c JOIN orders o ON o.customer_id = c.id
 *     WHERE o.id = s.order_id)
 *
 * The outer key settles `o`: the row exists. Every join between the anchor
 * and the output then has to answer one of two things.
 *
 *   - It PRESERVES the anchor's side, and nothing more is needed: a LEFT
 *     join keeps its left side whatever the qual does, a RIGHT join its
 *     right, a FULL join both. What sits on the other side, and whether
 *     anything inside that side filters it, cannot remove the anchor row.
 *   - It can DROP the anchor row — an INNER join, or an outer join with the
 *     anchor on the side it extends — and then the row must MATCH. A NOT
 *     NULL key carried by a relation already settled, pointing at a
 *     relation on the other side that no join inside that side has dropped,
 *     is what proves it does. That relation is then settled too, so the
 *     next join out can key from it.
 *
 * The direction is the entire content of the second arm and is not
 * symmetric: `o.customer_id = c.id` read from `c` says every order has a
 * customer, which is silent about a customer with no orders — anchoring on
 * `c` there and expecting a row is how the composition goes wrong
 * (measured: NULL).
 *
 * The key must be carried by a relation already SETTLED, not merely by one
 * standing on the anchor's side: a relation the anchor's side acquired
 * through a preserving join may have no row at all, and a NULL-extended one
 * carries a NULL key that points at nothing
 * (`fk-entail-subquery-join-unsettled-key.sql`).
 */
function anchorSurvivesJoins(
  catalog: NullabilityCatalog,
  rels: SubqueryRelation[],
  joins: SubqueryJoin[],
  anchor: SubqueryRelation,
): boolean {
  const settled = new Set([anchor.alias])
  // Innermost first: the flattening appends a join after both its sides, so
  // a settled relation is available to every join that encloses it.
  for (const j of joins) {
    const anchorOnLeft = j.leftAliases.includes(anchor.alias)
    const anchorOnRight = j.rightAliases.includes(anchor.alias)
    if (!anchorOnLeft && !anchorOnRight) continue
    const preservesAnchor =
      j.jointype === 'JOIN_FULL' ||
      (j.jointype === 'JOIN_LEFT' && anchorOnLeft) ||
      (j.jointype === 'JOIN_RIGHT' && anchorOnRight)
    if (preservesAnchor) continue
    if (!joinMatchesAnchor(catalog, j, rels, joins, settled, anchorOnLeft)) return false
  }
  return true
}

/**
 * Whether this join provably matches the anchor row, adding the relation it
 * settles to `settled`. The anchor's side supplies the key; the other side
 * supplies the row it points at, which must still be there.
 */
function joinMatchesAnchor(
  catalog: NullabilityCatalog,
  j: SubqueryJoin,
  rels: SubqueryRelation[],
  joins: SubqueryJoin[],
  settled: Set<string>,
  anchorOnLeft: boolean,
): boolean {
  const eq = equalityColumnRefs(j.quals)
  if (!eq) return false
  const anchorSide = anchorOnLeft ? j.leftAliases : j.rightAliases
  const otherSide = anchorOnLeft ? j.rightAliases : j.leftAliases

  for (const [refCol, targetCol] of [
    [eq[0], eq[1]],
    [eq[1], eq[0]],
  ] as const) {
    if (!settled.has(refCol.alias) || !anchorSide.includes(refCol.alias)) continue
    if (!otherSide.includes(targetCol.alias)) continue
    const referencing = rels.find((r) => r.alias === refCol.alias)
    const referenced = rels.find((r) => r.alias === targetCol.alias)
    if (!referencing || !referenced) continue
    // Both relations of the subquery's own join may carry an alias column
    // list, so the ON clause is in the query's names and the key is not.
    const refCat = subqueryCatalogColumn(referencing, refCol.column)
    const tgtCat = subqueryCatalogColumn(referenced, targetCol.column)
    if (refCat === undefined || tgtCat === undefined) continue
    // The key says the row exists in the TABLE; this join finds it only if
    // no join inside the other side has dropped it.
    if (!subtreePreserves(joins, otherSide, targetCol.alias)) continue
    if (!keyEntails(catalog, referencing, refCat, referenced, tgtCat)) continue
    settled.add(targetCol.alias)
    return true
  }
  return false
}

/**
 * Check whether a target list contains an aggregate function call.
 * Aggregates are detected by name (count, max, sum, avg, min, and others
 * ending in common aggregate names) or by agg_star on FuncCall.
 */
export function targetListHasAggregate(catalog: NullabilityCatalog, targetList?: Node[]): boolean {
  if (!targetList) return false
  for (const target of targetList) {
    const rt = unwrapResTarget(target)
    if (rt.val && exprHasAggregate(catalog, rt.val)) return true
  }
  return false
}

function exprHasAggregate(catalog: NullabilityCatalog, expr: Node): boolean {
  const node = expr as Record<string, unknown>
  if ('FuncCall' in node) {
    const fc = node['FuncCall'] as FuncCall
    // A call carrying OVER is a WINDOW call, and a window call collapses
    // NOTHING: `sum(x) OVER ()` yields one row per input row, so an empty
    // input yields no rows at all. The sole consumer is
    // `guaranteesSingleRow`, where a wrong TRUE is the unsound direction —
    // a scalar sublink over zero rows is NULL, and a `LANGUAGE sql` body
    // that returns no row returns NULL. Measured six ways against PGlite at
    // both call sites, including `count(*) OVER ()`, which reached the same
    // wrong answer through the `agg_star` short-circuit without consulting
    // a name table at all.
    //
    // The ARGUMENTS still count: `sum(count(*)) OVER ()` is a single-group
    // aggregate query producing exactly one row, which the window function
    // then ranges over. Recursing preserves that reading, which the old
    // code reached by accident, via `sum` being an aggregate name.
    //
    // The two sibling aggregate tests have always excluded `over` (the
    // origin rule's `containsAggregate`, and the strict-scalar gate). This
    // was the one site that did not.
    if (fc.over) {
      for (const a of fc.args ?? []) {
        if (exprHasAggregate(catalog, a)) return true
      }
      return false
    }
    // count(*) is always an aggregate.
    if (fc.agg_star) return true
    // Check by function name against common built-in aggregates.
    const name = funcName(fc)
    // The user catalog first, then pg_catalog's own aggregate names.
    const meta = catalog.resolveFunctionMetadata(funcSchema(fc), name)
    if (meta?.isAggregate) return true
    if (!meta && catalog.isAggregateBuiltin(name)) return true
  }
  // Recurse into sub-expressions.
  if ('A_Expr' in node) {
    const ae = node['A_Expr'] as { lexpr?: Node; rexpr?: Node }
    if (ae.lexpr && exprHasAggregate(catalog, ae.lexpr)) return true
    if (ae.rexpr && exprHasAggregate(catalog, ae.rexpr)) return true
  }
  if ('BoolExpr' in node) {
    const be = node['BoolExpr'] as { args?: Node[] }
    for (const a of be.args ?? []) {
      if (exprHasAggregate(catalog, a)) return true
    }
  }
  if ('CoalesceExpr' in node) {
    const ce = node['CoalesceExpr'] as { args?: Node[] }
    for (const a of ce.args ?? []) {
      if (exprHasAggregate(catalog, a)) return true
    }
  }
  if ('TypeCast' in node) {
    const tc = node['TypeCast'] as { arg: Node }
    if (exprHasAggregate(catalog, tc.arg)) return true
  }
  if ('CaseExpr' in node) {
    const ce = node['CaseExpr'] as { args?: Node[]; defresult?: Node }
    for (const a of ce.args ?? []) {
      const wh = (a as Record<string, unknown>)['CaseWhen'] as
        { expr?: Node; result?: Node } | undefined
      if (wh?.expr && exprHasAggregate(catalog, wh.expr)) return true
      if (wh?.result && exprHasAggregate(catalog, wh.result)) return true
    }
    if (ce.defresult && exprHasAggregate(catalog, ce.defresult)) return true
  }
  if ('NamedArgExpr' in node) {
    const na = node['NamedArgExpr'] as { arg: Node }
    if (exprHasAggregate(catalog, na.arg)) return true
  }
  if ('RowExpr' in node) {
    const re = node['RowExpr'] as { args?: Node[] }
    for (const a of re.args ?? []) {
      if (exprHasAggregate(catalog, a)) return true
    }
  }
  if ('A_ArrayExpr' in node) {
    const ae = node['A_ArrayExpr'] as { elements?: Node[] }
    for (const e of ae.elements ?? []) {
      if (exprHasAggregate(catalog, e)) return true
    }
  }
  if ('MinMaxExpr' in node) {
    const mm = node['MinMaxExpr'] as { args?: Node[] }
    for (const a of mm.args ?? []) {
      if (exprHasAggregate(catalog, a)) return true
    }
  }
  if ('CollateClause' in node) {
    const cc = node['CollateClause'] as { arg: Node }
    if (exprHasAggregate(catalog, cc.arg)) return true
  }
  return false
}

/**
 * A STRICT SET-RETURNING builtin's totality does not depend on its arguments
 * being non-null, because a NULL argument makes it produce NO ROWS rather
 * than a row holding NULL — so there is nothing left to carry a NULL, and
 * the totality verdict stands whatever the arguments are.
 *
 * `callCanShortCircuit` already records exactly this and excludes
 * `returnsSet` for it ("a claim about columns of rows that do not exist
 * cannot be contradicted"). The totality branches did not consult it, and
 * applied the SCALAR premise — every argument non-null — to a call where
 * argument nullness cannot reach the output. That is the imprecision
 * recorded against sqlc for `pg_generate_series/GenerateSeries`.
 *
 * Strictness is the load-bearing half: a NON-strict SRF handed NULL runs its
 * body and may emit rows with NULLs in them.
 *
 * `ROWS FROM` is the neighbouring shape that must NOT move — there a longer
 * arm supplies rows the strict SRF did not and the PADDING makes its columns
 * nullable, which is a different rule applied elsewhere
 * (rowsfrom-pad-strict-srf.sql pins it).
 */
export function strictSrfIgnoresArgumentNullness(
  catalog: NullabilityCatalog,
  schema: string | undefined,
  name: string,
): boolean {
  return (
    (schema === undefined || schema === 'pg_catalog') &&
    catalog.isSetReturningBuiltin(name) &&
    catalog.isStrictBuiltin(name)
  )
}

export function isAggregateByName(
  catalog: NullabilityCatalog,
  name: string,
  schema: string | undefined,
): boolean {
  const meta = catalog.resolveFunctionMetadata(schema, name)
  return meta?.isAggregate ?? catalog.isAggregateBuiltin(name)
}

/**
 * Whether a body's final scan is non-empty because an EARLIER statement of
 * the same body inserted a row it must find.
 *
 *     INSERT INTO t VALUES (1, $1);  SELECT c FROM t WHERE c = $1
 *
 * A SQL function's statements run in sequence with the command counter
 * advanced between them, so the scan sees the insert — measured, and it is
 * the whole premise: `multi_stmt_fn('brand-new-value')` returns that value
 * out of a table that did not contain it.
 *
 * At-least-one is again the predicate (a scalar SQL function returns the
 * FIRST row, or NULL over none), so this joins `subqueryKeyEntailedNonEmpty`
 * and `unionArmEntailsNonEmpty` as a third route to it — and the third one
 * whose evidence is not in the statement being judged.
 *
 * The scan side is gated against everything that could drop the inserted
 * row on the way out: a WHERE that is more than the equality, HAVING,
 * OFFSET, `LIMIT 0`, more than one FROM item. GROUP BY is left alone
 * deliberately — grouping a non-empty input yields a non-empty result — and
 * so is DISTINCT.
 *
 * The insert side must plainly write ONE row that satisfies the equality:
 * a single-row VALUES (an `INSERT … SELECT` can insert none), no
 * `ON CONFLICT` (DO NOTHING can insert none), and the value landing in the
 * scanned column equal — as an expression, ignoring source positions — to
 * the equality's other side.
 *
 * And nothing else in the body may WRITE that table, which is the gate the
 * sequence matters for: a `DELETE FROM t` between the insert and the scan
 * would take the row back out.
 */
export function preludeInsertEntailsRow(
  catalog: NullabilityCatalog,
  sel: SelectStmt,
  prelude: Node[],
): boolean {
  if (prelude.length === 0) return false
  if (sel.havingClause || sel.limitOffset) return false
  if (sel.limitCount) {
    const n = constantIntegerValue(sel.limitCount)
    if (n === null || n < 1) return false
  }
  if ((sel.fromClause ?? []).length !== 1 || !sel.whereClause) return false
  const rv = (sel.fromClause![0] as Record<string, unknown>)['RangeVar'] as RangeVar | undefined
  if (!rv?.relname) return false
  const scanAlias = rv.alias?.aliasname ?? rv.relname

  // The WHERE must be `<scanned>.col = <expr>`, and `expr` must not be a
  // column of the scanned relation itself — `t.a = t.b` says nothing about
  // what was written.
  const ae = (sel.whereClause as Record<string, unknown>)['A_Expr'] as
    { kind?: string; name?: Node[]; lexpr?: Node; rexpr?: Node } | undefined
  if (!ae || (ae.kind ?? 'AEXPR_OP') !== 'AEXPR_OP') return false
  if ((ae.name ?? []).length !== 1 || stringVal(ae.name![0]!) !== '=') return false
  const columns = catalog.resolveTable(rv.schemaname, rv.relname)?.columns ?? []
  let column: string | null = null
  let value: Node | null = null
  for (const [a, b] of [
    [ae.lexpr, ae.rexpr],
    [ae.rexpr, ae.lexpr],
  ] as const) {
    const col = a ? scannedColumnName(a, scanAlias, columns) : null
    if (!col || !b) continue
    if (scannedColumnName(b, scanAlias, columns)) continue
    column = col
    value = b
    break
  }
  if (!column || !value) return false

  // The schema qualifier must match as WRITTEN, which refuses a body that
  // spells one statement `public.t` and the other `t`. Conservative: both
  // resolve the same way, and deciding that here would mean resolving a
  // search path at a point where being wrong is unsound.
  const targeting = prelude.filter((s) => {
    const t = statementWriteTarget(s)
    return t !== null && t.schemaname === rv.schemaname && t.relname === rv.relname
  })
  if (targeting.length !== 1) return false

  const ins = (targeting[0] as Record<string, unknown>)['InsertStmt'] as InsertStmt | undefined
  if (!ins || ins.onConflictClause) return false
  const written = singleRowInsertValue(ins, columns, column)
  return written !== null && sameExpression(written, value)
}

/**
 * The scanned relation's column named by `node`, or null.
 *
 * Both spellings occur and in the same corpus: an old-style body keeps what
 * was written (`WHERE val = $1`, unqualified), while a `BEGIN ATOMIC` body
 * comes back from PostgreSQL's deparser fully qualified — and qualified with
 * the FUNCTION's name for a parameter, `multi_stmt_atomic.a`, which is why
 * a two-part reference cannot be assumed to name the relation.
 *
 * An unqualified name is required to be a column the catalog agrees exists,
 * which settles the one doubt: that a bare name is really a parameter.
 */
function scannedColumnName(
  node: Node,
  scanAlias: string,
  columns: readonly string[],
): string | null {
  const fields = ((node as Record<string, unknown>)['ColumnRef'] as { fields?: Node[] })?.fields
  if (!fields) return null
  if (fields.length === 2) {
    return stringVal(fields[0]!) === scanAlias ? stringVal(fields[1]!) : null
  }
  if (fields.length === 1) {
    const name = stringVal(fields[0]!)
    return columns.includes(name) ? name : null
  }
  return null
}

/**
 * Whether `select` provably produces exactly one row.
 *
 * A scalar (EXPR_SUBLINK) subquery over zero rows evaluates to NULL, so this
 * predicate is what licenses propagating the inner column's nullability
 * outward. It must be conservative: every construct that can drop the row
 * count to zero has to be rejected.
 *
 * Two shapes qualify:
 *   - No FROM clause and no WHERE (`SELECT 1`) — always exactly one row.
 *     `SELECT 1 WHERE false` returns none, so the WHERE must be absent.
 *   - An ungrouped aggregate (`SELECT count(*) FROM t`) — the aggregate
 *     collapses any number of input rows, including zero, to one row.
 *
 * Rejected in both shapes:
 *   - `HAVING` — filters the single aggregate row away.
 *   - `LIMIT` / `OFFSET` — either can leave zero rows.
 *   - A set-returning call outside FROM, which can return none.
 *   - Set operations — `op` is set and the row count is unconstrained;
 *     a set-op node also carries no `fromClause`, so it would otherwise
 *     be mistaken for the FROM-less shape.
 */
export function guaranteesSingleRow(catalog: NullabilityCatalog, select: SelectStmt): boolean {
  // Set operations (UNION/INTERSECT/EXCEPT): row count unconstrained. Checked
  // first — these nodes have no fromClause/targetList of their own.
  if (select.op && select.op !== 'SETOP_NONE') return false
  // LIMIT / OFFSET can each strip the row away.
  if (select.limitCount || select.limitOffset) return false
  // HAVING filters whole groups, including the single ungrouped-aggregate row.
  if (select.havingClause) return false
  if (setReturningOutsideFrom(catalog, select)) return false

  const noFrom = !select.fromClause || select.fromClause.length === 0
  // A FROM-less SELECT is one row only when nothing can filter it out.
  if (noFrom) return !select.whereClause

  // An aggregate with no GROUP BY collapses to exactly one row.
  return targetListHasAggregate(catalog, select.targetList) && !select.groupClause
}

/**
 * Whether `select`'s GROUP BY guarantees every emitted group is non-empty.
 *
 * A plain `GROUP BY a` only emits groups that have at least one input row.
 * ROLLUP / CUBE / GROUPING SETS are different: they add super-aggregate rows
 * computed over the empty grouping set, so an empty input still emits one
 * row whose aggregates are NULL. Those forms must not license the
 * "aggregate over non-null input is non-null" rule.
 */
export function groupingGuaranteesNonEmptyGroups(select: SelectStmt): boolean {
  if (!select.groupClause || select.groupClause.length === 0) return false
  // A GroupingSet term does not disqualify the clause — the EMPTY generated
  // set does, and that is what emits a row with no input rows behind it
  // (measured: `GROUP BY GROUPING SETS (())` over zero rows gives one row,
  // sum NULL). A PLAIN top-level term appears in every generated set, so one
  // of those makes every generated set non-empty whatever the ROLLUP beside
  // it expands to — the same fact `collectGroupingSetColumns` already reads
  // to decide which columns a super-aggregate row blanks, asked here for the
  // first time (2026-08-22). Sufficient rather than exact: `GROUPING SETS
  // ((a), (b))` generates no empty set either and is refused.
  return select.groupClause.some((g) => !('GroupingSet' in (g as Record<string, unknown>)))
}
