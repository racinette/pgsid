import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../../src/query/expression-evaluation.js'
import { inferQueryContract, type QueryContract } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'

// Where a declaration or a test says less about NULL than it seems to. Each query runs over rows
// that show it, and no row may break what the analysis claims of it: the columns that are never
// NULL (`!`) and always NULL (`=NULL`), its presence groups and its unions. The claim itself is
// written beside the query, so what is proved stays claimed.

type Cases = readonly (readonly [query: string, claim: string])[]

// A value of a NOT NULL domain is checked where a value of another type is converted to it, so a
// NULL that never was converted passes: of a query without a row, a function's output, an element.
const NOT_NULL_DOMAINS_SCHEMA = `
CREATE DOMAIN nn AS int NOT NULL; CREATE DOMAIN nnkid AS nn;
CREATE TYPE rt AS (n nn, t text);
CREATE TABLE t(id int NOT NULL, x int, n nn); INSERT INTO t VALUES (1,1,1),(2,2,(SELECT 1::nn WHERE false));
CREATE FUNCTION f_one(int) RETURNS int LANGUAGE sql AS 'SELECT (SELECT $1)';
CREATE FUNCTION f_pad() RETURNS TABLE(a int, b int) LANGUAGE sql AS 'SELECT generate_series(1,2), generate_series(1,3)';
CREATE FUNCTION f_none() RETURNS int LANGUAGE sql AS 'SELECT generate_series(1,0)';
CREATE FUNCTION f_lim() RETURNS int LANGUAGE sql AS 'VALUES (1) LIMIT 0';
CREATE FUNCTION s_plain() RETURNS nn LANGUAGE sql AS 'SELECT x FROM t WHERE id = 1';
CREATE FUNCTION s_none() RETURNS nn LANGUAGE sql AS 'SELECT x FROM t WHERE false';
CREATE FUNCTION s_max() RETURNS nn LANGUAGE sql AS 'SELECT max(x) FROM t';
CREATE FUNCTION s_same() RETURNS nn LANGUAGE sql AS 'SELECT (SELECT n FROM t WHERE false)';
CREATE FUNCTION s_arg(x nn) RETURNS nn LANGUAGE sql AS 'SELECT x';
CREATE FUNCTION s_lit() RETURNS nn LANGUAGE sql AS 'SELECT 5';
CREATE FUNCTION s_ins() RETURNS nn LANGUAGE sql AS 'INSERT INTO t(id,x,n) VALUES (9,5,3) RETURNING x';
CREATE FUNCTION s_insn() RETURNS nn LANGUAGE sql AS 'INSERT INTO t(id,x,n) VALUES (9,5,(SELECT n FROM t WHERE false)) RETURNING n';
CREATE FUNCTION set_x() RETURNS SETOF nn LANGUAGE sql AS 'SELECT x FROM t';
CREATE FUNCTION set_n() RETURNS SETOF nn LANGUAGE sql AS 'SELECT n FROM t';
CREATE FUNCTION tab() RETURNS TABLE(a nn, b nn, c text) LANGUAGE sql AS 'SELECT x, n, ''c'' FROM t';
CREATE FUNCTION tabstar() RETURNS TABLE(a int, b nn, c nn) LANGUAGE sql AS 'SELECT * FROM t';
CREATE FUNCTION tabu() RETURNS TABLE(a nn, b nn) LANGUAGE sql AS 'SELECT x, n FROM t UNION ALL SELECT x, x FROM t';
CREATE FUNCTION tabu2() RETURNS TABLE(a nn, b nn) LANGUAGE sql AS 'SELECT x, n FROM t UNION ALL SELECT x, n FROM t';
CREATE FUNCTION tabv() RETURNS TABLE(a nn, b nn) LANGUAGE sql AS 'VALUES (1, (SELECT n FROM t WHERE false)), ((SELECT 1), (SELECT n FROM t WHERE false))';
CREATE FUNCTION comp() RETURNS rt LANGUAGE sql AS 'SELECT ROW((SELECT x FROM t WHERE id=1),''x'')::rt';
CREATE FUNCTION comp2() RETURNS rt LANGUAGE sql AS 'SELECT x, ''x'' FROM t WHERE false';
CREATE FUNCTION comps() RETURNS SETOF rt LANGUAGE sql AS 'SELECT ROW((SELECT n FROM t WHERE false),''x'')::rt';
CREATE FUNCTION compnull() RETURNS SETOF rt LANGUAGE sql AS 'SELECT NULL::rt';
CREATE FUNCTION pout(OUT a nn, OUT b int) LANGUAGE plpgsql AS 'BEGIN b := 1; END';
CREATE FUNCTION pscalar() RETURNS nn LANGUAGE plpgsql AS 'BEGIN RETURN (SELECT 1::nn WHERE false); END';
CREATE FUNCTION pset() RETURNS SETOF nn LANGUAGE plpgsql AS 'BEGIN RETURN QUERY SELECT n FROM t; END';
CREATE FUNCTION over1(int) RETURNS nn LANGUAGE plpgsql AS 'BEGIN RETURN (SELECT 1::nn WHERE false); END';
CREATE FUNCTION over1(text) RETURNS nn LANGUAGE plpgsql AS 'BEGIN RETURN (SELECT 1::nn WHERE false); END';
CREATE VIEW v AS SELECT id, n FROM t;
CREATE FUNCTION f_two(int) RETURNS TABLE(a int) LANGUAGE sql AS 'SELECT (SELECT $1)';
`
const NOT_NULL_DOMAINS: Cases = [
  ['SELECT f_one(1) AS a, f_one(NULL) AS b', 'a! b?'],
  ['SELECT * FROM f_two(1), f_two(NULL) g', 'a! a?'],
  ['SELECT * FROM f_pad()', 'a? b!'],
  ['SELECT f_none() AS v', 'v?'],
  ['SELECT f_lim() AS v', 'v?'],
  ['SELECT (SELECT generate_series(1,0)) AS v', 'v=NULL'],
  ['SELECT s_plain() AS v', 'v?'],
  ['SELECT s_none() AS v', 'v?'],
  ['SELECT s_max() AS v', 'v!'],
  ['SELECT s_same() AS v', 'v?'],
  ['SELECT s_arg(1) AS v', 'v!'],
  ['SELECT s_arg(NULL) AS v', 'v!'],
  ['SELECT s_arg((SELECT n FROM t WHERE false)) AS v', 'v?'],
  ['SELECT s_lit() AS v', 'v!'],
  ['SELECT s_ins() AS v', 'v!'],
  ['SELECT s_insn() AS v', 'v?'],
  ['SELECT set_x() AS v', 'v!'],
  ['SELECT set_n() AS v', 'v?'],
  ['SELECT * FROM set_x() v', 'v!'],
  ['SELECT * FROM set_n() v', 'v?'],
  ['SELECT * FROM s_plain() v', 'v?'],
  ['SELECT * FROM s_none() v', 'v?'],
  ['SELECT * FROM s_max() v', 'v!'],
  ['SELECT * FROM tab()', 'a! b? c!'],
  ['SELECT * FROM tabstar()', 'a! b! c?'],
  ['SELECT * FROM tabu()', 'a! b!'],
  ['SELECT * FROM tabu2()', 'a! b?'],
  ['SELECT * FROM tabv()', 'a! b?'],
  ['SELECT * FROM comp()', 'n! t!'],
  ['SELECT * FROM comp2()', 'n? t?'],
  ['SELECT * FROM comps()', 'n? t!'],
  ['SELECT * FROM compnull()', 'n? t?'],
  ['SELECT (comps()).*', 'n? t!'],
  ['SELECT * FROM pout()', 'a? b?'],
  ['SELECT pscalar() AS v', 'v?'],
  ['SELECT * FROM pset() v', 'v?'],
  ['SELECT over1(1) AS v', 'v?'],
  ['SELECT n FROM t', 'n?'],
  ['SELECT n FROM v', 'n?'],
  ['SELECT id, n FROM t LEFT JOIN (SELECT 1 AS one) s ON true', 'id! n?'],
  ['SELECT NULL::nn[] AS v', 'v=NULL'],
  ['SELECT (SELECT x FROM t WHERE false)::nn AS v', 'v!'],
  ['SELECT (SELECT n FROM t WHERE false)::nn AS v', 'v=NULL'],
  ['SELECT (SELECT n FROM t WHERE false)::nnkid AS v', 'v=NULL'],
  ['SELECT (CASE WHEN x > 5 THEN 1::nn END)::nn AS v FROM t', 'v!'],
  ['SELECT (CASE WHEN x > 5 THEN 1::nn ELSE n END)::nn AS v FROM t', 'v?'],
  ['SELECT coalesce(n, n)::nn AS v FROM t', 'v?'],
  ['SELECT coalesce(n, x)::nn AS v FROM t', 'v!'],
  ['SELECT max(n) FILTER (WHERE false)::nn AS v FROM t', 'v?'],
  ['SELECT any_value(n) FILTER (WHERE false)::nn AS v FROM t', 'v?'],
  ['SELECT any_value(x) FILTER (WHERE false)::nn AS v FROM t', 'v!'],
  ['SELECT nullif(x, 1)::nn AS v FROM t', 'v!'],
  ['SELECT (n + 1)::nn AS v FROM t', 'v!'],
  ['SELECT (x > 1)::text::int::nn AS v FROM t WHERE false', 'v!'],
  ["SELECT (ROW(n, 'x')::rt).n::nn AS v FROM t", 'v?'],
  ['SELECT (ARRAY[n])[1]::nn AS v FROM t', 'v?'],
  ['SELECT q.n::nn AS v FROM (SELECT n FROM t) q', 'v?'],
  ['SELECT q.x::nn AS v FROM (SELECT x FROM t) q', 'v!'],
  ['SELECT n FROM t WHERE n > 0', 'n!'],
  ['SELECT lag(n) OVER ()::nn AS v FROM t', 'v?'],
  ['SELECT (n IS NULL)::int::nn AS v FROM t', 'v!'],
  ['SELECT s_arg(n) AS v FROM t', 'v?'],
  ['SELECT s_arg(x) AS v FROM t', 'v!'],
  ['UPDATE t SET x = 5 RETURNING n', 'n?'],
  ['INSERT INTO t VALUES (7, 7, 7) RETURNING n', 'n!'],
  ['INSERT INTO t VALUES (7, 7, (SELECT n FROM t WHERE false)) RETURNING n', 'n=NULL'],
  ['INSERT INTO t(id, x) VALUES (7, 7) RETURNING n', 'n!'],
  ['INSERT INTO t(id, n) VALUES (7, (SELECT x FROM t WHERE false)) RETURNING n', 'n!'],
  ['INSERT INTO t(id, n) SELECT 8, x FROM t RETURNING n', 'n!'],
  ['INSERT INTO t(id, n) SELECT 8, n FROM t RETURNING n', 'n?'],
  ['UPDATE t SET n = x RETURNING n', 'n!'],
  ['UPDATE t SET n = (SELECT n FROM t WHERE false) RETURNING n', 'n=NULL'],
  ['UPDATE t SET n = x RETURNING old.n AS o, new.n AS w', 'o? w!'],
]

