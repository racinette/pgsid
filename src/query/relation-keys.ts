import {
  type JoinPredicate,
  type JoinSides,
  type KeyedRelation,
  type RelationEntry,
  type Scope,
  entryCatalogColumn,
  joinWithin,
} from './scope.js'
import {
  type ColumnRef,
  type RangeVar,
  type SelectStmt,
  equalityColumnRefs,
  isTrueLiteral,
  qualifiedColumnRef,
  sameExpression,
  stringVal,
} from './statement-nodes.js'
import type { NullabilityCatalog } from './types.js'
import type { Node } from 'libpg-query'

// Does an equality name a key, so that a join adds or loses no row?

/**
 * The node tags a join qual may be built from for two joins to be compared as
 * the SAME RESTRICTION (`sameRestrictionEntailedAlias`). Structure and
 * comparison only — `ColumnRef` and `A_Const` are the leaves and are handled
 * before this list is consulted.
 *
 * A `FuncCall` is deliberately absent. Two joins carrying `ON c.id =
 * random()` name no relation but their own and still match different rows,
 * so a list admitting calls would need volatility resolution to be sound and
 * would stop being a syntactic test.
 *
 * The value wrappers are here because the parser tags them the same way an
 * expression node is tagged: an operator's name is `[{String: {sval: "="}}]`,
 * so a list of expression tags alone refuses `c.id = 1` on its `=`.
 */
const QUAL_SHAPE_NODES = new Set([
  'A_Expr',
  'BoolExpr',
  'NullTest',
  'BooleanTest',
  'TypeCast',
  'String',
  'Integer',
  'Float',
  'Boolean',
  'List',
  'TypeName',
])

/**
 * A LEFT JOIN whose optional side CANNOT be empty and whose qual cannot
 * fail: the extension has no case left to fire in, so the side is present.
 *
 * `LEFT JOIN LATERAL ROWS FROM (f(x), generate_series(1, 3)) i ON true` is
 * the shape. NULL-extension is not a property of the join type — it is what
 * the join does when the optional side contributes NO ROW for an outer row,
 * and that needs both halves: an item that always emits one, and a qual
 * that always accepts it. Then the LEFT is an inner join that says LEFT.
 *
 * The row half is `entry.guaranteesRow`, computed at registration from the
 * SAME bound the lockstep padding takes. The two rules are the same fact
 * asked of different things — the padding asks "is this arm the longest",
 * the join asks "does this item have a row at all" — which is why the
 * fixture that pinned this gap could record it as one line of arithmetic
 * already done and never consulted.
 *
 * The qual half is a LITERAL TRUE. Anything else can be false or NULL for
 * some row, and each is a NULL-extension; `ON true` is not a special case
 * of a general predicate analysis, it is the only qual whose failure is
 * unreachable without one. LATERALITY is deliberately not required — an
 * item that guarantees a row guarantees it whether or not it reads the
 * outer row, and a non-lateral one is only easier.
 */
export function unextendableLateralAlias(j: JoinPredicate, scope: Scope): string | null {
  if (j.jointype !== 'JOIN_LEFT') return null
  if (!j.quals || !isTrueLiteral(j.quals)) return null
  if (j.rightAliases.length !== 1) return null
  const entry = scope.aliases.get(j.rightAliases[0]!)
  if (!entry?.guaranteesRow) return null
  return entry.alias
}

/**
 * A LEFT JOIN whose optional side matches EXACTLY WHEN a present sibling
 * does, because the two scan the same relation under the same restriction.
 *
 * `LEFT JOIN coupons c ON c.id = 1` beside `LEFT JOIN coupons c2 ON c2.id =
 * 1` with `WHERE c2.code IS NOT NULL`. The WHERE promotes c2; nothing in the
 * data can then leave c unmatched, because the two joins ask the identical
 * question of the identical relation. No key is involved and none could be —
 * `c.id = 1` is a CONSTANT restriction, not a join condition — which is why
 * foreign-key entailment has nothing to say here.
 *
 * Three things have to hold, and each is checked rather than assumed:
 *
 *   SAME RELATION — schema and name, both plain RangeVars, neither sampled.
 *     Two aliases of different tables prove nothing about each other, and a
 *     TABLESAMPLE alias does not even stand for its own relation's rows.
 *   SELF-CONTAINED QUALS — every leaf is a column of the join's own alias
 *     or a constant, and every interior node is on a small ALLOWLIST. A
 *     qual mentioning a THIRD alias is a correlation, and then which rows
 *     match depends on a row this rule is not looking at; the two joins
 *     could be handed different outer rows and diverge. The allowlist is
 *     the other half and is not the same half: `ON c.id = random()` names
 *     no other alias and still matches differently in each join, so
 *     self-containment does NOT rule out volatility and a node list that
 *     admits calls would be unsound. Open-by-default, as the subtree
 *     evaluator's allowlist is, and for the same reason.
 *   IDENTICAL RESTRICTIONS — structurally equal once each qual's own alias
 *     is rewritten to a common placeholder, so `c.id = 1` and `c2.id = 1`
 *     are one predicate rather than two.
 */
