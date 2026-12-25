import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimestamptz, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { timestamptzUwsx } from '../../evaluator/pg_catalog/temporal_precision.js'
import { unwrapTimestamptz, wrapTimestamptz } from '../../timestamptz-codec.js'
import { parseTimestamptz } from '../../timestamptz-constructors.js'
import { Timestamptz } from '../../timestamptz.js'
import { result } from '../results.js'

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

/** What a type modifier makes of a timestamptz, as the server reads a parameter of a type that has one. */
export const timestamptzModifier: Modifier<Timestamptz> = (value, typeMod) =>
  result(timestamptzUwsx(wrapTimestamptz(value), makeInt4Value(typeMod)), unwrapTimestamptz)
