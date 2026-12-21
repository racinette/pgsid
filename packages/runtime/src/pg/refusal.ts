import { SqlError } from '../queryable.js'
import {
  sqlErrorMessage,
  type SqlError as EvaluatorError,
} from '../evaluator/checkruntime/values.js'

// The SQL error the evaluator refused a value with, as the server reports it.
export const refusal = (error: EvaluatorError): SqlError =>
  new SqlError(
    error.state.toString(36).toUpperCase().padStart(5, '0'),
    sqlErrorMessage(error).message,
  )

// What a constructor read: the value, or the server's error refusing it. The evaluator decides
// every input a constructor gives it, so any other state is its fault.
export function evaluated<T, V>(
  read: { readonly kind: string; readonly value?: unknown },
  value: (payload: T) => V,
): { readonly value: V } | { readonly error: SqlError } {
  if (read.kind === 'Value') return { value: value(read.value as T) }
  if (read.kind === 'Error') return { error: refusal(read.value as EvaluatorError) }
  throw new Error('The evaluator left a constructor undecided: ' + read.kind)
}

// A number as the server reads its decimal text: an integral one by all its digits, any other by
// its text, which no integer input reads.
export const numberText = (value: number): string =>
  Number.isInteger(value) ? BigInt(value).toString() : String(value)

// A value of another type is a fault of the caller's types, not a value the server refuses.
export function expect(value: unknown, type: 'number' | 'bigint', name: string): void {
  if (typeof value !== type) throw new TypeError('A ' + name + ' is made from a ' + type)
}
