import type { Timestamptz } from '../timestamptz.js'
import { tstzmultirangeType, tstzrangeType } from './element-types/timestamptz-ranges.js'
import {
  emptyRange,
  multirangeConstructor,
  multirangeParser,
  rangeConstructor,
  rangeParser,
  type Multirange,
  type Range,
} from './range.js'

/** A tstzrange. */
export type TstzRange = Range<Timestamptz, 'tstzrange'>
/** A tstzmultirange. */
export type TstzMultirange = Multirange<Timestamptz, 'tstzrange'>

/**
 * The tstzrange of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. Its bounds stay as they are written. A lower bound above the
 * upper one is refused (22000).
 */
export const tstzrange = /* @__PURE__ */ rangeConstructor(tstzrangeType)
/** The empty tstzrange. */
export const tstzrangeEmpty: TstzRange = /* @__PURE__ */ emptyRange(tstzrangeType)
/**
 * Reads PostgreSQL's range syntax, such as `[2024-01-01T00:00:00Z,)` or `empty`, each bound in ISO 8601.
 */
export const parseTstzrange = /* @__PURE__ */ rangeParser(tstzrangeType)
/**
 * The tstzmultirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const tstzmultirange = /* @__PURE__ */ multirangeConstructor(tstzmultirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseTstzmultirange = /* @__PURE__ */ multirangeParser(tstzmultirangeType)
