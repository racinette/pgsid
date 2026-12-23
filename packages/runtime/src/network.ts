import {
  cidrFromText,
  networkFromText,
  type NetworkAddress,
  type NetworkValue,
} from './evaluator/checkruntime/values.js'
import { cidr6idb, networkCmp7dun, networkEqI7hn } from './evaluator/pg_catalog/network.js'
import { networkFromParts } from './evaluator/pg_catalog/network_bytes.js'
import { networkToText } from './evaluator/pg_catalog/network_output.js'
import type { SqlError, Result } from './queryable.js'
import { constructor, must, partRefusal, result, type Constructor } from './pg/results.js'
import { Typed, typedToken, type NullType } from './pg/typed.js'
import { wrapText } from './wraps.js'

// The classes and type objects of inet and cidr, with the payload accessors the codecs and the
// checks read: the public module re-exports the classes and the type objects alone. The evaluator
// modules named here hold what an address calls, so that reading one loads no other part of the
// evaluator.

const making = Symbol('pgsid.network')
let inetPayloadOf: (value: Inet) => NetworkAddress
let inetMade: (payload: NetworkAddress) => Inet
let cidrPayloadOf: (value: Cidr) => NetworkAddress
let cidrMade: (payload: NetworkAddress) => Cidr

export type InetResult = Result<Inet, SqlError>
export type CidrResult = Result<Cidr, SqlError>

const wrapped = (value: NetworkAddress): NetworkValue => ({ kind: 'Value', value })
const familyOf = (value: NetworkAddress): 4 | 6 => (value.family === 4 ? 4 : 6)
const bytesOf = (value: NetworkAddress): Uint8Array => {
  const { word0, word1, word2, word3, word4, word5, word6, word7 } = value
  const words = [word0, word1, word2, word3, word4, word5, word6, word7]
  const bytes = new Uint8Array(value.family === 4 ? 4 : 16)
  for (let index = 0; index < bytes.length; index++)
    bytes[index] = words[index >> 1]! >> (index % 2 === 0 ? 8 : 0)
  return bytes
}
const textOf = (value: NetworkAddress, cidr: boolean): string => {
  const text = networkToText(wrapped(value), cidr)
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a network address')
  return text.value
}
const equal = (left: NetworkAddress, right: NetworkAddress): boolean => {
  const equal = networkEqI7hn(wrapped(left), wrapped(right))
  if (equal.kind !== 'Value') throw undecided()
  return equal.value
}
const compared = (left: NetworkAddress, right: NetworkAddress): -1 | 0 | 1 => {
  // Only the sign: the server's difference of two bytes is its C library's.
  const order = networkCmp7dun(wrapped(left), wrapped(right), false, true)
  if (order.kind !== 'Value') throw undecided()
  return order.value < 0 ? -1 : order.value > 0 ? 1 : 0
}
const undecided = (): Error =>
  new Error('The evaluator left a comparison of network addresses undecided')

/**
 * A PostgreSQL inet: an IPv4 or IPv6 address with the length of its network prefix. Its
 * constructor is private: `pg.inet` makes one from text, read as the server reads an inet
 * parameter, or from the address's bytes and a prefix. It is frozen.
 */
