import { figureColumnName } from './column-names.js'
import type { OutputNullability } from './types.js'
import type { Node } from 'libpg-query'

// The parser's nodes, as far as the walk reads them, and small readings of them.

/** Set-operation branches to descend when looking for the leftmost SELECT,
 *  whose target list names a set operation's result columns. A bound rather
 *  than a recursion because the tree is left-linear and any query needing
 *  more than this is answered conservatively, not raised over. */
const MAX_SETOP_DEPTH = 64

export interface RangeVar {
  relname: string
  schemaname?: string
  /** true for a plain reference; libpg-query omits the field for ONLY. */
  inh?: boolean
  alias?: { aliasname: string; colnames?: Node[] }
}

export interface RangeSubselect {
  subquery?: Node
  alias?: { aliasname: string; colnames?: Node[] }
}

export interface JoinExpr {
  jointype?: string
  larg?: Node
  rarg?: Node
  quals?: Node
  /** `USING (a, b)` — the columns to merge. */
  usingClause?: Node[]
  /** `USING (a, b) AS x` — PG14's alias for exactly the merged columns. */
  join_using_alias?: { aliasname?: string }
  /** `NATURAL` — merge every commonly-named column. */
  isNatural?: boolean
}

export interface RangeTableFunc {
  alias?: { aliasname: string; colnames?: Node[] }
  columns?: Node[]
}

export interface JsonTable {
  alias?: { aliasname: string; colnames?: Node[] }
  columns?: Node[]
}

export interface RangeFunction {
  alias?: { aliasname: string; colnames?: Node[] }
  functions?: Node[]
  /** `WITH ORDINALITY` — appends a bigint counter column. */
  ordinality?: boolean
  /** `ROWS FROM (f(), g())` — several functions side by side. */
  is_rowsfrom?: boolean
  /** Lone-function column definition list (`AS z(a integer, b text)`). */
  coldeflist?: Node[]
}

export interface SelectStmt {
  withClause?: WithClause
  fromClause?: Node[]
  targetList?: Node[]
  whereClause?: Node
  groupClause?: Node[]
  groupDistinct?: boolean
  havingClause?: Node
  sortClause?: Node[]
  distinctClause?: Node[]
  windowClause?: Node[]
  lockingClause?: Node[]
  larg?: SelectStmt
  rarg?: SelectStmt
  valuesLists?: Node[]
  op?: string
  limitCount?: Node
  limitOffset?: Node
  limitOption?: string
}

export interface LockingClause {
  /** The FROM items an OF names; absent for all of them. */
  lockedRels?: Node[]
}

export interface InsertStmt {
  withClause?: WithClause
  relation?: Node
  cols?: Node[]
  selectStmt?: Node
  returningClause?: Node
  /** `ON CONFLICT ...` — DO NOTHING can suppress the row entirely. */
  onConflictClause?: Node
}

export interface UpdateStmt {
  withClause?: WithClause
  relation?: Node
  targetList?: Node[]
  fromClause?: Node[]
  whereClause?: Node
  returningClause?: Node
}

export interface DeleteStmt {
  withClause?: WithClause
  relation?: Node
  relations?: Node[]
  usingClause?: Node[]
  whereClause?: Node
  returningClause?: Node
}

export interface MergeStmt {
  withClause?: WithClause
  relation?: Node
  sourceRelation?: Node
  joinCondition?: Node
  mergeWhenClauses?: Node[]
  returningClause?: Node
}

export interface WithClause {
  ctes: Node[]
}

export interface ColumnRef {
  fields: Node[]
}

export interface AExpr {
  kind?: string
  name?: Node[]
  lexpr?: Node
  rexpr?: Node
}

