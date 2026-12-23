import type { TimetzPayload, TimetzValue } from './evaluator/checkruntime/values.js'
import { timetzFromIsoText } from './evaluator/pg_catalog/clock_iso.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Timetz, timetzOfPayload, timetzPayload } from './timetz.js'

// A timetz is read into the timetz module's value and sent as its text, which has the offset and so
// no setting changes. It is apart from the other codecs because the timetz module loads part of the
// evaluator.
export function decodeTimetz(value: string | null): Timetz | null {
  if (value === null) return null
  // The server ends the offset at the hours where nothing smaller is set.
  const read = timetzFromIsoText(/[+-][0-9]{2}$/u.test(value) ? value + ':00' : value)
  if (read.kind !== 'Value') throw new Error('The server sent a timetz its input does not read')
  return timetzOfPayload(read.value)
}
export function encodeTimetz(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Timetz)) return encodeInvalid(name, 'timetz')
  // Its text ends at the minutes of an offset without seconds; what is sent always has them.
  const text = value.toString()
  return text.length === '10:11:12.000000+02:00'.length ? text + ':00' : text
}
// The evaluator's value of a timetz, which holds its payload as it is, and the timetz of a payload.
export const isTimetz = (value: unknown): value is Timetz => value instanceof Timetz
export const wrapTimetz = (value: Timetz): TimetzValue => ({
  kind: 'Value',
  value: timetzPayload(value),
})
export const unwrapTimetz = (payload: TimetzPayload): Timetz => timetzOfPayload(payload)
