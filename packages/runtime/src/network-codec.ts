import {
  networkNull,
  makeTextValue,
  networkFromText,
  type NetworkAddress,
  type NetworkValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Cidr, cidrOfPayload, cidrPayload } from './cidr.js'
import { Inet, inetOfPayload, inetPayload } from './inet.js'

// An inet and a cidr are read into the values of their modules and sent as their text. They are
// apart from the other codecs because those modules load part of the evaluator.
const decoded = (value: string): NetworkAddress => {
  // The server's text of a cidr writes the whole address and its prefix, which inet input reads.
  const read = networkFromText(makeTextValue(value))
  if (read.kind !== 'Value') throw new Error('The server sent an address its input does not read')
  return read.value
}
export function decodeInet(value: string | null): Inet | null {
  return value === null ? null : inetOfPayload(decoded(value))
}
export function decodeCidr(value: string | null): Cidr | null {
  return value === null ? null : cidrOfPayload(decoded(value))
}
export function encodeInet(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Inet)) return encodeInvalid(name, 'inet')
  return value.toString()
}
export function encodeCidr(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Cidr)) return encodeInvalid(name, 'cidr')
  return value.toString()
}
// The evaluator's value of an address, which holds its payload as it is, and the address of a
// payload.
export const isInet = (value: unknown): value is Inet => value instanceof Inet
export const isCidr = (value: unknown): value is Cidr => value instanceof Cidr
export const wrapInet = (value: Inet): NetworkValue => ({
  kind: 'Value',
  value: inetPayload(value),
})
export const wrapCidr = (value: Cidr): NetworkValue => ({
  kind: 'Value',
  value: cidrPayload(value),
})
export function unwrapInet(payload: NetworkAddress): Inet {
  return inetOfPayload(payload)
}
export function unwrapCidr(payload: NetworkAddress): Cidr {
  return cidrOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedInet(value: unknown, name: string): NetworkValue {
  value = plainValue(value)
  if (value === null || value === undefined) return networkNull()
  return isInet(value) ? wrapInet(value) : encodeInvalid(name, 'inet')
}
export function receivedCidr(value: unknown, name: string): NetworkValue {
  value = plainValue(value)
  if (value === null || value === undefined) return networkNull()
  return isCidr(value) ? wrapCidr(value) : encodeInvalid(name, 'cidr')
}
