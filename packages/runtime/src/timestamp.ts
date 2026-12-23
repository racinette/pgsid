import { civilDays } from './codecs.js'
import { makeTimestampValue, type TimestampValue } from './evaluator/checkruntime/values.js'
import { timestampCmpLpkm } from './evaluator/pg_catalog/temporal_support.js'
import { timestampEqJd79 } from './evaluator/pg_catalog/timestamp.js'
import { timestampFields, timestampFromFields } from './evaluator/pg_catalog/timestamp_fields.js'
import {
  timestampCanonicalText,
  timestampFromIsoText,
} from './evaluator/pg_catalog/timestamp_iso.js'
import { SqlError, type Result } from './queryable.js'
import { constructor, must, partRefusal, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'

// The timestamp's class and type object, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the type object alone. The evaluator modules named
// here hold what a timestamp calls, so that reading one loads no other part of the evaluator.

const making = Symbol('pgsid.timestamp')
let payloadOf: (value: Timestamp) => bigint
let made: (count: bigint) => Timestamp

export type TimestampResult = Result<Timestamp, SqlError>

// The payload counts microseconds from 2000-01-01, and its extremes are the infinities; a
// JavaScript Date counts milliseconds from 1970-01-01, up to 100000000 days either way.
const infinite = 9223372036854775807n
const negInfinite = -9223372036854775808n
const unixDays = 10957
const unixMicroseconds = 946684800000000n
const dayMicroseconds = 86400000000n
const javascriptMilliseconds = 8640000000000000n

/** The fields of a finite timestamp, whose year is astronomical. */
export interface TimestampFields {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  microsecond: number
}

/**
 * A PostgreSQL timestamp without time zone: a day and a clock from 4714-11-24 00:00:00 BC to
 * 294276-12-31 23:59:59.999999, or one of the infinities. It is no instant, and has no count from
 * the Unix epoch. Its constructor is private: `pg.timestamp` makes one from its fields, from ISO
 * 8601 text or from a JavaScript Date, and refuses what the server refuses. It is frozen.
 *
 * Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43.
 */
export class Timestamp {
  readonly #count: bigint
  private constructor(token: symbol, count: bigint) {
    if (token !== making) throw new TypeError('A timestamp is made by pg.timestamp')
    this.#count = count
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#count
    made = (count) => new Timestamp(making, count)
  }
  /** Whether the timestamp is a day and a clock, not an infinity. */
  get isFinite(): boolean {
    return this.#count !== infinite && this.#count !== negInfinite
  }
  /** The astronomical year, the month, the day and the clock; null for an infinity. */
  fields(): TimestampFields | null {
    if (!this.isFinite) return null
    const { year, month, day, hour, minute, second, microsecond } = timestampFields(this.#count)
    return { year, month, day, hour, minute, second, microsecond }
  }
  /**
   * ISO 8601 text with six fraction digits, 2026-12-20T10:11:12.500000, with a sign and at least
   * six digits for a year outside 0 to 9999, or infinity or -infinity.
   */
  toString(): string {
    return timestampCanonicalText(this.#count)
  }
  /** A string two timestamps share exactly when they are equal, for a Map or a Set: its text. */
  key(): string {
    return this.toString()
  }
  /** A timestamp is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /**
   * The JavaScript Date whose UTC fields these are, at the millisecond that contains the timestamp;
   * null for an infinity and for one no JavaScript Date reaches.
   */
  toUtc(): globalThis.Date | null {
    if (!this.isFinite) return null
    const count = this.#count + unixMicroseconds
    const milliseconds = count / 1000n - (count % 1000n < 0n ? 1n : 0n)
    return milliseconds < -javascriptMilliseconds || milliseconds > javascriptMilliseconds
      ? null
      : new globalThis.Date(Number(milliseconds))
  }
  /**
   * The JavaScript Date whose fields in the process's time zone these are, at the millisecond that
   * contains the timestamp, or a later one where the zone skips it; null for an infinity and for
   * one no JavaScript Date reaches.
   */
  toLocal(): globalThis.Date | null {
    const fields = this.fields()
    if (fields === null) return null
    const { year, month, day, hour, minute, second, microsecond } = fields
    const local = new globalThis.Date(2000, 0, 1)
    local.setFullYear(year, month - 1, day)
    local.setHours(hour, minute, second, Math.floor(microsecond / 1000))
    return Number.isNaN(local.getTime()) ? null : local
  }
  /** Whether the timestamps are the same day and clock, or the same infinity. */
  equals(other: Timestamp): boolean {
    const equal = timestampEqJd79(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, with the infinities at its ends. */
  compare(other: Timestamp): -1 | 0 | 1 {
    const order = timestampCmpLpkm(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the count.
    if (hint !== 'string')
      throw new TypeError('A timestamp is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Timestamp): TimestampValue => ({ kind: 'Value', value: payloadOf(value) })
const operand = (value: unknown): TimestampValue => {
  if (!(value instanceof Timestamp))
    throw new TypeError('The operand of a timestamp is a timestamp')
  return wrapped(value)
}
const undecided = (): Error => new Error('The evaluator left a timestamp comparison undecided')

class TimestampNull extends Typed<'timestamp', null> {
  constructor() {
    super(typedToken(), 'timestamp', null)
  }
}

type Fields = [
  year: number,
  month: number,
  day: number,
  hour?: number,
  minute?: number,
  second?: number,
  microsecond?: number,
]

const fromFields = (
  ...[year, month, day, hour = 0, minute = 0, second = 0, microsecond = 0]: Fields
): TimestampResult =>
  partRefusal({ year, month, day, hour, minute, second, microsecond }) ??
  result(timestampFromFields(year, month, day, hour, minute, second, microsecond), made)
const fromText = (text: string): TimestampResult => {
  if (typeof text !== 'string') throw new TypeError('A timestamp is parsed from a string')
  return result(timestampFromIsoText(text), made)
}
const fromDate = (
  value: globalThis.Date,
  count: (value: globalThis.Date) => bigint,
): TimestampResult => {
  if (!(value instanceof globalThis.Date))
    throw new TypeError('A timestamp is converted from a JavaScript Date')
  if (Number.isNaN(value.getTime()))
    return { ok: false, error: new SqlError('22023', 'the JavaScript Date is invalid') }
  return result(makeTimestampValue(count(value)), made)
}
const localCount = (at: globalThis.Date): bigint =>
  BigInt(civilDays(at.getFullYear(), at.getMonth() + 1, at.getDate()) - unixDays) *
    dayMicroseconds +
  BigInt(
    ((at.getHours() * 60 + at.getMinutes()) * 60 + at.getSeconds()) * 1000 + at.getMilliseconds(),
  ) *
    1000n

export interface TimestampType extends Constructor<Fields, Timestamp>, NullType<'timestamp'> {
  /**
   * The timestamp of an astronomical year, a month, a day, an hour, a minute, a second and a
   * microsecond, the clock's each 0 where it is left out. Second 60 with no microseconds is the
   * next minute, and hour 24 is the end of the day. Fields that are no timestamp are refused with
   * the server's error.
   */
  (...fields: Fields): TimestampResult
  /**
   * Reads ISO 8601 text of the form `toString` writes, with a fraction of any length, which the
   * server's rounding brings to six digits, or none. No other form the server takes is read, since
   * those depend on the session, an offset least of all, which it ignores.
   */
  readonly parse: Constructor<[text: string], Timestamp>
  /** The day and clock a JavaScript Date reads in UTC. */
  readonly fromUtc: Constructor<[value: globalThis.Date], Timestamp>
  /** The day and clock a JavaScript Date reads in the process's time zone. */
  readonly fromLocal: Constructor<[value: globalThis.Date], Timestamp>
  readonly infinity: Timestamp
  readonly negInfinity: Timestamp
}

/** timestamp without time zone. */
export const timestamp: TimestampType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((...fields: Fields) => fromFields(...fields), {
    must: (...fields: Fields): Timestamp => must(fromFields(...fields)),
    parse: /* @__PURE__ */ constructor(fromText),
    fromUtc: /* @__PURE__ */ constructor((value: globalThis.Date) =>
      fromDate(value, (at) => BigInt(at.getTime()) * 1000n - unixMicroseconds),
    ),
    fromLocal: /* @__PURE__ */ constructor((value: globalThis.Date) => fromDate(value, localCount)),
    infinity: /* @__PURE__ */ made!(infinite),
    negInfinity: /* @__PURE__ */ made!(negInfinite),
    null: /* @__PURE__ */ new TimestampNull(),
  }),
)

// The evaluator's payload of a timestamp, and the timestamp of one, for the codec and the checks.
export const timestampPayload = (value: Timestamp): bigint => payloadOf(value)
export const timestampOfPayload = (count: bigint): Timestamp => made(count)
