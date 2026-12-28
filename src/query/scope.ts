import {
  type ColumnRef,
  type JoinExpr,
  type RangeFunction,
  type WithClause,
  cteGeneratedColumns,
  stringVal,
  unwrapCTE,
} from './statement-nodes.js'
import type { OutputNullability, ResolvedTable } from './types.js'
import type { Node } from 'libpg-query'

// The relations a query sees, and what its names mean.

export const REQUIRED = 0

export const OPTIONAL = 1

export const NOT_FOUND = 2

export type JoinState = typeof REQUIRED | typeof OPTIONAL | typeof NOT_FOUND

export function joinStateName(s: JoinState): string {
  return s === REQUIRED ? 'REQUIRED' : s === OPTIONAL ? 'OPTIONAL' : 'NOT_FOUND'
}

/**
 * A relation proven to hold a row for a key — see `Scope.rowWitnesses`.
 *
 * The relation is identified AS WRITTEN, by the schema qualifier and name a
 * `RangeVar` carries, and a consumer must match both. That is deliberately
 * syntactic: the same spelling in one statement resolves to the same relation
 * whether it names a CTE or a table, and resolving it further would mean
 * deciding which, at a point where being wrong is unsound rather than
 * conservative.
 */
export interface RowWitness {
  schema: string | undefined
  relation: string
  /** The witnessed relation's own column that the restriction keys on. */
  column: string
  /** The outer column the restriction equates it to. */
  outerAlias: string
  outerColumn: string
}

type RelationKind =
  'table' | 'view' | 'materialized-view' | 'subquery' | 'cte' | 'values' | 'function'

export interface RelationEntry {
  alias: string
  kind: RelationKind
  /** The AST node for subquery/CTE/VALUES, so we can recurse into it. */
  ast?: Node
  /** For tables/views: the resolved table (schema + name + columns). */
  table?: ResolvedTable
  /**
   * Whether this table reference scans the inheritance tree (`FROM p`) or
   * the named relation alone (`FROM ONLY p`, an INSERT target). Decides
   * which catalog flag a column read may rely on — see entryColumnNotNull.
   * Absent means tree, the conservative side.
   */
  scanInh?: boolean
  /**
   * Whether this reference is a `TABLESAMPLE` of the relation rather than the
   * relation (sweep-4 finding 3). The walk unwraps `RangeTableSample` and
   * registers what is underneath, so without this flag the alias stands for a
   * table whose rows the statement is not actually reading — and every fact
   * keyed on "the STORED rows of this relation" over-reads. `BERNOULLI (0)`
   * keeps none of them.
   *
   * Where finding 2 is a row-dropper the walk cannot SEE, this is one it does
   * not MODEL, so the flag is the modelling: a sampled relation is never a
   * key's side and is never preserved.
   */
  sampled?: boolean
  /**
   * A FROM item's alias COLUMN LIST — `FROM refunds_archive AS r(c0, c1, c2)`.
   *
   * The names the relation ANSWERS TO, positionally, which is not the same
   * question as what the catalog calls its columns. `table.columns` stays the
   * CATALOG names, because every catalog lookup behind this entry
   * (`entryColumnNotNull`, generation expressions, type OIDs, foreign keys,
   * check constraints) is keyed by them; this list is what a reference must
   * match and what star expansion must emit. PostgreSQL allows a PARTIAL list,
   * where the columns past its end keep their own names, so it is not
   * necessarily as long as `table.columns`.
   *
   * Absent when the item carries no list, which is the ordinary case and the
   * one where both questions have the same answer.
   */
  columnAliases?: string[]
  /** For CTEs: the column names (from aliascolnames or inferred). */
  cteColumns?: string[]
  /**
   * Columns a CTE's SEARCH / CYCLE clause appends to its output. They appear
   * in neither branch's target list, so they must be added after analyzing the
   * CTE query.
   */
  extraColumns?: OutputNullability[]
  /** For VALUES: the rows (valuesLists from SelectStmt). */
  valuesRows?: Node[]
  /** For table functions: the whole RangeFunction node (needs `ordinality`). */
  rangeFunction?: RangeFunction
  /**
   * Whether this FROM item provably emits AT LEAST ONE ROW — computed for
   * table functions from the same `armRowBounds` the lockstep padding takes.
   *
   * Recorded here rather than asked in the presence fixpoint because the
   * bounds need a recursion `depth` and the fixpoint has none: the producer
   * sits where the item is registered and the consumer reads a bit, the same
   * split `Scope.rowWitnesses` takes.
   */
  guaranteesRow?: boolean
  /** Memoized column list for a table function — see resolveTableFunctionColumns. */
  functionColumns?: { name: string; notNull: boolean }[]
  /**
   * Output positions belonging to a `ROWS FROM` arm the lockstep padding
   * reaches. Filled beside `functionColumns`, and read by the presence
   * grouping: a padded arm's columns go NULL while the ITEM is present, so
   * they are not members of the item's presence unit.
   */
  paddedFunctionColumns?: Set<number>
  /** Join nullability state. */
  joinState: JoinState
  /**
   * Engine-unique id of this relation reference, the building block of
   * origin rowPaths (see ColumnOrigin in types.ts). Two references to the
   * same memoized CTE share its inner analysis — and its inner instance
   * ids — so row identity lives in the chain of REFERENCE instances, each
   * re-export prepending its own.
   */
  instance: number
  /**
   * Identifier of the set of relations that are NULL-extended *together*.
   *
   * An outer join NULL-extends its optional side as a unit: in
   * `(a JOIN b) LEFT JOIN c`, either both `a` and `b` are present or the whole
   * composite row is absent — they can never be half-NULL. So proving one
   * member's row exists proves it for every member of the group.
   *
   * Relations joined by INNER JOIN inherit the enclosing group; each optional
   * side of an outer join starts a fresh one.
   */
  nullGroup: number
  /**
   * The CHAIN of null-extension units enclosing this entry, outermost
   * first — every optional slice whose absence NULL-extends this entry's
   * columns. Empty for an entry no outer join can extend. `nullGroup` is
   * the innermost element when the entry is OPTIONAL. Origins carry this
   * chain out through re-exports (ColumnOrigin.units), which is what lets
   * a pinned column certify presence for a DIFFERENT table: extension is
   * atomic per unit, so any pinned member of a unit proves every member's
   * slice present, and a pinned child-unit column proves every enclosing
   * unit present.
   */
  unitChain: number[]
  /**
   * Whether its row may be newer than the statement's snapshot, by which every other row is read:
   * at READ COMMITTED a row the statement locks or changes is read again once a concurrent change
   * of it commits, and a row it writes was never in the snapshot. The conditions of the query are
   * tested on that version too, and the constraints on one row hold of any. What one relation
   * says of another, a key above all, holds only within the snapshot.
   */
  reread?: boolean
  /**
   * For a view the statement writes through, whose `ast` is its definition as the written row
   * meets it: the definition as the row of before met it, and the columns the write leaves alone,
   * of which that one holds as well.
   */
  before?: { ast: Node; kept: ReadonlySet<string> }
  /** Synthetic producer used only for PG18 RETURNING old/new presence groups. */
  returningImage?: 'old' | 'new'
}

