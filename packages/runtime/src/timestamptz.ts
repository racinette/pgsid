import type { TimestamptzValue } from './evaluator/checkruntime/values.js'
import { timestamptzCmpCa0r } from './evaluator/pg_catalog/temporal_support.js'
import { timestamptzCanonicalText } from './evaluator/pg_catalog/timestamp_iso.js'
import { timestamptzEqK4n3 } from './evaluator/pg_catalog/timestamptz.js'
import { timestamptzUnixMicroseconds } from './evaluator/pg_catalog/timestamptz_unix.js'
import { numericOfPayload, type Numeric } from './numeric.js'

// The timestamptz's class, with the payload accessors the codec, the constructors and the checks
// read. The constructors are a module of their own, because the server's reading of a text loads
// the time zones' rules, which reading a value of a row does not need.

const making = /* @__PURE__ */ Symbol('pgsid.timestamptz')
let payloadOf: (value: Timestamptz) => bigint
let made: (count: bigint) => Timestamptz

// The payload counts microseconds from 2000-01-01 00:00:00 UTC, and its extremes are the
// infinities; a JavaScript Date counts milliseconds from 1970-01-01, up to 100000000 days either
// way.
const infinite = 9223372036854775807n
const negInfinite = -9223372036854775808n
const unixMicroseconds = 946684800000000n
const javascriptMilliseconds = 8640000000000000n

/**
 * A PostgreSQL timestamp with time zone: an instant from 4714-11-24 00:00:00 BC to
 * 294276-12-31 23:59:59.999999, both at UTC, or one of the infinities. It holds no time zone, and
 * so has no fields. Its constructor is private: `pg.timestamptz` makes one from text,
 * read by the settings given, `pg.parseTimestamptz` from ISO 8601 text,
 * `pg.timestamptzFromEpochMicroseconds` from a count since the Unix epoch and
 * `pg.timestamptzFromDate` from a JavaScript Date, and each refuses what the server refuses. It is
 * frozen.
 */
export class Timestamptz {
  readonly #count: bigint
  private constructor(token: symbol, count: bigint) {
    if (token !== making) throw new TypeError('A timestamptz is made by pg.timestamptz')
    this.#count = count
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#count
    made = (count) => new Timestamptz(making, count)
  }
  /** Whether the timestamptz is an instant, not an infinity. */
  get isFinite(): boolean {
    return this.#count !== infinite && this.#count !== negInfinite
  }
  /**
   * The whole microseconds since 1970-01-01 00:00:00 UTC, whose scale is 0; an infinity gives the
   * numeric infinity.
   *
   * It is a numeric because the count of an instant after 294247-01-10T04:00:54.775807Z does not
   * fit 64 bits, although the count from 2000-01-01 the server stores does. The server's
   * `extract(epoch from ...)` is a numeric too, with infinities. That one is in seconds, which the
   * server rounds near the top of the range; whole microseconds are exact everywhere.
   */
  epochMicroseconds(): Numeric {
    return numericOfPayload(timestamptzUnixMicroseconds(this.#count))
  }
  /**
   * ISO 8601 text at UTC with six fraction digits, 2026-12-20T10:11:12.500000Z, with a sign and at
   * least six digits for a year outside 0 to 9999, or infinity or -infinity.
   */
  toString(): string {
    return timestamptzCanonicalText(this.#count)
  }
  /** A string two values share exactly when they are equal, for a Map or a Set: its text. */
  key(): string {
    return this.toString()
  }
  /** A timestamptz is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /**
   * The JavaScript Date of the millisecond that contains the instant; null for an infinity and for
   * an instant no JavaScript Date reaches.
   */
  toDate(): globalThis.Date | null {
    if (!this.isFinite) return null
    const count = this.#count + unixMicroseconds
    const milliseconds = count / 1000n - (count % 1000n < 0n ? 1n : 0n)
    return milliseconds < -javascriptMilliseconds || milliseconds > javascriptMilliseconds
      ? null
      : new globalThis.Date(Number(milliseconds))
  }
  /** Whether the values are the same instant, or the same infinity. */
  equals(other: Timestamptz): boolean {
    const equal = timestamptzEqK4n3(wrapped(this), operand(other))
    if (equal.kind !== 'Value') throw undecided()
    return equal.value
  }
  /** PostgreSQL's order, with the infinities at its ends. */
  compare(other: Timestamptz): -1 | 0 | 1 {
    const order = timestamptzCmpCa0r(wrapped(this), operand(other))
    if (order.kind !== 'Value') throw undecided()
    return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the instant.
    if (hint !== 'string')
      throw new TypeError('A timestamptz is computed and compared by its methods')
    return this.toString()
  }
}

const wrapped = (value: Timestamptz): TimestamptzValue => ({
  kind: 'Value',
  value: payloadOf(value),
})
const operand = (value: unknown): TimestamptzValue => {
  if (!(value instanceof Timestamptz))
    throw new TypeError('The operand of a timestamptz is a timestamptz')
  return wrapped(value)
}
const undecided = (): Error => new Error('The evaluator left a timestamptz comparison undecided')

// The evaluator's payload of a timestamptz, and the timestamptz of one, for the constructors,
// the codec and the checks.
export const timestamptzPayload = (value: Timestamptz): bigint => payloadOf(value)
export const timestamptzOfPayload = (count: bigint): Timestamptz => made(count)
