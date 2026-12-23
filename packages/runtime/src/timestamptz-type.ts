import {
  makeTextValue,
  makeTimestamptzValue,
  type TextValue,
} from './evaluator/checkruntime/values.js'
import { timestamptzFromIsoText } from './evaluator/pg_catalog/timestamp_iso.js'
import { timestamptzFromUnixMicroseconds } from './evaluator/pg_catalog/timestamptz_unix.js'
import { timestamptzFromTextContext } from './evaluator/pg_catalog/timezone_input.js'
import { timestamptzTextWaits } from './evaluator/pg_catalog/timezone_text_waits.js'
import { Numeric, numeric, numericPayload } from './numeric.js'
import { SqlError, type Result } from './queryable.js'
import { refusal } from './pg/refusal.js'
import { constructor, must, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import {
  dateOrderArgument,
  identifierLimitArgument,
  serverUtf8Argument,
  timeZoneArgument,
  zoneAbbreviationsArgument,
} from './setting-arguments.js'
import type { Settings } from './settings.js'
import { convertString } from './text-encoding.js'
import { timestamptzOfPayload, type Timestamptz } from './timestamptz.js'
import { UnansweredError } from './unanswered.js'

// The timestamptz's type object, apart from its class for the time zones' rules it loads.

export type TimestamptzResult = Result<Timestamptz, SqlError>

const unixMicroseconds = 946684800000000n

class TimestamptzNull extends Typed<'timestamptz', null> {
  constructor() {
    super(typedToken(), 'timestamptz', null)
  }
}

const unanswered = (reason: string, settings: readonly string[]): UnansweredError =>
  new UnansweredError('timestamptz', reason, { settings })

const named = (wait: TextValue): string => {
  if (wait.kind !== 'Value') throw new Error('The evaluator left a setting unnamed')
  return wait.value
}

const read = (settings: Settings, text: string): TimestamptzResult => {
  if (typeof text !== 'string') throw new TypeError('A timestamptz is read from a string')
  const converted = convertString(text, settings.serverEncoding?.value ?? false)
  if (converted.kind === 'Refused') return { ok: false, error: refusal(converted.value) }
  if (converted.kind === 'Unknown')
    throw unanswered("The server's encoding is not known.", ['serverEncoding'])
  const zone = timeZoneArgument(settings)
  const order = dateOrderArgument(settings)
  const abbreviations = zoneAbbreviationsArgument(settings)
  const value = timestamptzFromTextContext(
    makeTextValue(text),
    zone,
    order,
    abbreviations,
    identifierLimitArgument(settings),
    serverUtf8Argument(settings),
    false,
  )
  if (value.kind !== 'Unknown' && value.kind !== 'Unimplemented')
    return result(value, timestamptzOfPayload)
  const waits = timestamptzTextWaits(text, zone, order, abbreviations).map(named)
  throw waits.length === 0
    ? unanswered(
        "The text's instant depends on the server's clock, or on rules not known here.",
        [],
      )
    : unanswered(
        "The text's instant depends on a setting that is not known, or whose rules are not.",
        waits,
      )
}
const fromText = (text: string): TimestamptzResult => {
  if (typeof text !== 'string') throw new TypeError('A timestamptz is parsed from a string')
  return result(timestamptzFromIsoText(text), timestamptzOfPayload)
}
const fromCount = (count: Numeric | bigint): TimestamptzResult => {
  if (count instanceof Numeric)
    return result(timestamptzFromUnixMicroseconds(numericPayload(count)), timestamptzOfPayload)
  if (typeof count !== 'bigint')
    throw new TypeError('A timestamptz is made from a count that is a numeric or a bigint')
  const whole = numeric(count)
  return whole.ok ? fromCount(whole.value) : whole
}
const fromDate = (value: globalThis.Date): TimestamptzResult => {
  if (!(value instanceof globalThis.Date))
    throw new TypeError('A timestamptz is converted from a JavaScript Date')
  const milliseconds = value.getTime()
  if (Number.isNaN(milliseconds))
    return { ok: false, error: new SqlError('22023', 'the JavaScript Date is invalid') }
  return result(
    makeTimestamptzValue(BigInt(milliseconds) * 1000n - unixMicroseconds),
    timestamptzOfPayload,
  )
}

export interface TimestamptzType
  extends Constructor<[settings: Settings, text: string], Timestamptz>, NullType<'timestamptz'> {
  /**
   * The instant the server reads any text as, or its error. A text with no offset is read in the
   * settings' `timeZone`, a date whose order is ambiguous in that of `dateStyle`, and a zone's
   * abbreviation by `timeZoneAbbreviations`; an absent one the text turns on makes the call throw
   * an `UnansweredError`, as a text that reads the server's clock does.
   */
  (settings: Settings, text: string): TimestamptzResult
  /**
   * Reads ISO 8601 text of the form `toString` writes, with Z or an offset of ±HH:MM or ±HH:MM:SS
   * and a fraction of any length, which the server's rounding brings to six digits, or none. No
   * other form the server takes is read, since those depend on the session, least of all one with
   * no offset.
   */
  readonly parse: Constructor<[text: string], Timestamptz>
  /**
   * The instant of a count of whole microseconds since 1970-01-01 00:00:00 UTC; a numeric infinity
   * gives that infinity. NaN, a fraction and a count out of range are refused.
   *
   * It takes a numeric because the count of an instant after 294247-01-10T04:00:54.775807Z does
   * not fit 64 bits, although the count from 2000-01-01 the server stores does. The server's
   * `extract(epoch from ...)` is a numeric too, with infinities. That one is in seconds, which the
   * server rounds near the top of the range; whole microseconds are exact everywhere.
   */
  readonly fromEpochMicroseconds: Constructor<[count: Numeric | bigint], Timestamptz>
  /** The instant of a JavaScript Date. */
  readonly fromDate: Constructor<[value: globalThis.Date], Timestamptz>
  readonly infinity: Timestamptz
  readonly negInfinity: Timestamptz
}

/** timestamp with time zone. */
export const timestamptz: TimestamptzType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((settings: Settings, text: string) => read(settings, text), {
    must: (settings: Settings, text: string): Timestamptz => must(read(settings, text)),
    parse: /* @__PURE__ */ constructor(fromText),
    fromEpochMicroseconds: /* @__PURE__ */ constructor(fromCount),
    fromDate: /* @__PURE__ */ constructor(fromDate),
    infinity: /* @__PURE__ */ timestamptzOfPayload(9223372036854775807n),
    negInfinity: /* @__PURE__ */ timestamptzOfPayload(-9223372036854775808n),
    null: /* @__PURE__ */ new TimestamptzNull(),
  }),
)
