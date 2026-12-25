import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromTimetz, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { timetz7slr } from '../../evaluator/pg_catalog/time_constructors.js'
import { unwrapTimetz, wrapTimetz } from '../../timetz-codec.js'
import { parseTimetz, Timetz } from '../../timetz.js'
import { result } from '../results.js'

/** The element type of timetz, of whose text `pg.parseArray` reads ISO 8601 alone. */
export const timetzType: OrderedElementType<Timetz> = /* @__PURE__ */ orderedElementType<Timetz>({
  type: 'timetz',
  identity: 'pg_catalog.timetz',
  family: 22,
  is: (value) => value instanceof Timetz,
  parse: (text) => parseTimetz(text),
  wrap: (value) => arrayElementFromTimetz(wrapTimetz(value)),
})

/** What a type modifier makes of a timetz, as the server reads a parameter of a type that has one. */
export const timetzModifier: Modifier<Timetz> = (value, typeMod) =>
  result(timetz7slr(wrapTimetz(value), makeInt4Value(typeMod)), unwrapTimetz)
