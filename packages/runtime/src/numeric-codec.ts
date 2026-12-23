import type { NumericVar } from './evaluator/checkruntime/numeric.js'
import type { NumericValue } from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Numeric, numericOfPayload, numericOfServerText, numericPayload } from './numeric.js'

// A numeric is read into the numeric module's value, which keeps the server's text unread, and sent
// as its text. It is apart from the other codecs because the numeric module loads part of the
// evaluator.
export function decodeNumeric(value: string | null): Numeric | null {
  return value === null ? null : numericOfServerText(value)
}
export function encodeNumeric(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Numeric)) return encodeInvalid(name, 'numeric')
  return value.toString()
}
// The evaluator's value of a numeric, which holds its payload as it is, and the numeric of a
// payload.
export const isNumeric = (value: unknown): value is Numeric => value instanceof Numeric
export const wrapNumeric = (value: Numeric): NumericValue => ({
  kind: 'Value',
  value: numericPayload(value),
})
export const unwrapNumeric = (payload: NumericVar): Numeric => numericOfPayload(payload)