export interface FuncCall {
  funcname: Node[]
  args?: Node[]
  agg_star?: boolean
  agg_distinct?: boolean
  /** `FILTER (WHERE ...)` — can exclude every row of a group. */
  agg_filter?: Node
  over?: Node
  /** `f(VARIADIC arr)` — the variadic parameter passed as ONE array. */
  func_variadic?: boolean
  /** `agg(x) WITHIN GROUP (ORDER BY y)` — the ordered-set spelling, whose
   *  direct and aggregated arguments do not line up positionally with the
   *  signature's own list. */
  agg_within_group?: boolean
  /** The ORDER BY inside an aggregate call, present for the same reason. */
  agg_order?: Node[]
}

export interface SubLink {
  subLinkType?: string
  subselect?: Node
  testexpr?: Node
}

/** First key of a node object — its type tag. */
export function nodeTag(node: Record<string, unknown>): string {
  return Object.keys(node).find((k) => /^[A-Z]/.test(k)) ?? '?'
}

/**
 * An `A_Const` integer literal's value. Zero renders as an EMPTY `ival`
 * object rather than `{ival: 0}` (the parser's own encoding), so presence of
 * the key is the test and the value defaults to zero.
 */
export function constantIntegerValue(node: Node): number | null {
  const ac = (node as Record<string, unknown>)['A_Const'] as
    { ival?: { ival?: number }; isnull?: boolean } | undefined
  if (!ac || ac.isnull || !('ival' in ac)) return null
  return ac.ival?.ival ?? 0
}

/**
 * An expression with its CASTS removed. Sound wherever the question is
 * presence rather than value: a cast of NULL is NULL and a cast of a
 * non-null value is non-null, whatever the conversion does to it.
 */
export function stripCasts(expr: Node): Node {
  const rec = expr as Record<string, unknown>
  const inner = 'TypeCast' in rec ? (rec['TypeCast'] as { arg?: Node }).arg : undefined
  return inner ? stripCasts(inner) : expr
}

export function expressionReadsColumns(
  expr: Node,
  alias: string,
  columns: ReadonlySet<string>,
): boolean {
  let reads = false
  const visit = (value: unknown): void => {
    if (reads || !value) return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (typeof value !== 'object') return
    const ref = (value as { ColumnRef?: { fields?: Node[] } }).ColumnRef
    if (ref) {
      const parts = (ref.fields ?? []).map((field) => stringVal(field))
      const column = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[1] : undefined
      if ((ref.fields ?? []).some((field) => 'A_Star' in field) && columns.size > 0) {
        reads = true
        return
      }
      if (column && (parts.length === 1 || parts[0] === alias) && columns.has(column)) {
        reads = true
        return
      }
    }
    for (const child of Object.values(value as Record<string, unknown>)) visit(child)
  }
  visit(expr)
  return reads
}

/** A literal boolean TRUE, through any number of casts. */
export function isTrueLiteral(expr: Node): boolean {
  const node = expr as Record<string, unknown>
  if ('TypeCast' in node) {
    const arg = (node['TypeCast'] as { arg?: Node }).arg
    return arg !== undefined && isTrueLiteral(arg)
  }
  if (!('A_Const' in node)) return false
  const ac = node['A_Const'] as { isnull?: boolean; boolval?: { boolval?: boolean } }
  return ac.isnull !== true && 'boolval' in ac && ac.boolval?.boolval === true
}

/**
 * A qual that is EXACTLY `alias.col = alias.col`, as its two qualified
 * column references. Null for anything else — including a conjunction that
 * merely contains one, since the other conjuncts filter.
 */
export function equalityColumnRefs(
  qual: Node | null | undefined,
): [{ alias: string; column: string }, { alias: string; column: string }] | null {
  // A join with no qual answers null here, which is what every caller
  // already does with "this is not a key equality" — so recording qual-less
  // joins needed no new branch at the three reading sites.
  if (!qual) return null
  const ae = (qual as Record<string, unknown>)['A_Expr'] as
    { kind?: string; name?: Node[]; lexpr?: Node; rexpr?: Node } | undefined
  if (!ae || (ae.kind ?? 'AEXPR_OP') !== 'AEXPR_OP') return null
  if ((ae.name ?? []).length !== 1 || stringVal(ae.name![0]!) !== '=') return null
  const left = ae.lexpr ? qualifiedColumnRef(ae.lexpr) : null
  const right = ae.rexpr ? qualifiedColumnRef(ae.rexpr) : null
  return left && right ? [left, right] : null
}

