import * as checkruntime from './evaluator/checkruntime/values.js'
import { ConversionError, SqlError, type ExpressionError, type Result } from './queryable.js'
import { UnansweredError } from './unanswered.js'

// A parameter as the bytes of the text a query sends for it, which a driver writes as UTF-8, or why
// no driver sends its value, which fails as a query sending it would.
export function expressionInput(
  text: string | null | { readonly refused: string },
): Result<checkruntime.ByteaValue, ExpressionError> {
  if (text === null) return { ok: true, value: checkruntime.byteaNull() }
  if (typeof text !== 'string') return { ok: false, error: new ConversionError(text.refused) }
  return { ok: true, value: { kind: 'Value', value: new TextEncoder().encode(text) } }
}
// The text of the value of the expression named.
export function expressionText(
  name: string,
  value: checkruntime.TextValue,
  requirement?: () => number,
  absent?: () => readonly string[],
): Result<string | null, ExpressionError> {
  return expressionPayload(name, value, requirement, absent)
}
// The payload of the value of the expression named. A value the evaluator does not answer is
// thrown, saying why and naming the settings it waits on: those the evaluation tells through the
// requirement code given, or where it tells none, the absent ones among those it reads.
export function expressionPayload<P>(
  name: string,
  value:
    | { readonly kind: 'Unknown' | 'Unimplemented' | 'Null' | 'NonNull' }
    | { readonly kind: 'Value'; readonly value: P }
    | { readonly kind: 'Error'; readonly value: checkruntime.SqlError },
  requirement?: () => number,
  absent?: () => readonly string[],
): Result<P | null, ExpressionError> {
  switch (value.kind) {
    case 'Value':
      return { ok: true, value: value.value }
    case 'Null':
      return { ok: true, value: null }
    case 'Error':
      return {
        ok: false,
        error: new SqlError(
          value.value.state.toString(36).toUpperCase().padStart(5, '0'),
          checkruntime.sqlErrorMessage(value.value).message,
        ),
      }
    case 'Unimplemented':
      throw new UnansweredError(
        name,
        'The evaluator does not implement the behaviour the value needs.',
      )
  }
  const reason = requirement === undefined ? -1 : requirement()
  const description = checkruntime.checkRequirementMessage(reason)
  const waits = checkruntime
    .checkRequirementWaits(reason)
    .flatMap((wait) => (wait.kind === 'Value' ? [wait.value] : []))
  throw new UnansweredError(
    name,
    description.kind === 'Value'
      ? description.value.trimEnd()
      : 'The value depends on the database or the session.',
    { settings: waits.length ? waits : (absent?.() ?? []) },
  )
}
// The value read from the text the server would send, by the value's codec, as a query reads a
// column, or made of its payload: a text the codec cannot read, or a NULL the value's type cannot
// hold, fails as reading the server's value into that type would.
export function expressionValue<T, P = string>(
  payload: P | null,
  decode: (payload: P | null) => unknown,
  nullness: 'value' | 'nullable' | 'null',
): Result<T, ExpressionError> {
  let value: unknown
  try {
    value = decode(payload)
  } catch (error) {
    return {
      ok: false,
      error: new ConversionError(error instanceof Error ? error.message : String(error), error),
    }
  }
  if (value === null && nullness === 'value')
    return {
      ok: false,
      error: new ConversionError('The value is NULL, which its type cannot hold'),
    }
  if (value !== null && nullness === 'null')
    return {
      ok: false,
      error: new ConversionError('The value is not NULL, which its type cannot hold'),
    }
  return { ok: true, value: value as T }
}
export function expectOk<T>(result: Result<T, ExpressionError>): T {
  if (!result.ok) throw result.error
  return result.value
}
