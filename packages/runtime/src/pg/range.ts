import type {
  ElementType,
  MultirangeType,
  RangeType,
  UncheckedMultirangeType,
  UncheckedRangeType,
} from '../element-type.js'
import {
  arrayElementFromMultirange,
  arrayElementFromRange,
  makeRangeSupport,
  makeTextValue,
  multirangeFromProfiledRanges,
  rangeFromProfiledBounds,
  type ArrayElement,
  type RangeValue,
} from '../evaluator/checkruntime/values.js'
import {
  multirangeRankMembers,
  multirangeRanksOrder,
  rangeBoundFlags,
  rangeBoundsEmpty,
  rangeEmptyRank,
  rangeLowerRank,
  rangeNextBound,
  rangeUnboundedLowerRank,
  rangeUnboundedUpperRank,
  rangeUpperRank,
} from '../evaluator/pg_catalog/multirange_compare.js'
import {
  appendMultirangeText,
  multirangeTextHasMember,
  multirangeTextMember,
  prepareMultirangeText,
} from '../evaluator/pg_catalog/multirange_input.js'
import {
  prepareRangeText,
  rangeTextBound,
  rangeTextFlags,
} from '../evaluator/pg_catalog/range_input.js'
import type { Result, SqlError } from '../queryable.js'
import {
  emptyRangeParts,
  isMultirange,
  isRange,
  multirangeHeld,
  multirangeOfRanges,
  Range,
  Multirange,
  rangeHeld,
  rangeOfParts,
  rangeParts,
  UncheckedMultirange,
  UncheckedRange,
  type AnyMultirange,
  type AnyRange,
  type RangeBounds,
  type RangeParts,
  type RangeText,
} from '../range.js'
import { expectSameEncoding } from '../server-encoding.js'
import type { Settings } from '../settings.js'
import { carriedText, wholeCollation } from '../text-arguments.js'
import type { Collation } from './collation.js'
import { evaluated, refusal } from './refusal.js'

export { Multirange, Range, UncheckedMultirange, UncheckedRange } from '../range.js'
export type { RangeBounds } from '../range.js'

export type RangeResult<B, N extends string> = Result<Range<B, N>, SqlError>
export type MultirangeResult<B, N extends string> = Result<Multirange<B, N>, SqlError>
export type UncheckedRangeResult<B, N extends string> = Result<UncheckedRange<B, N>, SqlError>
export type UncheckedMultirangeResult<B, N extends string> = Result<
  UncheckedMultirange<B, N>,
  SqlError
>

type AnyRangeType = RangeType<any, any, any>
type AnyMultirangeType = MultirangeType<any, any, any>
type AnyUncheckedRangeType = UncheckedRangeType<any, any, any>
type Refused = { readonly ok: false; readonly error: SqlError }
type Read<V> = { readonly ok: true; readonly value: V } | Refused

const unbounded = { ok: true, value: null } as const
const isRefused = (value: object): value is { readonly error: SqlError } => 'error' in value

// What a range of the type carries of its bounds' text, where they have a collation.
const textOf = (
  type: AnyRangeType | AnyUncheckedRangeType,
  settings: Settings,
): RangeText | undefined => type.collation && carriedText(type.type, settings, type.collation)

// The collation two ranges, or the ranges of one multirange, order their bounds under: their type's, with
// what is known of it.
const orderedUnder = (text: RangeText | undefined): Collation | undefined =>
  text?.collation && wholeCollation(text.collation)

// Whether two bounds hold no value between them, or the error refusing them.
const holdsNothing = (
  type: AnyRangeType,
  { lower, upper, lowerInclusive, upperInclusive }: RangeParts,
  text: RangeText | undefined,
): { readonly value: boolean } | { readonly error: SqlError } => {
  if (lower === null || upper === null) return { value: false }
  const order = Math.sign(type.bound.compare(lower, upper, orderedUnder(text)))
  return evaluated(rangeBoundsEmpty(order, lowerInclusive, upperInclusive), (none: boolean) => none)
}

