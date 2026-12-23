import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The public date, time and timetz against PostgreSQL itself: what each constructor makes and
// refuses, the text and the parts of each value, its order and its key, and what a value read from a
// row does with the server's text.
const pg = {
  must,
  ...((await import(
    typescriptRuntimeModule('pg/date')
  )) as typeof import('../../packages/runtime/src/pg/date.js')),
  ...((await import(
    typescriptRuntimeModule('pg/time')
  )) as typeof import('../../packages/runtime/src/pg/time.js')),
  ...((await import(
    typescriptRuntimeModule('pg/timetz')
  )) as typeof import('../../packages/runtime/src/pg/timetz.js')),
}
const dates = (await import(
  typescriptRuntimeModule('date-codec')
)) as typeof import('../../packages/runtime/src/date-codec.js')
const times = (await import(
  typescriptRuntimeModule('time-codec')
)) as typeof import('../../packages/runtime/src/time-codec.js')
const timetzs = (await import(
  typescriptRuntimeModule('timetz-codec')
)) as typeof import('../../packages/runtime/src/timetz-codec.js')

type Made<T> =
  { ok: true; value: T } | { ok: false; error: { readonly code: string; message: string } }
const shown = (made: Made<object>): string =>
  made.ok ? String(made.value) : `${made.error.code} ${made.error.message}`

