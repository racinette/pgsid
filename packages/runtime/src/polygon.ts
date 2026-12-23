import { makePolygonPoints, type PolygonPayload } from './evaluator/checkruntime/values.js'
import { geometryPolygonOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { polygonFromParts } from './evaluator/pg_catalog/geometry_parts.js'
import { polygonFromText } from './evaluator/pg_catalog/polygon_input.js'
import { geometryResult, geometryText, primitive, textArgument } from './geometry.js'
import { pointList, pointPayloads, pointsOfPayloads, samePoints } from './geometry-points.js'
import type { Point } from './point.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The polygon's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.polygon')
let made: (points: readonly Point[]) => Polygon
let payloadOf: (value: Polygon) => PolygonPayload

export type PolygonResult = Result<Polygon, SqlError>

// A polygon's payload holds beside the points the bounds the evaluator calculates from them.
const boundedPayload = (points: readonly Point[]): PolygonPayload => {
  const read = makePolygonPoints({ points: pointPayloads(points), bounds: { kind: 'Unknown' } })
  if (read.kind !== 'Value') throw new Error('The evaluator left a polygon undecided')
  return read.value
}

/**
 * A PostgreSQL polygon: the points of its boundary, in order. Its constructor is private:
 * `pg.polygon` makes one from its points and `pg.parsePolygon` from text.
 * It is frozen.
 */
export class Polygon {
  readonly #points: readonly Point[]
  // The evaluator's payload, made when a check or the text first asks for it.
  #payload: PolygonPayload | undefined
  private constructor(token: symbol, points: readonly Point[]) {
    if (token !== making) throw new TypeError('A polygon is made by pg.polygon')
    this.#points = points
    Object.freeze(this)
  }
  static {
    made = (points) => new Polygon(making, points)
    payloadOf = (value) => (value.#payload ??= boundedPayload(value.points))
  }
  /** The points in order, a frozen array. */
  get points(): readonly Point[] {
    return this.#points
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryPolygonOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A polygon is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the points are identical, in the same order. */
  isIdentical(other: Polygon): boolean {
    if (!(other instanceof Polygon)) throw new TypeError('The operand of a polygon is a polygon')
    return samePoints(this.#points, other.#points)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'polygon', () => this.toString())
  }
}

/** The polygon of the points. The server refuses one without points. */
export const polygon = (points: readonly Point[]): PolygonResult => {
  const value = made(pointList(points))
  return geometryResult(
    'polygon',
    polygonFromParts({ points: pointPayloads(value.points), bounds: { kind: 'Unknown' } }),
    () => value,
  )
}

/**
 * Reads text as the server reads a polygon parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parsePolygon = (text: string): PolygonResult =>
  geometryResult(
    'polygon',
    polygonFromText(wrapText(textArgument(text, 'polygon'))),
    polygonOfPayload,
  )

// The evaluator's payload of a polygon, the polygon of one, and the polygon of the parts the server sent, for
// the codec and the checks.
export const polygonPayload = (value: Polygon): PolygonPayload => payloadOf(value)
export const polygonOfPayload = (payload: PolygonPayload): Polygon =>
  made(Object.freeze(pointsOfPayloads(payload.points)))
export const polygonOf = (points: readonly Point[]): Polygon => made(points)