// IS NULL holds of a row value whose fields are all NULL, IS NOT NULL of one whose fields are all
// set; only IS [NOT] DISTINCT FROM NULL tells whether the value is NULL.
const ROW_VALUES_SCHEMA = `
CREATE TYPE addr AS (street text, zip text);
CREATE DOMAIN daddr AS addr;
CREATE DOMAIN dnn AS addr NOT NULL;
CREATE DOMAIN dck AS addr CHECK (VALUE IS NOT NULL);
CREATE TABLE ca (id int PRIMARY KEY, c addr, x int, CHECK ((c IS NULL) = (x IS NULL)));
INSERT INTO ca VALUES (1, ROW(NULL,NULL), NULL), (2, ROW('a',NULL), 1), (3, ROW('a','b'), 1), (4, NULL, NULL);
CREATE TABLE cb (id int PRIMARY KEY, c addr, x int, CHECK (c IS NOT NULL OR x IS NOT NULL), CHECK (c IS NULL OR x IS NULL));
INSERT INTO cb VALUES (1, ROW(NULL,NULL), 1), (2, ROW('a','b'), NULL), (4, NULL, 1);
CREATE TABLE cd (id int PRIMARY KEY, c daddr, d addr, x int);
INSERT INTO cd VALUES (1, ROW(NULL,NULL), ROW('a',NULL), 1), (2, ROW('a','b'), ROW('a','b'), NULL), (3, NULL, NULL, 1), (4, ROW('q',NULL), ROW(NULL,'q'), NULL);
CREATE TABLE ce (k text NOT NULL, c addr, d addr, CHECK (CASE WHEN k = 'a' THEN c IS NOT NULL ELSE c IS NULL END));
INSERT INTO ce VALUES ('a', ROW('a','b'), NULL), ('b', ROW(NULL,NULL), ROW(NULL,NULL)), ('b', NULL, ROW('a',NULL));
CREATE TABLE cn (id int, c addr NOT NULL, CHECK (NOT (c IS NOT NULL)));
INSERT INTO cn VALUES (1, ROW(NULL,NULL)), (2, ROW('a',NULL));
CREATE TABLE cv (id int, a addr, b addr, CHECK (num_nulls(a, b) = 1));
INSERT INTO cv VALUES (1, ROW(NULL,NULL), NULL), (2, NULL, ROW('a',NULL)), (3, ROW('a','b'), NULL);
CREATE TABLE cw (id int, a addr, b int, CHECK ((a IS DISTINCT FROM NULL) = (b IS NOT NULL)));
INSERT INTO cw VALUES (1, ROW(NULL,NULL), 1), (2, NULL, NULL), (3, ROW('a',NULL), 1);
CREATE TABLE l (id int PRIMARY KEY, n text); INSERT INTO l VALUES (1, NULL), (2, 'b'), (3, 'c');
CREATE TABLE r (id int, lid int, m text); INSERT INTO r VALUES (NULL, 1, NULL), (7, 2, 'm'), (NULL, 2, NULL);
CREATE TABLE g (k text NOT NULL, c addr, gen bool GENERATED ALWAYS AS (c IS NULL) STORED);
INSERT INTO g VALUES ('a', ROW(NULL,NULL)), ('b', NULL), ('c', ROW('a',NULL));
CREATE TYPE z AS (); CREATE TABLE tz (e z, v int); INSERT INTO tz VALUES (ROW()::z, 1), (NULL, 2);
CREATE FUNCTION srfs(a addr) RETURNS SETOF int LANGUAGE sql STRICT AS 'SELECT 1';
CREATE FUNCTION fc(a addr) RETURNS addr LANGUAGE sql AS 'SELECT CASE WHEN a IS NULL THEN a ELSE a END';
`
const ROW_VALUES: Cases = [
  ['SELECT c, x FROM ca', 'c? x?'],
  ['SELECT c FROM ca WHERE c IS NULL', 'c?'],
  ['SELECT c FROM ca WHERE NOT (c IS NOT NULL)', 'c?'],
  ['SELECT c FROM ca WHERE c IS NOT NULL', 'c!'],
  ['SELECT c FROM ca WHERE NOT (c IS NULL)', 'c!'],
  ['SELECT (c).street, (c).zip, x FROM ca WHERE c IS NOT NULL', 'street! zip! x!'],
  ['SELECT (c).street, (c).zip, x FROM ca WHERE c IS NULL', 'street=NULL zip=NULL x=NULL'],
  ["SELECT (c).street, (c).zip FROM ca WHERE (c).street = 'a'", 'street! zip?'],
  ['SELECT (c).street, c FROM ca WHERE (c).street IS NOT NULL', 'street! c!'],
  ["SELECT (ca.c).street FROM ca WHERE upper((c).street) = 'A'", 'street!'],
  ['SELECT x FROM ca WHERE x IS NULL', 'x=NULL'],
  ['SELECT c, x FROM ca WHERE x IS NULL', 'c? x=NULL'],
  ['SELECT c, x FROM ca WHERE x IS NOT NULL', 'c! x!'],
  ['SELECT c, x FROM cb', 'c? x?'],
  ['SELECT c FROM cb WHERE x IS NOT NULL', 'c?'],
  ['SELECT x FROM cb WHERE c IS NULL', 'x!'],
  ['SELECT x FROM cb WHERE c IS NOT NULL', 'x=NULL'],
  ['SELECT x FROM cb WHERE c IS DISTINCT FROM NULL', 'x?'],
  ['SELECT x FROM cb WHERE c IS NOT DISTINCT FROM NULL', 'x!'],
  ['SELECT c FROM cd WHERE c IS NULL', 'c?'],
  ['SELECT c, d FROM cd WHERE c IS NOT DISTINCT FROM NULL', 'c=NULL d?'],
  ['SELECT c, d FROM cd WHERE d IS DISTINCT FROM NULL', 'c? d!'],
  ['SELECT c, d FROM cd WHERE num_nulls(c) = 1', 'c? d?'],
  ["SELECT CASE WHEN c IS NULL THEN 'n' ELSE (c).street END AS s FROM cd", 's?'],
  ["SELECT CASE WHEN c IS NOT NULL THEN (c).street ELSE 'n' END AS s FROM cd", 's!'],
  ["SELECT CASE WHEN c IS NULL THEN ROW('x','y')::daddr ELSE c END AS s FROM cd", 's!'],
  ['SELECT CASE WHEN c IS NOT NULL THEN 1 END AS s FROM cd WHERE c IS DISTINCT FROM NULL', 's?'],
  ['SELECT CASE WHEN c IS NULL THEN 1 END AS s FROM cd WHERE c IS NULL', 's!'],
  [
    'SELECT CASE WHEN c IS NULL THEN NULL ELSE 1 END AS s FROM cd WHERE c IS DISTINCT FROM NULL',
    's?',
  ],
  ['SELECT CASE WHEN c IS NOT NULL THEN NULL ELSE 1 END AS s FROM cd WHERE NOT (c IS NULL)', 's?'],
  ['SELECT CASE WHEN c IS NULL THEN c END AS s FROM cd', 's?'],
  ['SELECT CASE WHEN c IS NOT NULL THEN NULL ELSE c END AS s FROM cd', 's?'],
  ["SELECT coalesce(c, ROW('p','q')::daddr) AS s FROM cd", 's!'],
  ["SELECT (coalesce(c, ROW('p','q')::daddr)).street AS s FROM cd", 's?'],
  ['SELECT c, d FROM ce', 'c? d?'],
  ['SELECT k, c FROM ce', 'k! c?'],
  ["SELECT c FROM ce WHERE k = 'b'", 'c?'],
  ["SELECT c FROM ce WHERE k = 'a'", 'c!'],
  ["SELECT (c).street FROM ce WHERE k = 'a'", 'street?'],
  ['SELECT CASE WHEN c IS NOT NULL THEN 1 WHEN c IS NULL THEN 2 END AS s FROM cn', 's?'],
  ['SELECT CASE WHEN c IS NOT NULL THEN 1 ELSE NULL END AS s FROM cn', 's?'],
  ['SELECT CASE WHEN c IS NULL THEN NULL ELSE 1 END AS s FROM cn', 's?'],
  ['SELECT a, b FROM cv', 'a? b?'],
  ['SELECT id, a, b FROM cw', 'id? a? b?'],
  ['SELECT a FROM cw WHERE b IS NOT NULL', 'a!'],
  ['SELECT b FROM cw WHERE a IS NULL', 'b?'],
  ['SELECT b FROM cw WHERE a IS NOT NULL', 'b!'],
  [
    'SELECT l.id, r.id AS rid, r.m, r.lid FROM l LEFT JOIN r ON r.lid = l.id WHERE r IS NOT NULL',
    'id! rid! m! lid!',
  ],
  [
    'SELECT l.id, r.id AS rid, r.m, r.lid FROM l LEFT JOIN r ON r.lid = l.id WHERE NOT (r IS NULL)',
    'id! rid? m? lid?',
  ],
  [
    'SELECT l.id, r.id AS rid, r.m, r.lid FROM l LEFT JOIN r ON r.lid = l.id WHERE r IS DISTINCT FROM NULL',
    'id! rid? m? lid!',
  ],
  [
    'SELECT l.id, r.id AS rid, r.m, r.lid FROM l LEFT JOIN r ON r.lid = l.id WHERE r IS NULL',
    'id! rid? m? lid?',
  ],
  [
    'SELECT l.id, r.lid, r FROM l LEFT JOIN r ON r.lid = l.id WHERE NOT (r IS NOT NULL)',
    'id! lid? r?',
  ],
  [
    'SELECT l.id, CASE WHEN r IS NULL THEN 0 ELSE r.lid END AS s FROM l LEFT JOIN r ON r.lid = l.id',
    'id! s?',
  ],
  [
    "SELECT l.id, CASE WHEN r IS NOT NULL THEN r.m ELSE '' END AS s FROM l LEFT JOIN r ON r.lid = l.id",
    'id! s!',
  ],
  ['SELECT l.n FROM l WHERE l IS NOT NULL', 'n!'],
  ['SELECT l.n FROM l WHERE l IS NULL', 'n?'],
  ['SELECT n, id FROM l WHERE ROW(id, n) IS NOT NULL', 'n! id!'],
  ['SELECT n, id FROM l WHERE ROW(id, n) IS NULL', 'n? id!'],
  ['SELECT c, d FROM cd WHERE ROW(c, 1) IS NOT NULL', 'c! d?'],
  ['SELECT c, d FROM cd WHERE ROW(c) IS NULL', 'c? d?'],
  ['SELECT c, d FROM cd WHERE (c, d) IS NOT NULL', 'c! d!'],
  ['SELECT s.c FROM (SELECT c FROM cd) s WHERE s.c IS NULL', 'c?'],
  ['SELECT s.c, (s.c).street FROM (SELECT c FROM cd) s WHERE s.c IS NOT NULL', 'c! street!'],
  ['WITH s AS (SELECT c, x FROM ca) SELECT c, x FROM s WHERE c IS NULL', 'c? x=NULL'],
  [
    'WITH s AS (SELECT c, x FROM ca WHERE c IS NULL) SELECT c, (c).street, x FROM s',
    'c? street? x=NULL',
  ],
  ['SELECT s.c FROM (SELECT c FROM cd UNION ALL SELECT d FROM cd) s WHERE s.c IS NULL', 'c?'],
  ['SELECT s.r FROM (SELECT r FROM r) s WHERE s.r IS NULL', 'r?'],
  ['SELECT s.r FROM (SELECT r FROM r) s WHERE s.r IS NOT NULL', 'r!'],
  ['SELECT c, gen FROM g', 'c? gen!'],
  ['SELECT c FROM g WHERE gen', 'c?'],
  ['SELECT c FROM g WHERE NOT gen', 'c?'],
  ['SELECT e, v FROM tz WHERE e IS NOT NULL', 'e! v?'],
  ['SELECT e, v FROM tz WHERE e IS NULL', 'e? v?'],
  ['SELECT CASE WHEN e IS NOT NULL THEN CASE WHEN e IS NULL THEN 1 END END AS s FROM tz', 's?'],
  ['SELECT cd.c, s FROM cd, srfs(cd.c) s', 'c! s!'],
  ['SELECT cd.c, CASE WHEN cd.c IS NULL THEN NULL ELSE 1 END AS s FROM cd, srfs(cd.c)', 'c! s?'],
  ['SELECT (fc(c)).street, fc(c) AS f FROM cd', 'street? f?'],
  [
    'UPDATE cd SET c = NULL WHERE c IS NOT NULL RETURNING c, (c).street, d',
    'c=NULL street=NULL d?',
  ],
  ['UPDATE cd SET x = 1 WHERE c IS NOT NULL RETURNING c, (c).street, d', 'c! street! d?'],
  ['UPDATE cd SET x = 1 WHERE c IS NULL RETURNING c, (c).street, d', 'c? street=NULL d?'],
  ['DELETE FROM cd WHERE c IS NULL RETURNING c, (c).zip', 'c? zip=NULL'],
  ['SELECT (c).street, (c).zip FROM cd WHERE c IS NOT NULL GROUP BY c', 'street! zip!'],
  ['SELECT (c).street FROM cd WHERE c IS NOT NULL GROUP BY ROLLUP (c)', 'street?'],
  ['SELECT c FROM cd GROUP BY c HAVING c IS NULL', 'c?'],
  ['SELECT max((c).street) AS m FROM cd WHERE c IS NULL', 'm=NULL'],
  [
    'SELECT array_agg(c) FILTER (WHERE c IS NULL) AS a, count(c) AS n FROM cd WHERE c IS NULL',
    'a? n!',
  ],
  ['SELECT c = d AS e FROM cd WHERE c IS NULL', 'e?'],
  ['SELECT (c).street = (d).street AS e FROM cd WHERE c IS NOT NULL AND d IS NOT NULL', 'e!'],
  ['SELECT c, d FROM cd WHERE c = d', 'c! d!'],
  ['SELECT c FROM cd WHERE c IS NULL OR c IS NULL', 'c?'],
  ['SELECT x FROM ca WHERE c IS NULL AND x IS NULL', 'x=NULL'],
  ['SELECT n FROM l WHERE n IS NULL', 'n=NULL'],
  ['SELECT n FROM l WHERE NOT (n IS NOT NULL)', 'n=NULL'],
  ["SELECT CASE WHEN n IS NULL THEN 'x' ELSE n END AS s FROM l", 's!'],
]

