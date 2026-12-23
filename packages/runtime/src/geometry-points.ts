import type { PointPayload } from './evaluator/checkruntime/values.js'
import { Point, pointOfPayload, pointPayload } from './point.js'

// The points of a path and of a polygon.

export const pointOperand = (value: unknown, name: string): Point => {
  if (!(value instanceof Point)) throw new TypeError('The ' + name + ' is a point')
  return value
}
export const pointList = (points: readonly Point[]): readonly Point[] => {
  if (!Array.isArray(points)) throw new TypeError('The points are an array of points')
  return Object.freeze(Array.from(points, (point) => pointOperand(point, 'member of the points')))
}
export const samePoints = (left: readonly Point[], right: readonly Point[]): boolean =>
  left.length === right.length && left.every((point, index) => point.isIdentical(right[index]!))
export const pointPayloads = (points: readonly Point[]): PointPayload[] => points.map(pointPayload)
export const pointsOfPayloads = (payloads: readonly PointPayload[]): readonly Point[] =>
  payloads.map(pointOfPayload)
