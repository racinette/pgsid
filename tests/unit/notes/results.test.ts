import { describe, expect, it } from 'vitest'
import { buildNotes } from '../../support/note-project.js'

const ping = { 'queries/ping.sql': '-- name: Ping :one\nSELECT 1 AS one;' }
const migrations = (...files: string[]) =>
  Object.fromEntries(files.map((file, index) => [`migrations/${index + 1}.sql`, file]))

/** A body the analysis does not follow. */
const unread = (returns: string) =>
  `${returns} LANGUAGE plpgsql AS $$ BEGIN RETURN QUERY EXECUTE 'SELECT ' || which; END $$`
const unreadValue = `RETURNS integer LANGUAGE plpgsql AS $$
  DECLARE r integer; BEGIN EXECUTE 'SELECT ' || a INTO r; RETURN r; END $$`
const row = unread('RETURNS TABLE(id integer, name text, note text)')
const faults = (diagnostics: readonly string[]) =>
  diagnostics.filter((item) => !/^info|result of dynamic SQL/u.test(item))

describe('the notes of functions and views', () => {
  it('gives queries what they say of NULL', async () => {
    const built = await buildNotes({
      ...migrations(`
-- @notnull id
-- @check (note IS NULL) = (name IS NULL)
CREATE FUNCTION rows_of(which text) ${row};
-- @check name IS NOT NULL OR which IS NULL
CREATE FUNCTION named(which text) ${row};
-- @notnull
CREATE FUNCTION value(a text) ${unreadValue};
-- @check VALUE IS NOT NULL OR $1 IS NULL
CREATE FUNCTION fallback(a text) ${unreadValue};
CREATE TYPE pair AS (a integer, b integer);
-- @notnull a
CREATE FUNCTION pair_of(which text) RETURNS pair LANGUAGE plpgsql AS $$
  DECLARE r pair; BEGIN EXECUTE 'SELECT 1, ' || which INTO r; RETURN r; END $$;
-- @notnull
CREATE AGGREGATE total(integer) (sfunc = int4pl, stype = integer, initcond = '0');
-- @notnull n
CREATE VIEW seen AS SELECT nullif(value('2'), 3) AS n, value('1') AS m, nullif(1, value('2')) AS o;
-- @check (n IS NULL) = (m IS NULL)
CREATE MATERIALIZED VIEW kept AS SELECT nullif(value('2'), 3) AS n, nullif(value('2'), 3) AS m;
`),
      'queries/q.sql': `
-- name: Rows :many
SELECT * FROM rows_of('a');
-- name: Named :many
SELECT name FROM named('a');
-- name: NamedMaybe :many
SELECT name FROM named(@which);
-- name: Values :one
SELECT value('1') AS value, fallback('1') AS given, fallback(NULL) AS none, total(1) AS total;
-- name: Pair :one
SELECT pair_of('1') AS pair, a, b FROM pair_of('1');
-- name: Seen :many
SELECT n, m, o FROM seen;
-- name: Kept :many
SELECT n, m FROM kept;
`,
    })
    expect(faults(built.diagnostics)).toEqual([])
    expect(built.notNull).toEqual({
      Rows: ['id'],
      Named: ['name'],
      NamedMaybe: [],
      Values: ['value', 'given', 'total'],
      Pair: ['pair', 'a'],
      Seen: ['n', 'm'],
      Kept: [],
    })
    expect(built.together).toMatchObject({ Rows: [['name', 'note']], Kept: [['n', 'm']] })
  })

  it('takes them for the rows of a STRICT function that is run', async () => {
    const built = await buildNotes({
      ...migrations(`
-- @notnull
CREATE FUNCTION in_sql(a text) RETURNS integer LANGUAGE sql STRICT AS 'SELECT nullif(length(a), 0)';
-- @notnull
CREATE FUNCTION in_plpgsql(a text) ${unreadValue.replace('LANGUAGE', 'STRICT LANGUAGE')};
-- @notnull
CREATE FUNCTION in_c(text) RETURNS integer LANGUAGE internal STRICT AS 'textlen';
-- @notnull
CREATE FUNCTION pair_of(a text, OUT m integer, OUT n integer) LANGUAGE sql STRICT
  AS 'SELECT nullif(length(a), 0), nullif(length(a), 0)';
-- @notnull
CREATE FUNCTION rows_of(which text) ${unread('RETURNS TABLE(id integer) STRICT')};
`),
      'queries/q.sql': `
-- name: Run :one
SELECT in_sql('1') AS s, in_plpgsql('1') AS p, in_c('1') AS c;
-- name: MaybeRun :one
SELECT in_sql(@a) AS s, in_plpgsql(@a) AS p, in_c(@a) AS c;
-- name: Pair :one
SELECT m, n FROM pair_of('1');
-- name: MaybePair :one
SELECT m, n FROM pair_of(@a);
-- name: MaybeRows :many
SELECT id FROM rows_of(@a);
`,
    })
    expect(faults(built.diagnostics)).toEqual([])
    expect(built.notNull).toEqual({
      Run: ['s', 'p', 'c'],
      MaybeRun: [],
      Pair: ['m', 'n'],
      MaybePair: [],
      MaybeRows: ['id'],
    })
  })

  it('follows what they belong to through later migrations', async () => {
    const built = await buildNotes({
      ...migrations(
        `-- @notnull
CREATE FUNCTION replaced(a text) ${unreadValue};
-- @notnull
CREATE FUNCTION replaced_noted(a text) ${unreadValue};
-- @notnull
CREATE FUNCTION renamed(a text) ${unreadValue};
CREATE FUNCTION renamed(a integer) ${unreadValue};
-- @notnull
CREATE FUNCTION dropped(a text) ${unreadValue};
-- @notnull n
CREATE VIEW seen AS SELECT nullif(renamed('2'), 3) AS n;
CREATE FUNCTION plain(a text) ${unreadValue};`,
        `CREATE OR REPLACE FUNCTION replaced(a text) ${unreadValue};
-- @check VALUE IS NOT NULL
CREATE OR REPLACE FUNCTION replaced_noted(a text) ${unreadValue};
ALTER FUNCTION renamed(text) RENAME TO other;
ALTER FUNCTION renamed(integer) RENAME TO other;
DROP FUNCTION dropped(text);
CREATE FUNCTION dropped(a text) ${unreadValue};
ALTER VIEW seen RENAME TO looked;
ALTER VIEW looked RENAME COLUMN n TO k;
ALTER FUNCTION plain(text) COST 10;`,
      ),
      'queries/q.sql': `
-- name: Values :one
SELECT replaced('1') AS replaced, replaced_noted('1') AS noted, other('1'::text) AS text,
  other(1) AS integer, dropped('1') AS dropped, plain('1') AS plain;
-- name: Looked :many
SELECT k FROM looked;
`,
    })
    expect(faults(built.diagnostics)).toEqual([])
    expect(built.notNull).toEqual({ Values: ['noted', 'text'], Looked: ['k'] })
  })

  it('refuses what is no condition over the result, at its place', async () => {
    const { diagnostics } = await buildNotes({
      ...ping,
      ...migrations(`
-- @notnull n, nope
CREATE VIEW a AS SELECT 1 AS n;
-- @check n +
CREATE VIEW b AS SELECT 1 AS n;
-- @check n = m
CREATE VIEW c AS SELECT 1 AS n;
-- @check a > 0
CREATE FUNCTION d(a integer) RETURNS integer LANGUAGE sql AS 'SELECT abs(a)';
-- @check VALUE IN (SELECT 1)
CREATE FUNCTION e() RETURNS integer LANGUAGE sql AS 'SELECT 1';
-- @check VALUE + 1
CREATE FUNCTION f() RETURNS integer LANGUAGE sql AS 'SELECT 1';
-- @notnull
CREATE FUNCTION g() RETURNS record LANGUAGE sql AS 'SELECT 1, 2';
-- @check $2 IS NULL
CREATE FUNCTION h(integer) RETURNS integer LANGUAGE sql AS 'SELECT 1';
`),
    })
    expect(diagnostics).toHaveLength(8)
    expect(diagnostics).toEqual(
      expect.arrayContaining(
        [
          '"nope": @notnull of view public.a: there is no column nope in the result, which has n',
          '"@check n +": @check of view public.b: the condition is not complete',
          '"m": @check of view public.c: column "m" does not exist; it may name n',
          '"@check a > 0": @check of function public.d(a integer): it says nothing of the result, which is VALUE',
          '"IN": @check of function public.e(): cannot use subquery in check constraint',
          '"VALUE": @check of function public.f(): argument of CHECK must be type boolean, not type integer',
          '"@notnull": @notnull of function public.g(): the function returns record, and no condition can be written over that',
          '"$2": @check of function public.h(integer): there is no argument $2',
        ].map((item) => expect.stringContaining(`error migrations/1.sql ${item}`)),
      ),
    )
  })

  it('refuses what a body proves false, and is silent on what it proves', async () => {
    const place = (note: string, name: string) => `-- @check ${note}
CREATE FUNCTION ${name}(id bigint, OUT status text, OUT error text) LANGUAGE plpgsql AS $$
BEGIN
  IF id = 1 THEN status := 'failed'; error := 'no'; RETURN; END IF;
  status := 'ok';
END $$;`
    const { diagnostics } = await buildNotes({
      ...ping,
      ...migrations(`
${place("status IN ('ok', 'failed')", 'proved')}
${place("status = 'ok' OR error IS NULL", 'placed')}
-- @notnull
CREATE FUNCTION nothing() RETURNS integer LANGUAGE sql AS 'SELECT NULL::integer';
-- @notnull n
CREATE VIEW vacant AS SELECT NULL::integer AS n;
-- @notnull
CREATE FUNCTION one() RETURNS integer LANGUAGE sql AS 'SELECT 1';
`),
    })
    expect(faults(diagnostics)).toEqual([
      'error migrations/1.sql "@notnull": @notnull of function public.nothing() is false: it returns a row where its value is NULL',
      `error migrations/1.sql "@check status = 'ok' OR error IS NULL": @check status = 'ok' OR error IS NULL of function public.placed(id bigint, OUT status text, OUT error text) is false: it returns a row where status is 'failed' and error is 'no', in a call where id is not NULL`,
      'error migrations/1.sql "@notnull n": @notnull n of view public.vacant is false: it returns a row where n is NULL',
    ])
  })

  it('leaves out the check of a body that says it is unchecked', async () => {
    const inserts = `AS $$ BEGIN INSERT INTO scratch VALUES (1); END $$`
    const { diagnostics } = await buildNotes({
      ...ping,
      ...migrations(`
-- @unchecked the application makes the table
CREATE FUNCTION fill() RETURNS void LANGUAGE plpgsql ${inserts};
CREATE FUNCTION checked() RETURNS void LANGUAGE plpgsql ${inserts};
`),
    })
    expect(diagnostics).toEqual([
      'error migrations/1.sql "scratch": relation "scratch" does not exist',
    ])
  })
})