// The range of two bounds in the form the server stores it, or the server's error refusing them.
function checkedParts(
  type: AnyRangeType,
  given: RangeParts,
  text: RangeText | undefined,
): Read<RangeParts> {
  const empty = holdsNothing(type, given, text)
  if (isRefused(empty)) return { ok: false, error: empty.error }
  if (empty.value) return { ok: true, value: emptyRangeParts }
  if (!type.next) return { ok: true, value: given }
  let { lower, upper, lowerInclusive, upperInclusive } = given
  if (lower !== null && !lowerInclusive) {
    const next = type.next(lower)
    if (!next.ok) return next
    if (next.value !== null) [lower, lowerInclusive] = [next.value, true]
  }
  if (upper !== null && upperInclusive) {
    const next = type.next(upper)
    if (!next.ok) return next
    if (next.value !== null) [upper, upperInclusive] = [next.value, false]
  }
  const parts = { empty: false, lower, upper, lowerInclusive, upperInclusive }
  const left = holdsNothing(type, parts, text)
  if (isRefused(left)) return { ok: false, error: left.error }
  return { ok: true, value: left.value ? emptyRangeParts : parts }
}

// A bound's value, read by the subtype. An unbounded end is no value, which no constraint of a domain is
// checked for.
const bound = (value: unknown, read: (value: any) => Result<unknown, SqlError>): Read<unknown> => {
  if (value === undefined) throw new TypeError('A bound of a range is a value or null')
  return value === null ? unbounded : read(value)
}

// The parts of a range as they are given, each bound read by the subtype.
function givenParts(
  lower: unknown,
  upper: unknown,
  flags: string,
  read: (value: any) => Result<unknown, SqlError>,
): Read<RangeParts> {
  const low = bound(lower, read)
  if (!low.ok) return low
  const high = bound(upper, read)
  if (!high.ok) return high
  if (typeof flags !== 'string') throw new TypeError('The bounds of a range are such as [)')
  const inclusive = evaluated(rangeBoundFlags(flags), (bits: number) => bits)
  if (isRefused(inclusive)) return { ok: false, error: inclusive.error }
  return {
    ok: true,
    value: {
      empty: false,
      lower: low.value,
      upper: high.value,
      lowerInclusive: low.value !== null && (inclusive.value & 1) !== 0,
      upperInclusive: high.value !== null && (inclusive.value & 2) !== 0,
    },
  }
}

// The parts a range's text has, whose bounds the subtype reads.
function parsedParts(
  type: ElementType<any, any>,
  settings: Settings,
  text: string,
): Read<RangeParts> {
  if (typeof text !== 'string') throw new TypeError('A range is parsed from a string')
  const plan = prepareRangeText(makeTextValue(text))
  if (plan.kind === 'Error') return { ok: false, error: refusal(plan.value) }
  if (plan.kind !== 'Value') throw new Error('The evaluator left the text of a range undecided')
  if (plan.value.empty) return { ok: true, value: emptyRangeParts }
  const part = (read: { readonly kind: string; readonly value?: unknown }): string | null =>
    read.kind === 'Value' ? (read.value as string) : null
  return givenParts(
    part(rangeTextBound(plan, false)),
    part(rangeTextBound(plan, true)),
    part(rangeTextFlags(plan))!,
    (value: string) => type.parse(value, settings),
  )
}

const checkedRange = (
  type: AnyRangeType,
  settings: Settings,
  given: Read<RangeParts>,
): RangeResult<any, any> => {
  if (!given.ok) return given
  const text = textOf(type, settings)
  const parts = given.value.empty ? given : checkedParts(type, given.value, text)
  return parts.ok
    ? { ok: true, value: rangeOfParts(type, parts.value, { text }) as Range<any, any> }
    : parts
}

const uncheckedRange = (
  type: AnyUncheckedRangeType,
  settings: Settings,
  parts: RangeParts,
): UncheckedRange<any, any> =>
  rangeOfParts(type, parts, { unchecked: true, text: textOf(type, settings) }) as UncheckedRange<
    any,
    any
  >

/** The range of its bounds, of a type whose constructor needs no setting. */
export const rangeConstructor =
  <B, N extends string, Given>(type: RangeType<B, N, Given>) =>
  (lower: Given | null, upper: Given | null, bounds: RangeBounds = '[)'): RangeResult<B, N> =>
    rangeWithSettings(type)({}, lower, upper, bounds)

