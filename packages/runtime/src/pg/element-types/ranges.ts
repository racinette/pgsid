import { dateType } from './date.js'
import { int4Type, int8Type } from './integers.js'
import { numericType } from './numeric.js'
import { multirangeType, rangeType } from './project.js'
import { timestampType } from './timestamp.js'
import { timestamptzType } from './timestamptz.js'

/** The element type of int4range. */
export const int4rangeType = /* @__PURE__ */ rangeType('int4range', () => int4Type)
/** The element type of int4multirange. */
export const int4multirangeType = /* @__PURE__ */ multirangeType('int4multirange', () => int4Type)

/** The element type of int8range. */
export const int8rangeType = /* @__PURE__ */ rangeType('int8range', () => int8Type)
/** The element type of int8multirange. */
export const int8multirangeType = /* @__PURE__ */ multirangeType('int8multirange', () => int8Type)

/** The element type of numrange. */
export const numrangeType = /* @__PURE__ */ rangeType('numrange', () => numericType)
/** The element type of nummultirange. */
export const nummultirangeType = /* @__PURE__ */ multirangeType('nummultirange', () => numericType)

/** The element type of daterange. */
export const daterangeType = /* @__PURE__ */ rangeType('daterange', () => dateType)
/** The element type of datemultirange. */
export const datemultirangeType = /* @__PURE__ */ multirangeType('datemultirange', () => dateType)

/** The element type of tsrange. */
export const tsrangeType = /* @__PURE__ */ rangeType('tsrange', () => timestampType)
/** The element type of tsmultirange. */
export const tsmultirangeType = /* @__PURE__ */ multirangeType('tsmultirange', () => timestampType)

/** The element type of tstzrange. */
export const tstzrangeType = /* @__PURE__ */ rangeType('tstzrange', () => timestamptzType)
/** The element type of tstzmultirange. */
export const tstzmultirangeType = /* @__PURE__ */ multirangeType(
  'tstzmultirange',
  () => timestamptzType,
)
