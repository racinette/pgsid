import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import type { FunctionInfo } from '../../../src/catalog/types.js'
import type { FunctionConclusions } from '../../../src/plpgsql/index.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { combinations, inputs, nothingObserved, observe } from './observed-rows.js'

const SCHEMA = `
  CREATE DOMAIN filled AS text NOT NULL;
  CREATE TYPE pair AS (a integer, b text);
  CREATE TABLE t (id integer PRIMARY KEY, s text NOT NULL, n integer);
  CREATE TABLE q (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v text UNIQUE);
  CREATE TABLE skipped (id integer GENERATED ALWAYS AS IDENTITY, v text);
  CREATE FUNCTION skips() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
  CREATE TRIGGER skips BEFORE INSERT ON skipped FOR EACH ROW EXECUTE FUNCTION skips();
  CREATE TABLE hidden (s text NOT NULL);
  CREATE TABLE holds (id int, f filled);
  INSERT INTO holds SELECT 1, h.f FROM (VALUES (1)) AS v (i) LEFT JOIN holds h ON h.id = v.i;
  CREATE FUNCTION leaves_out(OUT o filled) LANGUAGE plpgsql AS 'BEGIN END';
  CREATE FUNCTION none_of() RETURNS filled LANGUAGE sql AS 'SELECT f FROM holds WHERE false';
  CREATE TYPE held AS (f filled, n int);
  CREATE FUNCTION fills(p text) RETURNS filled LANGUAGE plpgsql AS 'BEGIN RETURN p; END';
  CREATE FUNCTION no_rows() RETURNS SETOF int LANGUAGE plpgsql AS 'BEGIN IF false THEN RETURN NEXT 1; END IF; END';
  CREATE SCHEMA other;
  CREATE TABLE other.t (id integer, s text, n integer);
  CREATE PROCEDURE gives(INOUT x integer) LANGUAGE plpgsql AS 'BEGIN x := NULL; END';
  INSERT INTO t VALUES (1, 'one', NULL), (2, 'two', 2);
  INSERT INTO other.t VALUES (1, NULL, NULL);`

type Entry = readonly [
  what: string,
  signature: string,
  body: string,
  conditions: readonly string[] | null,
]

const PRESENT = ['VALUE IS NOT NULL']

