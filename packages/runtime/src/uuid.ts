import {
  type ByteaValue,
  type Uuid as UuidPayload,
  type UuidValue,
  uuidFromText,
} from './evaluator/checkruntime/values.js'
import { uuidToText } from './evaluator/pg_catalog/uuid.js'
import { uuidExtractVersionYdwe, uuidRecvAac1 } from './evaluator/pg_catalog/uuid_output.js'
import type { SqlError } from './queryable.js'
import { evaluated } from './pg/refusal.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { wrapText } from './wraps.js'

// The uuid's class and type object, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the type object alone. The evaluator modules named here
// hold what a uuid calls, so that reading one loads no other part of the evaluator.

const making = Symbol('pgsid.uuid')
let payloadOf: (value: Uuid) => UuidPayload
let made: (payload: UuidPayload) => Uuid

/**
 * A PostgreSQL uuid. Its constructor is private: a uuid is made by `pg.uuid` from text, read as
 * the server reads a uuid parameter, from its sixteen bytes, or generated. It is frozen, and its
 * payload is private.
 */
export class Uuid {
  readonly #payload: UuidPayload
  private constructor(token: symbol, payload: UuidPayload) {
    if (token !== making) throw new TypeError('A uuid is made by pg.uuid')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Uuid(making, payload)
  }
  /** The server's text: lower case, hyphenated 8-4-4-4-12, without braces. */
  toString(): string {
    const text = uuidToText({ kind: 'Value', value: this.#payload })
    if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a uuid')
    return text.value
  }
  /** The sixteen bytes, in the order the text writes them, a fresh copy on each call. */
  toBytes(): Uint8Array {
    const payload = this.#payload
    const words = [
      payload.word0,
      payload.word1,
      payload.word2,
      payload.word3,
      payload.word4,
      payload.word5,
      payload.word6,
      payload.word7,
    ]
    const bytes = new Uint8Array(16)
    words.forEach((word, index) => {
      bytes[index * 2] = (word >> 8) & 0xff
      bytes[index * 2 + 1] = word & 0xff
    })
    return bytes
  }
  /** The version, as uuid_extract_version gives it: null unless the variant is RFC 9562's. */
  get version(): number | null {
    const version = uuidExtractVersionYdwe({ kind: 'Value', value: this.#payload })
    return version.kind === 'Value' ? version.value : null
  }
  /** A uuid is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text.
    if (hint !== 'string') throw new TypeError('A uuid is not a number or compared with < or >')
    return this.toString()
  }
}

class UuidNull extends Typed<'uuid', null> {
  constructor() {
    super(typedToken(), 'uuid', null)
  }
}

export type UuidResult =
  { readonly ok: true; readonly value: Uuid } | { readonly ok: false; readonly error: SqlError }

const result = (read: UuidValue): UuidResult => {
  const value = evaluated(read, made)
  return 'error' in value ? { ok: false, error: value.error } : { ok: true, value: value.value }
}
const must = (read: UuidResult): Uuid => {
  if (!read.ok) throw read.error
  return read.value
}

const fromText = (text: string): UuidResult => {
  if (typeof text !== 'string') throw new TypeError('A uuid is made from a string')
  return result(uuidFromText(wrapText(text)))
}
const fromBytes = (bytes: Uint8Array): UuidResult => {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('A uuid is made from a Uint8Array')
  const value: ByteaValue = { kind: 'Value', value: bytes.slice() }
  return result(uuidRecvAac1(value, true))
}

const random = (): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(16))
const generated = (bytes: Uint8Array): Uuid => must(fromBytes(bytes))

// The time of the last version 7 uuid made, in milliseconds and 4096ths of one, which the next one
// exceeds.
let lastMilliseconds = 0
let lastFraction = -1

export interface UuidType extends NullType<'uuid'> {
  /** Reads text as the server reads a uuid parameter; anything else is refused with its error. */
  (text: string): UuidResult
  /** As the call, throwing the error of refused text. */
  must(text: string): Uuid
  /** The uuid of sixteen bytes; fewer are refused with 08P01 and more with 22P03, as the server. */
  readonly fromBytes: ((bytes: Uint8Array) => UuidResult) & {
    must(bytes: Uint8Array): Uuid
  }
  /** A random uuid of version 4. */
  v4(): Uuid
  /**
   * A uuid of version 7 laid out as the server's uuidv7(): the Unix time in milliseconds, twelve
   * bits of the millisecond's fraction, and random bits. Each one this program makes is greater
   * than the one before.
   */
  v7(): Uuid
}

/** uuid. */
export const uuid: UuidType = Object.freeze(
  Object.assign(fromText, {
    must: (text: string): Uuid => must(fromText(text)),
    fromBytes: Object.freeze(
      Object.assign((bytes: Uint8Array) => fromBytes(bytes), {
        must: (bytes: Uint8Array): Uuid => must(fromBytes(bytes)),
      }),
    ),
    v4(): Uuid {
      const bytes = random()
      bytes[6] = (bytes[6]! & 0x0f) | 0x40
      bytes[8] = (bytes[8]! & 0x3f) | 0x80
      return generated(bytes)
    },
    v7(): Uuid {
      const now = performance.timeOrigin + performance.now()
      let milliseconds = Math.floor(now)
      let fraction = Math.min(4095, Math.floor((now - milliseconds) * 4096))
      if (
        milliseconds < lastMilliseconds ||
        (milliseconds === lastMilliseconds && fraction <= lastFraction)
      ) {
        milliseconds = lastMilliseconds
        fraction = lastFraction + 1
        if (fraction === 4096) {
          milliseconds++
          fraction = 0
        }
      }
      lastMilliseconds = milliseconds
      lastFraction = fraction
      const bytes = random()
      for (let index = 0; index < 6; index++)
        bytes[index] = Math.floor(milliseconds / 2 ** (8 * (5 - index))) % 256
      bytes[6] = 0x70 | (fraction >> 8)
      bytes[7] = fraction & 0xff
      bytes[8] = (bytes[8]! & 0x3f) | 0x80
      return generated(bytes)
    },
    null: new UuidNull(),
  }),
)

// The evaluator's payload of a uuid, and the uuid of one, for the codec and the checks.
export const uuidPayload = (value: Uuid): UuidPayload => payloadOf(value)
export const uuidOfPayload = (payload: UuidPayload): Uuid => made(payload)
