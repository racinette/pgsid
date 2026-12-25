import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTime, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { timeBg2r } from '../../evaluator/pg_catalog/time_constructors.js'
import { unwrapTime, wrapTime } from '../../time-codec.js'
import { parseTime, Time } from '../../time.js'
import { result } from '../results.js'

/** The element type of time, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timeType: OrderedElementType<Time> = /* @__PURE__ */ orderedElementType<Time>({
  type: 'time',
  identity: 'pg_catalog."time"',
  family: 21,
  is: (value) => value instanceof Time,
  parse: (text) => parseTime(text),
  wrap: (value) => arrayElementFromTime(wrapTime(value)),
})

/** What a type modifier makes of a time, as the server reads a parameter of a type that has one. */
export const timeModifier: Modifier<Time> = (value, typeMod) =>
  result(timeBg2r(wrapTime(value), makeInt4Value(typeMod)), unwrapTime)
