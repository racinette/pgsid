import type { TsqueryConstantStorage } from './tsquery-constant-storage.js'
import type { TsvectorConstantStorage } from './tsvector-constant-storage.js'
import type { XmlStorageFacet } from './xml-container-constants.js'
import type { BuiltinBtreeComparison, BuiltinHashComparison } from '../postgres/builtins/catalog.js'
// ---------------------------------------------------------------------------
// Catalog snapshot + diff: shared types.
//
// The snapshot is a structured, JSON-serializable representation of every
// schema entity, captured from PG's system catalogs after migrations are
// applied. The diff is a pure function over two snapshots that reports
// added/removed/modified entities at column-level granularity.
//
// Design constraints:
// - JSON-serializable (no Buffers, no Maps, no circular refs) — enables
//   future cache persistence without redesign.
// - EntityId is schema-qualified and column-level, e.g.
//   "public.users.id", "public.users", "public.calculate_total(integer)".
// - Pure data + pure functions: the snapshot is a query result mapped to a
//   typed structure; the diff is a pure function on two snapshots.
// ---------------------------------------------------------------------------

/**
 * A schema-qualified, column-level entity identifier.
 *
 * Examples:
 * - `"public.users"` — a table/view/matview/sequence/composite type.
 * - `"public.users.id"` — a column of `public.users`.
 * - `"public.users_email_check"` — a constraint (named under its table's namespace).
 * - `"public.calculate_total(integer, text)"` — a function (identity arguments).
 * - `"public.active_status"` — an enum or domain.
 * - `"public.users_email_uniq"` — an index.
 * - `"uuid-ossp"` — an extension (globally unique name, no schema qualifier).
 * - `"public"` — a schema.
 */
export type EntityId = string

// ---------------------------------------------------------------------------
// Tables / columns / constraints
// ---------------------------------------------------------------------------

/** A collation as `pg_collation` names it. */
export interface CollationName {
  schema: string
  name: string
  /**
   * The locale of its character type, as `defaultCtype` names one; absent where that and its order are
   * both C's, and under ICU.
   */
  ctype?: string
  /** The locale of a libc collation's order; absent where that is C's, and under other providers. */
  order?: string
}

/** A collation of libc or of the builtin provider. */
export interface LocaleCollation extends CollationName {
  byCodePoint: boolean
  /** Whether no other collation has the name, whatever its schema. */
  sole: boolean
}

export interface ColumnInfo {
  name: string
  typeOid: number
  /** Canonical type name from `format_type(oid, typmod)`, e.g. "bigint", "text". */
  typeName: string
  /** Whether the type, after unwrapping domains, has PostgreSQL row NULL semantics. */
  isRowType?: boolean
  /** Type modifier (`atttypmod`), e.g. length for varchar; -1/null when none. */
  typeMod: number | null
  /**
   * Whether no stored row holds a NULL: `attnotnull`, but for a constraint that is NOT VALID, under
   * which rows stored before it may.
   */
  notNull: boolean
  /** Whether each row written is held to a NOT NULL, validated or not. */
  notNullWritten: boolean
  /** `notNullWritten` of every relation of the inheritance subtree. */
  notNullWrittenTree: boolean
  /**
   * `notNull` held across the relation's entire inheritance subtree —
   * equal to `notNull` for a childless relation. `FROM p` scans the whole
   * tree, and `ALTER TABLE ONLY p … ADD/SET NOT NULL` is legal (measured),
   * so a child may store the NULL the parent's own flag forbids. A
   * descendant the snapshot cannot see (e.g. a temp child) counts as not
   * carrying the constraint.
   */
  notNullTree: boolean
  hasDefault: boolean
  /** Human-readable default expression from `pg_get_expr(adbin, adrelid)`. */
  defaultExpr: string | null
  /** Generated-column mode: `attgenerated` 's'→stored, 'v'→virtual (PG18), ''→none. */
  generated: 'stored' | 'virtual' | 'none'
  /**
   * Whether any descendant computes this GENERATED column with a different
   * expression. A child may define its OWN generation expression for an
   * inherited column (measured — and it is the only accepted divergence
   * besides CHECK … NO INHERIT), so a tree scan evaluating the parent's
   * formula would describe rows never computed with it. Set when any
   * descendant's (generated, defaultExpr) differs from the parent's, or
   * when a descendant is uncaptured — the notNullTree conventions. Always
   * false for non-generated columns (DEFAULT divergence is legal, common,
   * and never read through a scan) and for childless relations.
   * Diff-comparable on the parent for the same reason notNullTree is.
   */
  generationDivergesInTree: boolean
  /**
   * `pg_collation.collisdeterministic` of the column's collation; null for
   * non-collatable types. Gates literal DISTINCTNESS in the entailment
   * kernel: under a deterministic collation, differently-spelled text
   * values are provably unequal — under a nondeterministic one they are
   * not, which is why distinctness was banned before this was captured.
   */
  collationDeterministic: boolean | null
  /**
   * Whether the column's collation IS `pg_catalog."default"` — the
   * database's own; null for non-collatable types. The comparison
   * oracle's IDENTITY arm: a synthesized
   * question evaluates under the analysis session's default collation,
   * so a default-collated column's answers transfer for EVERY canonical
   * operator — same collation, same semantics, determinism not even
   * required — while a column under an explicit COLLATE keeps the
   * deterministic-equality-only arm. Rides the standing
   * analysis-database ≡ execution-database assumption, which the charter
   * already extends to collation.
   */
  collationIsDefault: boolean | null
  /** Whether the column's collation is known to order text by its characters' code points, as `C` does. */
  collationByCodePoint?: boolean | null
  /** The column's collation; null for non-collatable types. */
  collation?: CollationName | null
  /** Identity column: `attidentity` 'a'→always, 'd'→byDefault, ''→null. */
  identity: 'always' | 'byDefault' | null
  /**
   * The numbers of dimensions an array of the column may have, in order, by a note beside it or by
   * a CHECK; absent where neither says.
   */
  arrayDimensions?: readonly number[]
  /** The name of the JSON Schema a note gives the column's documents. */
  jsonSchema?: string
}

export type ConstraintType = 'primaryKey' | 'unique' | 'foreign' | 'check' | 'exclusion'

export interface MoneyLiteralInfo {
  text: string
  units: string
}

export interface StoredTsqueryConstantContext {
  definition: string
  complete: boolean
  constants: { site: string; storage: TsqueryConstantStorage | null }[]
  containers?: { site: string; storage: TsqueryConstantStorage[] | null }[]
}

export interface StoredTsvectorConstantContext {
  definition: string
  complete: boolean
  constants: { site: string; storage: TsvectorConstantStorage | null }[]
  containers?: { site: string; storage: TsvectorConstantStorage[] | null }[]
}

export interface StoredArrayConstantContext {
  definition: string
  complete: boolean
  constants: {
    site: string
    storage: import('./array-constant-storage.js').ArrayConstantStorage[] | null
  }[]
}

export interface StoredXmlConstantContext {
  definition: string
  complete: boolean
  constants: { site: string; text: string | null }[]
  names?: { site: string; name: string }[]
  argumentNames?: { site: string; names: string[] }[]
  arrays?: { site: string; text: string | null }[]
  containers?: { site: string; value: XmlStorageFacet | null }[]
}

export interface StoredDomainCoercionContext {
  definition: string
  complete: boolean
  casts: { schema: string; name: string; array: boolean; input: boolean; constant: boolean }[]
}

