import { aclitemNull, makeTextValue, type AclitemValue } from './evaluator/checkruntime/values.js'
import { aclitemFromTextEncoding } from './evaluator/pg_catalog/aclitem.js'
import { Aclitem, aclitemHeld, aclitemOfText } from './aclitem.js'
import { encodeInvalid, encodeText, plainValue } from './codecs.js'
import type { ServerEncoding, Settings } from './settings.js'
import { convertString, encodingArgument } from './text-encoding.js'

// An aclitem is read into a value that keeps the server's text and the settings its reader needs, and is
// sent as its text. What reads and sends one calls nothing that parses it, so that a bundle of a program
// that does no more leaves the evaluator's part out.

export function decodeAclitem(value: string | null, settings?: Settings): Aclitem | null {
  return value === null ? null : aclitemOfText(value, settings)
}
export function encodeAclitem(
  value: unknown,
  name: string,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isAclitem(value) ? encodeText(value.toString(), name) : encodeInvalid(name, 'aclitem')
}
export const isAclitem = (value: unknown): value is Aclitem => value instanceof Aclitem
// The encoding a value carries, or undefined where it has none.
export const aclitemEncoding = (value: Aclitem): ServerEncoding | undefined =>
  aclitemHeld(value).settings.serverEncoding

const read = (text: string, limit: number, encoding: number): AclitemValue => {
  const converted = convertString(text, 'UTF8')
  return converted.kind === 'Refused'
    ? { kind: 'Error', value: converted.value }
    : aclitemFromTextEncoding(makeTextValue(text), limit, encoding)
}
// The evaluator's value of an aclitem, read of its text once: the error of the server's input where the
// text is none, and unknown where it names a role, which only the server knows.
export const wrapAclitem = (value: Aclitem): AclitemValue => {
  const held = aclitemHeld(value)
  const { serverEncoding, maxIdentifierBytes } = held.settings
  return (held.read ??= read(
    held.text,
    maxIdentifierBytes?.value ?? -1,
    encodingArgument(serverEncoding?.value ?? false),
  ))
}
// The same under the settings of a check, which hold where they are not the value's own.
export const wrapAclitemUnder = (
  value: Aclitem,
  limit: number,
  encoding: ServerEncoding['value'] | boolean,
): AclitemValue => {
  const { serverEncoding, maxIdentifierBytes } = aclitemHeld(value).settings
  const own =
    encodingArgument(encoding) === encodingArgument(serverEncoding?.value ?? false) &&
    limit === (maxIdentifierBytes?.value ?? -1)
  return own ? wrapAclitem(value) : read(value.toString(), limit, encodingArgument(encoding))
}
