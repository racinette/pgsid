import { makeTextValue, type JsonpathPayload } from './evaluator/checkruntime/values.js'
import { jsonpathFromEncodedText } from './evaluator/pg_catalog/jsonpath_input.js'
import { jsonpathToText } from './evaluator/pg_catalog/jsonpath_output.js'
import { jsonpathFromCoercedSourceUtf8 } from './evaluator/pg_catalog/jsonpath_value.js'
import { jsonpathHeld, jsonpathOf, type Jsonpath } from './jsonpath.js'
import { refusal } from './pg/refusal.js'
import type { Result, SqlError } from './queryable.js'
import { isUtf8, settledEncoding, undecidedEncoding } from './server-encoding.js'
import type { Settings } from './settings.js'
import { encodingArgument } from './text-encoding.js'
import { UnansweredError } from './unanswered.js'

// What reads and prints the path of a jsonpath, which holds the evaluator's parser and its regular
// expressions.

export type JsonpathResult = Result<Jsonpath, SqlError>

const printed = (value: JsonpathPayload): string => {
  const text = jsonpathToText({ kind: 'Value', value })
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a jsonpath')
  return text.value
}

/**
 * The path of a text, read as `jsonpath` input reads it. The server keeps a normal form, which
 * `toString` gives. What it refuses is refused with its error.
 *
 * The settings' `serverEncoding` must be known. An `UnansweredError` is thrown otherwise; where another
 * encoding than `UTF8` decides a path beyond ASCII: one with a backslash, and under `SQL_ASCII` one with
 * a `like_regex` without the flag `q`; and where the database's locale decides whether a `like_regex` is
 * valid: one of a character beyond ASCII that may be white space in expanded syntax, or a digit after
 * `{`.
 */
export const jsonpath = (settings: Settings, text: string): JsonpathResult => {
  const settled = settledEncoding('jsonpath', settings, text)
  if ('error' in settled) return { ok: false, error: settled.error }
  const { encoding } = settled
  const value = jsonpathFromEncodedText(makeTextValue(text), encodingArgument(encoding.value))
  if (value.kind === 'Value')
    return {
      ok: true,
      value: jsonpathOf({ text: undefined, payload: value.value, print: printed, encoding }),
    }
  if (value.kind === 'Error') return { ok: false, error: refusal(value.value) }
  if (value.kind === 'Unimplemented')
    throw new UnansweredError('jsonpath', 'The evaluator does not compile its regular expression.')
  if (isUtf8(encoding))
    throw new UnansweredError(
      'jsonpath',
      "The database's locale decides whether its like_regex is valid.",
    )
  throw undecidedEncoding('jsonpath', encoding)
}

// The evaluator's path of a value, read of the text the server printed once.
export function jsonpathPayload(value: Jsonpath): JsonpathPayload {
  const held = jsonpathHeld(value)
  if (held.payload === undefined) {
    const read = jsonpathFromCoercedSourceUtf8(makeTextValue(held.text!))
    if (read.kind !== 'Value') throw new Error('The server sent text that is no jsonpath')
    held.payload = read.value
  }
  return held.payload
}
export const jsonpathOfPayload = (payload: JsonpathPayload): Jsonpath =>
  jsonpathOf({ text: undefined, payload, print: printed, encoding: undefined })
