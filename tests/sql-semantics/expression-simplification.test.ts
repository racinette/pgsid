import { PGlite } from '@electric-sql/pglite'
import { loadModule, parseSync } from 'libpg-query'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DomainInfo } from '../../src/catalog/types.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { bindCatalogValue, type CheckColumn } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  catalogSimplificationFacts,
  irType,
  noEngine,
  plannerSupportHandling,
  rangeBoundOperators,
  simplifiedByOrigin,
  simplifiedNodes,
  simplifyExpression,
  type ConstantEngine,
  type PlanningError,
  type EngineAnswer,
  type IrNode,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../../src/sql-semantics/expression-simplification.js'
import type { SqlExpression } from '../../src/sql-semantics/expressions.js'
import {
  executableByEveryone,
  snapshotRoutineResolver,
  type RoutineFacts,
  type RoutineResolver,
} from '../../src/sql-semantics/sql-function-bodies.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'
import {
  compareShapes,
  constMatchesRuntime,
  constValue,
  pgShape,
  type ComputedPair,
  planColumnName,
  planTargetExpression,
  readCatalog,
  readCollations,
  simplifiedShape,
  statedCollations,
} from '../support/planner-oracle/compare.js'
import { readOracleCorpus, type CorpusEntry } from '../support/planner-oracle/corpus-source.js'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { plannedExpression } from '../../src/query/planned-expression.js'
import { evaluateBound, evaluatorError } from '../../src/query/expression-evaluation.js'
import {
  builtinCallables,
  builtinRangeType,
  functionMetadata,
  operatorMetadata,
} from '../../src/postgres/builtins/inventory.js'
import { callableIdentity } from '../../src/postgres/builtins/catalog.js'
import { PG18_RANGE_TYPES } from '../../src/postgres/builtins/type-ranges.generated.js'
import {
  planExpressions,
  queryExpressions,
  type PlanNodeExpressions,
} from '../support/planner-oracle/extract.js'
import type { PgNode } from '../support/planner-oracle/node-string.js'
import { runOracle } from '../support/planner-oracle/run.js'

// Each statement is bound, its expressions simplified, and the simplified trees compared with the
// plan PostgreSQL makes of the same statement in PGlite: the outermost query's output columns,
// written ones and the hidden ones ORDER BY adds, and its WHERE, LIMIT and OFFSET where nothing
// the planner does after this pass rewrites them. Each subquery is planned on its own and not
// followed. A plan node's references to its child's columns are replaced by the child's
// expressions before comparing, which undoes the planner's final renumbering.

const corpus = readOracleCorpus(fileURLToPath(new URL('./planner-oracle.test.ts', import.meta.url)))

