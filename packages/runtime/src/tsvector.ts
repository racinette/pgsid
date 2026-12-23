import {
  makeTextValue,
  type SqlError as EvaluatorError,
  type TsvectorPayload,
  type TsvectorValue,
} from './evaluator/checkruntime/values.js'
import {
  tsvectorFromOutputText,
  tsvectorFromTextContext,
  tsvectorOrder,
  tsvectorToText,
} from './evaluator/pg_catalog/tsvector_operations.js'
import { refusal } from './pg/refusal.js'
import type { Result, SqlError } from './queryable.js'
import {
  expectSameEncoding,
  isUtf8,
  settledEncoding,
  undecidedEncoding,
} from './server-encoding.js'
import type { ServerEncoding, Settings } from './settings.js'
import { readServerText, type TsWeight } from './text-search-value.js'
import { UnansweredError } from './unanswered.js'

// The tsvector's class and constructor, with the accessors of what a value holds that the codec and
// the checks call: the public module re-exports the class and the constructor alone. The evaluator
// modules named here hold what a vector calls, so that reading one loads no other part of the
// evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.tsvector')
let payloadOf: (value: Tsvector) => TsvectorPayload
let refusalOf: (value: Tsvector) => EvaluatorError | undefined
let encodingOf: (value: Tsvector) => ServerEncoding | undefined
let received: (text: string, encoding: ServerEncoding | undefined) => Tsvector
let made: (payload: TsvectorPayload, encoding: ServerEncoding | undefined) => Tsvector

export type TsvectorResult = Result<Tsvector, SqlError>

/** A position of a lexeme in the document, up to 16383, which stands for every later one. */
export interface TsvectorPosition {
  readonly position: number
  /** The position's weight: `D` where its text shows none. */
  readonly weight: TsWeight
}
/** A lexeme and its positions, ascending. */
export interface TsvectorLexeme {
  readonly text: string
  readonly positions: readonly TsvectorPosition[]
}

/**
 * A PostgreSQL tsvector: its distinct lexemes in the server's order, each with the positions it has
 * in the document. Its constructor is private: `pg.parseTsvector` makes one of text. It is frozen.
 *
 * A value read from a row keeps the server's text, and its lexemes are read when something first
 * needs them. Only then does text that is no tsvector throw, and a lexeme beyond ASCII from a
 * server whose encoding is not known, or is not `UTF8`, throw an `UnansweredError`.
 */
export class Tsvector {
  readonly #encoding: ServerEncoding | undefined
  // One of the two is given; the other is made of it when first needed, and kept.
  #text: string | undefined
  #payload: TsvectorPayload | undefined
  #refusal: EvaluatorError | undefined
  private constructor(
    token: symbol,
    text: string | undefined,
    payload: TsvectorPayload | undefined,
    encoding: ServerEncoding | undefined,
  ) {
    if (token !== making) throw new TypeError('A tsvector is made by pg.parseTsvector')
    this.#text = text
    this.#payload = payload
    this.#encoding = encoding
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => {
      if (value.#payload === undefined) {
        const read = readServerText<TsvectorPayload>(
          'tsvector',
          value.#text!,
          value.#encoding,
          tsvectorFromTextContext,
          tsvectorFromOutputText,
        )
        value.#payload = read.payload
        value.#refusal = read.refusal
      }
      return value.#payload
    }
    refusalOf = (value) => {
      payloadOf(value)
      return value.#refusal
    }
    encodingOf = (value) => value.#encoding
    received = (text, encoding) => new Tsvector(making, text, undefined, encoding)
    made = (payload, encoding) => new Tsvector(making, undefined, payload, encoding)
  }
  /** The server's text, which needs no encoding: `'cat':3 'fat':2,4A`. */
  toString(): string {
    if (this.#text === undefined) {
      const text = tsvectorToText({ kind: 'Value', value: this.#payload! })
      if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a tsvector')
      this.#text = text.value
    }
    return this.#text
  }
  /** A tsvector is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** How many lexemes the vector has. */
  get length(): number {
    return payloadOf(this).lexemes.length
  }
  /**
   * The lexemes in the server's order: a shorter one before a longer one it begins, and otherwise
   * by their characters.
   */
  lexemes(): TsvectorLexeme[] {
    const weights = ['D', 'C', 'B', 'A'] as const
    return payloadOf(this).lexemes.map(({ text, positions }) => ({
      text,
      positions: positions.map(({ position, weight }) => ({ position, weight: weights[weight]! })),
    }))
  }
  /** Whether the vectors have the same lexemes at the same positions with the same weights. */
  equals(other: Tsvector): boolean {
    return this.compare(other) === 0
  }
  /**
   * The server's order, which puts a vector that takes less storage first, so it is not
   * alphabetical.
   */
  compare(other: Tsvector): -1 | 0 | 1 {
    if (!(other instanceof Tsvector)) throw new TypeError('The operand of a tsvector is a tsvector')
    expectSameEncoding('tsvector_cmp', this.#encoding, other.#encoding)
    const order = tsvectorOrder(wrapped(this), wrapped(other))
    if (order.kind !== 'Value')
      throw new Error('The evaluator left a tsvector comparison undecided')
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  /** A string two vectors share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    payloadOf(this)
    return this.toString()
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text; the methods act on the lexemes.
    if (hint !== 'string') throw new TypeError('A tsvector is compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Tsvector): TsvectorValue => ({ kind: 'Value', value: payloadOf(value) })

/**
 * The vector of a text, read as `tsvector` input reads it: lexemes separated by spaces, in quotes
 * where they need them, each with its positions after a colon, such as `'fat cat':1,2A rat:3`. It
 * normalises no word: `to_tsvector` does, with a configuration only the server has.
 *
 * What the server refuses is refused with its error. The settings' `serverEncoding` must be known,
 * and `UTF8` for a lexeme beyond ASCII: otherwise the call throws an `UnansweredError`.
 */
export const parseTsvector = (settings: Settings, value: string): TsvectorResult => {
  const settled = settledEncoding('tsvector', settings, value)
  if ('error' in settled) return { ok: false, error: settled.error }
  const { encoding } = settled
  const text = makeTextValue(value)
  const read = tsvectorFromTextContext(text, isUtf8(encoding))
  if (read.kind === 'Value') return { ok: true, value: made(read.value, encoding) }
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  const under = tsvectorFromTextContext(text, true)
  if (under.kind === 'Value' || under.kind === 'Error')
    throw undecidedEncoding('tsvector', encoding)
  throw new UnansweredError(
    'tsvector',
    "The server's C library decides how a position past 32 bits is read.",
  )
}

// The evaluator's payload of a vector, with the error the server's input raises for its text, its
// encoding, and the vector of a payload and of text the server sent, for the codec and the checks.
export const tsvectorPayload = (value: Tsvector): TsvectorPayload => payloadOf(value)
export const tsvectorRefusal = (value: Tsvector): EvaluatorError | undefined => refusalOf(value)
export const tsvectorEncoding = (value: Tsvector): ServerEncoding | undefined => encodingOf(value)
export const tsvectorOfPayload = (payload: TsvectorPayload): Tsvector => made(payload, undefined)
export const tsvectorOfServerText = (
  text: string,
  encoding: ServerEncoding | undefined,
): Tsvector => received(text, encoding)
