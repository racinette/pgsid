import type { ArrayPayload } from './evaluator/checkruntime/values.js'
import { catalogVectorFromText } from './evaluator/pg_catalog/catalog_vectors.js'
import { oid } from './pg/identifiers.js'
import { int2 } from './pg/integers.js'
import { result } from './pg/results.js'
import type { Int2, Oid } from './pg/typed.js'
import type { Result, SqlError } from './queryable.js'
import { identifierInputArgument } from './setting-arguments.js'
import type { Settings } from './settings.js'
import { UnansweredError } from './unanswered.js'
import { int2vectorOf, oidvectorOf, type Int2vector, type Oidvector } from './vectors.js'
import { wrapText } from './wraps.js'

// What makes a vector of numbers or text a program gives, or of the evaluator's array.

export type Int2vectorResult = Result<Int2vector, SqlError>
export type OidvectorResult = Result<Oidvector, SqlError>

// The vector of a list, or the refusal of its first number the element's type does not hold.
const listed = <Item, Vector>(
  type: string,
  list: readonly number[],
  element: (item: number) => { ok: true; value: { value: Item } } | { ok: false; error: SqlError },
  of: (items: readonly Item[]) => Vector,
): Result<Vector, SqlError> => {
  if (!Array.isArray(list)) throw new TypeError('An ' + type + ' is made from an array')
  const items: Item[] = []
  for (const item of Array.from<number>(list)) {
    const read = element(item)
    if (!read.ok) return read
    items.push(read.value.value)
  }
  return { ok: true, value: of(items) }
}

/** The int2vector of a list of integers in -32768 to 32767; another is refused as `pg.int2` does. */
export const int2vector = (list: readonly number[]): Int2vectorResult =>
  listed<Int2, Int2vector>('int2vector', list, int2, int2vectorOf)

/** The oidvector of a list of integers in 0 to 4294967295; another is refused as `pg.oid` does. */
export const oidvector = (list: readonly number[]): OidvectorResult =>
  listed<Oid, Oidvector>('oidvector', list, oid, oidvectorOf)

const parsed = (type: string, text: string, isOid: boolean, identifierInput: number) => {
  if (typeof text !== 'string') throw new TypeError('An ' + type + ' is parsed from a string')
  return catalogVectorFromText(wrapText(text), isOid, identifierInput)
}

/**
 * Reads text as the server reads an int2vector parameter: smallints separated by spaces. What the
 * server refuses is refused with its error.
 */
export const parseInt2vector = (text: string): Int2vectorResult =>
  result(parsed('int2vector', text, false, 0), int2vectorOfPayload)

/**
 * Reads text as the server reads an oidvector parameter: OIDs separated by spaces, of which a small
 * negative one wraps: `-1` is 4294967295. What the server refuses is refused with its error.
 *
 * Where the text turns on the server's C library, as `0b1` does, the call throws an `UnansweredError`
 * unless the settings have its `identifierInput`.
 */
export const parseOidvector = (settings: Settings, text: string): OidvectorResult => {
  const read = parsed('oidvector', text, true, identifierInputArgument(settings))
  if (read.kind === 'Unknown')
    throw new UnansweredError(
      'oidvector',
      "The server's C library decides how it reads a number of the text.",
      { settings: ['identifierInput'] },
    )
  return result(read, oidvectorOfPayload)
}

const numbers = (payload: ArrayPayload, kind: 'Int2' | 'Oid'): number[] =>
  payload.elements.map((item) => {
    if (item.kind !== kind) throw new Error('The evaluator made a vector of another type')
    return Number(item.value)
  })
export const int2vectorOfPayload = (payload: ArrayPayload): Int2vector =>
  int2vectorOf(numbers(payload, 'Int2') as Int2[])
export const oidvectorOfPayload = (payload: ArrayPayload): Oidvector =>
  oidvectorOf(numbers(payload, 'Oid') as Oid[])
