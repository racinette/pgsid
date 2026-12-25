import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromNumeric, makeInt4Value } from '../../evaluator/checkruntime/values.js'
import { numeric879l } from '../../evaluator/pg_catalog/numeric_typmod.js'
import { unwrapNumeric, wrapNumeric } from '../../numeric-codec.js'
import { Numeric, numeric } from '../../numeric.js'
import { result } from '../results.js'

/** The element type of numeric. */
export const numericType: OrderedElementType<Numeric> = /* @__PURE__ */ orderedElementType<Numeric>(
  {
    type: 'numeric',
    identity: 'pg_catalog."numeric"',
    family: 10,
    is: (value) => value instanceof Numeric,
    parse: (text) => numeric(text),
    wrap: (value) => arrayElementFromNumeric(wrapNumeric(value)),
  },
)

/** What a type modifier makes of a numeric, as the server reads a parameter of a type that has one. */
export const numericModifier: Modifier<Numeric> = (value, typeMod) =>
  result(numeric879l(wrapNumeric(value), makeInt4Value(typeMod)), unwrapNumeric)
