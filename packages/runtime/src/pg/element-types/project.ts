import type { ElementType, Modifier } from '../../element-type.js'
import type { Result, SqlError } from '../../queryable.js'
import type { Settings } from '../../settings.js'

// The element types of a type under a modifier, and of a type of the server's that pgsid has none of.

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
 * The element type of a type pgsid has none of, such as an extension's, by its name: `pg.externalType(
 * 'public.citext')`. Its elements are the texts the server reads, which only the server refuses.
 */
export const externalType = (name: string): ElementType<string> => {
  const check = (value: string): Result<string, SqlError> => {
    if (typeof value !== 'string') throw new TypeError('An element of ' + name + '[] is its text')
    return { ok: true, value }
  }
  return {
    type: name,
    identity: name,
    family: 0,
    delimiter: ',',
    session: false,
    check,
    parse: check,
  }
}
