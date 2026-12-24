import type { AnyMultirange, AnyRange } from '../../packages/runtime/src/range.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// Ranges and multiranges as suites write them, by their parts, and the values generated TypeScript takes and
// returns for them. No constructor has checked the ones made here, so that a suite may give one that is
// refused.

type Runtime = typeof import('../../packages/runtime/src/range.js')
const runtime = (await import(typescriptRuntimeModule('range'))) as Runtime

/** A bound with whether it is inclusive, or null where the range has none. */
export type PlainBound<T = unknown> = { readonly value: T; readonly inclusive: boolean } | null
export type PlainRange<T = unknown> =
  | { readonly empty: true }
  | { readonly empty: false; readonly lower: PlainBound<T>; readonly upper: PlainBound<T> }

const codec = { type: 'range', bound: { type: 'bound', session: false } }
const same = (value: unknown): unknown => value

const has = (value: object, ...keys: readonly string[]): boolean =>
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join() === keys.join()
const isPlainBound = (bound: unknown): boolean =>
  bound === null ||
  (typeof bound === 'object' &&
    has(bound, 'inclusive', 'value') &&
    'value' in bound &&
    bound.value !== null &&
    bound.value !== undefined &&
    'inclusive' in bound &&
    typeof bound.inclusive === 'boolean')

/** Whether a value is the parts of a range, of which a present bound is a value and its flag. */
export const isPlainRange = (value: unknown): value is PlainRange =>
  value !== null &&
  typeof value === 'object' &&
  'empty' in value &&
  (value.empty === true
    ? has(value, 'empty')
    : value.empty === false &&
      has(value, 'empty', 'lower', 'upper') &&
      Object.entries(value).every(([key, item]) => key === 'empty' || isPlainBound(item)))

/** The range of the parts, each bound converted by the function given. */
export function rangeOf(range: PlainRange, bound = same): AnyRange {
  if (range.empty) return runtime.rangeOfParts(codec, runtime.emptyRangeParts)
  const { lower, upper } = range
  return runtime.rangeOfParts(codec, {
    empty: false,
    lower: lower && bound(lower.value),
    upper: upper && bound(upper.value),
    lowerInclusive: lower?.inclusive ?? false,
    upperInclusive: upper?.inclusive ?? false,
  })
}

/** The multirange of the ranges in the order given. */
export const multirangeOf = (ranges: readonly unknown[], bound = same): AnyMultirange =>
  runtime.multirangeOfRanges(
    codec,
    ranges.map((range) => (isPlainRange(range) ? rangeOf(range, bound) : (range as AnyRange))),
  )

const plainRange = (range: AnyRange, bound: (value: unknown) => unknown): PlainRange => {
  const { empty, lower, upper, lowerInclusive, upperInclusive } = runtime.rangeParts(range)
  if (empty) return { empty }
  const side = (value: unknown, inclusive: boolean): PlainBound =>
    value === null ? null : { value: bound(value), inclusive }
  return { empty, lower: side(lower, lowerInclusive), upper: side(upper, upperInclusive) }
}

export const isRangeOrMultirange = (value: unknown): boolean =>
  runtime.isRange(value) || runtime.isMultirange(value)

/** The parts of a range, or a list of those of a multirange's, and undefined for any other value. */
export const plainRangesOf = (
  value: unknown,
  bound: (value: unknown) => unknown = same,
): PlainRange | readonly PlainRange[] | undefined =>
  runtime.isRange(value)
    ? plainRange(value, bound)
    : runtime.isMultirange(value)
      ? value.ranges.map((range) => plainRange(range, bound))
      : undefined

const boundText = (bound: PlainBound): string =>
  bound === null ? '' : `"${String(bound.value).replace(/["\\]/gu, '\\$&')}"`

/** The text to give the server for a range or for a list of a multirange's, whose bounds print their own. */
export const plainRangeText = (value: PlainRange | readonly PlainRange[]): string => {
  if ('map' in value) return `{${value.map(plainRangeText).join(',')}}`
  if (value.empty) return 'empty'
  const { lower, upper } = value
  return `${lower?.inclusive ? '[' : '('}${boundText(lower)},${boundText(upper)}${upper?.inclusive ? ']' : ')'}`
}
