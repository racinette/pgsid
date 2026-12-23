import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { must } from '../../packages/runtime/src/pg/must.js'
import { servePglite } from '../support/pglite-server.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The addresses and the bit strings of the TypeScript runtime package against PostgreSQL itself,
// apart from what their texts make: the values made of their parts are those the server receives in
// its binary format, or its refusal; the conversions are its casts; and a value keeps to itself
// what an operator, a copy of its bytes or a value of another type could take from it.
const { Cidr, cidr, cidrFromInet, cidrOf, Inet, inet, inetOf, nullCidr, nullInet } = (await import(
  typescriptRuntimeModule('pg/network')
)) as typeof import('../../packages/runtime/src/pg/network.js')
const {
  Macaddr,
  macaddr,
  Macaddr8,
  macaddr8,
  macaddr8FromBytes,
  macaddrFromBytes,
  nullMacaddr,
  nullMacaddr8,
} = (await import(
  typescriptRuntimeModule('pg/macaddr')
)) as typeof import('../../packages/runtime/src/pg/macaddr.js')
const { Bit, bit, bitFromBools, nullBit, nullVarbit, Varbit, varbit, varbitFromBools } =
  (await import(
    typescriptRuntimeModule('pg/bits')
  )) as typeof import('../../packages/runtime/src/pg/bits.js')

type Made =
  | { ok: true; value: { toString(): string } }
  | { ok: false; error: { code: string; message: string } }
const shown = (made: Made): string =>
  made.ok ? String(made.value) : `${made.error.code} ${made.error.message}`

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

// The text the server writes for a value received in its binary format, or its refusal.
const receives = async (type: string, bytes: readonly number[]): Promise<string> => {
  try {
    const { rows } = await client.query<{ value: string }>(
      `SELECT format('%s', $1::${type}) AS value`,
      [Buffer.from(bytes)],
    )
    return rows[0]!.value
  } catch (error) {
    const { code, message } = error as { code: string; message: string }
    return `${code} ${message}`
  }
}
const casts = async (sql: string, text: string): Promise<string> =>
  (await db.query<{ value: string }>(`SELECT format('%s', ${sql}) AS value`, [text])).rows[0]!.value

describe('network addresses', () => {
  const parts: readonly (readonly [bytes: readonly number[], prefix: number])[] = [
    [[10, 0, 0, 1], 32],
    [[10, 0, 0, 1], 24],
    [[10, 0, 0, 0], 24],
    [[0, 0, 0, 0], 0],
    [[10, 0, 0, 1], 33],
    [[10, 0, 0], 24],
    [[], 0],
    [[0x20, 1, 0xd, 0xb8, ...Array<number>(12).fill(0)], 32],
    [[0x20, 1, 0xd, 0xb8, ...Array<number>(11).fill(0), 1], 32],
    [Array<number>(16).fill(255), 128],
    [Array<number>(16).fill(255), 129],
  ]
  it('are made of bytes and a prefix as the server receives them', async () => {
    for (const [bytes, prefix] of parts)
      for (const [type, made, flag] of [
        ['inet', inetOf(new Uint8Array(bytes), prefix), 0],
        ['cidr', cidrOf(new Uint8Array(bytes), prefix), 1],
      ] as const) {
        const family = bytes.length === 16 ? 3 : 2
        expect(shown(made), `${type} ${bytes.join('.')}/${prefix}`).toBe(
          await receives(type, [family, prefix, flag, bytes.length, ...bytes]),
        )
      }
    for (const prefix of [1.5, Number.NaN, 2 ** 40])
      expect(inetOf(new Uint8Array(4), prefix), String(prefix)).toMatchObject({ ok: false })
    expect(() => must(inetOf(new Uint8Array(3), 8))).toThrow('invalid length')
    expect(() => inetOf([10, 0, 0, 1] as never, 8)).toThrow(TypeError)
  })

  it('give their parts back and convert as the server casts', async () => {
    const value = must(inet('10.1.2.3/8'))
    expect([value.family, value.prefix, [...value.toBytes()]]).toEqual([4, 8, [10, 1, 2, 3]])
    value.toBytes()[0] = 11
    expect(String(value)).toBe('10.1.2.3/8')
    for (const text of [
      '10.1.2.3/8',
      '10.1.2.3',
      '::1/0',
      '2001:db8::1/33',
      '255.255.255.255/31',
    ]) {
      const network = cidrFromInet(must(inet(text)))
      expect(String(network)).toBe(await casts('$1::inet::cidr', text))
      expect(String(network.toInet())).toBe(await casts('$1::inet::cidr::inet', text))
      expect(network.key()).toBe(network.toInet().key())
    }
  })
})

