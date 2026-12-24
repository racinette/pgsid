import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimetz } from '../../evaluator/checkruntime/values.js'
import { wrapTimetz } from '../../timetz-codec.js'
import { parseTimetz, Timetz } from '../../timetz.js'

/** The element type of timetz, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timetzType: OrderedElementType<Timetz> = /* @__PURE__ */ orderedElementType<Timetz>({
  type: 'timetz',
  identity: 'pg_catalog.timetz',
  family: 22,
  is: (value) => value instanceof Timetz,
  parse: (text) => parseTimetz(text),
  wrap: (value) => arrayElementFromTimetz(wrapTimetz(value)),
})
