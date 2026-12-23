import {
  makeTextValue,
  tsqueryIdentical,
  type SqlError as EvaluatorError,
  type TsqueryPayload,
} from './evaluator/checkruntime/values.js'
import {
  tsqueryFromOutputText,
  tsqueryFromTextContext,
} from './evaluator/pg_catalog/tsquery_input.js'
import { tsqueryToInputText, tsqueryToText } from './evaluator/pg_catalog/tsquery_output.js'
import { refusal } from './pg/refusal.js'
import type { Result, SqlError } from './queryable.js'
import { isUtf8, settledEncoding, undecidedEncoding } from './server-encoding.js'
import type { ServerEncoding, Settings } from './settings.js'
import { readServerText, type TsWeight } from './text-search-value.js'

// The tsquery's class and constructor, with the accessors of what a value holds that the codec and
// the checks call: the public module re-exports the class and the constructor alone. The evaluator
// modules named here hold what a query calls, so that reading one loads no other part of the
// evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.tsquery')
let payloadOf: (value: Tsquery) => TsqueryPayload
let refusalOf: (value: Tsquery) => EvaluatorError | undefined
let sentTextOf: (value: Tsquery) => string
let encodingOf: (value: Tsquery) => ServerEncoding | undefined
let received: (text: string, encoding: ServerEncoding | undefined) => Tsquery
let made: (payload: TsqueryPayload, encoding: ServerEncoding | undefined) => Tsquery

export type TsqueryResult = Result<Tsquery, SqlError>

/**
 * A node of a query's tree. A term matches at any weight where `weights` is empty, and by its
 * beginning where `prefix` is true. The distance of `<->` is 1.
 */
export type TsqueryNode =
  | {
      readonly kind: 'term'
      readonly text: string
      readonly weights: readonly TsWeight[]
      readonly prefix: boolean
    }
  | { readonly kind: 'not'; readonly operand: TsqueryNode }
  | { readonly kind: 'and' | 'or'; readonly left: TsqueryNode; readonly right: TsqueryNode }
  | {
      readonly kind: 'phrase'
      readonly left: TsqueryNode
      readonly right: TsqueryNode
      readonly distance: number
    }

/**
 * A PostgreSQL tsquery: a tree of terms, joined by the operators of its text. Its constructor is
 * private: `pg.parseTsquery` makes one of text. It is frozen.
 *
 * The server's `=` calls two queries equal that differ in a term's weights or prefix mark, so there
 * is no method for it; `isIdentical` tells them apart.
 *
 * A value read from a row keeps the server's text, and its tree is read when something first needs
 * it. Only then does text that is no tsquery throw, and a term beyond ASCII from a server whose
 * encoding is not known, or is not `UTF8`, throw an `UnansweredError`.
 */