/** The same of a type whose constructor takes the settings first. */
export const rangeWithSettings =
  <B, N extends string, Given>(type: RangeType<B, N, Given>) =>
  (
    settings: Settings,
    lower: Given | null,
    upper: Given | null,
    bounds: RangeBounds = '[)',
  ): RangeResult<B, N> =>
    checkedRange(
      type,
      settings,
      givenParts(lower, upper, bounds, (value: Given) => type.bound.check(value, settings)),
    )

/** The empty range of a type. */
export const emptyRange = <B, N extends string>(type: RangeType<B, N, any>): Range<B, N> =>
  rangeOfParts(type, emptyRangeParts) as unknown as Range<B, N>

/** The reader of a range's text, of a type whose bounds' text no setting changes the reading of. */
export const rangeParser =
  <B, N extends string>(type: RangeType<B, N, any>) =>
  (text: string): RangeResult<B, N> =>
    rangeParserWithSettings(type)({}, text)

/** The same of a type whose reader takes the settings first. */
export const rangeParserWithSettings =
  <B, N extends string>(type: RangeType<B, N, any>) =>
  (settings: Settings, text: string): RangeResult<B, N> =>
    checkedRange(type, settings, parsedParts(type.bound, settings, text))

/** The range of its bounds as they are given, of a type whose bounds only the server orders. */
export const uncheckedRangeConstructor =
  <B, N extends string>(type: UncheckedRangeType<B, N, any>) =>
  (lower: B | null, upper: B | null, bounds: RangeBounds = '[)'): UncheckedRange<B, N> =>
    uncheckedRangeWithSettings(type)({}, lower, upper, bounds)

/** The same of a type whose constructor takes the settings first. */
export const uncheckedRangeWithSettings =
  <B, N extends string>(type: UncheckedRangeType<B, N, any>) =>
  (
    settings: Settings,
    lower: B | null,
    upper: B | null,
    bounds: RangeBounds = '[)',
  ): UncheckedRange<B, N> => {
    const given = givenParts(lower, upper, bounds, (value) => type.bound.check(value, settings))
    // Its bounds are values of the subtype, which are not refused.
    if (!given.ok)
      throw new TypeError('A bound of ' + type.type + ' is a value of ' + type.bound.type, {
        cause: given.error,
      })
    return uncheckedRange(type, settings, given.value)
  }

export const uncheckedEmptyRange = <B, N extends string>(
  type: UncheckedRangeType<B, N, any>,
): UncheckedRange<B, N> =>
  rangeOfParts(type, emptyRangeParts, { unchecked: true }) as unknown as UncheckedRange<B, N>

export const uncheckedRangeParser =
  <B, N extends string>(type: UncheckedRangeType<B, N, any>) =>
  (text: string): UncheckedRangeResult<B, N> =>
    uncheckedRangeParserWithSettings(type)({}, text)

export const uncheckedRangeParserWithSettings =
  <B, N extends string>(type: UncheckedRangeType<B, N, any>) =>
  (settings: Settings, text: string): UncheckedRangeResult<B, N> => {
    const parts = parsedParts(type.bound, settings, text)
    return parts.ok ? { ok: true, value: uncheckedRange(type, settings, parts.value) } : parts
  }

// The ranks of the ends of ranges, by the places of their bounds' values among all of them.
function ranked(
  type: AnyRangeType,
  collation: Collation | undefined,
  lists: readonly (readonly AnyRange[])[],
) {
  const values = lists.flat().flatMap((range) => {
    const { lower, upper } = rangeParts(range)
    return [lower, upper].filter((value) => value !== null)
  })
  const compare = (left: unknown, right: unknown) => type.bound.compare(left, right, collation)
  values.sort(compare)
  // Values that are one key are equal ones.
  const places = new Map<unknown, number>()
  let place = 0
  for (const [index, value] of values.entries()) {
    if (index > 0 && compare(values[index - 1], value) !== 0) place++
    places.set(value, place)
  }
  return lists.map((ranges) => ({
    ranges: ranges.map((range) => {
      const { empty, lower, upper, lowerInclusive, upperInclusive } = rangeParts(range)
      if (empty) return { lower: rangeEmptyRank(), upper: rangeEmptyRank() }
      return {
        lower:
          lower === null
            ? rangeUnboundedLowerRank()
            : rangeLowerRank(places.get(lower)!, lowerInclusive),
        upper:
          upper === null
            ? rangeUnboundedUpperRank()
            : rangeUpperRank(places.get(upper)!, upperInclusive),
      }
    }),
  }))
}

