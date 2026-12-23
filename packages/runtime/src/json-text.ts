import {
  jsonbFromOutputText,
  jsonbFromTextContext,
  jsonbToText,
  makeJsonValue,
  makeTextValue,
  type JsonbPayload,
  type JsonbValue,
  type JsonPayload,
  type JsonValue as EvaluatorJson,
} from './evaluator/checkruntime/values.js'
import { jsonFromText } from './evaluator/pg_catalog/json_core.js'
import { jsonbKeyText, jsonbSentValue, jsonSentValue } from './evaluator/pg_catalog/json_held.js'
import { jsonbTextContext } from './evaluator/pg_catalog/jsonb_extract.js'
import { jsonbEqTfah } from './evaluator/pg_catalog/jsonb_relations.js'
import {
  Json,
  Jsonb,
  jsonbHeld,
  jsonbOf,
  jsonHeld,
  jsonOf,
  type HeldJson,
  type JsonValue,
} from './json.js'
import { refusal } from './pg/refusal.js'
import { SqlError, type Result } from './queryable.js'
import {
  expectSameEncoding,
  isUtf8,
  settledEncoding,
  undecidedEncoding,
} from './server-encoding.js'
import type { ServerEncoding, Settings } from './settings.js'
import { databaseCollation } from './text-arguments.js'
import { convertString } from './text-encoding.js'
import { UnansweredError } from './unanswered.js'

// What reads, prints and compares the documents of json and jsonb values, which holds the evaluator's
// parser and its tree.

export type JsonResult<T = JsonValue> = Result<Json<T>, SqlError>
export type JsonbResult<T = JsonValue> = Result<Jsonb<T>, SqlError>

const malformed = (type: string): Error => new Error('The server sent text that is no ' + type)

const printed = (value: JsonbPayload): string => {
  const text = jsonbTextContext({ kind: 'Value', value }, true)
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a jsonb value')
  return text.value
}

// The evaluator's document of a value, read of the text once.
export function jsonPayload(value: Json<unknown>): JsonPayload {
  const held = jsonHeld(value)
  if (held.payload === undefined) {
    const read = makeJsonValue(held.text!)
    if (read.kind !== 'Value') throw malformed('json')
    held.payload = read.value
  }
  return held.payload
}
export function jsonbPayload(value: Jsonb<unknown>): JsonbPayload {
  const held = jsonbHeld(value)
  if (held.payload === undefined) {
    const read = jsonbFromOutputText(makeTextValue(held.text!))
    if (read.kind !== 'Value') throw malformed('jsonb')
    held.payload = read.value
  }
  return held.payload
}

// A value as the server reads the text it is sent as: unknown where its stack decides.
const surely = <Payload>(
  held: HeldJson<Payload>,
  payload: Payload,
  sent: (payload: Payload) => { readonly kind: string },
): { readonly kind: 'Value'; readonly value: Payload } | { readonly kind: 'Unknown' } =>
  (held.sure ??= sent(payload).kind === 'Value')
    ? { kind: 'Value', value: payload }
    : { kind: 'Unknown' }
export const sentJson = (value: Json<unknown>): EvaluatorJson =>
  surely(jsonHeld(value), jsonPayload(value), jsonSentValue)
export const sentJsonb = (value: Jsonb<unknown>): JsonbValue =>
  surely(jsonbHeld(value), jsonbPayload(value), jsonbSentValue)

// The value of a document the evaluator made.
export const jsonOfPayload = (payload: JsonPayload): Json<unknown> =>
  jsonOf({ text: payload.source, payload, encoding: undefined })
export const jsonbOfPayload = (payload: JsonbPayload): Jsonb<unknown> =>
  jsonbOf({ text: undefined, payload, print: printed, encoding: undefined })

const serverDecides = (type: string, what: string): UnansweredError =>
  new UnansweredError(type, `The server's ${what}.`)

