import { describe, expect, it } from 'vitest'
import { buildNotes } from '../../support/note-project.js'

const CONFIG = `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
stubs: { schema: [stubs/*.sql] }
jsonSchemas: [schemas/*.json]
sql: { paths: [queries/*.sql] }
`
const build = (migration: string, stub: string, queries = '-- name: Ping :one\nSELECT 1 AS one;') =>
  buildNotes({
    'pgsid.yaml': CONFIG,
    'schemas/Payload.json': '{}',
    'migrations/1.sql': migration,
    'stubs/1.sql': stub,
    'queries/q.sql': queries,
  })
const unread = (value: string) =>
  `LANGUAGE plpgsql AS $$ DECLARE r integer; BEGIN EXECUTE '${value}' INTO r; RETURN r; END $$`

describe('a declaration of what the migrations make, with notes', () => {
  it('gives its notes to the object as the migrations leave it, and nothing else', async () => {
    const built = await build(
      `CREATE TABLE t (id integer PRIMARY KEY, n integer, extra text, document jsonb);
CREATE FUNCTION f(a integer) RETURNS integer ${unread('SELECT 1')};
CREATE FUNCTION f(a text) RETURNS integer ${unread('SELECT 1')};
CREATE VIEW report AS SELECT id, n, n AS other FROM t;
CREATE MATERIALIZED VIEW snap AS SELECT id, n FROM t;
CREATE VIEW above AS SELECT n FROM report;
CREATE DOMAIN matrix AS integer[];`,
      `-- @notnull
CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT NULL::integer';
-- @notnull n
CREATE VIEW report AS SELECT;
-- @notnull n
CREATE MATERIALIZED VIEW snap AS SELECT;
CREATE TABLE t (
  document jsonb -- @json Payload
);
-- @check array_ndims(VALUE) = 2
CREATE DOMAIN matrix AS integer[];`,
      `-- name: Functions :one
SELECT f(1) AS noted, f('1'::text) AS plain;
-- name: Report :many
SELECT id, n, other FROM report;
-- name: Snap :many
SELECT id, n FROM snap;
-- name: Above :many
SELECT n FROM above;
-- name: Table :many
SELECT id, n, extra FROM t;`,
    )
    expect(built.diagnostics.filter((item) => item.startsWith('error'))).toEqual([])
    expect(built.notNull).toEqual({
      Functions: ['noted'],
      Report: ['id', 'n'],
      Snap: ['id', 'n'],
      Above: ['n'],
      Table: ['id'],
    })
  })

  it('has to agree with the object, or both places are named', async () => {
    const migration = `CREATE TABLE t (id integer, n numeric(6, 2));

CREATE FUNCTION f(a integer) RETURNS integer ${unread('SELECT 1')};

CREATE VIEW v AS SELECT id, n FROM t;

CREATE DOMAIN matrix AS integer[];`
    const cases: readonly (readonly [stub: string, what: string, line: number, why: string])[] = [
      [
        'CREATE TABLE t (idd integer, -- @check array_ndims(idd) = 2\n x integer);',
        'table "t"',
        1,
        'there is no column "idd" there',
      ],
      [
        'CREATE TABLE t (n numeric -- @json Payload\n);',
        'table "t"',
        1,
        'column "n" is numeric here and numeric(6,2) there',
      ],
      [
        `-- @notnull\nCREATE FUNCTION f(a integer) RETURNS bigint ${unread('SELECT 1')};`,
        'function "f"',
        3,
        'it returns bigint here and integer there',
      ],
      [
        `-- @notnull\nCREATE FUNCTION f(b integer) RETURNS integer ${unread('SELECT 1')};`,
        'function "f"',
        3,
        'argument $1 is named "b" here and "a" there',
      ],
      [
        '-- @notnull id\nCREATE VIEW v AS SELECT 1::bigint AS id;',
        'view "v"',
        5,
        'column "id" is bigint here and integer there',
      ],
      [
        '-- @notnull id\nCREATE MATERIALIZED VIEW v AS SELECT;',
        'materialized view "v"',
        5,
        'it is a materialized view here and a view there',
      ],
      [
        '-- @check array_ndims(VALUE) = 2\nCREATE DOMAIN matrix AS bigint[];',
        'domain "matrix"',
        7,
        'it is of type bigint[] here and integer[] there',
      ],
    ]
    for (const [stub, what, line, why] of cases) {
      const { diagnostics } = await build(migration, stub)
      expect(diagnostics, stub).toEqual([expect.stringMatching(/^error stubs\/1\.sql /u)])
      expect(diagnostics[0]).toContain(
        `${what} is declared here again to give it notes, and is made by the migrations at migrations/1.sql:${line}: the two do not agree, for ${why}`,
      )
    }
  })

  it('warns of a function with other arguments, whose notes are not of the one there', async () => {
    const migration = `CREATE FUNCTION f(a integer) RETURNS integer ${unread('SELECT 1')};`
    const { diagnostics: all, notNull } = await build(
      migration,
      `-- @notnull\nCREATE FUNCTION f(a bigint) RETURNS integer ${unread('SELECT 1')};`,
      '-- name: F :one\nSELECT f(1) AS there, f(1::bigint) AS declared;',
    )
    const diagnostics = all.filter((item) => !item.startsWith('info'))
    expect(diagnostics).toEqual([expect.stringMatching(/^warning stubs\/1\.sql /u)])
    expect(diagnostics[0]).toContain(
      'function "f" with these arguments is another function than the migrations make at migrations/1.sql:1',
    )
    expect(notNull).toEqual({ F: ['declared'] })
  })

  it('is as short as the documentation shows it', async () => {
    const built = await build(
      `CREATE TABLE measurements (id bigint PRIMARY KEY, day date, cells integer[]);
CREATE VIEW report AS SELECT day FROM measurements;
CREATE MATERIALIZED VIEW daily_totals AS SELECT id FROM measurements;
CREATE FUNCTION latest(sensor text, OUT value numeric, OUT unit text, OUT taken_at timestamptz)
  LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'SELECT 1, 2, now()' INTO value, unit, taken_at; END $$;`,
      `-- @notnull day
CREATE VIEW report AS SELECT;

-- @conservative
CREATE MATERIALIZED VIEW daily_totals AS SELECT;

CREATE TABLE measurements (
  cells integer[] -- @check array_ndims(cells) = 2
);

-- @notnull taken_at
CREATE FUNCTION latest(sensor text, OUT value numeric, OUT unit text, OUT taken_at timestamptz)
  LANGUAGE sql AS '';`,
      `-- name: Report :many
SELECT day FROM report;
-- name: Totals :many
SELECT id FROM daily_totals;
-- name: Latest :one
SELECT value, taken_at FROM latest('a');`,
    )
    expect(built.diagnostics.filter((item) => item.startsWith('error'))).toEqual([])
    expect(built.notNull).toEqual({ Report: ['day'], Totals: [], Latest: ['taken_at'] })
  })

  it('is refused for a note about a column the object has not', async () => {
    const { diagnostics } = await build(
      'CREATE VIEW v AS SELECT 1 AS id;',
      '-- @notnull idd\nCREATE VIEW v AS SELECT;',
    )
    expect(diagnostics).toEqual([expect.stringMatching(/^error stubs\/1\.sql .*idd/u)])
  })

  it('adds conditions to those of the migration, and refuses a second note of another kind', async () => {
    const both = await build(
      `-- @check VALUE > 0 OR VALUE IS NULL
CREATE FUNCTION f(a integer) RETURNS integer ${unread('SELECT 1')};
CREATE TABLE t (
  a integer[], -- @check array_ndims(a) IN (1, 2)
  b integer[], -- @check array_ndims(b) = 1
  document jsonb -- @json Payload
);`,
      `-- @notnull
CREATE FUNCTION f(a integer) RETURNS integer ${unread('SELECT 1')};
CREATE TABLE t (
  a integer[], -- @check array_ndims(a) IN (2, 3)
  b integer[], -- @check array_ndims(b) = 2
  document jsonb -- @json Payload
);`,
      '-- name: One :one\nSELECT f(1) AS n;',
    )
    expect(both.diagnostics.filter((item) => item.startsWith('error'))).toEqual([
      'error stubs/1.sql "@json Payload": @json: the object has one already, at migrations/1.sql:6',
      'error stubs/1.sql "@check array_ndims(b) = 2": @check of column public.t.b: the note at migrations/1.sql:5 refuses such arrays',
    ])
  })

  it('leaves the body of the function as the migration wrote it', async () => {
    const { diagnostics } = await build(
      `CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT NULL::integer';`,
      `-- @notnull
CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 1';`,
    )
    expect(diagnostics).toEqual([
      expect.stringMatching(/^error stubs\/1\.sql "@notnull": @notnull of function .* is false/u),
    ])
  })
})

describe('a temporary table of a file of declarations', () => {
  it('is a table to queries, before any other of its name', async () => {
    const built = await buildNotes({
      'pgsid.yaml': CONFIG,
      'schemas/Payload.json': '{}',
      'migrations/1.sql': 'CREATE TABLE t (id integer PRIMARY KEY);',
      'stubs/1.sql': `CREATE TEMPORARY TABLE batch (
  number integer NOT NULL, word text, kind text NOT NULL CHECK (kind IN ('a', 'b')),
  document jsonb -- @json Payload
);
CREATE TEMPORARY VIEW numbers AS SELECT number FROM batch;`,
      'queries/q.sql': `-- name: Batch :many
SELECT number, word, kind, document FROM batch JOIN t ON t.id = number;
-- name: Named :many
SELECT * FROM pg_temp.batch;
-- name: Fill :one
INSERT INTO batch (number, word, kind) VALUES (@number, 'x', 'a') RETURNING number, word;
-- name: Numbers :many
SELECT number FROM numbers;`,
    })
    expect(built.diagnostics).toEqual([])
    expect(built.notNull).toEqual({
      Batch: ['number', 'kind'],
      Named: ['number', 'kind'],
      Fill: ['number', 'word'],
      Numbers: [],
    })
  })
})
