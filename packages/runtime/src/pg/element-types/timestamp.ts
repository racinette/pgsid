import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimestamp } from '../../evaluator/checkruntime/values.js'
import { wrapTimestamp } from '../../timestamp-codec.js'
import { parseTimestamp, Timestamp } from '../../timestamp.js'

/** The element type of timestamp, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timestampType: OrderedElementType<Timestamp> =
  /* @__PURE__ */ orderedElementType<Timestamp>({
    type: 'timestamp',
    identity: 'pg_catalog."timestamp"',
    family: 4,
    session: true,
    is: (value) => value instanceof Timestamp,
    parse: (text) => parseTimestamp(text),
    wrap: (value) => arrayElementFromTimestamp(wrapTimestamp(value)),
  })
