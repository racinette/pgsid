import { tidFromParts, tidFromText } from './evaluator/pg_catalog/tid_input.js'
import { numberText } from './pg/refusal.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'
import { identifierInputArgument } from './setting-arguments.js'
import type { Settings } from './settings.js'
import { UnansweredError } from './unanswered.js'
import { wrapText } from './wraps.js'

// The tid's class and constructors, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.tid')
let made: (block: number, offset: number) => Tid

export type TidResult = Result<Tid, SqlError>

/**
 * A PostgreSQL tid: the place of a row version in its table, a block and a line pointer within it. Its
 * constructor is private: `pg.tid` makes one from the two numbers and `pg.parseTid` from text. It is
 * frozen.
 */
export class Tid {
  readonly #block: number
  readonly #offset: number
  private constructor(token: symbol, block: number, offset: number) {
    if (token !== making) throw new TypeError('A tid is made by pg.tid')
    this.#block = block
    this.#offset = offset
    Object.freeze(this)
  }
  static {
    made = (block, offset) => new Tid(making, block, offset)
  }
  /** The block, 0 to 4294967295. */
  get block(): number {
    return this.#block
  }
  /** The line pointer within the block, 0 to 65535. */
  get offset(): number {
    return this.#offset
  }
  /** The server's text: `(12,3)`. */
  toString(): string {
    return `(${this.#block},${this.#offset})`
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A tid is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both parts are the same. */
  equals(other: Tid): boolean {
    return this.compare(other) === 0
  }
  /** PostgreSQL's order: by block, then by line pointer. */
  compare(other: Tid): -1 | 0 | 1 {
    if (!(other instanceof Tid)) throw new TypeError('The operand of a tid is a tid')
    const order = this.#block - other.#block || this.#offset - other.#offset
    return order < 0 ? -1 : order > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the parts.
    if (hint !== 'string') throw new TypeError('A tid is compared by its methods')
    return this.toString()
  }
}

/**
 * The tid of a block in 0 to 4294967295 and a line pointer in 0 to 65535, both integers. Others are
 * refused with the error tid input raises for them; no negative block wraps, as one in text does.
 */
export const tid = (block: number, offset: number): TidResult => {
  if (typeof block !== 'number' || typeof offset !== 'number')
    throw new TypeError('A tid is made from two numbers')
  return result(tidFromParts(numberText(block), numberText(offset)), tidOfPayload)
}

/**
 * Reads text as the server reads a tid parameter, whose block wraps where it is a small negative
 * number: `(-1,1)` is `(4294967295,1)`. What the server refuses is refused with its error.
 *
 * Where the text turns on the width of the server's C `long`, as `(-4294967295,1)` does, the call
 * throws an `UnansweredError` unless the settings' `identifierInput` gives it; and it does for a part
 * without digits, which some C libraries take for 0.
 */
export const parseTid = (settings: Settings, text: string): TidResult => {
  if (typeof text !== 'string') throw new TypeError('A tid is parsed from a string')
  const given = wrapText(text)
  const read = tidFromText(given, identifierInputArgument(settings))
  if (read.kind !== 'Unknown') return result(read, tidOfPayload)
  if (settings.identifierInput === undefined && tidFromText(given, 1).kind !== 'Unknown')
    throw new UnansweredError('tid', "The width of the server's C long decides how it reads it.", {
      settings: ['identifierInput'],
    })
  throw new UnansweredError(
    'tid',
    "The server's C library decides whether a part without digits is 0 or is refused.",
  )
}

// The evaluator holds a tid as one number, the block above the 16 bits of the line pointer.
export const tidPayload = (value: Tid): bigint =>
  (BigInt(value.block) << 16n) | BigInt(value.offset)
export const tidOfPayload = (payload: bigint): Tid =>
  made(Number(payload >> 16n), Number(payload & 0xffffn))
