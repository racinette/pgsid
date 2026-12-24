import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromBit } from '../../evaluator/checkruntime/values.js'
import { wrapBit, wrapVarbit } from '../../bits-codec.js'
import { Bit, bit, Varbit, varbit } from '../../bits.js'

/** The element type of bit. */
export const bitType: OrderedElementType<Bit> = /* @__PURE__ */ orderedElementType<Bit>({
  type: 'bit',
  identity: 'pg_catalog."bit"',
  family: 14,
  is: (value) => value instanceof Bit,
  parse: (text) => bit(text),
  wrap: (value) => arrayElementFromBit(wrapBit(value)),
})

/** The element type of varbit. */
export const varbitType: OrderedElementType<Varbit> = /* @__PURE__ */ orderedElementType<Varbit>({
  type: 'varbit',
  identity: 'pg_catalog.varbit',
  family: 14,
  is: (value) => value instanceof Varbit,
  parse: (text) => varbit(text),
  wrap: (value) => arrayElementFromBit(wrapVarbit(value)),
})
