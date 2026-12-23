import {
  float8Number,
  makeFloat8Value,
  type SqlError as EvaluatorError,
  type TextValue,
} from './evaluator/checkruntime/values.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'
import { UnansweredError } from './unanswered.js'

// What the geometric types do alike with the evaluator's payloads and answers.

type Answer<P> =
  | { readonly kind: 'Unknown' | 'Unimplemented' | 'Null' | 'NonNull' }
  | { readonly kind: 'Value'; readonly value: P }
  | { readonly kind: 'Error'; readonly value: EvaluatorError }

// The value a constructor or a parser makes, or the server's refusal. A value the evaluator leaves
// undecided is unanswered: a text whose number turns on the server's C library, or a value past
// the lengths the evaluator reads.
export const geometryResult = <P, V>(
  type: string,
  read: Answer<P>,
  of: (payload: P) => V,
): Result<V, SqlError> => {
  if (read.kind === 'Unknown')
    throw new UnansweredError(
      type,
      "The server's C library decides how it reads a hexadecimal number, or a NaN with a sign or a payload.",
    )
  if (read.kind === 'Unimplemented')
    throw new UnansweredError(type, 'The value is longer than the evaluator reads.')
  return result(read, of)
}
export const geometryText = (text: TextValue): string => {
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a geometric value')
  return text.value
}
export const textArgument = (text: string, type: string): string => {
  if (typeof text !== 'string') throw new TypeError('A ' + type + ' is parsed from a string')
  return text
}
export const coordinate = (value: number, name: string): number => {
  if (typeof value !== 'number') throw new TypeError('The ' + name + ' is a number')
  return value
}
// The evaluator holds a coordinate as the bits of its float8. JavaScript keeps no NaN's bits, so a
// payload that holds one has no known bits on the wire.
export const bitsOf = (value: number): bigint => {
  const bits = makeFloat8Value(value)
  if (bits.kind !== 'Value') throw new Error('The evaluator read no bits of a number')
  return bits.value
}
export const numberOf = (bits: bigint): number => float8Number(bits)
export const wireKnown = (...coordinates: readonly number[]): boolean =>
  !coordinates.some(Number.isNaN)
// The comparison and arithmetic operators would act on the text.
export const primitive = (hint: string, type: string, text: () => string): string => {
  if (hint !== 'string') throw new TypeError('A ' + type + ' has no operators')
  return text()
}
