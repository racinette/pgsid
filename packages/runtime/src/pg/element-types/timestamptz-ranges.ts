import type { MultirangeType, RangeType } from '../../element-type.js'
import type { Timestamptz } from '../../timestamptz.js'
import { multirangeType, rangeType } from '../range.js'
import { timestamptzType } from './timestamptz.js'

/** The type of tstzrange. */
export const tstzrangeType: RangeType<Timestamptz, 'tstzrange'> = /* @__PURE__ */ rangeType<
  Timestamptz,
  'tstzrange'
>({
  type: 'tstzrange',
  identity: 'pg_catalog.tstzrange',
  bound: () => timestamptzType,
})
/** The type of tstzmultirange. */
export const tstzmultirangeType: MultirangeType<Timestamptz, 'tstzrange'> =
  /* @__PURE__ */ multirangeType({
    type: 'tstzmultirange',
    identity: 'pg_catalog.tstzmultirange',
    range: tstzrangeType,
  })