export interface StoredRowCoercionContext {
  definition: string
  complete: boolean
  scalars?: { site: string; expression: unknown }[]
  calls?: { site: string; expression: unknown }[]
  constructors?: {
    site: string
    type: string
    members: number
    live: number[]
    omitted: { position: number; expression: unknown }[]
  }[]
  casts: {
    source: string
    target: string
    depth: number
    kind: 'io' | 'row' | 'function'
    site?: string
  }[]
}

export interface StoredArrayConstructorContext {
  definition: string
  complete: boolean
  constructors: {
    site: string
    type: string
    elementType: string
    multidimensional: boolean
    members: number
  }[]
}

// What planning a CHECK reads of the deployment's own objects, from the tree the catalog stores
// for it.
export interface CheckPlanningFacts {
  /** The domains the tree coerces to, by OID: preparing a coercion plans its domains' CHECKs. */
  domains: readonly number[]
  /**
   * Whether planning may expand in place, or rewrite through a planner support function, a
   * function or an operator of the deployment's the tree calls other than by a call it spells, or
   * applies a cast of the deployment's to or from an array type.
   */
  expands: boolean
  /**
   * The functions of the deployment's that the tree calls by a call it spells and that planning
   * may expand in place or rewrite through a planner support function.
   */
  expanded: readonly { schema: string; name: string; support?: string }[]
  /**
   * The deployment functions that an operator or its negator in the tree calls and that planning
   * may expand in place or rewrite through a planner support function.
   */
  operatorExpanded?: readonly { symbol: string; schema: string; name: string; support?: string }[]
  /**
   * The deployment functions that an explicit or implicit cast in the tree calls and that
   * planning may expand in place or rewrite through a planner support function.
   */
  coercionExpanded?: readonly {
    schema: string
    name: string
    explicit: boolean
    source?: string
    target: string
    support?: string
  }[]
  /** The deployment's own casts, not PostgreSQL's, whose implicit coercions the tree applies. */
  casts: readonly { source: string; target: string; context: 'i' | 'a' }[]
}

export interface ConstraintInfo {
  /** For a CHECK read from the catalog: what planning it reads of the deployment's objects. */
  planningFacts?: CheckPlanningFacts
  arrayConstants?: StoredArrayConstantContext
  tsqueryConstants?: StoredTsqueryConstantContext
  tsvectorConstants?: StoredTsvectorConstantContext
  xmlConstants?: StoredXmlConstantContext
  coercionContext?: StoredDomainCoercionContext
  rowCoercionContext?: StoredRowCoercionContext
  arrayConstructorContext?: StoredArrayConstructorContext
  moneyLiterals?: MoneyLiteralInfo[]
  /** Of a CHECK, the libc collations its text may name. */
  localeCollations?: readonly LocaleCollation[]
  name: string
  type: ConstraintType
  /** Column names the constraint applies to (from `conkey` attnums, resolved). */
  columns: string[]
  /** For FK constraints: target schema/table/column names; null otherwise. */
  foreignSchema: string | null
  foreignTable: string | null
  foreignColumns: string[] | null
  /** Full definition from `pg_get_constraintdef`. */
  definition: string
  /**
   * `pg_constraint.convalidated`. False for NOT VALID constraints (existing
   * rows may violate them) and for PG18 NOT ENFORCED constraints (which are
   * never validated) — both measured. The nullability engine consumes only
   * validated CHECK constraints; a VALIDATE CONSTRAINT flips this and is a
   * real schema change, so it participates in the diff.
   */
  validated: boolean
  /**
   * PG18 `pg_constraint.conenforced` — whether the constraint gates NEW
   * writes, which `validated` alone cannot say: NOT VALID arrives as
   * enforced=true/validated=false and REJECTS a violating insert, NOT
   * ENFORCED as enforced=false and admits it (both measured, pinned in
   * check-constraint-pins). Stored-row reasoning keeps gating on
   * `validated`; mechanism E's input channel gates on this bit. Diff-
   * included via the constraint list, like `validated`.
   */
  enforced: boolean
  /**
   * `pg_constraint.connoinherit`. A `CHECK … NO INHERIT` is never copied to
   * a child's pg_constraint (measured — every other CHECK divergence route
   * is refused by PostgreSQL), so it constrains the named relation's OWN
   * rows only, and a tree scan of a relation with descendants must not
   * read it. Partitioned parents cannot carry one (refused — measured), so
   * partition trees are unaffected. Diff-included via the constraint list:
   * dropping NO INHERIT changes what a tree scan may conclude.
   */
  noInherit: boolean
  /**
   * `pg_constraint.condeferrable`. A DEFERRABLE constraint can be violated
   * mid-transaction and the violation OBSERVED there: `SET CONSTRAINTS ALL
   * DEFERRED` then an insert with no matching parent, and a LEFT JOIN in the
   * same transaction returns the NULL-extended row (measured, with
   * `INITIALLY IMMEDIATE` — so the gate is on condeferrable, not condeferred).
   * Foreign-key entailment therefore reasons only from non-deferrable keys.
   * Diff-included via the constraint list: `ALTER CONSTRAINT … DEFERRABLE`
   * changes what a join may conclude.
   */
  deferrable: boolean
  /**
   * `pg_constraint.conparentid <> 0` — this row is a CLONE that PostgreSQL
   * created, not a constraint the schema author wrote.
   *
   * A foreign key REFERENCING a partitioned table is recorded once per
   * partition on top of the declared constraint: `sw4_pref.p_id REFERENCES
   * sw4_pp(id)` over two partitions gives three rows, whose `confrelid` is
   * `sw4_pp`, `sw4_pp1` and `sw4_pp2`. The clones exist so a delete on one
   * partition fires the right referential trigger; NONE of them means "every
   * referencing row matches THIS partition" (sweep-4 finding 4).
   *
   * Reading them as declared keys is wrong twice over: the map kept whichever
   * clone came last, which is a claim about one partition that no referencing
   * row need satisfy, and the DECLARED key — the shape anyone actually writes
   * — was overwritten and lost.
   *
   * The wider lesson this is the first instance of: a catalog READ has to ask
   * which rows PostgreSQL added that nobody wrote. Partition clones are one
   * kind; inherited constraints and index-backing rows are the same class.
   */
  inheritedClone: boolean
}

/**
 * The write-path rewriting hooks on a relation, per command
 * ('insert' | 'update' | 'delete'). RETURNING reports the row AFTER
 * PostgreSQL's rewrite stage: a BEFORE ROW trigger may replace NEW
 * wholesale, an INSTEAD OF trigger's NEW is reported verbatim (the view's
 * own definition expressions are never evaluated — measured, even a
 * literal view column comes back NULL), and a DO INSTEAD rule replaces the
 * statement outright. The nullability walk cannot analyse their bodies, so
 * knowing they EXIST is the fact that keeps its claims honest. DELETE is
 * captured but immune on the trigger side: a returned OLD row is reported
 * as stored, and modifications to it are ignored for both BEFORE and
 * INSTEAD OF triggers (measured).
 */
export interface WriteRewriteInfo {
  /** Commands with a BEFORE ROW trigger, sorted. */
  beforeRow: string[]
  /** Commands with an INSTEAD OF ROW trigger (views), sorted. */
  insteadOf: string[]
  /** Commands with a DO INSTEAD rewrite rule (non-SELECT, is_instead), sorted. */
  insteadRules: string[]
}

