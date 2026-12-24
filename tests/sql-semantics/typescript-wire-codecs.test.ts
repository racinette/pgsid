import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import { servePglite } from '../support/pglite-server.js'
import { acceptedNumeric, succeeding } from './query-results.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicValueConstructors, type PublicJson } from './public-value-constructors.js'
import { arraysOf, listsOf } from '../support/typescript-arrays.js'

const schema = `CREATE TYPE mood AS ENUM ('calm', 'loud');
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TABLE wire (
  id integer PRIMARY KEY,
  flag boolean, small smallint, regular integer, wide bigint, single real, double double precision,
  exact numeric, label text, bytes bytea, document json, binary_document jsonb, seats int8range,
  counts integer[], labels text[], grid integer[], boxes box[], feeling mood, amount positive, ident oid
);
`
const columns =
  'id, flag, small, regular, wide, single, double, exact, label, bytes, document, binary_document, seats, counts, labels, grid, boxes, feeling, amount, ident'
const queries = `-- name: InsertWire :exec
INSERT INTO wire (${columns}) VALUES (@id, @flag, @small, @regular, @wide, @single, @double, @exact, @label, @bytes, @document, @binary_document, @seats, @counts, @labels, @grid, @boxes, @feeling, @amount, @ident);
-- name: GetWire :one
SELECT ${columns} FROM wire WHERE id = @id;
-- name: ListWire :many
SELECT id, wide FROM wire ORDER BY id;
-- name: CountWire :execrows
UPDATE wire SET flag = NOT flag WHERE id >= @id;
`

