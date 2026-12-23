import {
  makeTextValue,
  type SqlError as EvaluatorError,
  type TextValue,
} from './evaluator/checkruntime/values.js'
import { undecidedEncoding, isUtf8 } from './server-encoding.js'
import type { ServerEncoding } from './settings.js'

// What the two text search types share: the payload of the text a server sent. The server holds
// values its own input refuses, such as a lexeme a byte too long for it, so the payload of such a
// text is read as the server's output is, and the refusal is kept beside it.

export type TsWeight = 'A' | 'B' | 'C' | 'D'

export interface ReadText<Payload> {
  readonly payload: Payload
  // The error the type's input raises reading the value's text.
  readonly refusal: EvaluatorError | undefined
}

type Read = { readonly kind: string; readonly value?: unknown }

/** The payload of a text the server sent. A text that is none of the type's throws. */
export function readServerText<Payload>(
  name: string,
  text: string,
  encoding: ServerEncoding | undefined,
  input: (text: TextValue, utf8: boolean) => Read,
  output: (text: TextValue, utf8: boolean) => Read,
): ReadText<Payload> {
  const given = makeTextValue(text)
  const read = input(given, isUtf8(encoding))
  if (read.kind === 'Value') return { payload: read.value as Payload, refusal: undefined }
  const held = output(given, isUtf8(encoding))
  if (held.kind === 'Value')
    return {
      payload: held.value as Payload,
      refusal: read.kind === 'Error' ? (read.value as EvaluatorError) : undefined,
    }
  if (held.kind === 'Unknown') throw undecidedEncoding(name, encoding)
  throw new Error('The server sent text that is no ' + name)
}