it('makes MAC addresses of as many bytes as the server receives', async () => {
  for (const length of [0, 5, 6, 7, 8, 9]) {
    const bytes = Array.from({ length }, (_, index) => 0xf0 + index)
    for (const [type, make, size] of [
      ['macaddr', macaddrFromBytes, 6],
      ['macaddr8', macaddr8FromBytes, 8],
    ] as const) {
      const made: Made = make(new Uint8Array(bytes))
      const received = await receives(type, bytes)
      // A parameter longer than its type is refused by the message that carries it.
      if (length > size) expect(shown(made)).toMatch(/^22P03 /u)
      else expect(shown(made), `${type} of ${length}`).toBe(received)
    }
  }
  // C libraries differ on a 0x without digits.
  expect(() => macaddr('0x:1:2:3:4:5')).toThrow('macaddr is unanswered')
  const value = must(macaddr('08:00:2b:01:02:03'))
  value.toBytes()[0] = 0
  expect(String(value)).toBe('08:00:2b:01:02:03')
  expect([...must(macaddr8('08:00:2b:01:02:03')).toBytes()]).toEqual([
    8, 0, 0x2b, 0xff, 0xfe, 1, 2, 3,
  ])
})

it('makes bit strings of booleans and gives the bits back', async () => {
  for (const text of ['', '1', '0', '10000000', '101010101', '0000000000000001']) {
    const bools = [...text].map((digit) => digit === '1')
    const length = text.length
    const bytes = Array.from({ length: Math.ceil(length / 8) }, (_, index) =>
      Number.parseInt(text.slice(index * 8, index * 8 + 8).padEnd(8, '0'), 2),
    )
    for (const [type, value] of [
      ['pg_catalog."bit"', must(bitFromBools(bools))],
      ['varbit', must(varbitFromBools(bools))],
    ] as const) {
      expect(String(value)).toBe(await receives(type, [0, 0, length >> 8, length & 255, ...bytes]))
      expect([value.length, value.toBools()]).toEqual([length, bools])
      expect([value.get(0), value.get(length - 1)]).toEqual([
        bools[0] ?? null,
        bools.at(-1) ?? null,
      ])
      for (const outside of [-1, length, 0.5]) expect(value.get(outside)).toBeNull()
    }
  }
  const value = must(bit('0100'))
  expect(value.toVarbit()).toBeInstanceOf(Varbit)
  expect(String(value.toVarbit())).toBe('0100')
  expect(value.toVarbit().toBit().equals(value)).toBe(true)
  expect(() => bitFromBools([1, 0] as never)).toThrow(TypeError)
})

it('reads a text longer than any stack holds, and answers it as input does', () => {
  const long = '10'.repeat(1_000_000)
  expect(must(varbit(long)).toString()).toBe(long)
  expect(shown(varbit(`${long}2`))).toBe('22P02 "2" is not a valid binary digit')
})

describe('every value', () => {
  const values = [
    [Inet, inet, '10.0.0.1/8', nullInet],
    [Cidr, cidr, '10.0.0.0/8', nullCidr],
    [Macaddr, macaddr, '08:00:2b:01:02:03', nullMacaddr],
    [Macaddr8, macaddr8, '08:00:2b:01:02:03:04:05', nullMacaddr8],
    [Bit, bit, '0101', nullBit],
    [Varbit, varbit, '0101', nullVarbit],
  ] as const
  // The value one of the constructors makes of a text it takes.
  const known = (make: (text: string) => Made, text: string): { toString(): string } =>
    must(make(text))
  it('is frozen, opaque and made by its type alone', () => {
    for (const [type, make, text, none] of values) {
      const value = known(make, text)
      expect(value).toBeInstanceOf(type)
      expect(Object.isFrozen(value)).toBe(true)
      expect(Object.keys(value)).toEqual([])
      expect(() => Reflect.construct(type, [Symbol('making'), {}])).toThrow(TypeError)
      expect(() => make(1 as never)).toThrow(TypeError)
      expect([none.type, none.value]).toEqual([type.name.toLowerCase(), null])
      expect(Object.isFrozen(none)).toBe(true)
    }
  })
  it('is its text to a string alone', () => {
    for (const [, make, text] of values) {
      const value: { toString(): string } = known(make, text)
      expect([`${value as never}`, JSON.stringify([value])]).toEqual([text, `["${text}"]`])
      expect(() => (value as never) + '').toThrow(TypeError)
      expect(() => (value as never) < (value as never)).toThrow(TypeError)
      expect(() => Number(value)).toThrow(TypeError)
    }
  })
  it('compares with a value of its own type alone', () => {
    for (const [type, make, text] of values) {
      const value = known(make, text) as unknown as Record<
        'equals' | 'compare',
        (other: unknown) => unknown
      >
      expect([value.equals(known(make, text)), value.compare(known(make, text))]).toEqual([true, 0])
      for (const [other, making, its] of values)
        if (other !== type) {
          expect(() => value.equals(known(making, its))).toThrow(TypeError)
          expect(() => value.compare(known(making, its))).toThrow(TypeError)
        }
      expect(() => value.equals(text)).toThrow(TypeError)
    }
  })
})