/**
 * A partition's bound, rendered as the boolean expression PostgreSQL
 * enforces (`pg_get_partition_constraintdef`) — which for a nested
 * partition carries the whole ancestor conjunction (measured). Captured
 * raw for EVERY partition; the adapter gates which strategies become
 * facts. `strategy`
 * is how the IMMEDIATE parent partitions — a range partition under a hash
 * grandparent reads "range", and its definition carries the ancestor's
 * conjunct, which decomposes to nothing and stays sound.
 */
export interface PartitionBoundInfo {
  strategy: 'range' | 'list' | 'hash'
  /** DEFAULT partition: its bound is the negated union of its siblings'. */
  isDefault: boolean
  /**
   * `pg_get_partition_constraintdef(c.oid)`, or `null` for a DEFAULT partition
   * alone at its level (PostgreSQL generates no partition constraint for it).
   */
  definition: string | null
  /** The partitioned table this partition is attached to. */
  parent: { schema: string; name: string }
  /**
   * The bound as declared, from `pg_get_expr(relpartbound)`: `FOR VALUES
   * IN (…)`, `FOR VALUES FROM (…) TO (…)`, `FOR VALUES WITH (modulus …,
   * remainder …)` or `DEFAULT`. Tuple routing compares the row with these
   * values, where `definition` is what a direct write must satisfy.
   */
  spec: string
}

/**
 * One column of a partitioned table's partition key, as tuple routing
 * reads it: the column, or for an expression key the type the expression
 * computes (format_type of its result type, without a modifier), the
 * collation the comparisons run under (null for a type without one), and
 * the support function of the key's operator class that routing calls —
 * the btree comparison for list and range, the seeded hash for hash.
 */
export type PartitionKeyColumn = {
  collation: CollationName | null
  support: { schema: string; name: string } | null
} & ({ column: string } | { column: null; expressionType: string })

export interface PartitionKeyInfo {
  strategy: 'range' | 'list' | 'hash'
  keys: PartitionKeyColumn[]
  /**
   * The expression keys, each the next key whose column is null, as
   * `pg_get_expr(partexprs)` deparses their list: a select list. Null where
   * every key is a column.
   */
  expressions: string | null
  /**
   * How many partitions pg_inherits lists, captured or not: a partition
   * outside the captured namespaces leaves routing to the database.
   */
  partitionCount: number
}

export interface TableInfo {
  schema: string
  name: string
  /**
   * `pg_class.relkind` within the captured set: 'r' plain, 'p' partitioned,
   * 'f' foreign, 'S' sequence. The nullability engine needs 'p'
   * specifically: an UPDATE through a partitioned parent can MOVE a row
   * across partitions, which PostgreSQL performs as DELETE + INSERT and
   * which fires the DESTINATION partition's BEFORE INSERT triggers on the
   * new row (measured) — a command crossing plain inheritance never makes,
   * since it does not route. Sequences are captured because they are legal
   * FROM items — one guaranteed row of three NOT NULL columns
   * (`last_value`, `log_cnt`, `is_called`, ordinary `pg_attribute` rows,
   * measured) — and a query over one deserves claims, not a refusal (found
   * by the sqlc borrowed corpus). Diff-comparable: the kind cannot change
   * in place, so a flip is a drop-and-recreate the diff should surface.
   */
  relkind: 'r' | 'p' | 'f' | 'S'
  columns: ColumnInfo[]
  constraints: ConstraintInfo[]
  /** Storage parameters from `reloptions`, parsed into a map (e.g. fillfactor). */
  storageParams: Record<string, string>
  writeRewrites: WriteRewriteInfo
  /**
   * The relation-SET answer for the hooks, like `notNullTree` is for the
   * flags: `beforeRow` is the union over the inheritance subtree, because
   * the trigger that rewrites a row is the trigger of the relation the row
   * LIVES in — an INSERT through a partitioned parent fires the PARTITION's
   * BEFORE ROW trigger, and an UPDATE through an inheritance parent fires
   * the CHILD's for child rows (both measured). `insteadOf` and
   * `insteadRules` stay the relation's own: rules attach to the named RTE
   * and do not fire through a parent (measured), and INSTEAD OF triggers
   * live on views, which have no descendants.
   */
  writeRewritesTree: WriteRewriteInfo
  /**
   * Whether pg_inherits lists any child of this relation (inheritance or
   * partition). What gates the NO INHERIT CHECK reading: with no
   * descendants a tree scan returns the named relation's rows only and
   * every validated CHECK holds; the FIRST child changes that, so the bit
   * is diff-comparable on the parent — like `notNullTree`, which a first
   * child can also flip.
   */
  hasDescendants: boolean
  /**
   * Whether the relation's inheritance subtree, the relation included,
   * holds a foreign table, or a descendant the capture did not see, which
   * may be one. The server applies no CHECK, NOT NULL or partition bound
   * to a row it hands a foreign-data wrapper to write (ExecInsert and
   * ExecUpdate check only rows they store themselves), so a write that may
   * land in such a relation meets none of its constraints there.
   * Diff-comparable like `hasDescendants`: attaching a foreign child
   * changes what a write through the relation meets.
   */
  foreignInTree: boolean
  /**
   * Set when `relispartition` — routing, direct-insert rejection and
   * ATTACH validation enforce the bound on every stored row of the
   * relation's subtree, so a scan naming the relation may read it like a
   * validated CHECK (measured, pinned in param-mechanism). Null for
   * non-partitions; a partitioned ROOT renders no bound, which is what
   * keeps bound facts off parent scans. Diff-comparable: ATTACH at a
   * different bound changes what a scan may conclude, DETACH clears it.
   */
  partitionBound: PartitionBoundInfo | null
  /**
   * Set for a partitioned table (relkind 'p'): how tuple routing picks the
   * partition a written row lands in. Diff-comparable: the key cannot
   * change in place, but the count of partitions does.
   */
  partitionKey: PartitionKeyInfo | null
}

// ---------------------------------------------------------------------------
// Views + materialized views
// ---------------------------------------------------------------------------

/** Whether the rows of a materialized view are those its definition gives now, or of any time. */
export type MaterializedViewMode = 'definition' | 'conservative'

export interface ViewInfo {
  schema: string
  name: string
  /** Columns resolved from `pg_attribute` (same shape as table columns). */
  columns: ColumnInfo[]
  /** Definition text from `pg_views.definition` / `pg_matviews.definition`. */
  definition: string
  writeRewrites: WriteRewriteInfo
  /** What a note claims of every row, as a function's `claims` are. */
  claims?: readonly string[]
  /** How a note says a materialized view is to be read, absent where the project's default holds. */
  mode?: MaterializedViewMode
  /** WITH CHECK OPTION, absent without one: whether it asks the views beneath as well. */
  checkOption?: 'local' | 'cascaded'
}

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

export interface IndexInfo {
  schema: string
  name: string
  tableSchema: string
  tableName: string
  /** Key column names (from `indkey` attnums, resolved). Empty for pure
   *  expression indexes (indkey contains 0s for expressions). */
  columns: string[]
  unique: boolean
  primary: boolean
  /** Partial-index WHERE predicate from `pg_get_expr(indpred, indrelid)`, or null. */
  partial: string | null
  /** Index access method: btree, gin, gist, brin, hash, spgist, ... */
  method: string
  /** Full definition from `pg_get_indexdef`. */
  definition: string
}

