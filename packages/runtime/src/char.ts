import {
  internalCharFromIntegerText,
  internalCharFromText,
  textJ1jh,
} from './evaluator/pg_catalog/internal_char.js'
import { makeTextValue } from './evaluator/checkruntime/values.js'
import { numberText } from './pg/refusal.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'
import { settledEncoding } from './server-encoding.js'
import type { Settings } from './settings.js'
import { encodingArgument } from './text-encoding.js'

// The class and constructors of the one-byte "char", with the payload accessors the codec and the
// checks read: the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.char')
let made: (byte: number) => Char

export type CharResult = Result<Char, SqlError>

/**
 * PostgreSQL's one-byte type `"char"`, which is not `char(1)`: a byte, 0 to 255. Its constructor is
 * private: `pg.char` makes one from the byte and `pg.parseChar` from text. It is frozen.
 */
export class Char {
  readonly #byte: number
  private constructor(token: symbol, byte: number) {
    if (token !== making) throw new TypeError('A "char" is made by pg.char')
    this.#byte = byte
    Object.freeze(this)
  }
  static {
    made = (byte) => new Char(making, byte)
  }
  /** The byte, 0 to 255. */
  get byte(): number {
    return this.#byte
  }
  /** The server's text: the character, empty for byte 0, and `\310` in octal for a byte above 127. */
  toString(): string {
    const text = textJ1jh({ kind: 'Value', value: this.#byte })
    if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a "char"')
    return text.value
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A "char" is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the bytes are the same. */
  equals(other: Char): boolean {
    return this.compare(other) === 0
  }
  /** PostgreSQL's order: that of the unsigned bytes. */
  compare(other: Char): -1 | 0 | 1 {
    if (!(other instanceof Char)) throw new TypeError('The operand of a "char" is a "char"')
    return this.#byte < other.#byte ? -1 : this.#byte > other.#byte ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the byte.
    if (hint !== 'string') throw new TypeError('A "char" is compared by its methods')
    return this.toString()
  }
}

/** The `"char"` of a byte, an integer in 0 to 255; another number is refused with 22003. */
export const char = (byte: number): CharResult => {
  if (typeof byte !== 'number') throw new TypeError('A "char" is made from a number')
  return result(internalCharFromIntegerText(numberText(byte)), made)
}

/**
 * Reads text as the server reads a `"char"` parameter: its first byte in the server's encoding, or the
 * byte that a backslash and three octal digits give, or byte 0 of the empty text. `é` is byte 195 under
 * `UTF8` and 233 under `LATIN1`. The settings' `serverEncoding` must be known: otherwise the call throws
 * an `UnansweredError`.
 */
export const parseChar = (settings: Settings, text: string): CharResult => {
  const settled = settledEncoding('"char"', settings, text)
  if ('error' in settled) return { ok: false, error: settled.error }
  return result(
    internalCharFromText(makeTextValue(text), encodingArgument(settled.encoding.value)),
    made,
  )
}

export const charOfPayload = (payload: number): Char => made(payload)