let db: PGlite
beforeAll(async () => {
  db = await PGlite.create()
  await db.exec("SET TimeZone = 'UTC'")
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

const day = (...parts: Parameters<typeof pg.date>) => pg.must(pg.date(...parts))
const madeDates = [
  { value: day(2026, 12, 20), text: '2026-12-20', server: '2026-12-20', days: 9850 },
  { value: day(2000, 1, 1), text: '2000-01-01', server: '2000-01-01', days: 0 },
  { value: day(2024, 2, 29), text: '2024-02-29', server: '2024-02-29', days: 8825 },
  {
    value: day(-4713, 11, 24),
    text: '-004713-11-24',
    server: '4714-11-24 BC',
    days: -2451545,
  },
  {
    value: day(5874897, 12, 31),
    text: '+5874897-12-31',
    server: '5874897-12-31',
    days: 2145031948,
  },
  { value: day(0, 1, 1), text: '0000-01-01', server: '0001-01-01 BC', days: -730485 },
  { value: day(-1, 12, 31), text: '-000001-12-31', server: '0002-12-31 BC', days: -730486 },
  { value: day(-43, 3, 15), text: '-000043-03-15', server: '0044-03-15 BC', days: -746117 },
  { value: day(10000, 1, 1), text: '+010000-01-01', server: '10000-01-01', days: 2921940 },
  { value: day(1, 1, 1), text: '0001-01-01', server: '0001-01-01', days: -730119 },
  { value: pg.dateInfinity, text: 'infinity', server: 'infinity', days: 2147483647 },
  { value: pg.dateNegInfinity, text: '-infinity', server: '-infinity', days: -2147483648 },
]

describe('pg.date', () => {
  it('makes the day the server makes of the same parts', async () => {
    for (const { value, text, server, days } of madeDates) {
      expect(String(value)).toBe(text)
      expect(value.key()).toBe(text)
      expect(JSON.stringify(value)).toBe(`"${text}"`)
      expect(String(pg.must(pg.parseDate(text)))).toBe(text)
      expect(dates.wrapDate(value), text).toEqual({ kind: 'Value', value: days })
      expect(await scalar('$1::text::date', [server])).toBe(server)
      const parts = value.ymd()
      expect(value.isFinite).toBe(parts !== null)
      if (parts === null) continue
      expect(String(day(parts.year, parts.month, parts.day))).toBe(text)
      expect(await scalar(`'${server}'::date - '2000-01-01'::date`), text).toBe(String(days))
      expect([
        await scalar(`extract(year FROM '${server}'::date)`),
        await scalar(`extract(month FROM '${server}'::date)`),
        await scalar(`extract(day FROM '${server}'::date)`),
      ]).toEqual([
        String(parts.year <= 0 ? parts.year - 1 : parts.year),
        String(parts.month),
        String(parts.day),
      ])
    }
  })

  it('refuses parts as make_date does, and a part no 32-bit integer is', async () => {
    for (const [year, month, date] of [
      [2026, 2, 30],
      [2026, 13, 1],
      [2026, 1, 0],
      [-43, 2, 30],
      [-4713, 11, 23],
      [5874898, 1, 1],
    ] as const) {
      const got = shown(pg.date(year, month, date))
      // make_date counts 1 BC as -1, and its message pads the parts it was given.
      const server = await refusal('make_date($1, $2, $3)', [
        year <= 0 ? year - 1 : year,
        month,
        date,
      ])
      const numbered = year <= 0 ? server.replace(/: -\d+/u, `: ${year}`) : server
      expect(got).toBe(numbered)
      expect(() => pg.must(pg.date(year, month, date))).toThrow(got.slice(6))
    }
    for (const parts of [
      [2026.5, 1, 1],
      [2026, Number.NaN, 1],
      [2026, 1, 2147483648],
    ] as [number, number, number][])
      expect(shown(pg.date(...parts))).toMatch(/^22023 /u)
  })

  it('reads the ISO text it writes and no other', () => {
    for (const text of ['01/02/2026', '20261220', '0044-03-15 BC', ' 2026-12-20', '', 'today'])
      expect(shown(pg.parseDate(text))).toBe(`22007 invalid input syntax for type date: "${text}"`)
    expect(shown(pg.parseDate('2026-02-30'))).toBe(
      '22008 date/time field value out of range: "2026-02-30"',
    )
    expect(() => pg.parseDate(5 as never)).toThrow(TypeError)
  })

  it('converts from and to a JavaScript Date', () => {
    expect(shown(pg.dateFromUtc(new Date('2026-12-20T23:30:00Z')))).toBe('2026-12-20')
    expect(shown(pg.dateFromLocal(new Date(2026, 11, 20, 23, 30)))).toBe('2026-12-20')
    expect(shown(pg.dateFromUtc(new Date(Number.NaN)))).toMatch(/^22023 /u)
    expect(shown(pg.dateFromUtc(new Date(-8.64e15)))).toBe('22008 date out of range')
    expect(day(2026, 12, 20).toUtc()!.toISOString()).toBe('2026-12-20T00:00:00.000Z')
    const local = day(50, 12, 20).toLocal()!
    expect([local.getFullYear(), local.getMonth(), local.getDate(), local.getHours()]).toEqual([
      50, 11, 20, 0,
    ])
    for (const value of [pg.dateInfinity, pg.dateNegInfinity, day(5874897, 12, 31)])
      expect([value.toUtc(), value.toLocal()]).toEqual([null, null])
  })

  it('orders, equals and keys dates as the server does', async () => {
    for (const left of madeDates)
      for (const right of madeDates) {
        const order = Number(
          await scalar(`date_cmp('${left.server}'::date, '${right.server}'::date)`),
        )
        const label = `${left.text} ${right.text}`
        expect(left.value.compare(right.value), label).toBe(Math.sign(order))
        expect(left.value.equals(right.value), label).toBe(order === 0)
        expect(left.value.key() === right.value.key(), label).toBe(order === 0)
      }
    expect(() => day(2026, 1, 1).equals('2026-01-01' as never)).toThrow(TypeError)
    const [a, b] = [day(2026, 1, 1), day(2026, 1, 2)] as unknown as [number, number]
    expect(() => a + 1).toThrow(TypeError)
    expect(() => a < b).toThrow(TypeError)
  })

  it('sends back what the server sent, also a date it holds and refuses', async () => {
    for (const { value, server } of madeDates) {
      expect(String(dates.decodeDate(server))).toBe(String(value))
      for (const style of ['ISO, YMD', 'SQL, DMY', 'German', 'Postgres, MDY']) {
        await db.exec(`SET DateStyle = '${style}'`)
        const sent = dates.encodeDate(value, 'day')
        const same = await scalar(`$1::text::date = '${server.replace(' BC', '')}'::date`, [
          sent,
        ]).finally(() => db.exec('RESET DateStyle'))
        if (!server.endsWith('BC')) expect(same, `${style} ${server}`).toBe('true')
        else expect(await scalar('$1::text::date', [sent])).toBe(server)
      }
    }
    expect(dates.decodeDate(null)).toBeNull()
    expect(() => dates.decodeDate('20/12/2026')).toThrow(/dateStyle/u)

    await db.exec("SET TimeZone = '-167.999'")
    const text = await scalar("('4714-11-24 00:00:00+00 BC'::timestamptz)::date").finally(() =>
      db.exec("SET TimeZone = 'UTC'"),
    )
    expect(text).toBe('4714-11-17 BC')
    const held = dates.decodeDate(text)!
    expect(dates.wrapDate(held)).toEqual({ kind: 'Value', value: -2451552 })
    expect(held.ymd()).toEqual({ year: -4713, month: 11, day: 17 })
    expect(String(held)).toBe('-004713-11-17')
    expect(shown(pg.parseDate('-004713-11-17'))).toMatch(/^22008 /u)
    expect(dates.encodeDate(held, 'day')).toBe(text)
    expect(`22008 ${dates.dateRefusal(held)}`).toBe(await refusal('$1::text::date', [text]))
  })

  it('has a typed NULL, and values made and changed only by its functions', () => {
    expect([pg.nullDate.type, pg.nullDate.value]).toEqual(['date', null])
    expect(dates.encodeDate(pg.nullDate, 'day')).toBeNull()
    expect(() => new (pg.Date as unknown as new () => unknown)()).toThrow(TypeError)
    expect(Object.isFrozen(day(2026, 1, 1))).toBe(true)
    expect(() => dates.encodeDate('2026-01-01', 'day')).toThrow(TypeError)
  })
})

const at = (...parts: Parameters<typeof pg.time>) => pg.must(pg.time(...parts))
const madeTimes = [
  { value: at(10, 11, 12, 500000), text: '10:11:12.500000', count: 36672500000n },
  { value: at(10), text: '10:00:00.000000', count: 36000000000n },
  { value: at(0), text: '00:00:00.000000', count: 0n },
  { value: at(24), text: '24:00:00.000000', count: 86400000000n },
  { value: at(10, 11, 60), text: '10:12:00.000000', count: 36720000000n },
  { value: at(23, 59, 60), text: '24:00:00.000000', count: 86400000000n },
  { value: at(23, 59, 59, 999999), text: '23:59:59.999999', count: 86399999999n },
]

describe('pg.time', () => {
  it('makes the time the server makes of the same parts', async () => {
    for (const { value, text, count } of madeTimes) {
      expect(String(value)).toBe(text)
      expect(value.microseconds).toBe(count)
      expect(times.wrapTime(value)).toEqual({ kind: 'Value', value: count })
      expect(pg.must(pg.timeFromMicroseconds(count)).equals(value)).toBe(true)
      expect(pg.must(pg.parseTime(text)).equals(value)).toBe(true)
      expect(JSON.stringify(value)).toBe(`"${text}"`)
      expect(await scalar(`(extract(epoch FROM '${text}'::time) * 1000000)::bigint`)).toBe(
        String(count),
      )
      const { hour, minute, second, microsecond } = value.fields()
      expect(await scalar('$1::text::time', [text])).toBe(
        await scalar('make_time($1, $2, $3)', [hour, minute, second + microsecond / 1e6]),
      )
    }
    expect(at(24).fields()).toEqual({ hour: 24, minute: 0, second: 0, microsecond: 0 })
  })

  it('refuses what the server refuses', async () => {
    for (const fields of [[23, 59, 60, 1], [24, 0, 0, 1], [25], [-1], [10, 60], [10, 0, 61]] as [
      number,
      number?,
      number?,
      number?,
    ][]) {
      const [hour, minute = 0, second = 0, microsecond = 0] = fields
      expect(shown(pg.time(...fields))).toMatch(/^22008 time field value out of range: /u)
      expect(
        await refusal('make_time($1, $2, $3)', [hour, minute, second + microsecond / 1e6]),
      ).toMatch(/^22008 time field value out of range: /u)
    }
    expect(shown(pg.time(10.5))).toMatch(/^22023 /u)
    for (const count of [86400000001n, -1n, 2n ** 70n])
      expect(shown(pg.timeFromMicroseconds(count))).toBe('22008 time out of range')
    expect(() => pg.timeFromMicroseconds(1 as never)).toThrow(TypeError)
  })

  it('reads the text the server reads, in its one form', async () => {
    for (const text of ['10:11:12.5', '23:59:59.9999995', '23:59:60', '24:00:00', '10:11:12'])
      expect(
        await scalar('$1::text::time = $2::text::time', [text, shown(pg.parseTime(text))]),
      ).toBe('true')
    expect(shown(pg.parseTime('23:59:59.9999995'))).toBe('24:00:00.000000')
    for (const text of ['24:00:00.000001', '25:00:00'])
      expect(shown(pg.parseTime(text))).toBe(await refusal('$1::text::time', [text]))
    for (const text of ['10:11:12+02', '10:11:12Z', '10:11', '101112', 'infinity', ''])
      expect(shown(pg.parseTime(text))).toBe(`22007 invalid input syntax for type time: "${text}"`)
  })

  it('orders, equals and keys times as the server does', async () => {
    for (const left of madeTimes)
      for (const right of madeTimes) {
        const order = Number(await scalar(`time_cmp('${left.text}'::time, '${right.text}'::time)`))
        expect(left.value.compare(right.value)).toBe(Math.sign(order))
        expect(left.value.equals(right.value)).toBe(order === 0)
        expect(left.value.key() === right.value.key()).toBe(order === 0)
      }
    expect(() => (at(1) as unknown as number) + 1).toThrow(TypeError)
    expect(() => at(1).compare(pg.must(pg.timetz(1, 0, 0, 0, 0)) as never)).toThrow(TypeError)
  })

  it('sends back what the server sent', async () => {
    for (const server of ['00:00:00', '24:00:00', '23:59:59.999999', '10:11:12.5']) {
      const read = times.decodeTime(await scalar('$1::text::time', [server]))
      expect(await scalar('$1::text::time', [times.encodeTime(read, 'clock')])).toBe(server)
    }
    expect([times.decodeTime(null), times.encodeTime(pg.nullTime, 'clock')]).toEqual([null, null])
    expect(() => times.encodeTime({ microseconds: 1n }, 'clock')).toThrow(TypeError)
  })
})

const tz = (text: string) => pg.must(pg.parseTimetz(text))
const madeZoned = [
  '10:11:12.000000+02:00',
  '10:11:12.000000+05:30:15',
  '08:00:00.000000+00:00',
  '10:00:00.000000+02:00',
  '09:00:00.000000+02:00',
  '00:30:00.000000+02:00',
  '23:00:00.000000+00:00',
  '23:00:00.000000-02:00',
  '01:00:00.000000+00:00',
  '24:00:00.000000+00:00',
  '00:00:00.000000+00:00',
  '24:00:00.000000+02:00',
  '23:30:00.000000-02:00',
  '10:00:00.000000+15:59:59',
  '10:00:00.000000-15:59:59',
]

describe('pg.timetz', () => {
  it('makes a time at an offset, held as the server holds it', async () => {
    const value = pg.must(pg.timetz(10, 11, 12, 0, 7200))
    expect(String(value)).toBe('10:11:12.000000+02:00')
    expect([value.offsetSeconds, value.microseconds]).toEqual([7200, 36672000000n])
    expect(timetzs.wrapTimetz(value)).toEqual({
      kind: 'Value',
      value: { time: 36672000000n, zone: -7200 },
    })
    expect(value.fields()).toEqual({
      hour: 10,
      minute: 11,
      second: 12,
      microsecond: 0,
      offsetSeconds: 7200,
    })
    expect(await scalar('$1::text::timetz', [String(value)])).toBe('10:11:12+02')
    expect(String(pg.must(pg.timetz(10, 11, 12, 0, 19815)))).toBe('10:11:12.000000+05:30:15')
    expect(String(tz('08:00:00Z'))).toBe('08:00:00.000000+00:00')
    expect(tz('10:00:00+02:00').time.equals(at(10))).toBe(true)
    for (const offset of [57599, -57599])
      expect(pg.must(pg.timetzOf(at(10), offset)).offsetSeconds).toBe(offset)
    for (const offset of [57600, -57600, 2147483647, -2147483648])
      expect(shown(pg.timetzOf(at(10), offset))).toBe('22009 time zone displacement out of range')
    expect(shown(pg.timetz(10, 0, 0, 0, 0.5))).toMatch(/^22023 /u)
    expect(shown(pg.timetz(25, 0, 0, 0, 0))).toMatch(/^22008 /u)
  })

  it('reads the text it writes and an ISO offset, and no other', async () => {
    for (const text of madeZoned) expect(String(tz(text))).toBe(text)
    for (const text of ['10:11:12', '10:11:12+02', '10:11:12z', '10:11:12 +02:00', 'now'])
      expect(shown(pg.parseTimetz(text))).toBe(
        `22007 invalid input syntax for type time with time zone: "${text}"`,
      )
    for (const text of ['10:11:12+16:00', '25:11:12+10:00'])
      expect(shown(pg.parseTimetz(text))).toBe(await refusal('$1::text::timetz', [text]))
  })

  it('orders, equals and keys values, and takes them to UTC, as the server does', async () => {
    for (const left of madeZoned) {
      expect(await scalar(`'${String(tz(left).toUtc())}'::time`), left).toBe(
        await scalar(`('${left}'::timetz AT TIME ZONE INTERVAL '0')::time`),
      )
      for (const right of madeZoned) {
        const order = Number(await scalar(`timetz_cmp('${left}'::timetz, '${right}'::timetz)`))
        expect(tz(left).compare(tz(right)), `${left} ${right}`).toBe(Math.sign(order))
        expect(tz(left).equals(tz(right))).toBe(order === 0)
        expect(tz(left).key() === tz(right).key()).toBe(order === 0)
      }
    }
    expect(tz('10:00:00+02:00').equals(tz('08:00:00+00:00'))).toBe(false)
    expect(() => tz('10:00:00Z') < tz('11:00:00Z')).toThrow(TypeError)
  })

  it('sends back what the server sent', async () => {
    for (const server of [
      '10:11:12+02',
      '10:11:12-05:30',
      '10:11:12+05:30:15',
      '24:00:00-15:59:59',
      '00:00:00+15:59:59',
      '10:11:12.5+00',
    ]) {
      const read = timetzs.decodeTimetz(await scalar('$1::text::timetz', [server]))
      expect(await scalar('$1::text::timetz', [timetzs.encodeTimetz(read, 'zoned')])).toBe(server)
    }
    expect(timetzs.encodeTimetz(pg.nullTimetz, 'zoned')).toBeNull()
    expect(() => timetzs.encodeTimetz(at(1), 'zoned')).toThrow(TypeError)
  })
})