// ---------------------------------------------------------------------------
// Functions / procedures
// ---------------------------------------------------------------------------

/**
 * One pg_catalog signature: the declared argument types in order and the
 * declared return type, both as `format_type` renders them.
 */
export interface BuiltinSignature {
  name: string
  args: string[]
  returns: string
}

/**
 * One pg_catalog function signature with the keys the subtree evaluator's
 * survivor gate reads: `provolatile` for the verdict; `prokind` and `proretset`
 * because a plainly-spelled call can still resolve to an aggregate
 * (`max(1)`) or a set-returning row; the variadic type and trailing-default
 * count because arity matching must span the same calls PostgreSQL's own
 * resolution would.
 */
export interface BuiltinFunctionVolatility extends BuiltinSignature {
  volatility: 'i' | 's' | 'v'
  kind: 'f' | 'a' | 'w'
  returnsSet: boolean
  /** The declared VARIADIC parameter's type, or null when not variadic. */
  variadic: string | null
  /** `pg_proc.pronargdefaults` — trailing parameters carrying defaults. */
  numArgDefaults: number
}

/** One pg_catalog operator row with its backing function's `provolatile`;
 *  `leftType` is null for prefix operators. */
export interface BuiltinOperatorVolatility {
  name: string
  leftType: string | null
  rightType: string | null
  returns: string
  volatility: 'i' | 's' | 'v'
}

/**
 * One pg_catalog signature for a name the curated claim tables cover,
 * carrying the resolution keys the narrowing measured: per-signature strictness,
 * the call-shape kind, the ordered-set direct/aggregated split, and the
 * variadic parameter type.
 */
export interface BuiltinFunctionSignature extends BuiltinSignature {
  /** `pg_proc.proisstrict` — strictness of THIS signature, not a name consensus. */
  strict: boolean
  /** `pg_proc.prokind`: 'f' scalar, 'a' aggregate, 'w' window. */
  kind: 'f' | 'a' | 'w'
  /**
   * `pg_aggregate.aggkind` for kind 'a' — 'n' normal, 'o' ordered-set, 'h'
   * hypothetical-set; null otherwise. An ordered-set row's `args` INCLUDE
   * the ORDER BY types, which is what keys `percentile_cont`'s four rows.
   */
  aggKind: 'n' | 'o' | 'h' | null
  /**
   * `pg_aggregate.aggnumdirectargs` for kind 'a', null otherwise: `args`
   * positions before this index are the WITHIN GROUP call's direct
   * arguments; the rest line up against the ORDER BY expressions.
   */
  numDirectArgs: number | null
  /**
   * The declared VARIADIC parameter's type as `format_type` renders it —
   * `"any"` (with quotes) for `rank`/`concat`/`format` — or null when the
   * signature is not variadic. A `"any"` variadic admits every argument
   * untouched (measured), so such a candidate is never eliminable by
   * argument type and never an exact match.
   */
  variadic: string | null
  /**
   * `pg_proc.pronargdefaults` — how many trailing parameters carry
   * defaults. Five claim-table names have them (measured: `jsonb_set`,
   * `jsonb_insert`, `jsonb_strip_nulls`, `normalize`, `make_interval`), so
   * arity elimination without this count would falsely eliminate a row a
   * shorter call still resolves to.
   */
  numArgDefaults: number
}

/**
 * One implicit cast edge from `pg_cast` (`castcontext = 'i'`) — the fifth
 * clause of the elimination rule. IMPLICIT
 * only, deliberately: function arguments do not use assignment casts, and
 * PostgreSQL does not chain casts, so this is a direct lookup, never a
 * reachability search.
 */
/** One `pg_cast` row: the pair, and the function that implements it. */
export interface BuiltinCast {
  source: string
  target: string
  /** `name(argtype,…)` in format_type spelling, or null for castfunc = 0. */
  func: string | null
}

export interface ImplicitCastInfo {
  /** Source and target as `format_type` renders them. */
  source: string
  target: string
  /**
   * `castmethod = 'b'` — binary-coercible. These 49 edges are ALSO the
   * canonicalisation images tier 1 retries a failed exact-match lookup
   * under (`character varying` has zero operators; `varchar || varchar`
   * resolves through this edge to `text || text`, measured). The graph has
   * two-way edges (`text ↔ varchar`), so canonicalisation tries images —
   * there is no single canonical target.
   */
  binary: boolean
  /**
   * `provolatile` of the cast's implementation function, or null when
   * `castfunc = 0` (binary coercion runs nothing; an I/O-conversion cast
   * runs the endpoint types' I/O functions instead, and its null here plus
   * `binary: false` is what keeps it out of the clean-route set). Five
   * implicit edges carry a STABLE function — text/varchar → regclass read
   * the search path, date/time/timestamp → their tz forms read TimeZone
   * (measured 2026-08-12) — which is why the subtree evaluator's survivor
   * verdict checks the coercion route and not just the candidate rows: an
   * operand crossing such an edge is session-dependent even when every
   * surviving signature is immutable.
   */
  volatility: 'i' | 's' | 'v' | null
}

/**
 * One pg_catalog operator row for a symbol the curated operator sets cover —
 * `OperatorInfo`'s shape minus the user-schema fields, plus the result type
 * an exact match threads upward.
 */
export interface BuiltinOperatorSignature {
  name: string
  /** Operand type names (`format_type`); leftType null for prefix operators. */
  leftType: string | null
  rightType: string | null
  returns: string
  /** `pg_proc.proisstrict` of the backing function. */
  strict: boolean
}

export type ArgMode = 'in' | 'out' | 'inout' | 'variadic' | 'table'

export interface FunctionArgInfo {
  arrayConstants?: StoredArrayConstantContext
  name: string
  typeOid: number
  /** Canonical type name from `format_type(oid, null)` (loses typmod). */
  typeName: string
  mode: ArgMode
  hasDefault: boolean
  /**
   * The default EXPRESSION as PostgreSQL renders it
   * (`pg_get_function_arg_default`), or null for a parameter without one.
   *
   * A call that omits the parameter is a call that passes this expression:
   * `f(a integer, b integer DEFAULT 7)` invoked as `f(x)` computes its body
   * with `b` = 7, and the walk binds it that way. The expression is arbitrary
   * — `nullif(1, 1)` is a legal default and yields NULL — so it is analysed
   * like any other expression rather than assumed non-null.
   */
  defaultExpr: string | null
  tsqueryConstants?: StoredTsqueryConstantContext
  tsvectorConstants?: StoredTsvectorConstantContext
}

export type Volatility = 'immutable' | 'stable' | 'volatile'

/** What notes in a project's SQL say of its objects, by their OIDs. */
export interface NotedFacts {
  /** The claims of functions, and those of views. */
  readonly functions: ReadonlyMap<number, readonly string[]>
  readonly relations: ReadonlyMap<number, readonly string[]>
  /** The materialized views whose mode a note chooses. */
  readonly modes: ReadonlyMap<number, MaterializedViewMode>
  /** The numbers of dimensions of domains over arrays. */
  readonly domains: ReadonlyMap<number, readonly number[]>
  /** By the OID of the relation and the column's number in it, `oid.number`. */
  readonly columns: ReadonlyMap<
    string,
    { readonly arrayDimensions?: readonly number[]; readonly jsonSchema?: string }
  >
}