const expectRanges = (
  type: AnyRangeType | AnyUncheckedRangeType,
  ranges: readonly unknown[],
): void => {
  for (const range of ranges)
    if (!isRange(range) || rangeHeld(range).codec.type !== type.type)
      throw new TypeError('A multirange of ' + type.type + ' is made of ranges of that type')
}

// What the ranges of one multirange carry: one encoding, and one collation, their type's.
const textOfAll = (call: string, ranges: readonly AnyRange[]): RangeText | undefined => {
  let carried: RangeText | undefined
  for (const range of ranges) {
    const { text } = rangeHeld(range)
    if (carried && text) expectSameEncoding(call, carried.encoding, text.encoding)
    carried ??= text
  }
  return carried
}

/** The multirange of ranges of its type, sorted, without the empty ones, and joined where two touch. */
export const multirangeConstructor =
  <B, N extends string>(type: MultirangeType<B, N, any>) =>
  (ranges: readonly Range<B, N>[]): Multirange<B, N> => {
    if (!Array.isArray(ranges)) throw new TypeError('A multirange is made of a list of ranges')
    expectRanges(type.range, ranges)
    const present = (ranges as unknown as AnyRange[]).filter((range) => !range.isEmpty)
    const text = textOfAll(type.type, present)
    if (present.length < 2)
      return multirangeOfRanges(type, present, { text }) as unknown as Multirange<B, N>
    const [ends] = ranked(type.range, orderedUnder(text), [present])
    const members = multirangeRankMembers(ends!).ranges.map(({ lower, upper }) => {
      if (lower === upper) return present[lower]!
      const [from, to] = [rangeParts(present[lower]!), rangeParts(present[upper]!)]
      return rangeOfParts(
        type.range,
        {
          empty: false,
          lower: from.lower,
          upper: to.upper,
          lowerInclusive: from.lowerInclusive,
          upperInclusive: to.upperInclusive,
        },
        { text },
      )
    })
    return multirangeOfRanges(type, members, { text }) as unknown as Multirange<B, N>
  }

/** The multirange of ranges as they are given, of a type whose bounds only the server orders. */
export const uncheckedMultirangeConstructor =
  <B, N extends string>(type: UncheckedMultirangeType<B, N, any>) =>
  (ranges: readonly UncheckedRange<B, N>[]): UncheckedMultirange<B, N> => {
    if (!Array.isArray(ranges)) throw new TypeError('A multirange is made of a list of ranges')
    expectRanges(type.range, ranges)
    const given = ranges as unknown as readonly AnyRange[]
    return multirangeOfRanges(type, given, {
      unchecked: true,
      text: textOfAll(type.type, given),
    }) as unknown as UncheckedMultirange<B, N>
  }

// The ranges a multirange's text has, each read as its type's own text.
function parsedMembers<R>(
  text: string,
  parse: (text: string) => Result<R, SqlError>,
): Read<readonly R[]> {
  if (typeof text !== 'string') throw new TypeError('A multirange is parsed from a string')
  const ranges: R[] = []
  let plan = prepareMultirangeText(makeTextValue(text))
  // The reader is told that a range was read, and asks nothing of it.
  const read = rangeFromProfiledBounds(
    'pg_catalog.int4range',
    'pg_catalog.int4',
    2,
    true,
    false,
    false,
    { kind: 'Null' },
    { kind: 'Null' },
    makeRangeSupport(0, 0),
  )
  while (multirangeTextHasMember(plan)) {
    const member = multirangeTextMember(plan)
    if (member.kind !== 'Value') break
    const range = parse(member.value)
    if (!range.ok) return range
    ranges.push(range.value)
    plan = appendMultirangeText(plan, read)
  }
  if (plan.error.kind === 'Error') return { ok: false, error: refusal(plan.error.value) }
  if (plan.state !== 2) throw new Error('The evaluator left the text of a multirange undecided')
  return { ok: true, value: ranges }
}

