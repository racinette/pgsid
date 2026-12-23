import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { IntervalParts } from '../../packages/runtime/src/pg/interval.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The public interval against PostgreSQL itself: what each constructor makes and refuses, the three
// counts, the text and the fields of each value, its order and its key, and what a value read from
// a row does with the server's text under each style.
const {
  Interval,
  interval,
  intervalInfinity,
  intervalNegInfinity,
  intervalOf,
  nullInterval,
  parseInterval,
} = (await import(
  typescriptRuntimeModule('pg/interval')
)) as typeof import('../../packages/runtime/src/pg/interval.js')
const { decodeInterval, encodeInterval, unwrapInterval, wrapInterval } = (await import(
  typescriptRuntimeModule('interval-codec')
)) as typeof import('../../packages/runtime/src/interval-codec.js')
const { date, dateInfinity } = (await import(
  typescriptRuntimeModule('pg/date')
)) as typeof import('../../packages/runtime/src/pg/date.js')

type Made = ReturnType<typeof interval>
const shown = (made: Made): string =>
  made.ok ? String(made.value) : `${made.error.code} ${made.error.message}`

let db: PGlite
beforeAll(async () => {
  db = await PGlite.create()
})
afterAll(async () => db?.close())

const scalar = async (sql: string, params: unknown[] = []): Promise<string> =>
  (
    await db.query<{ value: string }>(`SELECT (${sql})::text AS value`, params, {
      parsers: { 25: (value: string) => value },
    })
  ).rows[0]!.value
const refusal = async (sql: string, params: unknown[] = []): Promise<string> =>
  scalar(sql, params).then(
    (value) => `accepted ${value}`,
    (error: { code: string; message: string }) => `${error.code} ${error.message}`,
  )
const styles = ['postgres', 'iso_8601', 'sql_standard', 'postgres_verbose'] as const
const under = async <T>(style: string, work: () => Promise<T>): Promise<T> => {
  await db.exec(`SET IntervalStyle = '${style}'`)
  try {
    return await work()
  } finally {
    await db.exec('RESET IntervalStyle')
  }
}

type Value = typeof intervalInfinity
type Counts = readonly [months: number, days: number, microseconds: bigint]
// The counts the server holds, which its binary form is.
const held = async (sql: string, params: unknown[] = []): Promise<Counts> => {
  const bytes = Buffer.from(await scalar(`encode(interval_send(${sql}), 'hex')`, params), 'hex')
  return [bytes.readInt32BE(12), bytes.readInt32BE(8), bytes.readBigInt64BE(0)]
}
const counts = (value: Value): Counts => {
  const wrapped = wrapInterval(value)
  if (wrapped.kind !== 'Value') throw new Error(`wrapped as ${wrapped.kind}`)
  const { months, days, time } = wrapped.value
  return [months, days, time]
}

const of = (...counts: Parameters<typeof intervalOf>) => must(intervalOf(...counts))
// The value and its text.
const values: readonly (readonly [Value, string])[] = [
  [of(0, 0, 0n), 'PT0S'],
  [of(14, 25, 18367500000n), 'P1Y2M25DT5H6M7.5S'],
  [of(-14, 40, -91806500000n), 'P-1Y-2M40DT-25H-30M-6.5S'],
  [of(1, 2, 3n), 'P1M2DT0.000003S'],
  [of(1, 0, 0n), 'P1M'],
  [of(0, 30, 0n), 'P30D'],
  [of(1, -30, 0n), 'P1M-30D'],
  [of(0, 31, 0n), 'P31D'],
  [of(0, 29, 86400000001n), 'P29DT24H0.000001S'],
  [of(0, 1, 0n), 'P1D'],
  [of(0, 0, 86400000000n), 'PT24H'],
  [of(0, 0, -1n), 'PT-0.000001S'],
  [of(0, 0, -60000001n), 'PT-1M-0.000001S'],
  [of(12, 0, 0n), 'P1Y'],
  [of(2147483647, 0, 0n), 'P178956970Y7M'],
  [
    of(2147483647, 2147483647, 9223372036854775806n),
    'P178956970Y7M2147483647DT2562047788H54.775806S',
  ],
  [
    of(-2147483648, -2147483648, -9223372036854775807n),
    'P-178956970Y-8M-2147483648DT-2562047788H-54.775807S',
  ],
  [intervalInfinity, 'infinity'],
  [intervalNegInfinity, '-infinity'],
]

