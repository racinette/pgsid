import type { Int4, Int8 } from './typed.js'
import {
  int4multirangeType,
  int4rangeType,
  int8multirangeType,
  int8rangeType,
} from './element-types/integer-ranges.js'
import {
  emptyRange,
  multirangeConstructor,
  multirangeParser,
  rangeConstructor,
  rangeParser,
  type Multirange,
  type Range,
} from './range.js'

/** An int4range. */
export type Int4Range = Range<Int4, 'int4range'>
/** An int4multirange. */
export type Int4Multirange = Multirange<Int4, 'int4range'>

/**
 * The int4range of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. It is held with its lower bound inclusive and its upper one
 * exclusive, and refused where that is past the last integer (22003). A lower bound above the upper one is
 * refused (22000).
 */
export const int4range = /* @__PURE__ */ rangeConstructor(int4rangeType)
/** The empty int4range. */
export const int4rangeEmpty: Int4Range = /* @__PURE__ */ emptyRange(int4rangeType)
/** Reads PostgreSQL's range syntax, such as `[1,5)` or `empty`. */
export const parseInt4range = /* @__PURE__ */ rangeParser(int4rangeType)
/**
 * The int4multirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const int4multirange = /* @__PURE__ */ multirangeConstructor(int4multirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseInt4multirange = /* @__PURE__ */ multirangeParser(int4multirangeType)

/** An int8range. */
export type Int8Range = Range<Int8, 'int8range'>
/** An int8multirange. */
export type Int8Multirange = Multirange<Int8, 'int8range'>

/**
 * The int8range of two bounds, of which null is unbounded: `[)`, a lower one inclusive and an upper one
 * exclusive, unless other `bounds` are given. It is held with its lower bound inclusive and its upper one
 * exclusive, and refused where that is past the last bigint (22003). A lower bound above the upper one is
 * refused (22000).
 */
export const int8range = /* @__PURE__ */ rangeConstructor(int8rangeType)
/** The empty int8range. */
export const int8rangeEmpty: Int8Range = /* @__PURE__ */ emptyRange(int8rangeType)
/** Reads PostgreSQL's range syntax, such as `[1,5)` or `empty`. */
export const parseInt8range = /* @__PURE__ */ rangeParser(int8rangeType)
/**
 * The int8multirange of its ranges, sorted, without the empty ones, and joined where two overlap or touch.
 */
export const int8multirange = /* @__PURE__ */ multirangeConstructor(int8multirangeType)
/**
 * Reads PostgreSQL's multirange syntax, such as `{[…),[…)}`, whose ranges are read as their own text is.
 */
export const parseInt8multirange = /* @__PURE__ */ multirangeParser(int8multirangeType)
