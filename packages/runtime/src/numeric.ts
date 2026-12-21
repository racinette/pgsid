import { numericText } from './evaluator/checkruntime/numeric.js'
import {
  makeInt4Value,
  makeNumericValue,
  makeTextValue,
  sqlErrorMessage,
  type Int4Value,
  type NumericValue,
} from './evaluator/checkruntime/values.js'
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
  sign2rsu,
} from './evaluator/pg_catalog/numeric_inspection.js'
import { roundMmpo, roundOtcq, truncDghz, truncHay3 } from './evaluator/pg_catalog/numeric_round.js'
import { scalarNumericFromText } from './evaluator/pg_catalog/scalar_input.js'

// The evaluator is one module for each of its source files, and this one names those that hold
// what a numeric calls, so that reading a numeric loads no other part of the evaluator.
export interface PgsidNumeric {
  readonly [Symbol.toStringTag]: 'PgsidNumeric'
  toString(): string
  toJSON(): string
  toNumber(): number
  add(other: PgsidNumeric): PgsidNumericResult
  sub(other: PgsidNumeric): PgsidNumericResult
  mul(other: PgsidNumeric): PgsidNumericResult
  div(other: PgsidNumeric): PgsidNumericResult
  mod(other: PgsidNumeric): PgsidNumericResult
  neg(): PgsidNumeric
  abs(): PgsidNumeric
  round(scale?: number): PgsidNumericResult
  trunc(scale?: number): PgsidNumeric
  compare(other: PgsidNumeric): -1 | 0 | 1
  equals(other: PgsidNumeric): boolean
  isNaN(): boolean
  isInfinite(): boolean
  sign(): number
}
export type PgsidNumericResult =
  | { readonly ok: true; readonly value: PgsidNumeric }
  | { readonly ok: false; readonly error: PgsidNumericError }
export interface PgsidNumericError extends globalThis.Error {
  readonly kind: 'sql'
  readonly code: string
}
const numericBrand = Symbol.for('pgsid.numeric')
const numericTexts = new WeakMap<object, string>()
class NumericSqlError extends Error implements PgsidNumericError {
  readonly kind = 'sql'
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SqlError'
    this.code = code
  }
}
function numericResult(value: NumericValue): PgsidNumericResult {
  if (value.kind === 'Value') return { ok: true, value: numericOf(numericText(value.value)) }
  if (value.kind === 'Error')
    return {
      ok: false,
      error: new NumericSqlError(
        value.value.state.toString(36).toUpperCase().padStart(5, '0'),
        sqlErrorMessage(value.value).message,
      ),
    }
  throw new Error('The numeric operation has no result')
}
// An operation PostgreSQL never refuses; an error from it is the evaluator's fault.
function numericValue(value: NumericValue): PgsidNumeric {
  const result = numericResult(value)
  if (!result.ok) throw result.error
  return result.value
}
function numericOperand(value: unknown): NumericValue {
  const operand = isNumeric(value) ? makeNumericValue(value.toString()) : null
  if (operand?.kind !== 'Value') throw new TypeError('A numeric operand must be a numeric value')
  return operand
}
function numericScale(scale: number): Int4Value {
  if (!Number.isInteger(scale) || scale < -2147483648 || scale > 2147483647)
    throw new TypeError('A numeric scale must be a 32-bit integer')
  return makeInt4Value(scale)
}
class Numeric implements PgsidNumeric {
  constructor(text: string) {
    numericTexts.set(this, text)
  }
  get [Symbol.toStringTag](): 'PgsidNumeric' {
    return 'PgsidNumeric'
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the number.
    if (hint !== 'string')
      throw new TypeError('A numeric value is compared and computed with its methods')
    return this.toString()
  }
  toString(): string {
    return numericTexts.get(this)!
  }
  toJSON(): string {
    return this.toString()
  }
  // The nearest double, so precision beyond it, and the scale, are lost.
  toNumber(): number {
    return Number(this.toString())
  }
  add(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(numericAddO3d7(numericOperand(this), numericOperand(other)))
  }
  sub(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(numericSubYs09(numericOperand(this), numericOperand(other)))
  }
  mul(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(numericMulBj4l(numericOperand(this), numericOperand(other)))
  }
  div(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(numericDivPnzm(numericOperand(this), numericOperand(other)))
  }
  mod(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(numericMod8ywz(numericOperand(this), numericOperand(other)))
  }
  neg(): PgsidNumeric {
    return numericValue(numericUminusWcmy(numericOperand(this)))
  }
  abs(): PgsidNumeric {
    return numericValue(numericAbs6g5e(numericOperand(this)))
  }
  round(scale?: number): PgsidNumericResult {
    return numericResult(
      scale === undefined
        ? roundMmpo(numericOperand(this))
        : roundOtcq(numericOperand(this), numericScale(scale)),
    )
  }
  trunc(scale?: number): PgsidNumeric {
    return numericValue(
      scale === undefined
        ? truncDghz(numericOperand(this))
        : truncHay3(numericOperand(this), numericScale(scale)),
    )
  }
  // PostgreSQL's order, in which NaN equals itself and follows every other value.
  compare(other: PgsidNumeric): -1 | 0 | 1 {
    const result = numericCmp6h4s(numericOperand(this), numericOperand(other))
    if (result.kind !== 'Value') throw new Error('The numeric comparison has no result')
    return Math.sign(result.value) as -1 | 0 | 1
  }
  equals(other: PgsidNumeric): boolean {
    const result = numericEqFw7r(numericOperand(this), numericOperand(other))
    if (result.kind !== 'Value') throw new Error('The numeric comparison has no result')
    return result.value
  }
  isNaN(): boolean {
    return this.toString() === 'NaN'
  }
  isInfinite(): boolean {
    return this.toString() === 'Infinity' || this.toString() === '-Infinity'
  }
  // -1, 0 or 1, or NaN for NaN.
  sign(): number {
    return Number(numericValue(sign2rsu(numericOperand(this))).toString())
  }
}
Object.defineProperty(Numeric.prototype, numericBrand, { value: true })
function numericOf(text: string): PgsidNumeric {
  return Object.freeze(new Numeric(text))
}
export function isNumeric(value: unknown): value is PgsidNumeric {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[numericBrand] === true
  )
}
// A numeric from a bigint, or from its text, read as PostgreSQL reads numeric input, which can
// refuse it.
export function numeric(value: bigint): PgsidNumeric
export function numeric(value: string): PgsidNumericResult
export function numeric(value: string | bigint): PgsidNumeric | PgsidNumericResult {
  if (typeof value === 'bigint') return numericOf(value.toString())
  if (typeof value !== 'string') throw new TypeError('A numeric is made from a string or a bigint')
  return numericResult(scalarNumericFromText(makeTextValue(value)))
}
// A numeric the server sent, whose text is already numeric output.
export function numericFromServer(text: string): PgsidNumeric {
  return numericOf(text)
}
