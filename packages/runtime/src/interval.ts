import {
  makeIntervalValue,
  type IntervalPayload,
  type IntervalValue,
} from './evaluator/checkruntime/values.js'
import {
  intervalFields,
  intervalFromFields,
  intervalKey,
} from './evaluator/pg_catalog/interval_fields.js'
import { intervalFromIsoText, intervalIsoText } from './evaluator/pg_catalog/interval_iso.js'
import {
  intervalCmpSwxt,
  intervalEq3wnh,
  intervalSpecial,
} from './evaluator/pg_catalog/time_core.js'
import { SqlError, type Result } from './queryable.js'
import { constructor, must, partRefusal, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { UnansweredError } from './unanswered.js'

// The interval's class and type object, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the type object alone. The evaluator modules named here
// hold what an interval calls, so that reading one loads no other part of the evaluator.

const making = Symbol('pgsid.interval')
let payloadOf: (value: Interval) => IntervalPayload
let made: (payload: IntervalPayload) => Interval

export type IntervalResult = Result<Interval, SqlError>

/** The parts an interval is made of, each an integer of its own sign, and 0 where it is left out. */
export interface IntervalParts {
  years?: number | undefined
  months?: number | undefined
  weeks?: number | undefined
  days?: number | undefined
  hours?: number | undefined
  minutes?: number | undefined
  seconds?: number | undefined
  microseconds?: bigint | undefined
}

/** The fields PostgreSQL prints a finite interval by, each with the sign of the count it is of. */
export interface IntervalFields {
  years: number
  months: number
  days: number
  hours: bigint
  minutes: number
  seconds: number
  microseconds: number
}

/**
 * A PostgreSQL interval: a count of months, one of days and one of microseconds, which are kept
 * apart, or one of the infinities. Its constructor is private: `pg.interval` makes one from its
 * parts, from its three counts or from ISO 8601 text, and refuses what the server refuses. It is
 * frozen.
 *
 * Two intervals can be equal and not the same: a month equals thirty days and a day twenty-four
 * hours, as PostgreSQL compares them.
 */
export class Interval {
  readonly #payload: IntervalPayload
  private constructor(token: symbol, payload: IntervalPayload) {
    if (token !== making) throw new TypeError('An interval is made by pg.interval')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Interval(making, Object.freeze({ ...payload }))
  }
  /** Whether the interval is three counts, not an infinity. */
  get isFinite(): boolean {
    return intervalSpecial(this.#payload) === 0
  }
  /** The count of months; null for an infinity. */
  get months(): number | null {
    return this.isFinite ? this.#payload.months : null
  }
  /** The count of days; null for an infinity. */
  get days(): number | null {
    return this.isFinite ? this.#payload.days : null
  }
  /** The count of microseconds; null for an infinity. */
  get microseconds(): bigint | null {
    return this.isFinite ? this.#payload.time : null
  }
  /**
   * The years and months of the count of months, the days, and the clock of the count of
   * microseconds, whose hours pass 24 and a 32-bit integer; null for an infinity.
   */
  fields(): IntervalFields | null {
    if (!this.isFinite) return null
    const { years, months, days, hours, minutes, seconds, microseconds } = intervalFields(
      this.#payload,
    )
    return { years, months, days, hours, minutes, seconds, microseconds }
  }
  /**
   * The ISO 8601 duration the server prints under the iso_8601 style, P1Y2M25DT5H6M7.5S, each field
   * with its own sign and those of nothing left out, or infinity or -infinity.
   */
  toString(): string {
    return intervalIsoText(this.#payload)
  }
  /** A string two intervals share exactly when they are equal, for a Map or a Set. */
  key(): string {
    return intervalKey(this.#payload)
  }
  /** An interval is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** PostgreSQL's equality, in which a month is thirty days and a day twenty-four hours. */
  equals(other: Interval): boolean {
    const equal = intervalEq3wnh(wrapped(this), wrapped(operand(other)))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, which reckons as `equals` does, with the infinities at its ends. */
  compare(other: Interval): -1 | 0 | 1 {
    const order = intervalCmpSwxt(wrapped(this), wrapped(operand(other)))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  /** Whether the three counts are the same, as two intervals of one text have them. */
  isIdentical(other: Interval): boolean {
    const { months, days, time } = payloadOf(operand(other))
    return (
      this.#payload.months === months && this.#payload.days === days && this.#payload.time === time
    )
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the counts.
    if (hint !== 'string')
      throw new TypeError('An interval is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Interval): IntervalValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): Interval => {
  if (!(value instanceof Interval)) throw new TypeError('The operand of an interval is an interval')
  return value
}
const undecided = (): Error => new Error('The evaluator left an interval comparison undecided')

class IntervalNull extends Typed<'interval', null> {
  constructor() {
    super(typedToken(), 'interval', null)
  }
}

const isInt64 = (value: bigint): boolean => {
  if (typeof value !== 'bigint') throw new TypeError('A count of microseconds is a bigint')
  return BigInt.asIntN(64, value) === value
}

const fromParts = ({
  years = 0,
  months = 0,
  weeks = 0,
  days = 0,
  hours = 0,
  minutes = 0,
  seconds = 0,
  microseconds = 0n,
}: IntervalParts): IntervalResult => {
  const refused = partRefusal({ years, months, weeks, days, hours, minutes, seconds })
  if (refused) return refused
  if (!isInt64(microseconds))
    return {
      ok: false,
      error: new SqlError('22023', 'the microseconds is not a 64-bit integer: ' + microseconds),
    }
  return result(
    intervalFromFields(years, months, weeks, days, hours, minutes, seconds, microseconds),
    made,
  )
}
const fromCounts = (months: number, days: number, microseconds: bigint): IntervalResult => {
  for (const [name, count] of Object.entries({ months, days })) {
    // An integer past 32 bits is one interval input refuses; a fraction has no counterpart there.
    if (!Number.isInteger(count)) return partRefusal({ [name]: count })!
    if (count < -2147483648 || count > 2147483647)
      return { ok: false, error: new SqlError('22015', 'interval field value out of range') }
  }
  if (!isInt64(microseconds))
    return { ok: false, error: new SqlError('22008', 'interval out of range') }
  return result(makeIntervalValue(months, days, microseconds), made)
}
const fromText = (text: string): IntervalResult => {
  if (typeof text !== 'string') throw new TypeError('An interval is parsed from a string')
  const read = intervalFromIsoText(text)
  if (read.kind === 'Unknown')
    throw new UnansweredError(
      'interval',
      "The server's C library decides how it reads a number below the normal doubles.",
    )
  return result(read, made)
}

export interface IntervalType
  extends Constructor<[parts: IntervalParts], Interval>, NullType<'interval'> {
  /**
   * The interval of the parts, which `make_interval` folds: years into months, weeks into days, and
   * the rest into microseconds. Nothing passes from one of the three counts to another. Parts whose
   * interval is out of range are refused with the server's error.
   */
  (parts: IntervalParts): IntervalResult
  /**
   * The interval of the three counts it holds. The counts that stand for an infinity are that
   * infinity.
   */
  readonly of: Constructor<[months: number, days: number, microseconds: bigint], Interval>
  /**
   * Reads an ISO 8601 duration, whatever begins with P, as the server reads it: with weeks, a sign
   * and a fraction in any field, the form P0001-02-03T04:05:06, and seconds rounded to six digits.
   * No other form the server takes is read, since those depend on the session. Throws an
   * UnansweredError where the server's C library decides the text: one with a number too small for
   * a normal double.
   */
  readonly parse: Constructor<[text: string], Interval>
  readonly infinity: Interval
  readonly negInfinity: Interval
}

/** interval. */
export const interval: IntervalType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((parts: IntervalParts) => fromParts(parts), {
    must: (parts: IntervalParts): Interval => must(fromParts(parts)),
    of: /* @__PURE__ */ constructor(fromCounts),
    parse: /* @__PURE__ */ constructor(fromText),
    infinity: /* @__PURE__ */ made!({
      months: 2147483647,
      days: 2147483647,
      time: 9223372036854775807n,
    }),
    negInfinity: /* @__PURE__ */ made!({
      months: -2147483648,
      days: -2147483648,
      time: -9223372036854775808n,
    }),
    null: /* @__PURE__ */ new IntervalNull(),
  }),
)

// The evaluator's payload of an interval, and the interval of one, for the codec and the checks.
export const intervalPayload = (value: Interval): IntervalPayload => payloadOf(value)
export const intervalOfPayload = (payload: IntervalPayload): Interval => made(payload)
