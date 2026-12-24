import type { Numeric } from '../numeric.js'
import { nummultirangeType, numrangeType } from './element-types/numeric-ranges.js'
import {
  emptyRange,
  multirangeConstructor,
  multirangeParser,
  rangeConstructor,
  rangeParser,
  type Multirange,
  type Range,
} from './range.js'

/** A numrange. */
export type NumRange = Range<Numeric, 'numrange'>
/** A nummultirange. */
export type NumMultirange = Multirange<Numeric, 'numrange'>

/**
 * The numrange of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. Its bounds stay as they are written. A lower bound above the
 * upper one is refused (22000).
 */
export const numrange = /* @__PURE__ */ rangeConstructor(numrangeType)
/** The empty numrange. */
export const numrangeEmpty: NumRange = /* @__PURE__ */ emptyRange(numrangeType)
/** Reads PostgreSQL's range syntax, such as `[1.5,2]` or `empty`. */
export const parseNumrange = /* @__PURE__ */ rangeParser(numrangeType)
/**
 * The nummultirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const nummultirange = /* @__PURE__ */ multirangeConstructor(nummultirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseNummultirange = /* @__PURE__ */ multirangeParser(nummultirangeType)