const tricky = 'quote " backslash \\ comma , brace { } NULL ü 𝄞'
type Json = PublicJson
let json: (value: unknown) => Json
let jsonb: (value: unknown) => Json
let jsonText: (text: string) => Json
let numeric: (value: string) => { toString(): string }
let point: (x: number, y: number) => unknown
let box: (corner: unknown, opposite: unknown) => unknown
// JSON values, numerics and boxes are values of their own classes, built once the runtime package
// is loaded.
const values = () => [
  {
    id: 1,
    flag: true,
    small: -32768,
    regular: 2147483647,
    wide: 9223372036854775807n,
    single: 0.1,
    double: 0.1,
    exact: numeric('-12345678901234567890.000000000000000001'),
    label: tricky,
    bytes: Uint8Array.from([0, 1, 92, 127, 128, 255]),
    document: json({ text: tricky, list: [1, null, true], nested: { empty: {} } }),
    binary_document: jsonb([{ a: 1 }, 'two', 3.5]),
    seats: { empty: false, lower: { value: -5n, inclusive: true }, upper: null },
    counts: [1, null, 3],
    labels: [tricky, 'NULL', '', null, ' padded '],
    grid: [
      [1, 2],
      [3, 4],
    ],
    boxes: [box(point(1, 1), point(0, 0)), box(point(3, 4), point(2, 2))],
    feeling: 'loud',
    amount: 5,
    ident: 4294967295,
  },
  {
    id: 2,
    flag: false,
    small: null,
    regular: null,
    wide: -9223372036854775808n,
    single: Number.POSITIVE_INFINITY,
    double: -0,
    exact: numeric('NaN'),
    label: '',
    bytes: new Uint8Array(),
    document: json('a JSON string'),
    binary_document: null,
    seats: { empty: true },
    counts: [],
    labels: null,
    grid: null,
    boxes: [],
    feeling: null,
    amount: null,
    ident: 0,
  },
  {
    id: 3,
    flag: null,
    small: 0,
    regular: -1,
    wide: 0n,
    single: Number.NaN,
    double: 5e-324,
    exact: numeric('Infinity'),
    label: null,
    bytes: null,
    document: null,
    binary_document: jsonb({ deep: [[[]]] }),
    seats: null,
    counts: null,
    labels: [],
    grid: [[null]],
    boxes: null,
    feeling: 'calm',
    amount: 1,
    ident: null,
  },
  {
    id: 4,
    flag: true,
    small: 1,
    regular: 1,
    wide: 1n,
    single: 1,
    double: 1,
    exact: numeric('1'),
    label: 'json text',
    bytes: null,
    // json keeps its text as written, a repeated key and all; jsonb stores its own text. A JSON
    // null document is a value whose document is null, apart from SQL NULL.
    document: jsonText(' {"a":1,  "a":[2, "\\u00e9"]}\n'),
    binary_document: jsonb(null),
    seats: null,
    counts: null,
    labels: null,
    grid: null,
    boxes: null,
    feeling: null,
    amount: null,
    ident: null,
  },
]
// The server normalizes values it stores: a real keeps float4 precision.
// A numeric and a box have no fields of their own to compare, so they are compared by their text.
const stored = (value: ReturnType<typeof values>[number]) => ({
  ...value,
  exact: String(value.exact),
  boxes: value.boxes && value.boxes.map(String),
  single: value.single === 0.1 ? Math.fround(0.1) : value.single,
})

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
  root = await mkdtemp(join(tmpdir(), 'pgsid-wire-codecs-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/wire.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      mappings:
        column:
          public.wire.grid: { dimensions: 2 }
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
  for (const name of ['InsertWire', 'GetWire', 'ListWire', 'CountWire'])
    Object.assign(exported, await import(join(root, `generated/runtime/wire/${name}.ts`)))
  runtime = succeeding(exported)
  helpers = (await import(typescriptRuntimeModule('queryable'))) as typeof helpers
  ;({ json, jsonb, jsonText } = await publicValueConstructors())
  numeric = acceptedNumeric(
    (
      (await import(typescriptRuntimeModule('pg/numeric'))) as {
        numeric: Parameters<typeof acceptedNumeric<ReturnType<typeof numeric>>>[0]
      }
    ).numeric,
  )
  ;({ point, box } = (await import(typescriptRuntimeModule('pg/geometry'))) as {
    point: typeof point
    box: typeof box
  })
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

const drivers = () =>
  [
    ['PGlite', () => helpers.fromPglite(db)],
    ['node-postgres', () => helpers.fromPg(client)],
  ] as const

describe('TypeScript wire codecs', () => {
  it('compiles the generated runtime against both drivers under strict settings', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { fromPg, fromPglite } from '@pgsid/runtime/queryable'
import { connect } from '@pgsid/runtime/connection'
import { numeric, type Numeric } from '@pgsid/runtime/pg/numeric'
import { getWire } from './generated/runtime/wire/GetWire.js'
import type { InsertWireParams } from './generated/types/wire/InsertWire.js'
import * as pgsidPg from '@pgsid/runtime/pg'
import { settings as known } from '@pgsid/runtime'
// An integer parameter takes its type's value, which its constructor makes.
const id = pgsidPg.must(pgsidPg.int4(1))
export async function usage(pool: pg.Pool, client: pg.PoolClient, db: PGlite) {
  const connected = await connect(fromPg(pool))
  if (!connected.ok) return connected.error.kind
  const connection = connected.value
  const read = await getWire(connection, { id })
  if (!read.ok) return read.error.kind
  const row = read.value
  await getWire(connection.with(fromPg(client)), { id })
  await db.transaction(async (tx) => getWire(connection.with(fromPglite(tx)), { id }))
  // @ts-expect-error a driver needs its adapter
  await getWire(pool, { id })
  // @ts-expect-error a query needs the connection's settings
  await getWire(fromPg(pool), { id })
  const wide: bigint | null | undefined = row?.wide
  const again = await getWire(connection.with(fromPglite(db)), { id })
  const bytes: Uint8Array | null | undefined = again.ok ? again.value?.bytes : undefined
  const document: pgsidPg.Json | null | undefined = row?.document
  const parsed = row?.binary_document?.value()
  const value: pgsidPg.JsonValue | undefined = parsed?.ok ? parsed.value : undefined
  const sent: pgsidPg.Json = pgsidPg.must(pgsidPg.json({ serverEncoding: pgsidPg.must(known.serverEncoding('UTF8')) }, { a: [1, null] }))
  const exact: Numeric | null | undefined = row?.exact
  const product = row?.exact?.mul(pgsidPg.must(numeric(2n)))
  const doubled: Numeric | undefined = product?.ok ? product.value : undefined
  const parsedExact = numeric('1.50')
  if (!parsedExact.ok) return parsedExact.error.code
  const sentExact: InsertWireParams['exact'] = parsedExact.value
  // @ts-expect-error a numeric is sent as a numeric value, not its text
  const textExact: InsertWireParams['exact'] = '1'
  return [wide, bytes, document, value, sent, exact, doubled, sentExact, textExact]
}
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    // PGlite's own declarations name Emscripten's, which no package here provides; what this
    // judges is the generated code and its use.
    expect(
      strictestDiagnostics([join(root, 'usage.ts')]).filter(
        (diagnostic) => !diagnostic.includes('/node_modules/@electric-sql/pglite/'),
      ),
    ).toEqual([])
  }, 120_000)

  it.each(drivers())('round-trips every codec through %s', async (_name, connect) => {
    const queryable = await connected(connect())
    const sent = values()
    await db.exec('BEGIN')
    try {
      for (const value of sent)
        await runtime['insertWire']!(queryable, arraysOf(value, { grid: 2 }))
      const texts: (string | null)[][] = []
      for (const value of sent) {
        const { document, binary_document, ...rest } = stored(value)
        const read = listsOf(await runtime['getWire']!(queryable, { id: value.id })) as {
          document: Json | null
          binary_document: Json | null
          exact: { toString(): string }
          boxes: readonly unknown[] | null
        }
        const { document: readDocument, binary_document: readBinary, ...readRest } = read
        expect({
          ...readRest,
          exact: String(readRest.exact),
          boxes: readRest.boxes && readRest.boxes.map(String),
        }).toEqual(rest)
        // A JSON value reads back as the server's text, parsed to the value sent.
        const server = (
          await db.query<{ document: string | null; binary_document: string | null }>(
            'SELECT document::text, binary_document::text FROM wire WHERE id = $1',
            [value.id],
          )
        ).rows[0]!
        texts.push([server.document, server.binary_document])
        expect(readDocument && String(readDocument)).toBe(server.document)
        expect(readBinary && String(readBinary)).toBe(server.binary_document)
        expect(readDocument && readDocument.value()).toEqual(document && document.value())
        expect(readBinary && readBinary.value()).toEqual(binary_document && binary_document.value())
        // json keeps the text sent exactly.
        expect(readDocument && String(readDocument)).toBe(document && String(document))
      }
      expect(texts.at(-1)).toEqual([' {"a":1,  "a":[2, "\\u00e9"]}\n', 'null'])
      expect(sent.at(-1)!.document!.value()).toEqual({ ok: true, value: { a: [2, 'é'] } })
      expect(texts[0]![1]).toBe('[{"a": 1}, "two", 3.5]')
      expect(await runtime['getWire']!(queryable, { id: 99 })).toBeUndefined()
      expect(await runtime['listWire']!(queryable)).toEqual(
        sent.map(({ id, wide }) => ({ id, wide })),
      )
      expect(await runtime['countWire']!(queryable, { id: 2 })).toBe(sent.length - 1)
      await db.exec("SET bytea_output = 'escape'")
      expect(await runtime['getWire']!(queryable, { id: 1 })).toMatchObject({
        bytes: sent[0]!.bytes,
      })
    } finally {
      await db.exec('ROLLBACK')
      await db.exec('RESET bytea_output')
    }
  })

  it.each(drivers())('rejects malformed parameters before %s sees them', async (_name, connect) => {
    const queryable = await connected(connect())
    for (const [column, value] of [
      ['wide', 1],
      ['regular', 1.5],
      ['regular', 2n],
      ['exact', 1.5],
      ['exact', '1e'],
      // A numeric is sent only as a numeric value, not as its text or a lookalike.
      ['exact', '1.5'],
      ['exact', { toString: () => '1.5' }],
      ['bytes', [1, 2]],
      ['flag', 'true'],
      ['counts', 1],
      ['seats', '[1,2)'],
      [
        'seats',
        { empty: false, lower: -5n, upper: null, lowerInclusive: true, upperInclusive: false },
      ],
      [
        'seats',
        { empty: false, lower: { value: -5n, inclusive: true }, upper: { inclusive: false } },
      ],
      ['seats', { empty: false, lower: { value: -5n }, upper: null }],
      ['seats', values()[0]!.seats],
      ['document', () => 0],
      // A JSON value is sent only as a container.
      ['document', { text: tricky }],
      ['document', 'a JSON string'],
      ['binary_document', [{ a: 1 }]],
      ['binary_document', { text: '[]' }],
    ] as const)
      await expect(
        runtime['insertWire']!(queryable, {
          ...arraysOf(values()[1]!),
          id: 10,
          [column]: value,
        }),
      ).rejects.toThrow(new RegExp(`Parameter ${column} holds a malformed`))
  })

  it('asks PGlite for the text of exactly the types it converts', async () => {
    type TextQueryable = {
      queryText(
        sql: string,
        values: readonly (string | null)[],
      ): Promise<{ rows: (string | null)[][]; rowCount: number | null }>
    }
    const own = new PGlite()
    try {
      await own.exec(schema)
      // PGlite converts the arrays of types created after it started once it refreshes them.
      await own.refreshArrayTypes()
      const moods = (await own.query<{ oid: number }>("SELECT 'mood[]'::regtype::oid AS oid"))
        .rows[0]!.oid
      expect(moods).toBeGreaterThanOrEqual(16384)
      expect(own.parsers[moods]).toBeTypeOf('function')
      expect((await own.query("SELECT '{calm}'::mood[] AS m")).rows).toEqual([{ m: ['calm'] }])
      const sql =
        "SELECT '{calm,loud}'::mood[], $1::mood[], ARRAY[1, 2], '1 day'::interval, $2::bytea, $3::boolean"
      const params = ['{loud}', '\\x01ff', ' yes ']
      const text = [['{calm,loud}', '{loud}', '{1,2}', '1 day', '\\x01ff', 't']]
      expect(
        (await (helpers.fromPglite(own) as TextQueryable).queryText(sql, params)).rows,
      ).toEqual(text)
      // A transaction does not show PGlite's maps; the adapter reads the database's types in it.
      expect(
        await own.transaction(async (tx) => {
          const queryable = helpers.fromPglite(tx) as TextQueryable
          return [
            (await queryable.queryText(sql, params)).rows,
            (await queryable.queryText('SELECT ARRAY[1, 2]', [])).rows,
          ]
        }),
      ).toEqual([text, [['{1,2}']]])
      // A transaction that refuses the read of its types refuses the query with the same error.
      await own.transaction(async (tx) => {
        await tx.query('SELECT 1/0').catch(() => undefined)
        await expect(
          (helpers.fromPglite(tx) as TextQueryable).queryText('SELECT 1', []),
        ).rejects.toMatchObject({ code: '25P02' })
        await tx.rollback()
      })
      const asked: { parsers: object; serializers: object }[] = []
      const spy = helpers.fromPglite({
        parsers: own.parsers,
        serializers: own.serializers,
        query: (
          _sql: string,
          _params: unknown[],
          options: { parsers: object; serializers: object },
        ) => {
          asked.push(options)
          return Promise.resolve({ rows: [] })
        },
      }) as TextQueryable
      await spy.queryText('SELECT 1', [])
      expect(Object.keys(asked[0]!.parsers)).toEqual(Object.keys(own.parsers))
      expect(Object.keys(asked[0]!.serializers)).toEqual(Object.keys(own.serializers))
      for (const map of [asked[0]!.parsers, asked[0]!.serializers])
        for (const identity of Object.values(map))
          expect((identity as (value: string) => string)('x')).toBe('x')
    } finally {
      await own.close()
    }
  })
})
