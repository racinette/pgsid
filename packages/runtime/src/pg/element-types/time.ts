import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTime } from '../../evaluator/checkruntime/values.js'
import { wrapTime } from '../../time-codec.js'
import { parseTime, Time } from '../../time.js'

/** The element type of time, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timeType: OrderedElementType<Time> = /* @__PURE__ */ orderedElementType<Time>({
  type: 'time',
  identity: 'pg_catalog."time"',
  family: 21,
  is: (value) => value instanceof Time,
  parse: (text) => parseTime(text),
  wrap: (value) => arrayElementFromTime(wrapTime(value)),
})