export class Tsquery {
  readonly #encoding: ServerEncoding | undefined
  readonly #received: boolean
  // One of the two is given; the other is made of it when first needed, and kept.
  #text: string | undefined
  #payload: TsqueryPayload | undefined
  #refusal: EvaluatorError | undefined
  private constructor(
    token: symbol,
    text: string | undefined,
    payload: TsqueryPayload | undefined,
    encoding: ServerEncoding | undefined,
  ) {
    if (token !== making) throw new TypeError('A tsquery is made by pg.parseTsquery')
    this.#received = text !== undefined
    this.#text = text
    this.#payload = payload
    this.#encoding = encoding
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => {
      if (value.#payload === undefined) {
        const read = readServerText<TsqueryPayload>(
          'tsquery',
          value.#text!,
          value.#encoding,
          tsqueryFromTextContext,
          tsqueryFromOutputText,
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
    sentTextOf = (value) =>
      value.#received ? value.#text! : written(tsqueryToInputText, value.#payload!)
    encodingOf = (value) => value.#encoding
    received = (text, encoding) => new Tsquery(making, text, undefined, encoding)
    made = (payload, encoding) => new Tsquery(making, undefined, payload, encoding)
  }
  /** The server's text, which needs no encoding: `'fat' & ( 'rat' | 'cat' )`. */
  toString(): string {
    return (this.#text ??= written(tsqueryToText, this.#payload!))
  }
  /** A tsquery is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** The node the whole tree hangs from; null for the empty query. */
  root(): TsqueryNode | null {
    const { nodes, root } = payloadOf(this)
    // An operator follows its operands.
    const read: TsqueryNode[] = []
    for (const node of nodes) {
      const left = read[node.left]!
      const right = read[node.right]!
      read.push(
        node.kind === 0
          ? { kind: 'term', text: node.text, weights: weights(node.weight), prefix: node.prefix }
          : node.kind === 1
            ? { kind: 'not', operand: left }
            : node.kind === 4
              ? { kind: 'phrase', left, right, distance: node.distance }
              : { kind: node.kind === 2 ? 'and' : 'or', left, right },
      )
    }
    return read[root] ?? null
  }
  /**
   * Whether the trees are the same: the same operators over the same operands in the same order, at
   * the same distances, and terms of the same text, weights and prefix mark. Two queries that print
   * the same may differ: `a & (b & c)` and `(a & b) & c` do.
   */
  isIdentical(other: Tsquery): boolean {
    if (!(other instanceof Tsquery)) throw new TypeError('The operand of a tsquery is a tsquery')
    return tsqueryIdentical(payloadOf(this), payloadOf(other))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, which two different trees may share.
    if (hint !== 'string') throw new TypeError('A tsquery is compared by its method')
    return this.toString()
  }
}

const written = (write: typeof tsqueryToText, value: TsqueryPayload): string => {
  const text = write({ kind: 'Value', value })
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a tsquery')
  return text.value
}
const weights = (mask: number): TsWeight[] =>
  (['A', 'B', 'C', 'D'] as const).filter((_, index) => (mask >> (3 - index)) & 1)

/**
 * The query of a text, read as `tsquery` input reads it: terms joined by `&`, `|`, `!`, `<->` and
 * `<N>`, each with its weights and prefix mark after a colon, such as `fat & (rat:AB | cat:*)`. The
 * empty text is the empty query, which matches nothing. It normalises no word: `to_tsquery` does,
 * with a configuration only the server has.
 *
 * What the server refuses is refused with its error. The settings' `serverEncoding` must be known,
 * and `UTF8` for a term beyond ASCII: otherwise the call throws an `UnansweredError`.
 */
export const parseTsquery = (settings: Settings, value: string): TsqueryResult => {
  const settled = settledEncoding('tsquery', settings, value)
  if ('error' in settled) return { ok: false, error: settled.error }
  const { encoding } = settled
  const read = tsqueryFromTextContext(makeTextValue(value), isUtf8(encoding))
  if (read.kind === 'Value') return { ok: true, value: made(read.value, encoding) }
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  throw undecidedEncoding('tsquery', encoding)
}

// The evaluator's payload of a query, with the error the server's input raises for its text, its
// encoding, and the query of a payload and of text the server sent, for the codec and the checks.
export const tsqueryPayload = (value: Tsquery): TsqueryPayload => payloadOf(value)
export const tsqueryRefusal = (value: Tsquery): EvaluatorError | undefined => refusalOf(value)
// The text a query is sent as: the server's own of one received, and else one the server reads as the
// same tree, which `toString`'s may not be.
export const tsquerySentText = (value: Tsquery): string => sentTextOf(value)
export const tsqueryEncoding = (value: Tsquery): ServerEncoding | undefined => encodingOf(value)
export const tsqueryOfPayload = (payload: TsqueryPayload): Tsquery => made(payload, undefined)
export const tsqueryOfServerText = (text: string, encoding: ServerEncoding | undefined): Tsquery =>
  received(text, encoding)
