import type { Result, SqlError } from '../../queryable.js'
import type { Settings } from '../../settings.js'
import { UnansweredError } from '../../unanswered.js'
import { result } from '../results.js'

// The element of a text the evaluator read, or its refusal. A text it leaves undecided throws, naming the
// settings its reading turns on that are absent.
export function readElement<T, V>(
  type: string,
  read: { readonly kind: string; readonly value?: unknown },
  of: (payload: T) => V,
  settings: Settings = {},
  turnsOn: readonly (keyof Settings)[] = [],
): Result<V, SqlError> {
  if (read.kind === 'Value' || read.kind === 'Error') return result(read, of)
  throw new UnansweredError(type, 'How the server reads the text of an element is not known.', {
    settings: turnsOn.filter((name) => settings[name] === undefined),
  })
}