/** Every term of an exact AND-of-column-equalities predicate. */
export function equalityColumnRefConjuncts(
  qual: Node | null | undefined,
): [{ alias: string; column: string }, { alias: string; column: string }][] | null {
  if (!qual) return null
  const bool = (qual as Record<string, unknown>)['BoolExpr'] as
    { boolop?: string; args?: Node[] } | undefined
  if (bool) {
    if (bool.boolop !== 'AND_EXPR' || !bool.args?.length) return null
    const out: [{ alias: string; column: string }, { alias: string; column: string }][] = []
    for (const arg of bool.args) {
      const terms = equalityColumnRefConjuncts(arg)
      if (!terms) return null
      out.push(...terms)
    }
    return out
  }
  const equality = equalityColumnRefs(qual)
  return equality ? [equality] : null
}

/** A two-part `alias.column` reference, or null. */
export function qualifiedColumnRef(node: Node): { alias: string; column: string } | null {
  const ref = (node as Record<string, unknown>)['ColumnRef'] as { fields?: Node[] } | undefined
  const fields = ref?.fields
  if (!fields || fields.length !== 2) return null
  const alias = stringVal(fields[0]!)
  const column = stringVal(fields[1]!)
  return alias && column ? { alias, column } : null
}

/** A synthesized `l.a = r.b` A_Expr for the USING/NATURAL conjuncts. */
export function syntheticEquality(
  leftAlias: string,
  leftCol: string,
  rightAlias: string,
  rightCol: string,
): Node {
  const col = (alias: string, name: string): unknown => ({
    ColumnRef: { fields: [{ String: { sval: alias } }, { String: { sval: name } }] },
  })
  return {
    A_Expr: {
      kind: 'AEXPR_OP',
      name: [{ String: { sval: '=' } }],
      lexpr: col(leftAlias, leftCol),
      rexpr: col(rightAlias, rightCol),
    },
  } as unknown as Node
}

export function collectJsonTableColumns(
  columns: Node[] | undefined,
  out: { name: string; notNull: boolean }[],
  nested = false,
): void {
  // PostgreSQL orders each level's PLAIN columns before its NESTED PATHs'
  // — declaration order within each half, the rule applied recursively.
  // Document order is the same thing only while no plain column follows a
  // NESTED PATH; where one does, emitting document order permutes the
  // list, which misassigns every later flag (the pg-regress replay's
  // sqljson_jsontable crop — the corpus's own comment beside the statement
  // says "Parent columns xx1, xx appear before NESTED ones").
  const nestedGroups: Node[][] = []
  for (const c of columns ?? []) {
    const col = (c as Record<string, unknown>)['JsonTableColumn'] as
      | { coltype?: string; name?: string; columns?: Node[]; on_error?: { btype?: string } }
      | undefined
    if (!col) continue
    if (col.coltype === 'JTC_NESTED') {
      nestedGroups.push(col.columns ?? [])
      continue
    }
    if (!col.name) continue
    const generated =
      col.coltype === 'JTC_FOR_ORDINALITY' ||
      (col.coltype === 'JTC_EXISTS' && col.on_error?.btype !== 'JSON_BEHAVIOR_UNKNOWN')
    out.push({ name: col.name, notNull: !nested && generated })
  }
  for (const group of nestedGroups) {
    collectJsonTableColumns(group, out, true)
  }
}

/**
 * Columns a CTE's SEARCH / CYCLE clauses append to its output.
 *
 * `SEARCH DEPTH FIRST BY id SET ord` adds one ordering column; `CYCLE id SET
 * is_cycle USING path` adds a cycle mark and a path array. None appear in
 * either branch's target list — the recursion machinery generates them, and
 * always populates them, so all are non-null.
 */
