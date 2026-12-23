import {
  macaddr8Null,
  macaddrNull,
  macaddr8FromText,
  macaddrFromText,
  makeTextValue,
  type MacAddress,
  type Macaddr8Value,
  type MacaddrValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Macaddr, macaddrOfPayload, macaddrPayload } from './macaddr.js'
import { Macaddr8, macaddr8OfPayload, macaddr8Payload } from './macaddr8.js'

// A macaddr and a macaddr8 are read into the values of their modules and sent as their text.
// They are apart from the other codecs because those modules load part of the evaluator.
const decoded = (read: MacaddrValue | Macaddr8Value): MacAddress => {
  if (read.kind !== 'Value')
    throw new Error('The server sent a MAC address its input does not read')
  return read.value
}
export function decodeMacaddr(value: string | null): Macaddr | null {
  return value === null ? null : macaddrOfPayload(decoded(macaddrFromText(makeTextValue(value))))
}
export function decodeMacaddr8(value: string | null): Macaddr8 | null {
  return value === null ? null : macaddr8OfPayload(decoded(macaddr8FromText(makeTextValue(value))))
}
export function encodeMacaddr(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Macaddr)) return encodeInvalid(name, 'macaddr')
  return value.toString()
}
export function encodeMacaddr8(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Macaddr8)) return encodeInvalid(name, 'macaddr8')
  return value.toString()
}
// The evaluator's value of an address, which holds its payload as it is, and the address of a
// payload.
export const isMacaddr = (value: unknown): value is Macaddr => value instanceof Macaddr
export const isMacaddr8 = (value: unknown): value is Macaddr8 => value instanceof Macaddr8
export const wrapMacaddr = (value: Macaddr): MacaddrValue => ({
  kind: 'Value',
  value: macaddrPayload(value),
})
export const wrapMacaddr8 = (value: Macaddr8): Macaddr8Value => ({
  kind: 'Value',
  value: macaddr8Payload(value),
})
export function unwrapMacaddr(payload: MacAddress): Macaddr {
  return macaddrOfPayload(payload)
}
export function unwrapMacaddr8(payload: MacAddress): Macaddr8 {
  return macaddr8OfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedMacaddr(value: unknown, name: string): MacaddrValue {
  value = plainValue(value)
  if (value === null || value === undefined) return macaddrNull()
  return isMacaddr(value) ? wrapMacaddr(value) : encodeInvalid(name, 'macaddr')
}
export function receivedMacaddr8(value: unknown, name: string): Macaddr8Value {
  value = plainValue(value)
  if (value === null || value === undefined) return macaddr8Null()
  return isMacaddr8(value) ? wrapMacaddr8(value) : encodeInvalid(name, 'macaddr8')
}
