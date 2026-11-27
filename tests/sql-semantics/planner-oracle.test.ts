import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  NodeStringError,
  field,
  intField,
  isNode,
  listField,
  nodeField,
  parseNodeDump,
  parseNodeString,
  stringField,
  tokenString,
  tokenStringNode,
  writeNodeString,
} from '../support/planner-oracle/node-string.js'
import { nodesNamed, planExpressions, queryExpressions } from '../support/planner-oracle/extract.js'
import {
  renderExpressions,
  renderPlanTree,
  renderQueryTree,
} from '../support/planner-oracle/render.js'
import { OracleRefusal, runOracle, type OracleRun } from '../support/planner-oracle/run.js'

// What PostgreSQL's planner makes of each statement: the analyzed tree it starts from (`before`)
// and the plan it executes (`after`), both rendered from the node dumps PostgreSQL logs, or the
// error it raised and whether planning or execution raised it. Grouped by the node kind whose
// simplification the entries exercise.

type Entry = {
  readonly sql: string
  readonly params?: readonly unknown[]
  // The parameters are bound after the statement is planned without their values, as a generic
  // plan binds them, so each stays a Param.
  readonly generic?: true
  readonly before: string
  readonly after?: string
  readonly raises?: { readonly while: 'planning' | 'executing'; readonly code: string }
  readonly rows?: readonly (readonly unknown[])[]
}

const setup = `
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres';
SET extra_float_digits = 1; SET bytea_output = 'hex';
CREATE TABLE t (a int, b text, c bool, d int[]);
INSERT INTO t VALUES (5, 'x', true, '{1,2,3}');
CREATE TYPE pair AS (x int, y text);
CREATE TABLE tp (p pair);
INSERT INTO tp VALUES (ROW(1, 'a'));
CREATE TABLE tpair OF pair;
INSERT INTO tpair VALUES (1, 'a');
CREATE DOMAIN dpos AS int CHECK (VALUE > 0);
CREATE DOMAIN dfree AS int;
CREATE TABLE parent (a int);
CREATE TABLE child () INHERITS (parent);
INSERT INTO child VALUES (1);
CREATE TABLE grandchild () INHERITS (child);
INSERT INTO grandchild VALUES (2);
CREATE FUNCTION f_add1(int) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT $1 + 1';
CREATE FUNCTION f_vol_add1(int) RETURNS int LANGUAGE sql VOLATILE AS 'SELECT $1 + 1';
CREATE FUNCTION f_tx(tpair) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT $1.x';
`

