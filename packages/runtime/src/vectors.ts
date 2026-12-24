import type { Int2, Oid } from './pg/typed.js'

// The classes of int2vector and oidvector, which hold their numbers. What reads the text or checks the
// numbers a program gives is apart, so that reading a vector loads none of it.

const making = /* @__PURE__ */ Symbol('pgsid.vector')
let madeInt2: (items: readonly Int2[]) => Int2vector
let madeOid: (items: readonly Oid[]) => Oidvector

/** What the two types share: `Name` tells them apart. */
abstract class CatalogVector<Name extends string, Item extends number> {
  readonly #type: Name
  readonly #items: readonly Item[]
  declare private readonly vector: Name
  protected constructor(token: symbol, type: Name, items: readonly Item[]) {
    if (token !== making) throw new TypeError(`An ${type} is made by pg.${type}`)
    this.#type = type
    this.#items = items
    Object.freeze(this)
  }
  /** How many numbers the vector has. */
  get length(): number {
    return this.#items.length
  }
  /** The numbers in order, a fresh list on each call. */
  toList(): Item[] {
    return [...this.#items]
  }
  /** The server's text: the numbers separated by spaces. */
  toString(): string {
    return this.#items.join(' ')
  }
  /** A string two vectors share exactly when they are equal, for a Map or a Set: the text. */
  key(): string {
    return this.toString()
  }
  /** A vector is a JSON array of its numbers. */
  toJSON(): Item[] {
    return this.toList()
  }
  /** Whether the vectors hold the same numbers in the same order. */
  equals(other: CatalogVector<Name, Item>): boolean {
    return this.compare(other) === 0
  }
  /** The order the server sorts the type by. */
  compare(other: CatalogVector<Name, Item>): -1 | 0 | 1 {
    if (!(other instanceof CatalogVector) || other.#type !== this.#type)
      throw new TypeError(`The operand of an ${this.#type} is an ${this.#type}`)
    return this.order(this.#items, other.#items)
  }
  protected abstract order(left: readonly Item[], right: readonly Item[]): -1 | 0 | 1
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the numbers.
    if (hint !== 'string') throw new TypeError(`An ${this.#type} is compared by its methods`)
    return this.toString()
  }
}

const sign = (order: number): -1 | 0 | 1 => (order < 0 ? -1 : order > 0 ? 1 : 0)
// The order of the first numbers that differ, where both vectors have them.
const firstDifference = (left: readonly number[], right: readonly number[]): number =>
  left.map((item, index) => item - (right[index] ?? item)).find((order) => order !== 0) ?? 0

/**
 * A PostgreSQL int2vector: a list of smallints, as catalogs hold them. Its constructor is private:
 * `pg.int2vector` makes one from a list and `pg.parseInt2vector` from text. It is frozen.
 *
 * The server compares it as an array, number by number, a shorter vector before a longer one it begins.
 */
export class Int2vector extends CatalogVector<'int2vector', Int2> {
  private constructor(token: symbol, items: readonly Int2[]) {
    super(token, 'int2vector', items)
  }
  static {
    madeInt2 = (items) => new Int2vector(making, items)
  }
  protected order(left: readonly Int2[], right: readonly Int2[]): -1 | 0 | 1 {
    return sign(firstDifference(left, right) || left.length - right.length)
  }
}

/**
 * A PostgreSQL oidvector: a list of OIDs, as catalogs hold them. Its constructor is private:
 * `pg.oidvector` makes one from a list and `pg.parseOidvector` from text. It is frozen.
 *
 * The server orders a shorter vector first, and those of one length number by number.
 */
export class Oidvector extends CatalogVector<'oidvector', Oid> {
  private constructor(token: symbol, items: readonly Oid[]) {
    super(token, 'oidvector', items)
  }
  static {
    madeOid = (items) => new Oidvector(making, items)
  }
  protected order(left: readonly Oid[], right: readonly Oid[]): -1 | 0 | 1 {
    return sign(left.length - right.length || firstDifference(left, right))
  }
}

// The vector of numbers of the element's type, for the constructors, the codec and the checks.
export const int2vectorOf = (items: readonly Int2[]): Int2vector => madeInt2(items)
export const oidvectorOf = (items: readonly Oid[]): Oidvector => madeOid(items)
