import { float4Number, makeTextValue } from '../evaluator/checkruntime/values.js'
import { float4FromText } from '../evaluator/pg_catalog/float_input.js'
import { evaluated, expect } from './refusal.js'
import {
  Typed,
  checkedType,
  taggingType,
  typedToken,
  type CheckedType,
  type TaggingType,
} from './typed.js'
import type { Float4 } from './typed.js'
export type { Float4, Float8 } from './typed.js'

class Float4Value<V extends Float4 | null> extends Typed<'float4', V> {
  constructor(value: V) {
    super(typedToken(), 'float4', value)
  }
}
class Float8Value<V extends number | null> extends Typed<'float8', V> {
  constructor(value: V) {
    super(typedToken(), 'float8', value)
  }
}

/**
 * float4: the number float4 input reads from its shortest text, rounded to the nearest single,
 * which the typed value holds. A finite number that rounds to an infinity, and one other than
 * zero that rounds to zero, are out of range.
 */
export const float4: CheckedType<'float4', Float4, number> = checkedType(
  (value: Float4 | null) => new Float4Value(value),
  (value: number) => {
    expect(value, 'number', 'float4')
    // A single already, NaN, an infinity and a signed zero included, is its own reading.
    if (Number.isNaN(value) || Math.fround(value) === value) return { value: value as Float4 }
    return evaluated(
      float4FromText(makeTextValue(String(value))),
      (bits: number) => float4Number(bits) as Float4,
    )
  },
)

/** float8: every number is one. */
export const float8: TaggingType<'float8', number, number> = taggingType(
  (value: number | null) => new Float8Value(value),
)
