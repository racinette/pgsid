import { loweringChoices } from '../../src/codegen/shared/check-settings.js'
import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { parseSync } from 'libpg-query'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  prepareCheckRustValueGroup,
  type prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import {
  checkRustEntryName,
  checkRustValueEntryName,
  checkRustValueEntryNames,
} from '../../src/codegen/shared/check-rust-names.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkRustValueType } from '../../src/codegen/shared/check-rust-value-types.js'
import {
  runCheckParity,
  rustSettingArguments,
  type Outcome,
} from '../../tools/check-rust/parity.js'
import { compileEntries } from '../../tools/check-combinations/run-entries.js'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { computedResult, evaluateBound, planBound } from '../../src/query/expression-evaluation.js'
import { evaluatedExpression, renderedExpression } from '../../src/query/planned-expression.js'

// Closed expressions evaluated for their values. Each is checked twice in every target: its
// text rendering against the one PostgreSQL produces, and its typed value's state (a value,
// NULL or an error) against PostgreSQL's.
const expressions = [
  '1 + 2',
  '2147483647 + 1',
  '7 % 3',
  '-5 / 2',
  'abs(-3)',
  "int8 '9223372036854775807' + 1",
  '2::numeric / 3',
  'sqrt(2::numeric)',
  'round(2.5)',
  'power(2::numeric, 10)',
  'factorial(20)',
  '1.5::float8 * 2',
  '0.1::float8 + 0.2',
  "'ab' || 'cd'",
  "length('héllo')",
  "substr('abcdef', 2, 3)",
  "replace('aXbX', 'X', '-')",
  "repeat('ab', 3)",
  "lpad('7', 3, '0')",
  "position('c' in 'abc')",
  "md5('abc')",
  '1 > 2 OR true',
  'NOT (1 = 1)',
  'NULL::int + 1',
  'NULL::text IS NULL',
  'coalesce(NULL, 2, 3)',
  'nullif(1, 1)',
  'greatest(1, 5, 3)',
  "CASE WHEN 1 > 2 THEN 'a' ELSE 'b' END",
  '1 / 0',
  // The planner computes constants before anything runs: a failure there is the statement's,
  // even in a branch nothing selects, and a part a constant decides is never computed.
  '(1 / 0 = 1) OR true',
  'true OR (1 / 0 = 1)',
  '(1 / 0 = 1) AND false',
  'false AND (1 / 0 = 1)',
  'CASE WHEN 1 > 0 THEN 1 ELSE 1 / 0 END',
  'CASE WHEN ROW(1, 2) < ROW(1, 3) THEN 1 ELSE 1 / 0 END',
  'ROW(1, 2) < ROW(1, 3) OR 1 / 0 = 1',
  'CASE 1 WHEN 2 THEN 1 / 0 ELSE 3 END',
  'coalesce(1, 1 / 0)',
  'coalesce(NULL, 1 / 0)',
  'NULL::int + abs(1 / 0)',
  'abs(1 / 0) + NULL::int',
  "lpad('7', 1 / 0, NULL)",
  '(SELECT 1 / 0) = 1 OR true',
  '(SELECT 1 / 0) = 1 OR false',
  'CASE WHEN false THEN (SELECT 1 / 0) ELSE 1 END',
  "'abc'::int",
  'true::int',
  "'t'::bool",
  'ARRAY[1,2] || 3',
  'array_length(ARRAY[1,2,3], 1)',
  "(ARRAY['a','b'])[2]",
  `'{"a":1}'::jsonb -> 'a'`,
  "jsonb_build_object('k', 1)",
  "'[1,2]'::json ->> 1",
  "date '2024-01-31' + 1",
  "interval '1 day' * 2",
  "'1 day'::interval + '2 hours'::interval",
  "'\\x0102'::bytea",
  // Subqueries over rows the text writes out. None reaches an error PostgreSQL's planner would
  // raise before running them, since the evaluator follows the rows as written.
  'EXISTS (SELECT 1)',
  'EXISTS (SELECT 1 WHERE false)',
  'EXISTS (SELECT 1 / 0)',
  'EXISTS (VALUES (1), (2))',
  'EXISTS (SELECT 1 FROM (VALUES (1)) v(x) WHERE x = 2)',
  '(SELECT 1)',
  "(SELECT 'a')",
  '(SELECT NULL)',
  '(SELECT 1 WHERE false)',
  '(VALUES (1), (2))',
  "(SELECT x || 'b' FROM (VALUES ('a')) v(x))",
  '(SELECT x FROM (VALUES (1), (2)) v(x) WHERE x > 1)',
  '(SELECT x FROM (VALUES (1), (2)) v(x) WHERE x / (x - 1) > 0)',
  '(SELECT column2 FROM (VALUES (1, 2)) v)',
  "(SELECT v.x FROM (VALUES ('a', 1)) AS v(x, y) WHERE v.y = 1)",
  '(SELECT * FROM (VALUES (5)) v)',
  '(VALUES (1), (2.5))',
  'ARRAY(SELECT x * 2 FROM (VALUES (1), (2), (3)) v(x) WHERE x <> 2)',
  'ARRAY(SELECT 1 WHERE false)',
  "ARRAY(VALUES ('a'), (NULL))",
  '2 IN (SELECT x FROM (VALUES (1), (2)) v(x))',
  '3 IN (VALUES (1), (NULL))',
  '3 NOT IN (VALUES (1), (2))',
  "'b' IN (VALUES ('a'), ('b'))",
  '3 > ALL (VALUES (1), (2))',
  '1 > ALL (VALUES (1), (NULL))',
  '3 > ALL (VALUES (1), (NULL))',
  '1 = ANY (SELECT 1 WHERE false)',
  '1 = ALL (SELECT 1 WHERE false)',
  '1 = ANY (SELECT 1 / 0)',
  '1 < ANY (SELECT x FROM (VALUES (0), (2)) v(x) WHERE 4 / x > 0)',
  // Subqueries over the rows a set-returning call yields, fetched as the executor fetches them.
  'EXISTS (SELECT generate_series(1, 10000000000))',
  '5 IN (SELECT generate_series(1, 8))',
  '9 IN (SELECT x FROM generate_series(1, 8) x)',
  'ARRAY(SELECT x * 2 FROM generate_series(1, 3) AS g(x))',
  'ARRAY(SELECT generate_series(5, 1, -2))',
  '(SELECT generate_series(1, 2))',
  '(SELECT generate_series(1, 0))',
  '(SELECT x FROM generate_series(1, 3) x WHERE x > 2)',
  'ARRAY(SELECT generate_series(2147483646, 2147483647))',
  'ARRAY(SELECT generate_series(9223372036854775806, 9223372036854775807))',
  '(SELECT 1 FROM generate_series(1, 2, 0))',
  'EXISTS (SELECT generate_series(1, 0) WHERE 1 / 0 = 1)',
  'ARRAY(SELECT unnest(ARRAY[[1, 2], [3, NULL]]))',
  'ARRAY(SELECT u FROM unnest(ARRAY[3, 1, 2]) u WHERE u > 1)',
  'EXISTS (SELECT unnest(ARRAY[]::int[]))',
  'EXISTS (SELECT unnest(NULL::int[]))',
  '2 = ALL (SELECT generate_series(2, 2))',
  // Aggregates over such rows, advanced through their catalog rows' transition functions.
  '(SELECT count(*) FROM generate_series(1, 3))',
  '(SELECT count(*) FROM generate_series(1, 0))',
  '(SELECT sum(x) FROM (VALUES (1), (2), (NULL)) v(x))',
  '(SELECT sum(x) FROM generate_series(1, 0) x)',
  '(SELECT sum(x) FROM generate_series(2147483646, 2147483647) x)',
  '(SELECT max(x) FROM unnest(ARRAY[3, NULL, 9, 2]) x)',
  '(SELECT min(x) FROM unnest(ARRAY[NULL, NULL]::int[]) x)',
  '(SELECT avg(x) FROM generate_series(1, 4) x)',
  '(SELECT bool_and(x > 0) FROM generate_series(1, 3) x)',
  '(SELECT bool_or(x > 2) FROM generate_series(1, 2) x)',
  '(SELECT max(x) + min(x) FROM generate_series(4, 9) x WHERE x % 2 = 0)',
  'EXISTS (SELECT count(*) FROM generate_series(1, 0))',
  '(SELECT sum(10 / x) FROM generate_series(-1, 1) x)',
  '(SELECT max(x::float8) FROM generate_series(1, 3) x)',
  // LIMIT and OFFSET over rows in a fixed order, which stop the scan at the count.
  'ARRAY(SELECT generate_series(1, 10000000000) LIMIT 3)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x OFFSET 2)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x LIMIT 2 OFFSET 1)',
  '(SELECT x FROM generate_series(1, 5) x LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x LIMIT 0)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x LIMIT NULL)',
  'ARRAY(SELECT 1 LIMIT -1)',
  'ARRAY(SELECT 1 OFFSET -1)',
  'EXISTS (SELECT 1 / 0 LIMIT 1)',
  'EXISTS (SELECT x FROM generate_series(1, 3) x OFFSET 5)',
  '2 IN (SELECT x FROM generate_series(1, 5) x LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x WHERE 6 / (x - 2) > 0 LIMIT 1)',
  'ARRAY(SELECT 10 / (x - 1) FROM generate_series(1, 3) x OFFSET 1)',
  'ARRAY(VALUES (1), (2), (3) LIMIT 2)',
  // UNION ALL, whose arms are appended in order.
  'ARRAY(SELECT 1 UNION ALL SELECT 2 UNION ALL VALUES (3), (4))',
  'ARRAY(SELECT 1 UNION ALL SELECT 2.5)',
  "ARRAY(SELECT 'a' UNION ALL SELECT 'b')",
  'ARRAY(SELECT x FROM generate_series(1, 3) x WHERE x > 1 UNION ALL SELECT 9)',
  '(SELECT 1 UNION ALL SELECT 2)',
  '(SELECT 1 WHERE false UNION ALL SELECT 2)',
  '5 IN (SELECT 1 UNION ALL SELECT generate_series(4, 6))',
  'EXISTS (SELECT 1 WHERE false UNION ALL SELECT 1 WHERE false)',
  'ARRAY(SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 LIMIT 2 OFFSET 1)',
  'ARRAY(SELECT true UNION ALL VALUES (false), (NULL))',
  '2 = ANY (SELECT 1 / 0 UNION ALL SELECT 2)',
  'EXISTS (SELECT 1 WHERE false UNION ALL SELECT 10 / x FROM generate_series(0, 1) x)',
  // ORDER BY: every row is read, then sorted by each key in turn.
  'ARRAY(SELECT x FROM generate_series(1, 5) x ORDER BY x DESC)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1, 2]) x ORDER BY x)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x NULLS FIRST)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x DESC)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x DESC NULLS LAST)',
  'ARRAY(SELECT x FROM generate_series(1, 6) x ORDER BY x % 3, x DESC)',
  'ARRAY(SELECT x * 10 AS y FROM generate_series(1, 3) x ORDER BY y DESC)',
  'ARRAY(SELECT x * 10 AS x FROM generate_series(1, 3) x ORDER BY -x)',
  'ARRAY(SELECT 2 UNION ALL SELECT 1 UNION ALL SELECT 3 ORDER BY 1 DESC)',
  'ARRAY(VALUES (2), (1), (3) ORDER BY column1)',
  'ARRAY(SELECT x % 2 FROM generate_series(1, 4) x ORDER BY 1)',
  'ARRAY(SELECT x FROM unnest(ARRAY[1.0, 0.5, 1.00]) x ORDER BY x)',
  "ARRAY(SELECT x FROM unnest(ARRAY['b', 'a', 'B']) x ORDER BY x COLLATE \"C\")",
  '(SELECT x FROM generate_series(1, 5) x ORDER BY x DESC LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 9) x ORDER BY x DESC LIMIT 2 OFFSET 3)',
  'ARRAY(SELECT 10 / x FROM generate_series(-1, 1) x ORDER BY 1)',
  '(SELECT 10 / x FROM generate_series(-1, 1) x ORDER BY x DESC LIMIT 1)',
  'EXISTS (SELECT 10 / x FROM generate_series(0, 2) x ORDER BY 1)',
  'EXISTS (SELECT 10 / x FROM generate_series(0, 2) x ORDER BY 1 OFFSET 1)',
  '3 = ANY (SELECT x FROM generate_series(1, 5) x ORDER BY x DESC)',
  'ARRAY(SELECT generate_series(1, x) FROM generate_series(1, 3) x ORDER BY 1 DESC)',
  // A sort key without a row column orders nothing, so a limit stops the scan as if unsorted.
  "(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text LIMIT 1)",
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 2 + 3 LIMIT 1)',
  '(SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 ORDER BY 1 LIMIT 1)',
  'EXISTS (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 2 + 3)',
  '10 <= ANY (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 2 + 3)',
  "20 < ALL (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text)",
  "(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text)",
  "(SELECT 10 / x FROM generate_series(1, -1, -2) x ORDER BY 'a'::text)",
  "ARRAY(SELECT x FROM generate_series(1, 3) x ORDER BY 'a'::text LIMIT 2)",
  "EXISTS (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY 'a'::text)",
  '(SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY 2 + 3 LIMIT 1)',
  // A dropped key is still computed for each row the scan reaches.
  '(SELECT x FROM generate_series(1, 2) x ORDER BY 10 / (SELECT 0) LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 0) x ORDER BY 10 / (SELECT 0))',
  // A key that reads the row still sorts, so every row is read first.
  "(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 'a'::text, x DESC LIMIT 1)",
  '10 <= ANY (SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 2 + 3, x)',
  'ARRAY(SELECT x FROM generate_series(1, 4) x ORDER BY 2 + 3, x % 2, x DESC)',
  'EXISTS (SELECT DISTINCT 1, x % 2 FROM generate_series(1, 4) x ORDER BY 1 OFFSET 1)',
  'EXISTS (SELECT DISTINCT 1, x % 2 FROM generate_series(1, 4) x ORDER BY 1 OFFSET 2)',
  '(SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION ALL SELECT 2 ORDER BY 1 LIMIT 1)',
  // A set-returning output no key names is expanded once the rows are sorted, only for the
  // rows the consumer reaches.
  '(SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC LIMIT 1)',
  'ARRAY(SELECT generate_series(1, 2 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC LIMIT 2)',
  'EXISTS (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  '3 <= ANY (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  'ARRAY(SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  'ARRAY(SELECT generate_series(1, x) FROM generate_series(1, 3) x ORDER BY x DESC LIMIT 4)',
  // Plans cost chooses between, where the evaluator's choice is the one the server takes here:
  // DISTINCT over outputs that are one value keeps the first row (a LIMIT 1, or a hash of every
  // row), and a UNION arm of such outputs is read whole (a hash, or a merge that reads it
  // lazily).
  'ARRAY(SELECT DISTINCT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0)',
  '(SELECT DISTINCT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0)',
  'ARRAY(SELECT DISTINCT 1 FROM generate_series(1, 3) x)',
  'ARRAY(SELECT DISTINCT x FROM generate_series(1, 3) x WHERE x = 2)',
  'ARRAY(SELECT DISTINCT x FROM generate_series(1, 0, -1) x WHERE x = 1 AND 10 / x > 0)',
  'ARRAY(SELECT DISTINCT 10 / x FROM generate_series(1, 0, -1) x WHERE x = 1 OR x = 0)',
  'EXISTS (SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION SELECT 2)',
  'ARRAY(SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION SELECT 2 ORDER BY 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x WHERE x = 2 UNION SELECT 5 ORDER BY 1)',
  // A WHERE that may equate the key with a constant, where no later row fails.
  '(SELECT x FROM generate_series(1, 3) x WHERE x = 2 ORDER BY x LIMIT 1)',
  // A WHERE that equates no key with a constant leaves the sort in place.
  '(SELECT 10 / x FROM generate_series(-1, 1) x WHERE x > -1 ORDER BY x DESC LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(-2, 2) x WHERE x % 2 = 0 ORDER BY x DESC LIMIT 1)',
  // DISTINCT and UNION: rows equal on every output are one row.
  'ARRAY(SELECT DISTINCT x % 3 FROM generate_series(1, 9) x ORDER BY 1)',
  'ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[2, NULL, 1, 2, NULL]) x ORDER BY x DESC)',
  '(SELECT DISTINCT x % 2 FROM generate_series(2, 8, 2) x)',
  '(SELECT DISTINCT x % 2 FROM generate_series(1, 4) x)',
  'ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[1.0, 2, 1.00]) x ORDER BY x)',
  '(SELECT DISTINCT x FROM unnest(ARRAY[5, 5, 5]) x)',
  'EXISTS (SELECT DISTINCT 10 / x FROM generate_series(0, 1) x)',
  '3 IN (SELECT 1 UNION SELECT 3 UNION SELECT 1)',
  'ARRAY(SELECT 2 UNION SELECT 1 UNION SELECT 2 ORDER BY 1)',
  '(SELECT 1 UNION SELECT 1)',
  '(SELECT 1 UNION SELECT 2)',
  'ARRAY(SELECT NULL::integer UNION SELECT NULL::integer)',
  'ARRAY(SELECT x FROM unnest(ARRAY[1, 2]) x UNION SELECT 2 UNION SELECT 3 ORDER BY 1 DESC LIMIT 2)',
  'EXISTS (SELECT 10 / x FROM generate_series(0, 1) x UNION SELECT 1)',
  'ARRAY(SELECT 1 UNION SELECT 1.5 UNION SELECT 1.0 ORDER BY 1)',
  // INTERSECT and EXCEPT: the first arm's rows grouped with the second's equal to them, NULLs
  // equal, each group yielded as many times as the operation counts it.
  'ARRAY(SELECT x FROM generate_series(1, 5) x INTERSECT SELECT x FROM generate_series(3, 8) x ORDER BY 1)',
  'ARRAY(SELECT x % 3 FROM generate_series(1, 7) x INTERSECT ALL SELECT x % 3 FROM generate_series(1, 4) x ORDER BY 1)',
  'ARRAY(SELECT x % 3 FROM generate_series(1, 7) x EXCEPT SELECT 1 ORDER BY 1 DESC)',
  'ARRAY(SELECT x % 3 FROM generate_series(1, 7) x EXCEPT ALL SELECT x % 3 FROM generate_series(1, 4) x ORDER BY 1)',
  '(SELECT 1 EXCEPT SELECT 1)',
  'EXISTS (SELECT 1 INTERSECT SELECT 2)',
  'EXISTS (SELECT x FROM generate_series(1, 5) x EXCEPT SELECT x FROM generate_series(1, 5) x)',
  'ARRAY(SELECT x FROM unnest(ARRAY[2, NULL, NULL, 1]) x INTERSECT ALL SELECT x FROM unnest(ARRAY[NULL, 2, NULL]::int[]) x ORDER BY 1)',
  'ARRAY(SELECT x FROM unnest(ARRAY[2, NULL, 1]) x EXCEPT SELECT NULL::int ORDER BY 1)',
  "ARRAY(SELECT x FROM unnest(ARRAY['b', 'a']) x INTERSECT SELECT 'a' COLLATE \"C\" ORDER BY 1)",
  // INTERSECT binds tighter than UNION and EXCEPT, which group left to right.
  'ARRAY(SELECT x FROM generate_series(1, 5) x EXCEPT SELECT x FROM generate_series(2, 3) x INTERSECT SELECT x FROM generate_series(3, 4) x ORDER BY 1)',
  'ARRAY((SELECT x FROM generate_series(1, 5) x EXCEPT SELECT x FROM generate_series(2, 3) x) INTERSECT SELECT x FROM generate_series(3, 4) x ORDER BY 1)',
  'ARRAY(SELECT 1 UNION ALL SELECT x FROM generate_series(1, 3) x INTERSECT SELECT 2 UNION ALL SELECT 2 ORDER BY 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x UNION SELECT 7 EXCEPT ALL SELECT 2 ORDER BY 1)',
  'ARRAY((SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 2) EXCEPT ALL (SELECT 1 UNION ALL SELECT 3) ORDER BY 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x INTERSECT SELECT 2 EXCEPT SELECT 3 UNION ALL SELECT 5 ORDER BY 1 DESC)',
  // Each column's type unified across the arms.
  'ARRAY(SELECT x::int8 FROM generate_series(1, 3) x EXCEPT SELECT 2 ORDER BY 1)',
  'ARRAY(SELECT 2 EXCEPT SELECT x::float8 FROM generate_series(1, 3) x)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x INTERSECT SELECT count(*) FROM generate_series(1, 2))',
  // ORDER BY and LIMIT over the result.
  'ARRAY(SELECT x FROM generate_series(1, 4) x INTERSECT SELECT x FROM generate_series(2, 9) x ORDER BY 1 DESC LIMIT 2)',
  'ARRAY(SELECT x FROM generate_series(1, 4) x EXCEPT SELECT 2 ORDER BY 1 LIMIT 1 OFFSET 1)',
  // The first arm is read whole, then the second only where the first has a row.
  '(SELECT x FROM generate_series(1, 0) x EXCEPT SELECT 10 / x FROM generate_series(0, 1) x)',
  '(SELECT x FROM generate_series(1, 2) x EXCEPT SELECT 10 / x FROM generate_series(0, 1) x)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT x FROM generate_series(1, 2) x)',
  // DISTINCT ON: of the rows equal on its keys, the first in the order ORDER BY gives them.
  'ARRAY(SELECT DISTINCT ON (x % 3) x FROM generate_series(1, 9) x ORDER BY x % 3, x DESC)',
  'ARRAY(SELECT DISTINCT ON (x % 2, x % 3) x FROM generate_series(1, 12) x ORDER BY x % 3, x % 2, x)',
  'ARRAY(SELECT DISTINCT ON (m) x % 3 AS m FROM generate_series(1, 9) x ORDER BY x % 3 DESC)',
  'ARRAY(SELECT DISTINCT ON (x % 3) x * 10 FROM generate_series(1, 9) x ORDER BY x % 3, x * 10 DESC)',
  '(SELECT DISTINCT ON (1 = 1) x FROM generate_series(1, 9) x ORDER BY 1 = 1, x DESC)',
  '(SELECT DISTINCT ON (1 = 1) 10 / x FROM generate_series(1, 0, -1) x)',
  'ARRAY(SELECT DISTINCT ON (x % 2) 10 / (x - 3) FROM generate_series(1, 4) x ORDER BY x % 2, x)',
  'ARRAY((SELECT DISTINCT ON (x % 3) x FROM generate_series(1, 9) x ORDER BY x % 3, x DESC) INTERSECT SELECT x FROM generate_series(7, 8) x ORDER BY 1)',
  // IN and ANY whose comparison hashes take the hashed plan, which reads every row before it
  // compares, as the server does for rows this few; ALL, and a comparison that does not hash,
  // stop at the row that decides.
  '5 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '5 NOT IN (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '10 = ANY (SELECT 10 / x FROM generate_series(2, 1, -1) x)',
  '3 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '3 = ANY (SELECT nullif(10 / x, 10) FROM generate_series(2, 1, -1) x)',
  '5 = ANY (SELECT nullif(10 / x, 10) FROM generate_series(2, 0, -1) x)',
  '3 NOT IN (SELECT nullif(10 / x, 10) FROM generate_series(2, 1, -1) x)',
  '5.0 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '5 = ANY (SELECT 10 / x FROM (VALUES (2), (1), (0)) v(x))',
  '5 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x LIMIT 2)',
  '3 = ANY (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  'ARRAY[5] = ANY (SELECT ARRAY[10 / x] FROM generate_series(2, 1, -1) x)',
  '5 <> ALL (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  "B'0101' = ANY (SELECT (10 / x)::bit(4) FROM generate_series(2, 0, -1) x)",
]
// Whether the server may hash an equality that looks its hashing up on the compared type is not
// modelled, so a row after the match that fails leaves the answer not computed in every context.
const typeHashed = ['ARRAY[5] = ANY (SELECT ARRAY[10 / x] FROM generate_series(2, 0, -1) x)']
// Case mapping follows the database's character classification, which no declared setting
// here names, so these stay unresolved.
const contextual = [
  "upper('x')",
  "lower('Ä')",
  // Which branch the planner keeps turns on the database's collation, and with it whether
  // planning fails.
  "CASE WHEN 'a' < 'B' THEN 1 ELSE 1 / 0 END",
  // The sorted set operation compares its text rows by the database's collation.
  "ARRAY(SELECT x FROM unnest(ARRAY['b', 'a']) x INTERSECT SELECT 'a' ORDER BY 1)",
]

const context = {
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  extraFloatDigits: 1,
  byteaOutput: 'hex',
  timeZone: 'UTC',
  rowOrder: 'sorted',
} as const

const expressionOf = (sql: string): unknown =>
  (
    parseSync(`SELECT ${sql}`) as {
      stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
    }
  ).stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val

const probe = `
fn value_probe_text(actual: TextValue, expected: TextValue) -> BoolValue {
    if let TextValue::Value(text) = actual {
        if let TextValue::Value(wanted) = expected {
            return BoolValue::Value(text == wanted);
        }
        return BoolValue::Value(false);
    }
    if let TextValue::Null = actual {
        return BoolValue::Null;
    }
    if let TextValue::Error(error) = actual {
        return BoolValue::Error(error);
    }
    if let TextValue::Unimplemented = actual {
        return bool_unresolved(2);
    }
    bool_unresolved(1)
}
`

const prefixOf = (type: string): string =>
  checkRustValueType(type)
    .slice(0, -'Value'.length)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()

// Each expression's text and state in every target against PostgreSQL's, except that those
// `unresolved` names must come out unknown, and those `unmodelled` names not computed.
const verify = async (
  all: readonly string[],
  unresolved: readonly string[],
  context: CheckExecutionContext,
  unmodelled: readonly string[] = [],
): Promise<void> => {
  const pg = await PGlite.create()
  await pg.exec(
    "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'",
  )
  const server: Outcome[] = []
  const texts: (string | null)[] = []
  for (const sql of all) {
    try {
      const row = (await pg.query<{ t: string | null }>(`SELECT (${sql})::text AS t`)).rows[0]!
      texts.push(row.t)
      server.push(row.t === null ? { kind: 'Null' } : { kind: 'True' })
    } catch (error) {
      texts.push(null)
      server.push({
        kind: 'Error',
        value: { state: parseInt((error as { code: string }).code, 36) },
      })
    }
  }
  await pg.close()

  const values: Parameters<typeof prepareCheckRustValueGroup>[0][number][] = []
  const typeOf: string[] = []
  // Each value is computed as the server runs it once its planner has simplified it, and its
  // text is the rendering of what the server computes.
  const engine = createEvaluatorEngine(loweringChoices(context))
  const plan = (root: unknown, bound: ReturnType<typeof bindCatalogValue>) =>
    planBound(
      engine,
      [
        {
          expression: bound.expression,
          withFacts: bindCatalogValue(root, [], {}, { parseFacts: true }).expression,
        },
      ],
      [],
    )[0]!.planned
  all.forEach((sql, index) => {
    const typed = bindCatalogValue(expressionOf(sql))
    const text = bindCatalogValue(expressionOf(`(${sql})::text`))
    expect([sql, typed.expression.kind], sql).not.toEqual([sql, 'uncertain'])
    expect(text.type, sql).toBe('pg_catalog.text')
    typeOf.push(typed.type!)
    const planned = plan(expressionOf(sql), typed)
    values.push(
      {
        expression: evaluatedExpression(planned, typed.type!) as never,
        type: typed.type!,
        ...checkRustValueEntryNames('typed', String(index)),
      },
      {
        expression: (renderedExpression(
          planned,
          typed.expression,
          text.expression,
          'pg_catalog.text',
        ) ??
          evaluatedExpression(
            plan(expressionOf(`(${sql})::text`), text),
            'pg_catalog.text',
          )) as never,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames('text', String(index)),
      },
    )
  })
  const prepared = prepareCheckRustValueGroup(values, loweringChoices(context))
  expect(prepared.values.filter((value) => value.kind === 'unsupported')).toEqual([])

  const entry = (constraint: string) =>
    checkRustEntryName({ schema: 'public', kind: 'table', owner: 'values', constraint })
  // A generated entry's call under the context's settings.
  const call = (kind: 'typed' | 'text', index: number): string => {
    const value = prepared.values[index * 2 + (kind === 'typed' ? 0 : 1)]!
    const settings = value.kind === 'supported' ? value.settings : []
    return `${checkRustValueEntryName(kind, String(index))}(${rustSettingArguments(settings, context)})`
  }
  const checks: string[] = []
  const names: string[] = []
  const fixtures: { name: string; row: Record<string, never>; expected: Outcome }[] = []
  all.forEach((sql, index) => {
    const textName = entry(`text_${index}`)
    const stateName = entry(`state_${index}`)
    const literal = JSON.stringify(texts[index] ?? '')
    checks.push(
      `pub fn ${textName}() -> CheckOutcome {\n    let actual = ${call('text', index)};\n    let expected = make_text_value(${literal});\n    let result = value_probe_text(actual, expected);\n    check_from_bool(result)\n}`,
      `pub fn ${stateName}() -> CheckOutcome {\n    let value = ${call('typed', index)};\n    let result = ${prefixOf(typeOf[index]!)}_is_null(value);\n    check_from_bool(result)\n}`,
    )
    names.push(`text_${index}`, `state_${index}`)
    const expected = server[index]!
    const open: Outcome | null = unresolved.includes(sql)
      ? { kind: 'Unknown' }
      : unmodelled.includes(sql)
        ? { kind: 'Unimplemented' }
        : null
    fixtures.push(
      {
        name: `text_${index}`,
        row: {},
        expected: open ?? expected,
      },
      {
        name: `state_${index}`,
        row: {},
        expected:
          open ??
          (expected.kind === 'True'
            ? { kind: 'False' }
            : expected.kind === 'Null'
              ? { kind: 'True' }
              : expected),
      },
    )
  })
  const source = prepared.source!
  const evaluators = source.modules.find((module) => module.name === 'checks')!
  // The probe helper is test scaffolding beside the generated entries, outside their dialect.
  const entries = checks.join('\n') + '\n'
  evaluators.files.push({ path: 'test/values.rs', source: probe + entries })
  const group: ReturnType<typeof prepareCheckRustGroup> = {
    source,
    evaluatorSource: evaluators.files[0]!.source + entries,
    requiresRegex: source.modules.some((module) => module.name === 'regex_engine'),
    checks: names.map((name) => ({ kind: 'supported', entryName: entry(name), inputs: [] })),
  }
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-values-'))
  try {
    await runCheckParity(directory, 'valuesparity', group, names, fixtures)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

it('evaluates closed expressions to the values and states PostgreSQL computes in every target', async () => {
  await verify([...expressions, ...contextual, ...typeHashed], contextual, context, typeHashed)
}, 900_000)

// Where cost picks between plans that compute different rows, a context that does not declare
// the evaluator's own choice gets an answer only where every plan gives it.
const planned = [
  '(SELECT DISTINCT 1 FROM generate_series(1, 3) x)',
  'ARRAY(SELECT DISTINCT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0)',
  '(SELECT DISTINCT 1 FROM generate_series(0, 1) x WHERE 10 / x > 0)',
  'EXISTS (SELECT 1 FROM generate_series(1, 3) x WHERE 10 / x > 0 UNION SELECT 2)',
  'EXISTS (SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION SELECT 2)',
  'ARRAY(SELECT DISTINCT x FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 AND x = 1)',
  'ARRAY(SELECT DISTINCT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x = 10)',
  'ARRAY(SELECT DISTINCT x FROM generate_series(1, 3) x WHERE x = 2)',
  '5 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '5 NOT IN (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '3 = ANY (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  '10 = ANY (SELECT 10 / x FROM generate_series(2, 1, -1) x)',
  '3 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '5 <> ALL (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  "B'0101' = ANY (SELECT (10 / x)::bit(4) FROM generate_series(2, 0, -1) x)",
  'ARRAY[5] = ANY (SELECT ARRAY[10 / x] FROM generate_series(2, 1, -1) x)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x INTERSECT SELECT x FROM generate_series(3, 8) x ORDER BY 1)',
  'ARRAY(SELECT x FROM generate_series(1, 4) x INTERSECT SELECT x FROM generate_series(2, 9) x ORDER BY 1 DESC LIMIT 2)',
  '(SELECT x FROM generate_series(1, 4) x INTERSECT SELECT 3)',
  'EXISTS (SELECT x FROM generate_series(1, 5) x EXCEPT SELECT x FROM generate_series(1, 5) x)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT x FROM generate_series(1, 2) x)',
  '(SELECT x FROM generate_series(1, 2) x INTERSECT SELECT 10 / x FROM generate_series(0, 1) x)',
  'ARRAY(SELECT DISTINCT ON (x % 3) x FROM generate_series(1, 9) x ORDER BY x % 3, x DESC)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x INTERSECT SELECT x FROM generate_series(3, 8) x)',
  'ARRAY(SELECT x FROM generate_series(1, 4) x INTERSECT SELECT x FROM generate_series(2, 9) x LIMIT 2)',
  'ARRAY(SELECT 1.0 INTERSECT SELECT 1)',
  'ARRAY(SELECT 1.0 UNION ALL SELECT 1.00 EXCEPT ALL SELECT 1)',
  '(SELECT x FROM generate_series(1, 0) x INTERSECT SELECT 10 / x FROM generate_series(0, 1) x)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT 1 WHERE false)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT 10 / (x - 1) FROM generate_series(1, 2) x)',
  'ARRAY(SELECT DISTINCT ON (x % 3) x FROM generate_series(1, 9) x ORDER BY x % 3)',
  'ARRAY(SELECT DISTINCT ON (x) x FROM unnest(ARRAY[1.0, 2, 1.00]) x ORDER BY x)',
  ...typeHashed,
]
// A plan that stops after the first row and one that reads every row part where a later row
// fails: a LIMIT 1 or a hash for DISTINCT, a merge or a hash for a UNION arm, and a comparison
// row by row or a hash for IN and ANY.
const parted = [
  'ARRAY(SELECT DISTINCT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0)',
  'ARRAY(SELECT DISTINCT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x = 10)',
  'EXISTS (SELECT 1 FROM generate_series(1, 0, -1) x WHERE 10 / x > 0 UNION SELECT 2)',
  '5 = ANY (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '5 NOT IN (SELECT 10 / x FROM generate_series(2, 0, -1) x)',
  '3 = ANY (SELECT generate_series(1, 10 / x) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  // A set operation's groups come in the order a hash leaves them, and below a limit only the
  // first of them in that order.
  'ARRAY(SELECT x FROM generate_series(1, 5) x INTERSECT SELECT x FROM generate_series(3, 8) x)',
  'ARRAY(SELECT x FROM generate_series(1, 4) x INTERSECT SELECT x FROM generate_series(2, 9) x LIMIT 2)',
  // A group keeps a row of the arm read first, the first as read, or the first an unstable sort
  // leaves; DISTINCT ON likewise of the rows tying on every key.
  'ARRAY(SELECT 1.0 INTERSECT SELECT 1)',
  'ARRAY(SELECT 1.0 UNION ALL SELECT 1.00 EXCEPT ALL SELECT 1)',
  'ARRAY(SELECT DISTINCT ON (x % 3) x FROM generate_series(1, 9) x ORDER BY x % 3)',
  'ARRAY(SELECT DISTINCT ON (x) x FROM unnest(ARRAY[1.0, 2, 1.00]) x ORDER BY x)',
  // INTERSECT reads first the arm with fewer estimated groups, which the other order's failure
  // or empty arm tells apart.
  '(SELECT x FROM generate_series(1, 0) x INTERSECT SELECT 10 / x FROM generate_series(0, 1) x)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT 1 WHERE false)',
  '(SELECT 10 / x FROM generate_series(0, 1) x INTERSECT SELECT 10 / (x - 1) FROM generate_series(1, 2) x)',
]
it('leaves open what the plan cost picks decides, unless the context takes its own', async () => {
  const { rowOrder: _rowOrder, ...undeclared } = context
  await verify(planned, parted, undeclared, typeHashed)
}, 900_000)

// A value the evaluator computes whole may hold a part it does not tell; a planned constant over
// such a value counts as computed without failing. That holds because a part stays untold inside
// a value only where computing it cannot fail: a part whose failure is not told, and a
// constructor whose own failure turns on an untold part, leave the whole value untold.
it('keeps a part of a value untold only where computing it cannot fail', async () => {
  const encoded = { serverEncoding: 'UTF8' } as const
  const evaluated = (sql: string, settings: CheckExecutionContext) => {
    const bound = bindCatalogValue(expressionOf(sql))
    return evaluateBound([{ expression: bound.expression, type: bound.type! }], settings)![0]
  }
  // Without the collation declared, upper's value is not told, though upper cannot fail.
  const partial = evaluated("ARRAY[upper('abc'), 'x']", encoded)
  expect(partial?.kind).toBe('Value')
  expect(
    (partial?.value as { elements: { kind: string }[] }).elements.map((element) => element.kind),
  ).toEqual(['Unknown', 'Text'])
  expect(evaluated("ROW(ascii(upper('a')), 'x')", encoded)?.kind).toBe('Value')
  // chr fails in some server encodings, here not declared.
  expect(evaluated('ARRAY[chr(300)]', {})?.kind).toBe('Unknown')
  // The range constructor fails when its lower bound exceeds the upper one, and an array of
  // arrays when they differ in length.
  expect(evaluated("int4range(ascii(upper('a')), 0)", encoded)?.kind).toBe('Unknown')
  expect(evaluated("ARRAY[string_to_array(upper('a,b'), ','), ARRAY['x']]", encoded)?.kind).toBe(
    'Unknown',
  )
  const engine = createEvaluatorEngine({})
  const planned = (sql: string) =>
    planBound(
      engine,
      [
        {
          expression: bindCatalogValue(expressionOf(sql)).expression,
          withFacts: bindCatalogValue(expressionOf(sql), [], {}, { parseFacts: true }).expression,
        },
      ],
      [],
    )[0]!.planned
  // The constant over a part that cannot fail is present, so the test over it is decided.
  expect(planned("ARRAY[upper('abc'), 'x'] IS NOT NULL")).toEqual({
    kind: 'run',
    expression: {
      kind: 'eval-scalar',
      expression: {
        kind: 'certain',
        expression: { kind: 'boolean', type: 'pg_catalog.bool', value: true },
      },
    },
  })
  // One over a part that may fail is computed first, whatever reads it.
  expect(JSON.stringify(planned("int4range(ascii(upper('a')), 0) IS NOT NULL"))).toContain(
    '"datum":true',
  )
}, 120_000)

// The roles an aclitem names are the database's, so its text is left to run; the comparison of
// aclitem arrays, which fails for want of an ordering, is computed before the constant FALSE of
// the second comparison decides the AND, and stays first in what runs.
const ranFirst =
  "'t'::bool BETWEEN ('{}'::aclitem[] NOT BETWEEN '{=r*w/postgres}'::aclitem[] AND '{=r/postgres}'::aclitem[]) AND 'f'::bool"

it('answers a planned constant alone only where nothing before it is left to run', () => {
  const engine = createEvaluatorEngine({})
  const plannedOf = (sql: string) => {
    const root = expressionOf(sql)
    return planBound(
      engine,
      [
        {
          expression: bindCatalogValue(root).expression,
          withFacts: bindCatalogValue(root, [], {}, { parseFacts: true }).expression,
        },
      ],
      [],
    )[0]!
  }
  const left = plannedOf(ranFirst)
  expect(left.planned.kind).toBe('run')
  expect(computedResult(engine, left.simplification!)).toBeUndefined()
  const bound = bindCatalogValue(expressionOf(ranFirst))
  expect(
    evaluateBound([
      { expression: evaluatedExpression(left.planned, bound.type!), type: bound.type! },
    ])![0]?.kind,
  ).toBe('Unknown')
  const whole = plannedOf(
    "'t'::bool BETWEEN ('{}'::int4[] NOT BETWEEN '{1}' AND '{2}') AND 'f'::bool",
  )
  expect(computedResult(engine, whole.simplification!)).toEqual({ kind: 'Value', value: false })
})

// A simple CASE over constants whose WHEN computes a constant argument first compares the test
// value in the body: under the guard of a constant left to run before it, and with nothing
// computed first.
it('compares a constant CASE test value wherever it is computed', () => {
  const engine = createEvaluatorEngine({})
  const evaluated = (sql: string) => {
    const root = expressionOf(sql)
    const bound = bindCatalogValue(root)
    const [{ planned }] = planBound(
      engine,
      [
        {
          expression: bound.expression,
          withFacts: bindCatalogValue(root, [], {}, { parseFacts: true }).expression,
        },
      ],
      [],
    ) as [ReturnType<typeof planBound>[number]]
    expect(planned.kind).toBe('run')
    return evaluateBound([
      { expression: evaluatedExpression(planned, bound.type!), type: bound.type! },
    ])?.[0]
  }
  expect(
    evaluated(
      "CASE 'abc'::text WHEN COLLATION FOR ('{=r/postgres}'::aclitem[]) THEN 'same' ELSE 'other' END",
    )?.kind,
  ).toBe('Unknown')
  // COLLATION FOR fails over a type without a collation.
  expect(
    evaluated("CASE 'abc'::text WHEN COLLATION FOR ('1'::int4) THEN 'same' ELSE 'other' END")?.kind,
  ).toBe('Error')
})

// A text past the longest string or array the JavaScript engine holds is one the server builds or
// runs out of memory for, so the TypeScript evaluator leaves it to the database where Rust and Go
// hold it, run as a target's code or folding; where the server refuses the length before
// building, its error is the answer.
it('leaves a text past the engine’s longest string to the database, as a value', () => {
  const entries = (sqls: readonly string[]) =>
    sqls.map((sql) => {
      const bound = bindCatalogValue(expressionOf(sql))
      return { expression: bound.expression, type: bound.type! }
    })
  const run = (sqls: readonly string[]) =>
    compileEntries(entries(sqls), {}).map((entry, at) => [
      sqls[at],
      entry.kind === 'entry' ? entry.run(new Map()) : entry,
    ])
  const folded = (sqls: readonly string[]) => {
    const results = evaluateBound(entries(sqls))
    return sqls.map((sql, at) => [sql, results?.[at]])
  }
  // Lengths of 2^29 characters, which the engine refuses and a varlena holds.
  expect(() => 'a'.repeat(2 ** 29)).toThrow(RangeError)
  const held = [
    "octet_length(repeat('a', 536870912))",
    "bpchar('a'::bpchar, 536870916, true) IS NULL",
    "octet_length(rpad('', 268435454, '😀'))",
    "octet_length(format('%536870912s', 'a'))",
  ]
  // Run, an evaluation names the engine's length; folded, its unknown is marked as met there.
  expect(run(held)).toEqual(
    held.map((sql) => [
      sql,
      { kind: 'unknown', named: expect.stringContaining('longest string or array') },
    ]),
  )
  expect(folded(held)).toEqual(held.map((sql) => [sql, { kind: 'Unknown', engineLength: true }]))
  // A bit string is held packed, so one of 2^29 bits is 64 MiB of bytes and is computed.
  const packed = 'length(pg_catalog."bit"(1, 536870912))'
  expect(run([packed])).toEqual([[packed, { kind: 'value', text: '536870912' }]])
  expect(folded([packed])).toEqual([[packed, { kind: 'Value', value: 536870912 }]])
  // Past 1 GB: repeat and the padding functions refuse the length, and a blank-padded text past it
  // is an allocation the server refuses.
  // The server's message, but where it names the size it refused, which the error does not carry.
  const refused = [
    ["repeat('ab', 536870912)", '54000', 'requested length too large'],
    ["rpad('a', 268435455)", '54000', 'requested length too large'],
    [
      "bpchar('a'::bpchar, 1073741824, true)",
      'XX000',
      'invalid memory alloc request size 1073741824',
    ],
  ] as const
  const sqls = refused.map(([sql]) => sql)
  expect(run(sqls)).toEqual(refused.map(([sql, code]) => [sql, { kind: 'error', code }]))
  expect(folded(sqls)).toEqual(
    refused.map(([sql, code, message]) => [
      sql,
      { kind: 'Error', value: { state: parseInt(code, 36), message } },
    ]),
  )
}, 180_000)

// A text the evaluator reads only by its count and by position is read from the text itself or,
// pushed a character at a time, from a vector of code points, whatever struct or function holds
// it, and one it builds a character at a time is joined a block at a time, so the TypeScript
// evaluator computes texts of more characters than the engine's longest array within the test's
// heap (a multirange's text, a jsonb document's), and decides textcat's size check (text_catenate's
// palloc of both operands past MaxAllocSize) from the operands' lengths, run as an entry and, for
// that check, folded too. Each is a test of its own that lets the worker answer its messages
// first, since the computation blocks it.
const longTexts = [
  [
    "(repeat(' ', 150000000) || '{[1,2]}')::int4multirange::text",
    { kind: 'value', text: '{[1,3)}' },
  ],
  [
    "octet_length(('\"' || repeat('a', 150000000) || '\"')::jsonb::text)",
    { kind: 'value', text: '150000002' },
  ],
  [
    "length(repeat('😀', 150000000) || repeat(' ', 100000000))",
    { kind: 'value', text: '250000000' },
  ],
  ["octet_length(repeat('a', 300000000) || 'b')", { kind: 'value', text: '300000001' }],
  ["octet_length(reverse(repeat('ab', 75000000)))", { kind: 'value', text: '150000000' }],
  [
    "octet_length(translate(repeat('a', 150000000), 'a', 'é'))",
    { kind: 'value', text: '300000000' },
  ],
  ["length(~(repeat('1', 150000000)::varbit))", { kind: 'value', text: '150000000' }],
  [
    "octet_length(repeat('€', 100000000) || repeat('€', 100000000))",
    { kind: 'value', text: '600000000' },
  ],
  ["repeat('€', 179000000) || repeat('€', 179000000)", { kind: 'error', code: 'XX000' }],
] as const
const entryOf = (sql: string) => {
  const bound = bindCatalogValue(expressionOf(sql))
  return { expression: bound.expression, type: bound.type! }
}
// Let @vitest/runner's 100 ms throttled onTaskUpdate flush and receive its IPC reply before a
// >60 s synchronous evaluation blocks the worker past birpc's 60 s RPC timeout.
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const answered = async () => {
  await delay(150)
  await delay(150)
}
for (const [sql, expected] of longTexts)
  it(`computes ${sql} in TypeScript`, async () => {
    await answered()
    const [entry] = compileEntries([entryOf(sql)], {})
    expect(entry?.kind === 'entry' ? entry.run(new Map()) : entry).toEqual(expected)
  }, 240_000)
it('decides textcat past MaxAllocSize from the operands’ lengths, folded', async () => {
  await answered()
  expect(evaluateBound([entryOf("repeat('€', 179000000) || repeat('€', 179000000)")])).toEqual([
    {
      kind: 'Error',
      value: {
        state: parseInt('XX000', 36),
        message: 'invalid memory alloc request size 1074000004',
      },
    },
  ])
}, 240_000)

// The server computes a constant while it plans, and what it makes of the rest can turn on it: a
// strict call over a constant that is NULL is NULL. Where the generator's JavaScript engine cannot
// hold a text that constant builds, the target computes the constant first and runs the plan the
// server makes of what it comes to, so Rust and Go hold it; TypeScript names the engine's length.
it('leaves a constant past the engine’s length for the target to compute, as the server plans it', () => {
  const columns = [
    { name: 'expected', typeName: 'text', collationByCodePoint: false, isRowType: false },
  ]
  const root = expressionOf("((bpchar('a'::bpchar, 536870916, true) IS NULL)::text) = expected")
  const [{ planned, simplification }] = planBound(
    createEvaluatorEngine({}),
    [
      {
        expression: bindCatalogValue(root, columns).expression,
        withFacts: bindCatalogValue(root, columns, {}, { parseFacts: true }).expression,
      },
    ],
    [],
    'qual',
    false,
  ) as [ReturnType<typeof planBound>[number]]
  expect(planned.kind).toBe('run')
  expect(simplification).toBeNull()
  const [entry] = compileEntries(
    [{ expression: evaluatedExpression(planned, 'pg_catalog.bool'), type: 'pg_catalog.bool' }],
    {},
  )
  expect(
    entry?.kind === 'entry' &&
      entry.run(new Map([['expected', { kind: 'Value', value: 'false' }]])),
  ).toEqual({ kind: 'unknown', named: expect.stringContaining('longest string or array') })
}, 180_000)

// The server computes each constant it plans after the ones before it. A constant past the engine's
// length reached after a part not computed here for the database's reason is computed by the
// target after that part, in that order. The plan is made again only for the values of the
// constant it reads: a constant whose NULL-ness nothing reads is planned once, for whatever it
// comes to.
it('plans a constant past the engine’s length after the parts before it, for the values the plan reads', () => {
  const columns = [
    { name: 'expected', typeName: 'text', collationByCodePoint: false, isRowType: false },
  ]
  const engine = createEvaluatorEngine({})
  let simplifications = 0
  const simplifyAll = engine.simplifyAll
  engine.simplifyAll = (...args) => {
    simplifications++
    return simplifyAll(...args)
  }
  const plannedOf = (sql: string) => {
    const root = expressionOf(sql)
    simplifications = 0
    return planBound(
      engine,
      [
        {
          expression: bindCatalogValue(root, columns).expression,
          withFacts: bindCatalogValue(root, columns, {}, { parseFacts: true }).expression,
        },
      ],
      [],
      'qual',
      false,
    )[0]!
  }
  const long = "bpchar('a'::bpchar, 536870916, true)"
  // The regular expression's character class is the database's, and the match can fail.
  const after = plannedOf(
    `concat(('é' ~ '[[:alpha:]]')::text, ((${long} IS NULL)::text = expected)::text) = 'truetrue'`,
  )
  expect(after.planned.kind).toBe('run')
  expect(after.simplification).toBeNull()
  const ran = JSON.stringify(after.planned)
  expect(ran.indexOf('"value":"[[:alpha:]]"')).toBeGreaterThan(-1)
  expect(ran.indexOf('"value":"[[:alpha:]]"')).toBeLessThan(ran.indexOf('536870916'))
  // NULL and a value, which the IS NULL reads.
  expect(plannedOf(`((${long} IS NULL)::text) = expected`).planned.kind).toBe('run')
  expect(simplifications).toBe(3)
  // The division fails while the server plans, after the constant, whatever the constant is.
  const fails = plannedOf(`concat(${long}, (1 / 0)::text) = expected`)
  expect(fails.planned.kind).toBe('run')
  expect(simplifications).toBe(2)
  const [entry] = compileEntries(
    [
      {
        expression: evaluatedExpression(fails.planned, 'pg_catalog.bool'),
        type: 'pg_catalog.bool',
      },
    ],
    {},
  )
  expect(
    entry?.kind === 'entry' &&
      entry.run(new Map([['expected', { kind: 'Value', value: 'false' }]])),
  ).toEqual({ kind: 'unknown', named: expect.stringContaining('longest string or array') })
}, 240_000)
