import type { Client } from 'pg'

// Domains and columns of a fixed list of values, and those that look like one and are none, with the texts their
// values are read from. The languages' suites hold their generated code against the server's answers.

export const literalSetFixture = `CREATE SCHEMA app;
CREATE TYPE app.level AS ENUM ('low', 'mid', 'high');
CREATE COLLATION app.folding (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
CREATE FUNCTION app.fine(text) RETURNS bool IMMUTABLE LANGUAGE plpgsql AS 'BEGIN RETURN $1 <> ''bad''; END';
CREATE DOMAIN app.status AS text CHECK (VALUE IN ('banned', 'active'));
CREATE DOMAIN app.standing AS text CHECK (VALUE IN ('active', 'banned'));
CREATE DOMAIN app.priority AS int4 CHECK (VALUE IN (0, 1, -1));
CREATE DOMAIN app.big AS int8 CHECK (VALUE IN (9007199254740993, -1, 10, 9));
CREATE DOMAIN app.small AS int2 CHECK (VALUE IN (1, 100000, -32768));
CREATE DOMAIN app.one AS text CHECK (VALUE = 'only');
CREATE DOMAIN app.empty AS text CHECK (VALUE IN ('', 'x'));
CREATE DOMAIN app.odd AS text CHECK (VALUE IN ('a-b', '1st', 'self', 'type', 'with space', '__proto__', '-1', 'é'));
CREATE DOMAIN app.set_status AS text NOT NULL CHECK (VALUE IN ('a', 'b'));
CREATE DOMAIN app.open_list AS text CHECK (VALUE IN ('a', NULL));
CREATE DOMAIN app.code AS varchar(3) CHECK (VALUE IN ('ab', 'abcd', 'x  ', 'y    '));
CREATE DOMAIN app.wide AS varchar(3) CHECK (VALUE IN ('ab', 'ééé'));
CREATE DOMAIN app.sub_status AS app.status CHECK (VALUE <> 'banned');
CREATE DOMAIN app.same_status AS app.status;
CREATE DOMAIN app.hi AS app.level CHECK (VALUE >= 'mid');
CREATE DOMAIN app.highest AS app.hi CHECK (VALUE::app.level IN ('high', 'low'));
CREATE DOMAIN app.any_level AS app.level CHECK (VALUE IS NOT NULL);
CREATE DOMAIN app.short AS text CONSTRAINT a_ck CHECK (VALUE IN ('active', 'banned', 'on')) CONSTRAINT b_ck CHECK (length(VALUE) < 3);
CREATE DOMAIN app.asked AS text CONSTRAINT a_ck CHECK (VALUE IN ('good', 'bad')) CONSTRAINT b_ck CHECK (app.fine(VALUE));
CREATE DOMAIN app.later AS text CHECK (VALUE IN ('a', 'b'));
ALTER DOMAIN app.later ADD CONSTRAINT z_ck CHECK (VALUE <> 'b') NOT VALID;
CREATE DOMAIN app.folded AS text COLLATE app.folding CHECK (VALUE IN ('a', 'A'));
CREATE DOMAIN app.folded_open AS app.folded CHECK (VALUE <> 'A');
CREATE DOMAIN app.sorted AS text CHECK (VALUE IN ('B', 'c') AND VALUE > 'b');
CREATE DOMAIN app.nothing AS text CHECK (VALUE IS NULL);
CREATE DOMAIN app.nobody AS varchar(2) CHECK (VALUE IN ('abc'));
CREATE DOMAIN app.below_ten AS int4 CHECK (VALUE < 10);
CREATE DOMAIN app.few AS app.below_ten CHECK (VALUE IN (2, 1, 30));
CREATE DOMAIN app.planned AS text CHECK (VALUE IN ('a') AND 1/0 > 0);
CREATE DOMAIN app.yes AS bool CHECK (VALUE);
CREATE DOMAIN app.padded AS char(3) CHECK (VALUE IN ('ab', 'c'));
CREATE DOMAIN app.whole AS numeric CHECK (VALUE IN (1, 2));
CREATE DOMAIN app.sign AS text CHECK (VALUE IN ('-', '+'));
CREATE DOMAIN app.told AS text CONSTRAINT a_ck CHECK (VALUE NOT IN ('on', 'x')) CONSTRAINT b_ck CHECK (VALUE IN ('b', 'on', 'a')) CONSTRAINT c_ck CHECK (VALUE <> 'nope');
CREATE DOMAIN app.told_int AS int4 CONSTRAINT a_ck CHECK (VALUE <> 9) CONSTRAINT b_ck CHECK (VALUE IN (10, 9, 2));
CREATE DOMAIN app.given AS text CHECK (VALUE IS NOT NULL AND VALUE IN ('a', 'b'));
CREATE DOMAIN app.loose AS varchar CHECK (VALUE IN ('a', 'b'));
CREATE DOMAIN app.quiet AS app.level CHECK (VALUE <> 'low');
CREATE DOMAIN app.brief AS int4 CONSTRAINT a_ck CHECK (VALUE IN (1, 9, 3)) CONSTRAINT b_ck CHECK (('2020-' || VALUE || '-02')::date < '2020-06-01');
CREATE DOMAIN app.small_from AS text;
CREATE TYPE app.span AS RANGE (subtype = app.priority);
CREATE TYPE app.pair AS (state app.status, many app.priority[]);
CREATE TABLE app.users (
  id int4 PRIMARY KEY,
  status text CHECK (status IN ('active', 'banned')),
  priority int4 CHECK (priority IN (0, 1, -1)),
  rank int8 CHECK (rank IN (9007199254740993, -5)),
  code varchar(3) CHECK (code IN ('ab', 'abcd', '')),
  role app.status,
  weight app.priority
);
CREATE TABLE app.marks (id int4 PRIMARY KEY, sign text CHECK (sign IN ('-', '+')));
CREATE VIEW app.shown AS SELECT status, role FROM app.users;
CREATE TABLE app.parcels (id int4 PRIMARY KEY, state app.status NOT NULL, at text, CHECK ((state = 'banned') = (at IS NOT NULL)));
CREATE TABLE app.crates (id int4 PRIMARY KEY, mark app.priority NOT NULL, at text, CHECK ((mark = 1) = (at IS NOT NULL)));
CREATE TABLE app.boxes (id int4 PRIMARY KEY, state text NOT NULL CHECK (state IN ('x', 'y')), at text, CHECK ((state = 'x') = (at IS NOT NULL)));
CREATE TABLE app.orders (id int4 PRIMARY KEY, status text NOT NULL CHECK (status IN ('active', 'banned')));
CREATE TABLE app.archive (id int4 PRIMARY KEY, status text NOT NULL CHECK (status IN ('gone', 'active')), was text CHECK (was IN ('banned', 'gone')));
`

