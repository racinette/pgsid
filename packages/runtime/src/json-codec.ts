import {
  jsonbNull,
  jsonbUnknown,
  jsonNull,
  jsonUnknown,
  type JsonbPayload,
  type JsonbValue,
  type JsonPayload,
  type JsonValue as EvaluatorJson,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Json, Jsonb, jsonbHeld, jsonbOf, jsonHeld, jsonOf } from './json.js'
import { jsonbOfPayload, jsonOfPayload, sentJson, sentJsonb } from './json-text.js'
import type { ServerEncoding, Settings } from './settings.js'
import { databaseCollation } from './text-arguments.js'

// A json or jsonb value is read into one that keeps the server's text and the encoding the connection's
// settings have, a jsonb the database's default collation too, and is sent as its text. What reads and
// sends one calls nothing that parses it, so that a bundle of a program that does no more leaves the
// evaluator's part out.

export function decodeJson(value: string | null, settings?: Settings): Json<unknown> | null {
  return value === null
    ? null
    : jsonOf({ text: value, payload: undefined, encoding: settings?.serverEncoding })
}
export function decodeJsonb(value: string | null, settings?: Settings): Jsonb<unknown> | null {
  return value === null
    ? null
    : jsonbOf({
        text: value,
        payload: undefined,
        encoding: settings?.serverEncoding,
        collation: settings && databaseCollation(settings),
      })
}
export function encodeJson(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isJson(value) ? value.toString() : encodeInvalid(name, 'json')
}
export function encodeJsonb(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isJsonb(value) ? value.toString() : encodeInvalid(name, 'jsonb')
}

export const isJson = (value: unknown): value is Json<unknown> => value instanceof Json
export const isJsonb = (value: unknown): value is Jsonb<unknown> => value instanceof Jsonb

// The encoding a value carries, or undefined where it was read without one.
export const jsonEncoding = (value: Json<unknown>): ServerEncoding | undefined =>
  jsonHeld(value).encoding
export const jsonbEncoding = (value: Jsonb<unknown>): ServerEncoding | undefined =>
  jsonbHeld(value).encoding

// A value as the server reads the text it is sent as, unknown where its stack decides.
export { sentJson, sentJsonb }

export const unwrapJson = (payload: JsonPayload): Json<unknown> => jsonOfPayload(payload)
export const unwrapJsonb = (payload: JsonbPayload): Jsonb<unknown> => jsonbOfPayload(payload)
// The evaluator's value of an expression's parameter, unknown where its text is beyond ASCII and the
// server's encoding is not known to be UTF8, in which the evaluator reads it.
const readable = (value: Json<unknown> | Jsonb<unknown>, serverUtf8: boolean): boolean =>
  serverUtf8 || /^[\u0001-\u007f]*$/u.test(value.toString())
export function receivedJson(value: unknown, name: string, serverUtf8: boolean): EvaluatorJson {
  value = plainValue(value)
  if (value === null || value === undefined) return jsonNull()
  if (!isJson(value)) return encodeInvalid(name, 'json')
  return readable(value, serverUtf8) ? sentJson(value) : jsonUnknown()
}
export function receivedJsonb(value: unknown, name: string, serverUtf8: boolean): JsonbValue {
  value = plainValue(value)
  if (value === null || value === undefined) return jsonbNull()
  if (!isJsonb(value)) return encodeInvalid(name, 'jsonb')
  return readable(value, serverUtf8) ? sentJsonb(value) : jsonbUnknown()
}