// A NOT NULL constraint that is not validated binds the rows written since, not those before.
const NOT_VALID_SCHEMA = `
CREATE TABLE n1(id int PRIMARY KEY, a int, b int CHECK (b > 0)); INSERT INTO n1 VALUES (1,NULL,1);
ALTER TABLE n1 ADD CONSTRAINT nn1 NOT NULL a NOT VALID;
CREATE TABLE p(id int NOT NULL, a int) PARTITION BY LIST (id); CREATE TABLE p1 PARTITION OF p FOR VALUES IN (1); INSERT INTO p VALUES (1,NULL);
ALTER TABLE p ADD CONSTRAINT pn NOT NULL a NOT VALID; CREATE TABLE p2 PARTITION OF p FOR VALUES IN (2);
CREATE TABLE par(id int, a int); CREATE TABLE kid() INHERITS (par); INSERT INTO kid VALUES (1,NULL);
ALTER TABLE par ADD CONSTRAINT parn NOT NULL a NOT VALID;
CREATE TABLE d1(id int, a int); INSERT INTO d1 VALUES (1,2); ALTER TABLE d1 ADD CONSTRAINT dn NOT NULL a NOT VALID; ALTER TABLE d1 VALIDATE CONSTRAINT dn;
CREATE VIEW vn AS SELECT a FROM n1;
CREATE TABLE ref(id int PRIMARY KEY, r int REFERENCES n1(id)); INSERT INTO ref VALUES (1,1),(2,NULL);
CREATE FUNCTION f_n() RETURNS SETOF n1 LANGUAGE sql AS 'SELECT * FROM n1';
`
const NOT_VALID: Cases = [
  ['SELECT a FROM n1', 'a?'],
  ['SELECT a FROM vn', 'a?'],
  ['SELECT a FROM p', 'a?'],
  ['SELECT a FROM p1', 'a?'],
  ['SELECT a FROM p2', 'a!'],
  ['SELECT a FROM par', 'a?'],
  ['SELECT a FROM ONLY par', 'a?'],
  ['SELECT a FROM kid', 'a?'],
  ['SELECT a FROM d1', 'a!'],
  ['SELECT ref.id, n1.id AS nid, n1.a FROM ref LEFT JOIN n1 ON n1.id = ref.r', 'id! nid? a?'],
  ['SELECT * FROM f_n()', 'id! a? b?'],
  ['SELECT a FROM n1 WHERE a IS NOT NULL', 'a!'],
  ['INSERT INTO n1 VALUES (2,5) RETURNING a', 'a!'],
  ['INSERT INTO n1 VALUES (2,NULL) RETURNING a', 'a!'],
  ['INSERT INTO n1 VALUES (1,5) ON CONFLICT (id) DO UPDATE SET b = 5 RETURNING a', 'a!'],
  [
    'INSERT INTO n1 VALUES (1,5) ON CONFLICT (id) DO UPDATE SET b = n1.a, a = 5 RETURNING b, a',
    'b? a!',
  ],
  ['UPDATE n1 SET b = 2 RETURNING a', 'a!'],
  ['UPDATE n1 SET a = 2 RETURNING a, old.a AS o, new.a AS n', 'a! o? n!'],
  ['UPDATE n1 SET a = 2, b = a RETURNING b', 'b?'],
  ['DELETE FROM n1 RETURNING a', 'a?'],
  ['UPDATE par SET id = 5 RETURNING a', 'a!'],
  ['UPDATE par SET a = 5 RETURNING a', 'a!'],
]