/** What a set's members are, `~` before one that has no constant; null for a domain that is no set. */
export const expectedSets: Readonly<Record<string, readonly string[] | null>> = {
  status: ['active', 'banned'],
  standing: ['active', 'banned'],
  priority: ['-1', '0', '1'],
  big: ['-1', '9', '10', '9007199254740993'],
  small: ['-32768', '1'],
  one: ['only'],
  empty: ['', 'x'],
  odd: ['-1', '1st', '__proto__', 'a-b', 'self', 'type', 'with space', 'é'],
  set_status: ['a', 'b'],
  open_list: null,
  code: ['ab', 'x  '],
  wide: ['ab', '~ééé'],
  sub_status: ['active'],
  same_status: ['active', 'banned'],
  hi: ['mid', 'high'],
  highest: ['high'],
  any_level: null,
  short: ['on'],
  asked: ['~bad', '~good'],
  later: ['a', '~b'],
  folded: ['A', 'a'],
  folded_open: ['~A', '~a'],
  sorted: ['~B', '~c'],
  nothing: [],
  nobody: [],
  below_ten: null,
  few: ['1', '2'],
  planned: [],
  yes: null,
  padded: null,
  whole: null,
  sign: ['+', '-'],
  told: ['a', 'b'],
  told_int: ['2', '10'],
  given: ['a', 'b'],
  loose: ['a', 'b'],
  quiet: ['mid', 'high'],
  brief: ['1', '3'],
  small_from: null,
}

/** The sets of numbers, with the type beneath each. */
export const numberSets = {
  priority: 'int4',
  big: 'int8',
  small: 'int2',
  few: 'int4',
  told_int: 'int4',
  brief: 'int4',
} as const

/** The sets of which no value has to be judged by a check, with each refusal: the usual, those of a value, of NULL. */
export const expectedRefusals: Readonly<Record<string, readonly string[]>> = {
  big: ['big_check'],
  empty: ['empty_check'],
  folded: ['folded_check'],
  given: ['given_check', 'NULL: given_check'],
  hi: ['hi_check'],
  highest: ['highest_check', 'low: hi_check'],
  later: ['later_check', 'b: z_ck'],
  loose: ['loose_check'],
  nothing: ['nothing_check'],
  odd: ['odd_check'],
  one: ['one_check'],
  priority: ['priority_check'],
  quiet: ['quiet_check'],
  same_status: ['status_check'],
  set_status: ['set_status_check'],
  sign: ['sign_check'],
  small: ['small_check'],
  standing: ['standing_check'],
  status: ['status_check'],
  sub_status: ['status_check', 'banned: sub_status_check'],
  told: ['b_ck', 'on: a_ck', 'x: a_ck'],
  told_int: ['b_ck', '9: a_ck'],
}