export interface FunctionInfo {
  schema: string
  name: string
  /** Identity argument types from `pg_get_function_identity_arguments`, e.g. "integer, text". */
  argTypes: string
  args: FunctionArgInfo[]
  /** Return type from `pg_get_function_result`. */
  returnType: string
  returnTypeOid: number
  /**
   * `pg_proc.proretset` — whether a call returns a SET of the return type
   * rather than one value. The rendered `returnType` says the same thing by
   * its `SETOF `/`TABLE(` prefix, which is why the diff's comparable state
   * needs no entry for this; the flag exists so the walk can ask the catalog
   * instead of parsing that rendering (adversarial-3 finding 2).
   */
  returnsSet: boolean
  language: string
  isProcedure: boolean
  isAggregate: boolean
  /**
   * `pg_aggregate.agginitval` — the aggregate's initial state value, or null
   * for non-aggregates and for aggregates declared without an INITCOND.
   *
   * A non-null INITCOND is what makes an aggregate non-null over zero input
   * rows: with no rows to transition, the initial state *is* the result.
   */
  aggInitVal: string | null
  /**
   * `pg_aggregate.aggtransfn`, rendered as the key `fnBodyAsts` is keyed by:
   * `schema.name(identity args)`. Null for non-aggregates.
   *
   * This is the whole link between an aggregate and the analysable SQL body
   * behind it. The transition function is an ordinary function — the body map
   * has always held it — and nothing recorded which aggregate it belonged to,
   * so the walk had a fact it could not ask for.
   */
  aggTransFn: string | null
  /**
   * `pg_aggregate.aggfinalfn` in the same rendering.
   *
   * Null means two different things and the reader must not conflate them:
   * for a non-aggregate there is no such function, and for an aggregate
   * DECLARED WITHOUT a FINALFUNC the accumulated state IS the result (the
   * catalog stores oid 0). `isAggregate` separates the two.
   */
  aggFinalFn: string | null
  isWindow: boolean
  securityDefiner: boolean
  /** pg_proc.proowner's role name, which a SECURITY DEFINER function runs as. */
  owner: string
  strict: boolean
  volatile: Volatility
  cost: number
  rows: number
  /** pg_proc.proconfig: the settings a call runs under, null when it sets none. */
  config: string[] | null
  /**
   * For a SQL function, every schema of the database but the temporary ones, as a search path
   * its body is parsed or run under may name them; null for another language.
   */
  namespaces: NamespaceUsage[] | null
  /** The routine as the builtin inventory names one: schema, name and input type identities. */
  identity: string
  /** pg_proc.prosupport: the planner support function's identity, null for none. */
  support: string | null
  /**
   * What notes claim of every row a call returns, each written as the server writes a CHECK
   * constraint: over the result's columns by name, VALUE for the result of a function that returns
   * one value, and the arguments by name, `$n` for one without a name or with a column's.
   */
  claims?: readonly string[]
  /** Function body (`prosrc`) — for future dependency extraction. */
  body: string
  /** Full definition from `pg_get_functiondef`. */
  definition: string
}

// ---------------------------------------------------------------------------
// Enums / domains / composite types / sequences
// ---------------------------------------------------------------------------

export interface EnumInfo {
  schema: string
  name: string
  /** Catalog identity used to resolve columns independently of the search path. */
  oid?: number
  values: string[]
  /** pg_enum label identities, aligned with values in catalog sort order. */
  valueOids?: number[]
  outputFunction?: string
  inputFunction?: string
  inputSources?: readonly string[]
  jsonConversion?: 'label' | 'cast'
}

export interface DomainInfo {
  schema: string
  name: string
  /**
   * The schema and the name as the server's messages print a type it qualifies, each quoted as
   * `quote_ident` quotes it.
   */
  quotedName: string
  /**
   * The name the server's messages print for the domain (format_type_be), as the search path of
   * the session that read it shows it: unqualified where the domain is visible on that path.
   */
  printedName?: string
  /** The domain's own type OID (pg_type.oid). Used to match FunctionInfo.returnTypeOid. */
  oid: number
  baseTypeOid: number
  baseTypeName: string
  baseTypeMod?: number
  /** Whether the base type, after unwrapping domains, has row NULL semantics. */
  isRowType?: boolean
  /** Whether the domain's collation is known to order text by its characters' code points. */
  collationByCodePoint?: boolean | null
  collationDeterministic?: boolean | null
  collationIsDefault?: boolean | null
  /** The domain's collation; null for non-collatable types. */
  collation?: CollationName | null
  /**
   * The collation `VALUE` has in the domain's CHECKs: the base type's own, whatever collation the
   * domain declares.
   */
  valueCollation?: Pick<
    ColumnInfo,
    'collation' | 'collationByCodePoint' | 'collationDeterministic' | 'collationIsDefault'
  >
  notNull: boolean
  /**
   * The numbers of dimensions of a domain over an array, which its CHECKs, a note and the domains
   * beneath it leave; absent where they leave every one.
   */
  arrayDimensions?: readonly number[]
  /** Default expression from `pg_get_expr(typdefaultbin, oid)`, or null. */
  default: string | null
  /**
   * Every CHECK constraint on the domain, named and rendered by `pg_get_constraintdef`
   * and ordered by constraint name. A domain may carry any number of them
   * (`CREATE DOMAIN twochk AS int CONSTRAINT lo CHECK (VALUE > 0) CONSTRAINT
   * hi CHECK (VALUE < 10)`), so a single entry is a reader assuming one row
   * per declaration — this held one, picked without an ORDER BY, which both
   * hid the others from the diff and made the state depend on catalog row
   * order across a replay.
   */
  checks: {
    arrayConstants?: StoredArrayConstantContext
    name: string
    definition: string
    planningFacts?: CheckPlanningFacts
    tsqueryConstants?: StoredTsqueryConstantContext
    tsvectorConstants?: StoredTsvectorConstantContext
    xmlConstants?: StoredXmlConstantContext
    moneyLiterals?: MoneyLiteralInfo[]
    localeCollations?: readonly LocaleCollation[]
    coercionContext?: StoredDomainCoercionContext
    rowCoercionContext?: StoredRowCoercionContext
    arrayConstructorContext?: StoredArrayConstructorContext
  }[]
}

export interface CompositeTypeAttrInfo {
  name: string
  typeOid: number
  typeName: string
}

export interface CompositeTypeInfo {
  schema: string
  name: string
  attributes: CompositeTypeAttrInfo[]
}

export interface CompositeFieldDefinition {
  position: number
  name: string
  type: string
  typeMod: number
  collation: string | null
  collationDeterministic: boolean | null
  collationByCodePoint: boolean | null
  collationIsDefault: boolean | null
  /** The locale of a libc collation's order, where that is not C. */
  collationOrder?: string | null
}

