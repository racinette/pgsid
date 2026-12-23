import type { TimeValue } from './evaluator/checkruntime/values.js'
import {
  clockFields,
  timeFromFields,
  timeFromMicroseconds,
} from './evaluator/pg_catalog/clock_fields.js'
import { timeFromIsoText, timeIsoText } from './evaluator/pg_catalog/clock_iso.js'
import { timeCmpRxkq, timeEq6vbi } from './evaluator/pg_catalog/time_core.js'
import type { Result, SqlError } from './queryable.js'
import { constructor, must, partRefusal, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'

// The time's class and type object, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the type object alone. The evaluator modules named here
// hold what a time calls, so that reading one loads no other part of the evaluator.

const making = Symbol('pgsid.time')
let payloadOf: (value: Time) => bigint
let made: (microseconds: bigint) => Time

export type TimeResult = Result<Time, SqlError>

/**
 * A PostgreSQL time: a time of day to the microsecond, from midnight to 24:00:00, which is a value
 * of its own and the greatest. Its constructor is private: `pg.time` makes one from its fields, from
 * a count or from ISO 8601 text, and refuses what the server refuses. It is frozen.
 */
export class Time {
  /** The count of microseconds since midnight, 0n to 86400000000n. */
  readonly microseconds: bigint
  private constructor(token: symbol, microseconds: bigint) {
    if (token !== making) throw new TypeError('A time is made by pg.time')
    this.microseconds = microseconds
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.microseconds
    made = (microseconds) => new Time(making, microseconds)
  }
  /** The fields of the time, which has hour 24 at the end of the day. */
  fields(): { hour: number; minute: number; second: number; microsecond: number } {
    const { hour, minute, second, microsecond } = clockFields(this.microseconds)
    return { hour, minute, second, microsecond }
  }
  /** ISO 8601 text with six fraction digits: 10:11:12.500000. */
  toString(): string {
    return timeIsoText(this.microseconds)
  }
  /** A string two times share exactly when they are equal, for a Map or a Set: the time's text. */
  key(): string {
    return this.toString()
  }
  /** A time is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the times are the same; 24:00:00 is not midnight. */
  equals(other: Time): boolean {
    const equal = timeEq6vbi(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, in which 24:00:00 is last. */
  compare(other: Time): -1 | 0 | 1 {
    const order = timeCmpRxkq(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the count.
    if (hint !== 'string') throw new TypeError('A time is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Time): TimeValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): TimeValue => {
  if (!(value instanceof Time)) throw new TypeError('The operand of a time is a time')
  return wrapped(value)
}
const undecided = (): Error => new Error('The evaluator left a time comparison undecided')

class TimeNull extends Typed<'time', null> {
  constructor() {
    super(typedToken(), 'time', null)
  }
}

const fromFields = (hour: number, minute = 0, second = 0, microsecond = 0): TimeResult =>
  partRefusal({ hour, minute, second, microsecond }) ??
  result(timeFromFields(hour, minute, second, microsecond), made)
const fromCount = (microseconds: bigint): TimeResult => {
  if (typeof microseconds !== 'bigint') throw new TypeError('A count of microseconds is a bigint')
  // A count past 64 bits is as far out of range as a negative one, and the evaluator holds none.
  const held = BigInt.asIntN(64, microseconds) === microseconds
  return result(timeFromMicroseconds(held ? microseconds : -1n), made)
}
const fromText = (text: string): TimeResult => {
  if (typeof text !== 'string') throw new TypeError('A time is parsed from a string')
  return result(timeFromIsoText(text), made)
}

type Fields = [hour: number, minute?: number, second?: number, microsecond?: number]

export interface TimeType extends Constructor<Fields, Time>, NullType<'time'> {
  /**
   * The time of an hour, a minute, a second and a microsecond, each 0 where it is left out. Second
   * 60 with no microseconds is the next minute, and hour 24 is the end of the day. Fields that are
   * no time are refused with the server's error.
   */
  (hour: number, minute?: number, second?: number, microsecond?: number): TimeResult
  /**
   * Reads ISO 8601 text, HH:MM:SS with an optional fraction, which the server's rounding brings to
   * six digits. No other form the server takes is read, an offset least of all, which it ignores.
   */
  readonly parse: Constructor<[text: string], Time>
  /** The time of a count of microseconds since midnight. */
  readonly fromMicroseconds: Constructor<[microseconds: bigint], Time>
}

/** time without time zone. */
export const time: TimeType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((...fields: Fields) => fromFields(...fields), {
    must: (...fields: Fields): Time => must(fromFields(...fields)),
    parse: /* @__PURE__ */ constructor(fromText),
    fromMicroseconds: /* @__PURE__ */ constructor(fromCount),
    null: /* @__PURE__ */ new TimeNull(),
  }),
)

// The evaluator's payload of a time, and the time of one, for the codec and the checks.
export const timePayload = (value: Time): bigint => payloadOf(value)
export const timeOfPayload = (microseconds: bigint): Time => made(microseconds)
