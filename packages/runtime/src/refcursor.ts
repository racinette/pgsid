// The refcursor's class and constructor. It holds nothing but the name.

const making = /* @__PURE__ */ Symbol('pgsid.refcursor')
let made: (name: string) => Refcursor

/**
 * A PostgreSQL refcursor: the name of a cursor, any text. Its constructor is private: `pg.refcursor`
 * makes one. It is frozen.
 *
 * The server has no equality for it, so there is none here; `isIdentical` compares the names.
 */
export class Refcursor {
  readonly #name: string
  private constructor(token: symbol, name: string) {
    if (token !== making) throw new TypeError('A refcursor is made by pg.refcursor')
    this.#name = name
    Object.freeze(this)
  }
  static {
    made = (name) => new Refcursor(making, name)
  }
  /** The cursor's name. */
  get name(): string {
    return this.#name
  }
  /** The name, which is the server's text. */
  toString(): string {
    return this.#name
  }
  /** A refcursor is a JSON string of its name. */
  toJSON(): string {
    return this.#name
  }
  /** Whether the names are the same. */
  isIdentical(other: Refcursor): boolean {
    if (!(other instanceof Refcursor))
      throw new TypeError('A refcursor is compared with a refcursor')
    return this.#name === other.#name
  }
  [Symbol.toPrimitive](hint: string): string {
    // Operators would act on the name, and the server has none for a refcursor.
    if (hint !== 'string') throw new TypeError('A refcursor has no operators')
    return this.#name
  }
}

/** The refcursor of a cursor's name. A name PostgreSQL text cannot hold is refused when it is sent. */
export const refcursor = (name: string): Refcursor => {
  if (typeof name !== 'string') throw new TypeError('A refcursor is made from a string')
  return made(name)
}
