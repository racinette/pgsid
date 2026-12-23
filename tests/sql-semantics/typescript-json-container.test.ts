import { publicValueConstructors, type PublicJson } from './public-value-constructors.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'

// JSON values hold the server's text: exact, parsed on demand, a JSON null document
// apart from SQL NULL, and a column's JSON Schema checked when the value is read.
const schema = `CREATE TABLE events (
  id integer PRIMARY KEY,
  payload jsonb,
  raw json CHECK (raw IS NULL OR length(raw::text) < 20)
);
`
const queries = `-- name: AddEvent :exec
INSERT INTO events (id, payload, raw) VALUES (@id, @payload, @raw);
-- name: GetEvent :one
SELECT payload, raw FROM events WHERE id = @id;
`
const usage = `import type { GetEventRow } from './generated/types/events/GetEvent.js'
import type { AddEventParams } from './generated/types/events/AddEvent.js'
import * as pg from '@pgsid/runtime/pg'
import { settings as known } from '@pgsid/runtime'
declare function expectType<T>(value: T): void
declare const row: GetEventRow
const id = pg.must(pg.int4(1))
const utf8 = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
expectType<pg.Jsonb<{ name: string }> | null>(row.payload)
expectType<pg.Json<pg.JsonValue> | null>(row.raw)
if (row.payload) {
  const read = row.payload.value()
  if (read.ok) expectType<string>(read.value.name)
  else expectType<Error>(read.error)
}
const params: AddEventParams = { id, payload: pg.must(pg.jsonb(utf8, { name: 'a' })), raw: pg.must(pg.parseJson(utf8, ' [1, 2] ')) }
void params
// @ts-expect-error A JSON value is one of its type, so a plain value is not a parameter.
const plain: AddEventParams = { id, payload: { name: 'a' }, raw: null }
void plain
`

let root: string
let db: PGlite
type Outcome<T> =
  { ok: true; value: T } | { ok: false; error: { kind: string; code?: string; message: string } }
let addEvent: (db: unknown, params: unknown) => Promise<Outcome<undefined>>
let getEvent: (
  db: unknown,
  params: unknown,
) => Promise<Outcome<Record<string, unknown> | undefined>>
let support: {
  fromPglite(db: PGlite): {
    queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
  }
}
let made: Awaited<ReturnType<typeof publicValueConstructors>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-json-container-'))
  await mkdir(join(root, 'queries'))
  await mkdir(join(root, 'schemas'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/events.sql'), queries)
  await writeFile(
    join(root, 'schemas/payload.json'),
    JSON.stringify({
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
      additionalProperties: false,
    }),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Payload: { file: schemas/payload.json }
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      mappings:
        column:
          public.events.payload: { jsonSchema: Payload }
      jsonSchemas: { runtime: generated/jsonschemas }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  ;({ addEvent } = (await import(join(root, 'generated/runtime/events/AddEvent.ts'))) as {
    addEvent: typeof addEvent
  })
  ;({ getEvent } = (await import(join(root, 'generated/runtime/events/GetEvent.ts'))) as {
    getEvent: typeof getEvent
  })
  support = (await import(typescriptRuntimeModule('queryable'))) as typeof support
  made = await publicValueConstructors()
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// Reads a row these suites wrote themselves, so a failed read is a defect of the suite.
const fetched = async (outcome: Promise<Outcome<Record<string, unknown> | undefined>>) => {
  const result = await outcome
  if (!result.ok) throw new Error(result.error.message, { cause: result.error })
  return result.value!
}

describe('TypeScript JSON values', () => {
  it('types JSON columns as values of their schema types', async () => {
    await writeFile(join(root, 'usage.ts'), usage)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it('keeps the server text exactly and parses on demand', async () => {
    const text = support.fromPglite(db)
    await db.exec('BEGIN')
    try {
      // json keeps the text as written: whitespace and a repeated key.
      expect(
        await addEvent(text, {
          id: 1,
          payload: made.jsonb({ name: 'a' }),
          raw: made.jsonText('{"x":1, "x":2}'),
        }),
      ).toEqual({ ok: true, value: undefined })
      const row = await fetched(getEvent(text, { id: 1 }))
      const payload = row['payload'] as PublicJson
      const raw = row['raw'] as PublicJson
      expect(String(payload)).toBe('{"name": "a"}')
      expect(payload.value()).toEqual({ ok: true, value: { name: 'a' } })
      expect(String(raw)).toBe('{"x":1, "x":2}')
      expect(raw.value()).toEqual({ ok: true, value: { x: 2 } })
      // A JSON null document is a value whose document is null; SQL NULL is null.
      expect(await addEvent(text, { id: 2, payload: null, raw: made.json(null) })).toEqual({
        ok: true,
        value: undefined,
      })
      const nulls = await fetched(getEvent(text, { id: 2 }))
      expect(nulls['payload']).toBeNull()
      expect(String(nulls['raw'])).toBe('null')
      expect((nulls['raw'] as PublicJson).value()).toEqual({ ok: true, value: null })
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('checks a JSON Schema when the value is read, and before a parameter is sent', async () => {
    const text = support.fromPglite(db)
    await db.exec('BEGIN')
    try {
      await db.exec(`INSERT INTO events (id, payload) VALUES (3, '{"name": 1}')`)
      // Reading the row succeeds; its payload fails when its value is asked for.
      const row = await fetched(getEvent(text, { id: 3 }))
      const payload = row['payload'] as PublicJson
      expect(String(payload)).toBe('{"name": 1}')
      expect(payload.value()).toMatchObject({
        ok: false,
        error: { kind: 'validation', message: expect.stringMatching(/payload/) },
      })
    } finally {
      await db.exec('ROLLBACK')
    }
    let calls = 0
    const counted = {
      queryText: (sql: string, values: readonly (string | null)[]) => {
        calls++
        return text.queryText(sql, values)
      },
    }
    expect(
      await addEvent(counted, { id: 4, payload: made.jsonb({ name: 1 }), raw: null }),
    ).toMatchObject({
      ok: false,
      error: { kind: 'validation', message: expect.stringMatching(/payload/) },
    })
    await expect(addEvent(counted, { id: 4, payload: { name: 'a' }, raw: null })).rejects.toThrow(
      TypeError,
    )
    expect(calls).toBe(0)
  })

  it('checks CHECKs on the exact text the query sends', async () => {
    const text = support.fromPglite(db)
    // Serialized, the value is short; written with spaces, its text is not.
    const value = [1, 2, 3]
    const spaced = made.jsonText(`[ ${value.join(' ,  ')} ]           `)
    let calls = 0
    const counted = {
      queryText: (sql: string, values: readonly (string | null)[]) => {
        calls++
        return text.queryText(sql, values)
      },
    }
    await db.exec('BEGIN')
    try {
      expect(await addEvent(counted, { id: 5, payload: null, raw: made.json(value) })).toEqual({
        ok: true,
        value: undefined,
      })
      expect(calls).toBe(1)
      expect(await addEvent(counted, { id: 6, payload: null, raw: spaced })).toMatchObject({
        ok: false,
        error: { kind: 'sql', code: '23514' },
      })
      expect(calls).toBe(1)
      await expect(
        db.query(`INSERT INTO events (id, raw) VALUES (7, $1)`, [String(spaced)]),
      ).rejects.toThrow(/check constraint/)
    } finally {
      await db.exec('ROLLBACK')
    }
  })
})
