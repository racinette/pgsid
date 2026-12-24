import type { MultirangeType, RangeType } from '../../element-type.js'
import { unwrapInt4, unwrapInt8 } from '../../wraps.js'
import type { Int4, Int8 } from '../typed.js'
import { multirangeType, nextBound, rangeType } from '../range.js'
import { int4Type, int8Type } from './integers.js'

/** The type of int4range. */
export const int4rangeType: RangeType<Int4, 'int4range', number> = /* @__PURE__ */ rangeType<
  Int4,
  'int4range',
  number
>({
  type: 'int4range',
  identity: 'pg_catalog.int4range',
  bound: () => int4Type,
  next: (value) => nextBound(int4Type.wrap(value), unwrapInt4),
})
/** The type of int4multirange. */
export const int4multirangeType: MultirangeType<Int4, 'int4range', number> =
  /* @__PURE__ */ multirangeType({
    type: 'int4multirange',
    identity: 'pg_catalog.int4multirange',
    range: int4rangeType,
  })

/** The type of int8range. */
export const int8rangeType: RangeType<Int8, 'int8range', bigint> = /* @__PURE__ */ rangeType<
  Int8,
  'int8range',
  bigint
>({
  type: 'int8range',
  identity: 'pg_catalog.int8range',
  bound: () => int8Type,
  next: (value) => nextBound(int8Type.wrap(value), unwrapInt8),
})
/** The type of int8multirange. */
export const int8multirangeType: MultirangeType<Int8, 'int8range', bigint> =
  /* @__PURE__ */ multirangeType({
    type: 'int8multirange',
    identity: 'pg_catalog.int8multirange',
    range: int8rangeType,
  })
