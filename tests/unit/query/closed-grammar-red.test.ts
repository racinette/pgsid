import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferNullability, type EvalWarning } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog, SubtreeEvaluationCatalog } from '../../../src/query/types.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'

const expressionEvaluator = createExpressionEvaluator()

// ---------------------------------------------------------------------------
// The RED SUITE for the CLOSED GRAMMAR's missing node kinds.
//
// Expression kinds a closed tree may hold. Many are genuinely open — a
// relation is context, an aggregate needs rows, `xml_in` is stable — and the
// ones below are closed all the way down: a subscript over a closed argument
// is a fact of the argument, so `(array_remove(ARRAY['a','b'], 'a'))[1]` has
// a value as surely as `arr[i]` over a column has none.
//
// Every target is adjudicated by running the query and reading the rows back.
// ---------------------------------------------------------------------------

const DDL = `
  CREATE TABLE rows_t (id integer PRIMARY KEY, v text);
  -- A named-argument call needs a function with named parameters.
  CREATE FUNCTION two(a text, b text) RETURNS text
    LANGUAGE sql IMMUTABLE AS $$ SELECT a || '/' || b $$;
`

let pg: PGlite
let catalog: NullabilityCatalog
const evalWarnings: EvalWarning[] = []

type Claim = 'notNull' | 'alwaysNull' | 'nullable'

async function claim(sql: string): Promise<Claim> {
  const stmt = (await parseSql(sql)).stmts![0]!.stmt!
  const cols = await inferNullability(stmt, catalog, {
    evaluate: expressionEvaluator,
    evalWarnings,
  })
  const c = cols[0]!
  return c.notNull ? 'notNull' : c.alwaysNull ? 'alwaysNull' : 'nullable'
}

async function witness(sql: string): Promise<{ rows: number; anyNull: boolean }> {
  const r = await pg.query<Record<string, unknown>>(sql)
  return { rows: r.rows.length, anyNull: r.rows.some((x) => Object.values(x)[0] === null) }
}

/** Whether the evaluator answers the first target-list expression whole. */
async function closesWhole(expr: string): Promise<boolean> {
  const stmt = (await parseSql(`SELECT ${expr} AS v`)).stmts![0]!.stmt!
  const face = catalog as NullabilityCatalog & SubtreeEvaluationCatalog
  const answers = await expressionEvaluator.evaluateClosed(stmt, face)
  if (answers.size !== 1) return false
  const val = (
    (stmt as Record<string, unknown>)['SelectStmt'] as {
      targetList?: { ResTarget?: { val?: unknown } }[]
    }
  ).targetList?.[0]?.ResTarget?.val
  return answers.has(val as never)
}

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(DDL)
  await pg.exec(`INSERT INTO rows_t VALUES (1, 'a'), (2, NULL), (3, 'c')`)
  catalog = await buildNullabilityCatalog(await snapshotCatalog(pg), { searchPath: ['public'] })
}, 120_000)

afterAll(async () => {
  if (pg && !pg.closed) await pg.close()
})