/**
 * One column visible in a scope.
 *
 * Either produced by a single relation, or merged from both sides of a
 * USING/NATURAL join — in which case it is a distinct column from either
 * constituent and has its own nullability rule.
 */
export interface VisibleColumn {
  name: string
  /** Producing relation; null for a merged column. */
  entry: RelationEntry | null
  /** Set only for a USING/NATURAL merged column. */
  merged: MergedColumn | null
}

/**
 * A column merged by USING or NATURAL. Every row of the join supplies it from
 * whichever side is present, so it is drawn from the left when the left is
 * there and the right otherwise — which makes it strictly less nullable than
 * either constituent in a FULL join.
 */
export interface MergedColumn {
  left: RelationEntry
  right: RelationEntry
  jointype: string
}

/**
 * One JoinExpr of a scope's FROM tree, flattened for the presence fixpoint:
 * the qual plus the alias names registered while walking each side (the
 * whole subtree, not just immediate children — null-extension applies to a
 * side as a unit).
 */
export interface JoinPredicate {
  jointype: string
  /**
   * The join's qual, or NULL for a join that has none — a CROSS JOIN, a
   * comma join, a NATURAL join sharing no column name, a USING join whose
   * merged name has no concrete owning entry.
   *
   * A qual-less join used to be absent from `scope.joins` entirely, which was
   * right for the ONE reader this array was built for and wrong for the three
   * that arrived later (sweep-4 finding 2). The fixpoint wants the QUAL; the
   * subtree readings want the join's TYPE and its two alias sets, and those
   * exist with or without one — so a side containing a CROSS JOIN read as a
   * leaf that drops nothing, and a key was entailed across a side that had
   * been emptied. Everything structural is recorded now, and the fixpoint
   * skips the entries with nothing to imply.
   */
  quals: Node | null
  leftAliases: string[]
  rightAliases: string[]
  /**
   * The joinState this JoinExpr was entered with. REQUIRED means no ancestor
   * join can null-extend this join's slice — for an INNER join that alone
   * proves its qual held for every emitted row, even when every relation
   * inside it is optional ((t FULL u) INNER (v FULL ck): nothing is present,
   * yet every row passed the inner qual).
   */
  incomingRequired: boolean
  /**
   * The null-group THIS join assigned to each side it made optional, absent
   * for a side it did not. Foreign-key entailment needs to tell "optional
   * because of this join" from "optional because of a deeper one": the key
   * constrains the referencing relation's STORED rows, so a side already
   * NULL-extended when it arrives here carries rows the key never saw.
   */
  leftOptionalGroup?: number
  rightOptionalGroup?: number
  /**
   * The JoinExpr AST node this predicate was built from — the join's stable
   * identity across fixpoint re-runs and scope rebuilds (DML channels,
   * set-operation branch re-analysis allocate fresh JoinPredicates and fresh
   * group ids for the same syntactic join). Only the joinAudit readout keys
   * on it; the walk itself never reads it.
   */
  node?: object
}

