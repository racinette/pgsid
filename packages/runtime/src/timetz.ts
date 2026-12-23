import type { TimetzPayload, TimetzValue } from './evaluator/checkruntime/values.js'
import {
  timetzFromFields,
  timetzFromOffset,
  timetzToUtc,
} from './evaluator/pg_catalog/clock_fields.js'
import { timetzFromIsoText, timetzIsoText } from './evaluator/pg_catalog/clock_iso.js'
import { timetzCmpWy50, timetzEqH04s } from './evaluator/pg_catalog/time_core.js'
import type { Result, SqlError } from './queryable.js'
import { constructor, must, partRefusal, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { Time, timeOfPayload, timePayload } from './time.js'

// The timetz's class and type object, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the type object alone. The evaluator modules named here
// hold what a timetz calls, so that reading one loads no other part of the evaluator.

const making = Symbol('pgsid.timetz')
let payloadOf: (value: Timetz) => TimetzPayload
let made: (payload: TimetzPayload) => Timetz

export type TimetzResult = Result<Timetz, SqlError>

/**
 * A PostgreSQL time with time zone: a time of day and the offset from UTC it was read at, within
 * 15:59:59 either way. Its constructor is private: `pg.timetz` makes one from its fields, from a
 * time and an offset or from ISO 8601 text, and refuses what the server refuses. It is frozen.
 */
export class Timetz {
  // The reading, and the server's zone field, seconds west of UTC.
  readonly #payload: TimetzPayload
  private constructor(token: symbol, payload: TimetzPayload) {
    if (token !== making) throw new TypeError('A timetz is made by pg.timetz')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Timetz(making, payload)
  }
  /** The time of day as written, whatever the offset. */
  get time(): Time {
    return timeOfPayload(this.#payload.time)
  }
  /** The count of microseconds since midnight of the time as written. */
  get microseconds(): bigint {
    return this.#payload.time
  }
  /** The offset in seconds east of UTC. */
  get offsetSeconds(): number {
    return 0 - this.#payload.zone
  }
  /** The fields of the time as written, and the offset. */
  fields(): {
    hour: number
    minute: number
    second: number
    microsecond: number
    offsetSeconds: number
  } {
    return { ...this.time.fields(), offsetSeconds: this.offsetSeconds }
  }
  /** The time of day at UTC, within one day: 24:00:00 at UTC is midnight. */
  toUtc(): Time {
    return must(result(timetzToUtc(this.#payload), timeOfPayload))
  }
  /**
   * A time's text followed by the offset, with seconds only where it has them:
   * 10:11:12.500000+02:00.
   */
  toString(): string {
    return timetzIsoText(this.#payload)
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: the value's text. */
  key(): string {
    return this.toString()
  }
  /** A timetz is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both the times and the offsets are the same. */
  equals(other: Timetz): boolean {
    const equal = timetzEqH04s(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /**
   * PostgreSQL's order: by the time less the offset, which is not brought within one day, then by
   * the offset, the larger first.
   */
  compare(other: Timetz): -1 | 0 | 1 {
    const order = timetzCmpWy50(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the value.
    if (hint !== 'string') throw new TypeError('A timetz is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Timetz): TimetzValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): TimetzValue => {
  if (!(value instanceof Timetz)) throw new TypeError('The operand of a timetz is a timetz')
  return wrapped(value)
}
const undecided = (): Error => new Error('The evaluator left a timetz comparison undecided')

class TimetzNull extends Typed<'timetz', null> {
  constructor() {
    super(typedToken(), 'timetz', null)
  }
}

type Fields = [
  hour: number,
  minute: number,
  second: number,
  microsecond: number,
  offsetSeconds: number,
]

const fromFields = (...fields: Fields): TimetzResult => {
  const [hour, minute, second, microsecond, offsetSeconds] = fields
  return (
    partRefusal({ hour, minute, second, microsecond, 'offset in seconds': offsetSeconds }) ??
    result(timetzFromFields(...fields), made)
  )
}
const fromTime = (time: Time, offsetSeconds: number): TimetzResult => {
  if (!(time instanceof Time)) throw new TypeError('A timetz is made of a time and an offset')
  return (
    partRefusal({ 'offset in seconds': offsetSeconds }) ??
    result(timetzFromOffset(timePayload(time), offsetSeconds), made)
  )
}
const fromText = (text: string): TimetzResult => {
  if (typeof text !== 'string') throw new TypeError('A timetz is parsed from a string')
  return result(timetzFromIsoText(text), made)
}

export interface TimetzType extends Constructor<Fields, Timetz>, NullType<'timetz'> {
  /**
   * The time of fields `pg.time` takes, at an offset in seconds east of UTC. Fields that are no
   * time, and an offset past 15:59:59, are refused with the server's error.
   */
  (
    hour: number,
    minute: number,
    second: number,
    microsecond: number,
    offsetSeconds: number,
  ): TimetzResult
  /** A time at an offset in seconds east of UTC. */
  readonly of: Constructor<[time: Time, offsetSeconds: number], Timetz>
  /**
   * Reads a time's text followed by its offset, Z, +02:00 or +05:30:15. No other form the server
   * takes is read, text without an offset least of all, which depends on the session.
   */
  readonly parse: Constructor<[text: string], Timetz>
}

/** time with time zone. */
export const timetz: TimetzType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((...fields: Fields) => fromFields(...fields), {
    must: (...fields: Fields): Timetz => must(fromFields(...fields)),
    of: /* @__PURE__ */ constructor(fromTime),
    parse: /* @__PURE__ */ constructor(fromText),
    null: /* @__PURE__ */ new TimetzNull(),
  }),
)

// The evaluator's payload of a timetz, and the timetz of one, for the codec and the checks.
export const timetzPayload = (value: Timetz): TimetzPayload => payloadOf(value)
export const timetzOfPayload = (payload: TimetzPayload): Timetz => made(payload)
