import type { SqlError } from './queryable.js'
import { refusal } from './pg/refusal.js'
import type { ServerEncoding, Settings } from './settings.js'
import { convertString } from './text-encoding.js'
import { UnansweredError } from './unanswered.js'

// The server's encoding as a value that carries it has it: from the settings where a constructor
// makes it, and from the connection's where a row is read. A value read on a connection that does
// not know it has none, which only an operation that turns on it minds.

/** An operation that turns on how the server holds a value's text. */
export const undecidedEncoding = (
  name: string,
  encoding: ServerEncoding | undefined,
): UnansweredError =>
  new UnansweredError(
    name,
    encoding === undefined
      ? "The server's encoding is not known."
      : `Text beyond ASCII is not evaluated under the server encoding ${encoding.value}.`,
    { settings: ['serverEncoding'] },
  )

/**
 * The encoding a constructor of the type gives its value, of a string the server can hold, or the
 * server's error refusing it.
 */
export function settledEncoding(
  name: string,
  settings: Settings,
  value: string,
): { readonly encoding: ServerEncoding } | { readonly error: SqlError } {
  if (typeof value !== 'string') throw new TypeError('A ' + name + ' is made from a string')
  const encoding = settings.serverEncoding
  if (encoding === undefined) throw undecidedEncoding(name, encoding)
  const converted = convertString(value, encoding.value)
  return converted.kind === 'Refused' ? { error: refusal(converted.value) } : { encoding }
}

/** Whether the evaluator reads text beyond ASCII as a server of the encoding holds it. */
export const isUtf8 = (encoding: ServerEncoding | undefined): boolean => encoding?.value === 'UTF8'

/** Refuses an operation on values of two servers, which hold one text differently. */
export function expectSameEncoding(
  name: string,
  left: ServerEncoding | undefined,
  right: ServerEncoding | undefined,
): void {
  if (left !== undefined && right !== undefined && left.value !== right.value)
    throw new UnansweredError(
      name,
      `Its operands are of two server encodings, ${left.value} and ${right.value}.`,
    )
}