export class Inet {
  readonly #payload: NetworkAddress
  private constructor(token: symbol, payload: NetworkAddress) {
    if (token !== making) throw new TypeError('An inet is made by pg.inet')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    inetPayloadOf = (value) => value.#payload
    inetMade = (payload) => new Inet(making, payload)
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
  /** The server's text, whose prefix is left out where it is the whole address. */
  toString(): string {
    return textOf(this.#payload, false)
  }
  /** A string two addresses share exactly when they are equal, for a Map or a Set. */
  key(): string {
    return this.toString()
  }
  /** An inet is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the address, its family and its prefix are the same. */
  equals(other: Inet): boolean {
    return equal(this.#payload, inetOperand(other))
  }
  /** PostgreSQL's order: IPv4 first, then by network, prefix and address. */
  compare(other: Inet): -1 | 0 | 1 {
    return compared(this.#payload, inetOperand(other))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the address.
    if (hint !== 'string') throw new TypeError('An inet is compared by its methods')
    return this.toString()
  }
}

/**
 * A PostgreSQL cidr: a network, whose address has no bits set past its prefix. Its constructor is
 * private: `pg.cidr` makes one from text, read as the server reads a cidr parameter, from the
 * address's bytes and a prefix, or from an inet. It is frozen.
 */
export class Cidr {
  readonly #payload: NetworkAddress
  private constructor(token: symbol, payload: NetworkAddress) {
    if (token !== making) throw new TypeError('A cidr is made by pg.cidr')
    this.#payload = payload
    Object.freeze(this)
  }
  static {
    cidrPayloadOf = (value) => value.#payload
    cidrMade = (payload) => new Cidr(making, payload)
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
    return inetMade(this.#payload)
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
    return equal(this.#payload, cidrOperand(other))
  }
  /** PostgreSQL's order: IPv4 first, then by network and prefix. */
  compare(other: Cidr): -1 | 0 | 1 {
    return compared(this.#payload, cidrOperand(other))
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the address.
    if (hint !== 'string') throw new TypeError('A cidr is compared by its methods')
    return this.toString()
  }
}

const inetOperand = (value: unknown): NetworkAddress => {
  if (!(value instanceof Inet)) throw new TypeError('The operand of an inet is an inet')
  return inetPayloadOf(value)
}
const cidrOperand = (value: unknown): NetworkAddress => {
  if (!(value instanceof Cidr)) throw new TypeError('The operand of a cidr is a cidr')
  return cidrPayloadOf(value)
}

class InetNull extends Typed<'inet', null> {
  constructor() {
    super(typedToken(), 'inet', null)
  }
}
class CidrNull extends Typed<'cidr', null> {
  constructor() {
    super(typedToken(), 'cidr', null)
  }
}

const parts = <V>(
  bytes: Uint8Array,
  prefix: number,
  cidr: boolean,
  made: (payload: NetworkAddress) => V,
): Result<V, SqlError> => {
  if (!(bytes instanceof Uint8Array))
    throw new TypeError("A network address's bytes are a Uint8Array")
  return partRefusal({ prefix }) ?? result(networkFromParts(bytes, prefix, cidr), made)
}
const inetFromText = (text: string): InetResult => {
  if (typeof text !== 'string') throw new TypeError('An inet is made from a string')
  return result(networkFromText(wrapText(text)), inetMade)
}
const cidrFromString = (text: string): CidrResult => {
  if (typeof text !== 'string') throw new TypeError('A cidr is made from a string')
  return result(cidrFromText(wrapText(text)), cidrMade)
}
const cidrOf = (value: Inet): Cidr => {
  const network = cidr6idb(wrapped(inetOperand(value)))
  if (network.kind !== 'Value') throw new Error('The evaluator gave no network of an inet')
  return cidrMade(network.value)
}

export interface InetType extends Constructor<[text: string], Inet>, NullType<'inet'> {
  /** Reads text as the server reads an inet parameter; anything else is refused with its error. */
  (text: string): InetResult
  /**
   * The inet of an address's four or sixteen bytes and a prefix, refused as the server's binary
   * input refuses them, with 22P03.
   */
  readonly of: Constructor<[bytes: Uint8Array, prefix: number], Inet>
}
export interface CidrType extends Constructor<[text: string], Cidr>, NullType<'cidr'> {
  /**
   * Reads text as the server reads a cidr parameter, a shortened IPv4 address included; anything
   * else, and an address with bits set past its prefix, is refused with its error.
   */
  (text: string): CidrResult
  /**
   * The cidr of an address's four or sixteen bytes and a prefix, refused as the server's binary
   * input refuses them, with 22P03.
   */
  readonly of: Constructor<[bytes: Uint8Array, prefix: number], Cidr>
  /** The network an inet is in, as the server's cast gives it: the bits past the prefix cleared. */
  fromInet(value: Inet): Cidr
}

/** inet. */
export const inet: InetType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => inetFromText(text), {
    must: (text: string): Inet => must(inetFromText(text)),
    of: /* @__PURE__ */ constructor((bytes: Uint8Array, prefix: number) =>
      parts(bytes, prefix, false, inetMade),
    ),
    null: /* @__PURE__ */ new InetNull(),
  }),
)

/** cidr. */
export const cidr: CidrType = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.assign((text: string) => cidrFromString(text), {
    must: (text: string): Cidr => must(cidrFromString(text)),
    of: /* @__PURE__ */ constructor((bytes: Uint8Array, prefix: number) =>
      parts(bytes, prefix, true, cidrMade),
    ),
    fromInet: (value: Inet): Cidr => cidrOf(value),
    null: /* @__PURE__ */ new CidrNull(),
  }),
)

// The evaluator's payload of an address, and the address of one, for the codecs and the checks.
export const inetPayload = (value: Inet): NetworkAddress => inetPayloadOf(value)
export const inetOfPayload = (payload: NetworkAddress): Inet => inetMade(payload)
export const cidrPayload = (value: Cidr): NetworkAddress => cidrPayloadOf(value)
export const cidrOfPayload = (payload: NetworkAddress): Cidr => cidrMade(payload)
