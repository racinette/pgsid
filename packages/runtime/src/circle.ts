import type { CirclePayload } from './evaluator/checkruntime/values.js'
import { geometryCircleOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { circleFromParts } from './evaluator/pg_catalog/geometry_parts.js'
import { circleFromText } from './evaluator/pg_catalog/circle_input.js'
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
import { pointOperand } from './geometry-points.js'
import { point, type Point } from './point.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The circle's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.circle')
let made: (center: Point, radius: number) => Circle

export type CircleResult = Result<Circle, SqlError>

/**
 * A PostgreSQL circle: a centre and a radius. Its constructor is private: `pg.circle` makes one from
 * them and `pg.parseCircle` from text.
 * It is frozen.
 */
export class Circle {
  readonly #center: Point
  readonly #radius: number
  private constructor(token: symbol, center: Point, radius: number) {
    if (token !== making) throw new TypeError('A circle is made by pg.circle')
    this.#center = center
    this.#radius = radius
    Object.freeze(this)
  }
  static {
    made = (center, radius) => new Circle(making, center, radius)
  }
  get center(): Point {
    return this.#center
  }
  /**
   * Negative only in a circle the server sent: its functions make such circles, and its input
   * refuses them.
   */
  get radius(): number {
    return this.#radius
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryCircleOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A circle is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the centres are identical and the radii the same. */
  isIdentical(other: Circle): boolean {
    if (!(other instanceof Circle)) throw new TypeError('The operand of a circle is a circle')
    return this.#center.isIdentical(other.#center) && Object.is(this.#radius, other.#radius)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'circle', () => this.toString())
  }
}

const payloadOf = (value: Circle): CirclePayload => ({
  x: bitsOf(value.center.x),
  y: bitsOf(value.center.y),
  radius: bitsOf(value.radius),
  wireKnown: wireKnown(value.center.x, value.center.y, value.radius),
})

/**
 * The circle of a centre and a radius. The server refuses a negative radius, and takes zero, NaN
 * and infinity.
 */
export const circle = (center: Point, radius: number): CircleResult =>
  inputCircle(
    made(pointOperand(center, 'centre of a circle'), coordinate(radius, 'radius of a circle')),
  )

// The circle as the server's input takes it, or its refusal.
export const inputCircle = (value: Circle): CircleResult =>
  geometryResult('circle', circleFromParts(payloadOf(value)), circleOfPayload)

/**
 * Reads text as the server reads a circle parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parseCircle = (text: string): CircleResult =>
  geometryResult('circle', circleFromText(wrapText(textArgument(text, 'circle'))), circleOfPayload)

// The evaluator's payload of a circle, the circle of one, and the circle of the parts the server sent, for
// the codec and the checks.
export const circlePayload = (value: Circle): CirclePayload => payloadOf(value)
export const circleOfPayload = (payload: CirclePayload): Circle =>
  made(point(numberOf(payload.x), numberOf(payload.y)), numberOf(payload.radius))
export const circleOf = (center: Point, radius: number): Circle => made(center, radius)