export interface CompositeTypeDefinition {
  identity: string
  schema: string
  name: string
  kind: string
  relationKind: string | null
  attributeCount?: number | null
  parents?: string[]
  typedOf?: string
  rowCasts?: {
    target: string
    context: 'i' | 'a' | 'e'
    method: 'f' | 'i' | 'b'
    function: string | null
  }[]
  array: string | null
  base: string | null
  baseTypeMod: number
  notNull: boolean
  element: string | null
  subtype: string | null
  member: string | null
  enumLabels: string[] | null
  fields: CompositeFieldDefinition[]
  input: string | null
  output: string | null
  receive: string | null
  send: string | null
  jsonCast?: string | null
  textCast?: { method: 'f' | 'i' | 'b'; function: string | null; strict: boolean | null } | null
  comparison?: {
    btreeClass: string | null
    hashClass: string | null
    equality: string | null
    equalityImplementation: string | null
    comparator: string | null
    equalityAvailable: boolean
    comparisonAvailable: boolean
    hash?: string | null
    hashExtended?: string | null
    hashAvailable?: boolean
    hashExtendedAvailable?: boolean
  }
}

export interface CompositeTypeGraph {
  roots: string[]
  definitions: CompositeTypeDefinition[]
}

export interface SequenceInfo {
  schema: string
  name: string
  typeOid: number
  typeName: string
  /** `int8` sequence bounds. PGlite returns these as a JS `number` when the
   *  value fits in `Number.MAX_SAFE_INTEGER` and as `bigint` otherwise (e.g.
   *  the default `seqmax` for a bigint sequence, 2^63-1). */
  start: number | bigint
  increment: number | bigint
  min: number | bigint
  max: number | bigint
  cache: number | bigint
  cycle: boolean
  /** Owned-by column info (for identity / OWNED BY sequences), or null. */
  ownedByTable: string | null
  ownedByColumn: string | null
}

// ---------------------------------------------------------------------------
// Extensions + schemas
// ---------------------------------------------------------------------------

export interface ExtensionInfo {
  name: string
  version: string
  /** Schema the extension is installed in. */
  schema: string
}

/**
 * A schema as a search path reaches it, and the names of the types it holds. pgsid takes the role
 * a query or a write runs as to be allowed to use every schema.
 */
export interface NamespaceUsage {
  name: string
  /** pg_type.typname of every type the schema holds. */
  types: string[]
}

export interface SchemaInfo {
  name: string
  owner: string
}

// ---------------------------------------------------------------------------
// Catalog snapshot
// ---------------------------------------------------------------------------

/**
 * The full schema state, captured from system catalogs. The single source of
 * truth for query typechecking, codegen, selective re-typecheck, and future
 * linting. JSON-serializable for cache persistence.
 */
/**
 * A user-defined operator, captured for the nullability analyses. The
 * load-bearing property is declared, not inferred: an operator wraps a
 * function (`pg_operator.oprcode`) whose strictness is a catalog flag —
 * strict + a TRUE comparison ⇒ non-null operands, which is what the
 * WHERE-side consumers (promotion, parameter narrowing, mechanism-C
 * attribution) need. Output-side totality has no catalog flag, so result
 * nullability goes through the backing function's own dispatch instead.
 */
export interface OperatorInfo {
  schema: string
  /** The operator's name, e.g. `===`. */
  name: string
  /** Operand type names (rendered), for the diff identity; null for unary. */
  leftType: string | null
  rightType: string | null
  /** The backing function (pg_operator.oprcode). */
  functionSchema: string
  functionName: string
  /** pg_proc.proisstrict of the backing function. */
  strict: boolean
  /**
   * `pg_operator.oprresult` rendered — what a resolved call to this
   * operator carries upward as its return-type union member.
   */
  resultType: string
  /**
   * pg_proc.provolatile of the backing function. The subtree evaluator's
   * survivor consensus admits `i` and refuses `s`/`v`, exactly as it does
   * for a user FUNCTION row.
   */
  volatility: 'i' | 's' | 'v'
  /**
   * `operator:["schema","name"](left,right)` over schema-qualified type
   * identities, the form `negator` names an operator in.
   */
  identity: string
  /**
   * pg_operator.oprnegate as an identity of the same form. Read per row:
   * a negator need not name this operator back.
   */
  negator: string | null
  /** pg_proc.procost of the backing function. */
  cost: number
  canHash: boolean
  canMerge: boolean
}

export interface RangeTypeMetadata {
  identity: string
  array: string
  subtype: string
  multirange: string
  multirangeArray: string
  collation: string | null
  subtypeClass: string
  comparator: string | null
  canonical: string | null
  subtypeDiff: string | null
}

export interface RangeCallInfo {
  defaultRowCoercionContexts?: readonly (StoredRowCoercionContext | null)[]
  defaultArrayConstants?: readonly (StoredArrayConstantContext | null)[]
  schema: string
  name: string
  kind: 'function' | 'aggregate' | 'window' | 'procedure'
  args: string[]
  argumentNames: (string | null)[]
  result: string
  strict: boolean
  volatility: 'i' | 's' | 'v'
  returnsSet: boolean
  variadic: string | null
  numArgDefaults: number
  defaultExprs?: readonly (string | null)[]
  defaultTsqueryConstants?: readonly (StoredTsqueryConstantContext | null)[]
  defaultTsvectorConstants?: readonly (StoredTsvectorConstantContext | null)[]
  implementation: string | null
}

export interface RangeCallResolution {
  types: readonly {
    identity: string
    base: string | null
    element: string | null
    category: string
    preferred: boolean
  }[]
  implicitCasts: readonly { source: string; target: string; method: 'f' | 'b' | 'i' }[]
}

export interface RangeSubtypeDefinition {
  identity: string
  schema: string
  name: string
  kind: string
  base: string | null
  element: string | null
  subtype: string | null
  member: string | null
  enumValues: string[] | null
  input: string | null
  output: string | null
  send: string | null
  equality: string | null
  comparator: string | null
  hash: string | null
  hashExtended: string | null
  hashEqualityCompatible: boolean
}

export interface RangeTypeInfo extends RangeTypeMetadata {
  subtypeEnum?: Pick<EnumInfo, 'schema' | 'name' | 'values'>
  subtypeDefinitions?: readonly RangeSubtypeDefinition[]
  subtypeCompositeGraph?: CompositeTypeGraph
  subtypeRanges?: readonly RangeTypeInfo[]
  schema: string
  name: string
  multirangeSchema: string
  multirangeName: string
  collationDeterministic: boolean | null
  collationByCodePoint: boolean | null
  collationIsDefault: boolean | null
  /** The locale of a libc collation's order where that is not C. */
  collationOrder?: string
  output: string | null
  multirangeOutput: string | null
  subtypeOutput: string | null
  input: string | null
  multirangeInput: string | null
  subtypeInput: string | null
  send: string | null
  multirangeSend: string | null
  subtypeSend: string | null
  subtypeHash: string | null
  subtypeHashExtended: string | null
  rangeEquality: string | null
  rangeComparator: string | null
  rangeHash: string | null
  rangeHashExtended: string | null
  multirangeEquality: string | null
  multirangeComparator: string | null
  multirangeHash: string | null
  multirangeHashExtended: string | null
  subtypeHashEqualityCompatible: boolean | null
  rangeHashEqualityCompatible: boolean | null
  multirangeHashEqualityCompatible: boolean | null
  jsonConversion: 'output' | 'cast' | null
  multirangeJsonConversion: 'output' | 'cast' | null
  jsonCast: string | null
  multirangeJsonCast: string | null
  callables?: readonly RangeCallInfo[]
  callResolution?: RangeCallResolution
}

/**
 * A base type of the deployment, as an extension or CREATE TYPE makes one: a type whose values pgsid
 * knows nothing of beside their name.
 */
