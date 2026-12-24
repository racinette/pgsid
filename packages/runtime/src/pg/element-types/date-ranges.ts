import type { MultirangeType, RangeType } from '../../element-type.js'
import { unwrapDate } from '../../date-codec.js'
import type { Date } from '../../date.js'
import { multirangeType, nextBound, rangeType } from '../range.js'
import { dateType } from './date.js'

/** The type of daterange. */
export const daterangeType: RangeType<Date, 'daterange'> = /* @__PURE__ */ rangeType<
  Date,
  'daterange'
>({
  type: 'daterange',
  identity: 'pg_catalog.daterange',
  bound: () => dateType,
  next: (value) => nextBound(dateType.wrap(value), unwrapDate),
})
/** The type of datemultirange. */
export const datemultirangeType: MultirangeType<Date, 'daterange'> = /* @__PURE__ */ multirangeType(
  {
    type: 'datemultirange',
    identity: 'pg_catalog.datemultirange',
    range: daterangeType,
  },
)
