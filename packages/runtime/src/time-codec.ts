import type { TimeValue } from './evaluator/checkruntime/values.js'
import { timeFromIsoText } from './evaluator/pg_catalog/clock_iso.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Time, timeOfPayload, timePayload } from './time.js'

// A time is read into the time module's value and sent as its text, which no setting changes. It is
// apart from the other codecs because the time module loads part of the evaluator.
export function decodeTime(value: string | null): Time | null {
  if (value === null) return null
  const read = timeFromIsoText(value)
  if (read.kind !== 'Value') throw new Error('The server sent a time its input does not read')
  return timeOfPayload(read.value)
}
export function encodeTime(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Time)) return encodeInvalid(name, 'time')
  return value.toString()
}
// The evaluator's value of a time, which holds its payload as it is, and the time of a payload.
export const isTime = (value: unknown): value is Time => value instanceof Time
export const wrapTime = (value: Time): TimeValue => ({ kind: 'Value', value: timePayload(value) })
export const unwrapTime = (microseconds: bigint): Time => timeOfPayload(microseconds)
