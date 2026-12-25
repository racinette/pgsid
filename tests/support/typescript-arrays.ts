import type { PgArray } from '../../packages/runtime/src/array.js'
import { isComposite, printerOf, type CompositeMaker } from './typescript-composites.js'
import {
  isPlainRange,
  isRangeOrMultirange,
  multirangeOf,
  plainRangesOf,
  rangeOf,
} from './typescript-ranges.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// Suites that give a check or a query many values write an array as a list, a range as its parts and a
// multirange as a list of those. These make the values that generated TypeScript takes of them, with
// elements and bounds no constructor has checked, so that a suite may give one that is refused; and lists
// and parts of the values it returns.

type Runtime = typeof import('../../packages/runtime/src/array.js')
const runtime = (await import(typescriptRuntimeModule('array'))) as Runtime

const part = (item: unknown): unknown => (isPlainRange(item) ? rangeOf(item) : item)
// The list itself where there is no range to make, since a suite may have it raise when it is read.
const parts = (list: readonly unknown[]): readonly unknown[] =>
  list.some(isPlainRange) ? list.map(part) : list

/** The array of a list nested as deep as it has dimensions. */
export function arrayOf(list: readonly unknown[], dimensions = 1): PgArray<unknown, 1> {
  const lengths = [list.length]
  let elements = dimensions === 1 ? parts(list) : list
  for (let depth = 1; depth < dimensions; depth++) {
    const inner = elements as readonly (readonly unknown[])[]
    if (inner.some((item) => item.length !== inner[0]!.length))
      throw new Error('The lists of an array are of one length')
    lengths.push(inner[0]?.length ?? 0)
    elements = inner.flat(1)
    if (depth === dimensions - 1) elements = parts(elements)
  }
  // As every constructor of an array says.
  if (elements.includes(undefined)) throw new TypeError('An element of an array is a value or null')
  return runtime.arrayOfParts(
    {
      type: 'element',
      // The delimiter of box, and of no other type.
      delimiter: elements.some((item) => item?.constructor.name === 'Box') ? ';' : ',',
      session: false,
      print: printerOf(elements),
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
 * The row with a range in place of each it holds in a column, and an array in place of each list, of one
 * dimension where none is named for the column; a column of 0 is a multirange's.
 */
export const arraysOf = <Row extends object>(
  row: Row,
  dimensions: Readonly<Record<string, number>> = {},
): Row =>
  Object.fromEntries(
    Object.entries(row).map(([name, value]) => {
      const count = Object.hasOwn(dimensions, name) ? dimensions[name]! : 1
      return [
        name,
        !Array.isArray(value)
          ? part(value)
          : count > 0
            ? arrayOf(value, count)
            : multirangeOf(value),
      ]
    }),
  ) as Row

/**
 * The value with a range in place of each in it, and an array of one dimension in place of each list, those
 * within lists too, but for the lists of the fields named, which are multiranges'. An object the maker given
 * knows the type of is a composite.
 */
export function listedArraysOf(
  value: unknown,
  multiranges: readonly string[] = [],
  composites?: CompositeMaker,
): unknown {
  const converted = (item: unknown) => listedArraysOf(item, multiranges, composites)
  const field = (item: unknown, name: string) =>
    multiranges.includes(name) && Array.isArray(item)
      ? multirangeOf(item, converted)
      : converted(item)
  if (Array.isArray(value)) return arrayOf(value.map(converted))
  if (isPlainRange(value)) return rangeOf(value, converted)
  if (isComposite(value)) return value
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return (
      composites?.(value, field) ??
      Object.fromEntries(
        Object.entries(value).map(([name, item]: [string, unknown]) => [name, field(item, name)]),
      )
    )
  return value
}

/** The value with a list in place of each array and multirange in it, and its parts in place of each range. */
export function listsOf(value: unknown): unknown {
  const plain = plainRangesOf(value, listsOf)
  if (plain !== undefined) return plain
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

/** Whether a value is an array, a range or a multirange, which holds values of its own. */
export const isContainer = (value: unknown): boolean =>
  value instanceof runtime.PgArray || isRangeOrMultirange(value)