export function cteGeneratedColumns(cteNode: {
  search_clause?: { search_seq_column?: string }
  cycle_clause?: { cycle_mark_column?: string; cycle_path_column?: string }
}): OutputNullability[] {
  const extras: OutputNullability[] = []
  const seq = cteNode.search_clause?.search_seq_column
  if (seq) extras.push({ name: seq, notNull: true })
  const mark = cteNode.cycle_clause?.cycle_mark_column
  if (mark) extras.push({ name: mark, notNull: true })
  const path = cteNode.cycle_clause?.cycle_path_column
  if (path) extras.push({ name: path, notNull: true })
  return extras
}

export function isStarColumn(val: Node): boolean {
  const node = val as Record<string, unknown>
  if ('ColumnRef' in node) {
    const cr = node['ColumnRef'] as ColumnRef
    return (cr.fields ?? []).some((f) => 'A_Star' in (f as Record<string, unknown>))
  }
  return false
}

/**
 * The relation a star names, or null for the unqualified `*`.
 *
 * `alias.*` is two fields, but it is not the only qualified spelling:
 * PostgreSQL accepts `schema.rel.*` and `db.schema.rel.*` too, so an
 * `fields.length === 2` test sent both to the unqualified branch, which
 * expands the WHOLE scope (adversarial-3 finding 5 — invisible with one
 * relation in scope, a wrong shape with two). Everything before the
 * A_Star is a qualified name: its LAST part is the relation, the one
 * before it the schema.
 *
 * A schema qualifier does not merely decorate, it SELECTS — two
 * same-named relations from different schemas can both be in scope and
 * PostgreSQL rejects the bare name as ambiguous there while accepting
 * either qualified spelling (measured). It also matches only a plain
 * relation reference carrying no explicit alias: `public.t.*` under
 * `FROM t AS t` is an error, not a match (measured, both spellings) —
 * a statement PostgreSQL rejects, so the miss below needs no better
 * answer than the unresolvable-alias one it shares.
 */
export function starQualifier(fields: Node[]): { name: string; schema?: string } | null {
  const names = fields
    .filter((f) => 'String' in (f as Record<string, unknown>))
    .map((f) => stringVal(f))
  const name = names[names.length - 1]
  if (!name) return null
  const schema = names.length >= 2 ? names[names.length - 2] : undefined
  return schema === undefined ? { name } : { name, schema }
}

/** The leftmost SELECT of a set-operation tree — the branch whose target
 *  list names the result columns. */
export function leftmostBranch(select: SelectStmt): SelectStmt | null {
  let node: SelectStmt | undefined = select
  for (let hop = 0; node && hop < MAX_SETOP_DEPTH; hop++) {
    if (!node.op || node.op === 'SETOP_NONE') return node
    node = node.larg as SelectStmt | undefined
  }
  return null
}

/**
 * Whether two expressions are the SAME bare column reference, spelled
 * identically. Not general structural equality: the only caller needs
 * "these two operands read one value from one row", and a conservative
 * `false` for anything else is the right answer for it.
 */
export function sameColumnRef(a: Node, b: Node): boolean {
  const an = a as Record<string, unknown>
  const bn = b as Record<string, unknown>
  if (!('ColumnRef' in an) || !('ColumnRef' in bn)) return false
  const parts = (n: Record<string, unknown>): string[] =>
    ((n['ColumnRef'] as ColumnRef).fields ?? []).map((f) => stringVal(f) ?? '\u0000')
  const ap = parts(an)
  const bp = parts(bn)
  return ap.length > 0 && ap.length === bp.length && ap.every((p, i) => p === bp[i])
}

/** A bare NULL constant, through any number of casts. */
export function isNullLiteral(expr: Node): boolean {
  const node = expr as Record<string, unknown>
  if ('A_Const' in node) return (node['A_Const'] as { isnull?: boolean }).isnull === true
  if ('TypeCast' in node) {
    const arg = (node['TypeCast'] as { arg?: Node }).arg
    return arg !== undefined && isNullLiteral(arg)
  }
  return false
}