// The same through joins, set operations, functions, triggers and nested row values.
const MEETING_SCHEMA = `
CREATE DOMAIN nn AS int NOT NULL; CREATE DOMAIN pos AS int NOT NULL CHECK (VALUE > 0); CREATE DOMAIN nnt AS text NOT NULL;
CREATE TYPE addr AS (street text, zip text); CREATE TYPE outerc AS (a addr, k int); CREATE DOMAIN dnn AS addr NOT NULL;
CREATE TABLE t(id int PRIMARY KEY, x int, n nn, p pos); INSERT INTO t VALUES (1,1,1,1),(2,2,(SELECT 1::nn WHERE false),(SELECT 1::pos WHERE false));
CREATE TABLE o(id int PRIMARY KEY, c outerc, d addr); INSERT INTO o VALUES (1, ROW(ROW(NULL,NULL)::addr, NULL), NULL), (2, NULL, ROW(NULL,NULL)), (3, ROW(NULL,NULL), ROW('a','b')), (4, ROW(ROW('s',NULL)::addr, 5), ROW('a',NULL));
CREATE TABLE nv(id int PRIMARY KEY, a int, b text); INSERT INTO nv VALUES (1,NULL,NULL); ALTER TABLE nv ADD CONSTRAINT q NOT NULL a NOT VALID;
CREATE TABLE df(id int, n nn DEFAULT 4, x int DEFAULT 4);
CREATE TABLE src(id int PRIMARY KEY, a int); INSERT INTO src VALUES (1,5),(3,7);
CREATE VIEW ov AS SELECT id, c, d FROM o WHERE d IS NOT NULL;
CREATE FUNCTION mk(i int) RETURNS addr LANGUAGE sql AS 'SELECT CASE WHEN i = 1 THEN ROW(NULL,NULL)::addr END';
CREATE FUNCTION trg() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.n := (SELECT 1::nn WHERE false); RETURN NEW; END';
CREATE TABLE tg(id int, n nn); CREATE TRIGGER b BEFORE INSERT OR UPDATE ON tg FOR EACH ROW EXECUTE FUNCTION trg();
`
const MEETING: Cases = [
  ['SELECT n FROM t UNION SELECT 1::nn', 'n?'],
  ['SELECT n FROM t UNION SELECT 1', 'n?'],
  ['SELECT n FROM t EXCEPT SELECT 1::nn', 'n?'],
  [
    'WITH w AS (SELECT n FROM t) SELECT n, n::nn AS m, n::int AS i, n::pos AS p FROM w WHERE n IS NOT NULL',
    'n! m! i! p!',
  ],
  ['WITH w AS (SELECT n FROM t) SELECT n::nn AS m, n::int AS i FROM w', 'm? i?'],
  ['SELECT s.v FROM t, LATERAL (SELECT t.n::nn AS v) s', 'v?'],
  ['SELECT n FROM t GROUP BY GROUPING SETS ((n), ())', 'n?'],
  ['SELECT greatest(n, n)::nn AS v FROM t', 'v?'],
  ['SELECT greatest(n, p)::nn AS v FROM t', 'v!'],
  ['SELECT coalesce(n, 0) AS v FROM t', 'v!'],
  ['SELECT array_agg(n) AS v FROM t', 'v?'],
  ['SELECT unnest(array_agg(n))::nn AS v FROM t', 'v?'],
  ['SELECT first_value(n) OVER (ORDER BY id DESC)::nn AS v FROM t', 'v?'],
  ['SELECT lag(n, 1, 1::nn) OVER (ORDER BY id)::nn AS v FROM t', 'v?'],
  ['SELECT (VALUES ((SELECT n FROM t WHERE false)))::nn AS v', 'v?'],
  ['SELECT v::nn AS v FROM (VALUES ((SELECT n FROM t WHERE false)), (1::nn)) q(v)', 'v?'],
  ['SELECT v::nn AS v FROM (VALUES ((SELECT n FROM t WHERE id = 1)), (1)) q(v)', 'v?'],
  ['SELECT (p)::nn AS v FROM t WHERE id = 1', 'v!'],
  ['SELECT ((SELECT p FROM t WHERE false))::nn AS v', 'v!'],
  ['SELECT min(id) AS v, any_value(n)::nn AS w FROM t WHERE false', 'v? w?'],
  [
    'MERGE INTO t USING src s ON t.id = s.id WHEN MATCHED THEN UPDATE SET x = s.a WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.a, s.a, s.a) RETURNING merge_action() AS act, t.n, old.n AS o, new.n AS w',
    'act! n? o? w?',
  ],
  [
    "MERGE INTO nv USING src s ON nv.id = s.id WHEN MATCHED THEN UPDATE SET a = s.id, b = 'z' WHEN NOT MATCHED THEN INSERT VALUES (s.id, 1) RETURNING nv.a, old.a AS o, new.a AS w",
    'a! o? w!',
  ],
  [
    'MERGE INTO nv USING src s ON nv.id = s.id WHEN MATCHED THEN DELETE WHEN NOT MATCHED THEN INSERT VALUES (s.id, 1) RETURNING nv.a, old.a AS o, new.a AS w',
    'a? o? w?',
  ],
  ['INSERT INTO tg VALUES (1, 5) RETURNING n', 'n?'],
  [
    'MERGE INTO t USING src s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id, n) VALUES (s.id, s.a) RETURNING n, p',
    'n! p!',
  ],
  [
    'MERGE INTO df USING src s ON df.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id) RETURNING n, x',
    'n! x?',
  ],
  [
    'MERGE INTO df USING src s ON df.id = s.id WHEN NOT MATCHED THEN INSERT VALUES (s.id, DEFAULT, DEFAULT) RETURNING n, x',
    'n! x?',
  ],
  ['UPDATE nv SET a = 3 RETURNING a, old.a AS o', 'a! o?'],
  ['SELECT c IS NULL AS n, c FROM o WHERE c IS NULL', 'n! c?'],
  ['SELECT (c).a, (c).k FROM o WHERE c IS NULL', 'a=NULL k=NULL'],
  ['SELECT (c).a, (c).k, ((c).a).street AS s FROM o WHERE c IS NOT NULL', 'a! k! s?'],
  ['SELECT (c).a FROM o WHERE (c).a IS NOT NULL', 'a!'],
  ['SELECT (c).a, ((c).a).street AS s FROM o WHERE NOT ((c).a IS NULL)', 'a? s?'],
  ['SELECT (c).a, ((c).a).street AS s FROM o WHERE ((c).a).street IS NOT NULL', 'a! s?'],
  ['SELECT (c).a, ((c).a).street AS s FROM o WHERE (c).a IS NULL', 'a? s?'],
  ['SELECT d, c FROM ov', 'd! c?'],
  ['SELECT (d).street, (d).zip FROM ov', 'street? zip?'],
  ['SELECT * FROM mk(1) m', 'street? zip?'],
  ['SELECT mk(1) AS a, mk(2) AS b', 'a? b?'],
  ['SELECT m IS NULL AS n, m FROM mk(1) m', 'n! m?'],
  ['SELECT o.id, m FROM o LEFT JOIN LATERAL mk(o.id) m ON true', 'id! m?'],
  [
    'SELECT o.id, (m).street FROM o, LATERAL (SELECT mk(o.id) AS m) s WHERE m IS NOT NULL',
    'id! street?',
  ],
  ['SELECT o.d, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE (o.d, s.a) IS NOT NULL', 'd! a!'],
  ['SELECT o.d, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE (o.d, s.a) IS NULL', 'd? a?'],
  ['SELECT o.d, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE NOT ((o.d, s.a) IS NULL)', 'd? a?'],
  [
    'SELECT o.id, s.id AS sid, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE s.* IS NOT NULL',
    'id! sid! a?',
  ],
  [
    'SELECT o.id, s.id AS sid, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE NOT (s.* IS NULL)',
    'id! sid? a?',
  ],
  [
    'SELECT o.id, s.id AS sid, s.a FROM o LEFT JOIN src s ON s.id = o.id WHERE s IS NULL',
    'id! sid? a?',
  ],
  [
    "SELECT o.d, CASE WHEN o.d IS NULL THEN 'none' WHEN o.d IS NOT NULL THEN (o.d).street END AS s FROM o",
    'd? s?',
  ],
  ["SELECT o.id FROM o WHERE o.d = ROW('a','b')::addr", 'id!'],
  ["SELECT o.d FROM o WHERE o.d = ROW('a',NULL)::addr", 'd!'],
  ["SELECT o.d FROM o WHERE o.d <> ROW('z','z')::addr", 'd!'],
  ["SELECT (o.d).street FROM o WHERE (o.d).street || 'x' = 'ax'", 'street?'],
  ['SELECT coalesce((d).street, (d).zip) AS v FROM o WHERE d IS NOT NULL', 'v!'],
  ['SELECT nullif(d, d) AS v FROM o WHERE d IS NOT NULL', 'v=NULL'],
  [
    'SELECT ROW(NULL)::text AS v, ROW(NULL) IS NULL AS b, ROW(d) IS NOT NULL AS e FROM o',
    'v! b! e!',
  ],
  ['SELECT count(*) FILTER (WHERE d IS NULL) AS v, bool_and(d IS NULL) AS b FROM o', 'v! b?'],
  ['SELECT (c).k, (c).a FROM o WHERE (c).k IS NULL', 'k=NULL a?'],
  ['SELECT (c).a FROM o WHERE (c).a IS NOT DISTINCT FROM NULL', 'a=NULL'],
  ['SELECT CASE WHEN (c).a IS NULL THEN (c).a END AS v FROM o', 'v?'],
  ['SELECT CASE WHEN (c).a IS NULL THEN 1 WHEN (c).a IS NOT NULL THEN 2 END AS v FROM o', 'v?'],
  ["SELECT coalesce(((c).a).street, 'q') AS v FROM o WHERE ((c).a).street IS NULL", 'v!'],
  ['SELECT (SELECT d FROM o i WHERE i.id = o.id) AS v FROM o WHERE d IS NULL', 'v?'],
  [
    'SELECT s.c FROM (SELECT d AS c FROM o WHERE d IS NULL) s WHERE s.c IS DISTINCT FROM NULL',
    'c!',
  ],
  ['SELECT d FROM o WHERE d IS NULL AND d IS DISTINCT FROM NULL', 'd!'],
  ['SELECT d FROM o WHERE NOT (d IS NULL OR id = 9)', 'd?'],
  ["SELECT d FROM o WHERE d IN (ROW('a','b')::addr)", 'd!'],
  ['SELECT o.c, i.d FROM o JOIN o i ON (i.d IS NULL) = (o.d IS NULL)', 'c? d?'],
  [
    'SELECT o.id, i.id AS iid, i.d FROM o LEFT JOIN o i ON i.id = o.id AND i.d IS NULL',
    'id! iid? d?',
  ],
  [
    'SELECT o.id, i.id AS iid, i.d FROM o LEFT JOIN o i ON i.id = o.id WHERE i.d IS NULL',
    'id! iid? d?',
  ],
  [
    'SELECT o.id, i.id AS iid, i.d FROM o LEFT JOIN o i ON i.id = o.id AND i.id > 2 WHERE i.d IS NOT NULL',
    'id! iid! d!',
  ],
  [
    'SELECT o.id, i.id AS iid, i.d FROM o LEFT JOIN o i ON i.id = o.id AND i.id > 2 WHERE NOT (i.d IS NOT NULL)',
    'id! iid? d?',
  ],
  [
    'SELECT o.id, i.id AS iid FROM o LEFT JOIN o i ON i.id = o.id AND i.id > 2 WHERE NOT (i.d IS NULL)',
    'id! iid?',
  ],
]

