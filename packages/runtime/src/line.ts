import type { LinePayload } from './evaluator/checkruntime/values.js'
import { geometryLineOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { lineFromParts } from './evaluator/pg_catalog/geometry_parts.js'
import { lineFromText } from './evaluator/pg_catalog/line_input.js'
import {
  bitsOf,
  coordinate,
  geometryResult,
  geometryText,
  numberOf,
  primitive,
  textArgument,
  wireKnown,
} from './geometry.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The line's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.line')
let made: (a: number, b: number, c: number) => Line

export type LineResult = Result<Line, SqlError>

/**
 * A PostgreSQL line: the points where ax + by + c = 0. Its constructor is private: `pg.line` makes
 * one from its coefficients and `pg.parseLine` from text.
 * It is frozen.
 */
export class Line {
  readonly #a: number
  readonly #b: number
  readonly #c: number
  private constructor(token: symbol, a: number, b: number, c: number) {
    if (token !== making) throw new TypeError('A line is made by pg.line')
    this.#a = a
    this.#b = b
    this.#c = c
    Object.freeze(this)
  }
  static {
    made = (a, b, c) => new Line(making, a, b, c)
  }
  get a(): number {
    return this.#a
  }
  get b(): number {
    return this.#b
  }
  get c(): number {
    return this.#c
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryLineOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A line is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the coefficients are the same. Two lines of the same points may differ. */
  isIdentical(other: Line): boolean {
    if (!(other instanceof Line)) throw new TypeError('The operand of a line is a line')
    return (
      Object.is(this.#a, other.#a) && Object.is(this.#b, other.#b) && Object.is(this.#c, other.#c)
    )
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'line', () => this.toString())
  }
}

const payloadOf = (value: Line): LinePayload => ({
  a: bitsOf(value.a),
  b: bitsOf(value.b),
  c: bitsOf(value.c),
  wireKnown: wireKnown(value.a, value.b, value.c),
})

/** The line of three coefficients. The server refuses a and b both within 1e-6 of zero. */
export const line = (a: number, b: number, c: number): LineResult =>
  geometryResult(
    'line',
    lineFromParts(
      payloadOf(
        made(
          coordinate(a, 'a of a line'),
          coordinate(b, 'b of a line'),
          coordinate(c, 'c of a line'),
        ),
      ),
    ),
    lineOfPayload,
  )

/**
 * Reads text as the server reads a line parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parseLine = (text: string): LineResult =>
  geometryResult('line', lineFromText(wrapText(textArgument(text, 'line'))), lineOfPayload)

// The evaluator's payload of a line, the line of one, and the line of the parts the server sent, for
// the codec and the checks.
export const linePayload = (value: Line): LinePayload => payloadOf(value)
export const lineOfPayload = (payload: LinePayload): Line =>
  made(numberOf(payload.a), numberOf(payload.b), numberOf(payload.c))
export const lineOf = (a: number, b: number, c: number): Line => made(a, b, c)
