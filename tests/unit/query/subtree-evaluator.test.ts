import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import {
  evaluateClosedSubtrees,
  type EvalResult,
  type SubtreeEvaluationCatalog,
} from '../../../src/query/subtree-evaluator.js'
import { GRAMMAR_SAMPLER } from './grammar-sampler.js'

// ---------------------------------------------------------------------------
// The subtree evaluator's pins.
//
// Two halves. The ALLOWLIST CENSUS makes the evaluator's vocabulary explicit
// the way node-census.test.ts does the walk's: every node kind that can
// appear inside an answered subtree is classified below, both directions
// asserted over the corpus — an unclassified kind inside an answered tree is
// the failure that matters most, because an answer is a soundness claim ("no
// session state can change this value"), not a precision preference. The
// BEHAVIOR half pins what the evaluator answers: maximal subtrees, keyed by
// node identity over the caller's own AST, a raising subtree contributing
// nothing, and a value only where no setting decides it.
// ---------------------------------------------------------------------------

type Category =
  /** The gate can prove this kind closed; it appears as a answered root. */
  | 'closed'
  /** Closed as a member, never a root: alone it answers nothing the AST
   *  does not already say syntactically. */
  | 'literal'
  /** Appears inside closed subtrees only as structure a parent consumes. */
  | 'structural'

const CLASSIFICATION: Record<string, { category: Category; why: string }> = {
  A_Const: { category: 'literal', why: 'every literal, NULL included' },
  TypeCast: {
    category: 'closed',
    why: "a cast through the binder's port of PostgreSQL's coercion; an input or output that reads a setting leaves the value unknown, and a bare type name is looked up along the search path",
  },
  A_Expr: {
    category: 'closed',
    why: 'every operator kind the binder lowers, each operator selected the way PostgreSQL selects it with the user operators on the path among the candidates',
  },
  BoolExpr: { category: 'closed', why: 'AND/OR/NOT over closed operands' },
  NullTest: { category: 'closed', why: 'IS [NOT] NULL of a closed operand' },
  BooleanTest: { category: 'closed', why: 'IS [NOT] TRUE/FALSE/UNKNOWN of a closed operand' },
  CaseExpr: {
    category: 'closed',
    why: 'guards, results and the implicit simple-CASE comparisons all closed, with the unification guard on both member lists',
  },
  CoalesceExpr: { category: 'closed', why: 'closed arguments, unification-guarded' },
  MinMaxExpr: { category: 'closed', why: 'GREATEST/LEAST: closed arguments, unification-guarded' },
  RowExpr: { category: 'closed', why: 'independently-typed closed fields' },
  A_ArrayExpr: { category: 'closed', why: 'closed elements, unification-guarded' },
  A_Indirection: {
    category: 'closed',
    why: "subscript, slice or field step over a closed argument — array_subscript_handler and jsonb_subscript_handler are both immutable (measured), so the question is the argument's and the bounds'. ANY slice in the list yields the ARRAY type, otherwise the ELEMENT type (PostgreSQL's own rule; arrays do not nest), and jsonb admits no slice",
  },
  CollateClause: {
    category: 'closed',
    why: 'COLLATE names a CATALOG collation and changes no value; what it changes is how comparisons inside the subtree sort, and the named collation decides that rather than session state, except for the database default, whose order is unknown',
  },
  A_Indices: {
    category: 'structural',
    why: 'one subscript or slice bound, consumed by A_Indirection',
  },
  FuncCall: {
    category: 'closed',
    why: 'plain immutable scalar call, selected the way PostgreSQL selects it with the user routines on the path among the candidates; aggregate, window, set-returning and user routines are open, except that a closed subquery body reads the aggregates and set-returning calls it models as its rows',
  },
  XmlExpr: {
    category: 'closed',
    why: '`xml_in` reads xmloption, but a constructor builds its value without parsing input text',
  },
  XmlSerialize: {
    category: 'closed',
    why: 'renders xml the evaluator built, which reads no setting',
  },
  SubLink: {
    category: 'closed',
    why: "EXISTS, scalar, ARRAY, IN/ANY and ALL over rows the text writes out or a set-returning call yields — VALUES, or a SELECT over no relation, one VALUES list or one integer generate_series or unnest, filtered by WHERE, with at most one such call among its outputs or aggregating them through aggregates whose state is not internal, deduplicated by DISTINCT, sorted by ORDER BY, limited by LIMIT and OFFSET, or such SELECTs joined by UNION or UNION ALL — consumed the way the executor scans a subplan; a body that groups or reads a relation, another function, a parameter or another statement's name stays open",
  },
  SelectStmt: {
    category: 'structural',
    why: "a closed sublink's body, or the VALUES list its FROM reads",
  },
  ResTarget: { category: 'structural', why: "one output of a closed sublink's body" },
  SortBy: {
    category: 'structural',
    why: "one ORDER BY key of a closed sublink's body: an output it names, or an expression over the body's own row",
  },
  RangeSubselect: {
    category: 'structural',
    why: "the one VALUES list a closed sublink's body reads",
  },
  RangeFunction: {
    category: 'structural',
    why: "the one set-returning call a closed sublink's body reads: an integer generate_series or unnest of an array",
  },
  ColumnRef: {
    category: 'structural',
    why: "a column of the rows a closed sublink's body writes out, resolved in the body's own scope; a name that reaches outside it leaves the subtree open",
  },
  CaseWhen: { category: 'structural', why: 'one CASE branch, consumed by CaseExpr' },
  List: { category: 'structural', why: 'IN-list wrapper inside A_Expr, or one VALUES row' },
  String: { category: 'structural', why: 'operator/function name parts' },
  Integer: {
    category: 'structural',
    why: "an array bound inside a closed array cast's TypeName — type syntax, never a value",
  },
}

/**
 * Kinds the design names as open BY DESIGN, asserted never to appear inside an
 * answered subtree while the corpus demonstrably produces them.
 *
 * Each carries its REASON, and that is not decoration. This list held
 * `A_Indirection` behind "structural facts over open trees are refused" — true
 * of `arr[i]` over a column and silent about `(array_remove(ARRAY['a','b'],
 * 'a'))[1]`, which is closed all the way down and was refused anyway. A bare
 * name with a comment beside it is a refusal nobody can check.
 */
