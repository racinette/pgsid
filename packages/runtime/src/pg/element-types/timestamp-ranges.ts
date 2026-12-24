import type { MultirangeType, RangeType } from '../../element-type.js'
import type { Timestamp } from '../../timestamp.js'
import { multirangeType, rangeType } from '../range.js'
import { timestampType } from './timestamp.js'

/** The type of tsrange. */
export const tsrangeType: RangeType<Timestamp, 'tsrange'> = /* @__PURE__ */ rangeType<
  Timestamp,
  'tsrange'
>({
  type: 'tsrange',
  identity: 'pg_catalog.tsrange',
  bound: () => timestampType,
})
/** The type of tsmultirange. */
export const tsmultirangeType: MultirangeType<Timestamp, 'tsrange'> =
  /* @__PURE__ */ multirangeType({
    type: 'tsmultirange',
    identity: 'pg_catalog.tsmultirange',
    range: tsrangeType,
  })