/**
 * The shape the subtree readings need of a join: which relations lie on each
 * side, and which side its type NULL-extends. `JoinPredicate` satisfies it,
 * and so does the flattened form of a subquery's own FROM tree — the two
 * readings are about join structure and nothing else.
 */
export interface JoinSides {
  jointype: string
  leftAliases: string[]
  rightAliases: string[]
}

/**
 * A relation named directly enough to ask the catalog about its keys: the
 * table it resolves to, and whether the reference scans the inheritance TREE
 * or only the relation's own rows — the split every per-column catalog fact
 * takes.
 */
export interface KeyedRelation {
  schema: string
  name: string
  scansTree: boolean
}

export interface Scope {
  /** alias → entry */
  aliases: Map<string, RelationEntry>
  /**
   * The scope's output columns, in order — what `SELECT *` expands to and
   * what an unqualified column name resolves against.
   *
   * Separate from `aliases` because the two answer different questions.
   * `aliases` maps a qualifier to a relation, which is how `a.id` resolves.
   * This list is the flattened, ordered set of *visible* columns, which is
   * what PostgreSQL exposes: a USING join contributes one merged column plus
   * each side's remainder, and the constituents' own copies stop being
   * visible even though `a.id` still resolves through `aliases`.
   *
   * A name occurring more than once here is ambiguous — PostgreSQL rejects
   * such a reference outright, so the walk must not silently pick one.
   */
  visible: VisibleColumn[]
  /** CTE name → (AST node, column names, generated SEARCH/CYCLE columns). */
  ctes: Map<string, { ast: Node; columns: string[]; extraColumns: OutputNullability[] }>
  /**
   * Join aliases that own no relation entry, mapped to the columns they
   * expose: PG14's `USING (a, b) AS x` (x names EXACTLY the merged columns,
   * in USING order) and a parenthesized join's own alias (`(a JOIN b …) AS
   * j`, which exposes the join's whole visible list). The pg-regress replay
   * found star expansion emitting ZERO columns for both — join.sql's
   * `SELECT x.* FROM J1_TBL JOIN J2_TBL USING (i) AS x` and privileges.sql's
   * `SELECT j.* FROM (atest5 a JOIN atest5 b USING (one)) j` — the
   * misalignment class.
   */
  joinAliases: Map<string, VisibleColumn[]>
  /** WHERE clause node (consulted at ColumnRef and ParamRef leaves). */
  whereClause?: Node
  /**
   * HAVING clause node — the same evidence as WHERE with one difference in
   * strength: every emitted row passed HAVING, INCLUDING the zero-input
   * ungrouped-aggregate row and super-aggregate rows, so HAVING guarantees
   * are consulted without the `rowsImplyWhere` gate. Aggregate calls are
   * opaque to the strict closure, so `max(col) = 'x'` proves nothing about
   * per-row `col` — only conjuncts over group keys or parameters land.
   */
  havingClause?: Node
  /**
   * The scope's join tree, flattened: one record per JoinExpr with an ON
   * qual, carrying the aliases registered under each side. Input to the
   * presence fixpoint (`resolveJoinImplications`).
   */
  joins: JoinPredicate[]
  /**
   * ON quals proven to have HELD for every row this scope emits — an INNER
   * join whose slice appears genuinely in every row, or an outer join whose
   * null-extendable side is proven present (only matched rows exist).
   * Consulted exactly like WHERE conjuncts for column guarantees and (gated
   * on `rowsImplyWhere`, same hazard) parameter narrowing.
   */
  impliedQuals: Node[]
  /**
   * Relations proven to HOLD A ROW for a key, on every row this scope emits.
   *
   * The sibling of `impliedQuals`, and separate from it because the fact has a
   * different shape: `impliedQuals` carries PREDICATES, which eight consumers
   * read as WHERE conjuncts, and this carries an EXISTENCE claim about a
   * relation, which is not a predicate over any output column and would mean
   * nothing to those readers.
   *
   * A FROM item whose emptiness removes the outer row is what produces one: if
   * the item scans `S WHERE S.k = X.c` and the row survived, then `S` has a
   * row with that key. What a consumer does with it is its own business —
   * today one reads it, to prove that a LEFT JOIN onto a relation GROUPED by
   * `k` cannot have been extended.
   *
   * Written by the FROM walk, never by the presence fixpoint, which is why
   * `withSpeculativeScope` does not restore it: it has no speculative part.
   */
  rowWitnesses: RowWitness[]
  /**
   * Whether every row this scope emits derives from at least one input row
   * that passed `whereClause`. TRUE for a plain SELECT and for a grouped
   * query whose groups cannot be empty; FALSE for an ungrouped aggregate
   * query or one with HAVING but no GROUP BY — those emit their row even
   * over ZERO input rows (`SELECT $1, count(*) FROM t WHERE val = $1` with
   * NULL bound returns `[NULL, 0]`), so a returned row proves nothing about
   * the WHERE. Gates the WHERE-conjunct narrowing of ParamRef.
   */
  rowsImplyWhere: boolean
  /**
   * Whether this SELECT's GROUP BY guarantees every emitted group holds at
   * least one input row. True for a plain `GROUP BY a`; false when there is no
   * GROUP BY, or when it uses ROLLUP/CUBE/GROUPING SETS (which emit
   * super-aggregate rows over the empty grouping set).
   *
   * Consulted by the aggregate dispatch: an aggregate over a non-null
   * expression is non-null only when its group cannot be empty.
   */
  groupGuaranteesNonEmpty: boolean
  /**
   * Columns that ROLLUP / CUBE / GROUPING SETS can NULL out in the output.
   *
   * A super-aggregate row reports NULL for the grouping columns it collapses:
   * `GROUP BY ROLLUP(id)` emits a grand-total row whose `id` is NULL even
   * though the column is NOT NULL in the catalog. Only columns *inside* a
   * grouping-set construct are affected — a plain term alongside one, as in
   * `GROUP BY a, ROLLUP(b)`, appears in every grouping set and survives.
   *
   * Keyed by both `alias.column` and bare `column` so qualified and
   * unqualified references both match.
   */
  groupingSetColumns: ReadonlySet<string>
  /**
   * UPDATE and MERGE: the target alias and the columns the write changes, by
   * a SET or by being computed from a column that has one. A DML WHERE tested
   * the OLD row while RETURNING reports the NEW one, so column guarantees
   * from WHERE/ON-qual evidence are suppressed for exactly these columns —
   * they are the only ones whose old and new values can differ. Other
   * target columns and FROM/USING relation columns are unchanged by the
   * statement, and parameters are statement constants; both keep the full
   * guarantee machinery.
   */
  dmlSetColumns?: { alias: string; columns: ReadonlySet<string> }
  /**
   * DML RETURNING: target columns whose written value is provably non-null
   * on EVERY path that can produce a returned row — INSERT VALUES cells by
   * intersection over rows, INSERT…SELECT via the source's own analysis,
   * UPDATE SET expressions (RETURNING reports the NEW row, so they are
   * exactly the returned values), and ON CONFLICT DO UPDATE as the
   * intersection of the insert and update paths. Only `true` entries mean
   * anything; consulted as an upgrade alongside the catalog flag.
   */
  dmlWrittenColumns?: { alias: string; columns: ReadonlyMap<string, boolean> }
  /**
   * The mirror of `dmlWrittenColumns`: per target column, whether the value
   * actually written is provably NULL on every path that can produce a
   * returned row. Kept as a second map rather than a third state in the
   * first, because the two are read by different questions and a column is
   * in neither map far more often than it is in either.
   */
  dmlWrittenNullColumns?: { alias: string; columns: ReadonlyMap<string, boolean> }
  /** The FROM items whose rows the query locks, or null for all of them. */
  locked?: ReadonlySet<string> | null
  /** Whether the scope reads the row as it was before the statement wrote it. */
  oldImage?: boolean
  /**
   * DML RETURNING: target columns written as one identical literal on every
   * row-producing path. These are NEW-row facts used by CHECK, generated-
   * expression and CASE-guard inference after the rewrite/trigger gate passes.
   */
  dmlWrittenConstants?: { alias: string; columns: ReadonlyMap<string, Node> }
  /**
   * Parameters whose NULL binding raises on every path that can return a row
   * of THIS statement (`returningRejectedParams`), so a projected `$n` here
   * is non-null on every row that comes back.
   *
   * Scoped rather than engine-global, and that is what makes it sound where
   * a flat `rejected` set is not: in `WITH w AS (INSERT … RETURNING e)
   * SELECT $1 FROM t` the outer `$1` sits in the SELECT's scope, which has
   * no such set, and the INSERT's rejection says nothing about it. The
   * engine-global `bindRejectedParams` needs no scoping because Bind rejects
   * before any execution, everywhere in the statement.
   */
  dmlReturningRejectedParams?: ReadonlySet<number>
  /** Outer scope for correlated references. */
  outer: Scope | null
  /** Memoized per-output-column results for this scope's AST node. */
  results: OutputNullability[] | null
}

