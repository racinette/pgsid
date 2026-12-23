import {
  intervalNull,
  type IntervalPayload,
  type IntervalValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Interval, intervalOfPayload, intervalPayload } from './interval.js'
import { ConversionError } from './queryable.js'

// An interval is read from the server's text into the interval module's value, and sent as its three
// counts, which interval input reads alike under every IntervalStyle. It is apart from the other
// codecs because the interval module loads part of the evaluator.

const clockCount = (
  hours: string | undefined,
  minutes: string | undefined,
  seconds: string | undefined,
  fraction: string | undefined,
): bigint =>
  (BigInt(hours ?? 0) * 3600n + BigInt(minutes ?? 0) * 60n + BigInt(seconds ?? 0)) * 1000000n +
  BigInt((fraction ?? '').padEnd(6, '0'))

// The styles postgres and iso_8601, which the text itself tells apart.
export function decodeInterval(value: string | null): Interval | null {
  if (value === null) return null
  if (value === 'infinity')
    return intervalOfPayload({ months: 2147483647, days: 2147483647, time: 9223372036854775807n })
  if (value === '-infinity')
    return intervalOfPayload({
      months: -2147483648,
      days: -2147483648,
      time: -9223372036854775808n,
    })
  const postgres =
    /^(?:([+-]?[0-9]+) years? ?)?(?:([+-]?[0-9]+) mons? ?)?(?:([+-]?[0-9]+) days? ?)?(?:([+-])?([0-9]+):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,6}))?)?$/u.exec(
      value,
    )
  if (postgres && value !== '') {
    const clock = clockCount(postgres[5], postgres[6], postgres[7], postgres[8])
    return intervalOfPayload({
      months: Number(postgres[1] ?? 0) * 12 + Number(postgres[2] ?? 0),
      days: Number(postgres[3] ?? 0),
      time: postgres[4] === '-' ? -clock : clock,
    })
  }
  const iso =
    /^P(?:(-?[0-9]+)Y)?(?:(-?[0-9]+)M)?(?:(-?[0-9]+)D)?(?:T(?:(-?[0-9]+)H)?(?:(-?[0-9]+)M)?(?:(-?)([0-9]+)(?:\.([0-9]{1,6}))?S)?)?$/u.exec(
      value,
    )
  if (!iso)
    throw new ConversionError(
      'A value cannot be read: the interval ' +
        JSON.stringify(value) +
        ' is in neither the style postgres nor iso_8601 of the setting intervalStyle',
    )
  const second = clockCount(undefined, undefined, iso[7], iso[8])
  return intervalOfPayload({
    months: Number(iso[1] ?? 0) * 12 + Number(iso[2] ?? 0),
    days: Number(iso[3] ?? 0),
    time: clockCount(iso[4], iso[5], undefined, undefined) + (iso[6] ? -second : second),
  })
}
export function encodeInterval(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Interval)) return encodeInvalid(name, 'interval')
  if (!value.isFinite) return value.toString()
  const { months, days, time } = intervalPayload(value)
  // Under the SQL-standard style a leading minus also negates later unsigned fields.
  const signed = (count: number | bigint): string => (count < 0 ? '' : '+') + count
  return signed(months) + ' mons ' + signed(days) + ' days ' + signed(time) + ' microseconds'
}
// The evaluator's value of an interval, which holds its payload as it is, and the interval of a
// payload.
export const isInterval = (value: unknown): value is Interval => value instanceof Interval
export const wrapInterval = (value: Interval): IntervalValue => ({
  kind: 'Value',
  value: intervalPayload(value),
})
export function unwrapInterval(payload: IntervalPayload): Interval {
  return intervalOfPayload(payload)
}
// The evaluator's value of an expression's parameter. Interval input refuses no interval.
export function receivedInterval(value: unknown, name: string): IntervalValue {
  value = plainValue(value)
  if (value === null || value === undefined) return intervalNull()
  return isInterval(value) ? wrapInterval(value) : encodeInvalid(name, 'interval')
}