// Statements for rules the corpus does not reach.
const handWritten: readonly string[] = [
  'SELECT true = c FROM t',
  'SELECT false <> c FROM t',
  'SELECT NOT (c = true) FROM t',
  // A boolean the parser computes from a literal is the Const side of the equality.
  "SELECT c = 'true' FROM t",
  "SELECT 'f' <> c FROM t",
  'SELECT (a > 1) OR NOT (c AND a < 0) FROM t',
  'SELECT (a > 1) AND NULL AND NULL FROM t',
  'SELECT false OR NULL',
  'SELECT true AND NULL',
  'SELECT (a > 1) OR (c OR false) FROM t',
  'SELECT a + NULL::int FROM t',
  'SELECT abs(NULL::int)',
  'SELECT a IS DISTINCT FROM NULL::int FROM t',
  'SELECT NOT (a IS DISTINCT FROM 1) FROM t',
  'SELECT 1 IS NULL',
  'SELECT ROW(1, 2) IS NOT NULL',
  'SELECT ROW(NULL, a) IS NOT NULL FROM t',
  'SELECT ROW(a, b) IS NULL FROM t',
  'SELECT a IN (1) FROM t',
  'SELECT a IN (1, a) FROM t',
  'SELECT a NOT IN (1, 2) FROM t',
  'SELECT NOT (a IN (1, 2)) FROM t',
  'SELECT a IN (NULL, 1) FROM t',
  'SELECT c IN (true) FROM t',
  'SELECT NOT (c IS NOT FALSE) FROM t',
  'SELECT NOT (c IS UNKNOWN) FROM t',
  'SELECT NOT (NOT (a > 1)) FROM t',
  'SELECT COALESCE(a, NULL, 2) FROM t',
  'SELECT COALESCE(NULL::int, a) FROM t',
  'SELECT GREATEST(a, NULL) FROM t',
  'SELECT nullif(1, NULL)',
  'SELECT nullif(a, b::int) FROM t',
  'SELECT CASE NULL::int WHEN 1 THEN 1 ELSE 2 END',
  'SELECT CASE 1 WHEN 2 THEN a WHEN 1 THEN 3 ELSE 4 END FROM t',
  'SELECT CASE WHEN c THEN 1 WHEN false THEN 2 END FROM t',
  'SELECT CASE WHEN c THEN a > 1 ELSE NULL END FROM t',
  'SELECT CASE WHEN false THEN c ELSE NOT c END FROM t',
  'SELECT a BETWEEN 1 AND 2 FROM t',
  'SELECT a NOT BETWEEN 1 AND 2 FROM t',
  "SELECT ('1'::text)::int",
  "SELECT ('t'::text)::bool",
  'SELECT (b)::int FROM t',
  "SELECT '2020-01-01'::text::date",
  'SELECT b::varchar FROM t',
  'SELECT a::int8 FROM t',
  'SELECT a::int8 + NULL FROM t',
  'SELECT ARRAY[a, NULL] FROM t',
  'SELECT ARRAY[[1, 2], [3, 4]]',
  'SELECT d[NULL] FROM t',
  'SELECT (ROW(1, 2) < ROW(1, a)) FROM t',
  'SELECT random() > 2 OR true',
  'SELECT a = ANY(ARRAY[NULL::int]) FROM t',
  'SELECT a FROM t ORDER BY CASE WHEN c THEN 1 ELSE 1 END',
  'SELECT a FROM t ORDER BY a > 1 OR true, a',
  "SELECT a FROM t ORDER BY b || 'x'",
  // COLLATE: on a column, on a literal, on an expression, nested, and under a coercion.
  'SELECT b COLLATE "default" FROM t',
  'SELECT bc COLLATE "C" FROM tm',
  'SELECT bc COLLATE "POSIX" FROM tm',
  'SELECT \'x\'::text COLLATE "C"',
  'SELECT (\'x\' COLLATE "C") || b FROM t',
  'SELECT (b || \'x\') COLLATE "C" FROM t',
  'SELECT (b COLLATE "C") COLLATE "POSIX" FROM t',
  'SELECT (b COLLATE "C") || \'x\' FROM t',
  'SELECT lower(b COLLATE "C") FROM t',
  'SELECT (b COLLATE "C")::varchar FROM t',
  'SELECT (b COLLATE "C")::int FROM t',
  'SELECT b COLLATE "C" IS NULL FROM t',
  // Untyped literals passed to "any" and to polymorphic parameters.
  "SELECT concat('a', 1, NULL)",
  "SELECT format('%s-%s', 'a', b) FROM t",
  "SELECT num_nulls(NULL, 'a', a) FROM t",
  "SELECT array_append(d, '7') FROM t",
  // Casts to a type with and without a modifier, to the operand's own type and through relabels.
  'SELECT v::varchar FROM tm',
  'SELECT v::varchar(5) FROM tm',
  'SELECT v::varchar(3) FROM tm',
  'SELECT v::text FROM tm',
  'SELECT v::varchar::text FROM tm',
  'SELECT b::text FROM t',
  'SELECT b::varchar::text::varchar FROM t',
  'SELECT a::varchar FROM t',
  'SELECT n::numeric FROM tm',
  'SELECT n::numeric(10,2) FROM tm',
  'SELECT n::numeric(12,2) FROM tm',
  'SELECT a::numeric(10,2) FROM t',
  'SELECT ch::bpchar FROM tm',
  'SELECT ch::char(3) FROM tm',
  'SELECT ch::char(5) FROM tm',
  'SELECT ts::timestamp FROM tm',
  'SELECT ts::timestamp(2) FROM tm',
  'SELECT ts::timestamp(4) FROM tm',
  'SELECT bt::bit(4) FROM tm',
  'SELECT bt::bit(2) FROM tm',
  'SELECT bt::varbit FROM tm',
  // A literal the parser reads itself against a cast through text at run time.
  "SELECT '1.5'::float8",
  "SELECT ('1.5'::text)::float8",
  'SELECT b::float8 FROM t',
  'SELECT v::float8 FROM tm',
  "SELECT 'abc'::bytea",
  'SELECT b::bytea FROM t',
  "SELECT '101'::bit(3)",
  'SELECT b::varbit FROM t',
  'SELECT b::date FROM t',
  // Domains over domains, with and without constraints.
  'SELECT a::dfree2 FROM t',
  'SELECT a::dpos2 FROM t',
  'SELECT 1::dfree2',
  'SELECT (a + 1)::dfree FROM t',
  'SELECT (a::dfree) IS NULL FROM t',
  // Constants the pass computes: chains, decisions that read them, casts through text, strict
  // calls over a computed NULL, and failures reached and not reached, first in PostgreSQL's order.
  'SELECT a + (2 * 3 - 1) FROM t',
  'SELECT (1 + 2) * 3 = 9 AND a > 0 FROM t',
  'SELECT a = 1 + 0 * 5 FROM t',
  'SELECT 1 + 1 IS DISTINCT FROM a FROM t',
  'SELECT CASE WHEN 1 + 1 = 2 THEN 1 ELSE a END FROM t',
  'SELECT COALESCE(NULLIF(1, 1), a) FROM t',
  'SELECT COALESCE(1, 1 / 0)',
  'SELECT COALESCE(a, 1 / 0) FROM t',
  'SELECT (1 / 0 = 1) OR true',
  'SELECT true OR (1 / 0 = 1)',
  'SELECT (1 / 0 = 1) OR a > 0 FROM t',
  'SELECT (1 + 1)::text',
  "SELECT ('4' || '2')::int",
  'SELECT ((2 * 3)::text)::int',
  "SELECT ('x' || 'y')::int",
  'SELECT abs(NULLIF(1, 1))',
  'SELECT a + NULLIF(1, 1) FROM t',
  'SELECT abs(a / 0) + NULL::int FROM t',
  'SELECT CASE WHEN 1 + 1 = 3 THEN 1 / 0 ELSE a END FROM t',
  'SELECT CASE WHEN false THEN 1 / 0 ELSE a END FROM t',
  'SELECT CASE WHEN a > 5 THEN 1 / 0 ELSE a END FROM t',
  "SELECT CASE WHEN 'a' < 'B' THEN 1 ELSE a END FROM t",
  'SELECT (1 / 0) + (2147483647 + 1)',
  'SELECT (2147483647 + 1) + (1 / 0)',
  'SELECT 2147483647 + 1, 1 / 0',
  'SELECT 1 / 0 FROM t WHERE 2147483647 + 1 > 0',
  'SELECT a FROM t WHERE 1 / 0 = 1 LIMIT 2147483647 + 1',
  'SELECT a FROM t WHERE 2147483647 + 1 > 0 LIMIT 1 / 0',
  // Length coercions the planner support functions drop, and those they keep.
  'SELECT v::varchar(10) FROM tm',
  'SELECT n::numeric(10,3) FROM tm',
  'SELECT n::numeric(8,2) FROM tm',
  'SELECT ts::timestamp(6) FROM tm',
  'SELECT ts::timestamp(1) FROM tm',
  'SELECT vb::varbit(8) FROM tl',
  'SELECT vb::varbit(2) FROM tl',
  'SELECT tt::time(4) FROM tl',
  'SELECT tt::time(1) FROM tl',
  'SELECT tz::timetz(6) FROM tl',
  'SELECT tsz::timestamptz(0) FROM tl',
  'SELECT iv::interval day to second(4) FROM tl',
  'SELECT iv::interval hour to minute FROM tl',
  'SELECT iy::interval month FROM tl',
  "SELECT 'abc'::varchar(3)",
  // An element tested against a constant range, and support functions that simplify nothing.
  "SELECT a <@ '[1,)'::int4range FROM t",
  "SELECT a <@ '(,10]'::int4range FROM t",
  "SELECT a <@ '(,)'::int4range FROM t",
  'SELECT a <@ NULL::int4range FROM t',
  'SELECT (a + 1) <@ int4range(1, 10) FROM t',
  'SELECT a::int8 <@ int8range(1, 10) FROM t',
  'SELECT random()::int <@ int4range(1, 10)',
  "SELECT random()::int <@ '[1,)'::int4range",
  "SELECT b LIKE 'x%' FROM t",
  "SELECT starts_with(b, 'x') FROM t",
  // Columns of domain types: read as they are, read as the base type, and read where not told.
  'SELECT x FROM td',
  'SELECT x + 1 FROM td',
  'SELECT y + 1 FROM td',
  'SELECT z + 1 FROM td',
  'SELECT w FROM td',
  "SELECT w || 'a' FROM td",
  "SELECT u || 'a' FROM td",
  'SELECT lower(u) FROM td',
  'SELECT x IS NULL FROM td',
  'SELECT x IS DISTINCT FROM 1 FROM td',
  'SELECT nullif(x, 1) FROM td',
  'SELECT x::int FROM td',
  'SELECT w::text FROM td',
  'SELECT u::text FROM td',
  'SELECT w::varchar FROM td',
  "SELECT x = ANY('{1,2}') FROM td",
  'SELECT COALESCE(x, 1) FROM td',
  // Array casts with other element conversions, casts through text and a COLLATE they drop.
  "SELECT '{1,2}'::int[]::dfree[]",
  'SELECT d::text[] FROM t',
  'SELECT a::varchar(3) FROM t',
  'SELECT 12::varchar',
  'SELECT (b COLLATE "C")::bool FROM t',
  // Modifiers and collations a node takes from its arguments.
  "SELECT CASE WHEN v = 'a' THEN v ELSE 'b'::varchar(5) END FROM tm",
  'SELECT COALESCE(v, v) FROM tm',
  'SELECT ARRAY[v, v] FROM tm',
  'SELECT GREATEST(v, v) FROM tm',
  'SELECT nullif(v, v) FROM tm',
  "SELECT CASE v WHEN 'a' THEN 1 ELSE 2 END FROM tm",
  // Arguments the pass runs over a second time: spliced into an enclosing OR or AND after a NOT,
  // a boolean equality, a NULL test of a row or a planner support function made them that
  // clause; a CASE's constant test value; a support function's result; an expanded SQL body.
  "SELECT c OR NOT (a > 1 AND b = 'x') FROM t",
  'SELECT c OR NOT (a > 1 AND NULL) FROM t',
  "SELECT c OR NOT (a = ANY('{1,2}') AND c) FROM t",
  'SELECT c AND ((a > 1 AND c) = true) FROM t',
  'SELECT c AND ROW(a, b) IS NULL FROM t',
  'SELECT c AND a <@ int4range(1, 10) FROM t',
  "SELECT CASE 1 WHEN a THEN 'x' ELSE 'y' END FROM t",
  "SELECT CASE 'x'::varchar(3) WHEN 'a' THEN 1 ELSE 2 END",
  'SELECT (v::varchar(10))::text FROM tm',
  'SELECT lpad(b, 3) FROM t',
  // SQL functions expanded in place, and kept, by each check in turn: builtins first.
  'SELECT rpad(b, 3) FROM t',
  "SELECT lpad('x', 3)",
  'SELECT lpad(b COLLATE "C", 3) FROM t',
  'SELECT lpad(b, 3) COLLATE "C" FROM t',
  'SELECT round(n) FROM tm',
  'SELECT trunc(n) FROM tm',
  'SELECT log(n) FROM tm',
  'SELECT bit_length(b) FROM t',
  'SELECT bit_length(bt) FROM tm',
  'SELECT 1 + dt FROM tf',
  'SELECT tt + dt FROM tf',
  "SELECT date_part('year', dt) FROM tf",
  "SELECT substring(b similar 'x' escape '#') FROM t",
  "SELECT a || 'x' FROM t",
  "SELECT 'x' || a FROM t",
  "SELECT ts || 'x' FROM tf",
  'SELECT n || bc FROM tm',
  'SELECT bc || n FROM tm',
  'SELECT (ts, iv) OVERLAPS (ts, iv) FROM tf',
  'SELECT (tz, iv) OVERLAPS (tz, iv) FROM tf',
  'SELECT quote_literal(a) FROM t',
  'SELECT quote_nullable(a) FROM t',
  'SELECT quote_literal(1)',
  // User SQL functions.
  'SELECT fi_strict(a) FROM t',
  'SELECT fi_strict_coalesce(a) FROM t',
  'SELECT fi_strict_unused(a) FROM t',
  'SELECT fi_unused(a) FROM t',
  'SELECT fi_imm_stable(tz) FROM tf',
  'SELECT fi_stable_random(a) FROM t',
  'SELECT fi_vol(1)',
  'SELECT fi_vol(a) FROM t',
  'SELECT a FROM t ORDER BY fi_vol(1)',
  'SELECT fi_twice(a) FROM t',
  'SELECT fi_twice(a + 1) FROM t',
  'SELECT fi_twice(a + a + a + a + a + a + a + a + a + a + a + a) FROM t',
  'SELECT fi_twice(random()::int)',
  'SELECT fi_twice((SELECT 1))',
  'SELECT fi_secdef(a) FROM t',
  'SELECT fi_config(a) FROM t',
  'SELECT fi_poly(a) FROM t',
  'SELECT fi_poly(b) FROM t',
  'SELECT fi_outer(a) FROM t',
  'SELECT fi_rec(a) FROM t',
  'SELECT fi_rec(1)',
  'SELECT fi_div(1)',
  'SELECT fi_div(a) FROM t',
  'SELECT fi_revoked(a) FROM t',
  'SELECT fi_from(a) FROM t',
  'SELECT fi_atomic(a) FROM t',
  'SELECT fi_two(a) FROM t',
  'SELECT fi_collate(b) FROM t',
  'SELECT fi_case(a) FROM t',
  'SELECT fi_bigint(a) FROM t',
  'SELECT fi_strict(NULL)',
  'SELECT fi_strict(1)',
  // A SQL function over constants that the planner runs: through a nested call, failing under
  // both plans of its body, and failing under the generic plan only.
  'SELECT fi_outer(3)',
  'SELECT fi_fail(1)',
  'SELECT fi_plan(5)',
  'SELECT fi_case(-2) + 1',
  // Qualifications, which parse analysis coerces to boolean, and counts, coerced to bigint.
  'SELECT a FROM t WHERE a > 1',
  'SELECT a FROM t WHERE c',
  'SELECT a FROM t WHERE NOT c',
  "SELECT a FROM t WHERE a > 1 AND b <> 'x'",
  'SELECT a FROM t WHERE c AND true',
  "SELECT a FROM t WHERE a + (1 + 1) > 2 AND lower(b) <> 'x'",
  'SELECT a FROM t WHERE 1 + 1 = 2',
  'SELECT a FROM t WHERE a > 1 OR c',
  'SELECT a FROM t WHERE a = 1',
  'SELECT a FROM t WHERE fi_strict(a) > 2',
  'SELECT a FROM t WHERE (a > 1) IS TRUE',
  'SELECT a FROM t WHERE a <> 1 AND random() > 0.5',
  'SELECT dt FROM tf WHERE db',
  'SELECT dt FROM tf WHERE NOT db',
  "SELECT dt FROM tf WHERE db AND dt > '2020-01-01'",
  'SELECT a FROM t WHERE a > 1 LIMIT 2',
  'SELECT a FROM t LIMIT 1 + 1',
  'SELECT a FROM t LIMIT 2 OFFSET 1',
  // Columns of domain types where the parser coerces them, or reads them as they are.
  'SELECT COALESCE(x, x) FROM td',
  'SELECT COALESCE(x, y) FROM td',
  'SELECT CASE WHEN x > 1 THEN x ELSE 0 END FROM td',
  'SELECT CASE WHEN x > 1 THEN x ELSE x END FROM td',
  'SELECT ARRAY[x, 1] FROM td',
  'SELECT ARRAY[x, x] FROM td',
  'SELECT ROW(x, 1) FROM td',
  'SELECT GREATEST(x, 1) FROM td',
  'SELECT GREATEST(x, x) FROM td',
  'SELECT x::numeric FROM td',
  'SELECT x::text FROM td',
  'SELECT x::int8 FROM td',
  'SELECT fi_strict(x) FROM td',
  'SELECT x IN (1, 2) FROM td',
  'SELECT x IN (1, y) FROM td',
  'SELECT NOT db FROM tf',
  'SELECT db IS TRUE FROM tf',
  'SELECT db OR db FROM tf',
  'SELECT CASE WHEN db THEN 1 ELSE 2 END FROM tf',
  'SELECT CASE x WHEN 1 THEN 1 ELSE 2 END FROM td',
  'SELECT CASE a WHEN 1.5 THEN 1 ELSE 2 END FROM t',
  "SELECT CASE b WHEN 'x' THEN 1 ELSE 2 END FROM t",
  // Collations a node takes from the inputs it chooses among.
  "SELECT COALESCE(bc, 'x') FROM tm",
  "SELECT CASE WHEN bc > 'a' THEN bc ELSE 'x' END FROM tm",
  'SELECT GREATEST(bc, bc) FROM tm',
  'SELECT ARRAY[bc] FROM tm',
  'SELECT y IN (1::dfree, 2::dfree) FROM td',
  'SELECT x IS DISTINCT FROM y FROM td',
  'SELECT ROW(x, 1) < ROW(y, 2) FROM td',
  // A COLLATE under a cast to a type with collations, which the parser moves above the cast.
  'SELECT (b COLLATE "C")::name FROM t',
  'SELECT (b COLLATE "POSIX")::name FROM t',
  // Casts to an operand's own type, which the parser builds only to change the modifier.
  "SELECT (CASE WHEN a > 0 THEN b ELSE 'y' END)::text FROM t",
  "SELECT coalesce(b, 'y')::text FROM t",
  "SELECT nullif(b, 'y')::text FROM t",
  "SELECT greatest(b, 'y')::text FROM t",
  'SELECT ARRAY[b]::text[] FROM t',
  'SELECT (SELECT b)::text FROM t',
  // Casts the parser builds as a CoerceViaIO, from and to text.
  'SELECT (a::text)::jsonb FROM t',
  'SELECT (a::text)::json FROM t',
  "SELECT nullif(b, 'x')::uuid FROM t",
  "SELECT (nullif(b, 'x')::uuid)::text FROM t",
  'SELECT d::text FROM t',
  `SELECT '{"a": 1}'::text::jsonb ->> 'a'`,
  // A COLLATE on a comparison's operand of the operand's own type.
  'SELECT nullif(b COLLATE "C", \'y\') FROM t',
  `SELECT nullif('a'::text COLLATE "C", 'b')`,
  // NULL cast to a row type and to a domain.
  'SELECT NULL::pair',
  'SELECT NULL::pair IS NULL',
  'SELECT NULL::dpos',
  // A user collation that shares the C collation's name.
  `SELECT (b COLLATE public."C") ~ '^a+$' FROM t`,
  // The modifier exprTypmod reports for each node kind, read where a cast to a modifier keeps or
  // drops its length coercion by it.
  'SELECT (CASE WHEN v IS NULL THEN v ELSE v END)::varchar(5) FROM tm',
  "SELECT (CASE WHEN v IS NULL THEN v ELSE 'x' END)::varchar(5) FROM tm",
  'SELECT coalesce(v, v)::varchar(5) FROM tm',
  "SELECT coalesce(v, 'x')::varchar(5) FROM tm",
  'SELECT greatest(v, v)::varchar(5) FROM tm',
  "SELECT nullif(v, 'x')::varchar(5) FROM tm",
  'SELECT (SELECT v)::varchar(5) FROM tm',
  'SELECT ARRAY(SELECT v)::varchar(5)[] FROM tm',
  'SELECT ARRAY[v, v]::varchar(5)[] FROM tm',
  'SELECT (v::dvar)::varchar(5) FROM tm',
  'SELECT (v::varchar(3))::dvar FROM tm',
  'SELECT (b::varchar(9))::dvar FROM t',
  'SELECT (n::text)::varchar(5) FROM tm',
  // A subscript keeps the modifier stored when it was parsed: its container's, a domain's base
  // type's for a container of a domain type.
  'SELECT x[1] FROM tv',
  'SELECT w[1] FROM tv',
  'SELECT y[1] FROM tv',
  'SELECT y[1:2] FROM tv',
  'SELECT (CASE WHEN y IS NULL THEN z ELSE y END)[1] FROM tv',
  'SELECT (CASE WHEN true THEN y ELSE z END)[1] FROM tv',
  'SELECT x[1]::varchar(3) FROM tv',
  'SELECT y[1]::varchar(3) FROM tv',
  'SELECT z[1]::varchar(3) FROM tv',
  // Binary-compatible casts between integers and the object identifier types.
  'SELECT a::oid FROM t',
  'SELECT a::regclass FROM t',
  'SELECT (a::oid)::regproc FROM t',
  'SELECT (a::oid)::int4 FROM t',
  'SELECT 1::regclass',
  // Casts through text to a type whose input function is not immutable, an array and a range:
  // the output function of a constant folds, a NULL constant makes every step NULL, and a column
  // is kept.
  'SELECT b::int[] FROM t',
  "SELECT ('{1,2}'::text)::int[]",
  'SELECT (NULL::text)::int[]',
  "SELECT ('{1,x}'::text)::int[]",
  'SELECT (b::varchar)::int[] FROM t',
  'SELECT b::int4range FROM t',
  "SELECT ('[1,2)'::text)::int4range",
  'SELECT b::int4multirange FROM t',
  // refcursor reads and writes text through text's own functions, which fold.
  'SELECT b::refcursor FROM t',
  "SELECT ('x'::text)::refcursor",
  'SELECT b::refcursor::text FROM t',
  // A cast to xml is a function, one from xml to text a RelabelType.
  'SELECT b::xml FROM t',
  "SELECT ('<a/>'::text)::xml",
  'SELECT b::xml::text FROM t',
  // Array casts: an element length coercion, one already applied, a conversion with a modifier,
  // a binary-compatible element, an element domain, and an immutable cast over a constant that
  // fails while planning.
  'SELECT y::varchar(2)[] FROM tv',
  'SELECT y::varchar(3)[] FROM tv',
  "SELECT (ARRAY['abc']::varchar(2)[])[1]",
  'SELECT d::numeric(5,2)[] FROM t',
  "SELECT '{12.5}'::numeric[]::numeric(2,1)[]",
  "SELECT '{a,b}'::varchar[]::text[]",
  'SELECT ARRAY[v]::text[] FROM tm',
  'SELECT b::text[]::dpos[] FROM t',
  'SELECT d::text[]::dpos[] FROM t',
  // A field of a row constructor is that field where the selection's type, modifier and
  // collation are the field's.
  'SELECT (ROW(a, b)).f1 FROM t',
  'SELECT (ROW(a, b COLLATE "C")).f2 FROM t',
  // A COLLATE on a row's field, and on an argument of a polymorphic parameter.
  'SELECT ROW(a, b COLLATE "C") FROM t',
  'SELECT width_bucket(b COLLATE "C", ARRAY[b]) FROM t',
  'SELECT array_position(ARRAY[b] COLLATE "C", b) FROM t',
  // A simple CASE over an array compares through a polymorphic equality.
  'SELECT CASE d WHEN ARRAY[1] THEN 1 ELSE 2 END FROM t',
  "SELECT CASE '{1}'::int[] WHEN ARRAY[1] THEN 1 ELSE a END FROM t",
]

