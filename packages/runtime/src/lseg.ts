import type { LsegPayload } from './evaluator/checkruntime/values.js'
import { geometryLsegOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { lsegFromText } from './evaluator/pg_catalog/lseg_input.js'
import {
  bitsOf,
  geometryResult,
  geometryText,
  numberOf,
  primitive,
  textArgument,
  wireKnown,
} from './geometry.js'
import { pointOperand } from './geometry-points.js'
import { point, type Point } from './point.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The lseg's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.lseg')
let made: (start: Point, end: Point) => Lseg

export type LsegResult = Result<Lseg, SqlError>

/**
 * A PostgreSQL lseg: a line segment between two points, in the order given. Its constructor is
 * private: `pg.lseg` makes one from its points and `pg.parseLseg` from text.
 * It is frozen.
 */
export class Lseg {
  readonly #start: Point
  readonly #end: Point
  private constructor(token: symbol, start: Point, end: Point) {
    if (token !== making) throw new TypeError('An lseg is made by pg.lseg')
    this.#start = start
    this.#end = end
    Object.freeze(this)
  }
  static {
    made = (start, end) => new Lseg(making, start, end)
  }
  get start(): Point {
    return this.#start
  }
  get end(): Point {
    return this.#end
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryLsegOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** An lseg is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both points are identical, in the same order. */
  isIdentical(other: Lseg): boolean {
    if (!(other instanceof Lseg)) throw new TypeError('The operand of an lseg is an lseg')
    return this.#start.isIdentical(other.#start) && this.#end.isIdentical(other.#end)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'lseg', () => this.toString())
  }
}

const payloadOf = (value: Lseg): LsegPayload => ({
  x1: bitsOf(value.start.x),
  y1: bitsOf(value.start.y),
  x2: bitsOf(value.end.x),
  y2: bitsOf(value.end.y),
  wireKnown: wireKnown(value.start.x, value.start.y, value.end.x, value.end.y),
})

/** The segment between two points. */
export const lseg = (start: Point, end: Point): Lseg =>
  made(pointOperand(start, 'start of an lseg'), pointOperand(end, 'end of an lseg'))

/**
 * Reads text as the server reads an lseg parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parseLseg = (text: string): LsegResult =>
  geometryResult('lseg', lsegFromText(wrapText(textArgument(text, 'lseg'))), lsegOfPayload)

// The evaluator's payload of an lseg, the lseg of one, and the lseg of the parts the server sent, for
// the codec and the checks.
export const lsegPayload = (value: Lseg): LsegPayload => payloadOf(value)
export const lsegOfPayload = (payload: LsegPayload): Lseg =>
  made(
    point(numberOf(payload.x1), numberOf(payload.y1)),
    point(numberOf(payload.x2), numberOf(payload.y2)),
  )
export const lsegOf = (start: Point, end: Point): Lseg => made(start, end)
