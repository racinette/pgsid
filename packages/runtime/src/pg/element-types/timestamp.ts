import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimestamp, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { timestampAkly } from '../../evaluator/pg_catalog/temporal_precision.js'
import { unwrapTimestamp, wrapTimestamp } from '../../timestamp-codec.js'
import { parseTimestamp, Timestamp } from '../../timestamp.js'
import { result } from '../results.js'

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

/** What a type modifier makes of a timestamp, as the server reads a parameter of a type that has one. */
export const timestampModifier: Modifier<Timestamp> = (value, typeMod) =>
  result(timestampAkly(wrapTimestamp(value), makeInt4Value(typeMod)), unwrapTimestamp)
