import {
  bitNull,
  bitFromText,
  makeTextValue,
  type BitPayload,
  type BitValue,
} from './evaluator/checkruntime/values.js'
import { Bit, bitOfPayload, bitPayload, Varbit, varbitOfPayload, varbitPayload } from './bits.js'
import { encodeInvalid, plainValue } from './codecs.js'

// A bit and a varbit are read into the bit string module's values and sent as their digits. They
// are apart from the other codecs because that module loads part of the evaluator.
const decoded = (value: string): BitPayload => {
  const read = bitFromText(makeTextValue(value))
  if (read.kind !== 'Value') throw new Error('The server sent a bit string its input does not read')
  return read.value
}
export function decodeBit(value: string | null): Bit | null {
  return value === null ? null : bitOfPayload(decoded(value))
}
export function decodeVarbit(value: string | null): Varbit | null {
  return value === null ? null : varbitOfPayload(decoded(value))
}
export function encodeBit(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Bit)) return encodeInvalid(name, 'bit')
  return value.toString()
}
export function encodeVarbit(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Varbit)) return encodeInvalid(name, 'varbit')
  return value.toString()
}
// The evaluator's value of a bit string, which holds its payload as it is, and the bit string of a
// payload.
export const isBit = (value: unknown): value is Bit => value instanceof Bit
export const isVarbit = (value: unknown): value is Varbit => value instanceof Varbit
export const wrapBit = (value: Bit): BitValue => ({ kind: 'Value', value: bitPayload(value) })
export const wrapVarbit = (value: Varbit): BitValue => ({
  kind: 'Value',
  value: varbitPayload(value),
})
export function unwrapBit(payload: BitPayload): Bit {
  return bitOfPayload(payload)
}
export function unwrapVarbit(payload: BitPayload): Varbit {
  return varbitOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedBit(value: unknown, name: string): BitValue {
  value = plainValue(value)
  if (value === null || value === undefined) return bitNull()
  return isBit(value) ? wrapBit(value) : encodeInvalid(name, 'bit')
}
export function receivedVarbit(value: unknown, name: string): BitValue {
  value = plainValue(value)
  if (value === null || value === undefined) return bitNull()
  return isVarbit(value) ? wrapVarbit(value) : encodeInvalid(name, 'varbit')
}
