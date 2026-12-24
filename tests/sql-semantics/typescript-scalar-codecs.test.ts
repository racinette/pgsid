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
import { publicValueConstructors, type PublicJson } from './public-value-constructors.js'
import { arraysOf, listsOf } from '../support/typescript-arrays.js'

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

type Json = PublicJson
let made: Awaited<ReturnType<typeof publicValueConstructors>>
// The columns whose values hold no field of their own, so they are compared by class and text.
const opaque = [
  'spot',
  'edge',
  'piece',
  'frame',
  'route',
  'area',
  'ring',
  'price',
  'mask',
  'host',
  'net',
  'mac',
  'ident',
  'markup',
  'words',
  'search',
] as const
const named = (row: Record<string, unknown>) => ({
  ...row,
  spots: (listsOf(row['spots']) as (object | null)[]).map((spot) => spot && String(spot)),
  ...Object.fromEntries(
    opaque.map((name) => {
      const value = row[name] as object | null
      return [name, value && [value.constructor, String(value)]]
    }),
  ),
})
// Coordinates include values a decimal rendering could lose: signed zero, the smallest subnormal,
// NaN and infinities. Text types read back as the server's canonical text; a JSON value, a
// uuid, a geometric value, an address, an amount and a bit string are values their constructors make.
const rows = () =>
  [
    {
      id: 1,
      spot: made.point('(0.1,-0)'),
      edge: made.line('{1,-1,5e-324}'),
      piece: made.lseg('[(1,2),(NaN,4)]'),
      frame: made.box('(3,4),(1,2)'),
      route: made.path('[(0,0),(1,1),(2.5,-1e+300)]'),
      area: made.polygon('((0,0),(0,1),(1,0))'),
      ring: made.circle('<(Infinity,1),2>'),
      spots: [made.point('(1,2)'), null],
      document: made.jsonb({
        nested: [1, 'two', null, { deep: true }],
        text: 'quote " backslash \\',
      }),
      price: made.money(123456n),
      mask: made.varbit('0101'),
      host: made.inet('192.168.0.1/24'),
      net: made.cidr('10.0.0.0/8'),
      mac: made.macaddr('08:00:2b:01:02:03'),
      ident: made.uuid('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'),
      markup: made.xml('<a href="x">text</a>'),
      words: made.tsvector('sat:2 cat:1'),
      search: made.tsquery('cat & sat'),
    },
    {
      id: 2,
      spot: null,
      edge: null,
      piece: null,
      frame: null,
      route: made.path('((1,1))'),
      area: null,
      ring: null,
      spots: [],
      document: made.jsonb('a JSON string'),
      price: made.money(-1n),
      mask: made.varbit(''),
      host: made.inet('::1'),
      net: null,
      mac: null,
      ident: null,
      markup: null,
      words: made.tsvector(''),
      search: null,
    },
  ].flatMap((row) =>
    row.id === 2
      ? [
          row,
          // jsonb stores its own text: keys sorted, spacing its own, the last of a repeated key.
          { ...row, id: 3, document: made.jsonbText(' {"b":1, "a" : [1,2], "b":"x"} ') },
          // A JSON null document is a value whose document is null, apart from SQL NULL.
          { ...row, id: 4, document: made.jsonb(null) },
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
  // Both queries exchange money, whose text depends on the session's monetary locale.
  const note: unknown = expect.objectContaining({ code: 'money-locale', severity: 'info' })
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([note, note])
  const exported = {}
  for (const name of ['InsertShape', 'GetShape'])
    Object.assign(exported, await import(join(root, `generated/runtime/shapes/${name}.ts`)))
  runtime = succeeding(exported)
  helpers = (await import(typescriptRuntimeModule('queryable'))) as typeof helpers
  made = await publicValueConstructors()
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
  it('types JSON as a jsonb of a JSON value and compiles under strict settings', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { getShape } from './generated/runtime/shapes/GetShape.js'
import type { Shapes } from './generated/schema/public/tables.js'
import { settings as known } from '@pgsid/runtime'
import * as pg from '@pgsid/runtime/pg'
declare const db: Parameters<typeof getShape>[0]
const utf8 = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
export async function usage() {
  // An integer parameter takes its type's value, which its constructor makes.
  const read = await getShape(db, { id: pg.must(pg.int4(1)) })
  const row = read.ok ? read.value : undefined
  const document: pg.Jsonb | null | undefined = row?.document
  const text: string | undefined = row?.document?.toString()
  const parsed = row?.document?.value()
  const value: string | number | boolean | null | undefined | object = parsed?.ok
    ? parsed.value
    : undefined
  const stored: Shapes['select']['document'] = pg.must(pg.jsonb(utf8, { list: [1, 'two', null, { deep: true }] }))
  const written: Shapes['select']['document'] = pg.must(pg.parseJsonb(utf8, '{"list": [1]}'))
  // @ts-expect-error a jsonb is a value of its own, not a plain document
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
      for (const row of sent) await runtime['insertShape']!(queryable, arraysOf(row))
      const texts: (string | null)[] = []
      for (const { document, ...row } of sent) {
        const { document: read, ...rest } = (await runtime['getShape']!(queryable, {
          id: row.id,
        })) as { document: Json | null }
        expect(named(rest)).toEqual(named(row))
        // A JSON value reads back as the server's text, parsed to the value sent.
        const server = (
          await db.query<{ text: string | null }>(
            'SELECT document::text AS text FROM shapes WHERE id = $1',
            [row.id],
          )
        ).rows[0]!.text
        texts.push(server)
        expect(read && String(read)).toBe(server)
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
      ['spot', { x: 1, y: 2 }],
      ['edge', { a: 1, b: 2, c: 3 }],
      ['piece', made.box('(3,4),(1,2)')],
      ['frame', made.lseg('[(1,2),(3,4)]')],
      ['route', made.polygon('((1,1))')],
      ['area', { points: [made.point('(1,1)')] }],
      ['ring', '<(1,1),2>'],
      ['document', () => 0],
      // A JSON value is sent only as its type's value.
      ['document', { nested: [1] }],
      ['document', 'a JSON string'],
      ['document', { text: '{}' }],
      // These are sent only as the values their constructors make.
      ['ident', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
      ['mask', '0101'],
      ['host', '10.0.0.1'],
      ['net', '10.0.0.0/8'],
      ['mac', '08:00:2b:01:02:03'],
      ['net', made.inet('10.0.0.0/8')],
      ['mask', made.bit('0101')],
      ['price', '$1,234.56'],
      ['price', 123456n],
      ['markup', '<a/>'],
      ['words', "'cat':1"],
      ['search', made.tsvector('cat')],
    ] as const)
      await expect(
        runtime['insertShape']!(queryable, {
          ...arraysOf(rows()[1]!),
          id: 9,
          [column]: value,
        }),
      ).rejects.toThrow(new RegExp(`Parameter ${column} holds a malformed`, 'u'))
  })
})