describe('A_Indirection — a subscript over a CLOSED argument', () => {
  it('the handlers it runs are immutable, which is what makes it closable', async () => {
    // Subscripting dispatches a TYPE's own routine, not an I/O function.
    const r = await pg.query<{ t: string; h: string; v: string }>(`
      SELECT t.typname AS t, coalesce(p.proname, '-') AS h, coalesce(p.provolatile, '-') AS v
        FROM pg_type t LEFT JOIN pg_proc p ON p.oid = t.typsubscript
       WHERE t.typname IN ('_text', 'jsonb', 'json') ORDER BY 1`)
    expect(r.rows).toEqual([
      { t: '_text', h: 'array_subscript_handler', v: 'i' },
      { t: 'json', h: '-', v: '-' },
      { t: 'jsonb', h: 'jsonb_subscript_handler', v: 'i' },
    ])
  })

  it('the row the register carried — a subscript over a polymorphic call', async () => {
    const sql = "SELECT (array_remove(ARRAY['a','b'], 'a'))[1] AS v FROM rows_t"
    expect((await witness(sql)).anyNull).toBe(false)
    expect(await claim(sql)).toBe('notNull')
  })

  it('an out-of-range element is NULL on every row', async () => {
    const sql = "SELECT (array_remove(ARRAY['a','b'], 'a'))[5] AS v FROM rows_t"
    expect((await witness(sql)).anyNull).toBe(true)
    expect(await claim(sql)).toBe('alwaysNull')
  })

  it('a SLICE keeps the array type and clamps rather than NULLing', async () => {
    const sql = "SELECT (array_remove(ARRAY['a','b'], 'z'))[1:1] AS v FROM rows_t"
    expect((await witness(sql)).anyNull).toBe(false)
    expect(await claim(sql)).toBe('notNull')
    expect(await closesWhole("(array_remove(ARRAY['a','b'], 'z'))[1:1]")).toBe(true)
  })

  it('a jsonb key subscript, both directions', async () => {
    const present = `SELECT ('{"a":1}'::jsonb)['a'] AS v FROM rows_t`
    expect((await witness(present)).anyNull).toBe(false)
    expect(await claim(present)).toBe('notNull')
    const absent = `SELECT ('{"a":1}'::jsonb)['zz'] AS v FROM rows_t`
    expect((await witness(absent)).anyNull).toBe(true)
    expect(await claim(absent)).toBe('alwaysNull')
  })

  it('a dead disjunct behind one', async () => {
    const sql =
      "SELECT v FROM rows_t WHERE (array_remove(ARRAY['a','b'], 'z'))[1] = 'q' OR v IS NOT NULL"
    const w = await witness(sql)
    expect(w.rows).toBeGreaterThan(0)
    expect(w.anyNull).toBe(false)
    expect(await claim(sql)).toBe('notNull')
  })

  it('the ARGUMENT KIND does not matter: nothing is rendered back to SQL', async () => {
    // Every argument a subscript can take is evaluated as a tree, so an
    // ARRAY constructor, a CASE or a COALESCE beneath it folds like a call.
    for (const expr of [
      "(array_remove(ARRAY['a','b'], 'a'))[1]",
      `('{"a":1}'::jsonb)['a']`,
      "(ARRAY['a','b'])[1]",
      "(CASE WHEN true THEN ARRAY['a'] ELSE ARRAY['b'] END)[1]",
      "(COALESCE(ARRAY['a'], ARRAY['b']))[1]",
    ])
      expect(await closesWhole(expr), expr).toBe(true)
  })

  it('a FIELD step over a row constructor folds', async () => {
    // PostgreSQL answers 1: the field of a constructed row is the value
    // written in its position.
    expect((await witness("SELECT (ROW(1,'x')).f1 AS v FROM rows_t")).anyNull).toBe(false)
    expect(await closesWhole("(ROW(1,'x')).f1")).toBe(true)
  })

  it('a jsonb SLICE is refused, and PostgreSQL raises on it', async () => {
    await expect(pg.query(`SELECT ('{"a":1}'::jsonb)['a':'b']`)).rejects.toThrow(
      /does not support slices/,
    )
    expect(await closesWhole(`('{"a":1}'::jsonb)['a':'b']`)).toBe(false)
  })

  it('an OPEN argument stays open — the reason the old entry gave', async () => {
    // The exclusion said "structural facts over open trees are refused", and
    // for an open tree it is still exactly right.
    expect(await closesWhole('(ARRAY[v, v])[1]')).toBe(false)
    expect(await claim('SELECT (ARRAY[v, v])[1] AS x FROM rows_t')).toBe('nullable')
  })
})

describe('CollateClause — a collation names no session state', () => {
  it('a dead disjunct behind an explicit collation', async () => {
    const sql = `SELECT v FROM rows_t WHERE ('a' COLLATE "C") > 'b' OR v IS NOT NULL`
    const w = await witness(sql)
    expect(w.rows).toBeGreaterThan(0)
    expect(w.anyNull).toBe(false)
    expect(await claim(sql)).toBe('notNull')
  })

  it("it threads its argument's type unchanged", async () => {
    expect(await closesWhole(`('a' COLLATE "C") || 'b'`)).toBe(true)
  })
})

