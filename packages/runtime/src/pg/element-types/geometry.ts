import { type ElementType, valueElementType } from '../../element-type.js'
import { parsePoint, Point } from '../../point.js'
import { parseLine, Line } from '../../line.js'
import { parseLseg, Lseg } from '../../lseg.js'
import { parseBox, Box } from '../../box.js'
import { parsePath, Path } from '../../path.js'
import { parsePolygon, Polygon } from '../../polygon.js'
import { parseCircle, Circle } from '../../circle.js'

/** The element type of point. */
export const pointType: ElementType<Point> = /* @__PURE__ */ valueElementType<Point>({
  type: 'point',
  identity: 'pg_catalog.point',
  family: 24,
  is: (value) => value instanceof Point,
  parse: (text) => parsePoint(text),
})

/** The element type of line. */
export const lineType: ElementType<Line> = /* @__PURE__ */ valueElementType<Line>({
  type: 'line',
  identity: 'pg_catalog.line',
  family: 25,
  is: (value) => value instanceof Line,
  parse: (text) => parseLine(text),
})

/** The element type of lseg. */
export const lsegType: ElementType<Lseg> = /* @__PURE__ */ valueElementType<Lseg>({
  type: 'lseg',
  identity: 'pg_catalog.lseg',
  family: 26,
  is: (value) => value instanceof Lseg,
  parse: (text) => parseLseg(text),
})

/** The element type of box, whose arrays separate their elements with a semicolon. */
export const boxType: ElementType<Box> = /* @__PURE__ */ valueElementType<Box>({
  type: 'box',
  identity: 'pg_catalog.box',
  family: 27,
  delimiter: ';',
  is: (value) => value instanceof Box,
  parse: (text) => parseBox(text),
})

/** The element type of path. */
export const pathType: ElementType<Path> = /* @__PURE__ */ valueElementType<Path>({
  type: 'path',
  identity: 'pg_catalog.path',
  family: 28,
  is: (value) => value instanceof Path,
  parse: (text) => parsePath(text),
})

/** The element type of polygon. */
export const polygonType: ElementType<Polygon> = /* @__PURE__ */ valueElementType<Polygon>({
  type: 'polygon',
  identity: 'pg_catalog.polygon',
  family: 29,
  is: (value) => value instanceof Polygon,
  parse: (text) => parsePolygon(text),
})

/** The element type of circle. */
export const circleType: ElementType<Circle> = /* @__PURE__ */ valueElementType<Circle>({
  type: 'circle',
  identity: 'pg_catalog.circle',
  family: 30,
  is: (value) => value instanceof Circle,
  parse: (text) => parseCircle(text),
})
