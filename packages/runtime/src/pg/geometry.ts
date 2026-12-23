// The seven geometric types: opaque values, whose classes and constructors modules of the runtime
// hold beside what generated code reads of them. The NULLs are declared here, so that a bundle of
// one alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { Point, point, parsePoint } from '../point.js'
export type { PointResult } from '../point.js'
export { Line, line, parseLine } from '../line.js'
export type { LineResult } from '../line.js'
export { Lseg, lseg, parseLseg } from '../lseg.js'
export type { LsegResult } from '../lseg.js'
export { Box, box, parseBox } from '../box.js'
export type { BoxResult } from '../box.js'
export { Path, path, parsePath } from '../path.js'
export type { PathResult } from '../path.js'
export { Polygon, polygon, parsePolygon } from '../polygon.js'
export type { PolygonResult } from '../polygon.js'
export { Circle, circle, parseCircle } from '../circle.js'
export type { CircleResult } from '../circle.js'

class PointNull extends Typed<'point', null> {
  constructor() {
    super(typedToken(), 'point', null)
  }
}

class LineNull extends Typed<'line', null> {
  constructor() {
    super(typedToken(), 'line', null)
  }
}

class LsegNull extends Typed<'lseg', null> {
  constructor() {
    super(typedToken(), 'lseg', null)
  }
}

class BoxNull extends Typed<'box', null> {
  constructor() {
    super(typedToken(), 'box', null)
  }
}

class PathNull extends Typed<'path', null> {
  constructor() {
    super(typedToken(), 'path', null)
  }
}

class PolygonNull extends Typed<'polygon', null> {
  constructor() {
    super(typedToken(), 'polygon', null)
  }
}

class CircleNull extends Typed<'circle', null> {
  constructor() {
    super(typedToken(), 'circle', null)
  }
}

/** The NULL of point. */
export const nullPoint: Typed<'point', null> = /* @__PURE__ */ new PointNull()
/** The NULL of line. */
export const nullLine: Typed<'line', null> = /* @__PURE__ */ new LineNull()
/** The NULL of lseg. */
export const nullLseg: Typed<'lseg', null> = /* @__PURE__ */ new LsegNull()
/** The NULL of box. */
export const nullBox: Typed<'box', null> = /* @__PURE__ */ new BoxNull()
/** The NULL of path. */
export const nullPath: Typed<'path', null> = /* @__PURE__ */ new PathNull()
/** The NULL of polygon. */
export const nullPolygon: Typed<'polygon', null> = /* @__PURE__ */ new PolygonNull()
/** The NULL of circle. */
export const nullCircle: Typed<'circle', null> = /* @__PURE__ */ new CircleNull()