export const parsedJson = (settings: Settings, text: string): JsonResult<never> => {
  const settled = settledEncoding('json', settings, text)
  if ('error' in settled) return { ok: false, error: settled.error }
  const read = jsonFromText(makeTextValue(text))
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  if (read.kind !== 'Value')
    throw serverDecides(
      'json',
      'stack and memory decide whether it reads a document so deep or so large',
    )
  return {
    ok: true,
    value: jsonOf({ text, payload: read.value, encoding: settled.encoding, sure: true }),
  }
}

// `escapes` tells whether an escape beyond ASCII is one the serialiser wrote of a character it was
// given, rather than one the server converts to its encoding.
export const parsedJsonb = (
  settings: Settings,
  text: string,
  escapes: boolean,
): JsonbResult<never> => {
  const settled = settledEncoding('jsonb', settings, text)
  if ('error' in settled) return { ok: false, error: settled.error }
  const { encoding } = settled
  const given = makeTextValue(text)
  const read = jsonbFromTextContext(given, escapes || isUtf8(encoding))
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  if (read.kind !== 'Value') {
    if (!escapes && !isUtf8(encoding)) {
      const under = jsonbFromTextContext(given, true)
      if (under.kind === 'Value' || under.kind === 'Error')
        throw undecidedEncoding('jsonb', encoding)
    }
    throw serverDecides(
      'jsonb',
      'stack and memory decide whether it reads a document so deep or so large',
    )
  }
  if (encoding.value !== 'UTF8') {
    const refused = heldElsewhere(read.value, encoding)
    if (refused !== undefined) return { ok: false, error: refused }
  }
  return {
    ok: true,
    value: jsonbOf({
      text: undefined,
      payload: read.value,
      print: printed,
      encoding,
      collation: databaseCollation(settings),
      sure: true,
    }),
  }
}

// What a server of another encoding than UTF8 refuses of a document, which has no byte for one of its
// characters. One of LATIN1 has keys beyond ASCII in an order of its own, which is not written here.
function heldElsewhere(value: JsonbPayload, encoding: ServerEncoding): SqlError | undefined {
  if (encoding.value === 'LATIN1' && jsonbToText({ kind: 'Value', value }).kind !== 'Value')
    throw undecidedEncoding('jsonb', encoding)
  const converted = convertString(printed(value), encoding.value)
  return converted.kind === 'Refused' ? refusal(converted.value) : undefined
}

const unserialised = (reason: string, cause?: unknown): SqlError =>
  new SqlError('22023', `a value has no JSON document: ${reason}`, undefined, undefined, cause)

/** Carries a refusal out of the serialiser, which calls what finds it. */
class Unserialised extends Error {}

// The text of a value as JSON.stringify writes it, which refuses what that would change without a
// word: a number that is not finite, and an array element with no document, which it writes as null.
export function serialised(
  value: unknown,
): { readonly text: string } | { readonly error: SqlError } {
  const read = function (this: unknown, key: string, item: unknown): unknown {
    const given: unknown = (this as Record<string, unknown>)[key]
    if ((typeof item === 'number' || item instanceof Number) && !Number.isFinite(Number(item)))
      throw new Unserialised(`${Number(item)} is no JSON number`)
    if (given instanceof Date && Number.isNaN(given.getTime()) && item === null)
      throw new Unserialised('a Date holds no time')
    if (
      Array.isArray(this) &&
      (item === undefined || typeof item === 'function' || typeof item === 'symbol')
    )
      throw new Unserialised(
        `an array element is ${item === undefined ? 'undefined' : `a ${typeof item}`}`,
      )
    return item
  }
  try {
    const text = JSON.stringify(value, read) as string | undefined
    return text === undefined
      ? { error: unserialised(value === undefined ? 'it is undefined' : `it is a ${typeof value}`) }
      : { text }
  } catch (error) {
    if (error instanceof RangeError)
      throw new UnansweredError(
        'JSON.stringify',
        `The JavaScript engine does not write a document so deep or so large: ${error.message}.`,
      )
    return {
      error: unserialised(
        error instanceof Error ? error.message : String(error),
        error instanceof Unserialised ? undefined : error,
      ),
    }
  }
}