export interface ExternalTypeInfo {
  schema: string
  name: string
  oid: number
  /** Whether the type has a send function, without which the server gives no value of it in binary. */
  binaryOutput: boolean
  /** What separates two elements in the text of an array of the type. */
  delimiter: string
}

export interface CatalogSnapshot {
  tables: TableInfo[]
  views: ViewInfo[]
  materializedViews: ViewInfo[]
  /**
   * The temporary relations that a file of declarations makes, which a session of the project's has,
   * under the schema name `pg_temp`: queries name them, and the database has none of them.
   */
  temporary?: { readonly tables: readonly TableInfo[]; readonly views: readonly ViewInfo[] }
  indexes: IndexInfo[]
  functions: FunctionInfo[]
  operators: OperatorInfo[]
  enums: EnumInfo[]
  domains: DomainInfo[]
  /** Absent from a catalog made without reading a database. */
  externalTypes?: readonly ExternalTypeInfo[]
  compositeTypes: CompositeTypeInfo[]
  compositeTypeGraph?: CompositeTypeGraph
  /** The libc collations an expression may name. */
  localeCollations?: readonly LocaleCollation[]
  rangeTypes: RangeTypeInfo[]
  sequences: SequenceInfo[]
  extensions: ExtensionInfo[]
  schemas: SchemaInfo[]
  /**
   * pg_catalog function names whose every plain-function overload is STRICT
   * (bool_and over pg_proc.proisstrict, prokind 'f' only). ENVIRONMENT, not
   * schema: it describes the PostgreSQL version, never changes with
   * migrations, and is deliberately absent from the diff's comparable
   * states. Consumed by the strict-expression closures.
   */
  builtinStrictFunctions: string[]
  /**
   * pg_catalog functions with NAMED OUTPUT COLUMNS, keyed by name and
   * rendered as `TABLE(col type, …)` — the same shape a user function's
   * `pg_get_function_result` yields, so the walk's existing return-type
   * expansion consumes it unchanged.
   *
   * The snapshot captures no other pg_catalog function, and this one only
   * because `pg_get_function_result` cannot answer for them: a builtin
   * declared with OUT parameters renders as `SETOF record` (measured), so
   * the shape has to be reassembled from proargnames/proallargtypes. What
   * it buys is the FROM-clause column list — `json_each` has `key` and
   * `value` where the walk's unknown-function guess contributed one column
   * named `json_each`.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`: a
   * property of the PostgreSQL version, never changed by a migration, and
   * deliberately absent from the diff's comparable states.
   */
  builtinTableFunctions: Record<string, string>
  /**
   * pg_catalog function names with at least one SET-RETURNING overload
   * (bool_or over pg_proc.proretset, prokind 'f' only).
   *
   * Replaces a hand-curated table of 21 names that missed 50 of PG18's 71
   * non-pg_stat/pg_ls set-returning builtins (adversarial-3 finding 1). The
   * damage a missing name does is not local: the target-list padding rule
   * needs TWO set-returning calls to apply at all, so one unrecognised SRF
   * turned the rule off for the whole list and left a KNOWN call carrying a
   * notNull that PostgreSQL pads away.
   *
   * `bool_or` rather than `bool_and` because the answer only ever adds
   * padding, and padding only ever turns a claim nullable: an overload set
   * that disagrees is safer read as set-returning.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinSetReturningFunctions: string[]
  /**
   * pg_catalog AGGREGATE names (prokind 'a').
   *
   * Replaces a hand-curated table of 49 names that was wrong in three
   * directions at once, which is what a name table unfalsifiable by
   * construction looks like after enough time: it MISSED 12 of PG18's 54
   * aggregates (`any_value`, `bit_xor`, `range_agg`, the eight
   * `json*_agg_strict`/`_unique` forms), it carried two names PostgreSQL has
   * no function for at all (`cluster`, `listagg`), and it carried five pure
   * WINDOW functions (`row_number`, `lag`, `lead`, `first_value`,
   * `last_value` — prokind 'w'), which can only be called with OVER and are
   * therefore unreachable at every consumer.
   *
   * A missing name is the direction that bites. The strict-scalar gate
   * excludes aggregates by asking this question, so a name it does not
   * recognise proceeds to the strictness test — and an aggregate over zero
   * rows is NULL however strict it is. Nothing was reachable in PG18 only
   * because `builtinStrictFunctions` filters `prokind = 'f'`, so no aggregate
   * name currently reaches it: safety by coincidence of a DIFFERENT table's
   * filter, which is what this capture removes.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinAggregateFunctions: string[]
  /**
   * Every pg_catalog function name (prokind 'f').
   *
   * The name SET, not their signatures: it answers "does PostgreSQL search
   * a builtin of this name before the user's?", which is the question the
   * engine got backwards (adversarial-3 finding 6 — pg_catalog is searched
   * implicitly and FIRST unless the path names it, so for an identical
   * signature the builtin HIDES a user function of the same name, while
   * every builtin table in the engine is documented the other way round).
   * It also tells the `unnest` element-type resolver that a call is a
   * builtin rather than an unknown symbol.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinFunctionNames: string[]
  /**
   * pg_catalog function names whose return type is POLYMORPHIC — it
   * renders with `any…` (`anyarray`, `anycompatiblearray`, `anyelement`,
   * `anyrange`), so the actual type comes from the call's arguments.
   *
   * Keyed on the `any…` type NAMES. Not `typtype = 'p'`, which is
   * PSEUDO-type and admits `trigger`, `void`, `cstring`, `record` and
   * `internal`.
   *
   * A builtin whose return type is
   * concrete can never yield an array of a USER composite type, which is
   * what makes the difference between one `unnest` column and the element
   * type's fields; a polymorphic one can (`array_cat` of two `sku_pair[]`
   * does), and the walk simulates no types, so it refuses there.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinPolymorphicFunctions: string[]

  /**
   * The pg_catalog signatures whose RETURN type is a polymorphic ARRAY, with
   * their declared argument types — the one thing needed to answer what a
   * call to one of them actually yields.
   *
   * `builtinPolymorphicFunctions` says a name is polymorphic, which is enough
   * to REFUSE and not enough to answer. PostgreSQL resolves these from the
   * arguments by a rule that is uniform across all 26 signatures: a result
   * declared `anyarray`/`anycompatiblearray` takes its type from the argument
   * declared with the matching ARRAY pseudo-type, or, where there is none,
   * from the argument declared with the matching ELEMENT pseudo-type plus one
   * array dimension. So `array_agg(anynonarray) → anyarray` over a
   * `sku_pair` column yields `sku_pair[]`, and `array_remove(anycompatiblearray,
   * anycompatible)` over a `sku_pair[]` yields `sku_pair[]` (both measured).
   *
   * Only signatures carrying at least one polymorphic ARGUMENT are captured:
   * the rest — `anyarray_in(cstring)` and friends — declare a polymorphic
   * result the walk could never resolve and are not callable from a query
   * anyway.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`: it changes
   * with the PostgreSQL version, never with a migration, and stays out of the
   * diff for the same reason.
   */
  builtinPolymorphicArraySignatures: BuiltinSignature[]