export function sameRestrictionEntailedAlias(
  j: JoinPredicate,
  scope: Scope,
  present: Set<string>,
): string | null {
  if (j.jointype !== 'JOIN_LEFT' || j.rightAliases.length !== 1) return null
  const alias = j.rightAliases[0]!
  if (present.has(alias)) return null
  const entry = scope.aliases.get(alias)
  const rel = plainRelationKey(entry)
  if (!rel || !j.quals) return null
  const own = restrictionOverAlias(j.quals, alias)
  if (!own) return null

  for (const other of scope.joins) {
    if (other === j || other.jointype !== 'JOIN_LEFT' || other.rightAliases.length !== 1) continue
    const sibling = other.rightAliases[0]!
    if (!present.has(sibling) || sibling === alias) continue
    if (plainRelationKey(scope.aliases.get(sibling)) !== rel) continue
    if (!other.quals) continue
    const theirs = restrictionOverAlias(other.quals, sibling)
    if (theirs && sameExpression(own, theirs)) return alias
  }
  return null
}

/** `schema.relation` for a plain, unsampled table reference — or null. */
function plainRelationKey(entry: RelationEntry | undefined): string | null {
  if (!entry || entry.kind !== 'table' || entry.sampled || !entry.table) return null
  return `${entry.table.schema ?? ''}.${entry.table.name}`
}

/**
 * A join qual rewritten with its own alias replaced by a placeholder, or
 * null when the qual reaches outside that alias.
 *
 * The rewrite is what makes two spellings of one restriction comparable;
 * the refusal is what keeps a correlated qual out. A bare (unqualified)
 * column name is refused too — it resolves by scope rather than by
 * spelling, so the same text under two aliases need not be the same column.
 */
function restrictionOverAlias(qual: Node, alias: string): Node | null {
  let escaped = false
  const rewrite = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(rewrite)
    if (typeof n !== 'object' || n === null) return n
    const rec = n as Record<string, unknown>
    if ('ColumnRef' in rec) {
      const fields = ((rec['ColumnRef'] as ColumnRef).fields ?? []).map((f) => stringVal(f))
      if (fields.length !== 2 || fields[0] !== alias) {
        escaped = true
        return n
      }
      return {
        ColumnRef: {
          fields: [{ String: { sval: '\0self' } }, { String: { sval: fields[1]! } }],
        },
      }
    }
    if ('A_Const' in rec) return n
    // A NODE is a single-key wrapper whose key is the tag; anything else is
    // a node's own payload, which carries no tag and is simply descended
    // into. Only the tagged wrappers are gated, and the list is everything
    // a restriction may be BUILT from. A call is absent on purpose: it can
    // be volatile whatever its arguments are.
    const keys = Object.keys(rec)
    const tag = keys.length === 1 && /^[A-Z]/.test(keys[0]!) ? keys[0]! : null
    if (tag && !QUAL_SHAPE_NODES.has(tag)) {
      escaped = true
      return n
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'location') continue
      out[k] = rewrite(v)
    }
    return out
  }
  const rewritten = rewrite(qual)
  return escaped ? null : (rewritten as Node)
}

