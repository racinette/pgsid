import type { BoxPayload } from './evaluator/checkruntime/values.js'
import { box3i2n } from './evaluator/pg_catalog/box_core.js'
import { geometryBoxOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { boxFromText } from './evaluator/pg_catalog/box_input.js'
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
import { point, pointPayload, type Point } from './point.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The box's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.box')
let made: (high: Point, low: Point) => Box

export type BoxResult = Result<Box, SqlError>

/**
 * A PostgreSQL box: a rectangle, kept as its upper right and lower left corners. Its constructor is
 * private: `pg.box` makes one from two opposite corners and `pg.parseBox` from text.
 * It is frozen.
 */
export class Box {
  readonly #high: Point
  readonly #low: Point
  private constructor(token: symbol, high: Point, low: Point) {
    if (token !== making) throw new TypeError('A box is made by pg.box')
    this.#high = high
    this.#low = low
    Object.freeze(this)
  }
  static {
    made = (high, low) => new Box(making, high, low)
  }
  /** The upper right corner. */
  get high(): Point {
    return this.#high
  }
  /** The lower left corner. */
  get low(): Point {
    return this.#low
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryBoxOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A box is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both corners are identical. */
  isIdentical(other: Box): boolean {
    if (!(other instanceof Box)) throw new TypeError('The operand of a box is a box')
    return this.#high.isIdentical(other.#high) && this.#low.isIdentical(other.#low)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'box', () => this.toString())
  }
}

const payloadOf = (value: Box): BoxPayload => ({
  highX: bitsOf(value.high.x),
  highY: bitsOf(value.high.y),
  lowX: bitsOf(value.low.x),
  lowY: bitsOf(value.low.y),
  wireKnown: wireKnown(value.high.x, value.high.y, value.low.x, value.low.y),
})

/**
 * The box of two opposite corners, whichever they are, as the server's box(point, point) makes it:
 * each axis keeps its higher coordinate in the upper right corner, and NaN is higher than every
 * number.
 */
export const box = (corner: Point, opposite: Point): Box => {
  const read = box3i2n(
    { kind: 'Value', value: pointPayload(pointOperand(corner, 'corner of a box')) },
    { kind: 'Value', value: pointPayload(pointOperand(opposite, 'opposite corner of a box')) },
  )
  if (read.kind !== 'Value') throw new Error('The evaluator left a box undecided')
  return boxOfPayload(read.value)
}

/**
 * Reads text as the server reads a box parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parseBox = (text: string): BoxResult =>
  geometryResult('box', boxFromText(wrapText(textArgument(text, 'box'))), boxOfPayload)

// The evaluator's payload of a box, the box of one, and the box of the parts the server sent, for
// the codec and the checks.
export const boxPayload = (value: Box): BoxPayload => payloadOf(value)
export const boxOfPayload = (payload: BoxPayload): Box =>
  made(
    point(numberOf(payload.highX), numberOf(payload.highY)),
    point(numberOf(payload.lowX), numberOf(payload.lowY)),
  )
export const boxOf = (high: Point, low: Point): Box => made(high, low)