// Relations and domains for statements the corpus does not reach.
const extraSetup = `
CREATE TABLE tm (v varchar(5), n numeric(10,2), ch char(3), ts timestamp(2), bt bit(4),
  bc text COLLATE "C");
CREATE COLLATION public."C" (locale = 'C');
CREATE DOMAIN dfree2 AS dfree;
CREATE DOMAIN dpos2 AS dpos;
CREATE DOMAIN dvar AS varchar(5);
CREATE DOMAIN dtext AS text COLLATE "C";
CREATE TABLE td (x dpos, y dfree, z dpos2, w dvar, u dtext);
INSERT INTO td VALUES (1, 2, 3, 'ab', 'cd');
CREATE TABLE tl (vb varbit(4), tt time(2), tz timetz(3), tsz timestamptz(1),
  iv interval day to second(2), iy interval year);
CREATE DOMAIN dbool AS bool;
CREATE TABLE tf (dt date, tt time, ts timestamp, iv interval, tz timestamptz, db dbool);
CREATE DOMAIN dva AS varchar(3)[];
CREATE DOMAIN dva2 AS dva;
CREATE TABLE tv (x dva, y varchar(3)[], z varchar(4)[], w dva2);
CREATE FUNCTION fi_strict(x int) RETURNS int LANGUAGE sql IMMUTABLE STRICT RETURN x + 1;
CREATE FUNCTION fi_strict_coalesce(x int) RETURNS int LANGUAGE sql IMMUTABLE STRICT
  RETURN COALESCE(x, 0);
CREATE FUNCTION fi_strict_unused(x int) RETURNS int LANGUAGE sql IMMUTABLE STRICT RETURN 1;
CREATE FUNCTION fi_unused(x int) RETURNS int LANGUAGE sql IMMUTABLE RETURN 1;
CREATE FUNCTION fi_imm_stable(x timestamptz) RETURNS text LANGUAGE sql IMMUTABLE RETURN x::text;
CREATE FUNCTION fi_stable_random(x int) RETURNS float8 LANGUAGE sql STABLE RETURN random() + x;
CREATE FUNCTION fi_vol(x int) RETURNS int LANGUAGE sql VOLATILE RETURN x + 1;
CREATE FUNCTION fi_twice(x int) RETURNS int LANGUAGE sql IMMUTABLE RETURN x * x;
CREATE FUNCTION fi_secdef(x int) RETURNS int LANGUAGE sql IMMUTABLE SECURITY DEFINER
  RETURN x + 1;
CREATE FUNCTION fi_config(x int) RETURNS int LANGUAGE sql IMMUTABLE SET search_path = public
  RETURN x + 1;
CREATE FUNCTION fi_poly(anyelement) RETURNS anyelement LANGUAGE sql IMMUTABLE AS 'SELECT $1';
CREATE FUNCTION fi_outer(x int) RETURNS int LANGUAGE sql IMMUTABLE RETURN fi_strict(x) * 2;
CREATE FUNCTION fi_rec(int) RETURNS int LANGUAGE sql AS 'SELECT CASE
  WHEN $1 OPERATOR(pg_catalog.>) 0 THEN public.fi_rec($1 OPERATOR(pg_catalog.-) 1) ELSE 0 END';
CREATE FUNCTION fi_div(x int) RETURNS int LANGUAGE sql STABLE RETURN x / 0;
CREATE FUNCTION fi_revoked(x int) RETURNS int LANGUAGE sql IMMUTABLE RETURN x + 1;
REVOKE EXECUTE ON FUNCTION fi_revoked(int) FROM PUBLIC;
CREATE FUNCTION fi_from(x int) RETURNS int LANGUAGE sql STABLE
  BEGIN ATOMIC SELECT a FROM t WHERE a = x; END;
CREATE FUNCTION fi_atomic(x int) RETURNS int LANGUAGE sql IMMUTABLE
  BEGIN ATOMIC SELECT x + 1; END;
CREATE FUNCTION fi_two(x int) RETURNS int LANGUAGE sql IMMUTABLE
  BEGIN ATOMIC SELECT x; SELECT x + 1; END;
CREATE FUNCTION fi_collate(x text) RETURNS text LANGUAGE sql IMMUTABLE RETURN x COLLATE "C";
CREATE FUNCTION fi_case(x int) RETURNS int LANGUAGE sql IMMUTABLE
  RETURN CASE WHEN x > 0 THEN x ELSE 0 END;
CREATE FUNCTION fi_bigint(x int) RETURNS bigint LANGUAGE sql IMMUTABLE RETURN x + 1;
CREATE FUNCTION fi_fail(x int) RETURNS int LANGUAGE sql IMMUTABLE RETURN x / 0;
CREATE FUNCTION fi_plan(x int) RETURNS int LANGUAGE sql IMMUTABLE
  RETURN CASE WHEN x > 0 THEN 1 ELSE 1 / 0 END;
`

