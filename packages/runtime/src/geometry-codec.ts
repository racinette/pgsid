import {
  pointNull,
  type PointPayload,
  type PointValue,
  lineNull,
  type LinePayload,
  type LineValue,
  lsegNull,
  type LsegPayload,
  type LsegValue,
  boxNull,
  type BoxPayload,
  type BoxValue,
  pathNull,
  type PathPayload,
  type PathValue,
  polygonNull,
  type PolygonPayload,
  type PolygonValue,
  circleNull,
  type CirclePayload,
  type CircleValue,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Point, pointOf, pointOfPayload, pointPayload } from './point.js'
import { Line, lineOf, lineOfPayload, linePayload } from './line.js'
import { Lseg, lsegOf, lsegOfPayload, lsegPayload } from './lseg.js'
import { Box, boxOf, boxOfPayload, boxPayload } from './box.js'
import { Path, pathOf, pathOfPayload, pathPayload } from './path.js'
import { Polygon, polygonOf, polygonOfPayload, polygonPayload } from './polygon.js'
import { Circle, circleOf, circleOfPayload, circlePayload, inputCircle } from './circle.js'

// Each geometric type is read into the value of its module and sent as its text. They are apart
// from the other codecs because those modules load part of the evaluator.
//
// The server prints a coordinate as it prints a float8, which reads back exactly, and it holds
// values its own input refuses or changes, such as a circle of a negative radius: a value it sent
// is read as it is printed, by none of the input's rules.
function unexpected(type: string, value: string): never {
  throw new TypeError('Unexpected ' + type + ' output ' + JSON.stringify(value))
}
const pointsOf = (value: string): readonly Point[] =>
  Object.freeze(
    Array.from(value.matchAll(/\(([^,()]+),([^,()]+)\)/gu), (match) =>
      pointOf(Number(match[1]), Number(match[2])),
    ),
  )