/** Shared empty set — most scopes have no grouping-set columns. */
export const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>()

/**
 * The inner output index a re-exported column name resolves to —
 * the same resolution `computeColumnNullabilityTraced` and `originOf`
 * use: view columns positionally via the catalog list, alias column
 * lists positionally with a name fallback, plain name match otherwise.
 */
export function innerIndexOf(
  entry: RelationEntry,
  colName: string,
  innerResults: { name: string }[],
): number {
  if ((entry.kind === 'view' || entry.kind === 'materialized-view') && entry.table) {
    return entryColumnNames(entry).indexOf(colName)
  }
  if (entry.cteColumns && entry.cteColumns.length > 0) {
    const idx = entry.cteColumns.indexOf(colName)
    if (idx >= 0 && idx < innerResults.length) return idx
  }
  return innerResults.findIndex((r) => r.name === colName)
}

/** Scope whose row facts describe the stored row before a rewrite. */
export function oldImageScope(scope: Scope): Scope {
  return {
    ...scope,
    oldImage: true,
    dmlSetColumns: undefined,
    dmlWrittenColumns: undefined,
    dmlWrittenNullColumns: undefined,
    dmlWrittenConstants: undefined,
  }
}

/** Whether a join lies entirely inside the subtree spanning these aliases. */
export function joinWithin(j: JoinSides, subtreeAliases: string[]): boolean {
  return (
    j.leftAliases.every((a) => subtreeAliases.includes(a)) &&
    j.rightAliases.every((a) => subtreeAliases.includes(a))
  )
}