/**
 * The relation an INSERT/UPDATE/DELETE/MERGE writes, or null for anything
 * else. A DML statement's `relation` is a BARE RangeVar rather than a
 * wrapped Node.
 */
export function statementWriteTarget(stmt: Node): RangeVar | null {
  const rec = stmt as Record<string, unknown>
  for (const kind of ['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt']) {
    if (!(kind in rec)) continue
    const s = rec[kind] as { relation?: unknown }
    // A write whose target cannot be read is still a write, and a nameless
    // RangeVar keeps it in the count the caller requires to be exactly one —
    // it simply never matches the scanned relation.
    return (s.relation as RangeVar | undefined) ?? ({} as RangeVar)
  }
  return null
}

/**
 * The expression a single-row `INSERT … VALUES` writes into `column`, or
 * null when the insert is not that shape.
 *
 * With no column list the values line up with the table's own column order,
 * which is why the catalog is consulted rather than the statement alone.
 */
export function singleRowInsertValue(
  ins: InsertStmt,
  tableColumns: readonly string[],
  column: string,
): Node | null {
  const sub = (ins.selectStmt as Record<string, unknown> | undefined)?.['SelectStmt'] as
    SelectStmt | undefined
  const rows = sub?.valuesLists
  if (!rows || rows.length !== 1) return null
  const values = (rows[0] as Record<string, unknown>)['List'] as { items?: Node[] } | undefined
  const items = values?.items
  if (!items) return null

  const names = ins.cols
    ? ins.cols.map((c) => {
        const rt = (c as Record<string, unknown>)['ResTarget'] as { name?: string } | undefined
        return rt?.name ?? ''
      })
    : tableColumns
  const at = names.indexOf(column)
  return at >= 0 && at < items.length ? items[at]! : null
}

/**
 * Structural equality of two parse-tree expressions, ignoring `location`.
 *
 * Two spellings of `$1` differ only in where they were written, and the
 * question here is whether the same value was inserted and then looked for.
 */