// The relations statements may read, with their columns and the domains as the catalog has them.
const boundRelations = ['t', 'tm', 'td', 'tl', 'tf', 'tv']
let relationColumns: ReadonlyMap<string, readonly CheckColumn[]>
let domains: readonly DomainInfo[]
// The deployment's routines a call resolves to, under the default search path.
let resolve: RoutineResolver

type Category =
  | 'claimed'
  // The top node is a constant whose value depends on the database, or whose computing is not
  // supported.
  | 'value-database'
  | 'value-unsupported'
  | 'cant-tell'
  | 'not-bindable'
  | 'planning-failed'
  // PostgreSQL failed while planning, and planned a subquery, whose own simplification is not
  // followed here, before anything told here raises.
  | 'planning-failed-in-subquery'
  // A WHERE, LIMIT or OFFSET that steps after this pass rewrite, so the plan does not show it.
  | 'later-rewritten'

type UnitResult = {
  readonly sql: string
  readonly unit: string
  readonly category: Category
  // For a unit that can't tell, what its top node cannot tell.
  readonly reason: string | null
  readonly mismatches: readonly string[]
  readonly holes: readonly string[]
  readonly pending: number
  readonly computed: readonly ComputedPair[]
  readonly unstatedTypmods: number
  readonly unstatedCollations: number
}

let pg: PGlite
let facts: SimplificationFacts
const results: UnitResult[] = []
const engineResults: UnitResult[] = []
// One engine serves every statement: an answer is a fact of the expression asked alone.
const evaluator = createEvaluatorEngine()

beforeAll(async () => {
  await loadModule()
  pg = await PGlite.create()
  await pg.exec(corpus.setup)
  await pg.exec(extraSetup)
  const catalog = await snapshotCatalog(pg)
  relationColumns = new Map(
    catalog.tables
      .filter((table) => table.schema === 'public' && boundRelations.includes(table.name))
      .map((table) => [table.name, table.columns]),
  )
  domains = catalog.domains
  resolve = snapshotRoutineResolver(catalog.functions, ['public'])
  facts = catalogSimplificationFacts(
    new Map(catalog.functions.map((routine) => [routine.identity, routine])),
    { domains, resolve },
  )
  for (const statement of statements)
    if (statement.generic)
      parameterColumns.set(statement.sql, await readParameterColumns(statement.sql))
})

afterAll(async () => {
  await pg.close()
})

type Raw = Record<string, unknown>

const allowedSelectKeys = new Set([
  'targetList',
  'fromClause',
  'whereClause',
  'sortClause',
  'limitCount',
  'limitOffset',
  'limitOption',
  'op',
])

// The statements bound here: one SELECT over one of the bound relations or over nothing, without
// grouping, windows, DISTINCT or set operations.
function boundColumns(select: Raw): readonly CheckColumn[] | null {
  for (const [key, value] of Object.entries(select)) {
    if (allowedSelectKeys.has(key)) continue
    if (Array.isArray(value) && value.length === 0) continue
    return null
  }
  if (select['op'] !== undefined && select['op'] !== 'SETOP_NONE') return null
  const from = select['fromClause'] as Raw[] | undefined
  if (from === undefined) return []
  if (from.length !== 1) return null
  const range = from[0]!['RangeVar'] as Raw | undefined
  if (range === undefined || range['schemaname'] !== undefined) return null
  return relationColumns.get(String(range['relname'])) ?? null
}

// A root bound with parse facts as the facts bind a SQL body, a typed literal alone included.
function bind(node: unknown, columns: readonly CheckColumn[]): IrNode | null {
  return facts.bindBody(node, columns)?.expression ?? null
}

function selectOf(sql: string): Raw {
  return (parseSync(sql) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt['SelectStmt'] as Raw
}

// The columns each statement planned generically reads its parameters as: of the type the server
// resolved for each, with its type's collation, as a Param is.
const parameterColumns = new Map<string, readonly CheckColumn[]>()

async function readParameterColumns(sql: string): Promise<readonly CheckColumn[]> {
  const described = await pg.describeQuery(sql)
  const columns: CheckColumn[] = []
  for (const [index, parameter] of described.queryParams.entries()) {
    const type = (
      await pg.query<{
        name: string
        collation: number
        collname: string | null
        deterministic: boolean | null
        row: boolean
      }>(
        `SELECT format_type(t.oid, NULL) AS name, t.typcollation::int AS collation,
                c.collname, c.collisdeterministic AS deterministic, t.typtype = 'c' AS row
           FROM pg_type t LEFT JOIN pg_collation c ON c.oid = t.typcollation
          WHERE t.oid = $1`,
        [parameter.dataTypeID],
      )
    ).rows[0]!
    columns.push({
      name: `$${index + 1}`,
      typeName: type.name,
      typeOid: parameter.dataTypeID,
      typeMod: -1,
      collationIsC: type.collname === 'C',
      collationIsDefault: type.collation === 100,
      collationDeterministic: type.deterministic ?? true,
      ...(type.collation !== 0 ? { collationOid: type.collation } : {}),
      isRowType: type.row,
      parameter: true,
    })
  }
  return columns
}

// Each parameter written as the column that stands for it.
function withParameterColumns(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withParameterColumns)
  if (node === null || typeof node !== 'object') return node
  const parameter = (node as { ParamRef?: { number?: number } }).ParamRef
  if (parameter?.number !== undefined)
    return { ColumnRef: { fields: [{ String: { sval: `$${parameter.number}` } }] } }
  return Object.fromEntries(
    Object.entries(node).map(([key, item]) => [key, withParameterColumns(item)]),
  )
}

// A statement as bound here, and the columns it reads; null for a statement not bound, among
// them one whose parameters' values are constants to the planner, which this pass does not model.
function prepared(statement: Statement): { select: Raw; columns: readonly CheckColumn[] | null } {
  const select = selectOf(statement.sql)
  if (statement.params === undefined) return { select, columns: boundColumns(select) }
  const parameters = parameterColumns.get(statement.sql)
  const columns = statement.generic ? boundColumns(select) : null
  if (columns === null || parameters === undefined) return { select, columns: null }
  return { select: withParameterColumns(select) as Raw, columns: [...columns, ...parameters] }
}

// The clauses after the target list, in the order PostgreSQL simplifies them.
const laterClauses = ['whereClause', 'limitOffset', 'limitCount']

function mayFailPlanning(simplification: Simplification): boolean {
  if (simplification.outcome === 'raises') return true
  return (
    simplification.evaluations.length > 0 ||
    simplification.sublinks.length > 0 ||
    [...simplifiedNodes(simplification.tree)].some((node) => node.kind === 'unknown')
  )
}