/**
 * A clone of `expr` with every unqualified ColumnRef prefixed by `alias`.
 * Generation expressions render with bare column names of their own table;
 * walking them inside a multi-relation reading scope needs the refs pinned
 * to the entry being read, or an unrelated relation's same-named column
 * could capture them.
 */
export function qualifyColumnRefs(expr: Node, alias: string, entry?: RelationEntry): Node {
  // The expression comes from the CATALOG — a CHECK definition, a generation
  // expression — so its bare column refs are catalog names. The scope it is
  // about to be compared against speaks the names the FROM item ANSWERS TO,
  // and under an alias column list those differ. Renaming here is what keeps
  // the two sides comparable: the entailment kernel matches a goal against a
  // CHECK syntactically, and `st.weight_kg` resolves to nothing in a scope
  // that only knows `st.k5`.
  const shown = entry?.columnAliases
    ? new Map((entry.table?.columns ?? []).map((c, i) => [c, entry.columnAliases![i] ?? c]))
    : null
  const clone = structuredClone(expr)
  const rewrite = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(rewrite)
      return
    }
    if (!node || typeof node !== 'object') return
    const obj = node as Record<string, unknown>
    const cr = obj['ColumnRef'] as { fields?: Node[] } | undefined
    if (cr?.fields?.length === 1) {
      const bare = stringVal(cr.fields[0]!)
      const name = shown?.get(bare) ?? bare
      cr.fields = [
        { String: { sval: alias } } as unknown as Node,
        { String: { sval: name } } as unknown as Node,
      ]
      return
    }
    Object.values(obj).forEach(rewrite)
  }
  rewrite(clone)
  return clone
}