/**
 * The alias this join cannot have extended, because a `Scope.rowWitness`
 * proves the row it was looking for exists.
 *
 * Foreign-key entailment reads the two relations THIS join relates, and says
 * so: "a column from elsewhere in the tree says nothing about whether this
 * join matched". That is right for a key, and it is exactly the restriction
 * a row witness lifts — the evidence deliberately comes from a THIRD FROM
 * item, and is sound because of what the witness already asserts, that the
 * relation holds a row for the key on every row this scope emits.
 *
 * The optional side must be a relation GROUPED BY the key the join uses:
 *
 *     LEFT JOIN (SELECT s.k, count(*) FROM S s GROUP BY s.k) t ON t.k = o.c
 *
 * A grouped relation holds a row for exactly the keys its source holds, so
 * "S has a row with k = o.c" and "the group for o.c exists" are the same
 * statement.
 *
 * This side is gated where the producer is not, and the asymmetry is the
 * point rather than an inconsistency. The producer needs `non-empty ⟹ the
 * row exists`, which anything that only REMOVES rows preserves. This needs
 * `the row exists ⟹ the group is here`, which those same operations destroy:
 * a WHERE inside the item can remove precisely the witnessed row, HAVING can
 * drop the group after forming it, LIMIT/OFFSET and a set operation can
 * remove it afterwards, and a join inside can drop it on the way.
 *
 * Two more refusals are conservative rather than load-bearing, and are
 * marked as such so neither reads as a soundness fact: more than one
 * grouping term is still sound (a group for the tuple exists exactly when a
 * row with that first key does, so the join still matches — it may match
 * SEVERAL times, which is a row-count question this rule does not own), and
 * a WITH clause could only rebind the name in ways the spelling match would
 * have to reason about.
 *
 * The grouping term must also be the column the join reads, which is two
 * hops: the join names an OUTPUT column of the item, and that output has to
 * resolve through the target list to the grouped column itself.
 */
export function rowWitnessEntailedAlias(j: JoinPredicate, scope: Scope): string | null {
  if (scope.rowWitnesses.length === 0) return null
  const eq = equalityColumnRefs(j.quals)
  if (!eq) return null

  for (const side of ['left', 'right'] as const) {
    const group = side === 'left' ? j.leftOptionalGroup : j.rightOptionalGroup
    if (group === undefined) continue
    const optional = side === 'left' ? j.leftAliases : j.rightAliases
    const other = side === 'left' ? j.rightAliases : j.leftAliases

    for (const [mine, outer] of [
      [eq[0], eq[1]],
      [eq[1], eq[0]],
    ] as const) {
      if (!optional.includes(mine.alias) || !other.includes(outer.alias)) continue
      const entry = scope.aliases.get(mine.alias)
      // The witness was found by the key the outer row had before it was read again.
      if (!entry || scope.aliases.get(outer.alias)?.reread) continue
      const src = groupedRelationKey(entry, mine.column)
      if (!src) continue
      const witnessed = scope.rowWitnesses.some(
        (w) =>
          w.schema === src.schema &&
          w.relation === src.relation &&
          w.column === src.column &&
          w.outerAlias === outer.alias &&
          w.outerColumn === outer.column,
      )
      if (witnessed) return mine.alias
    }
  }
  return null
}

/**
 * For a CTE or subquery alias that is nothing but `SELECT … FROM S GROUP BY
 * S.k`, the source relation and the column `k` — provided `outputColumn` is
 * the output that resolves to `k`. Null whenever anything could make the
 * item's rows differ from its source's distinct keys.
 */
function groupedRelationKey(
  entry: RelationEntry,
  outputColumn: string,
): { schema: string | undefined; relation: string; column: string } | null {
  if (entry.kind !== 'cte' && entry.kind !== 'subquery') return null
  const sel = (entry.ast as Record<string, unknown> | undefined)?.['SelectStmt'] as
    SelectStmt | undefined
  if (!sel) return null
  if (sel.op && sel.op !== 'SETOP_NONE') return null
  if (sel.whereClause || sel.havingClause || sel.withClause) return null
  if (sel.limitCount || sel.limitOffset) return null
  if ((sel.groupClause ?? []).length !== 1) return null
  if ((sel.fromClause ?? []).length !== 1) return null
  const rv = (sel.fromClause![0] as Record<string, unknown>)['RangeVar'] as RangeVar | undefined
  if (!rv?.relname) return null
  const inner = rv.alias?.aliasname ?? rv.relname

  const grouped = qualifiedColumnRef(sel.groupClause![0]!)
  if (!grouped || grouped.alias !== inner) return null

  // An alias column list renames positionally and would put `outputColumn`
  // on a different target entry; refuse rather than reason about it.
  if (entry.cteColumns && entry.cteColumns.length > 0) return null

  // The output the join reads must BE the grouped column, resolved through
  // the target list rather than assumed from the spelling.
  const target = (sel.targetList ?? []).find((t) => {
    const rt = (t as Record<string, unknown>)['ResTarget'] as
      { name?: string; val?: Node } | undefined
    if (!rt?.val) return false
    const ref = qualifiedColumnRef(rt.val)
    return (rt.name ?? ref?.column) === outputColumn
  })
  const rt = (target as Record<string, unknown> | undefined)?.['ResTarget'] as
    { val?: Node } | undefined
  const underlying = rt?.val ? qualifiedColumnRef(rt.val) : null
  if (!underlying || underlying.alias !== inner || underlying.column !== grouped.column) {
    return null
  }
  return { schema: rv.schemaname, relation: rv.relname, column: grouped.column }
}