// The error planning fails with, as the simplified parts tell it: the first that raises, where
// nothing simplified or planned before it can fail. Lists come in the order PostgreSQL simplifies
// them, and each list's subqueries are planned once the whole list is simplified, which this
// pass does not follow: 'subquery' where one of them is reached first.
function planningError(
  lists: readonly (readonly (Simplification | null)[])[],
): PlanningError | 'untold' | 'subquery' | null {
  for (const list of lists) {
    for (const part of list) {
      if (part === null) return 'untold'
      if (part.outcome === 'raises') return part.error
      if (
        part.evaluations.some((evaluation) => evaluation.answer.kind !== 'value') ||
        [...simplifiedNodes(part.tree)].some((node) => node.kind === 'unknown')
      )
        return 'untold'
    }
    if (list.some((part) => part?.outcome === 'simplified' && part.sublinks.length > 0))
      return 'subquery'
  }
  return null
}

async function examine(statement: Statement, engine: ConstantEngine): Promise<UnitResult[]> {
  const { sql, params, generic } = statement
  const { select, columns } = prepared(statement)
  const targets = ((select['targetList'] as Raw[] | undefined) ?? []).map(
    (target) => (target['ResTarget'] as Raw)['val'],
  )
  const unit = (label: string, category: Category): UnitResult => ({
    sql,
    unit: label,
    category,
    reason: null,
    mismatches: [],
    holes: [],
    pending: 0,
    computed: [],
    unstatedTypmods: 0,
    unstatedCollations: 0,
  })
  if (columns === null)
    return targets.map((_, index) => unit(`target ${index + 1}`, 'not-bindable'))
  const run = await runOracle(pg, sql, params ? { params, generic: generic === true } : {})
  if (run.outcome === 'analysis-error') throw new Error(`${sql}: ${run.error.message}`)
  const query = queryExpressions(run.query)
  const units: { label: string; resno: number; raw: unknown }[] = targets.map((raw, index) => ({
    label: `target ${index + 1}`,
    resno: index + 1,
    raw,
  }))
  const sorts = ((select['sortClause'] as Raw[] | undefined) ?? []).map(
    (item) => (item['SortBy'] as Raw)['node'],
  )
  if (sorts.length === query.sortKeys.length)
    query.sortKeys.forEach((key, index) => {
      if (key.target.junk)
        units.push({ label: `sort key ${index + 1}`, resno: key.target.resno, raw: sorts[index] })
    })
  // The target list is simplified as one list, in the order of its entries.
  units.sort((left, right) => left.resno - right.resno)
  const simplified = units.map((item) => {
    const ir = bind(item.raw, columns)
    return { ...item, simplification: ir === null ? null : simplifyExpression(ir, facts, engine) }
  })
  const clauses = laterClauses.flatMap((key) => {
    if (select[key] === undefined) return []
    const ir = bind(select[key], columns)
    const context = key === 'whereClause' ? 'qual' : 'limit'
    return [{ key, simplification: ir && simplifyExpression(ir, facts, engine, context) }]
  })
  const others = clauses.map((clause) => clause.simplification)
  const parts = [...simplified.map((item) => item.simplification), ...others]
  if (run.outcome === 'planning-error') {
    if (engine === noEngine) {
      // PostgreSQL failed while planning: something the pass reached must be able to fail.
      const unbound = simplified.some((item) => item.simplification === null)
      expect(
        unbound || parts.some((part) => part !== null && mayFailPlanning(part)),
        `${sql} failed while planning`,
      ).toBe(true)
    } else {
      const told = planningError([
        simplified.map((item) => item.simplification),
        ...others.map((part) => [part]),
      ])
      if (told === 'subquery')
        return simplified.map((item) =>
          unit(item.label, item.simplification ? 'planning-failed-in-subquery' : 'not-bindable'),
        )
      expect(told, `${sql} failed while planning`).toMatchObject({ code: run.error.code })
    }
    return simplified.map((item) =>
      unit(item.label, item.simplification ? 'planning-failed' : 'not-bindable'),
    )
  }
  expect(
    parts.every((part) => part === null || part.outcome === 'simplified'),
    `${sql} plans without failing`,
  ).toBe(true)
  const plan = planExpressions(run.statement)
  const columnName = planColumnName(plan.rangeTable)
  const relation = (
    (select['fromClause'] as Raw[] | undefined)?.[0]?.['RangeVar'] as Raw | undefined
  )?.['relname']
  const outcomes: UnitResult[] = []
  // Each simplified part against PostgreSQL's nodes in its place, matched in any order.
  const compared = async (
    label: string,
    tree: Simplified,
    ours: readonly Simplified[],
    actual: readonly PgNode[],
  ): Promise<UnitResult> => {
    const category: Category =
      tree.kind === 'unknown'
        ? 'cant-tell'
        : tree.kind === 'constant' && tree.value.kind === 'not-computed'
          ? tree.value.reason === 'database'
            ? 'value-database'
            : 'value-unsupported'
          : 'claimed'
    const catalog = await readCatalog(pg, actual)
    const collations = await readCollations(
      pg,
      statedCollations(tree),
      typeof relation === 'string' ? relation : null,
    )
    const theirs = actual.map((node) => pgShape(node, catalog, columnName))
    const comparisons = []
    const mismatches: string[] =
      ours.length === actual.length ? [] : [`${ours.length} parts vs ${actual.length}`]
    const unused = new Set(theirs.keys())
    // A part not told matches any node, so it takes one once every other part has its own.
    const order = [...ours.entries()].sort(
      ([, left], [, right]) => Number(left.kind === 'unknown') - Number(right.kind === 'unknown'),
    )
    for (const [index, part] of order) {
      const shape = simplifiedShape(part, collations)
      const match = [...unused]
        .map((at) => ({ at, comparison: compareShapes(shape, theirs[at]!) }))
        .find((candidate) => candidate.comparison.mismatches.length === 0)
      if (match === undefined) {
        const same = theirs[index]
        mismatches.push(
          ...(same === undefined
            ? [`part ${index}: matches no node of PostgreSQL's`]
            : compareShapes(shape, same).mismatches.map((text) => `part ${index}: ${text}`)),
        )
        continue
      }
      unused.delete(match.at)
      comparisons.push(match.comparison)
    }
    return {
      sql,
      unit: label,
      category,
      reason: tree.kind === 'unknown' ? tree.reason : null,
      mismatches,
      holes: comparisons.flatMap((comparison) => comparison.holes),
      pending: comparisons.reduce((sum, comparison) => sum + comparison.pending, 0),
      computed: comparisons.flatMap((comparison) => comparison.computed),
      unstatedTypmods: comparisons.reduce((sum, item) => sum + item.unstatedTypmods, 0),
      unstatedCollations: comparisons.reduce((sum, item) => sum + item.unstatedCollations, 0),
    }
  }
  for (const item of simplified) {
    if (item.simplification === null) {
      outcomes.push(unit(item.label, 'not-bindable'))
      continue
    }
    if (item.simplification.outcome !== 'simplified') throw new Error(`${sql} raised`)
    const tree = item.simplification.tree
    const actual = planTargetExpression(plan.root.node, item.resno)
    if (actual === null) throw new Error(`${sql}: the plan has no column ${item.resno}`)
    outcomes.push(await compared(item.label, tree, [tree], [actual]))
  }
  const nodes = planNodes(plan.root)
  for (const { key, simplification } of clauses) {
    const label = key === 'whereClause' ? 'where' : key === 'limitCount' ? 'limit' : 'offset'
    if (simplification === null) {
      outcomes.push(unit(label, 'not-bindable'))
      continue
    }
    if (simplification.outcome !== 'simplified') throw new Error(`${sql} raised`)
    const tree = simplification.tree
    if (key === 'whereClause') {
      if (tree.kind === 'unknown') {
        outcomes.push({ ...unit(label, 'cant-tell'), reason: tree.reason, holes: [tree.reason] })
        continue
      }
      const conjuncts = qualConjuncts(tree)
      if (conjuncts === null) outcomes.push(unit(label, 'later-rewritten'))
      else
        outcomes.push(
          await compared(
            label,
            tree,
            conjuncts,
            nodes.flatMap((node) => [...node.quals, ...node.oneTimeQuals]),
          ),
        )
      continue
    }
    // A LIMIT node keeps its counts as the pass left them; without one, the planner found the
    // counts need none.
    const limit = plan.root.node.name === 'LIMIT' ? plan.root : null
    const actual = limit && (key === 'limitCount' ? limit.limitCount : limit.limitOffset)
    if (!actual) outcomes.push(unit(label, 'later-rewritten'))
    else outcomes.push(await compared(label, tree, [tree], [actual]))
  }
  return outcomes
}

// The plan's nodes of the statement's own tree, not its subplans'.
function planNodes(node: PlanNodeExpressions): PlanNodeExpressions[] {
  return [node, ...node.children.flatMap(planNodes)]
}

// The conjuncts the planner keeps of a simplified WHERE where nothing it does after this pass
// rewrites them, which it then places, each unchanged, as a filter on the scan or, reading no
// column, once before it; null otherwise. After the pass, canonicalize_qual drops constants and
// factors ORs in the top AND/OR structure, an equality whose operator can merge may become part
// of an equivalence class that states it again, a NULL test of a column may be found always true
// or false from the column's NOT NULL, a subquery may be pulled up into a join, and a constant
// qualification decides the scan as a whole.
function qualConjuncts(tree: Simplified): readonly Simplified[] | null {
  if (tree.kind === 'constant') return null
  if ([...simplifiedNodes(tree)].some((node) => node.kind === 'sublink')) return null
  const conjuncts = tree.kind === 'bool' && tree.operation === 'and' ? tree.operands : [tree]
  for (const conjunct of conjuncts) {
    if (conjunct.kind === 'constant' || conjunct.kind === 'null-test') return null
    if (conjunct.kind === 'bool' && conjunct.operation === 'or') return null
    if (conjunct.kind === 'call' && conjunct.call.kind === 'operator') {
      const metadata = operatorMetadata(conjunct.call.signature)
      if (metadata.canMerge) return null
    }
  }
  return conjuncts
}

type Statement = {
  readonly sql: string
  readonly params?: readonly unknown[]
  readonly generic?: boolean
}

const statements: readonly Statement[] = [
  ...corpus.entries.map((entry: CorpusEntry) => ({
    sql: entry.sql,
    ...(entry.params ? { params: entry.params } : {}),
    ...(entry.generic ? { generic: true } : {}),
  })),
  ...handWritten.map((sql) => ({ sql })),
]

