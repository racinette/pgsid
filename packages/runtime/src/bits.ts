import {
  bitFromText,
  bitToText,
  type BitPayload,
  type BitValue,
} from './evaluator/checkruntime/values.js'
import { bitcmp2r1v, biteq320u, varbitcmpVqwo, varbiteqD8r9 } from './evaluator/pg_catalog/bit.js'
import { bitFromBytes } from './evaluator/pg_catalog/bit_receive.js'
import type { SqlError, Result } from './queryable.js'
import { constructor, must, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { wrapText } from './wraps.js'

// The classes and type objects of bit and varbit, with the payload accessors the codecs and the
// checks read: the public module re-exports the classes and the type objects alone. The evaluator
// modules named here hold what a bit string calls, so that reading one loads no other part of the
// evaluator. A payload is the bits packed into bytes, the first bit the high one of the first
// byte, and their count.

const making = Symbol('pgsid.bits')
let bitPayloadOf: (value: Bit) => BitPayload
let bitMade: (payload: BitPayload) => Bit
let varbitPayloadOf: (value: Varbit) => BitPayload
let varbitMade: (payload: BitPayload) => Varbit

export type BitResult = Result<Bit, SqlError>
export type VarbitResult = Result<Varbit, SqlError>

const wrapped = (value: BitPayload): BitValue => ({ kind: 'Value', value })
const setAt = ({ bytes }: BitPayload, position: number): boolean =>
  ((bytes[Math.floor(position / 8)]! >> (7 - (position % 8))) & 1) === 1
const bitAt = (value: BitPayload, position: number): boolean | null =>
  Number.isInteger(position) && position >= 0 && position < value.length
    ? setAt(value, position)
    : null
const boolsOf = (value: BitPayload): boolean[] =>
  Array.from({ length: value.length }, (_, position) => setAt(value, position))
const textOf = (value: BitPayload): string => {
  // The engine refuses a string past its longest here, before the digits are written.
  '0'.repeat(value.length)
  const text = bitToText(wrapped(value))
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a bit string')
  return text.value
}
const undecided = (): Error => new Error('The evaluator left a comparison of bit strings undecided')

/**
 * A PostgreSQL bit: a string of bits. Its constructor is private: `pg.bit` makes one from text, read as
 * the server reads a bit parameter, or from booleans. It is frozen. It has no declared length,
 * which is a column's.
 */
export class Bit {
  readonly #payload: BitPayload
  private constructor(token: symbol, payload: BitPayload) {
    if (token !== making) throw new TypeError('A bit is made by pg.bit')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    bitPayloadOf = (value) => value.#payload
    bitMade = (payload) => new Bit(making, payload)
  }
  /** The number of bits. */
  get length(): number {
    return this.#payload.length
  }
  /** The bit at a position counted from the left, from 0; null where there is none. */
  get(position: number): boolean | null {
    return bitAt(this.#payload, position)
  }
  /** Every bit, the leftmost first, a fresh list on each call. */
  toBools(): boolean[] {
    return boolsOf(this.#payload)
  }
  /**
   * The server's text: a 0 or a 1 for each bit, without a prefix. A value of more bits than a
   * JavaScript string has characters throws the engine's RangeError.
   */
  toString(): string {
    return textOf(this.#payload)
  }
  /** The varbit of the same bits. */
  toVarbit(): Varbit {
    return varbitMade(this.#payload)
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A bit is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the bits are the same, and as many. */
  equals(other: Bit): boolean {
    const equal = biteq320u(wrapped(this.#payload), bitOperand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, bit by bit from the left, a value before any other that begins with it. */
  compare(other: Bit): -1 | 0 | 1 {
    // Only the sign: the server's difference of two bytes is its C library's.
    const order = bitcmp2r1v(wrapped(this.#payload), bitOperand(other), false, true)
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bits.
    if (hint !== 'string') throw new TypeError('A bit is compared by its methods')
    return this.toString()
  }
}

/**
 * A PostgreSQL varbit: a string of bits of a length that varies. Its constructor is private: `pg.varbit` makes one from text, read as
 * the server reads a varbit parameter, or from booleans. It is frozen. It has no declared length,
 * which is a column's.
 */
export class Varbit {
  readonly #payload: BitPayload
  private constructor(token: symbol, payload: BitPayload) {
    if (token !== making) throw new TypeError('A varbit is made by pg.varbit')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    varbitPayloadOf = (value) => value.#payload
    varbitMade = (payload) => new Varbit(making, payload)
  }
  /** The number of bits. */
  get length(): number {
    return this.#payload.length
  }
  /** The bit at a position counted from the left, from 0; null where there is none. */
  get(position: number): boolean | null {
    return bitAt(this.#payload, position)
  }
  /** Every bit, the leftmost first, a fresh list on each call. */
  toBools(): boolean[] {
    return boolsOf(this.#payload)
  }
  /**
   * The server's text: a 0 or a 1 for each bit, without a prefix. A value of more bits than a
   * JavaScript string has characters throws the engine's RangeError.
   */
  toString(): string {
    return textOf(this.#payload)
  }
  /** The bit of the same bits. */
  toBit(): Bit {
    return bitMade(this.#payload)
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A varbit is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the bits are the same, and as many. */
  equals(other: Varbit): boolean {
    const equal = varbiteqD8r9(wrapped(this.#payload), varbitOperand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, bit by bit from the left, a value before any other that begins with it. */
  compare(other: Varbit): -1 | 0 | 1 {
    // Only the sign: the server's difference of two bytes is its C library's.
    const order = varbitcmpVqwo(wrapped(this.#payload), varbitOperand(other), false, true)
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the bits.
    if (hint !== 'string') throw new TypeError('A varbit is compared by its methods')
    return this.toString()
  }
}

const bitOperand = (value: unknown): BitValue => {
  if (!(value instanceof Bit)) throw new TypeError('The operand of a bit is a bit')
  return wrapped(bitPayloadOf(value))
}
class BitNull extends Typed<'bit', null> {
  constructor() {
    super(typedToken(), 'bit', null)
  }
}

const varbitOperand = (value: unknown): BitValue => {
  if (!(value instanceof Varbit)) throw new TypeError('The operand of a varbit is a varbit')
  return wrapped(varbitPayloadOf(value))
}
class VarbitNull extends Typed<'varbit', null> {
  constructor() {
    super(typedToken(), 'varbit', null)
  }
}

const fromText = <V>(text: string, made: (payload: BitPayload) => V): Result<V, SqlError> => {
  if (typeof text !== 'string') throw new TypeError('A bit string is made from a string')
  return result(bitFromText(wrapText(text)), made)
}
const fromBools = <V>(
  bits: readonly boolean[],
  made: (payload: BitPayload) => V,
): Result<V, SqlError> => {
  if (!Array.isArray(bits)) throw new TypeError('A bit string is made from an array of booleans')
  const bytes = new Uint8Array(Math.ceil(bits.length / 8))
  for (let position = 0; position < bits.length; position++) {
    const bit: unknown = bits[position]
    if (typeof bit !== 'boolean') throw new TypeError('A bit is a boolean')
    if (bit) bytes[position >> 3]! |= 0x80 >> (position & 7)
  }
  return result(bitFromBytes(bytes, BigInt(bits.length)), made)
}

export interface BitType extends Constructor<[text: string], Bit>, NullType<'bit'> {
  /**
   * Reads text as the server reads a bit parameter: binary digits, with or without a b before
   * them, or hexadecimal digits after an x. Anything else is refused with the server's error.
   */
  (text: string): BitResult
  /** The bit of these bits, the leftmost first; more than a bit holds are refused. */
  readonly fromBools: Constructor<[bits: readonly boolean[]], Bit>
}

export interface VarbitType extends Constructor<[text: string], Varbit>, NullType<'varbit'> {
  /**
   * Reads text as the server reads a varbit parameter: binary digits, with or without a b before
   * them, or hexadecimal digits after an x. Anything else is refused with the server's error.
   */
  (text: string): VarbitResult
  /** The varbit of these bits, the leftmost first; more than a varbit holds are refused. */
  readonly fromBools: Constructor<[bits: readonly boolean[]], Varbit>
}

/** bit. */
export const bit: BitType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => fromText(text, bitMade), {
    must: (text: string): Bit => must(fromText(text, bitMade)),
    fromBools: /* @__PURE__ */ constructor((bits: readonly boolean[]) => fromBools(bits, bitMade)),
    null: /* @__PURE__ */ new BitNull(),
  }),
)

/** varbit. */
export const varbit: VarbitType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => fromText(text, varbitMade), {
    must: (text: string): Varbit => must(fromText(text, varbitMade)),
    fromBools: /* @__PURE__ */ constructor((bits: readonly boolean[]) =>
      fromBools(bits, varbitMade),
    ),
    null: /* @__PURE__ */ new VarbitNull(),
  }),
)

// The evaluator's payload of a bit string, and the bit string of one, for the codecs and the checks.
export const bitPayload = (value: Bit): BitPayload => bitPayloadOf(value)
export const bitOfPayload = (payload: BitPayload): Bit => bitMade(payload)
export const varbitPayload = (value: Varbit): BitPayload => varbitPayloadOf(value)
export const varbitOfPayload = (payload: BitPayload): Varbit => varbitMade(payload)