export function sameExpression(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => sameExpression(x, b[i]))
  }
  const ka = Object.keys(a as object).filter((k) => k !== 'location')
  const kb = Object.keys(b as object).filter((k) => k !== 'location')
  if (ka.length !== kb.length) return false
  return ka.every(
    (k) =>
      kb.includes(k) &&
      sameExpression((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  )
}

export function unwrapResTarget(target: Node): { val?: Node; name?: string } {
  const node = target as Record<string, unknown>
  const rt = (node['ResTarget'] as Record<string, unknown> | undefined) ?? node
  return {
    val: rt['val'] as Node | undefined,
    name: rt['name'] as string | undefined,
  }
}

export function unwrapCTE(cte: Node): {
  ctename: string
  ctequery: Node
  aliascolnames?: Node[]
  search_clause?: { search_seq_column?: string }
  cycle_clause?: { cycle_mark_column?: string; cycle_path_column?: string }
} | null {
  const node = cte as Record<string, unknown>
  const c = node['CommonTableExpr'] as
    | {
        ctename: string
        ctequery: Node
        aliascolnames?: Node[]
        search_clause?: { search_seq_column?: string }
        cycle_clause?: { cycle_mark_column?: string; cycle_path_column?: string }
      }
    | undefined
  return c ?? null
}

export function stringVal(node: Node): string {
  const n = node as Record<string, unknown>
  if ('String' in n) return (n['String'] as { sval?: string }).sval ?? ''
  return ''
}

export function funcName(fc: FuncCall): string {
  const names = fc.funcname ?? []
  const last = names[names.length - 1]
  return last ? stringVal(last) : ''
}

export function funcSchema(fc: FuncCall): string | undefined {
  const names = fc.funcname ?? []
  if (names.length >= 2) {
    return stringVal(names[names.length - 2]!)
  }
  return undefined
}

export function inferName(val: Node): string {
  // The name PostgreSQL gives an unnamed output column, as its parser figures it.
  return figureColumnName(val)
}

/**
 * Record the keys of one grouping-set term, resolving output-ordinal
 * spellings through the EXPANDED `positions` and output-alias spellings
 * through `targetList` (a star entry cannot be aliased, so the raw list
 * is exact there — see collectGroupingSetColumns).
 */
export function collectGroupingSetTermKeys(
  node: Node,
  out: Set<string>,
  targetList: Node[],
  positions: { keys: string[] | null; val: Node | null }[],
): void {
  const resTarget = (t: Node | undefined) =>
    (t as Record<string, unknown> | undefined)?.['ResTarget'] as
      { name?: string; val?: Node } | undefined
  const rec = node as Record<string, unknown>
  if ('ColumnRef' in rec) {
    const parts = ((rec['ColumnRef'] as ColumnRef).fields ?? []).map((f) => stringVal(f))
    const col = parts[parts.length - 1]
    if (col) {
      out.add(col)
      if (parts.length >= 2) out.add(`${parts[parts.length - 2]}.${col}`)
      if (parts.length === 1) {
        for (const t of targetList) {
          const rt = resTarget(t)
          if (rt?.name === col && rt.val) collectColumnRefKeys(rt.val, out)
        }
      }
    }
    return
  }
  if ('A_Const' in rec) {
    const ival = (rec['A_Const'] as { ival?: { ival?: number } }).ival?.ival
    if (typeof ival === 'number' && ival >= 1) {
      const pos = positions[ival - 1]
      if (pos?.keys) for (const k of pos.keys) out.add(k)
      else if (pos?.val) collectColumnRefKeys(pos.val, out)
    }
    return
  }
  for (const value of Object.values(rec)) {
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v && typeof v === 'object') {
          collectGroupingSetTermKeys(v as Node, out, targetList, positions)
        }
      }
    } else if (value && typeof value === 'object') {
      collectGroupingSetTermKeys(value as Node, out, targetList, positions)
    }
  }
}

/** Recursively record every ColumnRef in `node` as `alias.col` and `col`. */
function collectColumnRefKeys(node: Node, out: Set<string>): void {
  const rec = node as Record<string, unknown>
  if ('ColumnRef' in rec) {
    const parts = ((rec['ColumnRef'] as ColumnRef).fields ?? []).map((f) => stringVal(f))
    const col = parts[parts.length - 1]
    if (col) {
      out.add(col)
      if (parts.length >= 2) out.add(`${parts[parts.length - 2]}.${col}`)
    }
    return
  }
  for (const value of Object.values(rec)) {
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v && typeof v === 'object') collectColumnRefKeys(v as Node, out)
      }
    } else if (value && typeof value === 'object') {
      collectColumnRefKeys(value as Node, out)
    }
  }
}

const lockedStatements = new WeakMap<object, Node>()

/** The statement with a lock on every row it reads, which is what one from outside comes to. */
export function lockedStatement(statement: Node): Node {
  const select = (statement as { SelectStmt?: SelectStmt }).SelectStmt
  if (!select) return statement
  let locked = lockedStatements.get(select)
  if (!locked) {
    const lockingClause = [...(select.lockingClause ?? []), { LockingClause: {} }]
    locked = { SelectStmt: { ...select, lockingClause } } as unknown as Node
    lockedStatements.set(select, locked)
  }
  return locked
}

/**
 * The names of the FROM items whose rows a SELECT locks, or null for all of them. A lock of a
 * name that is none, or on no table, changes nothing.
 */
export function lockedAliases(select: SelectStmt): ReadonlySet<string> | null {
  const names = new Set<string>()
  for (const node of select.lockingClause ?? []) {
    const { lockedRels } = (node as { LockingClause: LockingClause }).LockingClause
    if (!lockedRels?.length) return null
    for (const rel of lockedRels) names.add((rel as { RangeVar: RangeVar }).RangeVar.relname)
  }
  return names
}
