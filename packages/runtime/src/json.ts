import type { JsonPayload, JsonbPayload } from './evaluator/checkruntime/values.js'
import type { Collation } from './pg/collation.js'
import type { Result, ValidationIssue, ValidationResult } from './queryable.js'
import type { ServerEncoding } from './settings.js'

// The classes of json and jsonb, with the accessors of what a value holds that their constructors, the
// codec and the checks call. They hold nothing that reads or prints a document but JSON.parse: a value
// read from the server has its text, and one made here is given what prints it.

/** A document as JavaScript holds it, which is what `JSON.parse` gives. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** A JSON Schema's generated checks. `is` tells one schema from another. */
export interface JsonSchemaChecks {
  is(value: unknown): boolean
  validate(value: unknown): ValidationResult
}

/** What a value holds. Each part that is absent is made when something first needs it, and kept. */
export interface HeldJson<Payload> {
  text: string | undefined
  payload: Payload | undefined
  readonly encoding: ServerEncoding | undefined
  // The text of a payload, where the value was made of one.
  print?(payload: Payload): string
  // The database's default collation, which orders the strings of a jsonb.
  readonly collation?: Collation | undefined
  // Whether a server is sure to read the document it is sent, which its stack may refuse to.
  sure?: boolean
  // What JSON.parse makes of the text.
  read?: Result<unknown, Error>
  // Whether the document read was handed out, whose holder may have changed it since.
  given?: boolean
  // The schemas the document was checked against, by their guards, each with what it breaks.
  checked?: Map<JsonSchemaChecks['is'], readonly ValidationIssue[] | null>
  // The schema of the column the value was read from, which `value()` checks.
  column?: { schema: JsonSchemaChecks; refuse: (issues: readonly ValidationIssue[]) => Error }
}

const making = /* @__PURE__ */ Symbol('pgsid.json')
let heldJson: (value: Json<unknown>) => HeldJson<JsonPayload>
let heldJsonb: (value: Jsonb<unknown>) => HeldJson<JsonbPayload>
let makeJson: (held: HeldJson<JsonPayload>) => Json<unknown>
let makeJsonb: (held: HeldJson<JsonbPayload>) => Jsonb<unknown>

const textOf = <Payload>(held: HeldJson<Payload>): string =>
  (held.text ??= held.print!(held.payload!))

// What JSON.parse makes of a value's text.
export const readOf = <Payload>(held: HeldJson<Payload>): Result<unknown, Error> => {
  if (held.read === undefined)
    try {
      held.read = { ok: true, value: JSON.parse(textOf(held)) as unknown }
    } catch (error) {
      held.read = { ok: false, error: error instanceof Error ? error : new Error(String(error)) }
    }
  return held.read
}

// What the document breaks of a schema, null where nothing: found out once for each schema, of the
// document the text has and not one its holder may have changed.
export const issuesOf = <Payload>(
  held: HeldJson<Payload>,
  schema: JsonSchemaChecks,
): readonly ValidationIssue[] | null => {
  const known = held.checked?.get(schema.is)
  if (known !== undefined) return known
  const value = held.given ? (JSON.parse(textOf(held)) as unknown) : documentOf(held)
  const issues = schema.is(value) ? null : schema.validate(value).issues
  ;(held.checked ??= new Map<JsonSchemaChecks['is'], readonly ValidationIssue[] | null>()).set(
    schema.is,
    issues,
  )
  return issues
}

const valueOf = <Payload>(held: HeldJson<Payload>): Result<unknown, Error> => {
  const read = readOf(held)
  if (!read.ok) return read
  const issues = held.column === undefined ? null : issuesOf(held, held.column.schema)
  if (issues !== null) return { ok: false, error: held.column!.refuse(issues) }
  held.given = true
  return read
}

const documentOf = <Payload>(held: HeldJson<Payload>): unknown => {
  const read = readOf(held)
  if (!read.ok) throw read.error
  return read.value
}
const givenDocument = <Payload>(held: HeldJson<Payload>): unknown => {
  const document = documentOf(held)
  held.given = true
  return document
}

