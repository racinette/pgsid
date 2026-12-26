import { domainFixture } from './domain-cases.js'

// Queries of one result column, `v`, each with the type the server's own typing gives it, which its
// description of the statement does not tell where that is a domain.

// Rust has no mapping for the type an extension would add, which no case uses.
export const domainOutputFixture = `${domainFixture.replaceAll(/^CREATE (?:TYPE|FUNCTION|DOMAIN) .*app\.ext\b.*\n/gmu, '')}
CREATE TYPE app.contact AS (n int4, e app.email);
CREATE DOMAIN app.known AS app.contact;
CREATE TYPE app.email_span AS RANGE (subtype = app.email, collation = "C");
CREATE DOMAIN app."Odd ""one""" AS text;
CREATE FUNCTION app.make(text) RETURNS app.email LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.made(OUT e app.email) LANGUAGE sql AS 'SELECT ''out@b''';
CREATE FUNCTION app.make_all(text) RETURNS SETOF app.email LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.listed() RETURNS TABLE (n int4, e app.email) LANGUAGE sql AS 'SELECT 1, ''list@b''';
CREATE FUNCTION app.same(anyelement) RETURNS anyelement LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.bound(anyrange) RETURNS anyelement LANGUAGE sql AS 'SELECT lower($1)';
CREATE FUNCTION app.either(anycompatible, anycompatible) RETURNS anycompatible LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.named(a text, b int4) RETURNS app.email LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.pick(app.email) RETURNS app.email LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.pick(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
CREATE FUNCTION app.trap(int4, date) RETURNS app.email LANGUAGE sql AS 'SELECT ''trap@b''';
CREATE FUNCTION app.trap(int8, text) RETURNS text LANGUAGE sql AS 'SELECT ''no address''';
CREATE FUNCTION app.joined(app.email, app.email) RETURNS app.email LANGUAGE sql AS 'SELECT $1';
CREATE OPERATOR app.<+> (LEFTARG = app.email, RIGHTARG = app.email, FUNCTION = app.joined);
CREATE TABLE app.r (
  id int4 NOT NULL, plain text, email app.email, work app.work_email, given app.given, positive app.positive,
  list app.email[], emails app.emails, few app.few, hi app.hi, contact app.contact, known app.known, place app.place,
  span app.span, addresses app.email_span, doc app.doc, code app.code, odd app."Odd ""one""", late app.early_last
);
INSERT INTO app.r VALUES (1, 'p', 'a@b', 'w@corp.example', 'g', 3, '{x@y,z@y}', '{x@y}', '{1,2}', 'mid', '(1,c@d)',
  '(1,k@d)', '(1,x)', '[1,3)', '[a@b,b@b]', '{"id": {"id": 1}}', 'ab', 'odd', '2020-01-01 01:00:00+00');
CREATE TABLE app.w (id int4 NOT NULL, email app.email, given app.given DEFAULT 'g');
INSERT INTO app.w SELECT id, 'w@b' FROM generate_series(1, 5) id;
CREATE VIEW app.shown AS SELECT id, email, app.make('view@b') AS made, coalesce(email, 'x@y') AS either FROM app.r;
CREATE MATERIALIZED VIEW app.kept AS SELECT id, app.make('kept@b') AS made FROM app.r;
`

export interface DomainOutputCase {
  readonly sql: string
  /** What pg_typeof answers for the column. */
  readonly type: string
  /** The type the column is given instead, where the analysis does not follow the server. */
  readonly described?: string
  /** Whether the query takes a parameter `v` of app.email. */
  readonly parameter?: true
}
const from = (expression: string, type: string, described?: string): DomainOutputCase => ({
  sql: `SELECT ${expression} AS v FROM app.r`,
  type,
  ...(described ? { described } : {}),
})
const over = (sql: string, type: string, described?: string): DomainOutputCase => ({
  sql,
  type,
  ...(described ? { described } : {}),
})