// A CHECK that equates two NULL tests, or one with a condition, tells the one from the other, and
// of a row value what the test says of its fields.
const TIED_TESTS_SCHEMA = `
CREATE TYPE addr AS (street text, city text);
CREATE TABLE ca(id int, x text, c addr, CHECK ((x IS NULL) = (c IS NULL)));
CREATE TABLE cs(id int, x text, c text, CHECK ((x IS NULL) = (c IS NULL)));
CREATE TABLE cn(id int, x text, c addr, CHECK ((x IS NOT NULL) = (c IS NOT NULL)));
CREATE TABLE co(id int, x text, c addr, CHECK (c IS NULL OR x IS NOT NULL));
INSERT INTO ca VALUES (1,'x',ROW('a','b')),(2,'x',ROW('a',NULL)),(3,NULL,ROW(NULL,NULL)),(4,NULL,NULL);
INSERT INTO cs VALUES (1,'x','c'),(2,NULL,NULL);
INSERT INTO cn VALUES (1,'x',ROW('a','b')),(2,NULL,ROW('a',NULL)),(3,NULL,ROW(NULL,NULL)),(4,NULL,NULL);
INSERT INTO co VALUES (1,'x',ROW('a','b')),(2,'x',ROW('a',NULL)),(3,NULL,ROW(NULL,NULL)),(4,NULL,NULL),(5,'x',NULL);
CREATE TABLE ce(id int, st text, x text, c addr, CHECK ((st = 'sent') = (x IS NOT NULL)), CHECK ((c IS NULL) = (st = 'sent')));
INSERT INTO ce VALUES (1,'sent','x',NULL),(2,'sent','x',ROW(NULL,NULL)),(3,'no',NULL,ROW('a',NULL)),(4,NULL,NULL,NULL),(5,NULL,'x',ROW(1,1)),(6,NULL,NULL,ROW(1,1));
`
const TIED_TESTS: Cases = [
  ['SELECT st, x, c FROM ce', 'st? x? c?'],
  ["SELECT st, x, c FROM ce WHERE st = 'sent'", 'st! x! c?'],
  ["SELECT st, x, c FROM ce WHERE st = 'no'", 'st! x=NULL c!'],
  ["SELECT st, x, c FROM ce WHERE st <> 'sent'", 'st! x=NULL c!'],
  ['SELECT st, x, c FROM ce WHERE x IS NOT NULL', 'st? x! c?'],
  ['SELECT st, x, c FROM ce WHERE x IS NULL', 'st? x=NULL c?'],
  ['SELECT st, x, c FROM ce WHERE c IS NULL AND st IS NOT NULL', 'st! x! c?'],
  ['SELECT st, x, c FROM ce WHERE NOT (c IS NULL) AND st IS NOT NULL', 'st! x? c!'],
  ['SELECT x, c FROM cs WHERE NOT (c IS NULL)', 'x! c!'],
  ['SELECT x, c FROM cs WHERE (c IS NULL) = false', 'x? c?'],
  ['SELECT x, c FROM cs WHERE (c IS NULL) IS FALSE', 'x? c?'],
  ['SELECT x, c FROM cs WHERE c IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM cs WHERE c IS NULL', 'x=NULL c=NULL'],
  ['SELECT x, c FROM cs WHERE x IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM ca WHERE NOT (c IS NULL)', 'x! c!'],
  ['SELECT x, c FROM ca WHERE (c IS NULL) = false', 'x? c?'],
  ['SELECT x, c FROM ca WHERE (c IS NULL) IS FALSE', 'x? c?'],
  ['SELECT x, c FROM ca WHERE c IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM ca WHERE c IS NULL', 'x=NULL c?'],
  ['SELECT x, c FROM ca WHERE x IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM cn WHERE NOT (c IS NULL)', 'x? c!'],
  ['SELECT x, c FROM cn WHERE c IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM cn WHERE NOT (c IS NOT NULL)', 'x=NULL c?'],
  ['SELECT x, c FROM cn WHERE x IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM co WHERE NOT (c IS NULL)', 'x! c!'],
  ['SELECT x, c FROM co WHERE c IS NOT NULL', 'x! c!'],
  ['SELECT x, c FROM co WHERE x IS NULL', 'x=NULL c?'],
]