type Counts = Record<string, number>

function tally(units: readonly UnitResult[]): Counts {
  const count = (category: Category): number =>
    units.filter((result) => result.category === category).length
  return {
    statements: statements.length,
    claimed: count('claimed'),
    valueDatabase: count('value-database'),
    valueUnsupported: count('value-unsupported'),
    cantTell: count('cant-tell'),
    notBindable: count('not-bindable'),
    planningFailed: count('planning-failed'),
    laterRewritten: count('later-rewritten'),
    ...(units.some((unit) => unit.category === 'planning-failed-in-subquery')
      ? { planningFailedInSubquery: count('planning-failed-in-subquery') }
      : {}),
    innerHoles: units.reduce((sum, result) => sum + result.holes.length, 0),
    innerPending: units.reduce((sum, result) => sum + result.pending, 0),
    unstatedTypmods: units.reduce((sum, result) => sum + result.unstatedTypmods, 0),
    unstatedCollations: units.reduce((sum, result) => sum + result.unstatedCollations, 0),
  }
}

describe('against the planner', () => {
  it.each(statements)('$sql', async (statement) => {
    const outcomes = await examine(statement, noEngine)
    results.push(...outcomes)
    for (const outcome of outcomes) expect(outcome.mismatches, outcome.unit).toEqual([])
  })

  it('covers what it covers', () => {
    const counts = tally(results)
    console.log(JSON.stringify(counts))
    expect(counts).toEqual({
      statements: 569,
      claimed: 437,
      valueDatabase: 0,
      valueUnsupported: 51,
      cantTell: 46,
      notBindable: 39,
      planningFailed: 26,
      laterRewritten: 11,
      innerHoles: 46,
      innerPending: 69,
      unstatedTypmods: 0,
      unstatedCollations: 0,
    })
  })
})

// The value the evaluator computes for a computed constant against the Const PostgreSQL holds in
// its place, read from the Const's bytes. A difference, or a value not compared, is described.
function valueDifference(pair: ComputedPair): string | null {
  const type = irType(pair.computed)
  const ours =
    type === null
      ? undefined
      : evaluateBound([
          {
            expression: { kind: 'eval-scalar', expression: pair.computed as EvalExpression },
            type,
          },
        ])?.[0]
  if (ours?.kind !== 'Value') return `${pair.path}: the evaluator gives ${ours?.kind ?? 'nothing'}`
  const decoded = constValue(pair.node, pair.type)
  if (decoded !== null)
    return String(ours.value) === decoded
      ? null
      : `${pair.path}: ${String(ours.value)} vs ${decoded}`
  const same = constMatchesRuntime(pair.node, pair.type, ours.value)
  if (same === null) return `${pair.path}: a ${pair.type} Const is not read`
  return same ? null : `${pair.path}: the values differ`
}

describe("with the evaluator's constants", () => {
  it.each(statements)('$sql', async (statement) => {
    const outcomes = await examine(statement, evaluator.engine)
    engineResults.push(...outcomes)
    for (const outcome of outcomes) {
      expect(outcome.mismatches, outcome.unit).toEqual([])
      for (const pair of outcome.computed) expect(valueDifference(pair), outcome.unit).toBeNull()
    }
  })

  it('covers what it covers', () => {
    const counts = tally(engineResults)
    console.log(JSON.stringify(counts))
    expect(counts).toEqual({
      statements: 569,
      claimed: 525,
      valueDatabase: 2,
      valueUnsupported: 0,
      cantTell: 7,
      notBindable: 39,
      planningFailed: 26,
      laterRewritten: 11,
      innerHoles: 7,
      innerPending: 3,
      unstatedTypmods: 0,
      unstatedCollations: 0,
    })
    const before = new Map(results.map((result) => [`${result.sql} | ${result.unit}`, result]))
    for (const result of engineResults) {
      const old = before.get(`${result.sql} | ${result.unit}`)
      if (old?.category !== result.category)
        console.log(`moved ${old?.category} -> ${result.category}: ${result.sql} | ${result.unit}`)
    }
    expect(
      engineResults
        .filter((result) =>
          ['value-database', 'value-unsupported', 'cant-tell'].includes(result.category),
        )
        .map((result) => `${result.reason ?? result.category}: ${result.sql} | ${result.unit}`)
        .sort(),
    ).toEqual([
      "constant-value: SELECT CASE WHEN 'a' < 'B' THEN 1 ELSE a END FROM t | target 1",
      'deployment: SELECT CURRENT_USER | target 1',
      'execute-privilege: SELECT fi_revoked(a) FROM t | target 1',
      'planner-setting: SELECT fi_twice(a + a + a + a + a + a + a + a + a + a + a + a) FROM t | target 1',
      'search-path: SELECT f_add1(a) FROM t | target 1',
      'search-path: SELECT f_vol_add1(1) | target 1',
      'typmod-or-collation: SELECT ARRAY(SELECT v)::varchar(5)[] FROM tm | target 1',
      "value-database: SELECT 'a' < 'B' | target 1",
      'value-database: SELECT fi_plan(5) | target 1',
    ])
  })
})

const parseFactKeys = new Set([
  'facts',
  'parsed',
  'untyped',
  'omitted',
  'nominalType',
  'parsedCollation',
  'parsedOperand',
  'parsedCall',
  'parsedOperands',
  'parameter',
  'containerTypmod',
  'parsedInput',
  'parsedNode',
])

function withoutParseFacts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutParseFacts)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !parseFactKeys.has(key))
      .map(([key, item]) => [key, withoutParseFacts(item)]),
  )
}

describe('parse facts', () => {
  it('claims nothing for a COLLATE the parser rejects', () => {
    const result = simplifyExpression(bound('a COLLATE "C"'), facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ kind: 'unknown', reason: 'typmod-or-collation' })
  })

  it.each(statements)('only add to the tree bound without them: $sql', (statement) => {
    const { select, columns } = prepared(statement)
    if (columns === null) return
    const roots = [
      ...((select['targetList'] as Raw[] | undefined) ?? []).map(
        (target) => (target['ResTarget'] as Raw)['val'],
      ),
      ...((select['sortClause'] as Raw[] | undefined) ?? []).map(
        (item) => (item['SortBy'] as Raw)['node'],
      ),
      ...['whereClause', 'limitCount', 'limitOffset'].flatMap((key) =>
        select[key] === undefined ? [] : [select[key]],
      ),
    ]
    for (const root of roots)
      expect(
        withoutParseFacts(bindCatalogValue(root, columns, { domains }, { parseFacts: true })),
      ).toEqual(bindCatalogValue(root, columns, { domains }))
  })
})

function bound(expression: string): IrNode {
  const select = (parseSync(`SELECT ${expression}`) as { stmts: { stmt: Raw }[] }).stmts[0]!.stmt[
    'SelectStmt'
  ] as Raw
  const target = ((select['targetList'] as Raw[])[0]!['ResTarget'] as Raw)['val']
  const ir = bind(target, relationColumns.get('t')!)
  if (ir === null) throw new Error(`${expression} did not bind`)
  return ir
}

const int4 = 'pg_catalog.int4'
const operator = (name: string): string =>
  `operator:${JSON.stringify(['pg_catalog', name])}(${int4},${int4})`

function integerOf(node: Simplified): bigint | null {
  if (node.kind !== 'constant') return null
  const value = node.value
  const written =
    value.kind === 'computed'
      ? value.value.expression
      : value.kind === 'literal'
        ? value.literal
        : null
  const expression: SqlExpression | null = written?.kind === 'certain' ? written.expression : null
  return expression?.kind === 'integer' && expression.value !== null
    ? BigInt(expression.value)
    : null
}

const computed = (expression: SqlExpression, truth: boolean | null = null): EngineAnswer => ({
  kind: 'value',
  value: { isNull: false, truth, expression: { kind: 'certain', expression } },
})

// Integer +, / and = over literals, failing on a zero divisor as PostgreSQL does.
const notSupported: EngineAnswer = { kind: 'not-computed', reason: 'unsupported' }

const arithmetic: ConstantEngine = (node) => {
  if (node.kind !== 'call') return notSupported
  const [left, right] = node.operands.map(integerOf)
  if (left === null || right === null || left === undefined || right === undefined)
    return notSupported
  const integer = (value: bigint) =>
    computed({ kind: 'integer', type: int4, value: value.toString() })
  switch (node.call.signature) {
    case operator('+'):
      return integer(left + right)
    case operator('/'):
      return right === 0n
        ? { kind: 'raises', error: { code: '22012', message: 'division by zero' } }
        : integer(left / right)
    case operator('='):
      return computed(
        { kind: 'boolean', type: 'pg_catalog.bool', value: left === right },
        left === right,
      )
    default:
      return notSupported
  }
}