const corpus: Readonly<Record<string, readonly Entry[]>> = {
  Param: [
    {
      sql: 'SELECT $1::int + 1',
      params: [41],
      before: 'targets: OPEXPR[+(integer,integer)](PARAM[$1], CONST[1])',
      after: 'RESULT{targets: CONST[42]}',
    },
    {
      sql: 'SELECT a + $1 FROM t',
      params: [1],
      before: 'targets: OPEXPR[+(integer,integer)](VAR[t.a], PARAM[$1])',
      after: 'SEQSCAN{targets: OPEXPR[+(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT $1::int / 0',
      params: [1],
      before: 'targets: OPEXPR[/(integer,integer)](PARAM[$1], CONST[0])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT a FROM t ORDER BY CASE WHEN $1::bool THEN 1 ELSE a END',
      params: [true],
      before: 'targets: VAR[t.a]; sort: CASEEXPR(when: PARAM[$1] then CONST[1], else: VAR[t.a])',
      after: 'SEQSCAN{targets: VAR[t.a], junk CONST[1]}',
    },
    {
      sql: 'SELECT $1::int + (1 + 1)',
      params: [41],
      generic: true,
      before:
        'targets: OPEXPR[+(integer,integer)](PARAM[$1], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'RESULT{targets: OPEXPR[+(integer,integer)](PARAM[$1], CONST[2])}',
    },
    {
      sql: 'SELECT a + $1 FROM t',
      params: [1],
      generic: true,
      before: 'targets: OPEXPR[+(integer,integer)](VAR[t.a], PARAM[$1])',
      after: 'SEQSCAN{targets: OPEXPR[+(integer,integer)](VAR[t.a], PARAM[$1])}',
    },
    {
      sql: 'SELECT CASE WHEN $1::int > 0 THEN 1 ELSE 1 / 0 END',
      params: [1],
      generic: true,
      before:
        'targets: CASEEXPR(when: OPEXPR[>(integer,integer)](PARAM[$1], CONST[0]) then CONST[1], else: OPEXPR[/(integer,integer)](CONST[1], CONST[0]))',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT coalesce($1::int, 1 / 0)',
      params: [5],
      generic: true,
      before: 'targets: COALESCEEXPR(PARAM[$1], OPEXPR[/(integer,integer)](CONST[1], CONST[0]))',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT $1::varchar(3)',
      params: ['abcdef'],
      generic: true,
      before:
        'targets: FUNCEXPR["varchar"(character varying,integer,boolean)](PARAM[$1], CONST[7], CONST[true])',
      after:
        'RESULT{targets: FUNCEXPR["varchar"(character varying,integer,boolean)](PARAM[$1], CONST[7], CONST[true])}',
      rows: [['abc']],
    },
    {
      sql: "SELECT $1::text || 'x'",
      params: ['a'],
      generic: true,
      before: "targets: OPEXPR[||(text,text)](PARAM[$1], CONST['x'::text])",
      after: "RESULT{targets: OPEXPR[||(text,text)](PARAM[$1], CONST['x'::text])}",
    },
    {
      sql: 'SELECT $1::dpos + 1',
      params: [5],
      generic: true,
      before: 'targets: OPEXPR[+(integer,integer)](RELABELTYPE[integer](PARAM[$1]), CONST[1])',
      after:
        'RESULT{targets: OPEXPR[+(integer,integer)](RELABELTYPE[integer](PARAM[$1]), CONST[1])}',
    },
    {
      sql: "SELECT CASE WHEN $1::text = 'a' THEN 1 + 1 ELSE 2 END",
      params: ['a'],
      generic: true,
      before:
        "targets: CASEEXPR(when: OPEXPR[=(text,text)](PARAM[$1], CONST['a'::text]) then OPEXPR[+(integer,integer)](CONST[1], CONST[1]), else: CONST[2])",
      after:
        "RESULT{targets: CASEEXPR(when: OPEXPR[=(text,text)](PARAM[$1], CONST['a'::text]) then CONST[2], else: CONST[2])}",
    },
    {
      sql: 'SELECT $1::int IS NULL',
      params: [null],
      generic: true,
      before: 'targets: NULLTEST[IS NULL](PARAM[$1])',
      after: 'RESULT{targets: NULLTEST[IS NULL](PARAM[$1])}',
    },
    {
      sql: 'SELECT a FROM t WHERE a > $1 + 1',
      params: [1],
      generic: true,
      before:
        'targets: VAR[t.a]; where: OPEXPR[>(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](PARAM[$1], CONST[1]))',
      after:
        'SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[>(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](PARAM[$1], CONST[1]))}',
    },
    {
      sql: 'SELECT $1::name',
      params: ['x'],
      generic: true,
      before: 'targets: PARAM[$1]',
      after: 'RESULT{targets: PARAM[$1]}',
    },
    {
      sql: 'SELECT $1::int[] || 1',
      params: ['{1}'],
      generic: true,
      before: 'targets: OPEXPR[||(anycompatiblearray,anycompatible)](PARAM[$1], CONST[1])',
      after: 'RESULT{targets: OPEXPR[||(anycompatiblearray,anycompatible)](PARAM[$1], CONST[1])}',
    },
  ],
  WindowFunc: [
    {
      sql: 'SELECT sum(a + (1 + 1)) OVER () FROM t',
      before:
        'targets: WINDOWFUNC[sum(integer)](OPEXPR[+(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1])))',
      after:
        'WINDOWAGG{targets: WINDOWFUNC[sum(integer)](OPEXPR[+(integer,integer)](VAR[OUTER.1], CONST[2]))}(SEQSCAN{targets: VAR[t.a]})',
    },
    {
      sql: 'SELECT ntile(1 + 1) OVER (ORDER BY a) FROM t',
      before: 'targets: WINDOWFUNC[ntile(integer)](OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after:
        'WINDOWAGG{targets: WINDOWFUNC[ntile(integer)](CONST[2]), junk VAR[OUTER.1]}(SORT{sort: VAR[t.a] <(integer,integer)}(SEQSCAN{targets: VAR[t.a]}))',
    },
    {
      sql: 'SELECT count(*) FILTER (WHERE 1 > 2) OVER () FROM t',
      before:
        'targets: WINDOWFUNC[count()]() filter: OPEXPR[>(integer,integer)](CONST[1], CONST[2])',
      after: 'WINDOWAGG{targets: WINDOWFUNC[count()]() filter: CONST[false]}(SEQSCAN{})',
    },
  ],
  Aggref: [
    {
      sql: 'SELECT sum(a * (2 + 3)) FROM t',
      before:
        'targets: AGGREF[sum(integer)](OPEXPR[*(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](CONST[2], CONST[3])))',
      after:
        'AGG{targets: AGGREF[sum(integer)](OPEXPR[*(integer,integer)](VAR[OUTER.1], CONST[5]))}(SEQSCAN{targets: VAR[t.a], VAR[t.b], VAR[t.c], VAR[t.d]})',
    },
    {
      sql: 'SELECT count(*) FILTER (WHERE 1 > 2) FROM t',
      before: 'targets: AGGREF[count()]() filter: OPEXPR[>(integer,integer)](CONST[1], CONST[2])',
      after:
        'AGG{targets: AGGREF[count()]() filter: CONST[false]}(SEQSCAN{targets: VAR[t.a], VAR[t.b], VAR[t.c], VAR[t.d]})',
    },
  ],
  FuncExpr: [
    {
      sql: 'SELECT abs(2 - 5)',
      before: 'targets: FUNCEXPR[abs(integer)](OPEXPR[-(integer,integer)](CONST[2], CONST[5]))',
      after: 'RESULT{targets: CONST[3]}',
    },
    {
      sql: 'SELECT abs(a - 5) FROM t',
      before: 'targets: FUNCEXPR[abs(integer)](OPEXPR[-(integer,integer)](VAR[t.a], CONST[5]))',
      after:
        'SEQSCAN{targets: FUNCEXPR[abs(integer)](OPEXPR[-(integer,integer)](VAR[t.a], CONST[5]))}',
    },
    {
      sql: 'SELECT int4pl(a, NULL) FROM t',
      before: 'targets: FUNCEXPR[int4pl(integer,integer)](VAR[t.a], CONST[NULL::integer])',
      after: 'SEQSCAN{targets: CONST[NULL::integer]}',
    },
    {
      sql: 'SELECT now()',
      before: 'targets: FUNCEXPR[now()]()',
      after: 'RESULT{targets: FUNCEXPR[now()]()}',
    },
    {
      sql: 'SELECT random() + 0',
      before:
        'targets: OPEXPR[+(double precision,double precision)](FUNCEXPR[random()](), FUNCEXPR[float8(integer)](CONST[0]))',
      after:
        "RESULT{targets: OPEXPR[+(double precision,double precision)](FUNCEXPR[random()](), CONST['0'::double precision])}",
    },
    // A strict call with a NULL constant argument becomes NULL whatever its volatility.
    {
      sql: 'SELECT setseed(NULL)',
      before: 'targets: FUNCEXPR[setseed(double precision)](CONST[NULL::double precision])',
      after: 'RESULT{targets: CONST[NULL::void]}',
    },
    {
      sql: "SELECT ('abc'::text)::varchar(2)",
      before:
        'targets: FUNCEXPR["varchar"(character varying,integer,boolean)](RELABELTYPE[character varying collate "default"](CONST[\'abc\'::text]), CONST[6], CONST[true])',
      after: "RESULT{targets: CONST['ab'::character varying(2)]}",
    },
    // A support function turns a length coercion that cannot change the value into a relabel.
    {
      sql: 'SELECT (b::varchar(5))::varchar(10) FROM t',
      before:
        'targets: FUNCEXPR["varchar"(character varying,integer,boolean)](FUNCEXPR["varchar"(character varying,integer,boolean)](RELABELTYPE[character varying collate "default"](VAR[t.b]), CONST[9], CONST[true]), CONST[14], CONST[true])',
      after:
        'SEQSCAN{targets: RELABELTYPE[character varying(10) collate "default"](FUNCEXPR["varchar"(character varying,integer,boolean)](RELABELTYPE[character varying collate "default"](VAR[t.b]), CONST[9], CONST[true]))}',
    },
    {
      sql: 'SELECT (a::numeric(10,2))::numeric(12,2) FROM t',
      before:
        'targets: FUNCEXPR["numeric"(numeric,integer)](FUNCEXPR["numeric"(numeric,integer)](FUNCEXPR["numeric"(integer)](VAR[t.a]), CONST[655366]), CONST[786438])',
      after:
        'SEQSCAN{targets: RELABELTYPE[numeric(12,2)](FUNCEXPR["numeric"(numeric,integer)](FUNCEXPR["numeric"(integer)](VAR[t.a]), CONST[655366]))}',
    },
    {
      sql: 'SELECT f_add1(a) FROM t',
      before: 'targets: FUNCEXPR[f_add1(integer)](VAR[t.a])',
      after: 'SEQSCAN{targets: OPEXPR[+(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT f_vol_add1(1)',
      before: 'targets: FUNCEXPR[f_vol_add1(integer)](CONST[1])',
      after: 'RESULT{targets: CONST[2]}',
    },
    // A support function expands containment in a constant range into comparisons.
    {
      sql: 'SELECT a <@ int4range(1, 10) FROM t',
      before:
        'targets: OPEXPR[<@(anyelement,anyrange)](VAR[t.a], FUNCEXPR[int4range(integer,integer)](CONST[1], CONST[10]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](OPEXPR[>=(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[<(integer,integer)](VAR[t.a], CONST[10]))}',
    },
    {
      sql: 'SELECT int4range(1, 10) @> a FROM t',
      before:
        'targets: OPEXPR[@>(anyrange,anyelement)](FUNCEXPR[int4range(integer,integer)](CONST[1], CONST[10]), VAR[t.a])',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](OPEXPR[>=(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[<(integer,integer)](VAR[t.a], CONST[10]))}',
    },
    {
      sql: "SELECT a <@ 'empty'::int4range FROM t",
      before: "targets: OPEXPR[<@(anyelement,anyrange)](VAR[t.a], CONST['empty'::int4range])",
      after: 'SEQSCAN{targets: CONST[false]}',
    },
    // Named and defaulted arguments become positional ones.
    {
      sql: 'SELECT make_interval(days => a) FROM t',
      before:
        'targets: FUNCEXPR[make_interval(integer,integer,integer,integer,integer,integer,double precision)](NAMEDARGEXPR{arg=VAR[t.a] name=days argnumber=3})',
      after:
        "SEQSCAN{targets: FUNCEXPR[make_interval(integer,integer,integer,integer,integer,integer,double precision)](CONST[0], CONST[0], CONST[0], VAR[t.a], CONST[0], CONST[0], CONST['0'::double precision])}",
    },
    {
      sql: 'SELECT make_interval(days => 1)',
      before:
        'targets: FUNCEXPR[make_interval(integer,integer,integer,integer,integer,integer,double precision)](NAMEDARGEXPR{arg=CONST[1] name=days argnumber=3})',
      after: "RESULT{targets: CONST['1 day'::interval]}",
    },
    {
      sql: "SELECT concat_ws(',', 'a', 'b')",
      before:
        "targets: FUNCEXPR[concat_ws(text,\"any\")](CONST[','::text], CONST['a'], CONST['b'])",
      after:
        "RESULT{targets: FUNCEXPR[concat_ws(text,\"any\")](CONST[','::text], CONST['a'], CONST['b'])}",
    },
  ],
  OpExpr: [
    {
      sql: 'SELECT 2 * 3 + 1',
      before:
        'targets: OPEXPR[+(integer,integer)](OPEXPR[*(integer,integer)](CONST[2], CONST[3]), CONST[1])',
      after: 'RESULT{targets: CONST[7]}',
    },
    {
      sql: 'SELECT a + 1 * 2 FROM t',
      before:
        'targets: OPEXPR[+(integer,integer)](VAR[t.a], OPEXPR[*(integer,integer)](CONST[1], CONST[2]))',
      after: 'SEQSCAN{targets: OPEXPR[+(integer,integer)](VAR[t.a], CONST[2])}',
    },
    {
      sql: 'SELECT NULL::int + a FROM t',
      before: 'targets: OPEXPR[+(integer,integer)](CONST[NULL::integer], VAR[t.a])',
      after: 'SEQSCAN{targets: CONST[NULL::integer]}',
    },
    {
      sql: 'SELECT c = true FROM t',
      before: 'targets: OPEXPR[=(boolean,boolean)](VAR[t.c], CONST[true])',
      after: 'SEQSCAN{targets: VAR[t.c]}',
    },
    {
      sql: 'SELECT c = false FROM t',
      before: 'targets: OPEXPR[=(boolean,boolean)](VAR[t.c], CONST[false])',
      after: 'SEQSCAN{targets: BOOLEXPR[not](VAR[t.c])}',
    },
    {
      sql: 'SELECT c <> true FROM t',
      before: 'targets: OPEXPR[<>(boolean,boolean)](VAR[t.c], CONST[true])',
      after: 'SEQSCAN{targets: BOOLEXPR[not](VAR[t.c])}',
    },
    {
      sql: 'SELECT c <> false FROM t',
      before: 'targets: OPEXPR[<>(boolean,boolean)](VAR[t.c], CONST[false])',
      after: 'SEQSCAN{targets: VAR[t.c]}',
    },
    {
      sql: "SELECT 'a' < 'B'",
      before: "targets: OPEXPR[<(text,text)](CONST['a'::text], CONST['B'::text])",
      after: 'RESULT{targets: CONST[false]}',
    },
    {
      sql: 'SELECT 1 / 0',
      before: 'targets: OPEXPR[/(integer,integer)](CONST[1], CONST[0])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT 2147483647 + 1',
      before: 'targets: OPEXPR[+(integer,integer)](CONST[2147483647], CONST[1])',
      raises: { while: 'planning', code: '22003' },
    },
    {
      sql: 'SELECT a / 0 FROM t',
      before: 'targets: OPEXPR[/(integer,integer)](VAR[t.a], CONST[0])',
      after: 'SEQSCAN{targets: OPEXPR[/(integer,integer)](VAR[t.a], CONST[0])}',
      raises: { while: 'executing', code: '22012' },
    },
  ],
  DistinctExpr: [
    {
      sql: 'SELECT 1 IS DISTINCT FROM 2',
      before: 'targets: DISTINCTEXPR[=(integer,integer)](CONST[1], CONST[2])',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: 'SELECT NULL::int IS DISTINCT FROM NULL::int',
      before:
        'targets: DISTINCTEXPR[=(integer,integer)](CONST[NULL::integer], CONST[NULL::integer])',
      after: 'RESULT{targets: CONST[false]}',
    },
    {
      sql: 'SELECT NULL::int IS DISTINCT FROM 1',
      before: 'targets: DISTINCTEXPR[=(integer,integer)](CONST[NULL::integer], CONST[1])',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: 'SELECT a IS DISTINCT FROM 1 + 1 FROM t',
      before:
        'targets: DISTINCTEXPR[=(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'SEQSCAN{targets: DISTINCTEXPR[=(integer,integer)](VAR[t.a], CONST[2])}',
    },
    {
      sql: 'SELECT a IS NOT DISTINCT FROM 1 FROM t',
      before: 'targets: BOOLEXPR[not](DISTINCTEXPR[=(integer,integer)](VAR[t.a], CONST[1]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[not](DISTINCTEXPR[=(integer,integer)](VAR[t.a], CONST[1]))}',
    },
    {
      sql: 'SELECT a IS DISTINCT FROM NULL FROM t',
      before: 'targets: NULLTEST[IS NOT NULL](VAR[t.a])',
      after: 'SEQSCAN{targets: NULLTEST[IS NOT NULL](VAR[t.a])}',
    },
  ],
  NullIfExpr: [
    {
      sql: 'SELECT nullif(1, 1)',
      before: 'targets: NULLIFEXPR[=(integer,integer)](CONST[1], CONST[1])',
      after: 'RESULT{targets: CONST[NULL::integer]}',
    },
    {
      sql: 'SELECT nullif(1, 2)',
      before: 'targets: NULLIFEXPR[=(integer,integer)](CONST[1], CONST[2])',
      after: 'RESULT{targets: CONST[1]}',
    },
    {
      sql: 'SELECT nullif(a, NULL) FROM t',
      before: 'targets: NULLIFEXPR[=(integer,integer)](VAR[t.a], CONST[NULL::integer])',
      after: 'SEQSCAN{targets: VAR[t.a]}',
    },
    {
      sql: 'SELECT nullif(NULL::int, a) FROM t',
      before: 'targets: NULLIFEXPR[=(integer,integer)](CONST[NULL::integer], VAR[t.a])',
      after: 'SEQSCAN{targets: CONST[NULL::integer]}',
    },
    {
      sql: 'SELECT nullif(a, 1 + 1) FROM t',
      before:
        'targets: NULLIFEXPR[=(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'SEQSCAN{targets: NULLIFEXPR[=(integer,integer)](VAR[t.a], CONST[2])}',
    },
  ],
  ScalarArrayOpExpr: [
    {
      sql: "SELECT 1 = ANY('{1,2}'::int[])",
      before:
        "targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](CONST[1], CONST['{1,2}'::integer[]])",
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: "SELECT NULL::int = ANY('{1}'::int[])",
      before:
        "targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](CONST[NULL::integer], CONST['{1}'::integer[]])",
      after: 'RESULT{targets: CONST[NULL::boolean]}',
    },
    {
      sql: "SELECT a = ANY('{1,2}'::int[]) FROM t",
      before:
        "targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], CONST['{1,2}'::integer[]])",
      after:
        "SEQSCAN{targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], CONST['{1,2}'::integer[]])}",
    },
    {
      sql: "SELECT a <> ALL('{1,2}') FROM t",
      before:
        "targets: SCALARARRAYOPEXPR[<>(integer,integer) ALL](VAR[t.a], CONST['{1,2}'::integer[]])",
      after:
        "SEQSCAN{targets: SCALARARRAYOPEXPR[<>(integer,integer) ALL](VAR[t.a], CONST['{1,2}'::integer[]])}",
    },
    {
      sql: 'SELECT a IN (1, 1 + 1) FROM t',
      before:
        'targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], ARRAYEXPR[integer[]](CONST[1], OPEXPR[+(integer,integer)](CONST[1], CONST[1])))',
      after:
        "SEQSCAN{targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], CONST['{1,2}'::integer[]])}",
    },
    {
      sql: 'SELECT a IN (1, 2, 3, 4, 5, 6, 7, 8, 9) FROM t',
      before:
        'targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], ARRAYEXPR[integer[]](CONST[1], CONST[2], CONST[3], CONST[4], CONST[5], CONST[6], CONST[7], CONST[8], CONST[9]))',
      after:
        "SEQSCAN{targets: SCALARARRAYOPEXPR[=(integer,integer) ANY hashed](VAR[t.a], CONST['{1,2,3,4,5,6,7,8,9}'::integer[]])}",
    },
    {
      sql: 'SELECT a = ANY(ARRAY[a, 2]) FROM t',
      before:
        'targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], ARRAYEXPR[integer[]](VAR[t.a], CONST[2]))',
      after:
        'SEQSCAN{targets: SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], ARRAYEXPR[integer[]](VAR[t.a], CONST[2]))}',
    },
  ],
  'BoolExpr AND and OR': [
    {
      sql: 'SELECT false OR false',
      before: 'targets: BOOLEXPR[or](CONST[false], CONST[false])',
      after: 'RESULT{targets: CONST[false]}',
    },
    {
      sql: 'SELECT (a > 1) OR false FROM t',
      before: 'targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[false])',
      after: 'SEQSCAN{targets: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT (a > 1) OR NULL FROM t',
      before:
        'targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[NULL::boolean])',
      after:
        'SEQSCAN{targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[NULL::boolean])}',
    },
    {
      sql: 'SELECT (a > 1) OR ((a < 0) OR (a = 3)) FROM t',
      before:
        'targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[or](OPEXPR[<(integer,integer)](VAR[t.a], CONST[0]), OPEXPR[=(integer,integer)](VAR[t.a], CONST[3])))',
      after:
        'SEQSCAN{targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[<(integer,integer)](VAR[t.a], CONST[0]), OPEXPR[=(integer,integer)](VAR[t.a], CONST[3]))}',
    },
    {
      sql: 'SELECT (a > 1) OR (a > 1 AND c) FROM t',
      before:
        'targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), VAR[t.c]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), VAR[t.c]))}',
    },
    {
      sql: 'SELECT true OR (a / 0 = 1) FROM t',
      before:
        'targets: BOOLEXPR[or](CONST[true], OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]))',
      after: 'SEQSCAN{targets: CONST[true]}',
    },
    {
      sql: 'SELECT (1 / 0 = 1) OR true',
      before:
        'targets: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](CONST[1], CONST[0]), CONST[1]), CONST[true])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT true OR (1 / 0 = 1)',
      before:
        'targets: BOOLEXPR[or](CONST[true], OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](CONST[1], CONST[0]), CONST[1]))',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: 'SELECT (a / 0 = 1) OR (a > 0) FROM t',
      before:
        'targets: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]), OPEXPR[>(integer,integer)](VAR[t.a], CONST[0]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]), OPEXPR[>(integer,integer)](VAR[t.a], CONST[0]))}',
      raises: { while: 'executing', code: '22012' },
    },
    {
      sql: 'SELECT (a / 0 = 1) AND false FROM t',
      before:
        'targets: BOOLEXPR[and](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]), CONST[false])',
      after: 'SEQSCAN{targets: CONST[false]}',
    },
    {
      sql: 'SELECT (a > 1) AND true FROM t',
      before: 'targets: BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[true])',
      after: 'SEQSCAN{targets: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT (a > 1) AND NULL FROM t',
      before:
        'targets: BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[NULL::boolean])',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[NULL::boolean])}',
    },
    {
      sql: 'SELECT (a > 1) AND ((a < 9) AND c) FROM t',
      before:
        'targets: BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[and](OPEXPR[<(integer,integer)](VAR[t.a], CONST[9]), VAR[t.c]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[<(integer,integer)](VAR[t.a], CONST[9]), VAR[t.c])}',
    },
  ],
  'BoolExpr NOT': [
    {
      sql: 'SELECT NOT true',
      before: 'targets: BOOLEXPR[not](CONST[true])',
      after: 'RESULT{targets: CONST[false]}',
    },
    {
      sql: 'SELECT NOT (a > 1) FROM t',
      before: 'targets: BOOLEXPR[not](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]))',
      after: 'SEQSCAN{targets: OPEXPR[<=(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT NOT (NOT c) FROM t',
      before: 'targets: BOOLEXPR[not](BOOLEXPR[not](VAR[t.c]))',
      after: 'SEQSCAN{targets: VAR[t.c]}',
    },
    {
      sql: 'SELECT NOT (a > 1 AND c) FROM t',
      before:
        'targets: BOOLEXPR[not](BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), VAR[t.c]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[or](OPEXPR[<=(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[not](VAR[t.c]))}',
    },
    {
      sql: 'SELECT NOT (a = 1 OR c) FROM t',
      before:
        'targets: BOOLEXPR[not](BOOLEXPR[or](OPEXPR[=(integer,integer)](VAR[t.a], CONST[1]), VAR[t.c]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](OPEXPR[<>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[not](VAR[t.c]))}',
    },
    {
      sql: 'SELECT NOT (a IS NULL) FROM t',
      before: 'targets: BOOLEXPR[not](NULLTEST[IS NULL](VAR[t.a]))',
      after: 'SEQSCAN{targets: NULLTEST[IS NOT NULL](VAR[t.a])}',
    },
    {
      sql: 'SELECT NOT (c IS TRUE) FROM t',
      before: 'targets: BOOLEXPR[not](BOOLEANTEST[IS TRUE](VAR[t.c]))',
      after: 'SEQSCAN{targets: BOOLEANTEST[IS NOT TRUE](VAR[t.c])}',
    },
    {
      sql: "SELECT NOT (a = ANY('{1,2}')) FROM t",
      before:
        "targets: BOOLEXPR[not](SCALARARRAYOPEXPR[=(integer,integer) ANY](VAR[t.a], CONST['{1,2}'::integer[]]))",
      after:
        "SEQSCAN{targets: SCALARARRAYOPEXPR[<>(integer,integer) ALL](VAR[t.a], CONST['{1,2}'::integer[]])}",
    },
    {
      sql: "SELECT NOT (b LIKE 'x%') FROM t",
      before: "targets: BOOLEXPR[not](OPEXPR[~~(text,text)](VAR[t.b], CONST['x%'::text]))",
      after: "SEQSCAN{targets: OPEXPR[!~~(text,text)](VAR[t.b], CONST['x%'::text])}",
    },
  ],
  JsonValueExpr: [
    {
      sql: "SELECT JSON_ARRAY('[1]' FORMAT JSON)",
      before:
        "targets: JSONCONSTRUCTOREXPR{type=2 args=(JSONVALUEEXPR{raw_expr=CONST['[1]'::text] formatted_expr=COERCEVIAIO[json](CONST['[1]'::text]) format=JSONFORMAT{format_type=1 encoding=0}}) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}",
      after:
        "RESULT{targets: JSONCONSTRUCTOREXPR{type=2 args=(CONST['[1]'::json]) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}}",
    },
    {
      sql: 'SELECT JSON_ARRAY(b FORMAT JSON) FROM t',
      before:
        'targets: JSONCONSTRUCTOREXPR{type=2 args=(JSONVALUEEXPR{raw_expr=VAR[t.b] formatted_expr=COERCEVIAIO[json](VAR[t.b]) format=JSONFORMAT{format_type=1 encoding=0}}) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}',
      after:
        'SEQSCAN{targets: JSONCONSTRUCTOREXPR{type=2 args=(JSONVALUEEXPR{raw_expr=VAR[t.b] formatted_expr=COERCEVIAIO[json](VAR[t.b]) format=JSONFORMAT{format_type=1 encoding=0}}) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}}',
      raises: { while: 'executing', code: '22P02' },
    },
    {
      sql: 'SELECT JSON_ARRAY(a, 1 + 1) FROM t',
      before:
        'targets: JSONCONSTRUCTOREXPR{type=2 args=(VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1])) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}',
      after:
        'SEQSCAN{targets: JSONCONSTRUCTOREXPR{type=2 args=(VAR[t.a], CONST[2]) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=true unique=false}}',
    },
  ],
  SubLink: [
    {
      sql: 'SELECT (SELECT 1 + 1)',
      before:
        'targets: SUBLINK[EXPR] | sublink 1: targets: OPEXPR[+(integer,integer)](CONST[1], CONST[1])',
      after:
        'RESULT{targets: PARAM[exec 0]; init: SUBPLAN[EXPR plan 1]} | plan 1: RESULT{targets: CONST[2]}',
    },
    {
      sql: 'SELECT EXISTS (SELECT 1 FROM t WHERE a > 1 + 1)',
      before:
        'targets: SUBLINK[EXISTS] | sublink 1: targets: CONST[1]; where: OPEXPR[>(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after:
        'RESULT{targets: PARAM[exec 0]; init: SUBPLAN[EXISTS plan 1]} | plan 1: SEQSCAN{filter: OPEXPR[>(integer,integer)](VAR[t.a], CONST[2])}',
    },
    {
      sql: 'SELECT a IN (SELECT 1 + 1) FROM t',
      before:
        'targets: SUBLINK[ANY](OPEXPR[=(integer,integer)](VAR[t.a], PARAM[sublink 1])) | sublink 1: targets: OPEXPR[+(integer,integer)](CONST[1], CONST[1])',
      after:
        'SEQSCAN{targets: SUBPLAN[ANY plan 1 hashed](OPEXPR[=(integer,integer)](VAR[t.a], PARAM[exec 0]))} | plan 1: RESULT{targets: CONST[2]}',
    },
    {
      sql: 'SELECT (SELECT t2.a + (1 + 1) FROM t t2 WHERE t2.a = t.a) FROM t',
      before:
        'targets: SUBLINK[EXPR] | sublink 1: targets: OPEXPR[+(integer,integer)](VAR[t2.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1])); where: OPEXPR[=(integer,integer)](VAR[t2.a], VAR[^1 t.a])',
      after:
        'SEQSCAN{targets: SUBPLAN[EXPR plan 1](VAR[t.a])} | plan 1: SEQSCAN{targets: OPEXPR[+(integer,integer)](VAR[t2.a], CONST[2]); filter: OPEXPR[=(integer,integer)](VAR[t2.a], PARAM[exec 0])}',
    },
    {
      sql: 'SELECT CASE WHEN false THEN (SELECT 1 / 0) ELSE 1 END',
      before:
        'targets: CASEEXPR(when: CONST[false] then SUBLINK[EXPR], else: CONST[1]) | sublink 1: targets: OPEXPR[/(integer,integer)](CONST[1], CONST[0])',
      after: 'RESULT{targets: CONST[1]}',
    },
    // The SubLink outlives simplification, so its body is planned and folded.
    {
      sql: 'SELECT CASE WHEN random() > 2 THEN (SELECT 1 / 0) ELSE 1 END',
      before:
        'targets: CASEEXPR(when: OPEXPR[>(double precision,double precision)](FUNCEXPR[random()](), FUNCEXPR[float8(integer)](CONST[2])) then SUBLINK[EXPR], else: CONST[1]) | sublink 1: targets: OPEXPR[/(integer,integer)](CONST[1], CONST[0])',
      raises: { while: 'planning', code: '22012' },
    },
  ],
  RelabelType: [
    {
      sql: "SELECT ('a'::text)::varchar",
      before: 'targets: RELABELTYPE[character varying collate "default"](CONST[\'a\'::text])',
      after: "RESULT{targets: CONST['a'::character varying]}",
    },
    {
      sql: 'SELECT b::varchar::text FROM t',
      before:
        'targets: RELABELTYPE[text collate "default"](RELABELTYPE[character varying collate "default"](VAR[t.b]))',
      after: 'SEQSCAN{targets: VAR[t.b]}',
    },
  ],
  CoerceViaIO: [
    {
      sql: 'SELECT a::text FROM t',
      before: 'targets: COERCEVIAIO[text](VAR[t.a])',
      after: 'SEQSCAN{targets: COERCEVIAIO[text](VAR[t.a])}',
    },
    {
      sql: 'SELECT 42::text',
      before: 'targets: COERCEVIAIO[text](CONST[42])',
      after: "RESULT{targets: CONST['42'::text]}",
    },
    {
      sql: "SELECT ('1'::text)::int",
      before: "targets: COERCEVIAIO[integer](CONST['1'::text])",
      after: 'RESULT{targets: CONST[1]}',
    },
    {
      sql: "SELECT ('x'::text)::int",
      before: "targets: COERCEVIAIO[integer](CONST['x'::text])",
      raises: { while: 'planning', code: '22P02' },
    },
    // date's output function is stable, so the coercion is not folded.
    {
      sql: "SELECT '2020-01-01'::date::text",
      before: "targets: COERCEVIAIO[text](CONST['2020-01-01'::date])",
      after: "RESULT{targets: COERCEVIAIO[text](CONST['2020-01-01'::date])}",
    },
  ],
  ArrayCoerceExpr: [
    {
      sql: "SELECT '{1,2}'::int[]::int8[]",
      before:
        "targets: ARRAYCOERCEEXPR[bigint[]](CONST['{1,2}'::integer[]], elem: FUNCEXPR[int8(integer)](CASETESTEXPR))",
      after: "RESULT{targets: CONST['{1,2}'::bigint[]]}",
    },
    {
      sql: "SELECT '{1,2}'::int[]::text[]",
      before:
        "targets: ARRAYCOERCEEXPR[text[]](CONST['{1,2}'::integer[]], elem: COERCEVIAIO[text](CASETESTEXPR))",
      after: "RESULT{targets: CONST['{1,2}'::text[]]}",
    },
    {
      sql: 'SELECT d::int8[] FROM t',
      before:
        'targets: ARRAYCOERCEEXPR[bigint[]](VAR[t.d], elem: FUNCEXPR[int8(integer)](CASETESTEXPR))',
      after:
        'SEQSCAN{targets: ARRAYCOERCEEXPR[bigint[]](VAR[t.d], elem: FUNCEXPR[int8(integer)](CASETESTEXPR))}',
    },
    // An element coercion to a domain is left to run time even over a constant.
    {
      sql: "SELECT '{1,2}'::int[]::dpos[]",
      before:
        "targets: ARRAYCOERCEEXPR[dpos[]](CONST['{1,2}'::integer[]], elem: COERCETODOMAIN[dpos](CASETESTEXPR))",
      after:
        "RESULT{targets: ARRAYCOERCEEXPR[dpos[]](CONST['{1,2}'::integer[]], elem: COERCETODOMAIN[dpos](CASETESTEXPR))}",
    },
  ],
  CollateExpr: [
    {
      sql: 'SELECT b COLLATE "C" FROM t',
      before: 'targets: COLLATEEXPR["C"](VAR[t.b])',
      after: 'SEQSCAN{targets: RELABELTYPE[text collate "C"](VAR[t.b])}',
    },
    {
      sql: "SELECT 'a' COLLATE \"C\" < 'B'",
      before:
        "targets: OPEXPR[<(text,text)](COLLATEEXPR[\"C\"](CONST['a'::text]), CONST['B'::text])",
      after: 'RESULT{targets: CONST[false]}',
    },
  ],
  'CaseExpr and CaseTestExpr': [
    {
      sql: 'SELECT CASE WHEN true THEN 1 ELSE a END FROM t',
      before: 'targets: CASEEXPR(when: CONST[true] then CONST[1], else: VAR[t.a])',
      after: 'SEQSCAN{targets: CONST[1]}',
    },
    {
      sql: 'SELECT CASE WHEN false THEN 1 / 0 ELSE a END FROM t',
      before:
        'targets: CASEEXPR(when: CONST[false] then OPEXPR[/(integer,integer)](CONST[1], CONST[0]), else: VAR[t.a])',
      after: 'SEQSCAN{targets: VAR[t.a]}',
    },
    {
      sql: 'SELECT CASE WHEN a > 5 THEN 1 / 0 ELSE a END FROM t',
      before:
        'targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[5]) then OPEXPR[/(integer,integer)](CONST[1], CONST[0]), else: VAR[t.a])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT CASE WHEN NULL THEN 1 WHEN a > 1 THEN 2 ELSE 3 END FROM t',
      before:
        'targets: CASEEXPR(when: CONST[NULL::boolean] then CONST[1], when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then CONST[2], else: CONST[3])',
      after:
        'SEQSCAN{targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then CONST[2], else: CONST[3])}',
    },
    {
      sql: 'SELECT CASE WHEN a > 1 THEN 1 WHEN true THEN 2 WHEN a > 3 THEN 1 / 0 END FROM t',
      before:
        'targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then CONST[1], when: CONST[true] then CONST[2], when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[3]) then OPEXPR[/(integer,integer)](CONST[1], CONST[0]), else: CONST[NULL::integer])',
      after:
        'SEQSCAN{targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then CONST[1], else: CONST[2])}',
    },
    {
      sql: 'SELECT CASE WHEN a > 1 THEN 1 + 1 END FROM t',
      before:
        'targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then OPEXPR[+(integer,integer)](CONST[1], CONST[1]), else: CONST[NULL::integer])',
      after:
        'SEQSCAN{targets: CASEEXPR(when: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]) then CONST[2], else: CONST[NULL::integer])}',
    },
    {
      sql: 'SELECT CASE 0 WHEN 0 THEN 1 ELSE 1 / 0 END',
      before:
        'targets: CASEEXPR(arg: CONST[0], when: OPEXPR[=(integer,integer)](CASETESTEXPR, CONST[0]) then CONST[1], else: OPEXPR[/(integer,integer)](CONST[1], CONST[0]))',
      after: 'RESULT{targets: CONST[1]}',
    },
    {
      sql: "SELECT CASE 1 WHEN a THEN 'x' ELSE 'y' END FROM t",
      before:
        "targets: CASEEXPR(arg: CONST[1], when: OPEXPR[=(integer,integer)](CASETESTEXPR, VAR[t.a]) then CONST['x'::text], else: CONST['y'::text])",
      after:
        "SEQSCAN{targets: CASEEXPR(when: OPEXPR[=(integer,integer)](CONST[1], VAR[t.a]) then CONST['x'::text], else: CONST['y'::text])}",
    },
    {
      sql: "SELECT CASE a WHEN 1 THEN 'x' ELSE 'y' END FROM t",
      before:
        "targets: CASEEXPR(arg: VAR[t.a], when: OPEXPR[=(integer,integer)](CASETESTEXPR, CONST[1]) then CONST['x'::text], else: CONST['y'::text])",
      after:
        "SEQSCAN{targets: CASEEXPR(arg: VAR[t.a], when: OPEXPR[=(integer,integer)](CASETESTEXPR, CONST[1]) then CONST['x'::text], else: CONST['y'::text])}",
    },
  ],
  'SubscriptingRef, ArrayExpr, RowExpr and MinMaxExpr': [
    {
      sql: "SELECT ('{1,2,3}'::int[])[1 + 1]",
      before:
        "targets: SUBSCRIPTINGREF(CONST['{1,2,3}'::integer[]], [OPEXPR[+(integer,integer)](CONST[1], CONST[1])])",
      after: 'RESULT{targets: CONST[2]}',
    },
    {
      sql: 'SELECT d[1 + 1] FROM t',
      before:
        'targets: SUBSCRIPTINGREF(VAR[t.d], [OPEXPR[+(integer,integer)](CONST[1], CONST[1])])',
      after: 'SEQSCAN{targets: SUBSCRIPTINGREF(VAR[t.d], [CONST[2]])}',
    },
    {
      sql: 'SELECT ARRAY[1, 1 + 1]',
      before:
        'targets: ARRAYEXPR[integer[]](CONST[1], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: "RESULT{targets: CONST['{1,2}'::integer[]]}",
    },
    {
      sql: 'SELECT ARRAY[a, 1 + 1] FROM t',
      before:
        'targets: ARRAYEXPR[integer[]](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'SEQSCAN{targets: ARRAYEXPR[integer[]](VAR[t.a], CONST[2])}',
    },
    {
      sql: "SELECT ROW(1, 'a')",
      before: "targets: ROWEXPR[record](CONST[1], CONST['a'])",
      after: "RESULT{targets: CONST['(1,a)'::record]}",
    },
    {
      sql: 'SELECT ROW(a, 1 + 1) FROM t',
      before: 'targets: ROWEXPR[record](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'SEQSCAN{targets: ROWEXPR[record](VAR[t.a], CONST[2])}',
    },
    {
      sql: 'SELECT GREATEST(1, 3, 2)',
      before: 'targets: MINMAXEXPR[greatest](CONST[1], CONST[3], CONST[2])',
      after: 'RESULT{targets: CONST[3]}',
    },
    {
      sql: 'SELECT LEAST(a, 1 + 1) FROM t',
      before:
        'targets: MINMAXEXPR[least](VAR[t.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after: 'SEQSCAN{targets: MINMAXEXPR[least](VAR[t.a], CONST[2])}',
    },
  ],
  CoalesceExpr: [
    {
      sql: 'SELECT COALESCE(1, a) FROM t',
      before: 'targets: COALESCEEXPR(CONST[1], VAR[t.a])',
      after: 'SEQSCAN{targets: CONST[1]}',
    },
    {
      sql: 'SELECT COALESCE(NULL, a, 1, a / 0) FROM t',
      before:
        'targets: COALESCEEXPR(CONST[NULL::integer], VAR[t.a], CONST[1], OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]))',
      after: 'SEQSCAN{targets: COALESCEEXPR(VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT COALESCE(NULL::int, NULL::int)',
      before: 'targets: COALESCEEXPR(CONST[NULL::integer], CONST[NULL::integer])',
      after: 'RESULT{targets: CONST[NULL::integer]}',
    },
    {
      sql: 'SELECT COALESCE(1, a / 0) FROM t',
      before: 'targets: COALESCEEXPR(CONST[1], OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]))',
      after: 'SEQSCAN{targets: CONST[1]}',
    },
    {
      sql: 'SELECT COALESCE(a, 1 / 0) FROM t',
      before: 'targets: COALESCEEXPR(VAR[t.a], OPEXPR[/(integer,integer)](CONST[1], CONST[0]))',
      raises: { while: 'planning', code: '22012' },
    },
  ],
  SQLValueFunction: [
    {
      sql: 'SELECT CURRENT_DATE',
      before: 'targets: SQLVALUEFUNCTION[CURRENT_DATE]',
      after: 'RESULT{targets: SQLVALUEFUNCTION[CURRENT_DATE]}',
    },
    {
      sql: 'SELECT CURRENT_USER',
      before: 'targets: SQLVALUEFUNCTION[CURRENT_USER]',
      after: 'RESULT{targets: SQLVALUEFUNCTION[CURRENT_USER]}',
    },
  ],
  FieldSelect: [
    {
      sql: "SELECT (ROW(1, 'a')::pair).x",
      before: "targets: FIELDSELECT[1](ROWEXPR[pair](CONST[1], CONST['a'::text]))",
      after: 'RESULT{targets: CONST[1]}',
    },
    {
      sql: "SELECT ('(1,a)'::pair).x",
      before: "targets: FIELDSELECT[1](CONST['(1,a)'::pair])",
      after: 'RESULT{targets: CONST[1]}',
    },
    {
      sql: 'SELECT (p).x FROM tp',
      before: 'targets: FIELDSELECT[1](VAR[tp.p])',
      after: 'SEQSCAN{targets: FIELDSELECT[1](VAR[tp.p])}',
    },
    // Inlining selects a field of a whole-row Var, which becomes the column's Var.
    {
      sql: 'SELECT f_tx(tpair) FROM tpair',
      before: 'targets: FUNCEXPR[f_tx(tpair)](VAR[tpair.*])',
      after: 'SEQSCAN{targets: VAR[tpair.x]}',
    },
  ],
  NullTest: [
    {
      sql: 'SELECT NULL::int IS NULL',
      before: 'targets: NULLTEST[IS NULL](CONST[NULL::integer])',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: 'SELECT a IS NULL FROM t',
      before: 'targets: NULLTEST[IS NULL](VAR[t.a])',
      after: 'SEQSCAN{targets: NULLTEST[IS NULL](VAR[t.a])}',
    },
    {
      sql: 'SELECT ROW(a, NULL) IS NULL FROM t',
      before: 'targets: NULLTEST[IS NULL row](ROWEXPR[record](VAR[t.a], CONST[NULL::unknown]))',
      after: 'SEQSCAN{targets: NULLTEST[IS NULL](VAR[t.a])}',
    },
    {
      sql: 'SELECT ROW(a, 1) IS NULL FROM t',
      before: 'targets: NULLTEST[IS NULL row](ROWEXPR[record](VAR[t.a], CONST[1]))',
      after: 'SEQSCAN{targets: CONST[false]}',
    },
    {
      sql: 'SELECT ROW(a, b) IS NOT NULL FROM t',
      before: 'targets: NULLTEST[IS NOT NULL row](ROWEXPR[record](VAR[t.a], VAR[t.b]))',
      after:
        'SEQSCAN{targets: BOOLEXPR[and](NULLTEST[IS NOT NULL](VAR[t.a]), NULLTEST[IS NOT NULL](VAR[t.b]))}',
    },
  ],
  BooleanTest: [
    {
      sql: 'SELECT NULL::bool IS UNKNOWN',
      before: 'targets: BOOLEANTEST[IS UNKNOWN](CONST[NULL::boolean])',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: 'SELECT (1 > 2) IS NOT FALSE',
      before: 'targets: BOOLEANTEST[IS NOT FALSE](OPEXPR[>(integer,integer)](CONST[1], CONST[2]))',
      after: 'RESULT{targets: CONST[false]}',
    },
    {
      sql: 'SELECT c IS TRUE FROM t',
      before: 'targets: BOOLEANTEST[IS TRUE](VAR[t.c])',
      after: 'SEQSCAN{targets: BOOLEANTEST[IS TRUE](VAR[t.c])}',
    },
  ],
  CoerceToDomain: [
    {
      sql: 'SELECT a::dfree FROM t',
      before: 'targets: COERCETODOMAIN[dfree](VAR[t.a])',
      after: 'SEQSCAN{targets: RELABELTYPE[dfree](VAR[t.a])}',
    },
    {
      sql: 'SELECT a::dpos FROM t',
      before: 'targets: COERCETODOMAIN[dpos](VAR[t.a])',
      after: 'SEQSCAN{targets: COERCETODOMAIN[dpos](VAR[t.a])}',
    },
    {
      sql: 'SELECT 1::dpos',
      before: 'targets: COERCETODOMAIN[dpos](CONST[1])',
      after: 'RESULT{targets: COERCETODOMAIN[dpos](CONST[1])}',
    },
    {
      sql: 'SELECT 0::dpos',
      before: 'targets: COERCETODOMAIN[dpos](CONST[0])',
      after: 'RESULT{targets: COERCETODOMAIN[dpos](CONST[0])}',
      raises: { while: 'executing', code: '23514' },
    },
  ],
  PlaceHolderVar: [
    {
      sql: 'SELECT s.k FROM t LEFT JOIN (SELECT COALESCE(t2.a, 1 + 1) AS k FROM t t2) s ON t.a = s.k',
      before:
        'targets: VAR[s.k]; join: OPEXPR[=(integer,integer)](VAR[t.a], VAR[s.k]) | from s: targets: COALESCEEXPR(VAR[t2.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after:
        'HASHJOIN{targets: VAR[INNER.2]}(SEQSCAN{targets: VAR[t.a], VAR[t.b], VAR[t.c], VAR[t.d]}, HASH{}(SEQSCAN{targets: VAR[t2.a], COALESCEEXPR(VAR[t2.a], CONST[2])}))',
    },
  ],
  ConvertRowtypeExpr: [
    {
      sql: 'SELECT c::parent FROM ONLY child c',
      before: 'targets: CONVERTROWTYPEEXPR[parent](VAR[c.*])',
      after: 'SEQSCAN{targets: CONVERTROWTYPEEXPR[parent](VAR[c.*])}',
    },
    {
      sql: 'SELECT g::child::parent FROM grandchild g',
      before: 'targets: CONVERTROWTYPEEXPR[parent](CONVERTROWTYPEEXPR[child](VAR[g.*]))',
      after: 'SEQSCAN{targets: CONVERTROWTYPEEXPR[parent](VAR[g.*])}',
    },
    {
      sql: 'SELECT ROW(1)::child::parent',
      before: 'targets: CONVERTROWTYPEEXPR[parent](ROWEXPR[child](CONST[1]))',
      after: "RESULT{targets: CONST['(1)'::parent]}",
    },
  ],
  'never folded': [
    {
      sql: 'SELECT ROW(1, 2) < ROW(1, 3)',
      before:
        'targets: ROWCOMPAREEXPR{cmptype=1 opnos=(o 97 97) opfamilies=(o 1976 1976) inputcollids=(o 0 0) largs=(CONST[1], CONST[2]) rargs=(CONST[1], CONST[3])}',
      after:
        'RESULT{targets: ROWCOMPAREEXPR{cmptype=1 opnos=(o 97 97) opfamilies=(o 1976 1976) inputcollids=(o 0 0) largs=(CONST[1], CONST[2]) rargs=(CONST[1], CONST[3])}}',
    },
    {
      sql: 'SELECT ROW(1, 2) = ROW(1, 2)',
      before:
        'targets: BOOLEXPR[and](OPEXPR[=(integer,integer)](CONST[1], CONST[1]), OPEXPR[=(integer,integer)](CONST[2], CONST[2]))',
      after: 'RESULT{targets: CONST[true]}',
    },
    {
      sql: "SELECT xmlconcat('<a/>', '<b/>')",
      before:
        "targets: XMLEXPR{op=0 name=<> named_args=<> arg_names=<> args=(CONST['<a/>'::xml], CONST['<b/>'::xml]) xmloption=0 indent=false type=142 typmod=-1}",
      after:
        "RESULT{targets: XMLEXPR{op=0 name=<> named_args=<> arg_names=<> args=(CONST['<a/>'::xml], CONST['<b/>'::xml]) xmloption=0 indent=false type=142 typmod=-1}}",
    },
    {
      sql: 'SELECT JSON_SCALAR(1 + 1)',
      before:
        'targets: JSONCONSTRUCTOREXPR{type=6 args=(OPEXPR[+(integer,integer)](CONST[1], CONST[1])) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=false unique=false}',
      after:
        'RESULT{targets: JSONCONSTRUCTOREXPR{type=6 args=(CONST[2]) func=<> coercion=<> returning=JSONRETURNING{format=JSONFORMAT{format_type=1 encoding=0} typid=114 typmod=-1} absent_on_null=false unique=false}}',
    },
    {
      sql: 'SELECT b IS JSON FROM t',
      before: 'targets: JSONISPREDICATE{expr=VAR[t.b] format=<> item_type=0 unique_keys=false}',
      after:
        'SEQSCAN{targets: JSONISPREDICATE{expr=VAR[t.b] format=<> item_type=0 unique_keys=false}}',
    },
    {
      sql: "SELECT JSON_VALUE(jsonb '{\"a\":1}', '$.a')",
      before:
        'targets: JSONEXPR{op=2 column_name=<> formatted_expr=CONST[\'{"a": 1}\'::jsonb] format=JSONFORMAT{format_type=0 encoding=0} path_spec=CONST[\'$."a"\'::jsonpath] returning=JSONRETURNING{format=JSONFORMAT{format_type=0 encoding=0} typid=25 typmod=-1} passing_names=<> passing_values=<> on_empty=JSONBEHAVIOR{btype=0 expr=CONST[NULL::integer] coerce=true} on_error=JSONBEHAVIOR{btype=0 expr=CONST[NULL::integer] coerce=true} use_io_coercion=false use_json_coercion=false wrapper=0 omit_quotes=true collation=100}',
      after:
        'RESULT{targets: JSONEXPR{op=2 column_name=<> formatted_expr=CONST[\'{"a": 1}\'::jsonb] format=JSONFORMAT{format_type=0 encoding=0} path_spec=CONST[\'$."a"\'::jsonpath] returning=JSONRETURNING{format=JSONFORMAT{format_type=0 encoding=0} typid=25 typmod=-1} passing_names=<> passing_values=<> on_empty=JSONBEHAVIOR{btype=0 expr=CONST[NULL::integer] coerce=true} on_error=JSONBEHAVIOR{btype=0 expr=CONST[NULL::integer] coerce=true} use_io_coercion=false use_json_coercion=false wrapper=0 omit_quotes=true collation=100}}',
    },
  ],
  'confirmed wrong answers': [
    {
      sql: 'SELECT (SELECT (x / 0 = 1) OR true FROM generate_series(1, 1) x)',
      before:
        'targets: SUBLINK[EXPR] | sublink 1: targets: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[x.x], CONST[0]), CONST[1]), CONST[true]) | sublink 1: from x: functions FUNCEXPR[generate_series(integer,integer)](CONST[1], CONST[1])',
      after:
        'RESULT{targets: PARAM[exec 0]; init: SUBPLAN[EXPR plan 1]} | plan 1: FUNCTIONSCAN{targets: CONST[true]; functions: FUNCEXPR[generate_series(integer,integer)](CONST[1], CONST[1])}',
      rows: [[true]],
    },
    {
      sql: 'SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY CASE WHEN true THEN 1 ELSE x END LIMIT 1)',
      before:
        "targets: SUBLINK[EXPR] | sublink 1: targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]); sort: CASEEXPR(when: CONST[true] then CONST[1], else: VAR[x.x]); limit: FUNCEXPR[int8(integer)](CONST[1]) | sublink 1: from x: functions FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])",
      after:
        "RESULT{targets: PARAM[exec 0]; init: SUBPLAN[EXPR plan 1]} | plan 1: LIMIT{targets: VAR[OUTER.1], junk CONST[1]; limit: CONST['1'::bigint]}(FUNCTIONSCAN{targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]), junk CONST[1]; functions: FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])})",
      rows: [[10]],
    },
    {
      sql: 'SELECT (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY COALESCE(1, x) LIMIT 1)',
      before:
        "targets: SUBLINK[EXPR] | sublink 1: targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]); sort: COALESCEEXPR(CONST[1], VAR[x.x]); limit: FUNCEXPR[int8(integer)](CONST[1]) | sublink 1: from x: functions FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])",
      after:
        "RESULT{targets: PARAM[exec 0]; init: SUBPLAN[EXPR plan 1]} | plan 1: LIMIT{targets: VAR[OUTER.1], junk CONST[1]; limit: CONST['1'::bigint]}(FUNCTIONSCAN{targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]), junk CONST[1]; functions: FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])})",
      rows: [[10]],
    },
    {
      sql: 'SELECT (SELECT 1 / (x - 1) FROM (VALUES (1)) v(x) LIMIT 0)',
      before:
        'targets: SUBLINK[EXPR] | sublink 1: targets: OPEXPR[/(integer,integer)](CONST[1], OPEXPR[-(integer,integer)](VAR[v.x], CONST[1])); limit: FUNCEXPR[int8(integer)](CONST[0]) | sublink 1: from v: targets: VAR[*VALUES*.column1] | sublink 1: from v: from *VALUES*: values (CONST[1])',
      raises: { while: 'planning', code: '22012' },
    },
    // With a sort to do, every row's output is computed before the limit applies.
    {
      sql: 'SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY x LIMIT 1',
      before:
        "targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]); sort: VAR[x.x]; limit: FUNCEXPR[int8(integer)](CONST[1]) | from x: functions FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])",
      after:
        "LIMIT{limit: CONST['1'::bigint]}(SORT{sort: VAR[x.x] <(integer,integer)}(FUNCTIONSCAN{targets: OPEXPR[/(integer,integer)](CONST[10], VAR[x.x]), junk VAR[x.x]; functions: FUNCEXPR[generate_series(integer,integer,integer)](CONST[1], CONST[0], CONST['-1'::integer])}))",
      raises: { while: 'executing', code: '22012' },
    },
    {
      sql: 'SELECT (a / 0 = 1) OR true FROM t',
      before:
        'targets: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]), CONST[true])',
      after: 'SEQSCAN{targets: CONST[true]}',
      rows: [[true]],
    },
    {
      sql: 'SELECT a FROM t WHERE (a / 0 = 1) OR true',
      before:
        'targets: VAR[t.a]; where: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](VAR[t.a], CONST[0]), CONST[1]), CONST[true])',
      after: 'SEQSCAN{targets: VAR[t.a]}',
      rows: [[5]],
    },
  ],
  'planner steps around the pass': [
    // A one-row VALUES is pulled up, so its column is a constant.
    {
      sql: 'SELECT x + 1 FROM (VALUES (1)) v(x)',
      before:
        'targets: OPEXPR[+(integer,integer)](VAR[v.x], CONST[1]) | from v: targets: VAR[*VALUES*.column1] | from v: from *VALUES*: values (CONST[1])',
      after: 'RESULT{targets: CONST[2]}',
    },
    {
      sql: 'SELECT x + 1 FROM (VALUES (1 + 1), (2)) v(x)',
      before:
        'targets: OPEXPR[+(integer,integer)](VAR[v.x], CONST[1]) | from v: targets: VAR[*VALUES*.column1] | from v: from *VALUES*: values (OPEXPR[+(integer,integer)](CONST[1], CONST[1])), (CONST[2])',
      after:
        'VALUESSCAN{targets: OPEXPR[+(integer,integer)](VAR[*VALUES*.column1], CONST[1]); values: (CONST[2]), (CONST[2])}',
    },
    {
      sql: 'SELECT x + 1 FROM (VALUES (1)) v(x) WHERE x = 1 ORDER BY x',
      before:
        'targets: OPEXPR[+(integer,integer)](VAR[v.x], CONST[1]); where: OPEXPR[=(integer,integer)](VAR[v.x], CONST[1]); sort: VAR[v.x] | from v: targets: VAR[*VALUES*.column1] | from v: from *VALUES*: values (CONST[1])',
      after: 'RESULT{targets: CONST[2], junk CONST[1]}',
    },
    {
      sql: 'SELECT 1 / (x - 1) FROM (VALUES (1)) v(x) LIMIT 0',
      before:
        'targets: OPEXPR[/(integer,integer)](CONST[1], OPEXPR[-(integer,integer)](VAR[v.x], CONST[1])); limit: FUNCEXPR[int8(integer)](CONST[0]) | from v: targets: VAR[*VALUES*.column1] | from v: from *VALUES*: values (CONST[1])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT a FROM t ORDER BY 1 + 1',
      before: 'targets: VAR[t.a]; sort: OPEXPR[+(integer,integer)](CONST[1], CONST[1])',
      after: 'SEQSCAN{targets: VAR[t.a], junk CONST[2]}',
    },
    {
      sql: 'SELECT a FROM t ORDER BY CASE WHEN 1 > 2 THEN 1 ELSE a END',
      before:
        'targets: VAR[t.a]; sort: CASEEXPR(when: OPEXPR[>(integer,integer)](CONST[1], CONST[2]) then CONST[1], else: VAR[t.a])',
      after: 'SORT{sort: VAR[t.a] <(integer,integer)}(SEQSCAN{targets: VAR[t.a], junk VAR[t.a]})',
    },
    {
      sql: 'SELECT a FROM t ORDER BY COALESCE(1, a), a + 0',
      before:
        'targets: VAR[t.a]; sort: COALESCEEXPR(CONST[1], VAR[t.a]), OPEXPR[+(integer,integer)](VAR[t.a], CONST[0])',
      after:
        'SORT{targets: VAR[OUTER.1], junk CONST[1], junk VAR[OUTER.3]; sort: OPEXPR[+(integer,integer)](VAR[t.a], CONST[0]) <(integer,integer)}(SEQSCAN{targets: VAR[t.a], junk CONST[1], junk OPEXPR[+(integer,integer)](VAR[t.a], CONST[0])})',
    },
    // The equality makes the sort key redundant.
    {
      sql: 'SELECT a FROM t WHERE a = 1 ORDER BY a',
      before:
        'targets: VAR[t.a]; where: OPEXPR[=(integer,integer)](VAR[t.a], CONST[1]); sort: VAR[t.a]',
      after: 'SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[=(integer,integer)](VAR[t.a], CONST[1])}',
    },
    {
      sql: 'SELECT a FROM t WHERE (a > 1) OR NULL',
      before:
        'targets: VAR[t.a]; where: BOOLEXPR[or](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), CONST[NULL::boolean])',
      after: 'SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1])}',
    },
    // The conjunct common to both arms is factored out of a qual, not out of a target.
    {
      sql: "SELECT a FROM t WHERE (a > 1 AND c) OR (a > 1 AND b = 'x')",
      before:
        "targets: VAR[t.a]; where: BOOLEXPR[or](BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), VAR[t.c]), BOOLEXPR[and](OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[=(text,text)](VAR[t.b], CONST['x'::text])))",
      after:
        "SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[>(integer,integer)](VAR[t.a], CONST[1]), BOOLEXPR[or](VAR[t.c], OPEXPR[=(text,text)](VAR[t.b], CONST['x'::text]))}",
    },
    {
      sql: 'SELECT a FROM t WHERE 1 > 2',
      before: 'targets: VAR[t.a]; where: OPEXPR[>(integer,integer)](CONST[1], CONST[2])',
      after: 'RESULT{targets: VAR[t.a]; one-time: CONST[false]}',
    },
    // Two constants equated to one column gate the scan off.
    {
      sql: 'SELECT a FROM t WHERE a = 1 AND a = 2',
      before:
        'targets: VAR[t.a]; where: BOOLEXPR[and](OPEXPR[=(integer,integer)](VAR[t.a], CONST[1]), OPEXPR[=(integer,integer)](VAR[t.a], CONST[2]))',
      after: 'RESULT{targets: VAR[t.a]; one-time: CONST[false]}',
    },
    // Quals run cheapest first.
    {
      sql: 'SELECT a FROM t WHERE 1 / (a - 5) > 0 AND a > 5',
      before:
        'targets: VAR[t.a]; where: BOOLEXPR[and](OPEXPR[>(integer,integer)](OPEXPR[/(integer,integer)](CONST[1], OPEXPR[-(integer,integer)](VAR[t.a], CONST[5])), CONST[0]), OPEXPR[>(integer,integer)](VAR[t.a], CONST[5]))',
      after:
        'SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[>(integer,integer)](VAR[t.a], CONST[5]), OPEXPR[>(integer,integer)](OPEXPR[/(integer,integer)](CONST[1], OPEXPR[-(integer,integer)](VAR[t.a], CONST[5])), CONST[0])}',
    },
    {
      sql: 'SELECT a FROM t WHERE (1 / 0 = 1) OR true',
      before:
        'targets: VAR[t.a]; where: BOOLEXPR[or](OPEXPR[=(integer,integer)](OPEXPR[/(integer,integer)](CONST[1], CONST[0]), CONST[1]), CONST[true])',
      raises: { while: 'planning', code: '22012' },
    },
    {
      sql: 'SELECT a FROM t WHERE a IN (SELECT 1 + 1)',
      before:
        'targets: VAR[t.a]; where: SUBLINK[ANY](OPEXPR[=(integer,integer)](VAR[t.a], PARAM[sublink 1])) | sublink 1: targets: OPEXPR[+(integer,integer)](CONST[1], CONST[1])',
      after: 'SEQSCAN{targets: VAR[t.a]; filter: OPEXPR[=(integer,integer)](VAR[t.a], CONST[2])}',
    },
    {
      sql: 'SELECT 1 FROM t JOIN t t2 ON t.a = t2.a + (1 + 1)',
      before:
        'targets: CONST[1]; join: OPEXPR[=(integer,integer)](VAR[t.a], OPEXPR[+(integer,integer)](VAR[t2.a], OPEXPR[+(integer,integer)](CONST[1], CONST[1])))',
      after:
        'MERGEJOIN{targets: CONST[1]}(SORT{sort: VAR[t.a] <(integer,integer)}(SEQSCAN{targets: VAR[t.a]}), SORT{sort: OPEXPR[+(integer,integer)](VAR[t2.a], CONST[2]) <(integer,integer)}(SEQSCAN{targets: VAR[t2.a], junk OPEXPR[+(integer,integer)](VAR[t2.a], CONST[2])}))',
    },
    {
      sql: 'SELECT a FROM t LIMIT 1 + 1 OFFSET 2 - 2',
      before:
        'targets: VAR[t.a]; limit: FUNCEXPR[int8(integer)](OPEXPR[+(integer,integer)](CONST[1], CONST[1])); offset: FUNCEXPR[int8(integer)](OPEXPR[-(integer,integer)](CONST[2], CONST[2]))',
      after:
        "LIMIT{limit: CONST['2'::bigint]; offset: CONST['0'::bigint]}(SEQSCAN{targets: VAR[t.a]})",
    },
    {
      sql: 'SELECT a FROM t LIMIT NULL',
      before: 'targets: VAR[t.a]; limit: CONST[NULL::bigint]',
      after: 'SEQSCAN{targets: VAR[t.a]}',
    },
    {
      sql: 'SELECT sum(a) FROM t HAVING sum(a) > 1 + 1',
      before:
        'targets: AGGREF[sum(integer)](VAR[t.a]); having: OPEXPR[>(bigint,integer)](AGGREF[sum(integer)](VAR[t.a]), OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after:
        'AGG{targets: AGGREF[sum(integer)](VAR[OUTER.1]); filter: OPEXPR[>(bigint,integer)](AGGREF[sum(integer)](VAR[OUTER.1]), CONST[2])}(SEQSCAN{targets: VAR[t.a], VAR[t.b], VAR[t.c], VAR[t.d]})',
    },
    // A HAVING clause without aggregates moves to WHERE.
    {
      sql: 'SELECT a FROM t GROUP BY a HAVING 1 > 2',
      before: 'targets: VAR[*GROUP*.a]; having: OPEXPR[>(integer,integer)](CONST[1], CONST[2])',
      after: 'AGG{}(RESULT{targets: VAR[t.a]; one-time: CONST[false]})',
    },
    {
      sql: 'SELECT * FROM generate_series(1, 1 + 1) g',
      before:
        'targets: VAR[g.g] | from g: functions FUNCEXPR[generate_series(integer,integer)](CONST[1], OPEXPR[+(integer,integer)](CONST[1], CONST[1]))',
      after:
        'FUNCTIONSCAN{targets: VAR[g.g]; functions: FUNCEXPR[generate_series(integer,integer)](CONST[1], CONST[2])}',
    },
  ],
}

