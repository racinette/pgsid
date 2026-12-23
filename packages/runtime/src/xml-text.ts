import {
  makeTextValue,
  type SqlError as EvaluatorError,
  type XmlValue,
} from './evaluator/checkruntime/values.js'
import {
  xmlFromTextContext,
  xmlIsDocumentContext,
  xmlToOutputText,
} from './evaluator/pg_catalog/jsonb_convert.js'
import { refusal } from './pg/refusal.js'
import type { Result, SqlError } from './queryable.js'
import { settledEncoding } from './server-encoding.js'
import type { Settings } from './settings.js'
import { Xml, xmlKnownDocument, xmlNoteDocument, xmlOfText, xmlText } from './xml.js'

// What reads and prints the text of an xml value, which holds the evaluator's parser and printer.

export type XmlResult = Result<Xml, SqlError>

const wrapped = (value: string): XmlValue => ({ kind: 'Value', value })

const printed = (value: string): string => {
  const text = xmlToOutputText(wrapped(value))
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for an xml value')
  return text.value
}

const parsed = (settings: Settings, value: string, document: boolean): XmlResult => {
  const settled = settledEncoding('xml', settings, value)
  if ('error' in settled) return { ok: false, error: settled.error }
  // Whether a text is well formed is the same in every encoding that holds it.
  const read = xmlFromTextContext(makeTextValue(value), document ? 1 : 2, true)
  if (read.kind === 'Value') {
    const made = xmlOfText(read.value, printed, settled.encoding)
    if (document) xmlNoteDocument(made, true)
    return { ok: true, value: made }
  }
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  throw new Error('The evaluator left an xml text undecided')
}

/**
 * The document of a text, read as `XMLPARSE(DOCUMENT …)` reads it: one element, with comments and
 * processing instructions beside it. The text is kept as written.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known: otherwise the call throws an `UnansweredError`.
 */
export const xmlDocument = (settings: Settings, value: string): XmlResult =>
  parsed(settings, value, true)

/**
 * The content of a text, read as `XMLPARSE(CONTENT …)` reads it: elements and text side by side, or
 * nothing, and a document too. The text is kept as written.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known: otherwise the call throws an `UnansweredError`.
 */
export const xmlContent = (settings: Settings, value: string): XmlResult =>
  parsed(settings, value, false)

/** Whether a value is one document, as the server's `IS DOCUMENT` tells. */
export const xmlIsDocument = (value: Xml): boolean => {
  if (!(value instanceof Xml)) throw new TypeError('pg.xmlIsDocument takes an xml value')
  const known = xmlKnownDocument(value)
  if (known !== undefined) return known
  const document = xmlIsDocumentContext(wrapped(xmlText(value)), true)
  if (document.kind !== 'Value')
    throw new Error('The evaluator left undecided whether an xml value is a document')
  xmlNoteDocument(value, document.value)
  return document.value
}

// The value of a stored text the evaluator made.
export const xmlOfPayload = (text: string): Xml => xmlOfText(text, printed, undefined)

// The error a session whose `xmloption` is `document` reads a value with that is none.
export function xmlDocumentRefusal(value: Xml): EvaluatorError | undefined {
  if (xmlIsDocument(value)) return undefined
  const read = xmlFromTextContext(makeTextValue(xmlText(value)), 1, true)
  if (read.kind !== 'Error') throw new Error('The evaluator read an xml content as a document')
  return read.value
}