describe('with an engine', () => {
  it('fails planning at the first execution that fails while every earlier node is told', () => {
    const result = simplifyExpression(bound('(1 / 0 = 1) OR true'), facts, arithmetic)
    expect(result).toMatchObject({ outcome: 'raises', error: { code: '22012' } })
  })

  it('never reaches an argument after a forcing constant', () => {
    const result = simplifyExpression(bound('true OR (1 / 0 = 1)'), facts, arithmetic)
    expect(result).toMatchObject({
      outcome: 'simplified',
      tree: { kind: 'constant', value: { kind: 'made', truth: true } },
      evaluations: [],
    })
  })

  it('decides a CASE from computed values and never reaches its ELSE', () => {
    const result = simplifyExpression(
      bound('CASE WHEN 1 + 1 = 2 THEN a ELSE 1 / 0 END'),
      facts,
      arithmetic,
    )
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ kind: 'var', name: 'a' })
    expect(
      result.evaluations.map((evaluation) => [evaluation.answer.kind, evaluation.reached]),
    ).toEqual([
      ['value', 'certain'],
      ['value', 'certain'],
    ])
  })

  it('fails planning in a result whose WHEN is not a constant', () => {
    const result = simplifyExpression(
      bound('CASE WHEN a > 0 THEN 1 / 0 ELSE a END'),
      facts,
      arithmetic,
    )
    expect(result).toMatchObject({ outcome: 'raises', error: { code: '22012' } })
  })

  it('records a failure behind a node it cannot tell without claiming it', () => {
    const result = simplifyExpression(bound('(b || 1 = b) OR (1 / 0 = 1)'), facts, arithmetic)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree.kind).toBe('unknown')
    expect(
      result.evaluations.map((evaluation) => [evaluation.answer.kind, evaluation.reached]),
    ).toEqual([
      ['raises', 'maybe'],
      ['not-computed', 'maybe'],
    ])
  })

  it('claims a call over a computed constant that it cannot claim without one', () => {
    expect(simplifyExpression(bound('a + 1 * 2'), facts).outcome === 'simplified').toBe(true)
    const without = simplifyExpression(bound('a + (1 + 1)'), facts)
    const withEngine = simplifyExpression(bound('a + (1 + 1)'), facts, arithmetic)
    if (without.outcome !== 'simplified' || withEngine.outcome !== 'simplified')
      throw new Error('raised')
    expect(without.tree.kind).toBe('unknown')
    expect(withEngine.tree).toMatchObject({
      kind: 'call',
      operands: [
        { kind: 'var', name: 'a' },
        { kind: 'constant', value: { kind: 'computed' } },
      ],
    })
  })
})

// The roots each bindable statement gives: its target list, ORDER BY, WHERE, OFFSET and LIMIT.
function statementRoots(): IrNode[][] {
  return statements.flatMap((statement) => {
    const { select, columns } = prepared(statement)
    if (columns === null) return []
    const raws = [
      ...((select['targetList'] as Raw[] | undefined) ?? []).map(
        (target) => (target['ResTarget'] as Raw)['val'],
      ),
      ...((select['sortClause'] as Raw[] | undefined) ?? []).map(
        (item) => (item['SortBy'] as Raw)['node'],
      ),
      ...laterClauses.flatMap((key) => (select[key] === undefined ? [] : [select[key]])),
    ]
    return [
      raws.flatMap((raw) => {
        const ir = bind(raw, columns)
        return ir === null ? [] : [ir]
      }),
    ]
  })
}

describe("with the evaluator's engine", () => {
  const simplified = (expression: string) => {
    const result = simplifyExpression(bound(expression), facts, evaluator.engine)
    if (result.outcome !== 'simplified') throw new Error(`${expression} raised`)
    return result
  }

  // Values PostgreSQL computes under the database's collation, the session's float output
  // setting or the server's time zone data.
  it.each([
    "'a' < 'B'",
    "lower('A')",
    '(0.1::float8 * 3)::text',
    "timezone('UTC', '2020-01-01 00:00'::timestamp)",
  ])('leaves %s not computed', (expression) => {
    const result = simplified(expression)
    expect(result.tree).toMatchObject({
      kind: 'constant',
      value: { kind: 'not-computed', reason: 'database' },
    })
    expect(result.evaluations.at(-1)?.answer).toMatchObject({
      kind: 'not-computed',
      reason: 'database',
    })
  })

  it('computes a comparison under the C collation', () => {
    expect(simplified(`'a' COLLATE "C" < 'B'`).tree).toMatchObject({
      kind: 'constant',
      value: { kind: 'computed', value: { isNull: false, truth: false } },
    })
  })

  it.each([
    ['(1 / 0) + (2147483647 + 1)', '22012'],
    ['(2147483647 + 1) + (1 / 0)', '22003'],
    ['CASE WHEN a > 5 THEN 1 / 0 ELSE a END', '22012'],
    ["('x' || 'y')::int", '22P02'],
  ])('fails planning at the first failure reached in %s', (expression, sqlstate) => {
    expect(simplifyExpression(bound(expression), facts, evaluator.engine)).toMatchObject({
      outcome: 'raises',
      error: { code: sqlstate },
    })
  })

  it('executes nothing behind a forcing constant or in a dead arm', () => {
    expect(simplified('true OR (1 / 0 = 1)').evaluations).toEqual([])
    const dead = simplified('CASE WHEN 1 + 1 = 3 THEN 1 / 0 ELSE a END')
    expect(dead.tree).toMatchObject({ kind: 'var', name: 'a' })
    expect(dead.evaluations.map((evaluation) => evaluation.answer.kind)).toEqual(['value', 'value'])
  })

  it('makes a strict call over a computed NULL a NULL without executing it', () => {
    const result = simplified('a + NULLIF(1, 1)')
    expect(result.tree).toMatchObject({ kind: 'constant', value: { kind: 'made', isNull: true } })
    expect(result.evaluations.map((evaluation) => evaluation.answer)).toMatchObject([
      { kind: 'value', value: { isNull: true } },
    ])
  })

  // Each statement alone node by node is the reference; each alone in rounds, and all of them in
  // rounds through one engine, must give the same.
  it('answers in rounds what answering node by node gives', () => {
    const perStatement = statementRoots()
    const measured = <T>(work: () => T): { result: T; milliseconds: number } => {
      const started = performance.now()
      const result = work()
      return { result, milliseconds: Math.round(performance.now() - started) }
    }
    let runs = 0
    const alone = measured(() =>
      perStatement.flatMap((roots) => {
        const engine = createEvaluatorEngine()
        const result = roots.map((root) => simplifyExpression(root, facts, engine.engine))
        runs += engine.runs()
        return result
      }),
    )
    const aloneRuns = runs
    runs = 0
    const aloneInRounds = measured(() =>
      perStatement.flatMap((roots) => {
        const engine = createEvaluatorEngine()
        const result = engine.simplifyAll(roots, facts)
        runs += engine.runs()
        return result
      }),
    )
    const shared = createEvaluatorEngine()
    const allInRounds = measured(() => shared.simplifyAll(perStatement.flat(), facts))
    console.log(
      JSON.stringify({
        statements: perStatement.length,
        roots: perStatement.flat().length,
        executions: alone.result.reduce((sum, result) => sum + result.evaluations.length, 0),
        alone: { runs: aloneRuns, milliseconds: alone.milliseconds },
        aloneInRounds: { runs, milliseconds: aloneInRounds.milliseconds },
        allInRounds: { runs: shared.runs(), milliseconds: allInRounds.milliseconds },
      }),
    )
    expect(aloneInRounds.result).toEqual(alone.result)
    expect(allInRounds.result).toEqual(alone.result)
  })
})

describe('why a value is not computed', () => {
  const answering =
    (answer: EngineAnswer): ConstantEngine =>
    (node) =>
      node.kind === 'call' ? answer : notSupported

  it.each(['database', 'unsupported'] as const)(
    'carries the reason %s from the engine to the constant and what depends on it',
    (reason) => {
      const engine = answering({ kind: 'not-computed', reason })
      const result = simplifyExpression(bound('(1 + 1) IS NULL'), facts, engine)
      if (result.outcome !== 'simplified') throw new Error(result.outcome)
      expect(result.tree).toMatchObject({
        kind: 'constant',
        value: { kind: 'not-computed', reason },
      })
      expect(result.evaluations.map((evaluation) => evaluation.answer)).toEqual([
        { kind: 'not-computed', reason },
      ])
    },
  )

  it('takes a value the database decides over one not supported in the same operands', () => {
    const engine: ConstantEngine = (node) =>
      node.kind === 'call' && node.call.signature === operator('+')
        ? { kind: 'not-computed', reason: 'unsupported' }
        : { kind: 'not-computed', reason: 'database' }
    const result = simplifyExpression(bound('(1 + 1) * (2 * 2)'), facts, engine)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({ value: { kind: 'not-computed', reason: 'unsupported' } })
  })

  it("answers with the evaluator's reason", () => {
    // The collation decides the comparison, which cannot fail over two strings and is not NULL.
    const database = simplifyExpression(bound("'a' < 'B'"), facts, evaluator.engine)
    if (database.outcome !== 'simplified') throw new Error(database.outcome)
    expect(database.evaluations.map((evaluation) => evaluation.answer)).toEqual([
      { kind: 'not-computed', reason: 'database', present: true },
    ])
    // An element of a constant array whose value the database decides leaves the array so.
    const array = simplifyExpression(bound("ARRAY[lower('A')]"), facts, evaluator.engine)
    if (array.outcome !== 'simplified') throw new Error(array.outcome)
    expect(array.tree).toMatchObject({ value: { kind: 'not-computed', reason: 'database' } })
    // A subscript the engine cannot write as a bound expression is not supported.
    const one: Simplified = {
      kind: 'constant',
      type: int4,
      value: { kind: 'made', isNull: false, truth: null },
      origins: [],
      facts: { typmod: -1, collation: { form: 'none' } },
    }
    expect(
      evaluator.engine({
        kind: 'subscript',
        type: int4,
        operand: one,
        upper: [one],
        lower: [],
        origins: [],
        facts: one.facts,
      }),
    ).toEqual({ kind: 'not-computed', reason: 'unsupported' })
  })
})

describe('a planning failure', () => {
  it('carries what the evaluator returns for the same failure at run time', () => {
    const runtime = evaluateBound([
      { expression: bound('1 / 0') as Extract<IrNode, { kind: 'eval-scalar' }>, type: int4 },
    ])?.[0]
    expect(runtime?.kind).toBe('Error')
    const error = evaluatorError(runtime!.value)
    expect(error).toEqual({ code: '22012', message: 'division by zero' })
    expect(simplifyExpression(bound('a + 1 / 0'), facts, evaluator.engine)).toEqual({
      outcome: 'raises',
      error,
      evaluations: [expect.objectContaining({ answer: { kind: 'raises', error } })],
    })
  })
})

