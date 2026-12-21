import { makeTextValue } from '../evaluator/checkruntime/values.js'
import { scalarIntegerFromText } from '../evaluator/pg_catalog/scalar_input.js'
import { evaluated, expect, numberText } from './refusal.js'
import { Typed, checkedType, typedToken, type CheckedType } from './typed.js'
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

const integer =
  <V>(bits: number, name: string) =>
  (value: number) => {
    expect(value, 'number', name)
    return evaluated(
      scalarIntegerFromText(makeTextValue(numberText(value)), bits),
      (read: bigint) => Number(read) as V,
    )
  }

/** int2: an integer in -32768..32767; another number is refused as int2 input refuses its text. */
export const int2: CheckedType<'int2', Int2, number> = checkedType(
  (value: Int2 | null) => new Int2Value(value),
  integer<Int2>(16, 'int2'),
)
/** int4: an integer in -2147483648..2147483647. */
export const int4: CheckedType<'int4', Int4, number> = checkedType(
  (value: Int4 | null) => new Int4Value(value),
  integer<Int4>(32, 'int4'),
)
/** int8: a bigint in -2^63..2^63-1. */
export const int8: CheckedType<'int8', Int8, bigint> = checkedType(
  (value: Int8 | null) => new Int8Value(value),
  (value: bigint) => {
    expect(value, 'bigint', 'int8')
    return evaluated(
      scalarIntegerFromText(makeTextValue(value.toString()), 64),
      (read: bigint) => read as Int8,
    )
  },
)
