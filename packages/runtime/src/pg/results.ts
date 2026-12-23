import { SqlError, type Result } from '../queryable.js'
import { evaluated } from './refusal.js'

// The result of a value the evaluator read, or refused with the server's error.
export function result<T, V>(
  read: { readonly kind: string; readonly value?: unknown },
  of: (payload: T) => V,
): Result<V, SqlError> {
  const value = evaluated(read, of)
  return 'error' in value ? { ok: false, error: value.error } : { ok: true, value: value.value }
}

export const must = <V>(made: Result<V, SqlError>): V => {
  if (!made.ok) throw made.error
  return made.value
}

// A constructor that can refuse: its call returns a result, and its must form throws the error.
export type Constructor<Input extends unknown[], V> = ((...input: Input) => Result<V, SqlError>) & {
  /** As the call, throwing the error of a refused value. */
  must(...input: Input): V
}

export const constructor = <Input extends unknown[], V>(
  make: (...input: Input) => Result<V, SqlError>,
): Constructor<Input, V> =>
  Object.freeze(
    Object.assign((...input: Input) => make(...input), {
      must: (...input: Input): V => must(make(...input)),
    }),
  )

// The refusal of a part no 32-bit integer is, which has no counterpart on the server, whose
// functions take integers. A part of another type is a fault of the caller's types.
export function partRefusal(
  parts: Readonly<Record<string, number>>,
): { readonly ok: false; readonly error: SqlError } | undefined {
  for (const [name, value] of Object.entries(parts)) {
    if (typeof value !== 'number') throw new TypeError('The ' + name + ' is a number')
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
      return {
        ok: false,
        error: new SqlError('22023', 'the ' + name + ' is not a 32-bit integer: ' + value),
      }
  }
  return undefined
}
