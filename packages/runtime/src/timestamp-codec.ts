import {
  makeStoredTimestampValue,
  timestampNull,
  type TimestampValue,
} from './evaluator/checkruntime/values.js'
import { timestampFields } from './evaluator/pg_catalog/timestamp_fields.js'
import { encodeInvalid, plainValue, readTimestamp, serverTimestamp } from './codecs.js'
import { Timestamp, timestampOfPayload, timestampPayload } from './timestamp.js'

// A timestamp is read from the server's ISO text into the timestamp module's value, and sent as text
// its input reads alike under every setting. It is apart from the other codecs because the
// timestamp module loads part of the evaluator.
export function decodeTimestamp(value: string | null): Timestamp | null {
  if (value === null) return null
  const read = makeStoredTimestampValue(readTimestamp(value, 'timestamp', false))
  if (read.kind !== 'Value') throw new Error('The server sent a timestamp it does not hold')
  return timestampOfPayload(read.value)
}
export function encodeTimestamp(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Timestamp)) return encodeInvalid(name, 'timestamp')
  return value.isFinite
    ? serverTimestamp(timestampFields(timestampPayload(value)), '')
    : value.toString()
}
// Why timestamp input refuses a timestamp, or null where it does not. The server holds the first moment after the
// range its input reads, and a few days before it.
export function timestampRefusal(value: unknown): string | null {
  value = plainValue(value)
  if (!(value instanceof Timestamp) || !value.isFinite) return null
  const count = timestampPayload(value)
  return count < -211813488000000000n || count >= 9223371331200000000n
    ? 'timestamp out of range: "' + encodeTimestamp(value, '') + '"'
    : null
}
// The evaluator's value of a timestamp, which holds its payload as it is, and the timestamp of a
// payload.
export const isTimestamp = (value: unknown): value is Timestamp => value instanceof Timestamp
export const wrapTimestamp = (value: Timestamp): TimestampValue => ({
  kind: 'Value',
  value: timestampPayload(value),
})
export function unwrapTimestamp(count: bigint): Timestamp {
  return timestampOfPayload(count)
}
// The evaluator's value of an expression's parameter, for a timestamp its input refuses the failure
// the server reads it with.
export function receivedTimestamp(value: unknown, name: string): TimestampValue {
  value = plainValue(value)
  if (value === null || value === undefined) return timestampNull()
  if (!isTimestamp(value)) return encodeInvalid(name, 'timestamp')
  const refused = timestampRefusal(value)
  return refused === null
    ? wrapTimestamp(value)
    : { kind: 'Error', value: { state: Number.parseInt('22008', 36), message: refused } }
}
