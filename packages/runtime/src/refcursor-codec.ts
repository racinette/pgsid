import { encodeInvalid, encodeText, plainValue } from './codecs.js'
import { Refcursor, refcursor } from './refcursor.js'

// A refcursor is exchanged as its name.

export function decodeRefcursor(value: string | null): Refcursor | null {
  return value === null ? null : refcursor(value)
}
export function encodeRefcursor(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isRefcursor(value) ? encodeText(value.name, name) : encodeInvalid(name, 'refcursor')
}
export const isRefcursor = (value: unknown): value is Refcursor => value instanceof Refcursor
