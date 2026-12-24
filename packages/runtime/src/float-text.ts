import type { Float4Value, Float8Value, TextValue } from './evaluator/checkruntime/values.js'
import { float4OutputContext, float8OutputContext } from './evaluator/pg_catalog/float_output.js'
import type { Float4 } from './pg/typed.js'
import { wrapFloat4, wrapFloat8 } from './wraps.js'

// The text PostgreSQL prints of a float: its shortest, whose exponent it writes where the number is
// large or small. It is apart from the codecs, which send another text of the same number, because it
// loads part of the evaluator.

const written = (value: number, text: TextValue): string => {
  if (Number.isNaN(value)) return 'NaN'
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a float')
  return text.value
}
const print4 = (value: Float4Value): TextValue => float4OutputContext(value, 1, true)
const print8 = (value: Float8Value): TextValue => float8OutputContext(value, 1, true)

export function printFloat4(value: unknown): string {
  return written(value as number, print4(wrapFloat4(value as Float4)))
}
export function printFloat8(value: unknown): string {
  return written(value as number, print8(wrapFloat8(value as number)))
}
