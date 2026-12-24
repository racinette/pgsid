import type { JsonpathPayload } from './evaluator/checkruntime/values.js'
import type { ServerEncoding } from './settings.js'

// The class of jsonpath, with the accessor of what a value holds that its constructor, the codec and the
// checks call. It holds nothing that reads or prints a path: a value read from the server has its text,
// and one made here is given what prints it.

/** What a value holds. Each part that is absent is made when something first needs it, and kept. */
export interface HeldJsonpath {
  text: string | undefined
  payload: JsonpathPayload | undefined
  readonly encoding: ServerEncoding | undefined
  // The text of a payload, where the value was made of one.
  print?(payload: JsonpathPayload): string
}

const making = /* @__PURE__ */ Symbol('pgsid.jsonpath')
let heldBy: (value: Jsonpath) => HeldJsonpath
let made: (held: HeldJsonpath) => Jsonpath

/**
 * A PostgreSQL jsonpath: a path into a JSON document. Its constructor is private: `pg.jsonpath` makes
 * one of text. It is frozen.
 *
 * The server has no equality for it, so there is none here; `isIdentical` compares the texts.
 *
 * A value read from a row keeps the server's text, and its path is read when something first needs it.
 * Only then does text that is no jsonpath throw.
 */
export class Jsonpath {
  readonly #held: HeldJsonpath
  private constructor(token: symbol, held: HeldJsonpath) {
    if (token !== making) throw new TypeError('A jsonpath is made by pg.jsonpath')
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldBy = (value) => value.#held
    made = (held) => new Jsonpath(making, held)
  }
  /** The text the server prints, its keys quoted and `lax` left out: `$."a"[*]?(@ > 1)`. */
  toString(): string {
    return (this.#held.text ??= this.#held.print!(this.#held.payload!))
  }
  /** A jsonpath is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the server prints the two paths alike. */
  isIdentical(other: Jsonpath): boolean {
    if (!(other instanceof Jsonpath)) throw new TypeError('A jsonpath is compared with a jsonpath')
    return this.toString() === other.toString()
  }
  [Symbol.toPrimitive](hint: string): string {
    // Operators would act on the text, and the server has none for a jsonpath.
    if (hint !== 'string') throw new TypeError('A jsonpath has no operators')
    return this.toString()
  }
}

// What a value holds, and the value of what is held, for the constructor, the codec and the checks.
export const jsonpathHeld = (value: Jsonpath): HeldJsonpath => heldBy(value)
export const jsonpathOf = (held: HeldJsonpath): Jsonpath => made(held)
