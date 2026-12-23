import type { PathPayload } from './evaluator/checkruntime/values.js'
import { geometryPathOutputContext } from './evaluator/pg_catalog/geometry_output.js'
import { pathFromParts } from './evaluator/pg_catalog/geometry_parts.js'
import { pathFromText } from './evaluator/pg_catalog/path_input.js'
import { geometryResult, geometryText, primitive, textArgument } from './geometry.js'
import { pointList, pointPayloads, pointsOfPayloads, samePoints } from './geometry-points.js'
import type { Point } from './point.js'
import type { Result, SqlError } from './queryable.js'
import { wrapText } from './wraps.js'

// The path's class and constructors, with the payload accessors the codec and the checks read:
// the public module re-exports the class and the constructors alone.

const making = /* @__PURE__ */ Symbol('pgsid.path')
let made: (closed: boolean, points: readonly Point[]) => Path
let payloadOf: (value: Path) => PathPayload

export type PathResult = Result<Path, SqlError>

/**
 * A PostgreSQL path: points joined in order, open, or closed by a segment from the last to the
 * first. Its constructor is private: `pg.path` makes one from its points and `pg.parsePath` from text.
 * It is frozen.
 */
export class Path {
  readonly #closed: boolean
  readonly #points: readonly Point[]
  // The evaluator's payload, made when a check or the text first asks for it.
  #payload: PathPayload | undefined
  private constructor(token: symbol, closed: boolean, points: readonly Point[]) {
    if (token !== making) throw new TypeError('A path is made by pg.path')
    this.#closed = closed
    this.#points = points
    Object.freeze(this)
  }
  static {
    made = (closed, points) => new Path(making, closed, points)
    payloadOf = (value) =>
      (value.#payload ??= { closed: value.closed, points: pointPayloads(value.points) })
  }
  /** Whether a segment joins the last point to the first. */
  get closed(): boolean {
    return this.#closed
  }
  /** The points in order, a frozen array. */
  get points(): readonly Point[] {
    return this.#points
  }
  /** The server's text, each coordinate as the shortest text that reads back as it is. */
  toString(): string {
    return geometryText(
      geometryPathOutputContext({ kind: 'Value', value: payloadOf(this) }, 1, true),
    )
  }
  /** A path is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether both are closed or both open, and their points are identical, in the same order. */
  isIdentical(other: Path): boolean {
    if (!(other instanceof Path)) throw new TypeError('The operand of a path is a path')
    return this.#closed === other.#closed && samePoints(this.#points, other.#points)
  }
  [Symbol.toPrimitive](hint: string): string {
    return primitive(hint, 'path', () => this.toString())
  }
}

/** The path of the points, closed or open. The server refuses one without points. */
export const path = (
  points: readonly Point[],
  options: { readonly closed: boolean },
): PathResult => {
  if (typeof options?.closed !== 'boolean') throw new TypeError('closed is a boolean')
  const value = made(options.closed, pointList(points))
  return geometryResult('path', pathFromParts(pathPayload(value)), () => value)
}

/**
 * Reads text as the server reads a path parameter; anything else is refused with its error. Throws
 * an UnansweredError where the server's C library decides the text: a hexadecimal number, or a NaN
 * with a sign or a payload.
 */
export const parsePath = (text: string): PathResult =>
  geometryResult('path', pathFromText(wrapText(textArgument(text, 'path'))), pathOfPayload)

// The evaluator's payload of a path, the path of one, and the path of the parts the server sent, for
// the codec and the checks.
export const pathPayload = (value: Path): PathPayload => payloadOf(value)
export const pathOfPayload = (payload: PathPayload): Path =>
  made(payload.closed, Object.freeze(pointsOfPayloads(payload.points)))
export const pathOf = (closed: boolean, points: readonly Point[]): Path => made(closed, points)