describe('JsonIsPredicate — closed, and not computed', () => {
  it('PostgreSQL answers it, and the evaluator does not lower it', async () => {
    // `IS JSON` is a strict boolean over `json_in`/`jsonb_in`, both immutable,
    // so its value is a fact of its argument. The evaluator has no lowering
    // for the node, so it answers nothing and the claim stays unmade.
    const r = await pg.query<{ v: boolean }>(`SELECT 'nope' IS JSON AS v`)
    expect(r.rows[0]!.v).toBe(false)
    expect(await closesWhole(`'nope' IS JSON`)).toBe(false)
    expect(await claim("SELECT v FROM rows_t WHERE ('nope' IS JSON) OR v IS NOT NULL")).toBe(
      'nullable',
    )
  })
})

describe('the kinds that stay open, each for a MEASURED reason', () => {
  it('xml: constructors fold, though `xml_in` is STABLE', async () => {
    // `xml_in` reads xmloption, but a constructor builds its value without
    // parsing input text, so the value reads no setting.
    const r = await pg.query<{ i: string; o: string }>(`
      SELECT pi.provolatile AS i, po.provolatile AS o
        FROM pg_type t JOIN pg_proc pi ON pi.oid = t.typinput
        JOIN pg_proc po ON po.oid = t.typoutput
       WHERE t.typname = 'xml'`)
    expect(r.rows[0]).toEqual({ i: 's', o: 'i' })
    expect(await closesWhole("xmlelement(name foo, 'bar')")).toBe(true)
    expect(await closesWhole('xmlserialize(content xmlelement(name foo) AS text)')).toBe(true)
  })

  it('NamedArgExpr: the AST carries the WRITTEN order and `argnumber` is unresolved', async () => {
    // The survivor consensus matches parameters POSITIONALLY, so admitting a
    // named call would type operand i against parameter i when PostgreSQL
    // will not. Measured: the two spellings below give the same VALUE and
    // opposite AST orders.
    const written = await pg.query<{ v: string }>(`SELECT two(b => 'B', a => 'A') AS v`)
    const positional = await pg.query<{ v: string }>(`SELECT two('A', 'B') AS v`)
    expect(written.rows[0]!.v).toBe('A/B')
    expect(positional.rows[0]!.v).toBe('A/B')
    const ast = JSON.stringify((await parseSql(`SELECT two(b => 'B', a => 'A')`)).stmts![0]!.stmt!)
    expect(ast).toContain(`"name":"b","argnumber":-1`)
    expect(ast.indexOf(`"name":"b"`)).toBeLessThan(ast.indexOf(`"name":"a"`))
    expect(await closesWhole(`two(b => 'B', a => 'A')`)).toBe(false)
  })

  it('the JSON constructors and JSON_VALUE are DEFERRED, not refused', async () => {
    // Each answers a definite value from all-literal arguments (below), and
    // each needs the same RETURNING/FORMAT sub-grammar — one coherent piece
    // of work rather than six, recorded in the register rather than dressed
    // up as a design refusal here.
    for (const [expr, expected] of [
      [`JSON_OBJECT('b': 2, 'a': 1)`, { b: 2, a: 1 }],
      [`JSON_ARRAY(1, 'x')`, [1, 'x']],
      [`JSON_SCALAR(1)`, 1],
      [`JSON('{"a":1}')`, { a: 1 }],
      [`JSON_SERIALIZE('{"a":1}'::json)`, `{"a":1}`],
      [`JSON_VALUE('{"a":1}'::jsonb, '$.a')`, '1'],
    ] as const) {
      const r = await pg.query<Record<string, unknown>>(`SELECT ${expr} AS v`)
      expect(Object.values(r.rows[0]!)[0], expr).toEqual(expected)
      expect(await closesWhole(expr), expr).toBe(false)
    }
  })
})

describe('the closed grammar — the probe budget', () => {
  it('no evaluation failed', () => {
    expect(evalWarnings).toEqual([])
  })
})