/**
 * Combine the two sides of a join into the columns it makes visible.
 *
 * Without USING or NATURAL that is simply left-then-right. With them,
 * PostgreSQL emits each merged column ONCE and FIRST, then the left's
 * remaining columns, then the right's — and the constituents' own copies
 * stop being visible, though `a.id` still resolves through the alias map.
 */
export function mergeJoinColumns(
  join: JoinExpr,
  left: VisibleColumn[],
  right: VisibleColumn[],
): VisibleColumn[] {
  let mergedNames: string[]
  if (join.usingClause && join.usingClause.length > 0) {
    mergedNames = join.usingClause.map((n) => stringVal(n))
  } else if (join.isNatural) {
    // NATURAL is USING over every commonly-named column, in left order.
    const rightNames = new Set(right.map((c) => c.name))
    mergedNames = left.filter((c) => rightNames.has(c.name)).map((c) => c.name)
  } else {
    return [...left, ...right]
  }
  if (mergedNames.length === 0) return [...left, ...right]

  const isMerged = new Set(mergedNames)
  const merged: VisibleColumn[] = []
  for (const name of mergedNames) {
    const l = left.find((c) => c.name === name)
    const r = right.find((c) => c.name === name)
    // A USING name that does not exist on both sides is a query PostgreSQL
    // rejects; keep whatever we can rather than inventing a column.
    if (!l?.entry || !r?.entry) {
      if (l ?? r) merged.push((l ?? r)!)
      continue
    }
    merged.push({
      name,
      entry: null,
      merged: { left: l.entry, right: r.entry, jointype: join.jointype ?? 'JOIN_INNER' },
    })
  }
  return [
    ...merged,
    ...left.filter((c) => !isMerged.has(c.name)),
    ...right.filter((c) => !isMerged.has(c.name)),
  ]
}

export function registerCtes(withClause: WithClause | undefined, scope: Scope): void {
  if (!withClause) return
  for (const cte of withClause.ctes) {
    const cteNode = unwrapCTE(cte)
    if (!cteNode) continue
    const colNames = cteNode.aliascolnames
      ? cteNode.aliascolnames.map((n: Node) => stringVal(n))
      : []
    scope.ctes.set(cteNode.ctename, {
      ast: cteNode.ctequery,
      columns: colNames,
      extraColumns: cteGeneratedColumns(cteNode),
    })
  }
}

/**
 * Search for a CTE by name, walking the scope chain from inner to outer.
 * CTEs defined in an enclosing scope's WITH clause are visible to inner
 * scopes (SQL scoping rule).
 */
export function findCte(
  name: string,
  scope: Scope,
): { ast: Node; columns: string[]; extraColumns: OutputNullability[] } | null {
  let s: Scope | null = scope
  while (s) {
    if (s.ctes.has(name)) return s.ctes.get(name)!
    s = s.outer
  }
  return null
}

export function emptyScope(outer: Scope | null): Scope {
  return {
    aliases: new Map(),
    ctes: new Map(),
    joinAliases: new Map(),
    joins: [],
    impliedQuals: [],
    rowWitnesses: [],
    visible: [],
    rowsImplyWhere: false,
    groupGuaranteesNonEmpty: false,
    groupingSetColumns: EMPTY_STRING_SET,
    outer,
    results: null,
  }
}

/**
 * The scope entry a `starQualifier` names. Unqualified goes through the
 * alias map; a schema-qualified name must find the RELATION itself, since
 * that is the whole point of writing the schema.
 */
export function resolveStarRelation(
  q: { name: string; schema?: string },
  scope: Scope,
): RelationEntry | null {
  if (q.schema === undefined) return resolveAlias(q.name, scope)
  // `scope.visible` rather than `scope.aliases`: the alias map is keyed by
  // NAME, so `FROM app_s.t, t` — legal, and the very case a schema
  // qualifier exists to disambiguate — keeps only one of the two entries
  // there while both are visible in FROM order. Scanning the visible list
  // finds either; scanning the map answered for whichever registered last
  // and an EMPTY column list for the other (measured).
  let s: Scope | null = scope
  while (s) {
    for (const entry of [
      ...new Set(
        [...s.visible.map((v) => v.entry), ...s.aliases.values()].filter(
          (e): e is RelationEntry => !!e,
        ),
      ),
    ]) {
      if (entry.table?.schema === q.schema && entry.table.name === q.name) return entry
    }
    s = s.outer
  }
  return null
}

