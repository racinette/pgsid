import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import {
  expectRefusedAsServer,
  publicSystemConstructors,
  publicValueConstructors,
} from './public-value-constructors.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { listedArraysOf } from '../support/typescript-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

// Elements and fields whose public value is the server's text (a JSON value as its container's
// text, exactly as written) go through their type's input inside arrays, records and ranges, as array and record input read
// each element, so malformed text fails with the server's error.
const schema = `CREATE TYPE note_meta AS (doc tsvector, cash money, info jsonb);
CREATE TYPE lsn_span AS RANGE (subtype = pg_lsn);
CREATE TABLE notes (
  id integer PRIMARY KEY,
  docs tsvector[] CONSTRAINT short_docs CHECK (length(docs[1]) < 3),
  queries tsquery[] CONSTRAINT small_queries CHECK (numnode(queries[1]) < 4),
  grants aclitem[] CONSTRAINT one_grant CHECK (cardinality(grants) <= 1),
  cashes money[] CONSTRAINT positive_cashes CHECK (cashes[1] > '0'::money),
  infos jsonb[] CONSTRAINT has_a CHECK (infos[1] ? 'a'),
  raws json[] CONSTRAINT object_raws CHECK (json_typeof(raws[1]) = 'object'),
  places tid[] CONSTRAINT not_origin CHECK (places[1] <> '(0,0)'),
  lsns pg_lsn[] CONSTRAINT past_start CHECK (lsns[1] > '0/10'),
  marks xml[] CONSTRAINT document_marks CHECK (marks[1] IS DOCUMENT),
  snaps pg_snapshot[] CONSTRAINT late_snapshots CHECK (pg_snapshot_xmin(snaps[1]) > '1'::xid8),
  meta note_meta CONSTRAINT short_meta CHECK (length((meta).doc) < 3 AND (meta).cash > '0'::money),
  metas note_meta[] CONSTRAINT metas_a CHECK ((metas[1]).info ? 'a'),
  span lsn_span CONSTRAINT early_span CHECK (upper(span) <= '1/0'),
  paths jsonpath[] CONSTRAINT few_paths CHECK (cardinality(paths) < 3)
);
`
const composites = compositesOf({ 'public.note_meta': ['doc', 'cash', 'info'] })
const columns = [
  'docs',
  'queries',
  'grants',
  'cashes',
  'infos',
  'raws',
  'places',
  'lsns',
  'marks',
  'snaps',
  'meta',
  'metas',
  'span',
  'paths',
] as const
const queries = `-- name: InsertNote :exec
INSERT INTO notes (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((column) => `@${column}`).join(', ')});
`
const span = (lower: unknown, upper: unknown, lowerInclusive = true, upperInclusive = false) => ({
  empty: false,
  lower: lower === null ? null : { value: lower, inclusive: lowerInclusive },
  upper: upper === null ? null : { value: upper, inclusive: upperInclusive },
})
// Each case sets one column; the others stay NULL, so only that column's CHECK can decide. JSON
// elements and fields are values of their types.
const cases = (
  made: Awaited<ReturnType<typeof publicValueConstructors>>,
  system: Awaited<ReturnType<typeof publicSystemConstructors>>,
): Partial<Record<(typeof columns)[number], unknown>>[] => {
  const { aclitem, tid, pg_lsn, pg_snapshot, jsonpath } = system
  const { json, jsonb, jsonText, jsonbText, money, tsvector, tsquery, xml } = made
  return [
    { docs: [tsvector('a b'), tsvector('c')] },
    { docs: [tsvector('a b c')] },
    { docs: [tsvector("'a':1 'b':2A"), null] },
    { queries: [tsquery('a & b')] },
    { queries: [tsquery('a & (b | c)')] },
    { grants: [aclitem('postgres=r/postgres')] },
    { grants: [aclitem('postgres=r/postgres'), aclitem('=w/postgres')] },
    { grants: [aclitem('postgres=?/postgres')] },
    { cashes: [money(150n)] },
    { cashes: [money(-100n), money(200n)] },
    { infos: [jsonb({ a: 1 })] },
    { infos: [jsonb({ b: 1 }), jsonb({ a: 1 })] },
    { infos: [jsonb('a')] },
    // A JSON null element is a value, unlike a NULL element, and has no key.
    { infos: [jsonb(null)] },
    { infos: [null, jsonb({ a: 1 })] },
    { infos: [jsonbText(' {"b": 1,\n "a": 2} ')] },
    { raws: [json({ a: [1, 2] })] },
    { raws: [json(3.5)] },
    { raws: [json(null)] },
    { raws: [jsonText('\t{"a": 1, "a": 2}  ')] },
    { places: [tid('(1,2)')] },
    { places: [tid('(0,0)')] },
    { lsns: [pg_lsn('16/B374D848')] },
    { lsns: [pg_lsn('0/10')] },
    { marks: [xml('<a>1</a>')] },
    { marks: [xml('text <b/>')] },
    { snaps: [pg_snapshot('5:9:6,7')] },
    { snaps: [pg_snapshot('1:1:')] },
    { meta: { doc: tsvector('a b'), cash: money(100n) } },
    { meta: { doc: tsvector('a b c'), cash: money(100n) } },
    { meta: { doc: tsvector('a'), cash: money(-100n) } },
    { metas: [{ info: jsonb({ a: 1 }) }] },
    { metas: [{ info: jsonb({ b: 1 }) }] },
    { metas: [{ info: jsonbText(' { "a" : null } ') }] },
    { meta: { doc: tsvector('a'), cash: money(100n), info: jsonbText('[1,  2]') } },
    { metas: [{ cash: money(100n) }] },
    { span: span(pg_lsn('0/10'), pg_lsn('0/20')) },
    { span: span(pg_lsn('0/10'), pg_lsn('2/0')) },
    { span: span(pg_lsn('0/20'), pg_lsn('0/10')) },
    { paths: [jsonpath('$')] },
    { paths: [jsonpath('$'), jsonpath('$'), jsonpath('$')] },
    { paths: [jsonpath('strict $.a ? (@ like_regex "^b" flag "i")'), null] },
  ]
}

