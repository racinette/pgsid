import {
  internalCharNull,
  makeTextValue,
  type InternalCharValue,
} from './evaluator/checkruntime/values.js'
import { internalCharFromText } from './evaluator/pg_catalog/internal_char.js'
import { Char, charOfPayload } from './char.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { encodingArgument } from './text-encoding.js'

// The one-byte "char" is read into the value of its module and sent as its text, which is ASCII for every
// byte, so neither turns on an encoding.

export function decodeChar(value: string | null): Char | null {
  if (value === null) return null
  const read = internalCharFromText(makeTextValue(value), encodingArgument(false))
  if (read.kind !== 'Value') throw new Error('The server sent text that is no "char"')
  return charOfPayload(read.value)
}
export function encodeChar(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isChar(value) ? value.toString() : encodeInvalid(name, '"char"')
}
export const isChar = (value: unknown): value is Char => value instanceof Char
export const wrapChar = (value: Char): InternalCharValue => ({ kind: 'Value', value: value.byte })
export function unwrapChar(payload: number): Char {
  return charOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedChar(value: unknown, name: string): InternalCharValue {
  value = plainValue(value)
  if (value === null || value === undefined) return internalCharNull()
  return isChar(value) ? wrapChar(value) : encodeInvalid(name, '"char"')
}
