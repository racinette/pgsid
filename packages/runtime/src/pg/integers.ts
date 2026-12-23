import { makeTextValue } from '../evaluator/checkruntime/values.js'
import { scalarIntegerFromText } from '../evaluator/pg_catalog/scalar_input.js'
import { evaluated, expect, numberText } from './refusal.js'
import { Typed, typedResult, typedToken, type TypedResult } from './typed.js'
import type { Int2, Int4, Int8 } from './typed.js'
export type { Int2, Int4, Int8 } from './typed.js'

class Int2Value<V extends Int2 | null> extends Typed<'int2', V> {
  constructor(value: V) {
    super(typedToken(), 'int2', value)
  }
}
class Int4Value<V extends Int4 | null> extends Typed<'int4', V> {
  constructor(value: V) {
    super(typedToken(), 'int4', value)
  }
}
class Int8Value<V extends Int8 | null> extends Typed<'int8', V> {
  constructor(value: V) {
    super(typedToken(), 'int8', value)
  }
}

const integer = <V>(value: number, bits: number, name: string) => {
  expect(value, 'number', name)
  return evaluated(
    scalarIntegerFromText(makeTextValue(numberText(value)), bits),
    (read: bigint) => Number(read) as V,
  )
}

/** int2: an integer in -32768..32767; another number is refused as int2 input refuses its text. */
export const int2 = (value: number): TypedResult<'int2', Int2> =>
  typedResult(integer<Int2>(value, 16, 'int2'), (held) => new Int2Value(held))
/** The NULL of int2. */
export const nullInt2: Typed<'int2', null> = /* @__PURE__ */ new Int2Value(null)

/** int4: an integer in -2147483648..2147483647. */
export const int4 = (value: number): TypedResult<'int4', Int4> =>
  typedResult(integer<Int4>(value, 32, 'int4'), (held) => new Int4Value(held))
/** The NULL of int4. */
export const nullInt4: Typed<'int4', null> = /* @__PURE__ */ new Int4Value(null)

/** int8: a bigint in -2^63..2^63-1. */
export const int8 = (value: bigint): TypedResult<'int8', Int8> => {
  expect(value, 'bigint', 'int8')
  return typedResult(
    evaluated(
      scalarIntegerFromText(makeTextValue(value.toString()), 64),
      (read: bigint) => read as Int8,
    ),
    (held) => new Int8Value(held),
  )
}
/** The NULL of int8. */
export const nullInt8: Typed<'int8', null> = /* @__PURE__ */ new Int8Value(null)