/**
 * The alias an outer join's ON qual proves PRESENT through a foreign key, or
 * null.
 *
 * `orders o LEFT JOIN customers c ON c.id = o.customer_id` cannot
 * null-extend `c`: `orders.customer_id` is NOT NULL and REFERENCES
 * customers(id), so every row of orders has its match and the optional side
 * behaves as required. The same reading covers a FULL JOIN's referenced
 * side — `orders FULL JOIN shipments ON s.order_id = o.id` extends the
 * ORDERS side only for a shipment with no order, which the key forbids.
 *
 * What the key guarantees is a property of the referencing relation's STORED
 * rows, and everything below is about keeping the reasoning to those rows.
 * Every row on the OTHER side must carry one, which has two forms:
 *
 *   - The referencing alias is PROVEN PRESENT — by its join state, by WHERE
 *     promotion, or by an earlier round of this fixpoint. Then no row this
 *     scope emits comes from the other side being extended, so every emitted
 *     row is one this join MATCHED, and the matched row carries the
 *     referenced relation genuinely. This is what lets the products side of
 *     a five-way join promote once the WHERE has proven the orders side.
 *   - Nothing is present yet, and the referencing alias is never extended
 *     WITHIN the other side (`subtreeAlwaysPresent`) while this join's own
 *     slice is not extended from above (`incomingRequired`). This join then
 *     also emits rows from the referenced side alone — its own extension of
 *     the other side — so on this arm the referenced relation must be
 *     present within ITS side too, which a deeper join can deny.
 *
 * Both arms need the match to still be in the SLICE: the key says it exists
 * in the TABLE, and a join inside the referenced side can have dropped it
 * (`subtreePreserves`). Three more gates:
 *
 *   - The qual must be EXACTLY the key equality. Any further conjunct can
 *     only remove matches, and removing a match is what makes the extension
 *     the claim denies.
 *   - The referencing column must be NOT NULL — a NULL key matches nothing
 *     (which is also what closes MATCH SIMPLE's partial-NULL hole).
 *   - Both sides must be plain relation references. A subquery or CTE column
 *     may be an expression, and the key is a fact about tables.
 */
