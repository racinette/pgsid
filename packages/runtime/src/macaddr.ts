import {
  macaddr8FromText,
  macaddrFromText,
  type BoolValue,
  type ByteaValue,
  type Int4Value,
  type MacAddress,
  type Macaddr8Value,
  type MacaddrValue,
  type TextValue,
} from './evaluator/checkruntime/values.js'
import {
  macaddr8CmpId7f,
  macaddr8EqWy3p,
  macaddrCmpJv7y,
  macaddrEqUthl,
} from './evaluator/pg_catalog/mac.js'
import { macaddr8ToText, macaddrToText } from './evaluator/pg_catalog/mac_output.js'
import { macaddr8RecvKzl1, macaddrRecv28ms } from './evaluator/pg_catalog/network_bytes.js'
import type { SqlError, Result } from './queryable.js'
import { constructor, must, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { UnansweredError } from './unanswered.js'
import { wrapText } from './wraps.js'

// The classes and type objects of macaddr and macaddr8, with the payload accessors the codecs and
// the checks read: the public module re-exports the classes and the type objects alone. The
// evaluator modules named here hold what an address calls, so that reading one loads no other part
// of the evaluator.

const making = Symbol('pgsid.macaddr')
let macaddrPayloadOf: (value: Macaddr) => MacAddress
let macaddrMade: (payload: MacAddress) => Macaddr
let macaddr8PayloadOf: (value: Macaddr8) => MacAddress
let macaddr8Made: (payload: MacAddress) => Macaddr8

export type MacaddrResult = Result<Macaddr, SqlError>
export type Macaddr8Result = Result<Macaddr8, SqlError>

const bytesOf = (value: MacAddress, count: 6 | 8): Uint8Array => {
  const words = [value.word0, value.word1, value.word2, value.word3]
  const bytes = new Uint8Array(count)
  for (let index = 0; index < count; index++)
    bytes[index] = words[index >> 1]! >> (index % 2 === 0 ? 8 : 0)
  return bytes
}
const textOf = (text: TextValue): string => {
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a MAC address')
  return text.value
}
const equality = (equal: BoolValue): boolean => {
  if (equal.kind !== 'Value') throw undecided()
  return equal.value
}
const sign = (order: Int4Value): -1 | 0 | 1 => {
  if (order.kind !== 'Value') throw undecided()
  return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
}
const undecided = (): Error =>
  new Error('The evaluator left a comparison of MAC addresses undecided')
const received = (bytes: Uint8Array): ByteaValue => {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("A MAC address's bytes are a Uint8Array")
  return { kind: 'Value', value: bytes }
}

/**
 * A PostgreSQL macaddr: a six-byte MAC address. Its constructor is private: `pg.macaddr` makes one from text, read as
 * the server reads a macaddr parameter, or from its bytes. It is frozen.
 */
export class Macaddr {
  readonly #payload: MacAddress
  private constructor(token: symbol, payload: MacAddress) {
    if (token !== making) throw new TypeError('A macaddr is made by pg.macaddr')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    macaddrPayloadOf = (value) => value.#payload
    macaddrMade = (payload) => new Macaddr(making, payload)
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
    return equality(macaddrEqUthl(macaddrWrapped(this), macaddrOperand(other)))
  }
  /** PostgreSQL's order, byte by byte. */
  compare(other: Macaddr): -1 | 0 | 1 {
    return sign(macaddrCmpJv7y(macaddrWrapped(this), macaddrOperand(other)))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bytes.
    if (hint !== 'string') throw new TypeError('A macaddr is compared by its methods')
    return this.toString()
  }
}

/**
 * A PostgreSQL macaddr8: an eight-byte MAC address. Its constructor is private: `pg.macaddr8` makes one from text, read as
 * the server reads a macaddr8 parameter, or from its bytes. It is frozen.
 */
export class Macaddr8 {
  readonly #payload: MacAddress
  private constructor(token: symbol, payload: MacAddress) {
    if (token !== making) throw new TypeError('A macaddr8 is made by pg.macaddr8')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    macaddr8PayloadOf = (value) => value.#payload
    macaddr8Made = (payload) => new Macaddr8(making, payload)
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
    return equality(macaddr8EqWy3p(macaddr8Wrapped(this), macaddr8Operand(other)))
  }
  /** PostgreSQL's order, byte by byte. */
  compare(other: Macaddr8): -1 | 0 | 1 {
    return sign(macaddr8CmpId7f(macaddr8Wrapped(this), macaddr8Operand(other)))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bytes.
    if (hint !== 'string') throw new TypeError('A macaddr8 is compared by its methods')
    return this.toString()
  }
}

const macaddrWrapped = (value: Macaddr): MacaddrValue => ({
  kind: 'Value',
  value: macaddrPayloadOf(value),
})
const macaddrOperand = (value: unknown): MacaddrValue => {
  if (!(value instanceof Macaddr)) throw new TypeError('The operand of a macaddr is a macaddr')
  return macaddrWrapped(value)
}
class MacaddrNull extends Typed<'macaddr', null> {
  constructor() {
    super(typedToken(), 'macaddr', null)
  }
}
const macaddrFromString = (text: string): MacaddrResult => {
  if (typeof text !== 'string') throw new TypeError('A macaddr is made from a string')
  const read = macaddrFromText(wrapText(text))
  if (read.kind === 'Unknown')
    throw new UnansweredError(
      'macaddr',
      "The server's C library decides how it reads a 0x without digits.",
    )
  return result(read, macaddrMade)
}

const macaddr8Wrapped = (value: Macaddr8): Macaddr8Value => ({
  kind: 'Value',
  value: macaddr8PayloadOf(value),
})
const macaddr8Operand = (value: unknown): Macaddr8Value => {
  if (!(value instanceof Macaddr8)) throw new TypeError('The operand of a macaddr8 is a macaddr8')
  return macaddr8Wrapped(value)
}
class Macaddr8Null extends Typed<'macaddr8', null> {
  constructor() {
    super(typedToken(), 'macaddr8', null)
  }
}
const macaddr8FromString = (text: string): Macaddr8Result => {
  if (typeof text !== 'string') throw new TypeError('A macaddr8 is made from a string')
  return result(macaddr8FromText(wrapText(text)), macaddr8Made)
}

export interface MacaddrType extends Constructor<[text: string], Macaddr>, NullType<'macaddr'> {
  /**
   * Reads text as the server reads a macaddr parameter; anything else is refused with its error.
   * Throws an UnansweredError where the server's C library decides the text: one that turns on a 0x
   * that no digit follows.
   */
  (text: string): MacaddrResult
  /** The address of six bytes; fewer are refused with 08P01 and more with 22P03, as the server. */
  readonly fromBytes: Constructor<[bytes: Uint8Array], Macaddr>
}

export interface Macaddr8Type extends Constructor<[text: string], Macaddr8>, NullType<'macaddr8'> {
  /**
   * Reads text as the server reads a macaddr8 parameter, six bytes included, which become eight with
   * ff:fe between the third and the fourth; anything else is refused with its error.
   */
  (text: string): Macaddr8Result
  /**
   * The address of eight bytes, or of six, which become eight as in text. Other lengths are refused
   * as the server refuses them, with 08P01 or 22P03.
   */
  readonly fromBytes: Constructor<[bytes: Uint8Array], Macaddr8>
}

/** macaddr. */
export const macaddr: MacaddrType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => macaddrFromString(text), {
    must: (text: string): Macaddr => must(macaddrFromString(text)),
    fromBytes: /* @__PURE__ */ constructor((bytes: Uint8Array) =>
      result(macaddrRecv28ms(received(bytes), true), macaddrMade),
    ),
    null: /* @__PURE__ */ new MacaddrNull(),
  }),
)

/** macaddr8. */
export const macaddr8: Macaddr8Type = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => macaddr8FromString(text), {
    must: (text: string): Macaddr8 => must(macaddr8FromString(text)),
    fromBytes: /* @__PURE__ */ constructor((bytes: Uint8Array) =>
      result(macaddr8RecvKzl1(received(bytes), true), macaddr8Made),
    ),
    null: /* @__PURE__ */ new Macaddr8Null(),
  }),
)

// The evaluator's payload of an address, and the address of one, for the codecs and the checks.
export const macaddrPayload = (value: Macaddr): MacAddress => macaddrPayloadOf(value)
export const macaddrOfPayload = (payload: MacAddress): Macaddr => macaddrMade(payload)
export const macaddr8Payload = (value: Macaddr8): MacAddress => macaddr8PayloadOf(value)
export const macaddr8OfPayload = (payload: MacAddress): Macaddr8 => macaddr8Made(payload)
