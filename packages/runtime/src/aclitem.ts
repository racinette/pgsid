import type { AclitemValue } from './evaluator/checkruntime/values.js'
import type { Settings } from './settings.js'

// The class and constructor of aclitem, which holds its text. What reads the text is apart, so that a
// program that reads and sends one loads none of it.

/** What a value holds: its text, the settings its reader needs, and what that made of it once asked. */
export interface HeldAclitem {
  readonly text: string
  readonly settings: Pick<Settings, 'serverEncoding' | 'maxIdentifierBytes'>
  read?: AclitemValue
}

const making = /* @__PURE__ */ Symbol('pgsid.aclitem')
let heldBy: (value: Aclitem) => HeldAclitem
let made: (held: HeldAclitem) => Aclitem

/**
 * A PostgreSQL aclitem: privileges one role grants another, as `reader=r/postgres`. Its constructor is
 * private: `pg.aclitem` makes one of text. It is frozen.
 *
 * The server's `=` compares the identifiers of the roles, which the value does not hold, so there is none
 * here; `isIdentical` compares the texts.
 */
export class Aclitem {
  readonly #held: HeldAclitem
  private constructor(token: symbol, held: HeldAclitem) {
    if (token !== making) throw new TypeError('An aclitem is made by pg.aclitem')
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldBy = (value) => value.#held
    made = (held) => new Aclitem(making, held)
  }
  /** The text, as it was given or as the server sent it. */
  toString(): string {
    return this.#held.text
  }
  /** An aclitem is a JSON string of its text. */
  toJSON(): string {
    return this.#held.text
  }
  /** Whether the texts are the same. */
  isIdentical(other: Aclitem): boolean {
    if (!(other instanceof Aclitem)) throw new TypeError('An aclitem is compared with an aclitem')
    return this.#held.text === other.#held.text
  }
  [Symbol.toPrimitive](hint: string): string {
    // Operators would act on the text, which does not tell whether two values name the same roles.
    if (hint !== 'string') throw new TypeError('An aclitem has no operators')
    return this.#held.text
  }
}

/**
 * The aclitem of a text. Nothing is read of it here, since only the server knows its roles: it refuses a
 * text that is none when it is sent. The value takes the settings' `serverEncoding` and
 * `maxIdentifierBytes`, which tell whether a role's name is too long.
 */
export const aclitem = (settings: Settings, text: string): Aclitem => {
  if (typeof text !== 'string') throw new TypeError('An aclitem is made from a string')
  return aclitemOfText(text, settings)
}

// What a value holds, and the value of a text, for the codec and the checks.
export const aclitemHeld = (value: Aclitem): HeldAclitem => heldBy(value)
export const aclitemOfText = (text: string, settings: Settings | undefined): Aclitem =>
  made({
    text,
    settings: {
      ...(settings?.serverEncoding && { serverEncoding: settings.serverEncoding }),
      ...(settings?.maxIdentifierBytes && { maxIdentifierBytes: settings.maxIdentifierBytes }),
    },
  })