export function foreignKeyEntailedAlias(
  catalog: NullabilityCatalog,
  j: JoinPredicate,
  scope: Scope,
  present: Set<string>,
): string | null {
  const eq = equalityColumnRefs(j.quals)
  if (!eq) return null

  const sides: { optionalAliases: string[]; group: number; otherAliases: string[] }[] = []
  if (j.leftOptionalGroup !== undefined) {
    sides.push({
      optionalAliases: j.leftAliases,
      group: j.leftOptionalGroup,
      otherAliases: j.rightAliases,
    })
  }
  if (j.rightOptionalGroup !== undefined) {
    sides.push({
      optionalAliases: j.rightAliases,
      group: j.rightOptionalGroup,
      otherAliases: j.leftAliases,
    })
  }

  for (const side of sides) {
    for (const [refCol, targetCol] of [
      [eq[0], eq[1]],
      [eq[1], eq[0]],
    ] as const) {
      // The referencing side is the one carrying the key: it must be on the
      // OTHER side of this join, or be this join's own optional twin.
      const referencing = scope.aliases.get(refCol.alias)
      const referenced = scope.aliases.get(targetCol.alias)
      if (!referencing || !referenced) continue
      if (!side.optionalAliases.includes(targetCol.alias)) continue
      // The referencing side must be the other side of this very join —
      // the key relates these two relations, and a column from elsewhere in
      // the tree says nothing about whether THIS join matched.
      if (!side.otherAliases.includes(refCol.alias)) continue

      const provenPresent = present.has(refCol.alias)
      const otherSideCarriesTheKey =
        j.incomingRequired && subtreeAlwaysPresent(catalog, scope, side.otherAliases, refCol.alias)
      if (!provenPresent && !otherSideCarriesTheKey) continue
      // The key says the match exists in the TABLE; the join finds it only
      // if it is still in the SLICE. `customers c INNER JOIN orders o ON
      // o.customer_id = c.id AND o.status = 'fulfilled' FULL JOIN
      // order_items oi ON oi.order_id = o.id` is the counterexample
      // (measured): the inner join keeps only fulfilled orders, and an item
      // whose order has another status has nothing to match, so the FULL
      // join emits a row with `o` AND `c` NULL. The same hole on the other
      // arm is `orders o LEFT JOIN (customers c INNER JOIN addresses a ON
      // a.customer_id = c.id) ON c.id = o.customer_id`, where an order's
      // customer is dropped for having no address. Presence of the
      // REFERENCING side does not help there: those rows carry a stored
      // referencing row and are exactly the extended ones.
      if (!subtreePreserves(scope.joins, side.optionalAliases, targetCol.alias, scope)) continue
      // On the second arm this join also emits rows from the referenced
      // side ALONE, so the referenced relation must be present within that
      // side: in `t FULL JOIN u ON u.t_id = t.id FULL JOIN v ON v.u_id =
      // u.id` a `t` row with no `u` survives this join with both `u` and
      // `v` extended, and the key — every stored `v` has a matching `u` —
      // is silent about a row that has no `v` at all. Promoting `u` there
      // claimed notNull for a column PostgreSQL returns NULL in (schema
      // axis, fk-chain variant). `provenPresent` needs no such gate: every
      // emitted row is then a matched one.
      if (
        !provenPresent &&
        !subtreeAlwaysPresent(catalog, scope, side.optionalAliases, targetCol.alias)
      ) {
        continue
      }

      const referencingKey = keyedRelation(referencing)
      const referencedKey = keyedRelation(referenced)
      if (!referencingKey || !referencedKey) continue
      // The join qual names columns as the QUERY spells them; a key is
      // recorded in `pg_constraint` under the catalog's names. An alias
      // column list is exactly the case where those differ.
      const refCat = entryCatalogColumn(referencing, refCol.column)
      const tgtCat = entryCatalogColumn(referenced, targetCol.column)
      if (refCat === undefined || tgtCat === undefined) continue
      if (!keyEntails(catalog, referencingKey, refCat, referencedKey, tgtCat)) {
        continue
      }
      return targetCol.alias
    }
  }
  return null
}

/**
 * A scope entry as a relation the catalog can be asked about keys, or null
 * for anything that is not a plain table. A view's rows are a query's
 * output, not the stored rows a key constrains, and relations and views
 * share one alias kind in the scope.
 */
function keyedRelation(entry: RelationEntry): KeyedRelation | null {
  if (entry.kind !== 'table' || !entry.table) return null
  // A SAMPLE of a table is not the table. A key constrains the stored rows,
  // and neither side of one can be a relation the statement is reading a
  // fraction of: as the referenced side the match may have been sampled
  // away, and as the referencing side the rows that carry the key are not
  // the rows the join sees. Refusing both is what the flag buys — and it
  // costs nothing real, since no codegen query writes TABLESAMPLE.
  if (entry.sampled) return null
  if (entry.reread) return null
  return {
    schema: entry.table.schema,
    name: entry.table.name,
    scansTree: entry.scanInh !== false,
  }
}

/**
 * Whether `referencing.column` is a NOT NULL foreign key onto
 * `referenced.column` — "every stored row of the referencing relation has a
 * match", the one fact both readings of a key rest on.
 *
 * Tables only. A view's rows are a query's output, not the stored rows the
 * key constrains, and relations and views share one alias kind in the scope.
 * The catalog-visible gates — NOT VALID, NOT ENFORCED, DEFERRABLE,
 * inheritance — are the adapter's, in `resolveForeignKey[Tree]`; the NOT
 * NULL read takes the same `scanInh` split every other per-column fact does.
 */