/** The reader of a multirange's text, of a type whose bounds' text no setting changes the reading of. */
export const multirangeParser =
  <B, N extends string>(type: MultirangeType<B, N, any>) =>
  (text: string): MultirangeResult<B, N> =>
    multirangeParserWithSettings(type)({}, text)

/** The same of a type whose reader takes the settings first. */
export const multirangeParserWithSettings =
  <B, N extends string>(type: MultirangeType<B, N, any>) =>
  (settings: Settings, text: string): MultirangeResult<B, N> => {
    const parse = rangeParserWithSettings(type.range)
    const ranges = parsedMembers(text, (member) => parse(settings, member))
    return ranges.ok ? { ok: true, value: multirangeConstructor(type)(ranges.value) } : ranges
  }

export const uncheckedMultirangeParser =
  <B, N extends string>(type: UncheckedMultirangeType<B, N, any>) =>
  (text: string): UncheckedMultirangeResult<B, N> =>
    uncheckedMultirangeParserWithSettings(type)({}, text)

export const uncheckedMultirangeParserWithSettings =
  <B, N extends string>(type: UncheckedMultirangeType<B, N, any>) =>
  (settings: Settings, text: string): UncheckedMultirangeResult<B, N> => {
    const parse = uncheckedRangeParserWithSettings(type.range)
    const ranges = parsedMembers(text, (member) => parse(settings, member))
    return ranges.ok
      ? { ok: true, value: uncheckedMultirangeConstructor(type)(ranges.value) }
      : ranges
  }

type Sign = -1 | 0 | 1

// Two ranges a function of ranges is given, which are of the type it is given.
const operands = (call: string, type: AnyRangeType, ranges: readonly unknown[]): void => {
  for (const range of ranges)
    if (
      !(range instanceof Range) ||
      rangeHeld(range as unknown as AnyRange).codec.type !== type.type
    )
      throw new TypeError(call + ' takes ranges of the type it is given, ' + type.type)
}
const multirangeOperands = (
  call: string,
  type: AnyMultirangeType,
  values: readonly unknown[],
): void => {
  for (const value of values)
    if (
      !(value instanceof Multirange) ||
      multirangeHeld(value as unknown as AnyMultirange).codec.type !== type.type
    )
      throw new TypeError(call + ' takes multiranges of the type it is given, ' + type.type)
}

// Equality asks for equal bounds, which needs no order of them.
const sameRange = (type: AnyRangeType, left: RangeParts, right: RangeParts): boolean => {
  const same = (a: unknown, b: unknown): boolean =>
    a === null || b === null ? a === b : type.bound.equals(a, b)
  return (
    left.empty === right.empty &&
    left.lowerInclusive === right.lowerInclusive &&
    left.upperInclusive === right.upperInclusive &&
    same(left.lower, right.lower) &&
    same(left.upper, right.upper)
  )
}

/**
 * Whether two ranges are equal, as the server's `=` tells: both empty, or with equal bounds, inclusive
 * alike. It takes the ranges' type, such as `pg.int4rangeType`. Ranges of text of two encodings throw an
 * `UnansweredError`.
 */
export const rangeEquals = <B, N extends string, Given>(
  type: RangeType<B, N, Given>,
  left: Range<B, N>,
  right: Range<B, N>,
): boolean => {
  operands('pg.rangeEquals', type, [left, right])
  const [a, b] = [left, right] as unknown as [AnyRange, AnyRange]
  textOfAll('range_eq', [a, b])
  return sameRange(type, rangeParts(a), rangeParts(b))
}

/**
 * The server's order of two ranges, which puts the empty one first and then compares the lower and the
 * upper bounds. It takes the ranges' type. Ranges of text compare under their type's collation, whose order
 * must be known: otherwise the call throws an `UnansweredError`.
 */
export const rangeCompare = <B, N extends string, Given>(
  type: RangeType<B, N, Given>,
  left: Range<B, N>,
  right: Range<B, N>,
): Sign => {
  operands('pg.rangeCompare', type, [left, right])
  return comparedLists('range_cmp', type, [left as never], [right as never])
}

function comparedLists(
  call: string,
  type: AnyRangeType,
  left: readonly AnyRange[],
  right: readonly AnyRange[],
): Sign {
  const collation = orderedUnder(textOfAll(call, [...left, ...right]))
  const [a, b] = ranked(type, collation, [left, right])
  return multirangeRanksOrder(a!, b!) as Sign
}

