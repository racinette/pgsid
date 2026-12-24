import type { PgArray } from '../../packages/runtime/src/array.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// Suites that give a check or a query many values write an array as a list. These make the arrays that
// generated TypeScript takes of the lists, with elements no constructor has checked, so that a suite may
// give one that is refused; and lists of the arrays it returns.

type Runtime = typeof import('../../packages/runtime/src/array.js')
const runtime = (await import(typescriptRuntimeModule('array'))) as Runtime

/** The array of a list nested as deep as it has dimensions. */
export function arrayOf(list: readonly unknown[], dimensions = 1): PgArray<unknown, 1> {
  const lengths = [list.length]
  let elements = list
  for (let depth = 1; depth < dimensions; depth++) {
    const inner = elements as readonly (readonly unknown[])[]
    if (inner.some((item) => item.length !== inner[0]!.length))
      throw new Error('The lists of an array are of one length')
    lengths.push(inner[0]?.length ?? 0)
    elements = inner.flat(1)
  }
  // As every constructor of an array says.
  if (elements.includes(undefined)) throw new TypeError('An element of an array is a value or null')
  return runtime.arrayOfParts(
    {
      type: 'element',
      // The delimiter of box, and of no other type.
      delimiter: elements.some((item) => item?.constructor.name === 'Box') ? ';' : ',',
      session: false,
      read: () => {
        throw new Error('The elements of an array made here are not read')
      },
    },
    elements.length === 0
      ? runtime.emptyParts
      : { dimensions: lengths.map((length) => ({ lower: 1, length })), elements },
  ) as PgArray<unknown, 1>
}

/**
 * The row with an array in place of each list it holds in a column, of one dimension where none is named for
 * the column; a column of 0 keeps its list, as one of a multirange does.
 */
export const arraysOf = <Row extends object>(
  row: Row,
  dimensions: Readonly<Record<string, number>> = {},
): Row =>
  Object.fromEntries(
    Object.entries(row).map(([name, value]) => {
      const count = Object.hasOwn(dimensions, name) ? dimensions[name]! : 1
      return [name, Array.isArray(value) && count > 0 ? arrayOf(value, count) : value]
    }),
  ) as Row

/**
 * The value with an array of one dimension in place of each list in it, those within lists too, but for
 * the lists of the fields named, which hold multiranges.
 */
export function listedArraysOf(value: unknown, multiranges: readonly string[] = []): unknown {
  const converted = (item: unknown) => listedArraysOf(item, multiranges)
  if (Array.isArray(value)) return arrayOf(value.map(converted))
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return Object.fromEntries(
      Object.entries(value).map(([name, item]: [string, unknown]) => [
        name,
        multiranges.includes(name) && Array.isArray(item) ? item.map(converted) : converted(item),
      ]),
    )
  return value
}

/** The value with a list in place of each array in it. */
export function listsOf(value: unknown): unknown {
  if (value instanceof runtime.PgArray) return listsOf(value.toList())
  if (Array.isArray(value)) return value.map(listsOf)
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, listsOf(item)]))
  return value
}
