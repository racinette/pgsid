import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { must } from '../../packages/runtime/src/pg/must.js'
import { servePglite } from '../support/pglite-server.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The geometric values of the TypeScript runtime package against PostgreSQL itself, apart from what
// their texts make: a value made of its parts is the one the server receives in its binary format;
// what is refused is refused as the server refuses the text of those parts; and a value the server
// sends is read as it is, even one its input refuses.
const geometry = (await import(
  typescriptRuntimeModule('pg/geometry')
)) as typeof import('../../packages/runtime/src/pg/geometry.js')
const { box, circle, line, lseg, parseCircle, parsePath, parsePoint, path, point, polygon } =
  geometry
const { decodeCircle, encodeCircle } = (await import(
  typescriptRuntimeModule('geometry-codec')
)) as typeof import('../../packages/runtime/src/geometry-codec.js')

type Made =
  | { toString(): string; ok?: undefined }
  | { ok: true; value: { toString(): string } }
  | { ok: false; error: { code: string; message: string } }
const shown = (made: Made): string =>
  made.ok === undefined
    ? String(made)
    : made.ok
      ? String(made.value)
      : `${made.error.code} ${made.error.message}`

let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
let client: pg.Client
beforeAll(async () => {
  db = await PGlite.create()
  server = await servePglite(db)
  client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  await client.connect()
})
afterAll(async () => {
  await client?.end()
  await server?.close()
  await db?.close()
})

// The text the server writes for a value, or its refusal.
const reads = async (type: string, value: string | Buffer): Promise<string> => {
  try {
    const { rows } = await client.query<{ value: string }>(
      `SELECT format('%s', $1::${type}) AS value`,
      [value],
    )
    return rows[0]!.value
  } catch (error) {
    const { code, message } = error as { code: string; message: string }
    return `${code} ${message}`
  }
}
const sent = (coordinates: readonly number[], header: readonly number[] = []): Buffer => {
  const bytes = Buffer.alloc(8 * coordinates.length)
  coordinates.forEach((value, index) => bytes.writeDoubleBE(value, 8 * index))
  return Buffer.concat([Buffer.from(header), bytes])
}

// Numbers whose text is easily written another way, each with two others.
const triples: readonly (readonly [number, number, number])[] = [
  [1, 2, 3],
  [-0, 0, 1],
  [1e-320, 4.9e-324, 2.2250738585072014e-308],
  [0.1 + 0.2, 1e21, 1e-7],
  [1.7976931348623157e308, -1.7976931348623157e308, 0],
  [Number.NaN, Infinity, 1],
  [-Infinity, Number.NaN, Number.NaN],
  [123456789012345680, 0.000123, 1.1e-6],
]

describe('a geometric value made of its parts', () => {
  it('is the one the server receives', async () => {
    for (const [a, b, c] of triples) {
      const name = [a, b, c].join(' ')
      const [p, q] = [point(a, b), point(c, a)]
      expect(shown(p), name).toBe(await reads('point', sent([a, b])))
      expect(shown(lseg(p, q)), name).toBe(await reads('lseg', sent([a, b, c, a])))
      const {
        rows: [corners],
      } = await client.query<{ value: string }>(
        'SELECT box($1::text::point, $2::text::point)::text AS value',
        [shown(p), shown(q)],
      )
      expect(shown(box(p, q)), name).toBe(corners!.value)
      for (const closed of [false, true])
        expect(shown(path([p, q, p], { closed })), name).toBe(
          await reads('path', sent([a, b, c, a, a, b], [closed ? 1 : 0, 0, 0, 0, 3])),
        )
      expect(shown(polygon([p, q])), name).toBe(
        await reads('polygon', sent([a, b, c, a], [0, 0, 0, 2])),
      )
      for (const [type, made] of [
        ['line', line(a, b, c)],
        ['circle', circle(p, c)],
      ] as const) {
        const received = await reads(type, sent([a, b, c]))
        if (made.ok) expect(shown(made), name).toBe(received)
        else expect(received, name).toMatch(/^22P03 /u)
      }
    }
  })

  it('is refused as the server refuses its text', async () => {
    const origin = point(0, 0)
    for (const [type, text, made] of [
      ['line', '{0,0,1}', line(0, 0, 1)],
      ['line', '{1e-7,0,1}', line(1e-7, 0, 1)],
      ['line', '{1e-06,0,1}', line(1e-6, 0, 1)],
      ['line', '{1.1e-06,0,1}', line(1.1e-6, 0, 1)],
      ['circle', '<(0,0),-1>', circle(origin, -1)],
      ['circle', '<(0,0),-0>', circle(origin, -0)],
      ['circle', '<(0,0),NaN>', circle(origin, Number.NaN)],
      ['path', '[]', path([], { closed: false })],
      ['path', '()', path([], { closed: true })],
      ['path', '[(0,0)]', path([origin], { closed: false })],
      ['polygon', '()', polygon([])],
    ] as const)
      expect(shown(made), text).toBe(await reads(type, text))
    expect(() => must(line(0, 0, 1))).toThrow('invalid line specification')
  })

  it('keeps the corners and the points it is given', () => {
    const corners = box(point(0, 3), point(2, 0))
    expect([corners.high, corners.low].map(String)).toEqual(['(2,3)', '(0,0)'])
    expect(String(box(point(1, 1), point(Number.NaN, 0)))).toBe('(NaN,1),(1,0)')
    const points = [point(0, 0), point(1, 1)]
    const route = must(path(points, { closed: false }))
    points.pop()
    expect([route.points.length, route.closed]).toEqual([2, false])
    expect(() => (route.points as unknown[]).push(point(2, 2))).toThrow(TypeError)
    expect(must(parsePath('(0,0),(1,1)')).closed).toBe(true)
  })
})

