import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimestamptz } from '../../evaluator/checkruntime/values.js'
import { wrapTimestamptz } from '../../timestamptz-codec.js'
import { parseTimestamptz } from '../../timestamptz-constructors.js'
import { Timestamptz } from '../../timestamptz.js'

/** The element type of timestamptz, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timestamptzType: OrderedElementType<Timestamptz> =
  /* @__PURE__ */ orderedElementType<Timestamptz>({
    type: 'timestamptz',
    identity: 'pg_catalog.timestamptz',
    family: 5,
    session: true,
    is: (value) => value instanceof Timestamptz,
    parse: (text) => parseTimestamptz(text),
    wrap: (value) => arrayElementFromTimestamptz(wrapTimestamptz(value)),
  })