/**
 * A PostgreSQL json value: the text of one document, kept as written. Its constructor is private:
 * `pg.json` makes one of a JavaScript value and `pg.parseJson` of text. It is frozen.
 *
 * The server has no equality for json, so there is none here; `isIdentical` compares the texts. The
 * document `null` is a value, and not SQL's NULL.
 */
export class Json<T = JsonValue> {
  readonly #held: HeldJson<JsonPayload>
  private constructor(token: symbol, held: HeldJson<JsonPayload>) {
    if (token !== making) throw new TypeError('A json value is made by pg.json or pg.parseJson')
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldJson = (value) => value.#held
    makeJson = (held) => new Json<unknown>(making, held)
  }
  /**
   * The document as `JSON.parse` reads it, made once and then given again: a number is a JavaScript
   * number, whatever digits its text has. Where the value was read from a column with a JSON Schema,
   * the document is checked against it too. The error is of the text or of the schema.
   */
  value(): Result<T, Error> {
    return valueOf(this.#held) as Result<T, Error>
  }
  /** The text, exactly as it was written. */
  toString(): string {
    return textOf(this.#held)
  }
  /** A json value is its document in JSON. One the server sent that is none throws. */
  toJSON(): unknown {
    return givenDocument(this.#held)
  }
  /** Whether the values have the same text: `1.0` and `1.00` differ, and `null` and ` null `. */
  isIdentical(other: Json<unknown>): boolean {
    if (!(other instanceof Json)) throw new TypeError('A json value is compared with a json value')
    return this.toString() === other.toString()
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, and the server has none for json.
    if (hint !== 'string') throw new TypeError('A json value has no operators')
    return this.toString()
  }
}

/**
 * A PostgreSQL jsonb value: one document, whose text the server writes in one form. Its constructor is
 * private: `pg.jsonb` makes one of a JavaScript value and `pg.parseJsonb` of text. It is frozen.
 *
 * `pg.jsonbEquals` is the server's equality and `pg.jsonbKey` a string for a Map or a Set. The document
 * `null` is a value, and not SQL's NULL.
 */
export class Jsonb<T = JsonValue> {
  readonly #held: HeldJson<JsonbPayload>
  private constructor(token: symbol, held: HeldJson<JsonbPayload>) {
    if (token !== making) throw new TypeError('A jsonb value is made by pg.jsonb or pg.parseJsonb')
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldJsonb = (value) => value.#held
    makeJsonb = (held) => new Jsonb<unknown>(making, held)
  }
  /**
   * The document as `JSON.parse` reads it, made once and then given again: a number is a JavaScript
   * number, whatever digits its text has. Where the value was read from a column with a JSON Schema,
   * the document is checked against it too. The error is of the text or of the schema.
   */
  value(): Result<T, Error> {
    return valueOf(this.#held) as Result<T, Error>
  }
  /** The text the server prints: `{"b": 1, "aa": 2}`, with the shorter keys first. */
  toString(): string {
    return textOf(this.#held)
  }
  /** A jsonb value is its document in JSON. One the server sent that is none throws. */
  toJSON(): unknown {
    return givenDocument(this.#held)
  }
  /** Whether the values have the same text: `1.0` and `1.00`, which are equal, differ. */
  isIdentical(other: Jsonb<unknown>): boolean {
    if (!(other instanceof Jsonb))
      throw new TypeError('A jsonb value is compared with a jsonb value')
    return this.toString() === other.toString()
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, which is not how the server compares.
    if (hint !== 'string') throw new TypeError('A jsonb value is compared by pg.jsonbEquals')
    return this.toString()
  }
}

// What a value holds, and the value of what is held, for the constructors, the codec and the checks.
export const jsonHeld = (value: Json<unknown>): HeldJson<JsonPayload> => heldJson(value)
export const jsonbHeld = (value: Jsonb<unknown>): HeldJson<JsonbPayload> => heldJsonb(value)
export const jsonOf = <T>(held: HeldJson<JsonPayload>): Json<T> => makeJson(held) as Json<T>
export const jsonbOf = <T>(held: HeldJson<JsonbPayload>): Jsonb<T> => makeJsonb(held) as Jsonb<T>