describe('pg.interval', () => {
  it('makes and refuses the interval make_interval does of the same parts', async () => {
    const greatest = 2147483647
    const all: readonly IntervalParts[] = [
      {},
      { years: 1, months: 2, weeks: 3, days: 4, hours: 5, minutes: 6, seconds: 7 },
      { years: -1, months: 14, weeks: 1, days: -8, hours: 30, minutes: -90, seconds: -1 },
      { months: greatest },
      { hours: greatest, minutes: greatest },
      { hours: -greatest - 1, minutes: -greatest - 1, seconds: -greatest - 1 },
      { years: 178956971 },
      { years: 178956970, months: 8 },
      { weeks: 306783378, days: 1 },
      { weeks: 306783378, days: 2 },
      { weeks: greatest },
    ]
    for (const parts of all) {
      const made = interval(parts)
      const args = (['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds'] as const)
        .map((name) => parts[name] ?? 0)
        .join(', ')
      if (made.ok) expect(counts(made.value), args).toEqual(await held(`make_interval(${args})`))
      else expect(shown(made), args).toBe(await refusal(`make_interval(${args})`))
    }
    expect(
      counts(
        must(
          interval({
            years: 1,
            months: 2,
            weeks: 3,
            days: 4,
            hours: 5,
            minutes: 6,
            seconds: 7,
            microseconds: 500000n,
          }),
        ),
      ),
    ).toEqual([14, 25, 18367500000n])
    // Nor are the counts of an infinity, or a sum past 64 bits, an interval of parts.
    for (const parts of [
      { months: greatest, days: greatest, microseconds: 9223372036854775807n },
      { seconds: 1, microseconds: 9223372036854775807n },
    ])
      expect(shown(interval(parts))).toBe('22008 interval out of range')
    expect(shown(interval({ days: 1.5 }))).toMatch(/^22023 .*days/u)
    expect(shown(interval({ hours: 2147483648 }))).toMatch(/^22023 .*hours/u)
    expect(shown(interval({ microseconds: 2n ** 63n }))).toMatch(/^22023 .*microseconds/u)
    expect(() => must(interval({ years: 178956971 }))).toThrow('interval out of range')
    expect(() => interval({ microseconds: 1 as never })).toThrow(TypeError)
    expect(() => interval({ days: '1' as never })).toThrow(TypeError)
  })

  it('makes the interval of its three counts', () => {
    for (const [value, text] of values) {
      const [months, days, microseconds] = counts(value)
      expect(value.isFinite).toBe(!text.endsWith('infinity'))
      expect([value.months, value.days, value.microseconds]).toEqual(
        value.isFinite ? [months, days, microseconds] : [null, null, null],
      )
      expect(of(months, days, microseconds).isIdentical(value)).toBe(true)
    }
    for (const months of [2147483648, -2147483649])
      expect(shown(intervalOf(months, 0, 0n))).toBe('22015 interval field value out of range')
    expect(shown(intervalOf(0, 0.5, 0n))).toMatch(/^22023 .*days/u)
    expect(shown(intervalOf(0, 0, 2n ** 63n))).toBe('22008 interval out of range')
    expect(() => intervalOf(0, 0, 0 as never)).toThrow(TypeError)
  })

  it('writes the text of the style iso_8601, and reads it back as the server does', async () => {
    for (const [value, text] of values) {
      expect(String(value)).toBe(text)
      expect(JSON.stringify([value])).toBe(`["${text}"]`)
      expect(must(parseInterval(text)).isIdentical(value), text).toBe(true)
      expect(await under('iso_8601', () => scalar('$1::text::interval', [text]))).toBe(text)
      expect(await held('$1::text::interval', [text])).toEqual(counts(value))
    }
  })

  it('reads any ISO 8601 duration as the server does, and no other form', async () => {
    for (const text of [
      'P1Y2M3DT4H5M6.789S',
      'P1Y2M3W4D',
      'P1.5M',
      'P1.5Y',
      'P-0.5D',
      'PT0.0000015S',
      'PT1.0000005S',
      'P+1Y-2M',
      'P0001-02-03T04:05:06',
      'P00010203T040506',
      'PT1H2',
      'P',
      'PT',
      'P1',
      'P1Y ',
      'PT1D',
      'P1S',
      'P1Yx',
      'P2147483648M',
      'P178956971Y',
      'PT9223372036855S',
      'P2147483647M2147483647DT9223372036854.775807S',
      '',
      'p1y',
      // Numbers past what a double holds: rounded, or of no double.
      'PT0x1.23456789abcdefS',
      'PT0x7ffffffffff.ff6S',
      'PT0x7ffffffffff.ffaS',
      'PT0x7ffffffffff.ffa0000000000001S',
      'PT0x7ffffffffff.ffeS',
      'P0x000000000000000000001Y',
      'P0x100000000000000000000p-80D',
      'PT0x0ep-99999S',
      'PT0x0.0p-99999S',
      'PT1e-400S',
      'PT0e-400S',
      'PT1e400S',
    ])
      expect(
        await refusal('$1::text::interval', [text]).then<Counts | string>((server) =>
          server.startsWith('accepted') ? held('$1::text::interval', [text]) : server,
        ),
        text,
      ).toEqual(((made) => (made.ok ? counts(made.value) : shown(made)))(parseInterval(text)))
    // Only some C libraries read a number below the normal doubles.
    expect(() => parseInterval('PT1e-310S')).toThrow('interval is unanswered')
    // The server reads these, by rules a session's settings enter or as another style's.
    for (const text of ['1 year', '-P1Y', '01:02:03', ' P1Y', '+infinity']) {
      expect(await refusal('$1::text::interval', [text]), text).toMatch(/^(?:accepted|22007)/u)
      expect(shown(parseInterval(text))).toBe(
        `22007 invalid input syntax for type interval: "${text}"`,
      )
    }
    expect(() => parseInterval(5 as never)).toThrow(TypeError)
  })

  it('gives the fields extract does', async () => {
    for (const [value, text] of values) {
      const fields = value.fields()
      expect(fields === null).toBe(!value.isFinite)
      if (!fields) continue
      const extracted = (field: string) =>
        scalar('extract(' + field + ' FROM $1::text::interval)', [text])
      expect(
        [fields.years, fields.months, fields.days, fields.hours, fields.minutes].map(String),
        text,
      ).toEqual([
        await extracted('year'),
        await extracted('month'),
        await extracted('day'),
        await extracted('hour'),
        await extracted('minute'),
      ])
      expect(String(fields.seconds * 1000000 + fields.microseconds)).toBe(
        await extracted('microseconds'),
      )
    }
    expect(of(-14, 40, -91806500000n).fields()).toEqual({
      years: -1,
      months: -2,
      days: 40,
      hours: -25n,
      minutes: -30,
      seconds: -6,
      microseconds: -500000,
    })
  })
})

