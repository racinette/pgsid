import { PGlite } from '@electric-sql/pglite'
import { plpgsql_check } from '@electric-sql/pglite-plpgsql-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { SchemaBuilder } from '../../../src/schema-builder.js'

const SCHEMA = 'CREATE TABLE src (id int NOT NULL, val text);'
const fn = (name: string, body: string, rest = '() RETURNS bigint') =>
  `CREATE FUNCTION ${name}${rest} LANGUAGE plpgsql AS $body$ ${body} $body$;`
const missing = (name: string) => `error: relation "${name}" does not exist`

type Entry = readonly [what: string, sql: string, diagnostics: readonly string[]]

const CASES: readonly Entry[] = [
  [
    'a column list, dropped on commit',
    fn(
      'f',
      'BEGIN CREATE TEMP TABLE batch (i int) ON COMMIT DROP; RETURN (SELECT count(i) FROM batch); END',
    ),
    [],
  ],
  [
    'IF NOT EXISTS',
    fn(
      'f',
      'BEGIN CREATE TEMPORARY TABLE IF NOT EXISTS batch (i int); RETURN (SELECT count(i) FROM batch); END',
    ),
    [],
  ],
  [
    'AS SELECT',
    fn(
      'f',
      'BEGIN CREATE TEMP TABLE batch AS SELECT id, val FROM src; RETURN (SELECT count(val) FROM batch); END',
    ),
    [],
  ],
  [
    'AS SELECT of an argument and a variable',
    fn(
      'f',
      'DECLARE v text := $$x$$; BEGIN CREATE TEMP TABLE batch AS SELECT id, v AS w FROM src WHERE id = p; RETURN (SELECT count(w) FROM batch); END',
      '(p int) RETURNS bigint',
    ),
    [],
  ],
  [
    'a column added later',
    fn(
      'f',
      'BEGIN CREATE TEMP TABLE batch (i int); ALTER TABLE batch ADD COLUMN j int; RETURN (SELECT count(j) FROM batch); END',
    ),
    [],
  ],
  [
    'a table over a temporary table',
    fn(
      'f',
      'BEGIN CREATE TEMP TABLE one (i int); CREATE TEMP TABLE two AS SELECT i FROM one; RETURN (SELECT count(i) FROM two); END',
    ),
    [],
  ],
  [
    'a view and a sequence',
    fn(
      'f',
      "BEGIN CREATE TEMP VIEW few AS SELECT id FROM src; CREATE TEMP SEQUENCE steps; RETURN (SELECT count(id) + nextval('steps') FROM few); END",
    ),
    [],
  ],
  [
    'made by EXECUTE of a literal',
    fn(
      'f',
      "BEGIN EXECUTE 'CREATE TEMP TABLE batch (i int)'; RETURN (SELECT count(i) FROM batch); END",
    ),
    [],
  ],
  [
    'inside a branch',
    fn(
      'f',
      'BEGIN IF true THEN CREATE TEMP TABLE batch (i int); END IF; RETURN (SELECT count(i) FROM batch); END',
    ),
    [],
  ],
  [
    'a column the table does not have',
    fn('f', 'BEGIN CREATE TEMP TABLE batch (i int); RETURN (SELECT count(nope) FROM batch); END'),
    ['error: column "nope" does not exist'],
  ],
  [
    'another relation that is missing',
    fn(
      'f',
      'BEGIN CREATE TEMP TABLE batch (i int); RETURN (SELECT count(*) FROM batch, bacth); END',
    ),
    [missing('bacth')],
  ],
  [
    'only named in a comment or a string',
    fn(
      'f',
      "BEGIN /* CREATE TEMP TABLE batch (i int); */ RAISE NOTICE 'CREATE TEMP TABLE batch (i int);'; RETURN (SELECT count(*) FROM batch); END",
    ),
    [missing('batch')],
  ],
  [
    'made with a text put together',
    fn(
      'f',
      "BEGIN EXECUTE 'CREATE TEMP TABLE ' || 'batch' || ' (i int)'; RETURN (SELECT count(*) FROM batch); END",
    ),
    [missing('batch')],
  ],
  [
    'of another function that is not called',
    fn('makes', 'BEGIN CREATE TEMP TABLE batch (i int); RETURN 1; END') +
      fn('f', 'BEGIN RETURN (SELECT count(*) FROM batch); END'),
    [missing('batch')],
  ],
  [
    'of a function called, and of one that calls',
    fn('makes', 'BEGIN CREATE TEMP TABLE batch (i int); RETURN 1; END') +
      fn('middle', 'BEGIN PERFORM makes(); RETURN 1; END') +
      fn('f', 'BEGIN PERFORM middle(); RETURN (SELECT count(i) FROM batch); END'),
    [],
  ],
  [
    'read by a function that is called',
    fn('reads', 'BEGIN RETURN (SELECT count(*) FROM batch); END') +
      fn('f', 'BEGIN CREATE TEMP TABLE batch (i int); RETURN reads(); END'),
    [missing('batch')],
  ],
  [
    'functions that call each other',
    fn(
      'one',
      'BEGIN CREATE TEMP TABLE batch (i int); IF false THEN RETURN two(); END IF; RETURN 1; END',
    ) + fn('two', 'BEGIN PERFORM one(); RETURN (SELECT count(i) FROM batch); END'),
    [],
  ],
  [
    'the same name with other columns in two functions',
    fn('f', 'BEGIN CREATE TEMP TABLE batch (i int); RETURN (SELECT count(i) FROM batch); END') +
      fn('g', 'BEGIN CREATE TEMP TABLE batch (j int); RETURN (SELECT count(j) FROM batch); END'),
    [],
  ],
  [
    'a DO block',
    'DO $body$ BEGIN CREATE TEMP TABLE batch (i int) ON COMMIT DROP; PERFORM count(i) FROM batch; END $body$;',
    [],
  ],
]

describe('temporary relations a body creates', () => {
  let results: readonly (readonly string[])[]
  let left: readonly string[]

  beforeAll(async () => {
    const found: string[][] = []
    const relations: string[] = []
    for (const [, sql] of CASES) {
      const pg = await PGlite.create({ extensions: { plpgsql_check } })
      await pg.exec('CREATE EXTENSION plpgsql_check;')
      const builder = new SchemaBuilder()
      await builder.snapshotBeforeMigrations(pg)
      const applied = await builder.applyMigration(pg, Buffer.from(SCHEMA + sql), 0)
      const diagnostics = applied.success ? await builder.validate(pg) : applied.diagnostics
      found.push(diagnostics.map(({ severity, message }) => `${severity}: ${message}`))
      const { rows } = await pg.query<{ relname: string }>(
        `SELECT relname FROM pg_class WHERE relpersistence = 't'`,
      )
      relations.push(...rows.map(({ relname }) => relname))
      await pg.close()
    }
    results = found
    left = relations
  }, 300_000)

  it.each(CASES.map((entry, index) => [entry[0], index] as const))('%s', (_what, index) => {
    expect(results[index]).toEqual(CASES[index]![2])
  })

  it('are gone after the check', () => {
    expect(left).toEqual([])
  })
})
