import { civilDays } from './codecs.js'
import { dateFromFields, makeDateValue, type DateValue } from './evaluator/checkruntime/values.js'
import { dateFields } from './evaluator/pg_catalog/calendar_fields.js'
import { dateEqD4us } from './evaluator/pg_catalog/date.js'
import { dateCanonicalText, dateFromIsoText } from './evaluator/pg_catalog/date_iso.js'
import { dateCmpU18z } from './evaluator/pg_catalog/temporal_support.js'
import { SqlError, type Result } from './queryable.js'
import { partRefusal, result } from './pg/results.js'

// The date's class and constructors, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the constructors alone. The evaluator modules named here
// hold what a date calls, so that reading one loads no other part of the evaluator.

const making = /* @__PURE__ */ Symbol('pgsid.date')
let payloadOf: (value: Date) => number
let made: (days: number) => Date

export type DateResult = Result<Date, SqlError>

// The payload counts days from 2000-01-01, and its extremes are the infinities; a JavaScript Date
// counts milliseconds from 1970-01-01, up to 100000000 days either way.
const infinite = 2147483647
const negInfinite = -2147483648
const unixDays = 10957
const dayMilliseconds = 86400000
const javascriptDays = 100000000

/**
 * A PostgreSQL date: a calendar day from 4714-11-24 BC to 5874897-12-31, or one of the infinities.
 * Its constructor is private: `pg.date` makes one from a year, a month and a day, `pg.parseDate`
 * from ISO 8601 text, and `pg.dateFromUtc` and `pg.dateFromLocal` from a JavaScript Date, and each
 * refuses what the server refuses. It is frozen.
 *
 * Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43.
 */
export class Date {
  readonly #days: number
  private constructor(token: symbol, days: number) {
    if (token !== making) throw new TypeError('A date is made by pg.date')
    this.#days = days
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#days
    made = (days) => new Date(making, days)
  }
  /** Whether the date is a calendar day, not an infinity. */
  get isFinite(): boolean {
    return this.#days !== infinite && this.#days !== negInfinite
  }
  /** The astronomical year, the month and the day; null for an infinity. */
  ymd(): { year: number; month: number; day: number } | null {
    if (!this.isFinite) return null
    const { year, month, day } = dateFields(this.#days)
    return { year, month, day }
  }
  /**
   * ISO 8601 text: 2026-12-20, with a sign and at least six digits for a year outside 0 to 9999, or
   * infinity or -infinity.
   */
  toString(): string {
    return dateCanonicalText(this.#days)
  }
  /** A string two dates share exactly when they are equal, for a Map or a Set: the date's text. */
  key(): string {
    return this.toString()
  }
  /** A date is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Midnight UTC of the day; null for an infinity and for a day no JavaScript Date reaches. */
  toUtc(): globalThis.Date | null {
    const days = this.#days + unixDays
    return Math.abs(days) <= javascriptDays ? new globalThis.Date(days * dayMilliseconds) : null
  }
  /**
   * Midnight of the day in the process's time zone, or the first moment after it where the zone
   * skips midnight; null for an infinity and for a day no JavaScript Date reaches.
   */
  toLocal(): globalThis.Date | null {
    const day = this.ymd()
    if (day === null) return null
    const midnight = new globalThis.Date(2000, 0, 1)
    midnight.setFullYear(day.year, day.month - 1, day.day)
    return Number.isNaN(midnight.getTime()) ? null : midnight
  }
  /** Whether the dates are the same day, or the same infinity. */
  equals(other: Date): boolean {
    const equal = dateEqD4us(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, with the infinities at its ends. */
  compare(other: Date): -1 | 0 | 1 {
    const order = dateCmpU18z(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the day.
    if (hint !== 'string') throw new TypeError('A date is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Date): DateValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): DateValue => {
  if (!(value instanceof Date)) throw new TypeError('The operand of a date is a date')
  return wrapped(value)
}
const undecided = (): Error => new Error('The evaluator left a date comparison undecided')

/**
 * The day of an astronomical year, a month and a day. One the calendar does not have, or a date
 * does not reach, is refused with the server's error.
 */
export const date = (year: number, month: number, day: number): DateResult =>
  partRefusal({ year, month, day }) ?? result(dateFromFields(year, month, day), made)

/**
 * Reads ISO 8601 text of the forms a date's `toString` writes, and no other form the server takes,
 * since those depend on the session.
 */
export const parseDate = (text: string): DateResult => {
  if (typeof text !== 'string') throw new TypeError('A date is parsed from a string')
  return result(dateFromIsoText(text), made)
}

const fromDay = (
  value: globalThis.Date,
  day: (value: globalThis.Date) => [number, number, number],
): DateResult => {
  if (!(value instanceof globalThis.Date))
    throw new TypeError('A date is converted from a JavaScript Date')
  if (Number.isNaN(value.getTime()))
    return { ok: false, error: new SqlError('22023', 'the JavaScript Date is invalid') }
  const [year, month, date] = day(value)
  return result(makeDateValue(civilDays(year, month + 1, date) - unixDays), made)
}

/** The day a JavaScript Date reads in UTC. */
export const dateFromUtc = (value: globalThis.Date): DateResult =>
  fromDay(value, (at) => [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()])

/** The day a JavaScript Date reads in the process's time zone. */
export const dateFromLocal = (value: globalThis.Date): DateResult =>
  fromDay(value, (at) => [at.getFullYear(), at.getMonth(), at.getDate()])

/** The infinity after every day. */
export const dateInfinity: Date = /* @__PURE__ */ made!(infinite)
/** The infinity before every day. */
export const dateNegInfinity: Date = /* @__PURE__ */ made!(negInfinite)

// The evaluator's payload of a date, and the date of one, for the codec and the checks.
export const datePayload = (value: Date): number => payloadOf(value)
export const dateOfPayload = (days: number): Date => made(days)