const OPEN_BY_DESIGN: Record<string, string> = {
  // --- a NAME, or something that stands for one -----------------------------
  ParamRef: 'a bind value is not known at analysis time',
  A_Star: "`*` is a name list; star expansion is the walk's business",
  SQLValueFunction: 'CURRENT_DATE / CURRENT_SCHEMA are session state',
  GroupingFunc: 'GROUPING() reads the grouping sets of the query around it',
  MergeSupportFunc: 'merge_action() names the arm of the MERGE around it',
  MultiAssignRef:
    'the source of `SET (a, b) = (SELECT …)`; the written-value map skips it and it is never dispatched as an expression',

  // --- what a sublink body reads beyond its own rows -------------------------
  RangeVar: 'a relation is context',
  JoinExpr: 'a join is a FROM',
  CommonTableExpr: 'a WITH clause inside a sublink body',

  // --- MEASURED refusals ----------------------------------------------------
  NamedArgExpr:
    'the AST carries the arguments in the order they were WRITTEN with `argnumber` unresolved (-1, measured) — PostgreSQL reorders during analysis, and the binder matches parameters POSITIONALLY',
  JsonObjectAgg: 'an aggregate: it needs rows, and closure has none',
  JsonArrayAgg: 'an aggregate, same as JSON_OBJECTAGG',
  JsonArrayQueryConstructor: 'JSON_ARRAY over a SUBQUERY — the body is a query, not an expression',

  // --- NOT LOWERED -----------------------------------------------------------
  // Every one of these answers a definite value from all-literal arguments,
  // and the binder has no lowering for any SQL/JSON expression node.
  JsonIsPredicate: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonObjectConstructor: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonArrayConstructor: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonScalarExpr: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonParseExpr: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonSerializeExpr: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonFuncExpr: 'NOT LOWERED: the binder has no SQL/JSON expression nodes',
  JsonKeyValue: 'a JSON_OBJECT member, inside an unlowered parent',
  JsonValueExpr: 'a value wrapper inside an unlowered parent',
  JsonArgument: 'a PASSING argument inside an unlowered parent',
}

const FIXTURES_DIR = join(__dirname, 'fixtures')

/** Seeds that put every closed-candidate kind in closed position at least
 *  once — the corpus alone leaves some kinds reachable only in open
 *  contexts, and the census's reachability half needs the closed one. */
const CLOSED_SEEDS = [
  "SELECT CASE WHEN length(trim('  x  ')) = 1 THEN 1 ELSE 0 END",
  "SELECT CASE 'a' WHEN 'b' THEN 1 ELSE 0 END",
  "SELECT COALESCE(NULLIF('a', 'a'), 'b')",
  'SELECT GREATEST(1, 2) < LEAST(3, 4)',
  "SELECT ROW(1, 'x') = ROW(1, 'x')",
  'SELECT ARRAY[1, 2] = ARRAY[1, 3]',
  "SELECT 'a'::char(4) <> 'a '::char(4)",
  'SELECT (5 <= 1 OR NULL::text IS NOT NULL) AND true IS NOT FALSE',
  'SELECT NULL::text IS NULL',
  'SELECT true IS NOT FALSE',
  "SELECT 'abc' LIKE 'a%' OR 'abc' ILIKE 'A%'",
  'SELECT 5 IN (1, 2, 3) OR 5 = ANY (ARRAY[1, 2])',
  "SELECT 1 IS DISTINCT FROM 2, abs(-5), round(1.5, 0), substr('abc', 2)",
  // A_Indirection and its A_Indices bounds: an element, a slice, a jsonb key.
  "SELECT (array_remove(ARRAY['a', 'b'], 'a'))[1]",
  "SELECT (array_remove(ARRAY['a', 'b'], 'z'))[1:1]",
  `SELECT ('{"a": 1}'::jsonb)['a']`,
  `SELECT 'a'::text COLLATE "C"`,
  "SELECT xmlelement(name foo, 'bar')",
  'SELECT xmlserialize(content xmlelement(name foo) AS text)',
  // SubLink and the body it holds: rows filtered, read by name, and compared.
  'SELECT (SELECT x FROM (VALUES (1), (2)) v(x) WHERE x > 1)',
  'SELECT 5 IN (VALUES (1), (5))',
  'SELECT 9 IN (SELECT x FROM generate_series(1, 8) AS s(x))',
]

function collectTags(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) collectTags(n, out)
    return
  }
  if (!node || typeof node !== 'object') return
  for (const [k, v] of Object.entries(node)) {
    if (/^[A-Z]/.test(k)) out.add(k)
    collectTags(v, out)
  }
}

/**
 * Every `ResTarget.val` under `node` — an unambiguous EXPRESSION position,
 * and the one output claims are made about. SQL's expression grammar is the
 * same wherever it appears, so a kind reachable in a WHERE clause is
 * reachable here too; taking the narrow, obviously-expression position keeps
 * the completeness census from having to exclude statement structure.
 */
function targetListVals(node: unknown, out: Node[]): void {
  if (Array.isArray(node)) {
    for (const n of node) targetListVals(n, out)
    return
  }
  if (!node || typeof node !== 'object') return
  const rt = (node as Record<string, unknown>)['ResTarget'] as { val?: Node } | undefined
  if (rt?.val) out.push(rt.val)
  for (const v of Object.values(node)) targetListVals(v, out)
}

let pg: PGlite
let catalog: SubtreeEvaluationCatalog
const evaluator = createExpressionEvaluator()

const SCHEMA = `
  CREATE TABLE orders (id int NOT NULL, qty int NOT NULL);
  -- User types: an enum and domains fold; the datetime-based domain and the
  -- GUC-reading CHECK are the guards, and the duplicated enum resolves along
  -- the search path.
  CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
  CREATE DOMAIN posint AS int CHECK (VALUE > 0);
  CREATE DOMAIN nested AS posint CHECK (VALUE < 100);
  CREATE DOMAIN dday AS date;
  CREATE DOMAIN gated AS int CHECK (VALUE <= current_setting('app.mx')::int);
  CREATE SCHEMA s2;
  CREATE TYPE color AS ENUM ('red', 'blue');
  CREATE TYPE s2.color AS ENUM ('blue', 'red');
  CREATE DOMAIN ctext AS text COLLATE "C";
  CREATE TABLE coll_probe (a text, b text COLLATE "C", c int, d ctext);
`

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
}, 60_000)

afterAll(async () => {
  if (!pg.closed) await pg.close()
})

async function subtreesOf(
  sql: string,
): Promise<{ stmt: Node; roots: Node[]; map: Map<Node, EvalResult> }> {
  const parsed = await parseSql(sql)
  const stmt = parsed.stmts![0]!.stmt!
  const map = evaluateClosedSubtrees(stmt, catalog, evaluator)
  return { stmt, roots: [...map.keys()], map }
}

async function answers(sql: string) {
  return [...(await subtreesOf(sql)).map.values()]
}

// An answer that knows the value is never NULL and nothing more: a setting
// decides the text.
const nonNull = (type: string) => ({ isNull: false, value: undefined, type })
const bool = (value: boolean) => ({ isNull: false, value, type: 'pg_catalog.bool' })

// ---------------------------------------------------------------------------

