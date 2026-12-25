import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'

/** What the constructor of a domain in a generated module gives, with the settings where it takes them. */
export const domainMade = (
  module: object,
  name: string,
  value: unknown,
  settings: Settings,
): Result<unknown, SqlError> => {
  const make = Reflect.get(module, name) as (...args: unknown[]) => unknown
  return (make.length === 1 ? make(value) : make(settings, value)) as Result<unknown, SqlError>
}
