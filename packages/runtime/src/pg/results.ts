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