/** The values whose name in Rust and in Go another before them in the CHECK has, with the name's number. */
export const numbered = new Map([
  ['folded A', '2'],
  ['sign +', '2'],
])

const texts = [
  'active',
  'banned',
  'ACTIVE',
  ' active',
  'active ',
  'nope',
  'only',
  '',
  'x',
  'x  ',
  'x     ',
  'y    ',
  'a',
  'A',
  'b',
  'ab',
  'ab ',
  'abc',
  'abcd',
  'on',
  'low',
  'mid',
  'high',
  'a-b',
  '1st',
  'self',
  'type',
  'with space',
  '__proto__',
  'toString',
  'é',
  'ééé',
  'good',
  'bad',
  'B',
  'c',
  '+',
  '-',
  '-1',
  '0',
  '1',
  ' 1 ',
  '+1',
  '0x1',
  '1.0',
  '2',
  '9',
  '10',
  '30',
  '-32768',
  '100000',
  '3000000000',
  '9007199254740993',
  '9007199254740992',
  '99999999999999999999',
]
/** The texts given for every domain. */
export const literalTexts: readonly string[] = texts

export type LiteralAnswer =
  | { readonly text: string }
  | { readonly code: string; readonly message: string; readonly constraint?: string }

/** The integers among the texts, each under its own digits. */
export const literalIntegers: readonly bigint[] = texts
  .filter((text) => /^-?\d+$/u.test(text))
  .map(BigInt)

/** What the server makes of a text given for a parameter of a domain. */
export const literalAnswer = async (
  client: Pick<Client, 'query'>,
  domain: string,
  text: string,
): Promise<LiteralAnswer> =>
  client
    .query<{ text: string }>({
      text: `SELECT $1::app.${domain}::text AS text`,
      values: [text],
    })
    .then(
      ({ rows }) => ({ text: rows[0]!.text }),
      ({ code, message, constraint }) => ({
        code,
        message,
        ...(code === '23514' ? { constraint } : {}),
      }),
    )

/** Queries that take and give the sets of the fixture. */
export const literalSetQueries = `-- name: PutUser :one
INSERT INTO app.users (id, status, priority, rank, code, role, weight)
VALUES (@id, @status, @priority, @rank, @code, @role, @weight)
ON CONFLICT (id) DO UPDATE SET status = excluded.status, priority = excluded.priority, rank = excluded.rank,
  code = excluded.code, role = excluded.role, weight = excluded.weight
RETURNING status, priority, rank, code, role, weight;
-- name: GetUsers :many
SELECT id, status, priority, rank, code, role, weight FROM app.users ORDER BY id;
-- name: Shown :many
SELECT s.status, s.role, u.status AS joined FROM app.shown s LEFT JOIN app.users u ON u.id = 0;
-- name: PutParcel :exec
INSERT INTO app.parcels VALUES (@id, @state, @at);
-- name: Parcels :many
SELECT id, state, at FROM app.parcels ORDER BY id;
-- name: Crates :many
SELECT id, mark, at FROM app.crates ORDER BY id;
-- name: Boxes :many
SELECT id, state, at FROM app.boxes ORDER BY id;
-- name: OfStatus :many
SELECT id FROM app.users WHERE status = @status ORDER BY id;
-- name: PutOrder :one
INSERT INTO app.orders (id, status) VALUES (@id, @status)
ON CONFLICT (id) DO UPDATE SET status = excluded.status RETURNING status;
-- name: PutBoth :exec
INSERT INTO app.archive (id, status, was) VALUES (@id, @status, @status);
-- name: ActiveOrders :many
SELECT status FROM app.orders WHERE status = 'active';
-- name: AllStatuses :many
SELECT status FROM app.orders UNION ALL SELECT status FROM app.archive ORDER BY 1;
-- name: BothStatuses :many
SELECT status FROM app.orders UNION ALL SELECT status FROM app.orders ORDER BY 1;
-- name: TypedRole :one
SELECT coalesce(@role::app.status, 'banned') AS role, array[@role::app.status] AS roles;
-- name: Roles :one
SELECT @many::app.priority[] AS many, @span::app.span AS span, @pair::app.pair AS pair;
-- name: CastSub :one
SELECT @v::app.sub_status AS v, @v::app.sub_status::app.status AS up;
-- name: Empty :one
SELECT @v::app.empty AS v, @hi::app.hi AS hi, @later::app.later AS later, @big::app.big AS big;
`

export const literalSetExpressions = `-- name: IsActive
SELECT @v::app.status = 'active' AS v;
-- name: NextPriority
SELECT @v::app.priority + 1 AS v;
-- name: ChosenRole
SELECT CASE WHEN @on::boolean THEN @v::app.status END AS v;
`