/** A join alias's column list, searched through enclosing scopes the way
 *  alias resolution is. */
export function joinAliasColumns(name: string, scope: Scope): VisibleColumn[] | null {
  for (let s: Scope | null = scope; s; s = s.outer) {
    const cols = s.joinAliases.get(name)
    if (cols) return cols
  }
  return null
}

/**
 * The FROM entry a ColumnRef denotes and the name it denotes there, by
 * PostgreSQL's own resolution: a qualified reference names its alias, an
 * unqualified one takes the single visible entry carrying the name.
 *
 * Shared by the two type readings that follow — the base-column one and
 * the re-export one — because a second copy of this would be a second
 * place for the alias-column-list correction below to be missing.
 */
export function columnRefOwner(
  expr: Node,
  scope: Scope | null,
): { owner: RelationEntry; colName: string } | null {
  const rec = expr as Record<string, unknown>
  if (!('ColumnRef' in rec) || !scope) return null
  const parts = ((rec['ColumnRef'] as ColumnRef).fields ?? []).map((f) => stringVal(f))
  let owner: RelationEntry | undefined
  let colName: string | undefined
  if (parts.length >= 2) {
    owner = resolveAlias(parts[parts.length - 2]!, scope) ?? undefined
    colName = parts[parts.length - 1]
  } else if (parts.length === 1) {
    colName = parts[0]
    for (const v of scope.visible) {
      if (v.name === colName && v.entry) {
        owner = v.entry
        break
      }
    }
  }
  return owner && colName ? { owner, colName } : null
}

/**
 * Whether an expression reads a row that is read again. A FROM item computed from one may keep the
 * value it had of the version before, though both passed the query's conditions.
 */
export function readsRereadRow(expr: unknown, scope: Scope): boolean {
  if (!expr || typeof expr !== 'object') return false
  if ('ColumnRef' in expr) {
    const found = columnRefOwner(expr as Node, scope)
    if (found) return !!found.owner.reread
    return [...scope.aliases.values()].some((entry) => entry.reread)
  }
  return Object.values(expr).some((child) => readsRereadRow(child, scope))
}

/**
 * The names this entry ANSWERS TO — the catalog names with the alias column
 * list applied over them positionally. A partial list renames a prefix and
 * leaves the rest, which is PostgreSQL's rule.
 */
export function entryColumnNames(entry: RelationEntry): string[] {
  const cols = entry.table?.columns ?? []
  const names = entry.columnAliases
  return names ? cols.map((c, i) => names[i] ?? c) : cols
}

/**
 * The CATALOG name behind a name the query used, or undefined when this
 * entry has no such column.
 *
 * The two directions are not symmetric and both matter: under
 * `AS r(c0, c1, c2)` the reference `r.c0` means the catalog's first column,
 * and the reference `r.id` means NOTHING — PostgreSQL rejects it, because
 * the rename hides the original name. Answering undefined for the second is
 * as much of the fix as translating the first.
 */
export function entryCatalogColumn(entry: RelationEntry, used: string): string | undefined {
  const cols = entry.table?.columns ?? []
  if (!entry.columnAliases) return cols.includes(used) ? used : undefined
  const i = entryColumnNames(entry).indexOf(used)
  return i >= 0 ? cols[i] : undefined
}

export function resolveAlias(aliasName: string, scope: Scope): RelationEntry | null {
  let s: Scope | null = scope
  while (s) {
    if (s.aliases.has(aliasName)) return s.aliases.get(aliasName)!
    s = s.outer
  }
  return null
}

/**
 * A clone of `pred` with every ColumnRef owned by `alias` renamed to its
 * origin base column (or to an unmatchable name when it has no same-row
 * mapping). Refs of other relations are untouched.
 */
export function rewriteRefsToOrigin(
  pred: Node,
  alias: string,
  rename: ReadonlyMap<string, string>,
  scope: Scope,
): Node {
  const clone = structuredClone(pred)
  const rewrite = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(rewrite)
      return
    }
    if (!node || typeof node !== 'object') return
    const obj = node as Record<string, unknown>
    const cr = obj['ColumnRef'] as { fields?: Node[] } | undefined
    if (cr?.fields) {
      const parts: string[] = []
      let plain = true
      for (const f of cr.fields) {
        if (!('String' in (f as Record<string, unknown>))) {
          plain = false
          break
        }
        parts.push(stringVal(f))
      }
      if (plain && parts.length >= 1 && parts.length <= 3) {
        let owner: string | null = null
        let col: string | null = null
        if (parts.length === 1) {
          col = parts[0]!
          for (const v of scope.visible) {
            if (v.name !== col) continue
            if (!v.entry || owner) {
              owner = null
              break
            }
            owner = v.entry.alias
          }
        } else {
          owner = parts.length === 2 ? parts[0]! : parts[1]!
          col = parts[parts.length - 1]!
        }
        if (owner === alias && col !== null) {
          const mapped = rename.get(col) ?? '\u0000unmapped'
          cr.fields = [
            { String: { sval: alias } } as unknown as Node,
            { String: { sval: mapped } } as unknown as Node,
          ]
        }
      }
      return
    }
    Object.values(obj).forEach(rewrite)
  }
  rewrite(clone)
  return clone
}

