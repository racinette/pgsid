import { cidrFromText, type NetworkAddress } from './evaluator/checkruntime/values.js'
import { cidr6idb } from './evaluator/pg_catalog/network.js'
import type { SqlError, Result } from './queryable.js'
import { Inet, inetOfPayload, inetPayload } from './inet.js'
import { bytesOf, compared, equal, familyOf, parts, textOf, wrapped } from './network.js'
import { result } from './pg/results.js'
import { wrapText } from './wraps.js'

// The cidr's class and constructors, with the payload accessors the codec and the checks read: the
// public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.cidr')
let payloadOf: (value: Cidr) => NetworkAddress
let made: (payload: NetworkAddress) => Cidr

export type CidrResult = Result<Cidr, SqlError>

/**
 * A PostgreSQL cidr: a network, whose address has no bits set past its prefix. Its constructor is
 * private: `pg.cidr` makes one from text, read as the server reads a cidr parameter,
 * `pg.cidrOf` from the address's bytes and a prefix, and `pg.cidrFromInet` from an inet. It is
 * frozen.
 */
export class Cidr {
  readonly #payload: NetworkAddress
  private constructor(token: symbol, payload: NetworkAddress) {
    if (token !== making) throw new TypeError('A cidr is made by pg.cidr')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    payloadOf = (value) => value.#payload
    made = (payload) => new Cidr(making, payload)
  }
  /** The address family, as the server's family(): 4 for IPv4, 6 for IPv6. */
  get family(): 4 | 6 {
    return familyOf(this.#payload)
  }
  /** The length of the network prefix in bits, at most 32 for IPv4 and 128 for IPv6. */
  get prefix(): number {
    return this.#payload.prefix
  }
  /** The address's four or sixteen bytes, without the prefix, a fresh copy on each call. */
  toBytes(): Uint8Array {
    return bytesOf(this.#payload)
  }
  /** The server's text, which always has the prefix. */
  toString(): string {
    return textOf(this.#payload, true)
  }
  /** The inet of the same address and prefix. */
  toInet(): Inet {
    return inetOfPayload(this.#payload)
  }
  /**
   * A string two networks share exactly when they are equal, for a Map or a Set: the key of the
   * inet equal to it, not its text.
   */
  key(): string {
    return textOf(this.#payload, false)
  }
  /** A cidr is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the networks are the same. */
  equals(other: Cidr): boolean {
    return equal(this.#payload, operand(other))
  }
  /** PostgreSQL's order: IPv4 first, then by network and prefix. */
  compare(other: Cidr): -1 | 0 | 1 {
    return compared(this.#payload, operand(other))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the address.
    if (hint !== 'string') throw new TypeError('A cidr is compared by its methods')
    return this.toString()
  }
}

const operand = (value: unknown): NetworkAddress => {
  if (!(value instanceof Cidr)) throw new TypeError('The operand of a cidr is a cidr')
  return payloadOf(value)
}

/**
 * Reads text as the server reads a cidr parameter, a shortened IPv4 address included; anything
 * else, and an address with bits set past its prefix, is refused with its error.
 */
export const cidr = (text: string): CidrResult => {
  if (typeof text !== 'string') throw new TypeError('A cidr is made from a string')
  return result(cidrFromText(wrapText(text)), made)
}

/**
 * The cidr of an address's four or sixteen bytes and a prefix, refused as the server's binary
 * input refuses them, with 22P03.
 */
export const cidrOf = (bytes: Uint8Array, prefix: number): CidrResult =>
  parts(bytes, prefix, true, made)

/** The network an inet is in, as the server's cast gives it: the bits past the prefix cleared. */
export const cidrFromInet = (value: Inet): Cidr => {
  if (!(value instanceof Inet)) throw new TypeError('The operand of an inet is an inet')
  const network = cidr6idb(wrapped(inetPayload(value)))
  if (network.kind !== 'Value') throw new Error('The evaluator gave no network of an inet')
  return made(network.value)
}

// The evaluator's payload of a cidr, and the cidr of one, for the codec and the checks.
export const cidrPayload = (value: Cidr): NetworkAddress => payloadOf(value)
export const cidrOfPayload = (payload: NetworkAddress): Cidr => made(payload)