// A set-returning call outside FROM decides how many rows a query has, also from its ORDER BY,
// GROUP BY or DISTINCT ON, and pads the shorter calls beside it with NULL. Values already of a NOT
// NULL domain pass through a cast, a stored column and a function's result.
const ROW_COUNTS_SCHEMA = `
CREATE DOMAIN nn AS int NOT NULL; CREATE DOMAIN nn2 AS nn;
CREATE TABLE a(id int NOT NULL); INSERT INTO a VALUES (1),(2);
CREATE TABLE b(id int NOT NULL, d nn NOT NULL, e nn2 NOT NULL); INSERT INTO b VALUES (1, 5, 6);
CREATE TABLE s(d nn); INSERT INTO s SELECT b.d FROM a LEFT JOIN b ON b.id = a.id;
CREATE TABLE one(n int);
CREATE TABLE two(x int, y int);
CREATE TABLE nnt(x int NOT NULL, y int);
CREATE FUNCTION f_left() RETURNS nn LANGUAGE sql AS $$ SELECT b.d FROM a LEFT JOIN b ON b.id = a.id ORDER BY a.id DESC LIMIT 1 $$;
CREATE FUNCTION f_srf() RETURNS int LANGUAGE sql AS $$ SELECT generate_series(1, 0) $$;
CREATE FUNCTION f_none() RETURNS int LANGUAGE sql AS $$ SELECT 1 WHERE false $$;
CREATE FUNCTION f_set(n int) RETURNS SETOF int LANGUAGE sql AS $$ SELECT generate_series(1, n) $$;
CREATE FUNCTION f_order() RETURNS int LANGUAGE sql AS $$ SELECT 1 ORDER BY generate_series(1, 0) $$;
CREATE FUNCTION f_group() RETURNS int LANGUAGE sql AS $$ SELECT 1 GROUP BY generate_series(1, 0) $$;
CREATE FUNCTION f_arr0() RETURNS int[] LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY[1, 2] LIMIT 0 $$;
CREATE FUNCTION f_arr1() RETURNS int[] LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY[1, 2] ORDER BY generate_series(1, 0) $$;
CREATE FUNCTION f_arr2() RETURNS int[] LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY[1, 2] $$;
CREATE FUNCTION f_pad() RETURNS SETOF int LANGUAGE sql AS $$ SELECT generate_series(1, 1) ORDER BY generate_series(1, 3) $$;
`
const ROW_COUNTS: Cases = [
  ['SELECT b.d::nn AS v FROM a LEFT JOIN b ON b.id = a.id', 'v?'],
  ['SELECT CAST(b.d AS nn) + 1 AS v FROM a LEFT JOIN b ON b.id = a.id', 'v?'],
  ['SELECT b.e::nn2 AS v FROM a LEFT JOIN b ON b.id = a.id', 'v?'],
  ['SELECT b.e::nn AS v FROM a LEFT JOIN b ON b.id = a.id', 'v!'],
  ['SELECT b.d::nn2 AS v FROM b', 'v!'],
  ['SELECT b.id::nn AS v FROM a JOIN b ON b.id = a.id', 'v!'],
  ['SELECT d FROM s', 'd?'],
  ['SELECT d + 1 AS v FROM s', 'v?'],
  ['SELECT d::nn AS v FROM s', 'v?'],
  ['INSERT INTO s SELECT b.d FROM a LEFT JOIN b ON b.id = a.id RETURNING d', 'd?'],
  ['INSERT INTO s SELECT b.id FROM b RETURNING d', 'd!'],
  ['SELECT f_left() AS v', 'v?'],
  ['SELECT f_left()::nn AS v', 'v?'],
  ['SELECT v FROM f_left() v', 'v?'],
  ['SELECT (SELECT generate_series(1, 0)) AS v', 'v=NULL'],
  ['SELECT (SELECT generate_series(1, 0) + 1) AS v', 'v?'],
  ["SELECT (SELECT unnest('{}'::int[])) AS v", 'v=NULL'],
  ['SELECT (SELECT coalesce(generate_series(1, 0), 1)) AS v', 'v?'],
  ['SELECT (SELECT v FROM (SELECT generate_series(1, 0) AS v) q) AS v', 'v?'],
  ['SELECT (SELECT 1 FROM (SELECT generate_series(1, 0)) q) AS v', 'v?'],
  ['SELECT (SELECT 1 FROM (SELECT 1 AS k, generate_series(1, 0)) q) AS v', 'v?'],
  ['SELECT (WITH q AS (SELECT generate_series(1, 0) AS v) SELECT v FROM q) AS v', 'v?'],
  ['SELECT (WITH q AS (SELECT generate_series(1, 0) AS v) SELECT 1 FROM q) AS v', 'v?'],
  [
    'SELECT (SELECT v FROM (SELECT 1 AS k) x CROSS JOIN LATERAL (SELECT generate_series(1, 0) AS v) q) AS v',
    'v?',
  ],
  ['SELECT (SELECT f_set(0)) AS v', 'v?'],
  ['SELECT (SELECT count(*) FROM (SELECT generate_series(1, 0)) q) AS v', 'v!'],
  ['SELECT (SELECT max(generate_series) FROM generate_series(1, 0)) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 UNION ALL SELECT 2 LIMIT 1) AS v', 'v!'],
  ['SELECT (SELECT generate_series(1, 0) UNION ALL SELECT generate_series(1, 0)) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 EXCEPT SELECT 1) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 INTERSECT SELECT 2) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 HAVING false) AS v', 'v?'],
  ['SELECT (SELECT 1 LIMIT 0) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 OFFSET 1) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 WHERE false) AS v', 'v=NULL'],
  ['SELECT (SELECT 1 ORDER BY generate_series(1, 0)) AS v', 'v?'],
  ['SELECT (SELECT 1 GROUP BY generate_series(1, 0)) AS v', 'v?'],
  ['SELECT (SELECT count(*) GROUP BY generate_series(1, 0)) AS v', 'v?'],
  ['SELECT (SELECT DISTINCT ON (generate_series(1, 0)) 1) AS v', 'v?'],
  ['SELECT (VALUES (1)) AS v', 'v!'],
  ['SELECT (SELECT CASE WHEN true THEN 1 END + generate_series(1, 0)) AS v', 'v?'],
  ['SELECT f_srf() AS v', 'v?'],
  ['SELECT f_none() AS v', 'v?'],
  [
    'SELECT a.id, q.k FROM a LEFT JOIN LATERAL (SELECT 1 AS k, generate_series(1, 0) AS g) q ON true',
    'id! k?',
  ],
  [
    'SELECT a.id, q.k FROM a LEFT JOIN (SELECT 1 AS k ORDER BY generate_series(1, 0)) q ON true',
    'id! k?',
  ],
  ['SELECT q.k, a.id FROM a RIGHT JOIN LATERAL (SELECT 1 AS k) q ON a.id = 9', 'k! id?'],
  ['SELECT ARRAY(SELECT generate_series(1, 0)) AS v', 'v!'],
  ['SELECT (SELECT sum(1)) AS v', 'v!'],
  ['SELECT (SELECT sum(1) FROM (SELECT 1 ORDER BY generate_series(1, 0)) q) AS v', 'v?'],
  ['SELECT (SELECT sum(1) FROM (SELECT 1 AS k, generate_series(1, 0)) q) AS v', 'v?'],
  ['SELECT (SELECT sum(g) FROM (SELECT generate_series(1, 0) AS g) q) AS v', 'v?'],
  ['SELECT (SELECT row_number() OVER () FROM (SELECT generate_series(1, 0)) q) AS v', 'v?'],
  ['SELECT (SELECT (SELECT 1) + generate_series(1, 0)) AS v', 'v?'],
  [
    'SELECT (SELECT 1 FROM (SELECT 1) x FULL JOIN (SELECT generate_series(1, 0)) y ON true) AS v',
    'v?',
  ],
  [
    'SELECT (SELECT 1 FROM (SELECT 1) x LEFT JOIN (SELECT generate_series(1, 0)) y ON true) AS v',
    'v?',
  ],
  ['INSERT INTO one SELECT generate_series(1, 0) RETURNING n', 'n!'],
  ['INSERT INTO one VALUES (generate_series(1, 2)) RETURNING n', 'n!'],
  ['INSERT INTO one VALUES ((SELECT generate_series(1, 0))) RETURNING n', 'n=NULL'],
  ['UPDATE one SET n = (SELECT generate_series(1, 0)) RETURNING n', 'n=NULL'],
  ['INSERT INTO one VALUES (1) RETURNING (SELECT generate_series(1, 0)) AS v', 'v=NULL'],
  ['UPDATE a SET (id) = (SELECT 1 ORDER BY generate_series(1, 0)) WHERE false RETURNING id', 'id!'],
  ['SELECT (SELECT 1 AS k UNION SELECT generate_series(1, 0) ORDER BY 1 LIMIT 1) AS v', 'v!'],
  ['SELECT (SELECT 1 FETCH FIRST 0 ROWS ONLY) AS v', 'v=NULL'],
  ['SELECT generate_series(1, 1) AS v ORDER BY generate_series(1, 3)', 'v?'],
  ['SELECT generate_series(1, 1) AS v FROM b GROUP BY generate_series(1, 3)', 'v!'],
  ['SELECT generate_series(1, 1) AS v FROM b ORDER BY generate_series(1, 3)', 'v?'],
  ['SELECT DISTINCT ON (generate_series(1, 3)) generate_series(1, 1) AS v', 'v?'],
  ['SELECT generate_series(1, 1) AS v ORDER BY 1', 'v!'],
  ['SELECT generate_series(1, 1) AS v ORDER BY generate_series(1, 1)', 'v!'],
  ['SELECT generate_series(1, 2) AS v, id FROM b ORDER BY generate_series(1, 2), id', 'v! id!'],
  ['SELECT (SELECT count(*) ORDER BY generate_series(1, 0)) AS v', 'v?'],
  ['SELECT (SELECT count(*) FROM a ORDER BY generate_series(1, 0)) AS v', 'v?'],
  [
    'SELECT (SELECT b2.d FROM b b2 WHERE b2.id = b.id ORDER BY generate_series(1, 0)) AS v FROM b',
    'v?',
  ],
  ['SELECT (SELECT b2.d FROM b b2 WHERE b2.id = b.id) AS v FROM b', 'v!'],
  [
    'SELECT (SELECT DISTINCT ON (generate_series(1, 0)) b2.d FROM b b2 WHERE b2.id = b.id) AS v FROM b',
    'v?',
  ],
  [
    'SELECT a.id, (SELECT b.d FROM b WHERE b.id = a.id ORDER BY generate_series(1, 0)) AS v FROM a WHERE EXISTS (SELECT 1 FROM b WHERE b.id = a.id)',
    'id! v?',
  ],
  ['SELECT f_order() AS v', 'v?'],
  ['SELECT f_group() AS v', 'v?'],
  ['SELECT 1 = ANY (f_arr0()) AS v', 'v?'],
  ['SELECT 1 = ANY (f_arr1()) AS v', 'v?'],
  ['SELECT 1 = ANY (f_arr2()) AS v', 'v?'],
  ['SELECT (SELECT 1 ORDER BY generate_series(1, 0)) IS NULL AS v', 'v!'],
  ['SELECT (SELECT 1 ORDER BY 1) AS v', 'v!'],
  ['SELECT (SELECT 1 GROUP BY ()) AS v', 'v!'],
  ['SELECT (SELECT DISTINCT 1) AS v', 'v!'],
  ['SELECT (SELECT count(*) ORDER BY (SELECT generate_series(1, 0))) AS v', 'v!'],
  ['SELECT v FROM f_pad() v', 'v?'],
  ['SELECT unnest(ARRAY[id]) AS v FROM b ORDER BY unnest(ARRAY[id])', 'v?'],
  ['SELECT f_set(2) AS v ORDER BY f_set(2)', 'v!'],
  ['INSERT INTO two VALUES (generate_series(1, 1), generate_series(1, 3)) RETURNING x, y', 'x? y!'],
  [
    'INSERT INTO two SELECT generate_series(1, 1), 1 ORDER BY generate_series(1, 3) RETURNING x, y',
    'x? y!',
  ],
  ['INSERT INTO two SELECT 1, 2 ORDER BY generate_series(1, 0) RETURNING x, y', 'x! y!'],
  ['SELECT (SELECT DISTINCT ON (1) 1) AS v', 'v!'],
  ['INSERT INTO two VALUES (1, generate_series(1, 3)) RETURNING x, y', 'x! y!'],
  ['INSERT INTO two VALUES (generate_series(1, 2), generate_series(3, 4)) RETURNING x, y', 'x! y!'],
  ['INSERT INTO two VALUES (1, 2), (3, generate_series(3, 4)) RETURNING x, y', 'x! y!'],
  [
    'MERGE INTO two USING a ON x = 77 WHEN NOT MATCHED THEN INSERT VALUES (generate_series(1, 1), generate_series(1, 3)) RETURNING x, y',
    'x? y?',
  ],
  [
    'WITH w AS (INSERT INTO two VALUES (generate_series(1, 1), generate_series(1, 3)) RETURNING x, y) SELECT x, y FROM w',
    'x? y!',
  ],
]

