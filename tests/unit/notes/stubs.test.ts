import { describe, expect, it } from 'vitest'
import { buildNotes } from '../../support/note-project.js'

const config = (stubs: string) => `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
stubs: ${stubs}
sql: { paths: [queries/*.sql] }
`
const declared = {
  'pgsid.yaml': config('{ schema: [stubs/*.sql] }'),
  'queries/q.sql': '-- name: Ping :one\nSELECT 1 AS one;',
}

describe('notes in the stub of an extension', () => {
  const vector = (above: string) => `${above}
CREATE FUNCTION distance(a text, b text) RETURNS float8
  LANGUAGE sql IMMUTABLE STRICT AS 'SELECT NULL::float8';`

  it('say what the stub’s own bodies do not', async () => {
    const built = await buildNotes({
      'pgsid.yaml': config('{ extensions: { vector: stubs/vector.sql } }'),
      'stubs/vector.sql': vector('-- @notnull'),
      'migrations/1.sql': 'CREATE EXTENSION vector;\nCREATE TABLE t (a text NOT NULL, b text);',
      'queries/q.sql':
        '-- name: Near :many\nSELECT distance(a, a) AS own, distance(a, b) AS other FROM t;',
    })
    expect(built.diagnostics.filter((item) => item.startsWith('error'))).toEqual([])
    expect(built.notNull).toEqual({ Near: ['own'] })
  })

  it('are refused at their place in it', async () => {
    const { diagnostics } = await buildNotes({
      'pgsid.yaml': config('{ extensions: { vector: stubs/vector.sql } }'),
      'stubs/vector.sql': vector('-- @notnull nope'),
      'migrations/1.sql': 'CREATE EXTENSION vector;',
      'queries/q.sql': declared['queries/q.sql'],
    })
    expect(diagnostics).toEqual([
      expect.stringContaining(
        'error stubs/vector.sql "nope": @notnull of function public.distance',
      ),
    ])
  })
})

describe('files that declare what the migrations do not make', () => {
  it('are applied after the migrations and known to queries and bodies', async () => {
    const built = await buildNotes({
      ...declared,
      'migrations/1.sql': `CREATE TABLE t (id integer NOT NULL);
CREATE FUNCTION drain() RETURNS integer LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM batch WHERE number > 0;
  RETURN 1;
END $$;`,
      'stubs/1.sql': `CREATE TYPE pair AS (a integer, b integer);
-- @check VALUE IS NOT NULL OR of IS NULL
CREATE FUNCTION by_hand(of integer) RETURNS integer LANGUAGE sql AS 'SELECT NULL::integer';`,
      'stubs/2.sql': `CREATE TEMPORARY TABLE batch (number integer);
CREATE VIEW seen AS SELECT id FROM t;
CREATE TABLE audit (id bigint PRIMARY KEY);
ALTER TABLE audit ADD COLUMN note text NOT NULL;`,
      'queries/q.sql': `-- name: Audit :many
SELECT id, note FROM audit;
-- name: Seen :many
SELECT id FROM seen;
-- name: ByHand :one
SELECT by_hand(1) AS given, by_hand(NULL) AS none;`,
    })
    expect(built.diagnostics.filter((item) => item.startsWith('error'))).toEqual([])
    expect(built.notNull).toEqual({ Audit: ['id', 'note'], Seen: [], ByHand: ['given'] })
  })

  it('leave a wrong column of a declared table an error', async () => {
    const { diagnostics } = await buildNotes({
      ...declared,
      'migrations/1.sql': `CREATE FUNCTION drain() RETURNS void LANGUAGE plpgsql AS $$
BEGIN DELETE FROM batch WHERE numbr > 0; END $$;`,
      'stubs/1.sql': 'CREATE TEMPORARY TABLE batch (number integer);',
    })
    expect(diagnostics).toEqual(['error migrations/1.sql "numbr": column "numbr" does not exist'])
  })

  it('are refused for an object of the migrations, with both places', async () => {
    const migrations = `CREATE TABLE t (id integer);

CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 1';
CREATE TYPE mood AS ENUM ('calm');`
    for (const [statement, of] of [
      ['CREATE TABLE t (id integer);', 'table "t"'],
      ['CREATE TABLE IF NOT EXISTS t (id integer);', 'table "t"'],
      ['CREATE TEMPORARY TABLE t (id integer);', 'table "t"'],
      ["CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 2';", 'function "f"'],
      [
        "CREATE OR REPLACE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 2';",
        'function "f"',
      ],
      ["CREATE TYPE mood AS ENUM ('sad');", 'type "mood"'],
    ] as const) {
      const { diagnostics } = await buildNotes({
        ...declared,
        'migrations/1.sql': migrations,
        'stubs/1.sql': statement,
      })
      const line = of.startsWith('table') ? 1 : of.startsWith('function') ? 3 : 4
      expect(diagnostics, statement).toEqual([
        expect.stringContaining(
          `${of} is declared here and is made by the migrations too, at migrations/1.sql:${line}: a file of stubs.schema declares only what they do not make, or gives notes to what they do`,
        ),
      ])
      expect(diagnostics[0]).toMatch(/^error stubs\/1\.sql /u)
    }
    const altered = await buildNotes({
      ...declared,
      'migrations/1.sql': migrations,
      'stubs/1.sql': 'ALTER TABLE t ADD COLUMN extra text;',
    })
    expect(altered.diagnostics).toEqual([
      expect.stringContaining('changes only what such files declare'),
    ])
  })

  it('hold an overload, and nothing that declares nothing', async () => {
    const overload = await buildNotes({
      ...declared,
      'migrations/1.sql':
        "CREATE FUNCTION f(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 1';",
      'stubs/1.sql': "CREATE FUNCTION f(a text) RETURNS integer LANGUAGE sql AS 'SELECT 1';",
    })
    expect(overload.diagnostics).toEqual([])
    for (const statement of [
      'INSERT INTO t VALUES (1);',
      'DROP TABLE t;',
      'DO $$ BEGIN END $$;',
      'CREATE EXTENSION citext;',
    ]) {
      const { diagnostics } = await buildNotes({
        ...declared,
        'migrations/1.sql': 'CREATE TABLE t (id integer);',
        'stubs/1.sql': statement,
      })
      expect(diagnostics, statement).toHaveLength(1)
      expect(diagnostics[0]).toMatch(/^error stubs\/1\.sql .*A file of stubs\.schema /u)
    }
  })

  it('are named by globs that match a file each', async () => {
    await expect(
      buildNotes({
        ...declared,
        'migrations/1.sql': 'CREATE TABLE t (id integer);',
      }),
    ).rejects.toThrow('stubs/*.sql')
  })
})

describe('the check of bodies', () => {
  it('stands apart from what the migrations drop', async () => {
    const { diagnostics } = await buildNotes({
      'queries/q.sql': declared['queries/q.sql'],
      'migrations/1.sql': `DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM nope; END $$;`,
    })
    expect(diagnostics).toEqual(['error migrations/1.sql "nope": column "nope" does not exist'])
    const dropped = await buildNotes({
      'queries/q.sql': declared['queries/q.sql'],
      'migrations/1.sql': 'DROP EXTENSION plpgsql;',
    })
    expect(dropped.diagnostics).toEqual([])
  })
})
