import { pgLsnFromIntegerText, pgLsnFromText } from './evaluator/pg_catalog/pg_lsn_input.js'
import type { PgLsnValue } from './evaluator/checkruntime/values.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The pg_lsn's class and constructors, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.pg_lsn')
let positionOf: (value: PgLsn) => bigint
let made: (position: bigint) => PgLsn

export type PgLsnResult = Result<PgLsn, SqlError>

/**
 * A PostgreSQL pg_lsn: a position in the write-ahead log, a 64-bit unsigned number. Its constructor is
 * private: `pg.pgLsn` makes one from text and `pg.pgLsnFromBigInt` from the number. It is frozen.
 */
export class PgLsn {
  readonly #position: bigint
  private constructor(token: symbol, position: bigint) {
    if (token !== making) throw new TypeError('A pg_lsn is made by pg.pgLsn')
    this.#position = position
    Object.freeze(this)
  }
  static {
    positionOf = (value) => value.#position
    made = (position) => new PgLsn(making, position)
  }
  /** The position as a number, 0 to 2^64-1. */
  toBigInt(): bigint {
    return this.#position
  }
  /** The server's text: the two halves in upper-case hexadecimal, as `16/B374D848`. */
  toString(): string {
    const half = (bits: bigint): string => bits.toString(16).toUpperCase()
    return half(this.#position >> 32n) + '/' + half(this.#position & 0xffffffffn)
  }
  /** A string two positions share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A pg_lsn is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the positions are the same. */
  equals(other: PgLsn): boolean {
    return this.#position === operand(other)
  }
  /** PostgreSQL's order: that of the numbers. */
  compare(other: PgLsn): -1 | 0 | 1 {
    const position = operand(other)
    return this.#position < position ? -1 : this.#position > position ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the number.
    if (hint !== 'string') throw new TypeError('A pg_lsn is compared by its methods')
    return this.toString()
  }
}

const operand = (value: unknown): bigint => {
  if (!(value instanceof PgLsn)) throw new TypeError('The operand of a pg_lsn is a pg_lsn')
  return positionOf(value)
}
const read = (value: PgLsnValue): PgLsnResult => result(value, pgLsnOfPayload)

/** Reads text as the server reads a pg_lsn parameter; anything else is refused with its error. */
export const pgLsn = (text: string): PgLsnResult => {
  if (typeof text !== 'string') throw new TypeError('A pg_lsn is made from a string')
  return read(pgLsnFromText(wrapText(text)))
}

/** The position a bigint in 0 to 2^64-1 gives; another is refused as `pg_lsn(numeric)` refuses it. */
export const pgLsnFromBigInt = (position: bigint): PgLsnResult => {
  if (typeof position !== 'bigint') throw new TypeError('A position is a bigint')
  return read(pgLsnFromIntegerText(position.toString()))
}

// The evaluator holds the position's 64 bits as a signed integer.
export const pgLsnPayload = (value: PgLsn): bigint => BigInt.asIntN(64, positionOf(value))
export const pgLsnOfPayload = (payload: bigint): PgLsn => made(BigInt.asUintN(64, payload))
