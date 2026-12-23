import type {
  BoolValue,
  ByteaValue,
  Int4Value,
  MacAddress,
  TextValue,
} from './evaluator/checkruntime/values.js'

// What macaddr and macaddr8 do alike with the evaluator's payloads and answers.

export const bytesOf = (value: MacAddress, count: 6 | 8): Uint8Array => {
  const words = [value.word0, value.word1, value.word2, value.word3]
  const bytes = new Uint8Array(count)
  for (let index = 0; index < count; index++)
    bytes[index] = words[index >> 1]! >> (index % 2 === 0 ? 8 : 0)
  return bytes
}
export const textOf = (text: TextValue): string => {
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a MAC address')
  return text.value
}
export const equality = (equal: BoolValue): boolean => {
  if (equal.kind !== 'Value') throw undecided()
  return equal.value
}
export const sign = (order: Int4Value): -1 | 0 | 1 => {
  if (order.kind !== 'Value') throw undecided()
  return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
}
const undecided = (): Error =>
  new Error('The evaluator left a comparison of MAC addresses undecided')
export const received = (bytes: Uint8Array): ByteaValue => {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("A MAC address's bytes are a Uint8Array")
  return { kind: 'Value', value: bytes }
}
