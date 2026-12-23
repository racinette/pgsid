import { float4Number, makeTextValue } from '../evaluator/checkruntime/values.js'
import { float4FromText } from '../evaluator/pg_catalog/float_input.js'
import { evaluated, expect } from './refusal.js'
import { Typed, typedResult, typedToken, type TypedResult } from './typed.js'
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
export const float4 = (value: number): TypedResult<'float4', Float4> => {
  expect(value, 'number', 'float4')
  return typedResult(
    // A single already, NaN, an infinity and a signed zero included, is its own reading.
    Number.isNaN(value) || Math.fround(value) === value
      ? { value: value as Float4 }
      : evaluated(
          float4FromText(makeTextValue(String(value))),
          (bits: number) => float4Number(bits) as Float4,
        ),
    (held) => new Float4Value(held),
  )
}
/** The NULL of float4. */
export const nullFloat4: Typed<'float4', null> = /* @__PURE__ */ new Float4Value(null)

/** float8: every number is one. */
export const float8 = (value: number): Typed<'float8', number> => new Float8Value(value)
/** The NULL of float8. */
export const nullFloat8: Typed<'float8', null> = /* @__PURE__ */ new Float8Value(null)
