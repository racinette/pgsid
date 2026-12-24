import type { MultirangeType, RangeType } from '../../element-type.js'
import type { Numeric } from '../../numeric.js'
import { multirangeType, rangeType } from '../range.js'
import { numericType } from './numeric.js'

/** The type of numrange. */
export const numrangeType: RangeType<Numeric, 'numrange'> = /* @__PURE__ */ rangeType<
  Numeric,
  'numrange'
>({
  type: 'numrange',
  identity: 'pg_catalog.numrange',
  bound: () => numericType,
})
/** The type of nummultirange. */
export const nummultirangeType: MultirangeType<Numeric, 'numrange'> =
  /* @__PURE__ */ multirangeType({
    type: 'nummultirange',
    identity: 'pg_catalog.nummultirange',
    range: numrangeType,
  })
