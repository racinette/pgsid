import {
  convertClientText,
  textEncodingLatin1,
  textEncodingSqlAscii,
  textEncodingUnknown,
  textEncodingUtf8,
  type TextConversion,
} from './evaluator/checkruntime/text_encoding.js'
import { refusal } from './pg/refusal.js'
import type { ServerEncoding } from './settings.js'

// The server's encoding as the evaluator takes it, from the setting's value, or true for UTF8 and
// false for one that is not known.
const evaluatorEncoding = {
  UTF8: textEncodingUtf8,
  SQL_ASCII: textEncodingSqlAscii,
  LATIN1: textEncodingLatin1,
}
export const encodingArgument = (encoding: ServerEncoding['value'] | boolean): number =>
  typeof encoding === 'string'
    ? evaluatorEncoding[encoding]
    : encoding
      ? textEncodingUtf8
      : textEncodingUnknown

// The bytes of a string in UTF-8, which has none for a lone surrogate: that is given the three its
// code would have, which the server refuses.
function clientBytes(value: string): Uint8Array {
  const encoder = new TextEncoder()
  if (!/[\ud800-\udfff]/u.test(value)) return encoder.encode(value)
  return Uint8Array.from(
    Array.from(value).flatMap((character) => {
      const code = character.codePointAt(0)!
      return code >= 0xd800 && code <= 0xdfff
        ? [0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)]
        : [...encoder.encode(character)]
    }),
  )
}

// A string as the server converts it from UTF8 to its encoding. Every encoding keeps ASCII but for
// a NUL, so such a string is not read.
export const convertString = (
  value: string,
  encoding: ServerEncoding['value'] | boolean,
): TextConversion =>
  /^[\u0001-\u007f]*$/u.test(value)
    ? { kind: 'Converted' }
    : convertClientText(clientBytes(value), encodingArgument(encoding))

// The server converts a parameter's text from the client's encoding before its type's input reads
// it, and refuses there a NUL byte or a character its own encoding lacks: under a UTF8 client, with
// PostgreSQL's message for the UTF-8 a driver makes of the string; null where nothing is refused.
// The encodings decide what is beyond ASCII, and a refusal's message: undefined where one that is
// not known, or a client's other than UTF8, leaves it undecided.
export function encodedBytesRefusal(
  text: string | null,
  clientUtf8: boolean,
  serverEncoding: boolean | 'SQL_ASCII' | 'LATIN1',
): { readonly code: string; readonly message: string } | null | undefined {
  if (text === null) return null
  if (!clientUtf8) return /^[\u0001-\u007f]*$/u.test(text) ? null : undefined
  const converted = convertString(text, serverEncoding)
  if (converted.kind === 'Refused') return refusal(converted.value)
  return converted.kind === 'Converted' ? null : undefined
}
