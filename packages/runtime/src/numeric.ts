import {
  numericSignNan,
  numericSignNinf,
  numericSignPinf,
  numericText,
  type NumericVar,
} from './evaluator/checkruntime/numeric.js'
import {
  makeNumericValue,
  numericValueIdentical,
  type Float8Value,
  type NumericValue,
} from './evaluator/checkruntime/values.js'
import { float8Bkfn, numericEv2s } from './evaluator/pg_catalog/float_numeric.js'
import { numericEqFw7r } from './evaluator/pg_catalog/numeric.js'
import {
  numericAddO3d7,
  numericMulBj4l,
  numericSubYs09,
} from './evaluator/pg_catalog/numeric_arithmetic.js'
import { numericDivPnzm, numericMod8ywz } from './evaluator/pg_catalog/numeric_division.js'
import {
  numericAbs6g5e,
  numericCmp6h4s,
  numericUminusWcmy,
  scaleSvql,
  trimScale3rbp,
} from './evaluator/pg_catalog/numeric_inspection.js'
import { numericExactInteger, numericIsInteger } from './evaluator/pg_catalog/numeric_integer.js'
import { roundOtcq, truncHay3 } from './evaluator/pg_catalog/numeric_round.js'
import { scalarNumericFromText } from './evaluator/pg_catalog/scalar_input.js'
import type { Result, SqlError } from './queryable.js'
import { int4 } from './pg/integers.js'
import { evaluated, expect } from './pg/refusal.js'
import { Typed, typedToken, type Int4, type NullType } from './pg/typed.js'
import { unwrapFloat8, wrapFloat8, wrapInt4, wrapText } from './wraps.js'

// The numeric's class and type object, with the accessors of what a value holds that the codec and
// the checks call: the public module re-exports the class and the type object alone. The evaluator
// modules named here hold what a numeric calls, so that reading one loads no other part of the
// evaluator.

const making = Symbol('pgsid.numeric')
let payloadOf: (value: Numeric) => NumericVar
let received: (text: string) => Numeric
let made: (payload: NumericVar) => Numeric

export type NumericResult = Result<Numeric, SqlError>

/**
 * A PostgreSQL numeric: exact, keeping its display scale, NaN and the infinities, with
 * PostgreSQL's own arithmetic, equality and order. Its constructor is private: `pg.numeric` makes
 * one from text, read as numeric input reads it, from a bigint or from a double. It is frozen.
 *
 * A column's precision and scale are no part of a value: the server rounds what is written to a
 * `numeric(5,2)` column, or refuses it.
 *
 * A value read from a row keeps the server's text, and is read as a number when something first
 * needs the number. Only then does text that is no numeric throw.
 */