let pg: PGlite

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(setup)
})

afterAll(async () => {
  await pg.close()
})

function outcomeOf(entry: Entry): OracleRun['outcome'] {
  if (entry.raises === undefined) return 'rows'
  return entry.raises.while === 'planning' ? 'planning-error' : 'execution-error'
}

describe.each(Object.entries(corpus))('%s', (_, entries) => {
  it.each(entries)('$sql', async (entry) => {
    const run = await runOracle(
      pg,
      entry.sql,
      entry.params ? { params: entry.params, generic: entry.generic === true } : {},
    )
    expect(run.outcome).toBe(outcomeOf(entry))
    if (run.outcome === 'analysis-error') return
    expect(writeNodeString(run.rewritten.tree)).toBe(run.rewritten.text)
    expect(await renderQueryTree(pg, run.query)).toBe(entry.before)
    if (run.outcome === 'planning-error') {
      expect(run.error.code).toBe(entry.raises?.code)
      expect(entry.after).toBeUndefined()
      return
    }
    expect(writeNodeString(run.plan.tree)).toBe(run.plan.text)
    expect(await renderPlanTree(pg, run.statement)).toBe(entry.after)
    if (run.outcome === 'execution-error') expect(run.error.code).toBe(entry.raises?.code)
    else if (entry.rows !== undefined) expect(run.rows).toEqual(entry.rows)
  })
})

