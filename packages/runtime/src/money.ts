import type { MoneyValue } from './evaluator/checkruntime/values.js'
import { cashCmpUvwe, cashEqJe3y } from './evaluator/pg_catalog/money_core.js'
import { moneyFromDigits } from './evaluator/pg_catalog/money_parts.js'
import { result } from './pg/results.js'
import type { Result, SqlError } from './queryable.js'

// The money amount's class and constructor, with the payload accessors the codec and the checks
// read: the public module re-exports the class and the constructor alone. The evaluator modules
// named here hold what an amount calls, so that reading one loads no other part of the evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.money')
let made: (units: bigint) => Money

export type MoneyResult = Result<Money, SqlError>

/**
 * A PostgreSQL money amount: a count of the currency's smallest unit. Its constructor is private:
 * `pg.money` makes one from the count. It is frozen.
 */
export class Money {
  readonly #units: bigint
  private constructor(token: symbol, units: bigint) {
    if (token !== making) throw new TypeError('A money amount is made by pg.money')
    this.#units = units
    Object.freeze(this)
  }
  static {
    made = (units) => new Money(making, units)
  }
  /** The count of the currency's smallest unit. */
  get units(): bigint {
    return this.#units
  }
  /**
   * The count's digits. The server's text depends on the session's monetary locale: this is not
   * that text, and is never sent.
   */
  toString(): string {
    return this.#units.toString()
  }
  /** A string two amounts share exactly when they are equal, for a Map or a Set: the digits. */
  key(): string {
    return this.toString()
  }
  /** A money amount is a JSON string of its digits. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the counts are the same. */
  equals(other: Money): boolean {
    const equal = cashEqJe3y(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** The order of the counts. */
  compare(other: Money): -1 | 0 | 1 {
    const order = cashCmpUvwe(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the counts.
    if (hint !== 'string') throw new TypeError('A money amount is compared by its methods')
    return this.toString()
  }
}

const undecided = (): Error => new Error('The evaluator left a comparison of money undecided')
const wrapped = (value: Money): MoneyValue => ({ kind: 'Value', value: value.units })
const operand = (value: unknown): MoneyValue => {
  if (!(value instanceof Money)) throw new TypeError('The operand of a money amount is one')
  return wrapped(value)
}

/**
 * The amount of a count of the currency's smallest unit, such as cents. A count past 64 bits is
 * refused as the server refuses arithmetic that passes them. For a decimal amount, cast one to
 * money in the query: `$1::numeric::money`.
 */
export const money = (units: bigint): MoneyResult => {
  if (typeof units !== 'bigint') throw new TypeError('A money amount is made from a bigint')
  return result(moneyFromDigits(units.toString()), made)
}

// The amount of a count the server or the evaluator gave, for the codec and the checks.
export const moneyOfPayload = (units: bigint): Money => made(units)
