import type { Date } from '../date.js'
import { datemultirangeType, daterangeType } from './element-types/date-ranges.js'
import {
  emptyRange,
  multirangeConstructor,
  multirangeParser,
  rangeConstructor,
  rangeParser,
  type Multirange,
  type Range,
} from './range.js'

/** A daterange. */
export type DateRange = Range<Date, 'daterange'>
/** A datemultirange. */
export type DateMultirange = Multirange<Date, 'daterange'>

/**
 * The daterange of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. It is held with its lower bound inclusive and its upper one
 * exclusive, but for an infinite bound, which stays as it is written, and refused where that is past the
 * last date (22008). A lower bound above the upper one is refused (22000).
 */
export const daterange = /* @__PURE__ */ rangeConstructor(daterangeType)
/** The empty daterange. */
export const daterangeEmpty: DateRange = /* @__PURE__ */ emptyRange(daterangeType)
/**
 * Reads PostgreSQL's range syntax, such as `[2024-01-01,2024-02-01)` or `empty`, each bound in ISO 8601.
 */
export const parseDaterange = /* @__PURE__ */ rangeParser(daterangeType)
/**
 * The datemultirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const datemultirange = /* @__PURE__ */ multirangeConstructor(datemultirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseDatemultirange = /* @__PURE__ */ multirangeParser(datemultirangeType)
