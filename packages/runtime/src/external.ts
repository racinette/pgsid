// The value of a type pgsid knows nothing of beside its name, such as an extension's.

const making = /* @__PURE__ */ Symbol('pgsid.external')
let made: (type: string, text: string) => External<string>

/**
 * A value of a type pgsid knows nothing of, such as an extension's: `External<'public.ltree'>`. The
 * server alone makes one, so its constructor is private; a query makes one of a text by a cast,
 * `$1::text::public.ltree`. It is sent back as it was read. It is frozen.
 *
 * What the type's own operators say of two values only the server knows, so there are none here;
 * `isIdentical` compares the text held.
 */
export class External<Name extends string> {
  /** The type's name, qualified where the type is not one of pg_catalog. */
  readonly type: Name
  /** The text the server wrote for the value, which may turn on the session's settings. */
  readonly text: string
  // Tells the class from any other of the same members.
  declare private readonly server: true
  private constructor(token: symbol, type: Name, text: string) {
    if (token !== making) throw new TypeError('A value of ' + type + ' is made by the server alone')
    this.type = type
    this.text = text
    Object.freeze(this)
  }
  static {
    made = (type, text) => new External(making, type, text)
  }
  /** The text held. */
  toString(): string {
    return this.text
  }
  /** The value is a JSON string of its text, which nothing reads back. */
  toJSON(): string {
    return this.text
  }
  /**
   * Whether the server wrote the same text for both. That is not the type's own equality, which may hold
   * of two texts, as it does of `Ab` and `aB` of citext.
   */
  isIdentical(other: External<Name>): boolean {
    if (!isExternal(other, this.type))
      throw new TypeError('A value of ' + this.type + ' is compared with one of the same type')
    return this.text === other.text
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, not as the type's own do.
    if (hint !== 'string') throw new TypeError('A value of ' + this.type + ' has no operators')
    return this.text
  }
}

/** The value of a type whose text the server sent. */
export const externalOfSent = <Name extends string>(type: Name, text: string): External<Name> =>
  made(type, text) as External<Name>

/** Whether a value is one of the type of a name. */
export const isExternal = <Name extends string>(
  value: unknown,
  type: Name,
): value is External<Name> => value instanceof External && value.type === type
