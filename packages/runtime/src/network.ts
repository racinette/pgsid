import type { NetworkAddress, NetworkValue } from './evaluator/checkruntime/values.js'
import { networkCmp7dun, networkEqI7hn } from './evaluator/pg_catalog/network.js'
import { networkFromParts } from './evaluator/pg_catalog/network_bytes.js'
import { networkToText } from './evaluator/pg_catalog/network_output.js'
import type { SqlError, Result } from './queryable.js'
import { partRefusal, result } from './pg/results.js'

// What inet and cidr do alike with the evaluator's payload, the address and its prefix. Each has a
// module of its own, so that a bundle holding one leaves out the other's class. The evaluator
// modules named here hold what an address calls, so that reading one loads no other part of the
// evaluator.

export const wrapped = (value: NetworkAddress): NetworkValue => ({ kind: 'Value', value })
export const familyOf = (value: NetworkAddress): 4 | 6 => (value.family === 4 ? 4 : 6)
export const bytesOf = (value: NetworkAddress): Uint8Array => {
  const { word0, word1, word2, word3, word4, word5, word6, word7 } = value
  const words = [word0, word1, word2, word3, word4, word5, word6, word7]
  const bytes = new Uint8Array(value.family === 4 ? 4 : 16)
  for (let index = 0; index < bytes.length; index++)
    bytes[index] = words[index >> 1]! >> (index % 2 === 0 ? 8 : 0)
  return bytes
}
export const textOf = (value: NetworkAddress, cidr: boolean): string => {
  const text = networkToText(wrapped(value), cidr)
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a network address')
  return text.value
}
export const equal = (left: NetworkAddress, right: NetworkAddress): boolean => {
  const equal = networkEqI7hn(wrapped(left), wrapped(right))
  if (equal.kind !== 'Value') throw undecided()
  return equal.value
}
export const compared = (left: NetworkAddress, right: NetworkAddress): -1 | 0 | 1 => {
  // Only the sign: the server's difference of two bytes is its C library's.
  const order = networkCmp7dun(wrapped(left), wrapped(right), false, true)
  if (order.kind !== 'Value') throw undecided()
  return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
}
const undecided = (): Error =>
  new Error('The evaluator left a comparison of network addresses undecided')

export const parts = <V>(
  bytes: Uint8Array,
  prefix: number,
  cidr: boolean,
  made: (payload: NetworkAddress) => V,
): Result<V, SqlError> => {
  if (!(bytes instanceof Uint8Array))
    throw new TypeError("A network address's bytes are a Uint8Array")
  return partRefusal({ prefix }) ?? result(networkFromParts(bytes, prefix, cidr), made)
}
