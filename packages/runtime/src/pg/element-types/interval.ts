import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromInterval } from '../../evaluator/checkruntime/values.js'
import { wrapInterval } from '../../interval-codec.js'
import { Interval, parseInterval } from '../../interval.js'

/** The element type of interval, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const intervalType: OrderedElementType<Interval> =
  /* @__PURE__ */ orderedElementType<Interval>({
    type: 'interval',
    identity: 'pg_catalog."interval"',
    family: 23,
    session: true,
    is: (value) => value instanceof Interval,
    parse: (text) => parseInterval(text),
    wrap: (value) => arrayElementFromInterval(wrapInterval(value)),
  })
