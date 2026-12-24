import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating, malformedInput } from './check-evaluations.js'
import {
  expectRefusedAsServer,
  publicSystemConstructors,
  publicValueConstructors,
} from './public-value-constructors.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// Types whose public TypeScript value is the server's text (JSON values as their container's text,
// exactly as written), and the numeric identifiers and "char", whose CHECK inputs read the value
// as the server's input function reads the parameter text.
const schema = `CREATE DOMAIN short_doc AS tsvector CHECK (length(VALUE) < 3);
CREATE DOMAIN limited_positions AS int2vector CHECK (VALUE IS NOT NULL);
CREATE TABLE notes (
  id integer PRIMARY KEY,
  body tsvector CONSTRAINT few_lexemes CHECK (length(body) < 3),
  query tsquery CONSTRAINT small_query CHECK (numnode(query) < 4),
  cash money CONSTRAINT positive_cash CHECK (cash > '0'::money),
  place tid CONSTRAINT not_origin CHECK (place <> '(0,0)'),
  lsn pg_lsn CONSTRAINT past_start CHECK (lsn > '0/10'),
  doc jsonb CONSTRAINT has_a CHECK (doc ? 'a'),
  raw json CONSTRAINT object_raw CHECK (json_typeof(raw) = 'object'),
  spaced json CONSTRAINT short_spaced CHECK (length(spaced::text) < 10),
  markup xml CONSTRAINT document_markup CHECK (markup IS DOCUMENT),
  path jsonpath CONSTRAINT not_root CHECK (path::text <> '$'),
  ident oid CONSTRAINT large_oid CHECK (ident > 10),
  tx xid CONSTRAINT not_three CHECK (tx <> '3'::xid),
  tx8 xid8 CONSTRAINT past_five CHECK (tx8 > '5'::xid8),
  flag "char" CONSTRAINT not_a CHECK (flag <> 'a'),
  snap pg_snapshot CONSTRAINT late_snapshot CHECK (pg_snapshot_xmin(snap) > '1'::xid8),
  short short_doc,
  positions int2vector CONSTRAINT two_positions CHECK (cardinality(positions::limited_positions) = 2)
);
`
const columns = [
  'body',
  'query',
  'cash',
  'place',
  'lsn',
  'doc',
  'raw',
  'spaced',
  'markup',
  'path',
  'ident',
  'tx',
  'tx8',
  'flag',
  'snap',
  'short',
  'positions',
] as const
const queries = `-- name: InsertNote :exec
INSERT INTO notes (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((column) => `@${column}`).join(', ')});
`
// Each case sets one column; the others stay NULL, so only that column's CHECK can decide. JSON
// values are made by their constructors, which refuse a text that is no document.
const cases = (
  made: Awaited<ReturnType<typeof publicValueConstructors>>,
  system: Awaited<ReturnType<typeof publicSystemConstructors>>,
): Partial<Record<(typeof columns)[number], unknown>>[] => {
  const { '"char"': char, tid, pg_lsn, pg_snapshot, jsonpath, int2vector } = system
  const { json, jsonb, jsonText, jsonbText, money, tsvector, tsquery, xml } = made
  return [
    { body: tsvector('a b') },
    { body: tsvector('a b c') },
    { body: tsvector("'a':1 'b':2A") },
    { query: tsquery('a & b') },
    { query: tsquery('a & (b | c)') },
    { cash: money(150n) },
    { cash: money(-100n) },
    { place: tid('(0,0)') },
    { place: tid('(1,2)') },
    { lsn: pg_lsn('0/10') },
    { lsn: pg_lsn('16/B374D848') },
    { doc: jsonb({ a: 1 }) },
    { doc: jsonb({ b: [1, 'two', null] }) },
    { doc: jsonb(['a']) },
    { doc: jsonb('a') },
    // A JSON null document is a value, unlike SQL NULL, and has no key.
    { doc: jsonb(null) },
    { doc: jsonbText(' {"b": 1,\n "a": 2} ') },
    { doc: jsonbText('{"a": 1, "a": 2}') },
    { raw: json({ a: 1, a2: { b: true } }) },
    { raw: json([1, 2]) },
    { raw: json(3.5) },
    { raw: json(null) },
    { raw: jsonText('\t{"a": [1, 2]}  ') },
    // The CHECK reads json text as written: the same value is short serialized, long spaced.
    { spaced: json([1, 2, 3]) },
    { spaced: jsonText('[ 1, 2, 3 ]') },
    { spaced: jsonText('"\\u00e9"') },
    { spaced: jsonText('"\\u00e9\\u00e9"') },
    { markup: xml('<a>1</a>') },
    { markup: xml('text <b/>') },
    { path: jsonpath('$') },
    { path: jsonpath('$.a[*] ? (@ > 1)') },
    { ident: 10 },
    { ident: 11 },
    { ident: 4294967295 },
    { tx: 3 },
    { tx: 4 },
    { tx8: 5n },
    { tx8: 18446744073709551615n },
    { flag: char('a') },
    { flag: char('b') },
    { flag: char('\\141') },
    { flag: char('\\142') },
    { flag: char('') },
    { snap: pg_snapshot('1:1:') },
    { snap: pg_snapshot('5:9:6,7') },
    { short: tsvector('a b') },
    { short: tsvector('a b c') },
    { positions: int2vector('1 2') },
    { positions: int2vector('1 2 3') },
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
let generated: { evaluatePublicNotesChecks(row: object): unknown }

beforeAll(async () => {
  made = await publicValueConstructors()
  system = await publicSystemConstructors()
  root = await mkdtemp(join(tmpdir(), 'pgsid-text-checks-'))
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
  // PGlite's session converts text between UTF8 encodings, which text beyond ASCII depends on.
  const built = await buildProject({
    baseDirectory: root,
    settings: { clientEncoding: 'UTF8', serverEncoding: 'UTF8', moneyLocale: 'C' },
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
  generated = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof generated
  checks = evaluating(generated) as unknown as typeof checks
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

describe('CHECKs on public TypeScript text, JSON and identifier values', () => {
  it('decides each CHECK locally exactly as PostgreSQL does', async () => {
    const text = support.fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let decided = 0
    for (const [index, change] of cases(made, system).entries()) {
      const params = { id: index + 1, ...empty, ...change }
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
      // A JSON value shows as its document.
      const shown = JSON.stringify(change, (_, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v))
      expect({ shown, local }).toEqual({ shown, local: server })
      if (calls === 0) decided++
      else expect({ shown, calls }).toEqual({ shown, calls: 1 })
    }
    // The CHECK violations above are decided before the server.
    expect(decided).toBeGreaterThanOrEqual(12)
  })

  it('refuses a text that is no value of a type where its value is made', async () => {
    await expectRefusedAsServer(db, 'tid', system.tid, ['(1,'])
    await expectRefusedAsServer(db, 'pg_lsn', system.pg_lsn, ['x/1'])
    await expectRefusedAsServer(db, 'int2vector', system.int2vector, ['1 x'])
    await expectRefusedAsServer(db, 'jsonpath', system.jsonpath, ['$.'])
    await expectRefusedAsServer(db, 'pg_snapshot', system.pg_snapshot, ['9:5:'])
    await expectRefusedAsServer(db, 'jsonb', made.jsonbText, ['{"a": '])
    await expectRefusedAsServer(db, 'json', made.jsonText, ['{"a" 1}'])
  })

  it('sends JSON only as values of its type', async () => {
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
      { doc: { a: 1 } },
      { doc: 'a' },
      { raw: [1, 2] },
      { raw: '{"a": 1}' },
      { spaced: 1 },
      { doc: { text: '{"a": 1}' } },
    ])
      await expect(
        insertNote(counted, { id: 1, ...empty, ...change }),
        JSON.stringify(change),
      ).rejects.toThrow(TypeError)
    expect(calls).toBe(0)
  })

  it('takes only public values in the schema-level CHECK API', () => {
    const result = (row: object, constraint: string) =>
      checks.evaluatePublicNotesChecks(row).find((check) => check.constraint === constraint)!.result
    expect(result({ body: made.tsvector('a b c') }, 'few_lexemes')).toEqual({
      ok: true,
      value: false,
    })
    expect(result({ doc: made.jsonb({ a: 1 }) }, 'has_a')).toEqual({ ok: true, value: true })
    expect(result({ doc: made.jsonb(null) }, 'has_a')).toEqual({ ok: true, value: false })
    expect(result({ doc: null }, 'has_a')).toEqual({ ok: true, value: null })
    expect(result({ spaced: made.json([1, 2, 3]) }, 'short_spaced')).toEqual({
      ok: true,
      value: true,
    })
    expect(result({ spaced: made.jsonText('[ 1, 2, 3 ]') }, 'short_spaced')).toEqual({
      ok: true,
      value: false,
    })
    expect(result({ flag: system['"char"']('\\141') }, 'not_a')).toEqual({ ok: true, value: false })
    expect(result({}, 'few_lexemes')).toMatchObject({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    for (const [row, constraint] of [
      [{ body: { kind: 'Value', value: { lexemes: [], nativeBytes: 0 } } }, 'few_lexemes'],
      [{ body: { kind: 'Unknown' } }, 'few_lexemes'],
      [{ body: 'a b c' }, 'few_lexemes'],
      [{ query: made.tsvector('a') }, 'small_query'],
      [{ markup: '<a>1</a>' }, 'document_markup'],
      [{ cash: 150n }, 'positive_cash'],
      [{ cash: '1.50' }, 'positive_cash'],
      [{ ident: 1n }, 'large_oid'],
      [{ tx8: 5 }, 'past_five'],
      [{ flag: 97 }, 'not_a'],
      [{ flag: 'b' }, 'not_a'],
      [{ path: '$.a' }, 'not_root'],
      [{ doc: { a: 1n } }, 'has_a'],
      // A JSON value is a value of its type, so a plain value or a look-alike object is malformed.
      [{ doc: { a: 1 } }, 'has_a'],
      [{ doc: 'a' }, 'has_a'],
      [{ raw: { text: '{}' } }, 'object_raw'],
      [{ spaced: [1, 2, 3] }, 'short_spaced'],
    ] as const)
      expect(
        () => result(row, constraint),
        JSON.stringify(row, (_, v) => String(v)),
      ).toThrow(TypeError)
    // An identifier is sent as its decimal text, which oid input reads wrapping a negative number
    // around and refusing one past its range; a fraction is no number a driver sends as one.
    expect(result({ ident: -1 }, 'large_oid')).toEqual(result({ ident: 4294967295 }, 'large_oid'))
    expect(result({ ident: 4294967296 }, 'large_oid')).toEqual({
      ok: false,
      error: {
        kind: 'sql',
        code: '22003',
        message: 'value "4294967296" is out of range for type oid',
      },
    })
    expect(generated.evaluatePublicNotesChecks({ ident: 1.5 })).toEqual(malformedInput('ident'))
  })
})