export const domainOutputCases = {
  column: from('email', 'app.email'),
  stackedColumn: from('work', 'app.work_email'),
  quotedColumn: from('odd', 'app."Odd ""one"""'),
  parameter: { sql: 'SELECT @v::app.email AS v', type: 'app.email', parameter: true },
  bareParameter: {
    sql: 'SELECT u.v FROM (SELECT @v::app.email AS v) u',
    type: 'app.email',
    parameter: true,
  },
  parameterOrText: {
    sql: "SELECT coalesce(@v::app.email, 'x') AS v",
    type: 'text',
    parameter: true,
  },
  castText: from("CAST('c@b' AS app.email)", 'app.email'),
  castQuoted: from(`plain::app."Odd ""one"""`, 'app."Odd ""one"""'),
  castUp: from('work::app.email', 'app.email'),
  castOver: from('work::text::app.work_email', 'app.work_email'),
  castDown: from('email::text', 'text'),
  castList: from("('{l@b}'::app.emails)", 'app.emails'),
  castFew: from("('{1}'::int4[]::app.few)", 'app.few'),
  castTime: from("('2020-01-01 01:00:00+00'::app.early_last)", 'app.early_last'),
  subquery: over('SELECT s.e AS v FROM (SELECT email AS e FROM app.r) s', 'app.email'),
  commonTable: over(
    'WITH s AS (SELECT work AS e FROM app.r) SELECT e AS v FROM s',
    'app.work_email',
  ),
  recursive: over(
    'WITH RECURSIVE s AS (SELECT email AS e, 1 AS n FROM app.r UNION ALL SELECT e, n + 1 FROM s WHERE n < 2) SELECT e AS v FROM s WHERE n = 2',
    'app.email',
  ),
  view: over('SELECT email AS v FROM app.shown', 'app.email'),
  viewComputed: over('SELECT made AS v FROM app.shown', 'app.email'),
  viewBase: over('SELECT either AS v FROM app.shown', 'text'),
  materializedView: over('SELECT made AS v FROM app.kept', 'app.email'),
  union: over('SELECT email AS v FROM app.r UNION SELECT email FROM app.r', 'app.email'),
  unionMixed: over(
    'SELECT email AS v FROM app.r UNION SELECT plain FROM app.r ORDER BY 1 LIMIT 1',
    'text',
  ),
  unionStacked: over(
    'SELECT email AS v FROM app.r UNION SELECT work FROM app.r ORDER BY 1 LIMIT 1',
    'text',
  ),
  unionNull: over('SELECT email AS v FROM app.r UNION SELECT NULL ORDER BY 1 LIMIT 1', 'text'),
  intersect: over('SELECT email AS v FROM app.r INTERSECT SELECT email FROM app.r', 'app.email'),
  except: over('SELECT email AS v FROM app.r EXCEPT SELECT NULL::app.email', 'app.email'),
  outerJoin: over('SELECT b.email AS v FROM app.r a LEFT JOIN app.r b ON b.id = 2', 'app.email'),
  outerJoinNotNull: over(
    'SELECT b.given AS v FROM app.r a LEFT JOIN app.r b ON b.id = 2',
    'app.given',
  ),
  outerJoinComputed: over(
    "SELECT b.e AS v FROM app.r a LEFT JOIN (SELECT 'g'::app.given AS e, 2 AS id) b ON b.id = a.id",
    'app.given',
  ),
  fullJoin: over('SELECT email AS v FROM app.r a FULL JOIN app.r b USING (email)', 'app.email'),
  joinMixed: over(
    "SELECT email AS v FROM app.r a JOIN (SELECT 'a@b'::text AS email) b USING (email)",
    'text',
  ),
  joinMixedSide: over(
    "SELECT a.email AS v FROM app.r a JOIN (SELECT 'a@b'::text AS email) b USING (email)",
    'app.email',
  ),
  insertReturning: over(
    "INSERT INTO app.w (id, email) VALUES (9, 'i@b') RETURNING email AS v",
    'app.email',
  ),
  insertOld: over(
    "INSERT INTO app.w (id, email) VALUES (9, 'i@b') RETURNING old.email AS v",
    'app.email',
  ),
  insertDefault: over('INSERT INTO app.w (id) VALUES (9) RETURNING given AS v', 'app.given'),
  updateReturning: over(
    "UPDATE app.w SET email = plain || '@u' FROM app.r WHERE w.id = 1 AND r.id = 1 RETURNING w.email AS v",
    'app.email',
  ),
  updateOld: over(
    "UPDATE app.w SET email = 'u@b' WHERE id = 2 RETURNING old.email AS v",
    'app.email',
  ),
  updateNew: over(
    "UPDATE app.w SET email = 'n@b' WHERE id = 3 RETURNING new.email AS v",
    'app.email',
  ),
  updateMixed: over(
    "UPDATE app.w SET email = 'n@b' WHERE id = 4 RETURNING coalesce(old.email, new.email::text) AS v",
    'text',
  ),
  deleteNew: over('DELETE FROM app.w WHERE id = 5 RETURNING new.given AS v', 'app.given'),
  mergeReturning: over(
    `MERGE INTO app.w USING (SELECT 7 AS id, 'm@b'::app.email AS e) s ON w.id = s.id
  WHEN MATCHED THEN UPDATE SET email = s.e WHEN NOT MATCHED THEN INSERT (id, email) VALUES (s.id, s.e)
  RETURNING w.email AS v`,
    'app.email',
  ),
  mergeSource: over(
    `MERGE INTO app.w USING (SELECT 6 AS id, 'm@b'::app.email AS e) s ON w.id = s.id
  WHEN NOT MATCHED THEN INSERT (id, email) VALUES (s.id, s.e) RETURNING s.e AS v`,
    'app.email',
  ),
  coalesceSame: from('coalesce(email, email)', 'app.email'),
  coalesceText: from("coalesce(email, 'x@y')", 'text'),
  coalesceNull: from('coalesce(email, NULL)', 'text'),
  coalesceStacked: from('coalesce(work, email)', 'text'),
  coalesceNumber: from('coalesce(positive, 1)', 'integer'),
  caseSame: from('CASE WHEN id = 1 THEN email ELSE list[1] END', 'app.email'),
  caseNoElse: from('CASE WHEN id = 1 THEN email END', 'text'),
  caseTypedNull: from('CASE WHEN id = 1 THEN email ELSE NULL::app.email END', 'app.email'),
  greatestSame: from('greatest(email, list[2])', 'app.email'),
  leastMixed: from("least(email, 'z')", 'text'),
  nullIf: from("nullif(email, 'x')", 'text'),
  nullIfArray: from("nullif(few, '{3}')", 'integer[]'),
  valuesSame: over(
    "SELECT v FROM (VALUES ('a@b'::app.email), ('b@b'::app.email)) x (v) ORDER BY v LIMIT 1",
    'app.email',
  ),
  valuesMixed: over(
    "SELECT v FROM (VALUES ('a@b'::app.email), ('b')) x (v) ORDER BY v LIMIT 1",
    'text',
  ),
  scalarSubquery: from('(SELECT s.email FROM app.r s)', 'app.email'),
  scalarSubqueryMixed: from("coalesce(email, (SELECT 'x'))", 'text'),
  arraySubquery: from('(ARRAY(SELECT s.email FROM app.r s))[1]', 'app.email'),
  functionResult: from("app.make('f@b')", 'app.email'),
  functionOfDomain: from('app.make(email)', 'app.email'),
  functionOut: over('SELECT app.made() AS v', 'app.email'),
  functionSet: over("SELECT app.make_all('s@b') AS v", 'app.email'),
  functionFrom: over("SELECT v FROM app.make('f@b') v", 'app.email'),
  functionSetFrom: over("SELECT v FROM app.make_all('s@b') v", 'app.email'),
  functionTable: over('SELECT e AS v FROM app.listed()', 'app.email'),
  functionTableStar: over('SELECT x.e AS v FROM (SELECT * FROM app.listed()) x', 'app.email'),
  functionOverload: from('app.pick(email)', 'app.email'),
  functionOverloadText: from('app.pick(work)', 'text'),
  functionUnsettled: from("app.trap(1, nullif('x', 'y'))", 'text'),
  operatorResult: from('email OPERATOR(app.<+>) list[1]', 'app.email'),
  concatenation: from("email || 'x'", 'text'),
  arithmetic: from('positive + 1', 'integer'),
  negation: from('- positive', 'integer'),
  minimum: from('min(email)', 'text'),
  minimumArray: from('min(emails)', 'app.email[]'),
  anyValue: from('any_value(email)', 'app.email'),
  modeOf: from('mode() WITHIN GROUP (ORDER BY email)', 'app.email'),
  percentile: from('percentile_disc(0.5) WITHIN GROUP (ORDER BY positive)', 'app.positive'),
  aggregatedArray: from('array_agg(email)', 'app.email[]'),
  aggregatedElement: from('(array_agg(email))[1]', 'app.email'),
  firstValue: from('first_value(email) OVER ()', 'app.email'),
  lagged: from("lag(email, 1, 'd@b') OVER ()", 'app.email'),
  laggedMixed: from('lag(email, 1, plain) OVER ()', 'text'),
  polymorphic: from('app.same(work)', 'app.work_email'),
  polymorphicMixed: from('app.either(email, work)', 'text'),
  namedArguments: from("app.named(b => 1, a => 'n@b')", 'app.email'),
  unnested: from('unnest(emails)', 'app.email'),
  unnestedFrom: over('SELECT e AS v FROM app.r, unnest(list) e LIMIT 1', 'app.email'),
  unnestedDomain: over(
    'SELECT u.e AS v FROM app.r, unnest(emails) WITH ORDINALITY u (e, o)',
    'app.email',
  ),
  unnestedBase: over('SELECT e AS v FROM app.r, unnest(few) e LIMIT 1', 'integer'),
  unnestedRows: over('SELECT e AS v FROM app.r, unnest(ARRAY[contact])', 'app.email'),
  unnestedParallel: over(
    'SELECT u.b AS v FROM app.r, unnest(few, list) u (a, b) LIMIT 1',
    'app.email',
  ),
  definedColumns: over(
    `SELECT e AS v FROM jsonb_to_recordset('[{"e": "j@b"}]') AS j (e app.email)`,
    'app.email',
  ),
  elementOf: from('list[1]', 'app.email'),
  elementOfDomain: from('emails[1]', 'app.email'),
  elementOfBase: from('few[1]', 'integer'),
  sliceOfDomain: from('emails[1:1]', 'app.email[]'),
  elementOfArray: from('(ARRAY[email, email])[1]', 'app.email'),
  elementOfMixed: from("(ARRAY[email, 'x'])[1]", 'text'),
  fieldOf: from('(contact).e', 'app.email'),
  fieldOfDomain: from('(known).e', 'app.email'),
  fieldOfRow: over('SELECT (r).email AS v FROM app.r', 'app.email', 'text'),
  fieldOfRecord: from('(ROW(email)).f1', 'app.email', 'text'),
  boundOf: from('app.bound(addresses)', 'app.email'),
  boundOfOverload: from('lower(addresses)', 'app.email', 'text'),
  boundOfDomain: from('lower(span)', 'integer'),
  documentPart: from("doc -> 'id'", 'jsonb'),
  documentSubscript: from("doc['id']", 'jsonb'),
  populated: from(
    `(jsonb_populate_record(NULL::app.known, '{"n": 1, "e": "p@b"}')).e`,
    'app.email',
  ),
  collated: from('email COLLATE "C"', 'app.email'),
  ofArray: from('coalesce(few, few)', 'app.few'),
  ofEnum: from('coalesce(hi, hi)', 'app.hi'),
  ofComposite: from('coalesce(place, place)', 'app.place'),
  ofRange: from('coalesce(span, span)', 'app.span'),
  ofDocument: from('coalesce(doc, doc)', 'app.doc'),
  ofModifier: from('coalesce(code, code)', 'app.code'),
  nullIfComposite: from('nullif(place, place)', 'app.place', 'app.pair'),
  castCall: from("app.email('n@b'::text)", 'app.email', 'text'),
  groupedSets: over(
    'SELECT email AS v FROM app.r GROUP BY GROUPING SETS ((email), ()) ORDER BY email NULLS FIRST LIMIT 1',
    'app.email',
  ),
} as const satisfies Record<string, DomainOutputCase>

export type DomainOutputName = keyof typeof domainOutputCases