describe('runner', () => {
  it('reports an error raised before anything was printed', async () => {
    const run = await runOracle(pg, 'SELECT nosuch FROM t')
    expect(run).toMatchObject({ outcome: 'analysis-error', error: { code: '42703' } })
  })

  it('runs setup with nothing printed before the statement', async () => {
    const run = await runOracle(pg, 'SELECT k FROM oracle_setup', {
      setup: 'CREATE TABLE oracle_setup (k int); INSERT INTO oracle_setup VALUES (7)',
    })
    expect(run).toMatchObject({ outcome: 'rows', rows: [[7]] })
  })

  // An immutable SQL function with constant arguments is executed while planning, before
  // inlining is tried, and its body's own trees are printed too, before the statement's plan.
  it("takes the statement's own trees among those of statements it runs", async () => {
    const run = await runOracle(pg, 'SELECT f_add1(41)')
    if (run.outcome !== 'rows') throw new Error(run.outcome)
    expect(await renderQueryTree(pg, run.query)).toBe(
      'targets: FUNCEXPR[f_add1(integer)](CONST[41])',
    )
    expect(await renderPlanTree(pg, run.statement)).toBe('RESULT{targets: CONST[42]}')
    expect(run.rows).toEqual([[42]])
  })

  it('refuses a statement whose plan another printed plan could be', async () => {
    await expect(runOracle(pg, 'SELECT f_add1(41) AS "?column?"')).rejects.toThrow(
      new OracleRefusal('statement printed 2 plans with its own target names'),
    )
  })
})

