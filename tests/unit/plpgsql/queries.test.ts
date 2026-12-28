import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferNullability, inferPresenceGroups } from '../../../src/query/nullability-walk.js'

const SCHEMA = `
  CREATE TABLE t (id int PRIMARY KEY, n int, s text NOT NULL);
  INSERT INTO t VALUES (1, NULL, 'a'), (2, 2, 'b');
  CREATE FUNCTION zero(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN coalesce(p, 0); END';
  CREATE FUNCTION same(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN p; END';
  CREATE FUNCTION strictly(p int) RETURNS int LANGUAGE plpgsql STRICT AS 'BEGIN RETURN 1; END';
  CREATE FUNCTION maybe(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN IF p > 1 THEN RETURN NULL; END IF; RETURN 1; END';
  CREATE FUNCTION second(a int, b int DEFAULT 5) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN b; END';
  CREATE FUNCTION out_first(OUT x int, p int, q int) LANGUAGE plpgsql AS 'BEGIN x := q; END';
  CREATE FUNCTION many(p int) RETURNS SETOF int LANGUAGE plpgsql AS 'BEGIN FOR i IN 1..p LOOP RETURN NEXT i; END LOOP; END';
  CREATE FUNCTION report(p int) RETURNS TABLE (a int, b int, c text) LANGUAGE plpgsql AS
    'BEGIN RETURN QUERY SELECT x.id, y.id, y.s FROM t x LEFT JOIN t y ON y.id = x.n; END';
  CREATE FUNCTION placed(p int, OUT status text, OUT err text) LANGUAGE plpgsql AS
    $$BEGIN IF p > 1 THEN status := 'failed'; err := 'x'; ELSE status := 'ok'; END IF; END$$;
  CREATE FUNCTION whole(p int) RETURNS t LANGUAGE plpgsql AS
    'DECLARE r t; BEGIN SELECT * INTO STRICT r FROM t WHERE id = 1; RETURN r; END';
  CREATE FUNCTION no_row(p int) RETURNS t LANGUAGE plpgsql AS
    'DECLARE r t; BEGIN SELECT * INTO r FROM t WHERE id = p; RETURN r; END';
  CREATE FUNCTION null_row(p int) RETURNS t LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
  CREATE FUNCTION strict_row(p int) RETURNS t LANGUAGE plpgsql STRICT AS
    'DECLARE r t; BEGIN SELECT * INTO STRICT r FROM t WHERE id = 1; RETURN r; END';
  CREATE FUNCTION either(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN 1; END';
  CREATE FUNCTION either(p text) RETURNS int LANGUAGE sql AS 'SELECT 2';
  CREATE FUNCTION strict_either(p int) RETURNS int LANGUAGE plpgsql STRICT AS 'BEGIN RETURN 1; END';
  CREATE FUNCTION strict_either(p text) RETURNS int LANGUAGE sql STRICT AS 'SELECT 2';
  CREATE FUNCTION wide(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN 1; END';
  CREATE FUNCTION wide(p text) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
  CREATE FUNCTION by_sql(p int) RETURNS int LANGUAGE sql AS 'SELECT zero(p)';
  CREATE VIEW seen AS SELECT zero(n) AS z, same(n) AS m FROM t;`

const CASES: readonly (readonly [what: string, sql: string, notNull: readonly boolean[]])[] = [
  [
    'a call for a column that can be NULL',
    'SELECT zero(n), same(n), same(id) FROM t',
    [true, false, true],
  ],
  ['a STRICT function', 'SELECT strictly(n), strictly(id) FROM t', [false, true]],
  ['a function that can return NULL', 'SELECT maybe(id) FROM t', [false]],
  ['a default', 'SELECT second(n), second(n, n) FROM t', [true, false]],
  [
    'named arguments',
    'SELECT second(b => id, a => n), second(b => n, a => id) FROM t',
    [true, false],
  ],
  [
    'an OUT column before the arguments',
    'SELECT out_first(n, id), out_first(id, n) FROM t',
    [true, false],
  ],
  [
    'an OUT column in FROM',
    'SELECT f.x, g.x FROM t, out_first(t.n, t.id) f, out_first(t.id, t.n) g',
    [true, false],
  ],
  ['a set in FROM', 'SELECT m FROM many(2) AS m', [true]],
  ['a set among the expressions', 'SELECT many(id) FROM t', [true]],
  ['a set without a row in a subquery', 'SELECT (SELECT many(0)) FROM t', [false]],
  ['a set padded beside a longer one', 'SELECT many(1), many(2)', [false, false]],
  [
    'overloads in two languages, whichever runs',
    'SELECT either(NULL), strict_either(NULL), f.v FROM either(NULL) AS f (v)',
    [true, false, true],
  ],
  ['a table function', 'SELECT * FROM report(1)', [true, false, false]],
  [
    'a table function on the side of an outer join',
    'SELECT r.a FROM t LEFT JOIN report(1) r ON r.b = 7',
    [false],
  ],
  ['OUT columns', 'SELECT status, err FROM placed(1)', [true, false]],
  ['a call expanded', 'SELECT (placed(1)).*', [true, false]],
  ['a row expanded', 'SELECT (whole(1)).*', [true, false, true]],
  ['a row of no row expanded', 'SELECT (no_row(9)).*', [false, false, false]],
  ['a NULL expanded', 'SELECT (null_row(1)).*', [false, false, false]],
  ['a NULL in FROM', 'SELECT * FROM null_row(1)', [false, false, false]],
  [
    'a STRICT row expanded',
    'SELECT (strict_row(n)).*, (strict_row(id)).* FROM t',
    [false, false, false, true, false, true],
  ],
  [
    'a STRICT row in FROM',
    'SELECT f.id, g.id FROM t, strict_row(t.n) f, strict_row(t.id) g',
    [false, true],
  ],
  ['a row in FROM', 'SELECT id, n, s FROM whole(1)', [true, false, true]],
  ['a row as one value', 'SELECT placed(1)', [true]],
  ['a NULL as one value', 'SELECT null_row(1)', [false]],
  ['an overloaded name', "SELECT wide('x'::text) FROM t", [false]],
  ['a view', 'SELECT z, m FROM seen', [true, false]],
  ['a SQL function that calls it', 'SELECT by_sql(n) FROM t', [true]],
]

const statement = async (sql: string) => (await parseSql(sql)).stmts![0]!.stmt!

describe('queries that call PL/pgSQL functions', () => {
  let pg: PGlite
  let catalog: Awaited<ReturnType<typeof buildNullabilityCatalog>>

  beforeAll(async () => {
    pg = new PGlite()
    await pg.exec(SCHEMA)
    catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
  })
  afterAll(() => pg.close())

  it.each(CASES)('%s: %s', async (_what, sql, notNull) => {
    const outputs = await inferNullability(await statement(sql), catalog)
    expect(outputs.map((output) => output.notNull)).toEqual(notNull)
    const { rows } = await pg.query<unknown[]>(sql, [], { rowMode: 'array' })
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows)
      notNull.forEach((claimed, index) => {
        if (claimed) expect(row[index]).not.toBeNull()
      })
  })

  it('columns that a body returns NULL together are a group', async () => {
    const grouped = await statement('SELECT c, a, b FROM report(1)')
    expect(inferPresenceGroups(grouped, catalog)).toEqual([
      { columns: [0, 2], discriminants: [0, 2] },
    ])
  })
})