describe('planner support functions', () => {
  it('knows of every one the inventory names whether it simplifies a call', () => {
    const named = new Set(
      builtinCallables().flatMap((callable) =>
        callable.kind !== 'operator' && callable.plannerSupport ? [callable.plannerSupport] : [],
      ),
    )
    expect(named.size).toBeGreaterThan(0)
    for (const identity of named) expect(plannerSupportHandling(identity), identity).not.toBeNull()
  })

  it('reads the support function from the inventory and a user routine from the catalog', () => {
    const varchar =
      'function:["pg_catalog","varchar"](pg_catalog."varchar",pg_catalog.int4,pg_catalog.bool)'
    expect(facts.support(varchar)).toBe(functionMetadata(varchar).plannerSupport)
    expect(plannerSupportHandling(facts.support(varchar)!)).toBe('simplifies')
    expect(
      facts.support('function:["pg_catalog","int4pl"](pg_catalog.int4,pg_catalog.int4)'),
    ).toBeNull()
    const user = 'function:["public","f_add1"](pg_catalog.int4)'
    expect(facts.support(user)).toBeNull()
    expect(catalogSimplificationFacts(new Map([[user, { support: varchar }]])).support(user)).toBe(
      varchar,
    )
    expect(facts.support('function:["public","nowhere"]()')).toBeUndefined()
  })

  it("finds each builtin range's bound comparisons in exactly one B-tree family", () => {
    for (const range of Object.keys(PG18_RANGE_TYPES)) {
      const operators = rangeBoundOperators(range)
      const subtype = builtinRangeType(range)!.subtype
      for (const [strategy, identity] of Object.entries(operators)) {
        expect(identity, `${range} ${strategy}`).not.toBeNull()
        expect(operatorMetadata(identity!).args).toEqual([subtype, subtype])
      }
    }
  })
})

// The pass runs again over the arguments it splices into an enclosing AND or OR. Those are its own
// output, which it leaves as it is, given these catalog facts for the nodes made by another route
// than the node's own case.
describe('a second pass over spliced arguments', () => {
  it("gives a negated operator a function with the decisive facts of the original's", () => {
    const decisive = (identity: string) => {
      const routine = functionMetadata(identity)
      return [
        routine.volatility,
        routine.strict,
        routine.sqlBody === true,
        routine.returnsSet,
        routine.result === 'pg_catalog.record',
        routine.plannerSupport !== undefined &&
        plannerSupportHandling(routine.plannerSupport) !== 'other'
          ? routine.plannerSupport
          : null,
      ]
    }
    const operators = builtinCallables().filter((callable) => callable.kind === 'operator')
    const negated = operators.filter((callable) => callable.negator !== null)
    expect(negated.length).toBeGreaterThan(0)
    for (const callable of negated)
      expect(
        decisive(operatorMetadata(callable.negator!).implementation),
        callableIdentity(callable),
      ).toEqual(decisive(callable.implementation))
  })

  it("compares a range's bounds with operators no support function or SQL body rewrites", () => {
    for (const range of Object.keys(PG18_RANGE_TYPES))
      for (const identity of Object.values(rangeBoundOperators(range))) {
        const routine = functionMetadata(operatorMetadata(identity!).implementation)
        expect(routine.plannerSupport, identity!).toBeUndefined()
        expect(routine.sqlBody, identity!).toBeUndefined()
      }
  })
})

// Checks of inline_function that no statement here reaches through the binder, which binds only
// calls of plain functions of one result.
describe('expanding a SQL function', () => {
  const strictAddOne = 'function:["public","fi_strict"](pg_catalog.int4)'
  const changed = (change: Partial<RoutineFacts>): SimplificationFacts => ({
    ...facts,
    routine: (identity) => {
      const routine = facts.routine(identity)
      return identity === strictAddOne && routine ? { ...routine, ...change } : routine
    },
  })
  const treeOf = (expression: string, using: SimplificationFacts): Simplified => {
    const result = simplifyExpression(bound(expression), using)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    return result.tree
  }

  it('expands a call that passes every check', () => {
    expect(treeOf('fi_strict(a)', facts)).toMatchObject({
      kind: 'call',
      call: { signature: operator('+') },
      operands: [{ kind: 'var', name: 'a' }, { kind: 'constant' }],
    })
  })

  it.each<[string, Partial<RoutineFacts>]>([
    ['a set-returning function', { returnsSet: true }],
    ['a function returning record', { returnsRecord: true }],
    ['a procedure', { kind: 'procedure' }],
    ['a function of another parameter count', { args: [] }],
  ])('keeps %s', (_, change) => {
    expect(treeOf('fi_strict(a)', changed(change))).toMatchObject({
      kind: 'call',
      call: { signature: strictAddOne },
    })
  })

  it('cannot tell where the body is not read', () => {
    expect(treeOf('fi_strict(a)', changed({ sql: undefined }))).toMatchObject({
      kind: 'unknown',
      reason: 'catalog-fact',
    })
  })

  it.each([
    [null, true],
    [['=X/postgres'], true],
    [['=X*/postgres', 'postgres=X/postgres'], true],
    [['postgres=X/postgres'], false],
    [['=r/postgres'], false],
  ])('reads EXECUTE for PUBLIC in %j', (acl, everyone) => {
    expect(executableByEveryone(acl)).toBe(everyone)
  })

  // An array cast's element conversion reads its element through a placeholder, which
  // contain_context_dependent_node finds bare among the arguments.
  it('keeps a function converting the elements of an array cast', () => {
    const array = bound('d')
    const node = {
      kind: 'array-coerce',
      type: 'array:pg_catalog.int4',
      sourceElementType: 'pg_catalog.int4',
      elementType: 'pg_catalog.int4',
      conversion: { kind: 'function', signature: strictAddOne, type: int4 },
      explicit: true,
      modifier: -1,
      operand: array.kind === 'eval-scalar' ? array.expression : array,
    } as EvalExpression
    const result = simplifyExpression(node, facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({
      kind: 'array-coerce',
      element: { kind: 'call', call: { signature: strictAddOne } },
    })
  })
})

describe('provenance', () => {
  it('keys the arm a CASE reduces to by the CASE, and drops the pruned arm', () => {
    const root = bound('CASE WHEN true THEN 1 ELSE a END')
    const result = simplifyExpression(root, facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    const byOrigin = simplifiedByOrigin(result.tree)
    const caseNode = root.kind === 'eval-scalar' ? root.expression : root
    expect(byOrigin.get(caseNode)).toEqual([result.tree])
    if (caseNode.kind !== 'case') throw new Error(caseNode.kind)
    expect(byOrigin.has(caseNode.otherwise)).toBe(false)
    expect(byOrigin.get(caseNode.branches[0]!.then)).toEqual([result.tree])
  })

  it('keys a negated operator by the NOT and by the operator', () => {
    const root = bound('NOT (a > 1)')
    const result = simplifyExpression(root, facts)
    if (result.outcome !== 'simplified') throw new Error(result.outcome)
    expect(result.tree).toMatchObject({
      kind: 'call',
      call: { signature: operator('<=') },
    })
    expect(result.tree.origins.map((origin) => origin.kind)).toEqual([
      'eval-boolean-logic',
      'eval-scalar',
      'call',
    ])
  })
})

describe('turned back into a bound tree', () => {
  // What the server runs for `expression` over t, beside the bound tree without parse facts.
  const planned = (expression: string) => {
    const target = (
      (selectOf(`SELECT ${expression} FROM t`)['targetList'] as Raw[])[0]!['ResTarget'] as Raw
    )['val']
    const columns = relationColumns.get('t')!
    const plain = bindCatalogValue(target, columns, { domains }).expression
    const withFacts = bindCatalogValue(
      target,
      columns,
      { domains },
      { parseFacts: true },
    ).expression
    const result = simplifyExpression(withFacts, facts, evaluator.engine)
    return { plain, planned: plannedExpression(result, { withFacts, plain }) }
  }

  it.each([
    'a + 1',
    'CASE WHEN a > 0 THEN a ELSE -a END',
    'CASE a WHEN 1 THEN b ELSE NULL END',
    'coalesce(a, 0)',
    'a IN (1, 2, 3)',
    'a BETWEEN 1 AND 5',
    "lower(b) = 'x'",
    'a::int8 > 2',
    '(a > 1) IS TRUE',
    'nullif(a, 0)',
    'greatest(a, 1)',
    'ARRAY[a, 1]',
    "b || 'x'",
    'c AND a > 0',
    'd[1] = a',
    'a IS DISTINCT FROM 1',
  ])('is the bound tree itself where the pass changes nothing: %s', (expression) => {
    const { plain, planned: result } = planned(expression)
    expect(result.kind).toBe('run')
    if (result.kind === 'run') expect(result.expression).toBe(plain)
  })

  it.each([
    ['(a / 0 = 1) OR true', { kind: 'certain', expression: { kind: 'boolean', value: true } }],
    ['a > 1 + 2', { expression: { operands: [{ kind: 'input' }, { kind: 'certain' }] } }],
    [
      'CASE WHEN 1 > 2 THEN a / 0 ELSE a END',
      { kind: 'eval-scalar', expression: { kind: 'input', name: 'a' } },
    ],
    [
      'coalesce(NULL, a, 2)',
      { expression: { kind: 'coalesce', operands: [{ kind: 'input' }, { kind: 'certain' }] } },
    ],
    ['NOT (a > 1)', { expression: { kind: 'call', call: { signature: operator('<=') } } }],
  ])('is what the server runs where the pass changes it: %s', (expression, shape) => {
    const { plain, planned: result } = planned(expression)
    expect(result.kind).toBe('run')
    if (result.kind !== 'run') return
    expect(result.expression).not.toBe(plain)
    expect(result.expression).toMatchObject(shape)
  })

  it('fails as planning fails, and leaves undecided what turns on the database', () => {
    expect(planned('CASE WHEN a > 0 THEN 1 ELSE 1 / 0 END').planned).toMatchObject({
      kind: 'raises',
      error: { code: '22012' },
    })
    expect(planned("CASE WHEN 'a' < 'B' THEN a ELSE 1 / 0 END").planned).toMatchObject({
      kind: 'undecided',
      reason: 'database',
    })
  })
})