describe('extractors', () => {
  it('pairs sort keys, SubLinks and init plans with the parsed expressions', async () => {
    const run = await runOracle(
      pg,
      'SELECT a, (SELECT 1 + 1) FROM t WHERE c ORDER BY a + 0 DESC NULLS LAST, b LIMIT 3',
    )
    if (run.outcome !== 'rows') throw new Error(run.outcome)
    const query = queryExpressions(run.query)
    expect(query.targets.map((target) => [target.resno, target.name, target.junk])).toEqual([
      [1, 'a', false],
      [2, '?column?', false],
      [3, null, true],
      [4, null, true],
    ])
    expect(query.sortKeys.map((key) => [key.target.resno, key.nullsFirst])).toEqual([
      [3, false],
      [4, false],
    ])
    expect(query.subLinks.map((link) => link.id)).toEqual([1])
    const plan = planExpressions(run.statement)
    expect(plan.root.node.name).toBe('LIMIT')
    expect(plan.root.initPlans).toHaveLength(1)
    expect(plan.subplans).toHaveLength(1)
    const sort = plan.root.children[0]!
    expect(sort.node.name).toBe('SORT')
    expect(sort.sortKeys.map((key) => [key.column, key.nullsFirst])).toEqual([
      [3, false],
      [4, false],
    ])
    const planScope = { kind: 'plan', rangeTable: plan.rangeTable } as const
    const queryScope = { kind: 'query', queries: query.scopes } as const
    expect(
      await renderExpressions(pg, [
        ...sort.sortKeys.map((key) => ({ expr: key.expr, scope: planScope })),
        { expr: query.sortKeys[0]!.target.expr, scope: queryScope },
      ]),
    ).toEqual([
      'OPEXPR[+(integer,integer)](VAR[t.a], CONST[0])',
      'VAR[t.b]',
      'OPEXPR[+(integer,integer)](VAR[t.a], CONST[0])',
    ])
    expect(nodesNamed(run.plan.tree, 'SUBPLAN')).toHaveLength(1)
  })
})

