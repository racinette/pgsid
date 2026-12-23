import { makeStoredDateValue, dateNull, type DateValue } from './evaluator/checkruntime/values.js'
import { civilDays, encodeInvalid, plainValue, serverDate } from './codecs.js'
import { ConversionError } from './queryable.js'
import { Date, dateOfPayload, datePayload } from './date.js'

// A date is read from the server's ISO text into the date module's value, and sent as text date
// input reads alike under every DateStyle. It is apart from the other codecs because the date
// module loads part of the evaluator.
export function decodeDate(value: string | null): Date | null {
  if (value === null) return null
  if (value === 'infinity') return dateOfPayload(2147483647)
  if (value === '-infinity') return dateOfPayload(-2147483648)
  const match = /^([0-9]{4,})-([0-9]{2})-([0-9]{2})( BC)?$/u.exec(value)
  if (!match)
    throw new ConversionError(
      'A value cannot be read: the date ' +
        JSON.stringify(value) +
        ' is not in the ISO style of the setting dateStyle',
    )
  const year = match[4] ? 1 - Number(match[1]) : Number(match[1])
  const read = makeStoredDateValue(civilDays(year, Number(match[2]), Number(match[3])) - 10957)
  if (read.kind !== 'Value') throw new Error('The server sent a date it does not hold')
  return dateOfPayload(read.value)
}
export function encodeDate(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Date)) return encodeInvalid(name, 'date')
  const day = value.ymd()
  if (day === null) return value.toString()
  return serverDate(day.year, day.month, day.day) + (day.year <= 0 ? ' BC' : '')
}
// Why date input refuses a date, or null where it does not. The server holds a few days before the
// first its input reads, 4714-11-24 BC: a cast of a timestamp in a zone west of UTC gives one.
export function dateRefusal(value: unknown): string | null {
  value = plainValue(value)
  if (!(value instanceof Date)) return null
  const days = datePayload(value)
  return days < -2451545 && days !== -2147483648
    ? 'date out of range: "' + encodeDate(value, '') + '"'
    : null
}
// The evaluator's value of a date, which holds its payload as it is, and the date of a payload.
export const isDate = (value: unknown): value is Date => value instanceof Date
export const wrapDate = (value: Date): DateValue => ({ kind: 'Value', value: datePayload(value) })
export function unwrapDate(days: number): Date {
  return dateOfPayload(days)
}
// The evaluator's value of an expression's parameter, for a date its input refuses the failure
// the server reads it with.
export function receivedDate(value: unknown, name: string): DateValue {
  value = plainValue(value)
  if (value === null || value === undefined) return dateNull()
  if (!isDate(value)) return encodeInvalid(name, 'date')
  const refused = dateRefusal(value)
  return refused === null
    ? wrapDate(value)
    : { kind: 'Error', value: { state: Number.parseInt('22008', 36), message: refused } }
}
