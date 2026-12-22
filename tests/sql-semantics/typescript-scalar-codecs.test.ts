import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import { servePglite } from '../support/pglite-server.js'
import { succeeding } from './query-results.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const schema = `CREATE TABLE shapes (
  id integer PRIMARY KEY, spot point, edge line, piece lseg, frame box, route path, area polygon,
  ring circle, spots point[], document jsonb, price money, mask bit varying, host inet, net cidr,
  mac macaddr, ident uuid, markup xml, words tsvector, search tsquery
);
`
const columns =
  'id, spot, edge, piece, frame, route, area, ring, spots, document, price, mask, host, net, mac, ident, markup, words, search'
const queries = `-- name: InsertShape :exec
INSERT INTO shapes (${columns}) VALUES (@id, @spot, @edge, @piece, @frame, @route, @area, @ring, @spots, @document, @price, @mask, @host, @net, @mac, @ident, @markup, @words, @search);
-- name: GetShape :one
SELECT ${columns} FROM shapes WHERE id = @id;
`

const point = (x: number, y: number) => ({ x, y })
type Json = { text: string; value(): unknown }
let json: (value: unknown) => Json
let jsonText: (text: string) => Json
let uuid: { must(text: string): object }
// Coordinates include values a decimal rendering could lose: signed zero, the smallest subnormal,
// NaN and infinities. Text types read back as the server's canonical text; a JSON value is a
// container of it, built once the generated support module is loaded, and a uuid the value its
// type object makes.
const rows = () =>
  [
    {
      id: 1,
      spot: point(0.1, -0),
      edge: { a: 1, b: -1, c: 5e-324 },
      piece: { start: point(1, 2), end: point(Number.NaN, 4) },
      frame: { high: point(3, 4), low: point(1, 2) },
      route: { closed: false, points: [point(0, 0), point(1, 1), point(2.5, -1e300)] },
      area: { points: [point(0, 0), point(0, 1), point(1, 0)] },
      ring: { center: point(Number.POSITIVE_INFINITY, 1), radius: 2 },
      spots: [point(1, 2), null],
      document: json({ nested: [1, 'two', null, { deep: true }], text: 'quote " backslash \\' }),
      price: '$1,234.56',
      mask: '0101',
      host: '192.168.0.1/24',
      net: '10.0.0.0/8',
      mac: '08:00:2b:01:02:03',
      ident: uuid.must('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'),
      markup: '<a href="x">text</a>',
      words: "'cat':1 'sat':2",
      search: "'cat' & 'sat'",
    },
    {
      id: 2,
      spot: null,
      edge: null,
      piece: null,
      frame: null,
      route: { closed: true, points: [point(1, 1)] },
      area: null,
      ring: null,
      spots: [],
      document: json('a JSON string'),
      price: '-$0.01',
      mask: '',
      host: '::1',
      net: null,
      mac: null,
      ident: null,
      markup: null,
      words: '',
      search: null,
    },
  ].flatMap((row) =>
    row.id === 2
      ? [
          row,
          // jsonb stores its own text: keys sorted, spacing its own, the last of a repeated key.
          { ...row, id: 3, document: jsonText(' {"b":1, "a" : [1,2], "b":"x"} ') },
          // A JSON null document is a container whose value is null, apart from SQL NULL.
          { ...row, id: 4, document: json(null) },
          { ...row, id: 5, document: null },
        ]
      : [row],
  )

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
let client: pg.Client
let runtime: Record<string, (...args: unknown[]) => Promise<unknown>>
let helpers: {
  fromPg(client: unknown): unknown
  fromPglite(db: unknown): unknown
  json: typeof json
  jsonText: typeof jsonText
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-scalar-codecs-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/shapes.sql'), queries)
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
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const exported = {}
  for (const name of ['InsertShape', 'GetShape'])
    Object.assign(exported, await import(join(root, `generated/runtime/shapes/${name}.ts`)))
  runtime = succeeding(exported)
  helpers = (await import(typescriptRuntimeModule('queryable'))) as typeof helpers
  ;({ json, jsonText } = helpers)
  ;({ uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as { uuid: typeof uuid })
  db = new PGlite()
  await db.exec(schema)
  server = await servePglite(db)
  client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  await client.connect()
}, 300_000)
afterAll(async () => {
  await client?.end()
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

describe('TypeScript scalar codecs', () => {
  it('types JSON as a container of a JSON value and compiles under strict settings', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { getShape } from './generated/runtime/shapes/GetShape.js'
import type { Shapes } from './generated/schema/public/tables.js'
import { json, jsonText, type PgsidJson, type PgsidJsonValue } from '@pgsid/runtime/queryable'
import { pg } from '@pgsid/runtime'
declare const db: Parameters<typeof getShape>[0]
export async function usage() {
  // An integer parameter takes its type's value, which its type object makes.
  const read = await getShape(db, { id: pg.int4.must(1) })
  const row = read.ok ? read.value : undefined
  const document: PgsidJson<PgsidJsonValue> | null | undefined = row?.document
  const text: string | undefined = row?.document?.text
  const parsed = row?.document?.value()
  const value: string | number | boolean | null | undefined | object = parsed?.ok
    ? parsed.value
    : undefined
  const stored: Shapes['select']['document'] = json({ list: [1, 'two', null, { deep: true }] })
  const written: Shapes['select']['document'] = jsonText('{"list": [1]}')
  // @ts-expect-error a JSON value is a container, not a plain value
  const plain: Shapes['select']['document'] = { list: [1, 'two', null, { deep: true }] }
  // @ts-expect-error a function is not a JSON value
  const invalid: Shapes['select']['document'] = () => 0
  const spot: number | undefined = row?.spot?.x
  return [document, text, value, stored, written, plain, invalid, spot]
}
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it.each([
    ['PGlite', () => helpers.fromPglite(db)],
    ['node-postgres', () => helpers.fromPg(client)],
  ] as const)('round-trips geometry, JSON and text types through %s', async (_name, connect) => {
    const queryable = await connected(connect())
    const sent = rows()
    await db.exec('BEGIN')
    try {
      for (const row of sent) await runtime['insertShape']!(queryable, row)
      const texts: (string | null)[] = []
      for (const { document, ...row } of sent) {
        const { document: read, ...rest } = (await runtime['getShape']!(queryable, {
          id: row.id,
        })) as { document: Json | null; ident: object | null }
        // A uuid holds no field of its own, so it is compared by its text.
        expect({ ...rest, ident: rest.ident && String(rest.ident) }).toEqual({
          ...row,
          ident: row.ident && String(row.ident),
        })
        expect(rest.ident === null || rest.ident.constructor === row.ident?.constructor).toBe(true)
        // A JSON value reads back as the server's text, parsed to the value sent.
        const server = (
          await db.query<{ text: string | null }>(
            'SELECT document::text AS text FROM shapes WHERE id = $1',
            [row.id],
          )
        ).rows[0]!.text
        texts.push(server)
        expect(read && read.text).toBe(server)
        expect(read && read.value()).toEqual(document && document.value())
      }
      expect(texts.slice(2)).toEqual(['{"a": [1, 2], "b": "x"}', 'null', null])
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('rejects malformed geometric parameters', async () => {
    const queryable = await connected(helpers.fromPglite(db))
    for (const [column, value] of [
      ['spot', '(1,2)'],
      ['spot', { x: 1n, y: 2 }],
      ['edge', { a: 1, b: 2 }],
      ['piece', { start: point(1, 2) }],
      ['route', { points: [point(1, 1)] }],
      ['area', { points: point(1, 1) }],
      ['ring', { center: point(1, 1), radius: '2' }],
      ['document', () => 0],
      // A JSON value is sent only as a container.
      ['document', { nested: [1] }],
      ['document', 'a JSON string'],
      ['document', { text: '{}' }],
      // A uuid is sent only as the value its type object makes.
      ['ident', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
    ] as const)
      await expect(
        runtime['insertShape']!(queryable, { ...rows()[1], id: 9, [column]: value }),
      ).rejects.toThrow(new RegExp(`Parameter ${column} holds a malformed`, 'u'))
  })
})