describe('node strings', () => {
  it('reads every value form and writes it back unchanged', () => {
    const source =
      '{SAMPLE :none <> :negative -1 :name \\-1 :empty "" :colon :x :nodes ({A :x 1} {B}) ' +
      ':array ( 1 2) :empty_array () :ints (i 1 -2) :oids (o 23) :xids (x 7) :set (b) ' +
      ':members (b 3 8) :strings ("a\\ b" "\\"q" "") :datum 4 [ 1 0 0 0 ] :pointer 0 [ ] ' +
      ':float 1.5 :flag true :escaped \\(\\{\\}\\)\\\\}'
    const tree = parseNodeString(source)
    expect(writeNodeString(tree)).toBe(source)
    if (!isNode(tree, 'SAMPLE')) throw new Error('not a SAMPLE')
    expect(field(tree, 'none')).toEqual({ kind: 'null' })
    expect(intField(tree, 'negative')).toBe(-1)
    expect(stringField(tree, 'name')).toBe('-1')
    expect(stringField(tree, 'empty')).toBe('')
    expect(stringField(tree, 'colon')).toBe(':x')
    expect(listField(tree, 'nodes').map((node) => node.name)).toEqual(['A', 'B'])
    expect(field(tree, 'array')).toMatchObject({
      form: 'array',
      items: [{ raw: '1' }, { raw: '2' }],
    })
    expect(field(tree, 'empty_array')).toEqual({ kind: 'list', form: 'array', items: [] })
    expect(field(tree, 'ints')).toEqual({ kind: 'list', form: 'int', items: [1, -2] })
    expect(field(tree, 'oids')).toEqual({ kind: 'list', form: 'oid', items: [23] })
    expect(field(tree, 'xids')).toEqual({ kind: 'list', form: 'xid', items: [7] })
    expect(field(tree, 'set')).toEqual({ kind: 'list', form: 'bitmapset', items: [] })
    expect(field(tree, 'members')).toEqual({ kind: 'list', form: 'bitmapset', items: [3, 8] })
    const strings = field(tree, 'strings')
    if (strings.kind !== 'list' || strings.form !== 'nodes') throw new Error('not a List')
    expect(strings.items.map((item) => tokenStringNode(item))).toEqual(['a b', '"q', ''])
    expect(field(tree, 'datum')).toEqual({ kind: 'datum', length: 4, bytes: [1, 0, 0, 0] })
    expect(field(tree, 'pointer')).toEqual({ kind: 'datum', length: 0, bytes: [] })
    expect(tokenString(field(tree, 'escaped'))).toBe('({})\\')
  })

  it('keeps the bare words written before the first field', () => {
    const tree = parseNodeString('{A_EXPR ANY :name ("=") :lexpr <> :rexpr <> :location -1}')
    expect(tree).toMatchObject({ kind: 'node', name: 'A_EXPR', flags: ['ANY'] })
    expect(writeNodeString(tree)).toBe('{A_EXPR ANY :name ("=") :lexpr <> :rexpr <> :location -1}')
  })

  it.each([
    ['{X :a}', 'unexpected } at offset 5'],
    ['{X :a 1 2}', 'expected a field or } at offset 8 in X, found 2'],
    ['{X :a 1 :a 2}', 'bad or repeated field :a at offset 8'],
    ['{X :a 1', 'input ends where } belongs'],
    ['{X :a 1} {Y}', 'trailing input at offset 9: {'],
    ['{X :a \\', 'dangling backslash at offset 6'],
    ['{:a 1}', 'expected a node name at offset 1, found :a'],
    ['(i 1 x)', 'expected an integer at offset 5, found x'],
  ])('fails loudly on %s', (source, message) => {
    expect(() => parseNodeString(source)).toThrow(new NodeStringError(message))
  })
})

