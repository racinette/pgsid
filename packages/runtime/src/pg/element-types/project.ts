import type { ElementType, Modifier } from '../../element-type.js'
import { isExternal, type External } from '../../external.js'
import type { Result, SqlError } from '../../queryable.js'
import type { Settings } from '../../settings.js'
import { UnansweredError } from '../../unanswered.js'

// The element types of a type under a modifier, and of a type pgsid knows nothing of.

/** A type under a modifier, which each element is brought to, or refused by, as a parameter of it is. */
export const modifiedType = <Type extends ElementType<any, any>, T>(
  type: Type & ElementType<T, any>,
  modifier: Modifier<T>,
  typeMod: number,
): Type => {
  const modify = (value: T, settings: Settings) => modifier(value, typeMod, settings)
  const read =
    (reader: (value: any, settings: Settings) => Result<T, SqlError>) =>
    (value: unknown, settings: Settings): Result<T, SqlError> => {
      const element = reader(value, settings)
      return element.ok ? modify(element.value, settings) : element
    }
  return { ...type, modify, check: read(type.check), parse: read(type.parse) }
}

/**
 * The element type of a type pgsid knows nothing of, such as an extension's, by its name and by what
 * separates two elements in the text of an array of it. Its elements are values the server made: the text of
 * one is read by the server alone.
 */
export const externalType = <Name extends string>(
  name: Name,
  delimiter = ',',
): ElementType<External<Name>> => ({
  type: name,
  identity: name,
  family: 0,
  delimiter,
  session: false,
  check: (value) => {
    if (!isExternal(value, name))
      throw new TypeError('An element of ' + name + '[] is a value the server made')
    return { ok: true, value }
  },
  parse: () => {
    throw new UnansweredError(name, 'The server alone reads the text of a value of the type')
  },
})