it('leaves unanswered a text that C libraries read differently', () => {
  for (const text of ['(0x10,0)', '(-0x1p3,0)', '(+nan,0)', '(-NaN,0)', '(nan(1),0)'])
    expect(() => parsePoint(text), text).toThrow('point is unanswered')
  expect(() => parseCircle('<(0,0),0x1>')).toThrow('circle is unanswered')
})

it('reads a circle its input refuses, and sends the text that was read', async () => {
  const { rows } = await client.query<{ value: string }>(
    "SELECT circle(point '(0,0)', -1)::text AS value",
  )
  const read = decodeCircle(rows[0]!.value)!
  expect([read.radius, String(read), JSON.stringify(read)]).toEqual([
    -1,
    '<(0,0),-1>',
    '"<(0,0),-1>"',
  ])
  const text = encodeCircle(read, 'c') as string
  expect(text).toBe(rows[0]!.value)
  expect(await reads('circle', text)).toBe(
    '22P02 invalid input syntax for type circle: "<(0,0),-1>"',
  )
})

it('tells identical values by their coordinates, and gives no operator a value', () => {
  expect(point(0, 0).isIdentical(point(-0, 0))).toBe(false)
  expect(point(1, 1).isIdentical(point(1, 1.0000001))).toBe(false)
  expect(point(Number.NaN, 0).isIdentical(point(Number.NaN, 0))).toBe(true)
  const pair = [point(0, 0), point(1, 1)] as const
  const values = [
    pair[0],
    must(line(1, 2, 3)),
    lseg(...pair),
    box(...pair),
    must(path(pair, { closed: true })),
    must(polygon(pair)),
    must(circle(pair[0], 1)),
  ]
  for (const value of values) {
    const operand = value as unknown as number
    expect(() => operand + 1, String(value)).toThrow(TypeError)
    expect(() => operand < 1, String(value)).toThrow(TypeError)
    expect(`${value}`).toBe(value.toString())
    expect(JSON.stringify([value])).toBe(JSON.stringify([value.toString()]))
    expect(Object.isFrozen(value)).toBe(true)
    expect(Object.keys(value)).toEqual([])
    expect(() => new (value.constructor as new (...args: unknown[]) => unknown)(1, 2)).toThrow(
      TypeError,
    )
    for (const other of values)
      if (other === value) expect(value.isIdentical(other as never)).toBe(true)
      else expect(() => value.isIdentical(other as never)).toThrow(TypeError)
  }
  expect(() => point('1' as never, 2)).toThrow(TypeError)
  expect(() => lseg({ x: 1, y: 2 } as never, pair[1])).toThrow(TypeError)
  expect(() => parsePoint(1 as never)).toThrow(TypeError)
})