describe('wrapped dumps', () => {
  it('rejoins a token cut at the wrap width when only that reading parses', () => {
    const dump = `{X :f\n"${'a'.repeat(77)}\n${'a'.repeat(3)}"}\n`
    const { source, value } = parseNodeDump(dump)
    expect(source).toBe(`{X :f "${'a'.repeat(80)}"}`)
    if (!isNode(value, 'X')) throw new Error('not an X')
    expect(tokenStringNode(field(value, 'f'))).toBe('a'.repeat(80))
  })

  it('refuses a wrap that two readings parse', () => {
    const dump = `(${'1'.repeat(77)}\n${'1'.repeat(3)})\n`
    expect(() => parseNodeDump(dump)).toThrow(
      new NodeStringError('node dump has 2 readings that parse'),
    )
  })

  it.each([
    ['{X}', 'node dump does not end with a newline'],
    [`{X :f ${'a'.repeat(80)}}\n${'b'}\n`, 'node dump line 1 is longer than 78 bytes'],
    ['{X :f \uFFFD}\n', 'node dump holds a replacement character: a wrap cut a UTF-8 sequence'],
  ])('fails loudly on %j', (dump, message) => {
    expect(() => parseNodeDump(dump)).toThrow(new NodeStringError(message))
  })

  it.each([
    ['(((', '('.repeat(63)],
    ['é', 'é'.repeat(31)],
    ['a b(c)', 'a b(c)'],
  ])('reads a target named %s from a real dump', async (_, name) => {
    const run = await runOracle(pg, `SELECT 1 AS "${name}"`)
    if (run.outcome !== 'rows') throw new Error(run.outcome)
    const entry = listField(run.query, 'targetList')[0]!
    expect(stringField(entry, 'resname')).toBe(name)
    expect(writeNodeString(run.plan.tree)).toBe(run.plan.text)
    const target = nodeField(entry, 'expr')
    expect(target?.name).toBe('CONST')
  })
})
