import { encodeInvalid, plainValue } from './codecs.js'
import { ConversionError } from './queryable.js'

// A label is exchanged as its text. The labels are those the type had when the code was generated.

/** The label the server sent, which is one the code was generated with. */
export function decodeEnum(
  value: string | null,
  type: string,
  labels: readonly string[],
): string | null {
  if (value === null || labels.includes(value)) return value
  throw new ConversionError(
    'A value cannot be read: ' +
      JSON.stringify(value) +
      ' is not among the labels ' +
      type +
      ' had when this code was generated, which must be generated again',
  )
}
export function encodeEnum(
  value: unknown,
  type: string,
  labels: readonly string[],
  name: string,
): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return typeof value === 'string' && labels.includes(value) ? value : encodeInvalid(name, type)
}