it('orders, equals and keys values as the server does, and tells the same from the equal', async () => {
  for (const [left, leftText] of values)
    for (const [right, rightText] of values) {
      const label = `${leftText} ${rightText}`
      const order = Number(
        await scalar('interval_cmp($1::text::interval, $2::text::interval)', [leftText, rightText]),
      )
      expect(left.compare(right), label).toBe(Math.sign(order))
      expect(left.equals(right), label).toBe(order === 0)
      expect(left.key() === right.key(), label).toBe(order === 0)
      expect(left.isIdentical(right), label).toBe(leftText === rightText)
    }
  expect([of(1, 0, 0n), of(0, 30, 0n), of(0, 1, 0n), of(0, 0, -1n)].map((v) => v.key())).toEqual([
    '30/0',
    '30/0',
    '1/0',
    '-1/86399999999',
  ])
  expect([intervalInfinity.key(), intervalNegInfinity.key()]).toEqual(['infinity', '-infinity'])
  const day = must(date(2026, 1, 1))
  for (const method of ['equals', 'compare', 'isIdentical'] as const)
    expect(() => intervalInfinity[method](day as never)).toThrow(TypeError)
  expect(() => intervalInfinity < intervalNegInfinity).toThrow(TypeError)
  expect(() => (intervalInfinity as unknown as number) + 1).toThrow(TypeError)
})

it('reads the two styles that differ in form, and sends the same counts under all four', async () => {
  for (const [value, text] of values) {
    const sent = encodeInterval(value, 'value')
    for (const style of styles) {
      const [stored, server] = await under(
        style,
        async () =>
          [
            await held('$1::text::interval', [sent]),
            await scalar('$1::text::interval', [text]),
          ] as const,
      )
      expect(stored, `${style} ${text}`).toEqual(counts(value))
      // The standard's style writes a clock alone as the style postgres does.
      const clock = style === 'sql_standard' && /^-?[0-9]+:[0-9:.]+$/u.test(server)
      if (style === 'postgres' || style === 'iso_8601' || !value.isFinite || clock)
        expect(counts(decodeInterval(server)!), server).toEqual(counts(value))
      else expect(() => decodeInterval(server), server).toThrow(/intervalStyle/u)
    }
  }
  expect(decodeInterval(null)).toBeNull()
})

it('has a typed NULL, and values made and changed only by its functions', () => {
  expect([nullInterval.type, nullInterval.value]).toEqual(['interval', null])
  expect(encodeInterval(nullInterval, 'value')).toBeNull()
  expect(() => new (Interval as unknown as new () => unknown)()).toThrow(TypeError)
  const payload = { months: 1, days: 2, time: 3n }
  const value = unwrapInterval(payload)
  payload.months = 5
  expect(counts(value)).toEqual([1, 2, 3n])
  expect(Object.isFrozen(value)).toBe(true)
  for (const other of ['P1M', { months: 1, days: 0, microseconds: 0n }, dateInfinity])
    expect(() => encodeInterval(other, 'value')).toThrow(TypeError)
})
