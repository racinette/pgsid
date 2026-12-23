import type { Result } from '../queryable.js'

/**
 * The value of a result, for an input known to be one its constructor takes: throws the error of
 * any other, whatever its type.
 */
export const must = <V, E>(result: Result<V, E>): V => {
  if (!result.ok) throw result.error
  return result.value
}
