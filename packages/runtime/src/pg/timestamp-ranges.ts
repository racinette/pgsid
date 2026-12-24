import type { Timestamp } from '../timestamp.js'
import { tsmultirangeType, tsrangeType } from './element-types/timestamp-ranges.js'
import {
  emptyRange,
  multirangeConstructor,
  multirangeParser,
  rangeConstructor,
  rangeParser,
  type Multirange,
  type Range,
} from './range.js'

/** A tsrange. */
export type TsRange = Range<Timestamp, 'tsrange'>
/** A tsmultirange. */
export type TsMultirange = Multirange<Timestamp, 'tsrange'>

/**
 * The tsrange of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. Its bounds stay as they are written. A lower bound above the
 * upper one is refused (22000).
 */
export const tsrange = /* @__PURE__ */ rangeConstructor(tsrangeType)
/** The empty tsrange. */
export const tsrangeEmpty: TsRange = /* @__PURE__ */ emptyRange(tsrangeType)
/**
 * Reads PostgreSQL's range syntax, such as `[2024-01-01T00:00:00,)` or `empty`, each bound in ISO 8601.
 */
export const parseTsrange = /* @__PURE__ */ rangeParser(tsrangeType)
/**
 * The tsmultirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const tsmultirange = /* @__PURE__ */ multirangeConstructor(tsmultirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseTsmultirange = /* @__PURE__ */ multirangeParser(tsmultirangeType)