describe('allowlist census', () => {
  const rootTags = new Set<string>()
  const insideTags = new Set<string>()
  const corpusTags = new Set<string>()
  const expressionTags = new Set<string>()

  beforeAll(async () => {
    const corpus = [
      ...CLOSED_SEEDS,
      ...GRAMMAR_SAMPLER,
      ...readdirSync(FIXTURES_DIR)
        .filter((f) => f.endsWith('.sql') && f !== 'schema.sql')
        .map((f) => readFileSync(join(FIXTURES_DIR, f), 'utf8')),
    ]
    const statements: Node[] = []
    for (const sql of corpus) {
      let parsed
      try {
        parsed = await parseSql(sql)
      } catch {
        continue // the corpus is for shapes; a non-parsing probe file is fine
      }
      for (const raw of parsed.stmts ?? []) {
        if (!raw.stmt) continue
        collectTags(raw.stmt, corpusTags)
        const vals: Node[] = []
        targetListVals(raw.stmt, vals)
        for (const val of vals) collectTags(val, expressionTags)
        statements.push(raw.stmt)
      }
    }
    // One evaluation over the whole corpus: every statement's roots at once.
    const all = { List: { items: statements } } as unknown as Node
    for (const root of evaluateClosedSubtrees(all, catalog, evaluator).keys()) {
      rootTags.add(Object.keys(root)[0]!)
      collectTags(root, insideTags)
    }
  }, 300_000)

  it('every node kind inside a answered subtree is classified', () => {
    // The soundness direction: closure quantifies over everything the
    // subtree contains, so a kind nobody classified reaching the inside of
    // one means the evaluator answered over a node no one argued about.
    const unclassified = [...insideTags].filter((t) => !CLASSIFICATION[t]).sort()
    expect(
      unclassified,
      `Inside a answered subtree but not classified — argue each kind's ` +
        `closure (or find where the evaluator wrongly admits it):\n  ${unclassified.join(', ')}`,
    ).toEqual([])
  })

  it('every `closed` kind is observed as a answered root', () => {
    // The reachability direction: a gate no corpus statement exercises is
    // an untested claim. CLOSED_SEEDS exists exactly to keep this red bar
    // honest — extend it when classifying a new kind.
    const unreached = Object.entries(CLASSIFICATION)
      .filter(([, c]) => c.category === 'closed')
      .map(([k]) => k)
      .filter((k) => !rootTags.has(k))
      .sort()
    expect(
      unreached,
      `Classified 'closed' but never answered as a root over the corpus — ` +
        `add a seed statement that closes it:\n  ${unreached.join(', ')}`,
    ).toEqual([])
  })

  it('`literal` and `structural` kinds appear inside subtrees, never as roots', () => {
    const misplaced = Object.entries(CLASSIFICATION)
      .filter(([, c]) => c.category !== 'closed')
      .map(([k]) => k)
      .filter((k) => rootTags.has(k) || !insideTags.has(k))
      .sort()
    expect(
      misplaced,
      `Either answered as a root (a bare literal answers nothing) or never ` +
        `observed inside a subtree (an untested entry):\n  ${misplaced.join(', ')}`,
    ).toEqual([])
  })

  it("the design's open kinds stay outside every answered subtree", () => {
    // OPEN_BY_DESIGN entries are the charter's own exclusions; asserting
    // the corpus PRODUCES them keeps each refusal a tested claim rather
    // than a comment.
    const open = Object.keys(OPEN_BY_DESIGN)
    const missing = open.filter((t) => !corpusTags.has(t))
    expect(missing, `Not produced by the corpus at all: ${missing.join(', ')}`).toEqual([])
    const leaked = open.filter((t) => insideTags.has(t))
    expect(
      leaked,
      `Open by design, found inside a answered subtree — the evaluator is ` +
        `admitting names or session state:\n  ${leaked.join(', ')}`,
    ).toEqual([])
  })

  it('every expression kind the corpus writes has been CONSIDERED', () => {
    // The third direction, added 2026-08-24, and the one whose absence let
    // twelve node kinds sit unexamined.
    //
    // The two above are about kinds that DO reach a answered subtree: one
    // catches over-admission (an unclassified kind inside a closed tree), the
    // other catches dead gates (a `closed` kind nothing collects). Neither can
    // see ABSENCE. A kind the evaluator has never met is never inside a
    // answered subtree and is never classified `closed`, so both pass while
    // nothing computes it — which is exactly how `JsonObjectConstructor`
    // and friends stayed invisible while evaluating to a definite value from
    // all-literal arguments.
    //
    // Being listed here is not a promise to fold. It is a promise that
    // somebody looked, and wrote down what they found.
    const unconsidered = [...expressionTags]
      .filter((t) => !CLASSIFICATION[t] && !OPEN_BY_DESIGN[t])
      .sort()
    expect(
      unconsidered,
      `Written in an expression position by the corpus and never considered ` +
        `by the evaluator. Classify each — CLASSIFICATION with a reason, or ` +
        `OPEN_BY_DESIGN with a MEASURED reason (what does PostgreSQL answer ` +
        `for it from all-literal arguments, and why may the engine not use ` +
        `that answer?):\n  ${unconsidered.join(', ')}`,
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------

describe('what the evaluator answers', () => {
  const open = async (sql: string) => (await subtreesOf(sql)).roots.length === 0

  it('answers the canonical folds', async () => {
    expect(await answers('SELECT 5::integer <= 1 AS g')).toEqual([bool(false)])
    expect(await answers("SELECT 'a'::char(4) <> 'a '::char(4) AS g")).toEqual([bool(false)])
    expect(await answers('SELECT NULL::text IS NOT NULL AS g')).toEqual([bool(false)])
  })

  it('volatile and stable calls are open', async () => {
    expect(await open('SELECT random() < 2 AS g')).toBe(true)
    expect(await open("SELECT concat('a', 'b') AS g")).toBe(true) // stable
  })

  it('a literal whose input reads a setting is known only where the spelling decides it', async () => {
    // 'now' reads the clock. A year-first date and a plain interval read no
    // setting to be parsed, so their values are known; only their text
    // renders through DateStyle or IntervalStyle.
    expect(await open("SELECT 'now'::timestamptz AS g")).toBe(true)
    expect(await answers("SELECT interval '1 day' AS g")).toMatchObject([
      { isNull: false, type: 'pg_catalog."interval"' },
    ])
    expect(await answers("SELECT '2020-01-01'::date AS g")).toMatchObject([
      { isNull: false, type: 'pg_catalog.date' },
    ])
    expect(await answers("SELECT '2020-01-01'::date < '2020-06-01'::date AS g")).toEqual([
      bool(true),
    ])
    // The ambiguous form reads DateStyle to decide its VALUE.
    expect(await open("SELECT '1/2/2020'::date < '2020-06-01'::date AS g")).toBe(true)
    // timestamptz is decided ONLY by an explicit numeric offset: the
    // offset-less spelling reads TimeZone.
    expect(
      await answers(
        "SELECT '2020-01-01T12:34:56+00'::timestamptz < '2021-01-01 00:00:00+00'::timestamptz AS g",
      ),
    ).toEqual([bool(true)])
    expect(
      await open(
        "SELECT '2020-01-01 12:34:56'::timestamptz < '2021-01-01 00:00:00+00'::timestamptz AS g",
      ),
    ).toBe(true)
  })

  it('a computed cast argument is decided by its own output, not by being a literal', async () => {
    // to_timestamp(0)::text moves with TimeZone and a date's text with
    // DateStyle, so both are known only never to be NULL.
    expect(await answers('SELECT to_timestamp(0)::text AS g')).toEqual([nonNull('pg_catalog.text')])
    expect(await answers("SELECT ('2020-01-02'::date)::text AS g")).toEqual([
      nonNull('pg_catalog.text'),
    ])
    expect(await answers('SELECT (1 + 1)::bigint AS g')).toEqual([
      { isNull: false, value: 2n, type: 'pg_catalog.int8' },
    ])
    expect(await answers("SELECT ('f'::text)::boolean AS g")).toEqual([bool(false)])
    // The cast node is the MAXIMAL subtree, so the computation inside it is
    // not answered on its own.
    expect(await answers('SELECT (1 + 1)::text AS g')).toEqual([
      { isNull: false, value: '2', type: 'pg_catalog.text' },
    ])
  })

  it('an array answer is the presence of each element', async () => {
    expect(await answers("SELECT '{}'::int4[] AS g")).toEqual([
      { isNull: false, value: [], type: 'array:pg_catalog.int4' },
    ])
    expect(await answers('SELECT ARRAY[1, NULL, 3] AS g')).toEqual([
      { isNull: false, value: [true, null, true], type: 'array:pg_catalog.int4' },
    ])
  })

  it('an unknown literal beside a constructor lands on its type', async () => {
    // The literal coerces through array_in under the constructor's type,
    // which reads no setting for integer elements.
    expect(await answers("SELECT ARRAY[1,2] = '{1,3}' AS g")).toEqual([bool(false)])
    expect(await answers("SELECT 5 = ANY ('{1,3}') AS g")).toEqual([bool(false)])
    expect(await answers('SELECT ARRAY[1,2] = ARRAY[1,3] AS g')).toEqual([bool(false)])
    expect(await answers('SELECT 5 = ANY (ARRAY[1,3]) AS g')).toEqual([bool(false)])
  })

  it('a unary operator over a bare unknown literal is open', async () => {
    // `- 5` is no counterexample: the grammar folds the sign into the
    // literal. `- (1 + 1)` is a real unary A_Expr and folds.
    expect(await open("SELECT - '5' AS g")).toBe(true)
    expect(await answers('SELECT - (1 + 1) AS g')).toEqual([
      { isNull: false, value: -2, type: 'pg_catalog.int4' },
    ])
  })

  it('aggregate, window and VARIADIC shapes are open', async () => {
    expect(await open('SELECT sum(1) AS g')).toBe(true)
    expect(await open('SELECT count(*) AS g')).toBe(true)
    expect(await open('SELECT row_number() OVER () AS g')).toBe(true)
    expect(await open("SELECT length(VARIADIC 'x') AS g").catch(() => true)).toBe(true)
  })

  it('one known operand types the unknown beside it', async () => {
    // '3' assumes integer, and int4pl is the exact match.
    expect(await answers("SELECT 5 + '3' AS g")).toEqual([
      { isNull: false, value: 8, type: 'pg_catalog.int4' },
    ])
  })

  it('a value composed through a datetime is decided where the result reads no setting', async () => {
    expect(await answers('SELECT make_date(2020, 1, 1) AS g')).toMatchObject([
      { isNull: false, type: 'pg_catalog.date' },
    ])
    expect(await answers('SELECT extract(day FROM make_date(2020, 1, 1)) AS g')).toMatchObject([
      { isNull: false, type: 'pg_catalog."numeric"' },
    ])
    expect(await answers('SELECT make_date(2020, 1, 1) = make_date(2020, 1, 1) AS g')).toEqual([
      bool(true),
    ])
  })

  it('names of any kind are open — scope-blindness', async () => {
    expect(await open('SELECT o.id + 0 AS g FROM orders o')).toBe(true)
    expect(await open('SELECT $1::int AS g')).toBe(true)
    expect(await open('SELECT (SELECT o.id) AS g FROM orders o')).toBe(true)
    expect(await open('SELECT current_schema AS g')).toBe(true)
  })

  it('a sublink reading anything beyond its own rows is open', async () => {
    // A column of the outer query, unqualified or under the outer alias, whatever the body's
    // own rows are called.
    expect(await open('SELECT (SELECT qty FROM (VALUES (1)) v(x)) AS g FROM orders o')).toBe(true)
    expect(await open('SELECT (SELECT o.id FROM (VALUES (1)) v(id)) AS g FROM orders o')).toBe(true)
    expect(await open('SELECT 5 IN (SELECT generate_series(1, o.id) FROM orders o) AS g')).toBe(
      true,
    )
    expect(await open('SELECT EXISTS (SELECT 1 FROM orders) AS g')).toBe(true)
    expect(await open('SELECT (SELECT $1::int) AS g')).toBe(true)
  })
})

// ---------------------------------------------------------------------------

describe('evaluation protocol', () => {
  it('answers every closed subtree a statement holds', async () => {
    const { map } = await subtreesOf(
      'SELECT CASE WHEN 2 + 2 = 4 THEN o.id ELSE NULL END AS a,' +
        " CASE WHEN length(trim('  x  ')) = 1 THEN o.id ELSE NULL END AS b FROM orders o",
    )
    expect([...map.values()]).toEqual([
      { isNull: false, value: true, type: 'pg_catalog.bool' },
      { isNull: false, value: true, type: 'pg_catalog.bool' },
    ])
  })

  it("answers are keyed by node identity over the caller's AST", async () => {
    const parsed = await parseSql(
      "SELECT CASE WHEN 1 > 2 THEN NULL ELSE 'val' END AS c FROM orders o",
    )
    const stmt = parsed.stmts![0]!.stmt!
    const caseNode = (
      stmt as never as {
        SelectStmt: { targetList: { ResTarget: { val: Node } }[] }
      }
    ).SelectStmt.targetList[0]!.ResTarget.val
    const map = evaluateClosedSubtrees(stmt, catalog, evaluator)
    // The MAXIMAL subtree is the whole CaseExpr — the very object in the
    // caller's tree, so a consumer holding the node needs no translation.
    expect(map.size).toBe(1)
    expect(map.get(caseNode)).toEqual({ isNull: false, value: 'val', type: 'pg_catalog.text' })
  })

  it('answers maximal subtrees: nothing nested inside another root', async () => {
    const { roots } = await subtreesOf(
      "SELECT CASE WHEN length(trim('  x  ')) = 1" +
        ' THEN CASE WHEN 2 + 2 = 4 THEN o.id ELSE NULL END ELSE NULL END AS c FROM orders o',
    )
    // The two guards are the maximal closed subtrees (the CASEs hold o.id);
    // `2 + 2 = 4` sits INSIDE the second guard's answer, not beside it.
    expect(roots).toHaveLength(2)
    const tags = new Set<string>()
    for (const r of roots) collectTags(r, tags)
    expect(tags.has('ColumnRef')).toBe(false)
  })

  it('a raising subtree contributes nothing; its neighbours still answer', async () => {
    expect(await answers('SELECT 5 / 0 AS boom, 2 + 2 AS ok')).toEqual([
      { isNull: false, value: 4, type: 'pg_catalog.int4' },
    ])
  })

  it('answers what the server computes once its planner has simplified the subtree', async () => {
    // A failure while planning fails the statement wherever planning reaches the subtree, so the
    // subtree has no answer; a part the planner drops is never computed.
    const expressions = [
      '(1 / 0 = 1) OR true',
      'true OR (1 / 0 = 1)',
      '(1 / 0 = 1) AND false',
      'CASE WHEN 1 > 0 THEN 1 ELSE 1 / 0 END',
      'CASE WHEN ROW(1, 2) < ROW(1, 3) THEN 1 ELSE 1 / 0 END',
      'ROW(1, 2) < ROW(1, 3) OR 1 / 0 = 1',
      '(SELECT 1 / 0) = 1 OR true',
      'coalesce(1, 1 / 0)',
      'NULL::int + abs(1 / 0)',
    ]
    for (const expression of expressions) {
      let server: { value: unknown } | { error: string }
      try {
        server = {
          value: (await pg.query<{ g: unknown }>(`SELECT (${expression}) AS g`)).rows[0]!.g,
        }
      } catch (error) {
        server = { error: (error as { code: string }).code }
      }
      const found = (await answers(`SELECT (${expression}) AS g`)).map((answer) => answer.value)
      expect(found, expression).toEqual('error' in server ? [] : [server.value])
    }
  })

  it('answers nothing that turns on a constant the database decides while planning', async () => {
    // The server computes the constant while it plans, even where a closed guard it does not fold
    // or a constant beside it leaves the constant unread; under this database's collation it
    // fails, under another it does not. A guard the planner folds drops it unplanned.
    const cases: [string, unknown[]][] = [
      ["CASE WHEN ROW(1, 2) < ROW(1, 3) THEN 1 ELSE 1 / ('a' < 'B')::int END", []],
      ["(1 / ('a' < 'B')::int = 1) AND false", []],
      ["CASE WHEN 1 > 0 THEN 1 ELSE 1 / ('a' < 'B')::int END", [1]],
    ]
    for (const [expression, expected] of cases) {
      let server: unknown
      try {
        server = (await pg.query<{ g: unknown }>(`SELECT (${expression}) AS g`)).rows[0]!.g
      } catch (error) {
        server = (error as { code: string }).code
      }
      expect(server, expression).toEqual(expected.length ? expected[0] : '22012')
      const found = (await answers(`SELECT (${expression}) AS g`)).map((answer) => answer.value)
      expect(found, expression).toEqual(expected)
    }
  })

  it('no closed subtrees → no answers', async () => {
    const { map } = await subtreesOf('SELECT o.id FROM orders o WHERE o.qty > o.id')
    expect(map.size).toBe(0)
  })

  it('an evaluator that fails outright fails the round', async () => {
    const { stmt } = await subtreesOf('SELECT 2 + 2 AS ok')
    const defect = new Error('evaluator unavailable')
    const broken = {
      evaluateClosed: (): never => {
        throw defect
      },
    }
    expect(() => evaluateClosedSubtrees(stmt, catalog, broken)).toThrow(defect)
  })

  it('computes a closed expression within the call that asks for it', async () => {
    const stmt = (await parseSql('SELECT 2 + 2 AS ok')).stmts![0]!.stmt!
    const answers = createExpressionEvaluator().evaluateClosed(stmt, catalog)
    expect(answers).toBeInstanceOf(Map)
    expect([...answers.values()]).toEqual([{ isNull: false, value: 4, type: 'pg_catalog.int4' }])
  })

  it('a NULL answer is isNull with its resolved type', async () => {
    expect(await answers("SELECT NULLIF('a', 'a') AS g")).toEqual([
      { isNull: true, value: null, type: 'pg_catalog.text' },
    ])
  })

  it('evaluation reaches closed subtrees inside CTE bodies and set operations', async () => {
    expect(
      await answers(
        "WITH flags AS (SELECT CASE WHEN 1 = 1 THEN 'on' ELSE NULL END AS flag)" +
          ' SELECT f.flag FROM flags f',
      ),
    ).toEqual([{ isNull: false, value: 'on', type: 'pg_catalog.text' }])
    expect(
      await answers(
        "SELECT CASE WHEN 1 > 2 THEN NULL ELSE 'val' END AS c UNION ALL SELECT 'other'",
      ),
    ).toEqual([{ isNull: false, value: 'val', type: 'pg_catalog.text' }])
  })

  // --- Sublinks: a body is a query, whatever it holds -------------------------

  it('a set-returning body answers from the rows it is read for, however many it has', async () => {
    // The scan stops where the consumer does, so ten billion rows cost one.
    expect(await answers('SELECT 5 IN (SELECT generate_series(1, 8)) AS g')).toEqual([bool(true)])
    expect(await answers('SELECT 5 IN (SELECT generate_series(1, 2000)) AS g')).toEqual([
      bool(true),
    ])
    expect(await answers('SELECT EXISTS (SELECT generate_series(1, 10000000000)) AS g')).toEqual([
      bool(true),
    ])
    expect(await answers('SELECT 9 IN (SELECT x FROM generate_series(1, 8) AS s(x)) AS g')).toEqual(
      [bool(false)],
    )
  })

  it('a set operation in a sublink body is not evaluated', async () => {
    const { map } = await subtreesOf('SELECT (SELECT 1 UNION ALL SELECT 2) AS a')
    expect(map.size).toBe(0)
  })

  it('every sublink type over rows the text writes out answers as PostgreSQL does', async () => {
    expect(await answers('SELECT (SELECT 7) = 7 AS r')).toEqual([bool(true)])
    expect(await answers('SELECT 5 IN (SELECT 6) AS r')).toEqual([bool(false)])
    expect(await answers('SELECT 5 = ANY (SELECT 6) AS r')).toEqual([bool(false)])
    expect(await answers('SELECT 5 < ALL (SELECT 6) AS r')).toEqual([bool(true)])
    expect(await answers('SELECT EXISTS (SELECT 1) AS r')).toEqual([bool(true)])
    expect(await answers('SELECT 5 IN (VALUES (1), (5)) AS r')).toEqual([bool(true)])
    expect(await answers('SELECT (SELECT x FROM (VALUES (1), (2)) v(x) WHERE x > 1) AS r')).toEqual(
      [{ isNull: false, value: 2, type: 'pg_catalog.int4' }],
    )
  })

  it('rows that tie under ORDER BY yet differ decide nothing that reads their order', async () => {
    // The server's sort may put such rows either way round, so a limit or ARRAY over them has
    // no one answer; rows that tie and are the same, or a consumer that reads no order, do.
    expect(
      await answers('SELECT (SELECT x FROM unnest(ARRAY[2, 1]) x ORDER BY x LIMIT 1) AS g'),
    ).toEqual([{ isNull: false, value: 1, type: 'pg_catalog.int4' }])
    expect(
      await answers(
        'SELECT (SELECT x FROM unnest(ARRAY[1.0, 1.00]) x ORDER BY x LIMIT 1) IS NULL AS g',
      ),
    ).toEqual([])
    expect(
      await answers('SELECT ARRAY(SELECT x % 2 FROM generate_series(1, 4) x ORDER BY 1) AS g'),
    ).toEqual([{ isNull: false, value: [true, true, true, true], type: 'array:pg_catalog.int4' }])
    expect(
      await answers('SELECT ARRAY(SELECT x FROM unnest(ARRAY[1.0, 1.00]) x ORDER BY x) AS g'),
    ).toEqual([])
    // A set-returning output keeps EXISTS from dropping the sort, and it still reads no order.
    expect(
      await answers('SELECT EXISTS (SELECT unnest(ARRAY[1.0, 1.00]) ORDER BY 1) AS g'),
    ).toEqual([bool(true)])
    expect(
      await answers('SELECT 5 IN (SELECT x FROM generate_series(1, 8) x ORDER BY x DESC) AS g'),
    ).toEqual([bool(true)])
  })

  it('rows DISTINCT or UNION make one decide nothing that reads which one is kept', async () => {
    // Which of the equal rows the server keeps is its plan's choice, so a value read from the
    // kept row is open where the rows are distinguishable, and decided where they are the same.
    expect(
      await answers('SELECT (SELECT DISTINCT x FROM unnest(ARRAY[1.0, 1.00]) x) AS g'),
    ).toEqual([])
    expect(
      await answers(
        'SELECT ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[1.0, 2, 1.00]) x ORDER BY x) AS g',
      ),
    ).toEqual([])
    expect(await answers('SELECT 1 IN (SELECT 1 UNION SELECT 1.0) AS g')).toEqual([])
    expect(await answers('SELECT (SELECT DISTINCT x FROM unnest(ARRAY[5, 5, 5]) x) AS g')).toEqual([
      { isNull: false, value: 5, type: 'pg_catalog.int4' },
    ])
    expect(await answers('SELECT 1 IN (SELECT 1 UNION SELECT 1) AS g')).toEqual([bool(true)])
    // EXISTS reads no value, and a set operation keeps the body PostgreSQL would run.
    expect(await answers('SELECT EXISTS (SELECT 1.0 UNION SELECT 1.00) AS g')).toEqual([bool(true)])
  })

  it('rows DISTINCT or UNION leave unsorted decide nothing that reads their order', async () => {
    // Without ORDER BY the plan decides their order, and with it only the order among rows
    // that share the keys written.
    expect(
      await answers('SELECT ARRAY(SELECT DISTINCT x % 2 FROM generate_series(1, 4) x) AS g'),
    ).toEqual([])
    expect(await answers('SELECT 5 IN (SELECT 5 UNION SELECT 6) AS g')).toEqual([])
    expect(await answers('SELECT (SELECT 2 UNION SELECT 1 LIMIT 1) AS g')).toEqual([])
    expect(
      await answers(
        'SELECT ARRAY(SELECT DISTINCT x % 2 FROM generate_series(1, 4) x ORDER BY 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: [true, true], type: 'array:pg_catalog.int4' }])
    expect(await answers('SELECT 2 IN (SELECT 1 UNION SELECT 2 ORDER BY 1) AS g')).toEqual([
      bool(true),
    ])
    // A scalar subquery raises on a second row whatever the order, and one row has no order.
    expect(
      await answers('SELECT (SELECT DISTINCT x % 2 FROM generate_series(2, 8, 2) x) AS g'),
    ).toEqual([{ isNull: false, value: 0, type: 'pg_catalog.int4' }])
    // EXISTS reads no order, even below an offset, which passes on as many rows either way;
    // the equal rows count once.
    expect(
      await answers(
        'SELECT EXISTS (SELECT DISTINCT x % 2 FROM generate_series(1, 4) x OFFSET 1) AS g',
      ),
    ).toEqual([bool(true)])
    expect(
      await answers(
        'SELECT EXISTS (SELECT DISTINCT x % 2 FROM generate_series(1, 4) x OFFSET 2) AS g',
      ),
    ).toEqual([bool(false)])
  })

  it('a deduplication whose plan cost picks is open only where the plans part', async () => {
    // Outputs that read no column of the row are one value across the rows, so the planner may
    // keep the first row by a LIMIT 1 or hash every row; a row after the first that fails is
    // computed by one plan only.
    expect(await answers('SELECT (SELECT DISTINCT 1 FROM generate_series(1, 3) x) AS g')).toEqual([
      { isNull: false, value: 1, type: 'pg_catalog.int4' },
    ])
    expect(
      await answers(
        'SELECT (SELECT DISTINCT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0) AS g',
      ),
    ).toEqual([])
    // A failure before the first row is kept fails under every plan.
    expect(
      await answers(
        'SELECT (SELECT DISTINCT 1 FROM generate_series(0, 1) x WHERE 10 / x > 0) AS g',
      ),
    ).toEqual([])
    // A UNION arm of such outputs may be merged lazily or hashed whole.
    expect(
      await answers(
        'SELECT EXISTS (SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION SELECT 2) AS g',
      ),
    ).toEqual([])
    expect(
      await answers(
        'SELECT EXISTS (SELECT 1 FROM generate_series(1, 3) x WHERE 10 / x > 0 UNION SELECT 2) AS g',
      ),
    ).toEqual([bool(true)])
    // WHERE may equate an output with a constant to the same effect.
    expect(
      await answers('SELECT (SELECT DISTINCT x FROM generate_series(1, 3) x WHERE x = 2) AS g'),
    ).toEqual([{ isNull: false, value: 2, type: 'pg_catalog.int4' }])
    expect(
      await answers(
        'SELECT (SELECT DISTINCT x FROM (VALUES (1, 1), (1, 0)) v(x, y) WHERE 10 / y > 0 AND x = 1) AS g',
      ),
    ).toEqual([])
    // The filter tests the cheaper equality first, so a row it rejects fails under neither plan.
    expect(
      await answers(
        'SELECT (SELECT DISTINCT x FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 AND x = 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: 1, type: 'pg_catalog.int4' }])
  })

  it('a sort key without a column of the row sorts nothing, so a consumer stops early', async () => {
    // The planner drops such a key, and with none left reads the rows lazily, so the division
    // by zero in the second row is never reached.
    expect(
      await answers(
        "SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text LIMIT 1) AS g",
      ),
    ).toEqual([{ isNull: false, value: 10, type: 'pg_catalog.int4' }])
    expect(
      await answers(
        'SELECT 10 <= ANY (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 2 + 3) AS g',
      ),
    ).toEqual([bool(true)])
    // A key that reads the row keeps the sort, which reads every row first.
    expect(
      await answers(
        "SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text, x LIMIT 1) AS g",
      ),
    ).toEqual([])
    // A WHERE that equates no key with a constant leaves the sort.
    expect(
      await answers(
        'SELECT (SELECT x FROM generate_series(1, 4) x WHERE x % 2 = 0 ORDER BY x DESC LIMIT 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: 4, type: 'pg_catalog.int4' }])
  })

  it('a sort key WHERE equates with a constant sorts nothing, so a consumer stops early', async () => {
    // The planner holds such a key constant and drops it; with no key left there is one plan,
    // which reads lazily and never reaches a row past the first that passes.
    for (const where of ['x = 1', 'x IN (1)', 'NOT (x <> 1)', '10 / x > 0 AND x = 1'])
      expect(
        await answers(
          `SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE ${where} ORDER BY x LIMIT 1) AS g`,
        ),
      ).toEqual([{ isNull: false, value: 10, type: 'pg_catalog.int4' }])
    // An uncorrelated subquery is a constant to the planner too.
    expect(
      await answers(
        'SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 AND x = (SELECT 1) ORDER BY x LIMIT 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: 10, type: 'pg_catalog.int4' }])
    expect(
      await answers(
        'SELECT (SELECT 10 / y FROM (VALUES (1, 1), (1, 0)) v(x, y) WHERE x = 1 ORDER BY x LIMIT 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: 10, type: 'pg_catalog.int4' }])
    // A key the equality leaves free keeps the sort, which computes every row's output first.
    expect(
      await answers(
        'SELECT (SELECT 10 / y FROM (VALUES (1, 1), (1, 0)) v(x, y) WHERE x = 1 ORDER BY y LIMIT 1) AS g',
      ),
    ).toEqual([])
    // ARRAY reads every row whichever way the server runs it.
    expect(
      await answers(
        'SELECT ARRAY(SELECT x FROM generate_series(1, 3) x WHERE x = 2 ORDER BY x) AS g',
      ),
    ).toHaveLength(1)
  })

  it('a set-returning output no key names is expanded after the sort, row by row', async () => {
    expect(
      await answers(
        'SELECT (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC LIMIT 1) AS g',
      ),
    ).toEqual([{ isNull: false, value: 1, type: 'pg_catalog.int4' }])
    expect(
      await answers(
        'SELECT 3 <= ANY (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC) AS g',
      ),
    ).toEqual([bool(true)])
  })

  it('a membership test the server may hash is open only where a row after the match fails', async () => {
    // A hashed subplan reads every row before it compares, one that compares row by row stops at
    // the match; which the planner takes depends on its estimate against a memory setting.
    expect(
      await answers('SELECT 5 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x) AS g'),
    ).toEqual([])
    expect(
      await answers('SELECT 5 NOT IN (SELECT 10 / x FROM generate_series(2, 0, -1) x) AS g'),
    ).toEqual([])
    expect(
      await answers('SELECT 5 IN (SELECT 10 / x FROM generate_series(2, 1, -1) x) AS g'),
    ).toEqual([bool(true)])
    // Without a match before it, the failing row is read by both plans.
    expect(
      await answers('SELECT 2 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x) AS g'),
    ).toEqual([])
    expect(
      await answers('SELECT 3 IN (SELECT 10 / x FROM generate_series(2, 1, -1) x) AS g'),
    ).toEqual([bool(false)])
    // ALL is never hashed, nor is an operator the catalog does not mark hashable.
    expect(
      await answers('SELECT 5 <> ALL (SELECT 10 / x FROM generate_series(2, 0, -1) x) AS g'),
    ).toEqual([bool(false)])
    expect(
      await answers('SELECT 2 <= ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x) AS g'),
    ).toEqual([bool(true)])
    expect(
      await answers(
        "SELECT B'0101' = ANY (SELECT (10 / x)::bit(4) FROM generate_series(2, 0, -1) x) AS g",
      ),
    ).toEqual([bool(true)])
    // An array's equality hashes as its element type does, which is not modelled.
    expect(
      await answers(
        'SELECT ARRAY[5] = ANY (SELECT ARRAY[10 / x] FROM generate_series(2, 0, -1) x) AS g',
      ),
    ).toEqual([])
    expect(
      await answers(
        'SELECT ARRAY[5] = ANY (SELECT ARRAY[10 / x] FROM generate_series(2, 1, -1) x) AS g',
      ),
    ).toEqual([bool(true)])
    // Rows that compute nothing per row cannot fail, so the match decides however many follow.
    expect(await answers('SELECT 5 IN (SELECT generate_series(1, 10000000000)) AS g')).toEqual([
      bool(true),
    ])
  })

  it('a sublink that raises contributes nothing', async () => {
    // A second row for a scalar subquery, and an error in the one row there is.
    expect(await answers('SELECT (VALUES (1), (2)) AS r')).toEqual([])
    expect(await answers('SELECT (SELECT 1 / 0) AS r')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Concatenation and range tests over unknown literals, adjudicated against
// PostgreSQL before being written down. The guards are the other direction:
// shapes whose value a setting decides.
// ---------------------------------------------------------------------------

describe('typed operands', () => {
  it('all-unknown || lands on text and folds through textcat', async () => {
    expect(await answers("SELECT 'a' || 'b' AS g")).toEqual([
      { isNull: false, value: 'ab', type: 'pg_catalog.text' },
    ])
  })

  it('composition: a chained || folds whole', async () => {
    expect(await answers("SELECT 'a' || 'b' || 'c' AS g")).toEqual([
      { isNull: false, value: 'abc', type: 'pg_catalog.text' },
    ])
  })

  it('BETWEEN folds through its bound comparisons', async () => {
    expect(await answers('SELECT 5 BETWEEN 1 AND 9 AS g')).toEqual([
      { isNull: false, value: true, type: 'pg_catalog.bool' },
    ])
  })
})

describe('GUARD: values a setting decides', () => {
  it("'a' || 5 stays open: it resolves textanycat, which is STABLE", async () => {
    expect(await answers("SELECT 'a' || 5 AS g")).toEqual([])
  })

  it('case mapping reads the database collation', async () => {
    expect(await answers("SELECT upper('a') || 'b' AS g")).toEqual([])
  })

  it('a timestamptz rendered as text reads TimeZone', async () => {
    expect(await answers("SELECT 'at: ' || to_timestamp(0) AS g")).toEqual([])
  })

  it('text @@ text reads default_text_search_config', async () => {
    expect(await answers("SELECT 'fat cats ate rats' @@ 'fat' AS g")).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// User types: enums and domains bind through the catalog, a bare name looked
// up along the search path exactly as PostgreSQL looks it up. Every value
// below was adjudicated against PostgreSQL.
// ---------------------------------------------------------------------------

describe('user types', () => {
  it("an enum's cast and comparison fold", async () => {
    expect(await answers("SELECT 'sad'::mood < 'happy'::mood AS g")).toEqual([
      { isNull: false, value: true, type: 'pg_catalog.bool' },
    ])
  })

  it("a domain folds on its base; the chain's CHECKs run at the cast", async () => {
    expect(await answers('SELECT 5::posint <= 1 AS g')).toEqual([
      { isNull: false, value: false, type: 'pg_catalog.bool' },
    ])
    expect(await answers('SELECT 5::nested <= 1 AS g')).toEqual([
      { isNull: false, value: false, type: 'pg_catalog.bool' },
    ])
  })

  it('a CHECK-violating cast raises at evaluation and contributes nothing', async () => {
    expect(await answers('SELECT 500::nested <= 1 AS g')).toEqual([])
  })

  it('an array literal of integers folds', async () => {
    expect(await answers("SELECT '{1,3}'::int4[] = ARRAY[1,3] AS g")).toEqual([
      { isNull: false, value: true, type: 'pg_catalog.bool' },
    ])
  })

  it('GUARD: a GUC-reading domain CHECK decides nothing', async () => {
    // gated's CHECK calls current_setting, whose value is the session's.
    expect(await answers('SELECT 5::gated <= 9 AS g')).toEqual([])
  })

  it('a duplicated enum name resolves along the search path', async () => {
    // public.color and s2.color order their labels oppositely; under the
    // catalog's path `color` is public's, as it is for PostgreSQL.
    await pg.exec('SET search_path = public')
    const postgres = (await pg.query<{ g: boolean }>("SELECT 'red'::color < 'blue'::color AS g"))
      .rows[0]!.g
    expect(await answers("SELECT 'red'::color < 'blue'::color AS g")).toEqual([
      { isNull: false, value: postgres, type: 'pg_catalog.bool' },
    ])
  })

  it('the face looks a bare type name up along the path', () => {
    expect(catalog.resolveTypeName('mood')).toEqual(['public', 'mood'])
    expect(catalog.resolveTypeName('posint')).toEqual(['public', 'posint'])
    expect(catalog.resolveTypeName('color')).toEqual(['public', 'color'])
    expect(catalog.resolveTypeName('int4')).toBeNull()
    expect(catalog.resolveTypeName('date')).toBeNull()
  })
})

// ---------------------------------------------------------------------------

describe('catalog face: user names open builtin spellings', () => {
  let shadowPg: PGlite
  let shadowCatalog: SubtreeEvaluationCatalog
  let latePathCatalog: SubtreeEvaluationCatalog

  beforeAll(async () => {
    shadowPg = new PGlite()
    await shadowPg.exec(`
      CREATE FUNCTION length(v int) RETURNS int LANGUAGE sql VOLATILE
        AS 'SELECT 1';
      CREATE DOMAIN int4 AS text;
      CREATE OPERATOR = (LEFTARG = point, RIGHTARG = point,
        FUNCTION = point_eq);
    `)
    const snapshot = await snapshotCatalog(shadowPg)
    shadowCatalog = await buildNullabilityCatalog(snapshot)
    latePathCatalog = await buildNullabilityCatalog(snapshot, {
      searchPath: ['public', 'pg_catalog'],
    })
  }, 60_000)

  afterAll(async () => {
    if (!shadowPg.closed) await shadowPg.close()
  })

  it('a user type name does NOT disqualify the builtin — it answers by PATH', () => {
    // pg_catalog is searched FIRST unless the path names it: with `CREATE
    // DOMAIN int4 AS text` in public and `search_path = public`, PostgreSQL
    // answers `'12'::int4` as INTEGER — measured. The domain only wins the
    // spelling when the path puts pg_catalog after public.
    expect(catalog.resolveTypeName('int4')).toBeNull()
    expect(shadowCatalog.resolveTypeName('int4')).toBeNull()
    expect(latePathCatalog.resolveTypeName('int4')).toEqual(['public', 'int4'])
  })

  it('the interval faces: strategies by consensus, complement by negator, shadowed names refused', () => {
    // The five canonical shapes come straight off pg_amop; `<>` answers
    // through the equality-negator capture; `||` has no btree membership
    // and never will. The shadow catalog carries a user `=` operator, so
    // the collision rule closes both faces for that name there.
    expect(catalog.btreeStrategyOf('<')).toBe(1)
    expect(catalog.btreeStrategyOf('<=')).toBe(2)
    expect(catalog.btreeStrategyOf('=')).toBe(3)
    expect(catalog.btreeStrategyOf('>=')).toBe(4)
    expect(catalog.btreeStrategyOf('>')).toBe(5)
    expect(catalog.btreeStrategyOf('<>')).toBeNull()
    expect(catalog.btreeStrategyOf('||')).toBeNull()
    expect(catalog.isEqualityComplement('<>')).toBe(true)
    expect(catalog.isEqualityComplement('=')).toBe(false)
    expect(shadowCatalog.btreeStrategyOf('=')).toBeNull()
    expect(shadowCatalog.isEqualityComplement('=')).toBe(false)
  })

  it("the collation lattice's capture: identity, explicit, non-collatable", () => {
    // The IDENTITY arm rests on this face: a default-collated column's
    // comparisons run under the session's own collation (all ops), an
    // explicit COLLATE keeps deterministic-equality only, and integers
    // read null — the safe arm only a captured column may claim.
    expect(catalog.resolveColumnCollationIsDefault('public', 'coll_probe', 'a')).toBe(true)
    expect(catalog.resolveColumnCollationIsDefault('public', 'coll_probe', 'b')).toBe(false)
    expect(catalog.resolveColumnCollationIsDefault('public', 'coll_probe', 'c')).toBeNull()
    expect(catalog.resolveColumnCollationIsDefault('public', 'coll_probe', 'ghost')).toBe(false)
    // A DOMAIN's collation flows into pg_attribute (measured: the ctext
    // column reads the domain's "C", not the default), so domain-collated
    // columns take the explicit arm with no special case in the capture.
    expect(catalog.resolveColumnCollationIsDefault('public', 'coll_probe', 'd')).toBe(false)
    expect(catalog.resolveColumnCollationDeterministic('public', 'coll_probe', 'd')).toBe(true)
  })
})
