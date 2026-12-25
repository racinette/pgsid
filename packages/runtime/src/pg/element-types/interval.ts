import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromInterval, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { intervalDrcl } from '../../evaluator/pg_catalog/interval_math.js'
import { unwrapInterval, wrapInterval } from '../../interval-codec.js'
import { Interval, parseInterval } from '../../interval.js'
import { result } from '../results.js'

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

/** What a type modifier makes of an interval, as the server reads a parameter of a type that has one. */
export const intervalModifier: Modifier<Interval> = (value, typeMod) =>
  result(intervalDrcl(wrapInterval(value), makeInt4Value(typeMod)), unwrapInterval)
