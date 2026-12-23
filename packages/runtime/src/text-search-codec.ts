import {
  tsqueryNull,
  tsvectorNull,
  type SqlError as EvaluatorError,
  type TsqueryPayload,
  type TsqueryValue,
  type TsvectorPayload,
  type TsvectorValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import type { Settings } from './settings.js'
import {
  Tsquery,
  tsqueryEncoding,
  tsqueryOfPayload,
  tsqueryOfServerText,
  tsqueryPayload,
  tsqueryRefusal,
  tsquerySentText,
} from './tsquery.js'
import {
  Tsvector,
  tsvectorEncoding,
  tsvectorOfPayload,
  tsvectorOfServerText,
  tsvectorPayload,
  tsvectorRefusal,
} from './tsvector.js'
import { UnansweredError } from './unanswered.js'

// The text search types are read into values that keep the server's text unread, with the encoding
// the connection's settings have, and sent as their text. They are apart from the other codecs
// because they load part of the evaluator.

export function decodeTsvector(value: string | null, settings?: Settings): Tsvector | null {
  return value === null ? null : tsvectorOfServerText(value, settings?.serverEncoding)
}
export function decodeTsquery(value: string | null, settings?: Settings): Tsquery | null {
  return value === null ? null : tsqueryOfServerText(value, settings?.serverEncoding)
}

export function encodeTsvector(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Tsvector)) return encodeInvalid(name, 'tsvector')
  return value.toString()
}
export function encodeTsquery(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Tsquery)) return encodeInvalid(name, 'tsquery')
  return tsquerySentText(value)
}

export const isTsvector = (value: unknown): value is Tsvector => value instanceof Tsvector
export const isTsquery = (value: unknown): value is Tsquery => value instanceof Tsquery

// The encoding a value carries, or undefined where it was read without one.
export { tsqueryEncoding, tsvectorEncoding }

// A value as the server's input reads its text: refused where the server holds the value and its
// input refuses the text, and unknown where the value's encoding leaves its text undecided.
const sent = <Payload>(
  refusal: () => EvaluatorError | undefined,
  payload: () => Payload,
):
  | { readonly kind: 'Value'; readonly value: Payload }
  | { readonly kind: 'Error'; readonly value: EvaluatorError }
  | { readonly kind: 'Unknown' } => {
  try {
    const refused = refusal()
    return refused === undefined
      ? { kind: 'Value', value: payload() }
      : { kind: 'Error', value: refused }
  } catch (error) {
    if (error instanceof UnansweredError) return { kind: 'Unknown' }
    throw error
  }
}
export const sentTsvector = (value: Tsvector): TsvectorValue =>
  sent(
    () => tsvectorRefusal(value),
    () => tsvectorPayload(value),
  )
export const sentTsquery = (value: Tsquery): TsqueryValue =>
  sent(
    () => tsqueryRefusal(value),
    () => tsqueryPayload(value),
  )

export function unwrapTsvector(payload: TsvectorPayload): Tsvector {
  return tsvectorOfPayload(payload)
}
export function unwrapTsquery(payload: TsqueryPayload): Tsquery {
  return tsqueryOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedTsvector(value: unknown, name: string): TsvectorValue {
  value = plainValue(value)
  if (value === null || value === undefined) return tsvectorNull()
  return isTsvector(value)
    ? { kind: 'Value', value: tsvectorPayload(value) }
    : encodeInvalid(name, 'tsvector')
}
export function receivedTsquery(value: unknown, name: string): TsqueryValue {
  value = plainValue(value)
  if (value === null || value === undefined) return tsqueryNull()
  return isTsquery(value)
    ? { kind: 'Value', value: tsqueryPayload(value) }
    : encodeInvalid(name, 'tsquery')
}