export function keyEntails(
  catalog: NullabilityCatalog,
  referencing: KeyedRelation,
  referencingColumn: string,
  referenced: KeyedRelation,
  referencedColumn: string,
): boolean {
  return keyEntailsColumns(catalog, referencing, referenced, [
    [referencingColumn, referencedColumn],
  ])
}

/** Whether the query equates every column of one enforced foreign key. */
export function keyEntailsColumns(
  catalog: NullabilityCatalog,
  referencing: KeyedRelation,
  referenced: KeyedRelation,
  pairs: readonly (readonly [string, string])[],
): boolean {
  if (pairs.length === 0) return false
  // The scan mode of the REFERENCED relation, which nothing read until the
  // partition-clone capture was fixed and made it matter (sweep-4 finding 4).
  // A PARTITIONED table holds none of its own rows — they all live in the
  // partitions — so `ONLY <partitioned parent>` scans nothing, and a key
  // promising a match "in sw4_pp" is silent about the empty slice that
  // produces. Measured: every referencing row NULL-extends.
  //
  // INHERITANCE is the opposite way round and must keep its promotion: a
  // parent holds its OWN rows and the key's target index covers exactly
  // those, so `ONLY <inheritance parent>` is where the match lives. The gate
  // is therefore on being partitioned, not on `ONLY`.
  if (!referenced.scansTree && catalog.resolveIsPartitioned(referenced.schema, referenced.name)) {
    return false
  }
  const firstReferencingColumn = pairs[0]![0]
  const fk = referencing.scansTree
    ? catalog.resolveForeignKeyTree(referencing.schema, referencing.name, firstReferencingColumn)
    : catalog.resolveForeignKey(referencing.schema, referencing.name, firstReferencingColumn)
  if (!fk) return false
  if (fk.schema !== referenced.schema || fk.table !== referenced.name) return false
  const referencingColumns = fk.columns ?? [firstReferencingColumn]
  const referencedColumns = fk.foreignColumns ?? [fk.column]
  if (
    referencingColumns.length !== referencedColumns.length ||
    pairs.length !== referencingColumns.length
  ) {
    return false
  }
  const matched = new Set(pairs.map(([source, target]) => `${source}\u0000${target}`))
  if (
    !referencingColumns.every((source, index) =>
      matched.has(`${source}\u0000${referencedColumns[index]}`),
    )
  ) {
    return false
  }
  return referencingColumns.every((column) =>
    referencing.scansTree
      ? catalog.resolveColumnNotNullTree(referencing.schema, referencing.name, column)
      : catalog.resolveColumnNotNull(referencing.schema, referencing.name, column),
  )
}

/**
 * Whether every STORED row of `alias` reaches the output of the subtree
 * spanning `subtreeAliases`, genuinely present rather than NULL-extended.
 *
 * Read off the join types alone: a LEFT join preserves its left side and a
 * RIGHT join its right, a FULL join preserves both, and an INNER join
 * preserves neither — its qual can drop rows from either. A leaf side has no
 * join inside it and is preserved by definition, which is the shape almost
 * every foreign-key join takes. WHERE is not consulted: it filters the
 * scope's output AFTER the joins, so it can remove a row but never create
 * the NULL-extended one a claim here is about.
 */
export function subtreePreserves(
  joins: readonly JoinSides[],
  subtreeAliases: string[],
  alias: string,
  scope?: Scope,
): boolean {
  // A row-dropper that is not a join at all: `TABLESAMPLE` keeps a fraction
  // of the relation's stored rows, so "every stored row reaches the output"
  // is false before any join is consulted. The flag lives on the entry
  // rather than being re-derived here, because the walk has already unwrapped
  // the `RangeTableSample` node by the time this runs.
  if (scope?.aliases.get(alias)?.sampled) return false
  for (const inner of joins) {
    if (!joinWithin(inner, subtreeAliases)) continue
    if (inner.leftAliases.includes(alias)) {
      if (inner.jointype !== 'JOIN_LEFT' && inner.jointype !== 'JOIN_FULL') return false
    } else if (inner.rightAliases.includes(alias)) {
      if (inner.jointype !== 'JOIN_RIGHT' && inner.jointype !== 'JOIN_FULL') return false
    }
  }
  return true
}

