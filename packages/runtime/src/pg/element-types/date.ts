import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromDate } from '../../evaluator/checkruntime/values.js'
import { wrapDate } from '../../date-codec.js'
import { Date, parseDate } from '../../date.js'

/** The element type of date, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const dateType: OrderedElementType<Date> = /* @__PURE__ */ orderedElementType<Date>({
  type: 'date',
  identity: 'pg_catalog.date',
  family: 7,
  session: true,
  is: (value) => value instanceof Date,
  parse: (text) => parseDate(text),
  wrap: (value) => arrayElementFromDate(wrapDate(value)),
})