const CASES: Record<string, readonly Entry[]> = {
  'variables and declarations': [
    ['starts NULL', '() RETURNS int', 'DECLARE v int; BEGIN RETURN v; END', ['VALUE IS NULL']],
    [
      'starts with its default',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN RETURN v; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'takes a default of an argument',
      '(p int) RETURNS int',
      'DECLARE v int DEFAULT p; BEGIN RETURN v; END',
      ['(VALUE IS NULL) = (p IS NULL)'],
    ],
    [
      'NOT NULL holds after an assignment',
      '(p int) RETURNS int',
      'DECLARE v int NOT NULL := 0; BEGIN v := p; RETURN v; END',
      PRESENT,
    ],
    [
      'CONSTANT',
      '() RETURNS text',
      "DECLARE v CONSTANT text := 'x'; BEGIN RETURN v; END",
      [...PRESENT, "VALUE = 'x'"],
    ],
    [
      'a NOT NULL domain',
      '(p text) RETURNS text',
      "DECLARE v filled := 'x'; BEGIN v := p; RETURN v; END",
      PRESENT,
    ],
    ['%TYPE', '() RETURNS text', 'DECLARE v t.s%TYPE; BEGIN RETURN v; END', ['VALUE IS NULL']],
    [
      'a value cut to the type',
      '() RETURNS text',
      "DECLARE v varchar(2) := 'x'; BEGIN v := 'abc'::varchar(2); RETURN v; END",
      PRESENT,
    ],
    [
      'an inner block hides a name',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN DECLARE v int; BEGIN v := NULL; END; RETURN v; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'the outer one by its label',
      '() RETURNS int',
      '<<o>> DECLARE v int := 1; BEGIN DECLARE v int; BEGIN o.v := NULL; END; RETURN v; END',
      ['VALUE IS NULL'],
    ],
    [
      'ALIAS',
      '(int) RETURNS int',
      'DECLARE a ALIAS FOR $1; BEGIN RETURN a; END',
      ['(VALUE IS NULL) = ($1 IS NULL)'],
    ],
    [
      'an argument assigned',
      '(p int) RETURNS int',
      'BEGIN p := 1; RETURN p; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'a STRICT function',
      '(p int) RETURNS int',
      'BEGIN RETURN p; END',
      ['(VALUE IS NULL) = (p IS NULL)'],
    ],
  ],
  conditions: [
    [
      'IF narrows',
      '(p int) RETURNS int',
      'BEGIN IF p IS NULL THEN RETURN 0; END IF; RETURN p; END',
      PRESENT,
    ],
    [
      'a comparison narrows',
      '(p int) RETURNS int',
      'BEGIN IF p > 1 THEN RETURN p; END IF; RETURN 0; END',
      PRESENT,
    ],
    [
      'a comparison that is NULL is not taken',
      '(p int) RETURNS int',
      'BEGIN IF p > 1 THEN RETURN 0; END IF; RETURN p; END',
      ['(VALUE IS NULL) = (p IS NULL)'],
    ],
    [
      'CASE without ELSE raises',
      '(p int) RETURNS int',
      'BEGIN CASE p WHEN 1 THEN RETURN p; WHEN 2 THEN RETURN p; END CASE; END',
      [...PRESENT, 'VALUE IN (1, 2)'],
    ],
    [
      'searched CASE',
      '(p int) RETURNS int',
      'BEGIN CASE WHEN p IS NOT NULL THEN RETURN p; ELSE RETURN 0; END CASE; END',
      PRESENT,
    ],
    [
      'ASSERT proves nothing',
      '(p int) RETURNS int',
      'BEGIN ASSERT p IS NOT NULL; RETURN p; END',
      ['(VALUE IS NULL) = (p IS NULL)'],
    ],
    [
      'RAISE EXCEPTION ends the path',
      '(p int) RETURNS int',
      "BEGIN IF p IS NULL THEN RAISE EXCEPTION 'x'; END IF; RETURN p; END",
      PRESENT,
    ],
    [
      'RAISE NOTICE does not',
      '(p int) RETURNS int',
      "BEGIN IF p IS NULL THEN RAISE NOTICE 'x'; END IF; RETURN p; END",
      ['(VALUE IS NULL) = (p IS NULL)'],
    ],
    [
      'the end without RETURN raises',
      '(p int) RETURNS int',
      'BEGIN IF p IS NOT NULL THEN RETURN p; END IF; END',
      PRESENT,
    ],
  ],
  'names of both a variable and a column': [
    [
      'refused without a directive',
      '(s text) RETURNS text',
      'DECLARE r text; BEGIN SELECT s INTO STRICT r FROM t WHERE id = 1; RETURN r; END',
      [],
    ],
    [
      'the column by the directive',
      '(s text) RETURNS text',
      '#variable_conflict use_column\nDECLARE r text; BEGIN SELECT s INTO STRICT r FROM t WHERE id = 1; RETURN r; END',
      PRESENT,
    ],
    [
      'the variable by the directive',
      '(s text) RETURNS text',
      '#variable_conflict use_variable\nDECLARE r text; BEGIN SELECT s INTO STRICT r FROM t WHERE id = 1; RETURN r; END',
      ['(VALUE IS NULL) = (s IS NULL)'],
    ],
  ],
  'queries into variables': [
    [
      'no row is NULL',
      '() RETURNS text',
      'DECLARE v text; BEGIN SELECT s INTO v FROM t WHERE id = 9; RETURN v; END',
      [],
    ],
    [
      'STRICT has a row',
      '(p int) RETURNS text',
      'DECLARE v text; BEGIN SELECT s INTO STRICT v FROM t WHERE id = p; RETURN v; END',
      PRESENT,
    ],
    [
      'FOUND',
      '(p int) RETURNS text',
      "DECLARE v text; BEGIN SELECT s INTO v FROM t WHERE id = p; IF NOT FOUND THEN RETURN 'none'; END IF; RETURN v; END",
      PRESENT,
    ],
    [
      'an aggregate has a row',
      '() RETURNS bigint',
      'DECLARE v bigint; BEGIN SELECT count(*) INTO v FROM t; RETURN v; END',
      PRESENT,
    ],
    [
      'fewer columns than targets',
      '() RETURNS int',
      'DECLARE a int; b int := 1; BEGIN SELECT 1 INTO a, b; RETURN b; END',
      ['VALUE IS NULL'],
    ],
    [
      'GET DIAGNOSTICS',
      '() RETURNS int',
      'DECLARE v int; BEGIN DELETE FROM q; GET DIAGNOSTICS v = ROW_COUNT; RETURN v; END',
      PRESENT,
    ],
    [
      'INSERT RETURNING',
      '(p text) RETURNS int',
      'DECLARE v int; BEGIN INSERT INTO q (v) VALUES (p) RETURNING id INTO v; RETURN v; END',
      PRESENT,
    ],
    [
      'INSERT ON CONFLICT DO NOTHING',
      '(p text) RETURNS int',
      'DECLARE r int; BEGIN INSERT INTO q (v) VALUES (p) ON CONFLICT DO NOTHING RETURNING id INTO r; RETURN r; END',
      [],
    ],
    [
      'INSERT that a trigger may skip',
      '(p text) RETURNS int',
      'DECLARE r int; BEGIN INSERT INTO skipped (v) VALUES (p) RETURNING id INTO r; RETURN r; END',
      [],
    ],
    [
      'UPDATE RETURNING',
      '(p int) RETURNS text',
      'DECLARE r text; BEGIN UPDATE t SET n = 1 WHERE id = p RETURNING s INTO r; RETURN r; END',
      [],
    ],
    [
      'EXECUTE INTO',
      '() RETURNS int',
      "DECLARE v int := 1; BEGIN EXECUTE 'SELECT NULL::int' INTO v; RETURN v; END",
      [],
    ],
    [
      'EXECUTE leaves the rest',
      '() RETURNS int',
      "DECLARE v int := 1; BEGIN EXECUTE 'SELECT 1'; RETURN v; END",
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'CALL with INOUT',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN CALL gives(v); RETURN v; END',
      [],
    ],
    [
      'FETCH',
      '() RETURNS int',
      'DECLARE c CURSOR FOR SELECT id FROM t; v int := 1; BEGIN OPEN c; FETCH c INTO v; RETURN v; END',
      [],
    ],
  ],
  'records and rows': [
    [
      'a field of a row',
      '(p int) RETURNS text',
      "DECLARE r t; BEGIN SELECT * INTO r FROM t WHERE id = p; IF FOUND THEN RETURN r.s; END IF; RETURN 'none'; END",
      PRESENT,
    ],
    [
      'a field of no row',
      '(p int) RETURNS text',
      'DECLARE r t; BEGIN SELECT * INTO r FROM t WHERE id = p; RETURN r.s; END',
      [],
    ],
    [
      'a record keeps its columns',
      '() RETURNS int',
      'DECLARE r record; BEGIN SELECT 1 AS a, NULL::int AS b INTO r; RETURN r.a; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'a field assigned',
      '(p int) RETURNS text',
      "DECLARE r t; BEGIN r.s := 'x'; RETURN r.s; END",
      [...PRESENT, "VALUE = 'x'"],
    ],
    [
      'the row itself',
      '() RETURNS pair',
      "BEGIN RETURN ROW(1, 'x')::pair; END",
      ['a IS NOT NULL', 'a = 1', 'b IS NOT NULL', "b = 'x'"],
    ],
  ],
  'values that PostgreSQL does not check': [
    [
      'a stored column of a NOT NULL domain',
      '() RETURNS text',
      'BEGIN RETURN (SELECT f FROM holds); END',
      [],
    ],
    [
      'a column cast to its own domain',
      '() RETURNS text',
      'DECLARE v text; BEGIN SELECT h.f::filled INTO v FROM t LEFT JOIN holds h ON false; RETURN v; END',
      ['VALUE IS NULL'],
    ],
    [
      'an output column of a NOT NULL domain',
      '() RETURNS text',
      'BEGIN RETURN upper(leaves_out()); END',
      [],
    ],
    [
      'a function that returns a NOT NULL domain',
      '() RETURNS text',
      'BEGIN RETURN none_of(); END',
      [],
    ],
    ['one never assigned', '(OUT x filled)', 'BEGIN END', ['x IS NULL']],
    [
      'one never assigned, cast to its own domain',
      '(OUT x filled, OUT y text)',
      'BEGIN y := x::filled; END',
      ['x IS NULL'],
    ],
    [
      'a record of no row, into fields of a NOT NULL domain',
      '() RETURNS held',
      "DECLARE v held; BEGIN SELECT 'a'::text, 1 INTO v WHERE false; RETURN v; END",
      ['f IS NULL', 'n IS NULL'],
    ],
    [
      'a condition of an empty set',
      '() RETURNS int',
      'BEGIN IF generate_series(1, 0) IS NOT NULL THEN RETURN 1; END IF; RETURN NULL; END',
      ['VALUE = 1'],
    ],
    [
      'a condition of a function that returns an empty set',
      '() RETURNS int',
      'BEGIN IF no_rows() IS NOT NULL THEN RETURN 1; END IF; RETURN NULL; END',
      ['VALUE = 1'],
    ],
    ['a function that returns an empty set', '() RETURNS int', 'BEGIN RETURN no_rows(); END', []],
    [
      'one that is assigned',
      '() RETURNS filled',
      "BEGIN RETURN 'x'; END",
      [...PRESENT, "VALUE = 'x'"],
    ],
    [
      'a query of an empty set',
      '() RETURNS int',
      'BEGIN RETURN abs((SELECT generate_series(1, 0))); END',
      [],
    ],
  ],
  'columns that go together': [
    [
      'one of three',
      '(p int, OUT a int, OUT b int, OUT c int)',
      'BEGIN IF p = 1 THEN a := p; ELSIF p = 2 THEN b := p; ELSE c := 3; END IF; END',
      ['a = 1', 'b = 2', 'c = 3', 'num_nonnulls(a, b, c) = 1'],
    ],
    [
      'three in ways that no count tells',
      '(p int, OUT a int, OUT b int, OUT c int)',
      'BEGIN IF p = 1 THEN a := p; ELSIF p = 2 THEN b := p; ELSIF p = 3 THEN c := p; ELSE a := 0; b := 0; END IF; END',
      [
        'a IN (0, 1)',
        'b IN (0, 2)',
        'c = 3',
        '(a IS NOT NULL AND b IS NULL AND c IS NULL) OR (a IS NULL AND b IS NOT NULL AND c IS NULL) OR (a IS NULL AND b IS NULL AND c IS NOT NULL) OR (a IS NOT NULL AND b IS NOT NULL AND c IS NULL)',
      ],
    ],
    [
      'the values of one by those of another',
      '(p int, OUT kind text, OUT code int)',
      "BEGIN IF p = 1 THEN kind := 'a'; code := 1; ELSIF p = 2 THEN kind := 'b'; code := 2; ELSE kind := 'c'; code := 2; END IF; END",
      [
        'kind IS NOT NULL',
        "kind IN ('a', 'b', 'c')",
        'code IS NOT NULL',
        'code IN (1, 2)',
        "NOT (kind = 'a') OR code = 1",
        "NOT (kind IN ('b', 'c')) OR code = 2",
      ],
    ],
    [
      'every value of many',
      '(p int) RETURNS int',
      `BEGIN ${Array.from({ length: 30 }, (_, at) => `IF p = ${at} THEN RETURN ${at + 100}; END IF;`).join(' ')} RETURN 0; END`,
      [
        ...PRESENT,
        `VALUE IN (${['0', ...Array.from({ length: 30 }, (_, at) => String(at + 100))].join(', ')})`,
      ],
    ],
  ],
  'values that a NOT NULL domain checks': [
    ['an argument returned', '(p text) RETURNS filled', 'BEGIN RETURN p; END', PRESENT],
    ['an argument cast', '(p text) RETURNS text', 'BEGIN RETURN p::filled; END', PRESENT],
    [
      'output columns of a query',
      '(p text, OUT x filled, OUT y int)',
      'BEGIN SELECT p, 1 INTO x, y; END',
      ['x IS NOT NULL', 'y IS NOT NULL', 'y = 1'],
    ],
    [
      'a field of a composite value',
      '(p text) RETURNS held',
      'DECLARE v held; BEGIN v := ROW(p, 1); RETURN v; END',
      ['f IS NOT NULL', 'n IS NOT NULL', 'n = 1'],
    ],
    ['each of a set', '(p text) RETURNS SETOF filled', 'BEGIN RETURN NEXT p; END', PRESENT],
    ['a function that returns one', '(p text) RETURNS text', 'BEGIN RETURN fills(p); END', PRESENT],
  ],
  loops: [
    [
      'after no round',
      '(p int) RETURNS int',
      'DECLARE v int; BEGIN FOR i IN 1..p LOOP v := i; END LOOP; RETURN v; END',
      [],
    ],
    [
      'over a query',
      '() RETURNS text',
      "DECLARE v text := ''; r record; BEGIN FOR r IN SELECT s FROM t LOOP v := v || r.s; END LOOP; RETURN v; END",
      PRESENT,
    ],
    [
      'over a query with a NULL',
      '() RETURNS int',
      'DECLARE v int := 0; r record; BEGIN FOR r IN SELECT n FROM t LOOP v := v + r.n; END LOOP; RETURN v; END',
      [],
    ],
    [
      'of a later round',
      '() RETURNS int',
      'DECLARE a int := 1; b int := 1; c int := 1; BEGIN FOR i IN 1..4 LOOP c := b; b := a; a := NULL; END LOOP; RETURN c; END',
      ['VALUE = 1'],
    ],
    [
      'WHILE',
      '(p int) RETURNS int',
      'DECLARE v int; BEGIN WHILE v IS NULL LOOP v := 1; END LOOP; RETURN v; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'EXIT with a label',
      '() RETURNS int',
      'DECLARE v int; BEGIN <<o>> LOOP LOOP v := 1; EXIT o; END LOOP; v := NULL; END LOOP; RETURN v; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'CONTINUE',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN FOR i IN 1..2 LOOP v := NULL; CONTINUE WHEN i = 2; v := 1; END LOOP; RETURN v; END',
      ['VALUE = 1'],
    ],
    [
      'FOREACH over an element that is NULL',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN FOREACH v IN ARRAY ARRAY[1, NULL] LOOP NULL; END LOOP; RETURN v; END',
      [],
    ],
    [
      'a cursor variable in its loop',
      '() RETURNS boolean',
      'DECLARE c CURSOR FOR SELECT 1; BEGIN FOR r IN c LOOP RETURN c IS NULL; END LOOP; END',
      PRESENT,
    ],
    [
      'a cursor returned from its loop',
      '() RETURNS refcursor',
      'DECLARE c CURSOR FOR SELECT 1; BEGIN FOR r IN c LOOP RETURN c; END LOOP; END',
      [],
    ],
    [
      'a cursor opened',
      '() RETURNS refcursor',
      'DECLARE c CURSOR FOR SELECT 1; BEGIN OPEN c; RETURN c; END',
      PRESENT,
    ],
    [
      'LOOP left by RETURN alone',
      '() RETURNS int',
      'BEGIN LOOP RETURN 1; END LOOP; END',
      [...PRESENT, 'VALUE = 1'],
    ],
  ],
  exceptions: [
    [
      'the variables as they were',
      '() RETURNS int',
      'DECLARE v int; BEGIN BEGIN v := 1; PERFORM 1 / 0; EXCEPTION WHEN OTHERS THEN NULL; END; RETURN v; END',
      ['VALUE = 1'],
    ],
    [
      'a value from before',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN BEGIN PERFORM 1 / 0; EXCEPTION WHEN OTHERS THEN NULL; END; RETURN v; END',
      [...PRESENT, 'VALUE = 1'],
    ],
    [
      'RETURN in a handler',
      '(p text) RETURNS int',
      'BEGIN RETURN p::int; EXCEPTION WHEN OTHERS THEN RETURN 0; END',
      ['VALUE IS NOT NULL OR p IS NULL'],
    ],
    [
      'the message returned itself',
      '() RETURNS text',
      "BEGIN PERFORM 1 / 0; RETURN 'x'; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END",
      PRESENT,
    ],
    [
      'a message',
      '() RETURNS text',
      'BEGIN PERFORM 1 / 0; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END',
      [],
    ],
    [
      'what a loop had done',
      '() RETURNS int',
      'DECLARE v int := 1; BEGIN BEGIN FOR i IN 1..2 LOOP PERFORM 1 / (2 - i); v := NULL; END LOOP; EXCEPTION WHEN OTHERS THEN RETURN v; END; RETURN 1; END',
      ['VALUE = 1'],
    ],
  ],
  'results of several columns and rows': [
    [
      'OUT columns',
      '(p int, OUT status text, OUT err text)',
      "BEGIN IF p IS NULL THEN status := 'failed'; err := 'x'; ELSE status := 'ok'; END IF; END",
      [
        'status IS NOT NULL',
        "status IN ('failed', 'ok')",
        "err = 'x'",
        "(status = 'failed') = (err IS NOT NULL)",
      ],
    ],
    ['INOUT', '(INOUT p int)', 'BEGIN IF p IS NULL THEN p := 0; END IF; END', ['p IS NOT NULL']],
    [
      'RETURNS TABLE',
      '() RETURNS TABLE (a int, b int)',
      'BEGIN a := 1; RETURN NEXT; b := 2; RETURN NEXT; END',
      ['a IS NOT NULL', 'a = 1', 'b = 2'],
    ],
    [
      'RETURN QUERY',
      '() RETURNS TABLE (a int, b text)',
      'BEGIN RETURN QUERY SELECT id, s FROM t; RETURN QUERY SELECT 1, NULL::text; END',
      ['a IS NOT NULL'],
    ],
    [
      'RETURN QUERY EXECUTE',
      '() RETURNS SETOF int',
      "BEGIN RETURN QUERY EXECUTE 'SELECT NULL::int'; END",
      [],
    ],
    [
      'SETOF by RETURN NEXT',
      '() RETURNS SETOF int',
      'BEGIN FOR i IN 1..3 LOOP RETURN NEXT i; END LOOP; END',
      PRESENT,
    ],
    [
      'an outer join',
      '() RETURNS TABLE (a int, b int, c text)',
      'BEGIN RETURN QUERY SELECT x.id, y.id, y.s FROM t x LEFT JOIN t y ON y.id = x.n; END',
      ['a IS NOT NULL', '(b IS NULL) = (c IS NULL)'],
    ],
  ],
  'calls and settings': [
    ['a function called', '(p int) RETURNS int', 'BEGIN RETURN called(p); END', PRESENT],
    [
      'itself',
      '(p int) RETURNS int',
      'BEGIN IF p > 0 THEN RETURN self(p - 1); END IF; RETURN 0; END',
      PRESENT,
    ],
    [
      'its own search_path',
      '() RETURNS text SET search_path = other',
      'DECLARE v text; BEGIN SELECT s INTO STRICT v FROM t; RETURN v; END',
      [],
    ],
    [
      'a search_path set in the body',
      '() RETURNS text',
      "DECLARE v text; BEGIN PERFORM set_config('search_path', 'other', true); SELECT s INTO STRICT v FROM t; RETURN v; END",
      null,
    ],
    [
      'a temporary table over a permanent one',
      '() RETURNS text',
      'DECLARE v text; BEGIN CREATE TEMP TABLE hidden (s text) ON COMMIT DROP; INSERT INTO hidden VALUES (NULL); SELECT s INTO STRICT v FROM hidden; DROP TABLE hidden; RETURN v; END',
      [],
    ],
  ],
}

