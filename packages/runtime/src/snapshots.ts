import type { Int8, Xid8 } from './pg/typed.js'

// The classes of the two snapshot types, which hold the server's text. What reads a text a program
// gives is apart, so that reading a snapshot loads none of it.

const making = /* @__PURE__ */ Symbol('pgsid.snapshot')
let madePg: (text: string) => PgSnapshot
let madeTxid: (text: string) => TxidSnapshot

/** What the two types share: `Name` tells them apart, and `Id` is what their functions return. */
abstract class Snapshot<Name extends string, Id extends bigint> {
  readonly #type: Name
  readonly #text: string
  readonly #id: (bits: bigint) => Id
  declare private readonly snapshot: Name
  protected constructor(token: symbol, type: Name, text: string, id: (bits: bigint) => Id) {
    if (token !== making) throw new TypeError(`A ${type} is made of text by its constructor`)
    this.#type = type
    this.#text = text
    this.#id = id
    Object.freeze(this)
  }
  #parts(): readonly [string, string, string | undefined] {
    const read = /^([0-9]+):([0-9]+):([0-9]+(?:,[0-9]+)*)?$/u.exec(this.#text)
    if (read === null) throw new Error('The server sent text that is no ' + this.#type)
    return [read[1]!, read[2]!, read[3]]
  }
  /** The oldest transaction that was still running: every one before it is over. */
  get xmin(): Id {
    return this.#id(BigInt(this.#parts()[0]))
  }
  /** The first transaction not yet assigned: none from it on is visible. */
  get xmax(): Id {
    return this.#id(BigInt(this.#parts()[1]))
  }
  /** The transactions between the two that were running, ascending as unsigned numbers. */
  get running(): readonly Id[] {
    return (this.#parts()[2]?.split(',') ?? []).map((id) => this.#id(BigInt(id)))
  }
  /** The server's text: `10:20:10,14,15`. */
  toString(): string {
    return this.#text
  }
  /** A snapshot is a JSON string of its text. */
  toJSON(): string {
    return this.#text
  }
  /** Whether the three parts are the same. */
  isIdentical(other: Snapshot<Name, Id>): boolean {
    if (!(other instanceof Snapshot) || other.#type !== this.#type)
      throw new TypeError(`A ${this.#type} is compared with a ${this.#type}`)
    return this.#text === other.#text
  }
  [Symbol.toPrimitive](hint: string): string {
    // Operators would act on the text, and the server has none for a snapshot.
    if (hint !== 'string') throw new TypeError(`A ${this.#type} has no operators`)
    return this.#text
  }
}

/**
 * A PostgreSQL pg_snapshot: which transactions a snapshot sees. Its constructor is private:
 * `pg.pgSnapshot` makes one from text. It is frozen.
 *
 * The server has no equality for it, so there is none here; `isIdentical` compares the parts.
 */
export class PgSnapshot extends Snapshot<'pg_snapshot', Xid8> {
  private constructor(token: symbol, text: string) {
    super(token, 'pg_snapshot', text, (bits) => bits as Xid8)
  }
  static {
    madePg = (text) => new PgSnapshot(making, text)
  }
}

/**
 * A PostgreSQL txid_snapshot, the older form of pg_snapshot, whose functions give bigints: a number
 * past 2^63-1 is negative, as they give it. Its constructor is private: `pg.txidSnapshot` makes one
 * from text. It is frozen.
 *
 * The server has no equality for it, so there is none here; `isIdentical` compares the parts.
 */
export class TxidSnapshot extends Snapshot<'txid_snapshot', Int8> {
  private constructor(token: symbol, text: string) {
    super(token, 'txid_snapshot', text, (bits) => BigInt.asIntN(64, bits) as Int8)
  }
  static {
    madeTxid = (text) => new TxidSnapshot(making, text)
  }
}

// The snapshot of a text the server prints, for the constructors and the codec.
export const pgSnapshotOfText = (text: string): PgSnapshot => madePg(text)
export const txidSnapshotOfText = (text: string): TxidSnapshot => madeTxid(text)