let root: string
let made: Awaited<ReturnType<typeof publicValueConstructors>>
let system: Awaited<ReturnType<typeof publicSystemConstructors>>
let db: PGlite
let insertNote: (db: unknown, params: unknown) => Promise<unknown>
let support: {
  fromPglite(db: PGlite): {
    queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
  }
}
let checks: {
  evaluatePublicNotesChecks(row: object): { constraint: string; result: unknown }[]
}

beforeAll(async () => {
  made = await publicValueConstructors()
  system = await publicSystemConstructors()
  root = await mkdtemp(join(tmpdir(), 'pgsid-container-text-checks-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/notes.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({
    baseDirectory: root,
    settings: { moneyLocale: 'C' },
  })
  // The insert sends money, whose text depends on the session's monetary locale.
  expect(built.state.diagnostics).toEqual([
    expect.objectContaining({
      diagnostic: expect.objectContaining({ code: 'money-locale', severity: 'info' }),
    }),
  ])
  ;({ insertNote } = (await import(join(root, 'generated/runtime/notes/InsertNote.ts'))) as {
    insertNote: typeof insertNote
  })
  support = (await import(typescriptRuntimeModule('queryable'))) as typeof support
  checks = evaluating(
    await import(join(root, 'generated/schema/public/checks.ts')),
  ) as typeof checks
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

const described = (error: { code?: string; constraint?: string }) =>
  error.code === '23514' ? `23514 ${error.constraint}` : String(error.code)
// PGlite throws a server error, while a generated query returns it as a failed result.
const outcome = (work: () => Promise<unknown>): Promise<string> =>
  work().then((result) => {
    const failed = result as { ok?: boolean; error?: { code?: string; constraint?: string } }
    return failed.ok === false ? described(failed.error!) : 'accepted'
  }, described)

describe('CHECKs on text-valued elements in public containers', () => {
  it('decides each CHECK locally exactly as PostgreSQL does', async () => {
    const text = support.fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let decided = 0
    for (const [index, change] of cases(made, system).entries()) {
      const params = {
        id: index + 1,
        ...empty,
        ...(listedArraysOf(change, [], composites) as object),
      }
      let calls = 0
      const counted = {
        queryText: (sql: string, values: readonly (string | null)[]) => {
          calls++
          return text.queryText(sql, values)
        },
      }
      await db.exec('BEGIN')
      const local = await outcome(() => insertNote(counted, params))
      await db.exec('ROLLBACK')
      await db.exec('BEGIN')
      const server = await outcome(() => insertNote(text, params))
      await db.exec('ROLLBACK')
      const shown = JSON.stringify(change)
      expect({ shown, local }).toEqual({ shown, local: server })
      if (calls === 0) decided++
      else expect({ shown, calls }).toEqual({ shown, calls: 1 })
    }
    // CHECK violations are decided before the server; ACL
    // input reads roles.
    expect(decided).toBeGreaterThanOrEqual(16)
  })

  it('refuses a text that is no value of a type where its value is made', async () => {
    await expectRefusedAsServer(db, 'tid', system.tid, ['(1,'])
    await expectRefusedAsServer(db, 'pg_lsn', system.pg_lsn, ['x/1'])
    await expectRefusedAsServer(db, 'pg_snapshot', system.pg_snapshot, ['9:5:'])
    await expectRefusedAsServer(db, 'jsonpath', system.jsonpath, ['', '$.a ? (@ like_regex "(")'])
    await expectRefusedAsServer(db, 'jsonb', made.jsonbText, ['{"a": '])
    await expectRefusedAsServer(db, 'json', made.jsonText, ['{"a" 1}'])
  })

  it('sends JSON elements and fields only as values of its type', async () => {
    const text = support.fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let calls = 0
    const counted = {
      queryText: (sql: string, values: readonly (string | null)[]) => {
        calls++
        return text.queryText(sql, values)
      },
    }
    for (const change of [
      { infos: [{ a: 1 }] },
      { infos: [made.jsonb({ a: 1 }), 'a'] },
      { raws: [[1, 2]] },
      { raws: [{ text: '{}' }] },
      { meta: { doc: made.tsvector('a'), cash: made.money(100n), info: { a: 1 } } },
      { metas: [{ info: '{"a": 1}' }] },
    ])
      await expect(
        insertNote(counted, {
          id: 1,
          ...empty,
          ...(listedArraysOf(change, [], composites) as object),
        }),
        JSON.stringify(change),
      ).rejects.toThrow(TypeError)
    expect(calls).toBe(0)
  })

  it('takes only public element text in the schema-level CHECK API', () => {
    const result = (row: object, constraint: string) =>
      checks
        .evaluatePublicNotesChecks(listedArraysOf(row, [], composites) as object)
        .find((check) => check.constraint === constraint)!.result
    expect(result({ docs: [made.tsvector('a b c')] }, 'short_docs')).toEqual({
      ok: true,
      value: false,
    })
    expect(result({ metas: [{ info: made.jsonb({ a: 1 }) }] }, 'metas_a')).toEqual({
      ok: true,
      value: true,
    })
    expect(result({ infos: [made.jsonb(null)] }, 'has_a')).toEqual({ ok: true, value: false })
    expect(result({ infos: [made.jsonbText(' {"a": 1} ')] }, 'has_a')).toEqual({
      ok: true,
      value: true,
    })
    expect(result({ raws: [made.jsonText(' [ ] ')] }, 'object_raws')).toEqual({
      ok: true,
      value: false,
    })
    expect(result({ paths: [system.jsonpath('$')] }, 'few_paths')).toEqual({
      ok: true,
      value: true,
    })
    for (const [row, constraint] of [
      [{ docs: [1] }, 'short_docs'],
      [{ docs: ['a b c'] }, 'short_docs'],
      [{ marks: ['<a>1</a>'] }, 'document_marks'],
      [{ docs: [{ kind: 'Value', value: { lexemes: [] } }] }, 'short_docs'],
      [{ cashes: [150n] }, 'positive_cashes'],
      [{ paths: ['$'] }, 'few_paths'],
      [{ grants: ['=r'] }, 'one_grant'],
      [{ cashes: ['1.50'] }, 'positive_cashes'],
      [{ infos: [{ a: 1n }] }, 'has_a'],
      // A JSON element or field is a value of its type, so a plain value or a look-alike is malformed.
      [{ infos: [{ a: 1 }] }, 'has_a'],
      [{ raws: [{ text: '{}' }] }, 'object_raws'],
      [{ metas: [{ info: { a: 1 } }] }, 'metas_a'],
      [{ meta: { doc: ['a'] } }, 'short_meta'],
      [{ meta: { doc: 'a' } }, 'short_meta'],
    ] as const)
      expect(
        () => result(row, constraint),
        JSON.stringify(row, (_, v: unknown) => String(v)),
      ).toThrow(TypeError)
  })
})