/**
 * Whether `predicate` failing to be TRUE proves some column of `alias` is
 * non-null — and therefore that the alias's row exists.
 */
export function falsityPromotesAlias(predicate: Node, alias: string, scope: Scope): boolean {
  const node = predicate as Record<string, unknown>

  if ('NullTest' in node) {
    const nt = node['NullTest'] as { arg?: Node; nulltesttype?: string }
    if (nt.nulltesttype === 'IS_NULL' && nt.arg) {
      return columnRefMatchesAlias(nt.arg, alias, scope)
    }
    return false
  }

  if ('BoolExpr' in node) {
    const be = node['BoolExpr'] as { boolop?: string; args?: Node[] }
    if (be.boolop === 'OR_EXPR') {
      for (const arg of be.args ?? []) {
        if (falsityPromotesAlias(arg, alias, scope)) return true
      }
    }
    return false
  }

  return false
}

/**
 * Check whether an expression node is a qualified ColumnRef whose alias
 * matches `alias` (e.g., `alias.col` or `schema.alias.col`), or the
 * whole row of it, which is NULL where the row is absent.
 * Other unqualified ColumnRefs return false (can't determine alias ownership).
 */
export function columnRefMatchesAlias(expr: Node, alias: string, scope: Scope | null): boolean {
  const node = expr as Record<string, unknown>
  if (!('ColumnRef' in node)) return false
  const cr = node['ColumnRef'] as ColumnRef
  const fields = (cr.fields ?? []) as Node[]
  const parts = fields.map((f) => stringVal(f))
  if (parts.length === 2) return parts[0] === alias
  if (parts.length === 3) return parts[1] === alias
  return scope !== null && wholeRowAlias(expr, scope) === alias
}

/** The alias whose whole row a reference is: one name, of a relation and of no column in scope. */
export function wholeRowAlias(expr: Node, scope: Scope): string | null {
  const fields = ((expr as Record<string, unknown>)['ColumnRef'] as ColumnRef | undefined)?.fields
  const name = fields?.length === 1 ? stringVal(fields[0]!) : undefined
  return name && scope.aliases.has(name) && !scope.visible.some((column) => column.name === name)
    ? name
    : null
}

/**
 * Check whether an expression node is a ColumnRef matching `alias.colName`.
 * An unqualified ref is resolved through the scope's visible list — the
 * resolution PostgreSQL applies — and matches only when the owning entry IS
 * `alias`. The caller knows `alias` owns a column of this NAME; only
 * resolution can say the reference DENOTES it. USING/NATURAL is the shape
 * that separates the two: the merged column is the only visible occurrence
 * of the name (which is what keeps the query legal) while both constituents
 * stay addressable through `aliases` — and a LEFT JOIN's merged value is
 * the left side's, saying nothing about the right. A merged column owns no
 * entry and matches nothing.
 */
export function columnMatches(expr: Node, alias: string, colName: string, scope: Scope): boolean {
  const node = expr as Record<string, unknown>
  if (!('ColumnRef' in node)) return false
  const cr = node['ColumnRef'] as ColumnRef
  const fields = (cr.fields ?? []) as Node[]
  const parts = fields.map((f) => stringVal(f))
  if (parts.length === 2) {
    return parts[0] === alias && parts[1] === colName
  }
  if (parts.length === 3) {
    return parts[1] === alias && parts[2] === colName
  }
  if (parts.length === 1) {
    if (parts[0] !== colName) return false
    let owner: RelationEntry | null = null
    let seen = false
    for (const v of scope.visible) {
      if (v.name !== colName) continue
      if (seen) return false // ambiguous — PostgreSQL rejects the query
      seen = true
      owner = v.entry
    }
    return owner !== null && owner.alias === alias
  }
  return false
}
