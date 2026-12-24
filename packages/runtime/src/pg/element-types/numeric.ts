import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromNumeric } from '../../evaluator/checkruntime/values.js'
import { wrapNumeric } from '../../numeric-codec.js'
import { Numeric, numeric } from '../../numeric.js'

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
