import {
  macaddrFromText,
  type MacAddress,
  type MacaddrValue,
} from './evaluator/checkruntime/values.js'
import { macaddrCmpJv7y, macaddrEqUthl } from './evaluator/pg_catalog/mac.js'
import { macaddrToText } from './evaluator/pg_catalog/mac_output.js'
import { macaddrRecv28ms } from './evaluator/pg_catalog/network_bytes.js'
import { bytesOf, equality, received, sign, textOf } from './mac-address.js'
import type { SqlError, Result } from './queryable.js'
import { result } from './pg/results.js'
import { UnansweredError } from './unanswered.js'
import { wrapText } from './wraps.js'

// The macaddr's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone. The evaluator modules named
// here hold what a macaddr calls, so that reading one loads no other part of the evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.macaddr')
let payloadOf: (value: Macaddr) => MacAddress
let made: (payload: MacAddress) => Macaddr

export type MacaddrResult = Result<Macaddr, SqlError>

/**
 * A PostgreSQL macaddr: a six-byte MAC address. Its constructor is private: `pg.macaddr` makes one from
 * text, read as the server reads a macaddr parameter, and `pg.macaddrFromBytes` from its bytes. It is
 * frozen.
 */
export class Macaddr {
  readonly #payload: MacAddress
  private constructor(token: symbol, payload: MacAddress) {
    if (token !== making) throw new TypeError('A macaddr is made by pg.macaddr')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Macaddr(making, payload)
  }
  /** The six bytes, in the order the text writes them, a fresh copy on each call. */
  toBytes(): Uint8Array {
    return bytesOf(this.#payload, 6)
  }
  /** The server's text: lower case, a colon between each two bytes. */
  toString(): string {
    return textOf(macaddrToText({ kind: 'Value', value: this.#payload }))
  }
  /** A string two addresses share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A macaddr is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the bytes are the same. */
  equals(other: Macaddr): boolean {
    return equality(macaddrEqUthl(wrapped(this), operand(other)))
  }
  /** PostgreSQL's order, byte by byte. */
  compare(other: Macaddr): -1 | 0 | 1 {
    return sign(macaddrCmpJv7y(wrapped(this), operand(other)))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bytes.
    if (hint !== 'string') throw new TypeError('A macaddr is compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Macaddr): MacaddrValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): MacaddrValue => {
  if (!(value instanceof Macaddr)) throw new TypeError('The operand of a macaddr is a macaddr')
  return wrapped(value)
}

/**
 * Reads text as the server reads a macaddr parameter; anything else is refused with its error.
 * Throws an UnansweredError where the server's C library decides the text: one that turns on a 0x
 * that no digit follows.
 */
export const macaddr = (text: string): MacaddrResult => {
  if (typeof text !== 'string') throw new TypeError('A macaddr is made from a string')
  const read = macaddrFromText(wrapText(text))
  if (read.kind === 'Unknown')
    throw new UnansweredError(
      'macaddr',
      "The server's C library decides how it reads a 0x without digits.",
    )
  return result(read, made)
}

/** The address of six bytes; fewer are refused with 08P01 and more with 22P03, as the server. */
export const macaddrFromBytes = (bytes: Uint8Array): MacaddrResult =>
  result(macaddrRecv28ms(received(bytes), true), made)

// The evaluator's payload of a macaddr, and the macaddr of one, for the codec and the checks.
export const macaddrPayload = (value: Macaddr): MacAddress => payloadOf(value)
export const macaddrOfPayload = (payload: MacAddress): Macaddr => made(payload)
