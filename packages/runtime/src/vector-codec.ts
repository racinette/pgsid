import {
  arrayNull,
  type ArrayElement,
  type ArrayPayload,
  type ArrayValue,
} from './evaluator/checkruntime/values.js'
import { catalogVectorFromElements } from './evaluator/pg_catalog/catalog_vectors.js'
import { encodeInvalid, plainValue } from './codecs.js'
import type { Int2, Oid } from './pg/typed.js'
import { int2vectorOfPayload, oidvectorOfPayload } from './vector-text.js'
import { Int2vector, int2vectorOf, Oidvector, oidvectorOf } from './vectors.js'

// The vectors are read from the server's text, which has one space between each two numbers, and sent as
// theirs.

const numbers = (value: string): number[] => (value === '' ? [] : value.split(' ').map(Number))
export function decodeInt2vector(value: string | null): Int2vector | null {
  return value === null ? null : int2vectorOf(numbers(value) as Int2[])
}
export function decodeOidvector(value: string | null): Oidvector | null {
  return value === null ? null : oidvectorOf(numbers(value) as Oid[])
}
export function encodeInt2vector(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isInt2vector(value) ? value.toString() : encodeInvalid(name, 'int2vector')
}
export function encodeOidvector(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  return isOidvector(value) ? value.toString() : encodeInvalid(name, 'oidvector')
}
export const isInt2vector = (value: unknown): value is Int2vector => value instanceof Int2vector
export const isOidvector = (value: unknown): value is Oidvector => value instanceof Oidvector
// The array the evaluator holds a vector as, made of it once.
const arrays = /* @__PURE__ */ new WeakMap<Int2vector | Oidvector, ArrayValue>()
export const wrapVector = (value: Int2vector | Oidvector): ArrayValue => {
  let array = arrays.get(value)
  if (array === undefined) {
    const isOid = value instanceof Oidvector
    array = catalogVectorFromElements(
      value
        .toList()
        .map((item): ArrayElement =>
          isOid ? { kind: 'Oid', value: BigInt(item) } : { kind: 'Int2', value: item },
        ),
      isOid,
    )
    arrays.set(value, array)
  }
  return array
}
export function unwrapInt2vector(payload: ArrayPayload): Int2vector {
  return int2vectorOfPayload(payload)
}
export function unwrapOidvector(payload: ArrayPayload): Oidvector {
  return oidvectorOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedInt2vector(value: unknown, name: string): ArrayValue {
  value = plainValue(value)
  if (value === null || value === undefined) return arrayNull()
  return isInt2vector(value) ? wrapVector(value) : encodeInvalid(name, 'int2vector')
}
export function receivedOidvector(value: unknown, name: string): ArrayValue {
  value = plainValue(value)
  if (value === null || value === undefined) return arrayNull()
  return isOidvector(value) ? wrapVector(value) : encodeInvalid(name, 'oidvector')
}