export function decodePoint(value: string | null): Point | null {
  if (value === null) return null
  const points = pointsOf(value)
  return points.length === 1 ? points[0]! : unexpected('point', value)
}
export function decodeLine(value: string | null): Line | null {
  if (value === null) return null
  const match = /^\{([^,]+),([^,]+),([^}]+)\}$/u.exec(value)
  return match
    ? lineOf(Number(match[1]), Number(match[2]), Number(match[3]))
    : unexpected('line', value)
}
export function decodeLseg(value: string | null): Lseg | null {
  if (value === null) return null
  const points = pointsOf(value)
  return points.length === 2 ? lsegOf(points[0]!, points[1]!) : unexpected('lseg', value)
}
export function decodeBox(value: string | null): Box | null {
  if (value === null) return null
  const points = pointsOf(value)
  return points.length === 2 ? boxOf(points[0]!, points[1]!) : unexpected('box', value)
}
export function decodePath(value: string | null): Path | null {
  if (value === null) return null
  if (value[0] !== '[' && value[0] !== '(') return unexpected('path', value)
  return pathOf(value[0] === '(', pointsOf(value))
}
export function decodePolygon(value: string | null): Polygon | null {
  return value === null ? null : polygonOf(pointsOf(value))
}
export function decodeCircle(value: string | null): Circle | null {
  if (value === null) return null
  const match = /^<(\([^)]+\)),([^>]+)>$/u.exec(value)
  return match ? circleOf(decodePoint(match[1]!)!, Number(match[2])) : unexpected('circle', value)
}
export function encodePoint(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Point)) return encodeInvalid(name, 'point')
  return value.toString()
}
export function encodeLine(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Line)) return encodeInvalid(name, 'line')
  return value.toString()
}
export function encodeLseg(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Lseg)) return encodeInvalid(name, 'lseg')
  return value.toString()
}
export function encodeBox(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Box)) return encodeInvalid(name, 'box')
  return value.toString()
}
export function encodePath(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Path)) return encodeInvalid(name, 'path')
  return value.toString()
}
export function encodePolygon(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Polygon)) return encodeInvalid(name, 'polygon')
  return value.toString()
}
export function encodeCircle(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Circle)) return encodeInvalid(name, 'circle')
  return value.toString()
}
// What the server's input refuses a circle's text for, or null: the server's functions make circles
// of a negative radius, and it sends them.
export function circleRefusal(value: unknown): string | null {
  value = plainValue(value)
  if (!(value instanceof Circle)) return null
  const read = inputCircle(value)
  return read.ok ? null : read.error.message
}
// The evaluator's value of a geometric value, and the geometric value of a payload.
export const isPoint = (value: unknown): value is Point => value instanceof Point
export const wrapPoint = (value: Point): PointValue => ({
  kind: 'Value',
  value: pointPayload(value),
})
export function unwrapPoint(payload: PointPayload): Point {
  return pointOfPayload(payload)
}
export const isLine = (value: unknown): value is Line => value instanceof Line
export const wrapLine = (value: Line): LineValue => ({ kind: 'Value', value: linePayload(value) })
export function unwrapLine(payload: LinePayload): Line {
  return lineOfPayload(payload)
}
export const isLseg = (value: unknown): value is Lseg => value instanceof Lseg
export const wrapLseg = (value: Lseg): LsegValue => ({ kind: 'Value', value: lsegPayload(value) })
export function unwrapLseg(payload: LsegPayload): Lseg {
  return lsegOfPayload(payload)
}
export const isBox = (value: unknown): value is Box => value instanceof Box
export const wrapBox = (value: Box): BoxValue => ({ kind: 'Value', value: boxPayload(value) })
export function unwrapBox(payload: BoxPayload): Box {
  return boxOfPayload(payload)
}
export const isPath = (value: unknown): value is Path => value instanceof Path
export const wrapPath = (value: Path): PathValue => ({ kind: 'Value', value: pathPayload(value) })
export function unwrapPath(payload: PathPayload): Path {
  return pathOfPayload(payload)
}
export const isPolygon = (value: unknown): value is Polygon => value instanceof Polygon
export const wrapPolygon = (value: Polygon): PolygonValue => ({
  kind: 'Value',
  value: polygonPayload(value),
})
export function unwrapPolygon(payload: PolygonPayload): Polygon {
  return polygonOfPayload(payload)
}
export const isCircle = (value: unknown): value is Circle => value instanceof Circle
export const wrapCircle = (value: Circle): CircleValue => ({
  kind: 'Value',
  value: circlePayload(value),
})
export function unwrapCircle(payload: CirclePayload): Circle {
  return circleOfPayload(payload)
}
// The evaluator's value of an expression's parameter, for a circle its input refuses the failure the
// server reads it with.
export function receivedPoint(value: unknown, name: string): PointValue {
  value = plainValue(value)
  if (value === null || value === undefined) return pointNull()
  return isPoint(value) ? wrapPoint(value) : encodeInvalid(name, 'point')
}
export function receivedLine(value: unknown, name: string): LineValue {
  value = plainValue(value)
  if (value === null || value === undefined) return lineNull()
  return isLine(value) ? wrapLine(value) : encodeInvalid(name, 'line')
}
export function receivedLseg(value: unknown, name: string): LsegValue {
  value = plainValue(value)
  if (value === null || value === undefined) return lsegNull()
  return isLseg(value) ? wrapLseg(value) : encodeInvalid(name, 'lseg')
}
export function receivedBox(value: unknown, name: string): BoxValue {
  value = plainValue(value)
  if (value === null || value === undefined) return boxNull()
  return isBox(value) ? wrapBox(value) : encodeInvalid(name, 'box')
}
export function receivedPath(value: unknown, name: string): PathValue {
  value = plainValue(value)
  if (value === null || value === undefined) return pathNull()
  return isPath(value) ? wrapPath(value) : encodeInvalid(name, 'path')
}
export function receivedPolygon(value: unknown, name: string): PolygonValue {
  value = plainValue(value)
  if (value === null || value === undefined) return polygonNull()
  return isPolygon(value) ? wrapPolygon(value) : encodeInvalid(name, 'polygon')
}
export function receivedCircle(value: unknown, name: string): CircleValue {
  value = plainValue(value)
  if (value === null || value === undefined) return circleNull()
  if (!isCircle(value)) return encodeInvalid(name, 'circle')
  const refused = circleRefusal(value)
  return refused === null
    ? wrapCircle(value)
    : { kind: 'Error', value: { state: Number.parseInt('22P02', 36), message: refused } }
}