  /**
   * Every pg_catalog signature behind a name the engine's curated claim
   * tables cover — the prerequisite capture for narrowing.
   * The claim tables key on NAMES while
   * PostgreSQL keys on SIGNATURES, and this is what lets the overload
   * refactor re-key: an exact match finds the row a call resolves to, and
   * each row can carry its own verdict.
   *
   * Scope is deliberately the claim tables, not all of pg_catalog: every
   * other builtin has no totality or strictness verdict to narrow, so its
   * overloads are never consulted. CAPTURED BUT NOT YET READ — nothing in
   * the walk or adapter consults this until that refactor starts.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinFunctionSignatures: BuiltinFunctionSignature[]
  /**
   * Every pg_catalog row for an operator symbol in `TOTAL_OPERATORS` or
   * `STRICT_OPERATORS` — the 21-names-over-558-rows spread the charter
   * measures, materialised. Same scope rule and same not-yet-read status as
   * `builtinFunctionSignatures`; ENVIRONMENT like it.
   */
  builtinOperatorSignatures: BuiltinOperatorSignature[]
  /**
   * The pg_catalog JSON access signatures used to classify normalized value
   * transformations. Kept separate from the nullability claim-table capture
   * because capturing a signature there changes that engine's candidate set.
   */
  builtinValueOperatorSignatures: BuiltinOperatorSignature[]
  /**
   * The `pg_cast` implicit rows (117 in PG18), with the binary-coercible
   * flag that marks the canonicalisation edges. See `ImplicitCastInfo`.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinImplicitCasts: ImplicitCastInfo[]
  /**
   * EVERY `pg_cast` row with the signature of its implementation function,
   * so a `TypeCast` can be answered by the same totality verdicts the
   * function dispatch uses. `func` is null when `castfunc` is 0 — a
   * binary-coercible or I/O-conversion cast, which computes nothing and so
   * cannot invent a NULL.
   *
   * Captured because "a cast preserves its argument's nullability" is
   * FALSE and the walk assumed it: `'infinity'::timestamp::time` and
   * `'null'::jsonb::int4` are both NULL from non-null input, and a cast is
   * a `TypeCast` node that never reaches the builtin function dispatch
   * where every other totality question is answered.
   *
   * ENVIRONMENT, not schema, exactly like `builtinImplicitCasts`.
   */
  builtinCasts: BuiltinCast[]
  /**
   * Every pg_catalog type name → its `pg_type.typtype` ('b' base, 'c'
   * composite, 'p' pseudo, 'r' range, 'm' multirange — pg_catalog holds no
   * enums or domains). The polymorphic predicate of the elimination rule
   * reads it in BOTH directions: `anyrange` admits a type whose kind is
   * 'r', and a type the record KNOWS to be something else is certainly
   * refused — while a name absent here (a user type the user-schema
   * captures do not explain either) keeps the candidate, per the governing
   * invariant.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinTypeKinds: Record<string, string>
  /**
   * `pg_type.typname` → the `format_type` rendering, for the 15 pg_catalog
   * types where they differ (`int4` → `integer`, `varchar` → `character
   * varying`, …). The GRAMMAR canonicalises a cast's spelling to the
   * typname — `x::integer` parses with names `[pg_catalog, int4]` — while
   * every signature capture renders `format_type` names, so an exact-match
   * key built from a cast must pass through this map or it matches nothing.
   * Captured rather than curated, for the reason every curated table in
   * this project has eventually demonstrated.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinTypeNameAliases: Record<string, string>
  /**
   * pg_catalog base types whose typinput AND typoutput are both IMMUTABLE,
   * by `typname` (the spelling the grammar canonicalises a cast to). The
   * subtree evaluator's closure gates all rest on this set: a value of any
   * other type is session-state-dependent somewhere in its I/O — date_in
   * reads DateStyle, timestamptz_in reads TimeZone, array_in is stable
   * because its elements might (all pinned in param-mechanism.test.ts) —
   * so nothing outside the set may be a closed cast's target, a closed
   * call's argument or return, or a closed operator's operand. Array types
   * are excluded wholesale (array_in), as are domains and enums
   * (domain_in/enum_in are stable, and they are user types anyway).
   *
   * Note that those last exclusions inherit PostgreSQL's reason, which is
   * not this engine's: provolatile also covers CATALOG-state dependence,
   * which the snapshot contract neutralizes. The corrected dependence
   * model sorts principled exclusions from
   * first-wave scope and records the widening path.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinImmutableIoTypes: string[]
  /**
   * EVERY pg_catalog function signature (prokind 'f'/'a'/'w') with its
   * `provolatile` — the per-signature capture typed operand tracking
   * eliminates over.
   * Unlike `builtinFunctionSignatures` it is not scoped to the curated
   * claim tables, and it carries volatility where that capture carries
   * strictness: the survivor gate asks "is every signature this call can
   * still resolve to immutable?", which no name-level capture can answer —
   * `length` is immutable at (text) and STABLE at (bytea, name), `textcat`
   * is immutable under the same `||` that carries the stable `textanycat`.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinFunctionVolatilities: BuiltinFunctionVolatility[]
  /**
   * EVERY pg_catalog operator row with the `provolatile` of its backing
   * function, prefix rows included — the operator half of
   * `builtinFunctionVolatilities`. ENVIRONMENT like it.
   */
  builtinOperatorVolatilities: BuiltinOperatorVolatility[]
  /**
   * pg_catalog operator name → its btree STRATEGY NUMBER (1 `<`, 2 `<=`,
   * 3 `=`, 4 `>=`, 5 `>`), captured by CONSENSUS across every pg_catalog
   * btree opfamily — a name with conflicting strategies is absent. The
   * interval-exclusivity rung's shape source: the strategy IS the set shape (rays,
   * the point), published by PostgreSQL for its own index machinery, so
   * nothing here models an operator. `<>` is deliberately absent —
   * PostgreSQL does not index inequality.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinBtreeStrategies: Record<string, number>
  /**
   * pg_catalog operator names that are NEGATORS OF EQUALITY: every row of
   * the name has an `oprnegate`, and every negator carrying a captured
   * btree strategy has strategy 3. The complement-of-point shape (`<>`)
   * comes from here, since inequality has no strategy of its own. The
   * geometric `<>` rows negate `~=` (no btree strategy), which the filter
   * tolerates because their operand types never produce evaluable anchor
   * questions — the evaluator refuses `=` over point outright.
   *
   * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`.
   */
  builtinEqualityNegators: string[]
  /**
   * The B-tree and hash operator-family rows that name a user operator or
   * belong to a user family. A row of a pg_catalog operator in a pg_catalog
   * family is left out: it describes the server, not the schema.
   */
  operatorBtreeComparisons: BuiltinBtreeComparison[]
  operatorHashComparisons: BuiltinHashComparison[]
  /**
   * Every type outside pg_catalog except arrays, with what PostgreSQL's
   * routine selection reads of it: the domain's base, the category and the
   * preferred flag. Types render as `format_type` does under an empty search
   * path, so a user type is always schema-qualified. Absent from snapshots
   * taken before it was captured, which resolve no user routine at all.
   *
   * Read by the expression evaluator's overload check, never by the diff.
   */
  userTypeResolution?: RangeCallResolution['types']
}

// ---------------------------------------------------------------------------
// Schema diff
// ---------------------------------------------------------------------------

export interface SchemaDiffEntry {
  entityId: EntityId
  /** Previous entity state (the comparable subset, JSON-serializable). */
  old: unknown
  /** New entity state (the comparable subset, JSON-serializable). */
  new: unknown
}

export interface SchemaDiff {
  added: EntityId[]
  removed: EntityId[]
  modified: SchemaDiffEntry[]
}