/**
 * The json value of a JavaScript value, as `JSON.stringify` writes it: a property that is `undefined`
 * is left out.
 *
 * What has no JSON document is refused with the code `22023`: `undefined`, a function, a bigint, a
 * cycle, and what `JSON.stringify` would write as `null`, which is a number that is not finite and an
 * array element that is `undefined`. A character the server's encoding lacks is refused with the
 * server's error. The settings' `serverEncoding` must be known: otherwise the call throws an
 * `UnansweredError`, as it does for a document nested deeper than 500 levels, which a server may
 * refuse to read.
 */
export const json = <T = JsonValue>(settings: Settings, value: T): JsonResult<T> => {
  const written = serialised(value)
  return 'error' in written
    ? { ok: false, error: written.error }
    : parsedJson(settings, written.text)
}

/**
 * The json value of a text, which is kept as written: its spaces, the order of its keys, a key given
 * twice and how a number is spelled.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known: otherwise the call throws an `UnansweredError`, as it does for a
 * document nested deeper than 500 levels, which a server may refuse to read.
 */
export const parseJson = (settings: Settings, value: string): JsonResult =>
  parsedJson(settings, value)

/**
 * The jsonb value of a JavaScript value, as `JSON.stringify` writes it: a property that is `undefined`
 * is left out.
 *
 * What `pg.json` refuses is refused, and what the server's jsonb refuses beside: a string with the
 * character U+0000 or half of a surrogate pair. The settings' `serverEncoding` must be known: otherwise
 * the call throws an `UnansweredError`, as it does under `LATIN1` for a key beyond ASCII beside another,
 * and for a document nested deeper than 500 levels. The value takes the database's default collation
 * from the settings where they have it.
 */
export const jsonb = <T = JsonValue>(settings: Settings, value: T): JsonbResult<T> => {
  const written = serialised(value)
  return 'error' in written
    ? { ok: false, error: written.error }
    : parsedJsonb(settings, written.text, true)
}

/**
 * The jsonb value of a text, read as `jsonb` input reads it: of a key given twice the last is kept,
 * and a number keeps every digit.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known, and `UTF8` for an escape beyond ASCII such as `\u00e9`: otherwise the
 * call throws an `UnansweredError`, as it does under `LATIN1` for a key beyond ASCII beside another, and
 * for a document nested deeper than 500 levels. The value takes the database's default collation from
 * the settings where they have it.
 */
export const parseJsonb = (settings: Settings, value: string): JsonbResult =>
  parsedJsonb(settings, value, false)

const expectJsonb = (name: string, value: Jsonb<unknown>): void => {
  if (!(value instanceof Jsonb)) throw new TypeError(name + ' takes jsonb values')
}

/**
 * Whether two values are equal, as the server's `=` tells: a number is compared by its value, so that
 * `1.0` equals `1.00`, and keys in any order. Values of two server encodings throw an
 * `UnansweredError`.
 */
export const jsonbEquals = (left: Jsonb<unknown>, right: Jsonb<unknown>): boolean => {
  expectJsonb('pg.jsonbEquals', left)
  expectJsonb('pg.jsonbEquals', right)
  const [a, b] = [jsonbHeld(left), jsonbHeld(right)]
  expectSameEncoding('jsonb_eq', a.encoding, b.encoding)
  if (a.text !== undefined && a.text === b.text) return true
  const equal = jsonbEqTfah(
    { kind: 'Value', value: jsonbPayload(left) },
    { kind: 'Value', value: jsonbPayload(right) },
  )
  if (equal.kind !== 'Value') throw new Error('The evaluator left a jsonb comparison undecided')
  return equal.value
}

/** A string two values share exactly when they are equal, for a Map or a Set. */
export const jsonbKey = (value: Jsonb<unknown>): string => {
  expectJsonb('pg.jsonbKey', value)
  const key = jsonbKeyText(jsonbPayload(value))
  if (key.kind !== 'Value') throw new Error('The evaluator wrote no key for a jsonb value')
  return key.value
}
