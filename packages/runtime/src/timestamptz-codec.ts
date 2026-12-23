import {
  makeStoredTimestamptzValue,
  timestamptzNull,
  type TimestamptzValue,
} from './evaluator/checkruntime/values.js'
import { timestampFields } from './evaluator/pg_catalog/timestamp_fields.js'
import { encodeInvalid, plainValue, readTimestamp, serverTimestamp } from './codecs.js'
import { Timestamptz, timestamptzOfPayload, timestamptzPayload } from './timestamptz.js'

// A timestamptz is read from the server's ISO text into the timestamptz module's value, and sent as text
// its input reads alike under every setting. It is apart from the other codecs because the
// timestamptz module loads part of the evaluator.
export function decodeTimestamptz(value: string | null): Timestamptz | null {
  if (value === null) return null
  const read = makeStoredTimestamptzValue(readTimestamp(value, 'timestamptz', true))
  if (read.kind !== 'Value') throw new Error('The server sent a timestamptz it does not hold')
  return timestamptzOfPayload(read.value)
}
export function encodeTimestamptz(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Timestamptz)) return encodeInvalid(name, 'timestamptz')
  return value.isFinite
    ? serverTimestamp(timestampFields(timestamptzPayload(value)), '+00')
    : value.toString()
}
// Why timestamptz input refuses a timestamptz, or null where it does not. The server holds the first moment after
// the range its input reads.
export function timestamptzRefusal(value: unknown): string | null {
  value = plainValue(value)
  if (!(value instanceof Timestamptz) || !value.isFinite) return null
  const count = timestamptzPayload(value)
  return count < -211813488000000000n || count >= 9223371331200000000n
    ? 'timestamp out of range: "' + encodeTimestamptz(value, '') + '"'
    : null
}
// The evaluator's value of a timestamptz, which holds its payload as it is, and the timestamptz of a
// payload.
export const isTimestamptz = (value: unknown): value is Timestamptz => value instanceof Timestamptz
export const wrapTimestamptz = (value: Timestamptz): TimestamptzValue => ({
  kind: 'Value',
  value: timestamptzPayload(value),
})
export function unwrapTimestamptz(count: bigint): Timestamptz {
  return timestamptzOfPayload(count)
}
// The evaluator's value of an expression's parameter, for a timestamptz its input refuses the failure
// the server reads it with.
export function receivedTimestamptz(value: unknown, name: string): TimestamptzValue {
  value = plainValue(value)
  if (value === null || value === undefined) return timestamptzNull()
  if (!isTimestamptz(value)) return encodeInvalid(name, 'timestamptz')
  const refused = timestamptzRefusal(value)
  return refused === null
    ? wrapTimestamptz(value)
    : { kind: 'Error', value: { state: Number.parseInt('22008', 36), message: refused } }
}