export class Numeric {
  // One of the two is given; the other is made of it when first needed, and kept.
  #text: string | undefined
  #payload: NumericVar | undefined
  private constructor(token: symbol, text: string | undefined, payload: NumericVar | undefined) {
    if (token !== making) throw new TypeError('A numeric is made by pg.numeric')
    this.#text = text
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => (value.#payload ??= read(value.#text!))
    received = (text) => new Numeric(making, text, undefined)
    made = (payload) => new Numeric(making, undefined, payload)
  }
  /** The server's text, which shows the value's scale: 19.90. */
  toString(): string {
    return (this.#text ??= numericText(this.#payload!))
  }
  /** A numeric is a JSON string of its text, since a JSON number would round it. */
  toJSON(): string {
    return this.toString()
  }
  /**
   * The server's cast to double precision: the nearest number, which keeps neither the scale nor
   * the digits beyond a double's. A finite value too large or too small for one is refused.
   */
  toNumber(): Result<number, SqlError> {
    const value: Float8Value = float8Bkfn(wrapped(this))
    if (value.kind === 'UnspecifiedNan') return { ok: true, value: NaN }
    return result(value, unwrapFloat8)
  }
  /**
   * The whole number the value is. It never rounds: a value with a fraction is refused, as are NaN
   * and the infinities.
   */
  toBigInt(): Result<bigint, SqlError> {
    return result(numericExactInteger(payloadOf(this)), (whole: NumericVar) =>
      BigInt(numericText(whole)),
    )
  }
  /** How many digits after the decimal point the text shows; null for NaN and the infinities. */
  get scale(): number | null {
    const scale = scaleSvql(wrapped(this))
    return scale.kind === 'Value' ? scale.value : null
  }
  /** Whether the value is a finite whole number, whatever its scale: 1.00 is one. */
  get isInteger(): boolean {
    return numericIsInteger(payloadOf(this))
  }
  isNaN(): boolean {
    return payloadOf(this).sign === numericSignNan
  }
  isInfinite(): boolean {
    const { sign } = payloadOf(this)
    return sign === numericSignPinf || sign === numericSignNinf
  }
  /** -1, 0 or 1; null for NaN. */
  sign(): -1 | 0 | 1 | null {
    const { sign, digits } = payloadOf(this)
    if (sign === numericSignNan) return null
    if (sign === numericSignPinf) return 1
    if (sign === numericSignNinf) return -1
    return digits.length === 0 ? 0 : sign < 0 ? -1 : 1
  }
  /** Whether the values are equal as PostgreSQL has it: scales do not count, and NaN equals NaN. */
  equals(other: Numeric): boolean {
    const equal = numericEqFw7r(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, in which NaN equals itself and follows every other value. */
  compare(other: Numeric): -1 | 0 | 1 {
    const order = numericCmp6h4s(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  /** Whether the other is the same value at the same scale: 1.50 is not identical to 1.5. */
  isIdentical(other: Numeric): boolean {
    return numericValueIdentical(wrapped(this), operand(other))
  }
  /**
   * A string two values share exactly when they are equal, for a Map or a Set: the value's text
   * without the zeros that end its fraction.
   */
  key(): string {
    return present(trimScale3rbp(wrapped(this))).toString()
  }
  add(other: Numeric): NumericResult {
    return result(numericAddO3d7(wrapped(this), operand(other)), made)
  }
  sub(other: Numeric): NumericResult {
    return result(numericSubYs09(wrapped(this), operand(other)), made)
  }
  mul(other: Numeric): NumericResult {
    return result(numericMulBj4l(wrapped(this), operand(other)), made)
  }
  div(other: Numeric): NumericResult {
    return result(numericDivPnzm(wrapped(this), operand(other)), made)
  }
  /** The remainder of the division, with the sign of this value. */
  mod(other: Numeric): NumericResult {
    return result(numericMod8ywz(wrapped(this), operand(other)), made)
  }
  /**
   * Rounds half away from zero to `scale` digits after the decimal point, before it where `scale`
   * is negative. A scale `pg.int4` refuses is refused with its error.
   */
  round(scale = 0): NumericResult {
    const digits = int4(scale)
    return digits.ok
      ? result(roundOtcq(wrapped(this), wrapInt4(digits.value.value as Int4)), made)
      : digits
  }
  /** Truncates as `round` rounds: only the scale can be refused. */
  trunc(scale = 0): NumericResult {
    const digits = int4(scale)
    return digits.ok
      ? result(truncHay3(wrapped(this), wrapInt4(digits.value.value as Int4)), made)
      : digits
  }
  neg(): Numeric {
    return present(numericUminusWcmy(wrapped(this)))
  }
  abs(): Numeric {
    return present(numericAbs6g5e(wrapped(this)))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the number.
    if (hint !== 'string') throw new TypeError('A numeric is computed and compared by its methods')
    return this.toString()
  }
}

// The payload of the text the server sent.
function read(text: string): NumericVar {
  const value = makeNumericValue(text)
  if (value.kind !== 'Value') throw new Error('The server sent text that is no numeric')
  return value.value
}

const wrapped = (value: Numeric): NumericValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): NumericValue => {
  if (!(value instanceof Numeric)) throw new TypeError('The operand of a numeric is a numeric')
  return wrapped(value)
}

const undecided = (): Error => new Error('The evaluator left a numeric comparison undecided')
function result<T, V>(
  value: { readonly kind: string; readonly value?: unknown },
  of: (payload: T) => V,
): Result<V, SqlError> {
  const read = evaluated(value, of)
  return 'error' in read ? { ok: false, error: read.error } : { ok: true, value: read.value }
}
const must = (read: NumericResult): Numeric => {
  if (!read.ok) throw read.error
  return read.value
}
// The value of an operation the server refuses for no numeric.
const present = (value: NumericValue): Numeric => must(result(value, made))

class NumericNull extends Typed<'numeric', null> {
  constructor() {
    super(typedToken(), 'numeric', null)
  }
}

const numericOf = (value: string | bigint): NumericResult => {
  if (typeof value !== 'string' && typeof value !== 'bigint')
    throw new TypeError('A numeric is made from a string or a bigint')
  return result(scalarNumericFromText(wrapText(value.toString())), made)
}

export interface NumericType extends NullType<'numeric'> {
  /**
   * Reads text as numeric input does, keeping the scale written, or takes a bigint at scale 0.
   * What the server refuses is refused with its error.
   */
  (value: string | bigint): NumericResult
  /** As the call, throwing the error of a refused value. */
  must(value: string | bigint): Numeric
  /**
   * The server's cast from double precision, which keeps 15 significant digits: 0.1 + 0.2 becomes
   * 0.3.
   */
  fromFloat8(value: number): Numeric
}

/** numeric. */
export const numeric: NumericType = Object.freeze(
  Object.assign((value: string | bigint) => numericOf(value), {
    must: (value: string | bigint): Numeric => must(numericOf(value)),
    fromFloat8(value: number): Numeric {
      expect(value, 'number', 'numeric')
      return present(numericEv2s(wrapFloat8(value)))
    },
    null: new NumericNull(),
  }),
)

// The evaluator's payload of a numeric, the numeric of one, and that of text the server sent, for
// the codec and the checks.
export const numericPayload = (value: Numeric): NumericVar => payloadOf(value)
export const numericOfPayload = (payload: NumericVar): Numeric => made(payload)
export const numericOfServerText = (text: string): Numeric => received(text)