const VALUES: Record<string, readonly (string | null)[]> = {
  integer: [null, '0', '1', '2', '3'],
  text: [null, 'x', '7'],
}

describe('what a body is seen to return', () => {
  let pg: PGlite
  const read = new Map<string, { fn: FunctionInfo; conclusions: FunctionConclusions | null }>()

  beforeAll(async () => {
    pg = new PGlite()
    await pg.exec(SCHEMA)
    await pg.exec(
      `CREATE FUNCTION called(p int) RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN coalesce(p, 0); END'`,
    )
    const names = new Map<string, string>()
    let count = 0
    for (const [what, signature, body] of Object.values(CASES).flat()) {
      const name = what === 'itself' ? 'self' : `f${count++}`
      names.set(name, what)
      const strict = what === 'a STRICT function' ? ' STRICT' : ''
      await pg.exec(
        `CREATE FUNCTION ${name}${signature} LANGUAGE plpgsql${strict} AS $body$${body}$body$`,
      )
    }
    const snapshot = await snapshotCatalog(pg)
    const catalog = await buildNullabilityCatalog(snapshot)
    for (const fn of snapshot.functions) {
      const what = names.get(fn.name)
      if (what !== undefined)
        read.set(what, { fn, conclusions: catalog.resolveFunctionConclusions(fn) })
    }
  })
  afterAll(() => pg.close())

  it('names a function that takes more work than one is given', async () => {
    const statements = Array.from({ length: 5000 }, (_, at) => `v := v + ${at};`).join('\n')
    await pg.exec(
      `CREATE SCHEMA long; CREATE FUNCTION long.sum(v int) RETURNS int LANGUAGE plpgsql AS 'BEGIN ${statements} RETURN 1; END'`,
    )
    const snapshot = await snapshotCatalog(pg)
    const named: string[] = []
    const catalog = await buildNullabilityCatalog(snapshot, {
      pastLimit: ({ schema, name }) => named.push(`${schema}.${name}`),
    })
    const fn = snapshot.functions.find(({ schema }) => schema === 'long')!
    expect(catalog.resolveFunctionConclusions(fn)).toBeNull()
    expect(named).toEqual(['long.sum'])
    await pg.exec('DROP SCHEMA long CASCADE')
  })

  for (const [group, entries] of Object.entries(CASES))
    describe(group, () => {
      it.each(entries)('%s: %s', async (what, _signature, _body, conditions) => {
        const { fn, conclusions } = read.get(what)!
        expect(conclusions?.conditions ?? null).toEqual(conditions)
        if (!conclusions) return
        let seen = nothingObserved(conclusions)
        for (const args of combinations(
          inputs(fn).map((arg) => VALUES[arg.typeName]!),
          20,
        )) {
          await pg.exec('BEGIN')
          seen = await observe(pg, fn, conclusions, args, seen)
          await pg.exec('ROLLBACK')
        }
        expect(seen.violations).toEqual([])
        if (what !== 'refused without a directive') expect(seen.rows).toBeGreaterThan(0)
      })
    })
})
