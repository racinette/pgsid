import {
  macaddr8FromText,
  type MacAddress,
  type Macaddr8Value,
} from './evaluator/checkruntime/values.js'
import { macaddr8CmpId7f, macaddr8EqWy3p } from './evaluator/pg_catalog/mac.js'
import { macaddr8ToText } from './evaluator/pg_catalog/mac_output.js'
import { macaddr8RecvKzl1 } from './evaluator/pg_catalog/network_bytes.js'
import { bytesOf, equality, received, sign, textOf } from './mac-address.js'
import type { SqlError, Result } from './queryable.js'
import { result } from './pg/results.js'
import { wrapText } from './wraps.js'

// The macaddr8's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone. The evaluator modules named
// here hold what a macaddr8 calls, so that reading one loads no other part of the evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.macaddr8')
let payloadOf: (value: Macaddr8) => MacAddress
let made: (payload: MacAddress) => Macaddr8

export type Macaddr8Result = Result<Macaddr8, SqlError>

/**
 * A PostgreSQL macaddr8: an eight-byte MAC address. Its constructor is private: `pg.macaddr8` makes one from
 * text, read as the server reads a macaddr8 parameter, and `pg.macaddr8FromBytes` from its bytes. It is
 * frozen.
 */
export class Macaddr8 {
  readonly #payload: MacAddress
  private constructor(token: symbol, payload: MacAddress) {
    if (token !== making) throw new TypeError('A macaddr8 is made by pg.macaddr8')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Macaddr8(making, payload)
  }
  /** The eight bytes, in the order the text writes them, a fresh copy on each call. */
  toBytes(): Uint8Array {
    return bytesOf(this.#payload, 8)
  }
  /** The server's text: lower case, a colon between each two bytes. */
  toString(): string {
    return textOf(macaddr8ToText({ kind: 'Value', value: this.#payload }))
  }
  /** A string two addresses share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A macaddr8 is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the bytes are the same. */
  equals(other: Macaddr8): boolean {
    return equality(macaddr8EqWy3p(wrapped(this), operand(other)))
  }
  /** PostgreSQL's order, byte by byte. */
  compare(other: Macaddr8): -1 | 0 | 1 {
    return sign(macaddr8CmpId7f(wrapped(this), operand(other)))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bytes.
    if (hint !== 'string') throw new TypeError('A macaddr8 is compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Macaddr8): Macaddr8Value => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): Macaddr8Value => {
  if (!(value instanceof Macaddr8)) throw new TypeError('The operand of a macaddr8 is a macaddr8')
  return wrapped(value)
}

/**
 * Reads text as the server reads a macaddr8 parameter, six bytes included, which become eight with
 * ff:fe between the third and the fourth; anything else is refused with its error.
 */
export const macaddr8 = (text: string): Macaddr8Result => {
  if (typeof text !== 'string') throw new TypeError('A macaddr8 is made from a string')
  return result(macaddr8FromText(wrapText(text)), made)
}

/**
 * The address of eight bytes, or of six, which become eight as in text. Other lengths are refused
 * as the server refuses them, with 08P01 or 22P03.
 */
export const macaddr8FromBytes = (bytes: Uint8Array): Macaddr8Result =>
  result(macaddr8RecvKzl1(received(bytes), true), made)

// The evaluator's payload of a macaddr8, and the macaddr8 of one, for the codec and the checks.
export const macaddr8Payload = (value: Macaddr8): MacAddress => payloadOf(value)
export const macaddr8OfPayload = (payload: MacAddress): Macaddr8 => made(payload)