const keyOf = (type: AnyRangeType, value: AnyRange): string => {
  const { empty, lower, upper, lowerInclusive, upperInclusive } = rangeParts(value)
  if (empty) return 'empty'
  const side = (item: unknown): string =>
    item === null ? '' : '"' + type.bound.key(item).replace(/["\\]/gu, '\\$&') + '"'
  return (
    (lowerInclusive ? '[' : '(') + side(lower) + ',' + side(upper) + (upperInclusive ? ']' : ')')
  )
}

/** A string two ranges share exactly when they are equal, for a Map or a Set. */
export const rangeKey = <B, N extends string, Given>(
  type: RangeType<B, N, Given>,
  value: Range<B, N>,
): string => {
  operands('pg.rangeKey', type, [value])
  return keyOf(type, value as unknown as AnyRange)
}

/** Whether two multiranges have equal ranges, as the server's `=` tells. It takes the multiranges' type. */
export const multirangeEquals = <B, N extends string, Given>(
  type: MultirangeType<B, N, Given>,
  left: Multirange<B, N>,
  right: Multirange<B, N>,
): boolean => {
  multirangeOperands('pg.multirangeEquals', type, [left, right])
  const [a, b] = [left.ranges, right.ranges] as unknown as [
    readonly AnyRange[],
    readonly AnyRange[],
  ]
  textOfAll('multirange_eq', [...a, ...b])
  return (
    a.length === b.length &&
    a.every((range, index) => sameRange(type.range, rangeParts(range), rangeParts(b[index]!)))
  )
}

/** The server's order of two multiranges: range by range, and then by how many there are. */
export const multirangeCompare = <B, N extends string, Given>(
  type: MultirangeType<B, N, Given>,
  left: Multirange<B, N>,
  right: Multirange<B, N>,
): Sign => {
  multirangeOperands('pg.multirangeCompare', type, [left, right])
  const [a, b] = [left.ranges, right.ranges] as unknown as [
    readonly AnyRange[],
    readonly AnyRange[],
  ]
  return comparedLists('multirange_cmp', type.range, a, b)
}

/** A string two multiranges share exactly when they are equal. */
export const multirangeKey = <B, N extends string, Given>(
  type: MultirangeType<B, N, Given>,
  value: Multirange<B, N>,
): string => {
  multirangeOperands('pg.multirangeKey', type, [value])
  const ranges = value.ranges as unknown as readonly AnyRange[]
  return '{' + ranges.map((range) => keyOf(type.range, range)).join(',') + '}'
}

interface RangeTypeParts<Subtype, N extends string> {
  /** The range type's SQL name, by which its values are told from another's, and its identity. */
  readonly type: N
  readonly identity: string
  /** The subtype, named by a function, as two types may name each other's modules. */
  readonly bound: () => Subtype
  readonly collation?: Collation
}

const parts = <Subtype extends ElementType<any, any>, N extends string>(
  { type, identity, bound: subtype, collation }: RangeTypeParts<Subtype, N>,
  family: 42 | 43,
) => ({
  type,
  identity,
  family,
  delimiter: ',' as const,
  collation,
  get bound() {
    return subtype()
  },
  get session() {
    return subtype().session
  },
})

const wrapped = (type: AnyRangeType, value: AnyRange): RangeValue => {
  const { empty, lower, upper, lowerInclusive, upperInclusive } = rangeParts(value)
  const side = (item: unknown): ArrayElement =>
    item === null ? { kind: 'Null' } : type.bound.wrap(item)
  // Its operators are the type's own, and none the evaluator has.
  return rangeFromProfiledBounds(
    type.identity,
    type.bound.identity,
    type.bound.family,
    empty,
    lowerInclusive,
    upperInclusive,
    side(lower),
    side(upper),
    makeRangeSupport(0, 0),
  )
}

const own = <T>(type: { readonly type: string }, is: boolean, value: T): Read<T> => {
  if (!is) throw new TypeError('An element of ' + type.type + '[] is a value of that type')
  return { ok: true, value }
}
const isOfRange = (type: { readonly type: string }, value: unknown): boolean =>
  isRange(value) && rangeHeld(value).codec.type === type.type
const isOfMultirange = (type: { readonly type: string }, value: unknown): boolean =>
  isMultirange(value) && multirangeHeld(value).codec.type === type.type

/** The type of a range whose bounds are ordered here. */
export const rangeType = <B, N extends string, Given = B>({
  next,
  ...given
}: RangeTypeParts<RangeType<B, N, Given>['bound'], N> &
  Pick<RangeType<B, N, Given>, 'next'>): RangeType<B, N, Given> => {
  const type = Object.defineProperties(
    {
      next,
      check: (value: Range<B, N>) => own(type, isOfRange(type, value), value),
      parse: (text: string, settings: Settings) => rangeParserWithSettings(type)(settings, text),
      wrap: (value: Range<B, N>) => arrayElementFromRange(wrapped(type, value as never)),
      equals: (left: Range<B, N>, right: Range<B, N>) => rangeEquals(type, left, right),
      key: (value: Range<B, N>) => rangeKey(type, value),
      compare: (left: Range<B, N>, right: Range<B, N>) => rangeCompare(type, left, right),
    },
    Object.getOwnPropertyDescriptors(parts(given, 42)),
  ) as unknown as RangeType<B, N, Given>
  return type
}

interface MultirangeTypeParts<Of> {
  readonly type: string
  readonly identity: string
  readonly range: Of
}

/** The type of the multirange of such a range type. */
export const multirangeType = <B, N extends string, Given = B>({
  type: name,
  identity,
  range,
}: MultirangeTypeParts<RangeType<B, N, Given>>): MultirangeType<B, N, Given> => {
  const type: MultirangeType<B, N, Given> = {
    type: name,
    identity,
    family: 43,
    delimiter: ',',
    range,
    get bound() {
      return range.bound
    },
    get session() {
      return range.session
    },
    check: (value) => own(type, isOfMultirange(type, value), value),
    parse: (text, settings) => multirangeParserWithSettings(type)(settings, text),
    wrap: (value) =>
      arrayElementFromMultirange(
        multirangeFromProfiledRanges(
          identity,
          range.identity,
          range.bound.identity,
          range.bound.family,
          value.ranges.map((item) => wrapped(range, item as never)),
          makeRangeSupport(0, 0),
        ),
      ),
    equals: (left, right) => multirangeEquals(type, left, right),
    key: (value) => multirangeKey(type, value),
    compare: (left, right) => multirangeCompare(type, left, right),
  }
  return type
}

/** The type of a range whose bounds only the server orders. */
export const uncheckedRangeType = <B, N extends string, Given = B>(
  given: RangeTypeParts<ElementType<B, Given>, N>,
): UncheckedRangeType<B, N, Given> => {
  const type = Object.defineProperties(
    {
      check: (value: UncheckedRange<B, N>) => own(type, isOfRange(type, value), value),
      parse: (text: string, settings: Settings) =>
        uncheckedRangeParserWithSettings(type)(settings, text),
    },
    Object.getOwnPropertyDescriptors(parts(given, 42)),
  ) as unknown as UncheckedRangeType<B, N, Given>
  return type
}

/** The type of the multirange of such a range type. */
export const uncheckedMultirangeType = <B, N extends string, Given = B>({
  type: name,
  identity,
  range,
}: MultirangeTypeParts<UncheckedRangeType<B, N, Given>>): UncheckedMultirangeType<B, N, Given> => {
  const type: UncheckedMultirangeType<B, N, Given> = {
    type: name,
    identity,
    family: 43,
    delimiter: ',',
    range,
    get bound() {
      return range.bound
    },
    get session() {
      return range.session
    },
    check: (value) => own(type, isOfMultirange(type, value), value),
    parse: (text, settings) => uncheckedMultirangeParserWithSettings(type)(settings, text),
  }
  return type
}

/** The value after a bound's, of the evaluator's form of the bound. */
export const nextBound = <B, Payload>(
  value: ArrayElement,
  unwrap: (payload: Payload) => B,
): Result<B | null, SqlError> => {
  const next = rangeNextBound(value)
  if (next.kind === 'Null') return unbounded
  if (next.kind === 'Error') return { ok: false, error: refusal(next.value) }
  return { ok: true, value: unwrap((next as { readonly value: unknown }).value as Payload) }
}
