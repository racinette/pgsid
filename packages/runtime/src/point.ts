import type { PointPayload } from './evaluator/checkruntime/values.js'
import { geometryPointOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { pointFromText } from './evaluator/pg_catalog/point_input.js'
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

// The point's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.point')
let made: (x: number, y: number) => Point

export type PointResult = Result<Point, SqlError>

/**
 * A PostgreSQL point: two float8 coordinates, any number, NaN and the infinities among them. Its
 * constructor is private: `pg.point` makes one from its coordinates and `pg.parsePoint` from text.
 * It is frozen.
 */
export class Point {
  readonly #x: number
  readonly #y: number
  private constructor(token: symbol, x: number, y: number) {
    if (token !== making) throw new TypeError('A point is made by pg.point')
    this.#x = x
    this.#y = y
    Object.freeze(this)
  }
  static {
    made = (x, y) => new Point(making, x, y)
  }
  get x(): number {
    return this.#x
  }
  get y(): number {
    return this.#y
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryPointOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A point is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both coordinates are the same: 0 is not -0, and a NaN is a NaN. */
  isIdentical(other: Point): boolean {
    if (!(other instanceof Point)) throw new TypeError('The operand of a point is a point')
    return Object.is(this.#x, other.#x) && Object.is(this.#y, other.#y)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'point', () => this.toString())
  }
}

const payloadOf = (value: Point): PointPayload => ({
  x: bitsOf(value.x),
  y: bitsOf(value.y),
  wireKnown: wireKnown(value.x, value.y),
})

/** The point of two coordinates, any number each. */
export const point = (x: number, y: number): Point =>
  made(coordinate(x, 'x of a point'), coordinate(y, 'y of a point'))

/**
 * Reads text as the server reads a point parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parsePoint = (text: string): PointResult =>
  geometryResult('point', pointFromText(wrapText(textArgument(text, 'point'))), pointOfPayload)

// The evaluator's payload of a point, the point of one, and the point of the parts the server sent, for
// the codec and the checks.
export const pointPayload = (value: Point): PointPayload => payloadOf(value)
export const pointOfPayload = (payload: PointPayload): Point =>
  made(numberOf(payload.x), numberOf(payload.y))
export const pointOf = (x: number, y: number): Point => made(x, y)
