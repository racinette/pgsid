import { orderedElementType, type Modifier, type OrderedElementType } from '../../element-type.js'
import {
  arrayElementFromBit,
  makeBoolValue,
  makeInt4Value,
} from '../../evaluator/checkruntime/values.js'
import { bitEqck, varbit7ap7 } from '../../evaluator/pg_catalog/bit_cast.js'
import { unwrapBit, unwrapVarbit, wrapBit, wrapVarbit } from '../../bits-codec.js'
import { Bit, bit, Varbit, varbit } from '../../bits.js'
import { result } from '../results.js'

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

/** What a type modifier makes of a bit string, as the server reads a parameter of a type that has one. */
export const bitModifier: Modifier<Bit> = (value, typeMod) =>
  result(bitEqck(wrapBit(value), makeInt4Value(typeMod), makeBoolValue(false)), unwrapBit)
/** The same of a varbit. */
export const varbitModifier: Modifier<Varbit> = (value, typeMod) =>
  result(varbit7ap7(wrapVarbit(value), makeInt4Value(typeMod), makeBoolValue(false)), unwrapVarbit)
