import { xmlNull, type XmlValue } from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import type { Settings } from './settings.js'
import { Xml, xmlEncoding, xmlOfText, xmlText } from './xml.js'
import { xmlDocumentRefusal, xmlOfPayload } from './xml-text.js'

// An xml value is read into one that keeps the server's text and the encoding the connection's
// settings have, and sent as the text it holds. What reads and sends one calls nothing that parses or
// prints xml, so that a bundle of a program that does no more leaves the evaluator's part out.

export function decodeXml(value: string | null, settings?: Settings): Xml | null {
  return value === null ? null : xmlOfText(value, value, settings?.serverEncoding)
}
export function encodeXml(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!isXml(value)) return encodeInvalid(name, 'xml')
  return xmlText(value)
}

const xmlPayload = (value: Xml): XmlValue => ({ kind: 'Value', value: xmlText(value) })

export const isXml = (value: unknown): value is Xml => value instanceof Xml
// The encoding a value carries, or undefined where it was read without one, and the text it is sent as.
export { xmlEncoding, xmlText }

// A value as a session of the `xmloption` given reads its text: refused where the option is
// `document` and the value is none; or what decides that, the `option` where it is not known, or the
// server's XML `library`. The text is not parsed again.
export const sentXml = (
  value: Xml,
  option: 'document' | 'content' | undefined,
): XmlValue | 'option' | 'library' => {
  const refused = option === 'content' ? undefined : xmlDocumentRefusal(value)
  if (refused === undefined) return xmlPayload(value)
  if (refused === 'library') return 'library'
  return option === undefined ? 'option' : { kind: 'Error', value: refused }
}

// The value of a text the server stores.
export const unwrapXml = (payload: string): Xml => xmlOfPayload(payload)
// The evaluator's value of an expression's parameter.
export function receivedXml(value: unknown, name: string): XmlValue {
  value = plainValue(value)
  if (value === null || value === undefined) return xmlNull()
  return isXml(value) ? xmlPayload(value) : encodeInvalid(name, 'xml')
}
