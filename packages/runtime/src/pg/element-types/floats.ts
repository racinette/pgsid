import type { OrderedElementType } from '../../element-type.js'
import {
  arrayElementFromFloat4,
  arrayElementFromFloat8,
  makeTextValue,
} from '../../evaluator/checkruntime/values.js'
import { btfloat4cmpYfof, btfloat8cmpAdn1 } from '../../evaluator/pg_catalog/float_core.js'
import { float4FromText, float8FromText } from '../../evaluator/pg_catalog/float_input.js'
import { printFloat4, printFloat8 } from '../../float-text.js'
import { unwrapFloat4, unwrapFloat8, wrapFloat4, wrapFloat8 } from '../../wraps.js'
import { float4 } from '../floats.js'
import { plainResult, type Float4 } from '../typed.js'
import { readElement } from './reading.js'

const answered = (value: { readonly kind: string; readonly value?: unknown }): number => {
  if (value.kind !== 'Value') throw new Error('The evaluator left a float comparison undecided')
  return value.value as number
}

const compareFloat4 = (left: Float4, right: Float4): number =>
  answered(btfloat4cmpYfof(wrapFloat4(left), wrapFloat4(right)))

/** The element type of float4. */
export const float4Type: OrderedElementType<Float4, number> = {
  type: 'float4',
  identity: 'pg_catalog.float4',
  family: 19,
  delimiter: ',',
  session: false,
  check: (value) => plainResult(float4(value)),
  parse: (text) => {
    const read = float4FromText(makeTextValue(text))
    return read.kind === 'UnspecifiedNan'
      ? { ok: true, value: NaN as Float4 }
      : readElement('float4', read, unwrapFloat4)
  },
  print: (value) => printFloat4(value),
  wrap: (value) => arrayElementFromFloat4(wrapFloat4(value)),
  equals: (left, right) => compareFloat4(left, right) === 0,
  // The two zeros are equal.
  key: (value) => printFloat4(value === 0 ? 0 : value),
  compare: compareFloat4,
}

const compareFloat8 = (left: number, right: number): number =>
  answered(btfloat8cmpAdn1(wrapFloat8(left), wrapFloat8(right)))

/** The element type of float8. */
export const float8Type: OrderedElementType<number> = {
  type: 'float8',
  identity: 'pg_catalog.float8',
  family: 20,
  delimiter: ',',
  session: false,
  check: (value) => {
    if (typeof value !== 'number') throw new TypeError('A float8 is a number')
    return { ok: true, value }
  },
  parse: (text) => {
    const read = float8FromText(makeTextValue(text))
    return read.kind === 'UnspecifiedNan'
      ? { ok: true, value: NaN }
      : readElement('float8', read, unwrapFloat8)
  },
  print: (value) => printFloat8(value),
  wrap: (value) => arrayElementFromFloat8(wrapFloat8(value)),
  equals: (left, right) => compareFloat8(left, right) === 0,
  // The two zeros are equal.
  key: (value) => printFloat8(value === 0 ? 0 : value),
  compare: compareFloat8,
}