/**
 * Whether `alias` is genuinely present in EVERY row the subtree spanning
 * `subtreeAliases` emits — the dual of `subtreePreserves`, and about this
 * subtree only: an ancestor join may still extend the whole slice.
 *
 * A join NULL-extends the side it makes optional, which is its type: LEFT
 * extends its right, RIGHT its left, FULL both, INNER neither — unless that
 * join is itself one that cannot extend the side in question, which is where
 * the fact COMPOSES: in `order_items oi FULL JOIN orders o ON oi.order_id =
 * o.id FULL JOIN customers c ON o.customer_id = c.id` the inner join emits
 * no item-only row, so every row it emits carries a stored order, so every
 * row of the outer join's left side carries a customer key — and `customers`
 * is present throughout while `orders` is NULL wherever the outer join
 * extends that side (measured, both).
 *
 * The recursion is well-founded: each step descends to a strictly smaller
 * subtree.
 */
function subtreeAlwaysPresent(
  catalog: NullabilityCatalog,
  scope: Scope,
  subtreeAliases: string[],
  alias: string,
): boolean {
  for (const inner of scope.joins) {
    if (!joinWithin(inner, subtreeAliases)) continue
    if (inner.leftAliases.includes(alias)) {
      if (inner.jointype !== 'JOIN_RIGHT' && inner.jointype !== 'JOIN_FULL') continue
      if (!joinCannotExtendSide(catalog, inner, scope, 'left')) return false
    } else if (inner.rightAliases.includes(alias)) {
      if (inner.jointype !== 'JOIN_LEFT' && inner.jointype !== 'JOIN_FULL') continue
      if (!joinCannotExtendSide(catalog, inner, scope, 'right')) return false
    }
  }
  return true
}

/**
 * Whether this join provably never NULL-EXTENDS the given side — a fact
 * about the JOIN, which is what the presence fixpoint's alias vocabulary
 * cannot express.
 *
 * A join extends side S exactly for the rows of the OTHER side that find no
 * match in S. A foreign key rules those out when: every row of the other
 * side carries a stored referencing row (`subtreeAlwaysPresent`), that row's
 * key is NOT NULL and points at the referenced relation on S, and every
 * stored row of that relation is still in S's slice (`subtreePreserves`).
 * Then each other-side row has its match and none is left over to extend S.
 *
 * `SELECT c.id FROM customers c FULL JOIN orders o ON o.customer_id = c.id
 * FULL JOIN order_items oi ON oi.order_id = o.id` is the shape: every item
 * has an order, the left slice keeps every order because a FULL join drops
 * nothing, so the second join produces no item-only row. That says nothing
 * about `o`, which the FIRST join can still extend — the fact is the JOIN's,
 * not any alias's, and what it licenses is that the joins INSIDE S are not
 * extended from above.
 */
export function joinCannotExtendSide(
  catalog: NullabilityCatalog,
  j: JoinPredicate,
  scope: Scope,
  side: 'left' | 'right',
): boolean {
  const eq = equalityColumnRefs(j.quals)
  if (!eq) return false
  const extendable = side === 'left' ? j.leftAliases : j.rightAliases
  const other = side === 'left' ? j.rightAliases : j.leftAliases

  for (const [refCol, targetCol] of [
    [eq[0], eq[1]],
    [eq[1], eq[0]],
  ] as const) {
    if (!extendable.includes(targetCol.alias)) continue
    if (!other.includes(refCol.alias)) continue
    const referencing = scope.aliases.get(refCol.alias)
    const referenced = scope.aliases.get(targetCol.alias)
    if (!referencing || !referenced) continue
    if (!subtreeAlwaysPresent(catalog, scope, other, refCol.alias)) continue
    if (!subtreePreserves(scope.joins, extendable, targetCol.alias, scope)) continue
    const referencingKey = keyedRelation(referencing)
    const referencedKey = keyedRelation(referenced)
    if (!referencingKey || !referencedKey) continue
    // Same translation as the join-level reading — the qual is in the
    // query's names and the key is in the catalog's.
    const refCat2 = entryCatalogColumn(referencing, refCol.column)
    const tgtCat2 = entryCatalogColumn(referenced, targetCol.column)
    if (refCat2 === undefined || tgtCat2 === undefined) continue
    if (!keyEntails(catalog, referencingKey, refCat2, referencedKey, tgtCat2)) {
      continue
    }
    return true
  }
  return false
}
