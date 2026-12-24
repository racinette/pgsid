import {
  jsonpathNull,
  jsonpathUnknown,
  type JsonpathPayload,
  type JsonpathValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Jsonpath, jsonpathHeld, jsonpathOf } from './jsonpath.js'
import { jsonpathOfPayload, jsonpathPayload } from './jsonpath-text.js'
import type { ServerEncoding, Settings } from './settings.js'

// A jsonpath is read into a value that keeps the server's text and the encoding the connection's settings
// have, and is sent as its text. What reads and sends one calls nothing that parses it, so that a bundle
// of a program that does no more leaves the evaluator's part out.

export function decodeJsonpath(value: string | null, settings?: Settings): Jsonpath | null {
  return value === null
    ? null
    : jsonpathOf({ text: value, payload: undefined, encoding: settings?.serverEncoding })
}
export function encodeJsonpath(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isJsonpath(value) ? value.toString() : encodeInvalid(name, 'jsonpath')
}
export const isJsonpath = (value: unknown): value is Jsonpath => value instanceof Jsonpath
// The encoding a value carries, or undefined where it was read without one.
export const jsonpathEncoding = (value: Jsonpath): ServerEncoding | undefined =>
  jsonpathHeld(value).encoding
export const wrapJsonpath = (value: Jsonpath): JsonpathValue => ({
  kind: 'Value',
  value: jsonpathPayload(value),
})
export function unwrapJsonpath(payload: JsonpathPayload): Jsonpath {
  return jsonpathOfPayload(payload)
}
// The evaluator's value of an expression's parameter, unknown where its text is beyond ASCII and the
// server's encoding is not known to be UTF8, in which the evaluator reads it.
export function receivedJsonpath(value: unknown, name: string, serverUtf8: boolean): JsonpathValue {
  value = plainValue(value)
  if (value === null || value === undefined) return jsonpathNull()
  if (!isJsonpath(value)) return encodeInvalid(name, 'jsonpath')
  return serverUtf8 || /^[\u0001-\u007f]*$/u.test(value.toString())
    ? wrapJsonpath(value)
    : jsonpathUnknown()
}