const claimOf = (contract: QueryContract) =>
  contract.outputs
    .map(({ name, notNull, alwaysNull }) => name + (notNull ? '!' : alwaysNull ? '=NULL' : '?'))
    .join(' ')

/** The claims of a contract that a row breaks. */
function broken(contract: QueryContract, row: readonly unknown[]): string[] {
  const isNull = (column: number) => row[column] === null
  return [
    ...contract.outputs.flatMap(({ name, notNull, alwaysNull }, column) =>
      (notNull && isNull(column)) || (alwaysNull && !isNull(column)) ? [name] : [],
    ),
    ...contract.outputPresenceGroups
      .filter(({ columns, discriminants }) => !columns.every(isNull) && discriminants.some(isNull))
      .map(({ columns }) => `presence of ${columns.join(', ')}`),
    ...(contract.outputCases?.groups ?? [])
      .filter(
        ({ columns, cases }) =>
          !cases.some((member) =>
            member.every((admitted, index) => {
              const value = row[columns[index]!]
              return value === null
                ? admitted.null
                : admitted.values === null || admitted.values.includes(String(value))
            }),
          ),
      )
      .map(({ columns }) => `union of ${columns.join(', ')}`),
  ]
}

describe.each([
  ['a NOT NULL domain', NOT_NULL_DOMAINS_SCHEMA, NOT_NULL_DOMAINS],
  ['a NULL test of a row value', ROW_VALUES_SCHEMA, ROW_VALUES],
  ['NOT NULL that is NOT VALID', NOT_VALID_SCHEMA, NOT_VALID],
  ['where they meet', MEETING_SCHEMA, MEETING],
  ['NULL tests a CHECK ties together', TIED_TESTS_SCHEMA, TIED_TESTS],
  ['queries whose rows are fewer or more than they seem', ROW_COUNTS_SCHEMA, ROW_COUNTS],
] as const)('%s', (_, schema, cases) => {
  let pg: PGlite
  let catalog: NullabilityCatalog

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(schema)
    catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
  })

  afterAll(async () => {
    await pg.close()
  })

  it.each(cases)('%s', async (query, claim) => {
    const statement = (await parseSql(query)).stmts![0]!.stmt!
    const contract = await inferQueryContract(statement, catalog, {
      evaluate: createExpressionEvaluator(),
    })
    await pg.exec('BEGIN')
    // A statement the server refuses returns no row that could break a claim.
    const rows = await pg.query<unknown[]>(query, [], { rowMode: 'array' }).then(
      (result) => result.rows,
      () => [],
    )
    await pg.exec('ROLLBACK')
    expect(rows.flatMap((row) => broken(contract, row))).toEqual([])
    expect(claimOf(contract)).toBe(claim)
  })
})
