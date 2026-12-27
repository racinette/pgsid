import { encodeInvalid, plainValue } from './codecs.js'
import { externalOfSent, isExternal, type External } from './external.js'

// A value of a type pgsid knows nothing of is read as the text the server sent, and sent as that text.

export function decodeExternal<Name extends string>(
  value: string | null,
  type: Name,
): External<Name> | null {
  return value === null ? null : externalOfSent(type, value)
}
export function encodeExternal(value: unknown, type: string, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isExternal(value, type) ? value.text : encodeInvalid(name, type)
}
