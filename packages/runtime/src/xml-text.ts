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
import { UnansweredError } from './unanswered.js'
import { Xml, xmlKnownDocument, xmlNoteDocument, xmlOfText, xmlText } from './xml.js'

// What reads and prints the text of an xml value, which holds the evaluator's parser and printer.

export type XmlResult = Result<Xml, SqlError>

const wrapped = (value: string): XmlValue => ({ kind: 'Value', value })

const printed = (value: string): string => {
  const text = xmlToOutputText(wrapped(value))
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for an xml value')
  return text.value
}

// A document whose declaration names an encoding that not every build of the XML library knows, or that
// begins with a byte order mark, which not every version takes.
const libraryDecides = (name: string): UnansweredError =>
  new UnansweredError(
    name,
    "The server's XML library decides whether it takes the text: it may refuse the encoding the declaration names, or a byte order mark.",
  )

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
  throw libraryDecides('xml')
}

/**
 * The document of a text, read as `XMLPARSE(DOCUMENT …)` reads it: one element, with comments and
 * processing instructions beside it. The text is kept as written.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known: otherwise the call throws an `UnansweredError`, as it does where the
 * server's XML library may refuse the text: for a byte order mark it begins with, or for the encoding
 * its declaration names, unless that is `UTF-8`, `UTF-16`, `ISO-8859-1` or `US-ASCII`.
 */
export const xmlDocument = (settings: Settings, value: string): XmlResult =>
  parsed(settings, value, true)

/**
 * The content of a text, read as `XMLPARSE(CONTENT …)` reads it: elements and text side by side, or
 * nothing, and a document too. The text is kept as written.
 *
 * What the server refuses is refused with its error, without the parser's detail. The settings'
 * `serverEncoding` must be known: otherwise the call throws an `UnansweredError`. A declaration may name
 * any encoding, unless the text has a DOCTYPE, which is read as `xmlDocument` reads it. A byte order
 * mark is text.
 */
export const xmlContent = (settings: Settings, value: string): XmlResult =>
  parsed(settings, value, false)

// Whether a value is a document, or undefined where the server's XML library decides.
const documentAnswer = (value: Xml): boolean | undefined => {
  const known = xmlKnownDocument(value)
  if (known !== undefined) return known
  const document = xmlIsDocumentContext(wrapped(xmlText(value)), true)
  if (document.kind !== 'Value') return undefined
  xmlNoteDocument(value, document.value)
  return document.value
}

/**
 * Whether a value is one document, as the server's `IS DOCUMENT` tells. Throws an `UnansweredError`
 * where the server's XML library may refuse the text, as `xmlDocument` does.
 */
export const xmlIsDocument = (value: Xml): boolean => {
  if (!(value instanceof Xml)) throw new TypeError('pg.xmlIsDocument takes an xml value')
  const document = documentAnswer(value)
  if (document === undefined) throw libraryDecides('IS DOCUMENT')
  return document
}

// The value of a stored text the evaluator made.
export const xmlOfPayload = (text: string): Xml => xmlOfText(text, printed, undefined)

// The error a session whose `xmloption` is `document` reads a value with that is none, or `library`
// where the server's XML library decides whether it is one.
export function xmlDocumentRefusal(value: Xml): EvaluatorError | 'library' | undefined {
  const document = documentAnswer(value)
  if (document === undefined) return 'library'
  if (document) return undefined
  const read = xmlFromTextContext(makeTextValue(xmlText(value)), 1, true)
  if (read.kind !== 'Error') throw new Error('The evaluator read an xml content as a document')
  return read.value
}
