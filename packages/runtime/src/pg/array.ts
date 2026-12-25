import {
  arrayForm,
  arrayOfParts,
  arrayParts,
  arrayText,
  arrayTextCarried,
  emptyParts,
  identical,
  PgArray,
  quotedElement,
  type ArrayDimension,
  type ArrayElementCodec,
  type ArrayText,
  type DimensionCount,
} from '../array.js'
import type {
  CarriedText,
  ElementType,
  EqualElementType,
  OrderedElementType,
  TextElementType,
} from '../element-type.js'
import {
  appendArrayArgument,
  appendArrayDimension,
  arrayComparisonContinues,
  arrayComparisonElementAt,
  arrayComparisonInitial,
  arrayComparisonPair,
  arrayElementFromArray,
  arrayNestingRefusal,
  arrayPairRequiresScalar,
  arrayPartsRefusal,
  arrayTextEventAt,
  arrayTextHasEvent,
  finishArrayArguments,
  finishArrayComparison,
  makeArrayArguments,
  makeInt4Value,
  makeTextValue,
  prepareArrayComparison,
  prepareArrayText,
  type ArrayValue,
  type Int4Value,
} from '../evaluator/checkruntime/values.js'
import type { Result, SqlError } from '../queryable.js'
import { expectSameEncoding } from '../server-encoding.js'
import { arrayNullsArgument } from '../setting-arguments.js'
import type { Settings } from '../settings.js'
import {
  argumentCollation,
  carriedText,
  wholeCollation,
  type TextArgument,
} from '../text-arguments.js'
import { UnansweredError } from '../unanswered.js'
import type { Collation } from './collation.js'
import { refusal } from './refusal.js'

export { PgArray } from '../array.js'
export type { ArrayDimension, ArrayList, DimensionCount } from '../array.js'

export type ArrayResult<T, D extends DimensionCount> = Result<PgArray<T, D>, SqlError>

/** An array of any number of dimensions, which its `dimensionCount` tells. */
export type AnyPgArray<T> = {
  [D in DimensionCount]: PgArray<T, D>
}[DimensionCount]

/** The dimensions of an array, as many as it is declared to have. */
export type ArrayDimensions =
  | readonly [ArrayDimension]
  | readonly [ArrayDimension, ArrayDimension]
  | readonly [ArrayDimension, ArrayDimension, ArrayDimension]
  | readonly [ArrayDimension, ArrayDimension, ArrayDimension, ArrayDimension]
  | readonly [ArrayDimension, ArrayDimension, ArrayDimension, ArrayDimension, ArrayDimension]
  | readonly [
      ArrayDimension,
      ArrayDimension,
      ArrayDimension,
      ArrayDimension,
      ArrayDimension,
      ArrayDimension,
    ]

type List1<T> = readonly (T | null)[]
type List2<T> = readonly List1<T>[]
type List3<T> = readonly List2<T>[]
type List4<T> = readonly List3<T>[]
type List5<T> = readonly List4<T>[]
type List6<T> = readonly List5<T>[]

type NoCollation<T, Given> = ElementType<T, Given> & { readonly collated?: never }
type Refused = { readonly ok: false; readonly error: SqlError }

const isTextType = (type: object): type is TextElementType =>
  (type as { readonly collated?: true }).collated === true

const codecOf = <T, Given>(type: ElementType<T, Given>): ArrayElementCodec => ({
  type: type.type,
  delimiter: type.delimiter,
  session: type.session,
  print: type.print,
  // Only an array the server sent has elements to read.
  read: () => {
    throw new Error('The elements of an array made here are not read')
  },
})

const carried = (type: TextElementType, settings: Settings, given = type.collation): CarriedText =>
  carriedText(type.type + '[]', settings, given)

const refusedParts = (value: {
  readonly kind: string
  readonly value?: unknown
}): Refused | undefined =>
  value.kind === 'Error' ? { ok: false, error: refusal(value.value as never) } : undefined

// The array of dimensions and as many elements, each checked by the element type.
function build<T, Given>(
  type: ElementType<T, Given>,
  settings: Settings,
  dimensions: readonly ArrayDimension[],
  elements: readonly unknown[],
  text: ArrayText | undefined,
  check: (value: unknown) => Result<unknown, SqlError>,
): Result<PgArray<T, DimensionCount>, SqlError> {
  for (const { lower, length } of dimensions)
    for (const bound of [lower, length])
      if (!Number.isInteger(bound) || bound < -2147483648 || bound > 2147483647)
        throw new TypeError("An array's dimension has a lower bound and a length of 32 bits")
  const refused = refusedParts(arrayPartsRefusal([...dimensions], elements.length))
  if (refused) return refused
  const held: unknown[] = []
  for (const value of elements) {
    if (value === undefined) throw new TypeError('An element of an array is a value or null')
    if (value === null) {
      const error = type.checkNull?.(settings)
      if (error) return { ok: false, error }
      held.push(null)
      continue
    }
    const element = check(value)
    if (!element.ok) return element
    held.push(element.value)
  }
  const parts =
    held.length === 0
      ? emptyParts
      : {
          dimensions: Object.freeze(
            dimensions.map(({ lower, length }) => Object.freeze({ lower, length })),
          ),
          elements: held,
        }
  return { ok: true, value: arrayOfParts(codecOf(type), parts, text) as PgArray<T, DimensionCount> }
}

// The lengths of a nested list's dimensions and its elements, or nothing for one whose lists of one
// depth differ.
function flattened(
  list: readonly unknown[],
): { readonly lengths: readonly number[]; readonly elements: readonly unknown[] } | undefined {
  const lengths = [list.length]
  let elements = list
  while (elements.some((item) => Array.isArray(item))) {
    const [first] = elements as readonly (readonly unknown[])[]
    if (elements.some((item) => !Array.isArray(item) || item.length !== first!.length))
      return undefined
    lengths.push(first!.length)
    elements = elements.flat(1)
  }
  return { lengths, elements }
}

// The arguments of a constructor, whose settings are first where it is given any.
function split(args: readonly unknown[]): [Settings, ElementType<unknown, unknown>, unknown[]] {
  const isType = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && 'identity' in value
  const [first, second, ...rest] = args
  if (isType(first)) return [{}, first as ElementType<unknown, unknown>, args.slice(1) as unknown[]]
  if (!isType(second))
    throw new TypeError('An array is made of its element type, such as pg.int4Type')
  return [first as Settings, second as ElementType<unknown, unknown>, rest]
}

// A list of each depth, with settings before the element type or without.
interface ArrayConstructor {
  <T, Given>(type: NoCollation<T, Given>, list: List1<Given>): ArrayResult<T, 1>
  <T, Given>(type: NoCollation<T, Given>, list: List2<Given>): ArrayResult<T, 2>
  <T, Given>(type: NoCollation<T, Given>, list: List3<Given>): ArrayResult<T, 3>
  <T, Given>(type: NoCollation<T, Given>, list: List4<Given>): ArrayResult<T, 4>
  <T, Given>(type: NoCollation<T, Given>, list: List5<Given>): ArrayResult<T, 5>
  <T, Given>(type: NoCollation<T, Given>, list: List6<Given>): ArrayResult<T, 6>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List1<Given>,
    collation?: Collation,
  ): ArrayResult<T, 1>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List2<Given>,
    collation?: Collation,
  ): ArrayResult<T, 2>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List3<Given>,
    collation?: Collation,
  ): ArrayResult<T, 3>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List4<Given>,
    collation?: Collation,
  ): ArrayResult<T, 4>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List5<Given>,
    collation?: Collation,
  ): ArrayResult<T, 5>
  <T, Given>(
    settings: Settings,
    type: ElementType<T, Given>,
    list: List6<Given>,
    collation?: Collation,
  ): ArrayResult<T, 6>
}

/**
 * The array of a list, nested as deep as the array has dimensions, each of whose lower bounds is 1. The
 * element type is `pg.int4Type` for an int4, or that of a type of the project; it reads each element as its
 * own constructor does, and the first it refuses refuses the array. `null` is a NULL element.
 *
 * An array of text takes the settings first, as `pg.text` does, and a collation last where it is not the
 * database's default; so does one whose element type reads a setting. Lists of one depth whose lengths
 * differ are refused with 2202E, and an array past the server's limits with 54000. Lists with no element
 * give the empty array.
 */
export const array: ArrayConstructor = (...args: readonly unknown[]): ArrayResult<any, any> => {
  const [settings, type, [list, collation]] = split(args)
  if (!Array.isArray(list)) throw new TypeError('An array is made of a list')
  const flat = flattened(list)
  if (flat === undefined) return refusedParts(arrayNestingRefusal())!
  return build(
    type,
    settings,
    flat.elements.length === 0 ? [] : flat.lengths.map((length) => ({ lower: 1, length })),
    flat.elements,
    isTextType(type) ? carried(type, settings, collation as Collation | undefined) : undefined,
    (value) => type.check(value, settings),
  )
}

interface ArrayOfConstructor {
  <T, Given, const Dimensions extends ArrayDimensions>(
    type: NoCollation<T, Given>,
    dimensions: Dimensions,
    elements: List1<Given>,
  ): ArrayResult<T, Dimensions['length']>
  <T, Given, const Dimensions extends ArrayDimensions>(
    settings: Settings,
    type: ElementType<T, Given>,
    dimensions: Dimensions,
    elements: List1<Given>,
    collation?: Collation,
  ): ArrayResult<T, Dimensions['length']>
}

/**
 * The array of its dimensions, each a lower bound and a length, and its elements in a flat list, in which
 * the last dimension varies fastest: `pg.arrayOf(pg.int4Type, [{ lower: 0, length: 2 }], [1, 2])` is
 * `[0:1]={1,2}`. It takes settings and a collation as `pg.array` does. A number of elements that is not the
 * product of the lengths is refused with 22023.
 */
export const arrayOf: ArrayOfConstructor = (
  ...args: readonly unknown[]
): ArrayResult<unknown, DimensionCount> => {
  const [settings, type, [dimensions, elements, collation]] = split(args)
  if (!Array.isArray(dimensions) || !Array.isArray(elements))
    throw new TypeError('An array is made of a list of dimensions and a list of elements')
  return build(
    type,
    settings,
    dimensions,
    elements,
    isTextType(type) ? carried(type, settings, collation as Collation | undefined) : undefined,
    (value) => type.check(value, settings),
  )
}

/**
 * Reads PostgreSQL's array syntax, `{1,NULL,3}` or `[0:1]={1,2}`, as the server reads a parameter, each
 * element by its type's own reader: a date in ISO 8601 alone. The text says how many dimensions the array
 * has. Where it has the word `NULL` without quotes, the settings' `arrayNulls` must be known: off, it is
 * an element's text. An array of text has the database's default collation unless another is given.
 */
export const parseArray = <T, Given>(
  settings: Settings,
  type: ElementType<T, Given>,
  text: string,
  collation?: Collation,
): Result<AnyPgArray<T>, SqlError> => {
  if (typeof text !== 'string') throw new TypeError('An array is parsed from a string')
  const nulls = arrayNullsArgument(settings)
  const plan = prepareArrayText(makeTextValue(text), type.delimiter === ';', nulls)
  const settled = isTextType(type) ? carried(type, settings, collation) : undefined
  const undecided = (): never => {
    throw new UnansweredError(
      type.type + '[]',
      'Whether NULL without quotes is a NULL element is not known.',
      { settings: nulls < 0 ? ['arrayNulls'] : [] },
    )
  }
  const elements: unknown[] = []
  for (let index = 0; ; index++) {
    const at = makeInt4Value(index)
    if (!arrayTextHasEvent(plan, at)) break
    const event = arrayTextEventAt(plan, at)
    if (event.kind === 'Null') {
      const error = type.checkNull?.(settings)
      if (error) return { ok: false, error }
      elements.push(null)
    } else if (event.kind === 'Value') {
      const element = type.parse(event.value, settings)
      if (!element.ok) return element
      elements.push(element.value)
    } else if (event.kind === 'Error') return { ok: false, error: refusal(event.value) }
    else undecided()
  }
  if (plan.state !== 1) undecided()
  const parts = elements.length === 0 ? emptyParts : { dimensions: plan.dimensions, elements }
  return { ok: true, value: arrayOfParts(codecOf(type), parts, settled) as AnyPgArray<T> }
}

// The evaluator's array of a value, made once.
const wrapped = <T, Given>(
  type: EqualElementType<T, Given>,
  value: PgArray<T, DimensionCount>,
): ArrayValue =>
  arrayForm(value, type, undefined, () => {
    const { dimensions, elements } = arrayParts(value)
    let form = makeArrayArguments(type.identity, type.family)
    for (const { lower, length } of dimensions) form = appendArrayDimension(form, lower, length)
    for (const element of elements)
      form = appendArrayArgument(
        form,
        element === null ? { kind: 'Null' } : type.wrap(element as T),
      )
    return { form: finishArrayArguments(form), kept: true }
  })

const expectArrays = (call: string, values: readonly unknown[]): void => {
  if (!values.every((value) => value instanceof PgArray))
    throw new TypeError(call + ' takes arrays')
}

// The collation two arrays of text are compared under, as the server derives it, where their encodings
// are one.
function comparedCollation(
  call: string,
  left: PgArray<unknown, DimensionCount>,
  right: PgArray<unknown, DimensionCount>,
): Collation | undefined {
  const [a, b] = [arrayTextCarried(left), arrayTextCarried(right)]
  if (!a || !b) return undefined
  expectSameEncoding(call, a.encoding, b.encoding)
  if (!a.collation || !b.collation)
    throw new UnansweredError(call, 'The collation of an array the server sent is not known.')
  const collation = argumentCollation('string comparison', [
    { collation: wholeCollation(a.collation) },
    { collation: wholeCollation(b.collation) },
  ] as unknown as TextArgument[])!
  if (!collation.deterministic)
    throw new UnansweredError(
      call,
      `The collation "${collation.name}" is not deterministic, so its equality is not that of the characters.`,
    )
  return collation
}

const compared = <T, Given>(
  type: EqualElementType<T, Given>,
  left: PgArray<T, DimensionCount>,
  right: PgArray<T, DimensionCount>,
  equality: boolean,
  element: (left: T, right: T) => number,
): number => {
  const plan = prepareArrayComparison(wrapped(type, left), wrapped(type, right), equality, true)
  const [a, b] = [arrayParts(left).elements, arrayParts(right).elements]
  let order: Int4Value = arrayComparisonInitial(plan)
  for (let index = 0; ; index++) {
    const at = makeInt4Value(index)
    if (!arrayComparisonContinues(plan, at, order)) break
    order = arrayComparisonPair(
      a[index] === null ? { kind: 'Null' } : arrayComparisonElementAt(plan, at, false),
      b[index] === null ? { kind: 'Null' } : arrayComparisonElementAt(plan, at, true),
      equality,
    )
    if (arrayPairRequiresScalar(order)) order = makeInt4Value(element(a[index] as T, b[index] as T))
  }
  const answer = finishArrayComparison(plan, order)
  if (answer.kind !== 'Value')
    throw new UnansweredError(
      equality ? 'array_eq' : 'btarraycmp',
      'The evaluator does not read an element.',
    )
  return answer.value
}

/**
 * Whether two arrays are equal, as the server's `=` tells: of the same dimensions, lower bounds included,
 * with equal elements, two NULL ones among them. It takes the arrays' element type, which must have
 * PostgreSQL's equality. Arrays of text of two encodings throw an `UnansweredError`.
 */
export const arrayEquals = <T, Given>(
  type: EqualElementType<T, Given>,
  left: PgArray<T, DimensionCount>,
  right: PgArray<T, DimensionCount>,
): boolean => {
  expectArrays('pg.arrayEquals', [left, right])
  comparedCollation('array_eq', left, right)
  return compared(type, left, right, true, (a, b) => (type.equals(a, b) ? 0 : 1)) === 0
}

const compareUnder = <T, Given>(
  type: OrderedElementType<T, Given>,
  left: PgArray<T, DimensionCount>,
  right: PgArray<T, DimensionCount>,
  collation: Collation | undefined,
): -1 | 0 | 1 => {
  const order = compared(type, left, right, false, (a, b) => type.compare(a, b, collation))
  return order < 0 ? -1 : order > 0 ? 1 : 0
}

/**
 * The server's order of two arrays, which compares element by element, a NULL one after every other, and
 * then the number of elements, the dimensions and their bounds. It takes the arrays' element type, which
 * must have PostgreSQL's order. Arrays of text are compared under the collation they carry, whose order
 * must be known: otherwise the call throws an `UnansweredError`.
 */
export const arrayCompare = <T, Given>(
  type: OrderedElementType<T, Given>,
  left: PgArray<T, DimensionCount>,
  right: PgArray<T, DimensionCount>,
): -1 | 0 | 1 => {
  expectArrays('pg.arrayCompare', [left, right])
  return compareUnder(type, left, right, comparedCollation('btarraycmp', left, right))
}

/** A string two arrays share exactly when they are equal, for a Map or a Set. */
export const arrayKey = <T, Given>(
  type: EqualElementType<T, Given>,
  value: PgArray<T, DimensionCount>,
): string => {
  expectArrays('pg.arrayKey', [value])
  comparedCollation('array_eq', value, value)
  return arrayText(arrayParts(value), type.delimiter, (element) =>
    quotedElement(type.key(element as T)),
  )
}

const unmodified = { ok: true, value: null } as const

// An array has the operators its elements have.
interface ArrayTypeConstructor {
  <T, Given>(
    type: OrderedElementType<T, Given>,
    dimensions?: readonly DimensionCount[],
  ): OrderedElementType<AnyPgArray<T>>
  <T, Given>(
    type: EqualElementType<T, Given>,
    dimensions?: readonly DimensionCount[],
  ): EqualElementType<AnyPgArray<T>>
  <T, Given>(
    type: ElementType<T, Given>,
    dimensions?: readonly DimensionCount[],
  ): ElementType<AnyPgArray<T>>
}

/**
 * The element type of a container whose elements are arrays, as a domain over an array type makes them. It
 * is given the type of the arrays' own elements and how many dimensions they may have.
 */
export const arrayType: ArrayTypeConstructor = (
  given: ElementType<any, any>,
  dimensions: readonly DimensionCount[] = [1],
): OrderedElementType<any> => {
  // The operators are read of a type that has them, as the result's type says.
  const type = given as OrderedElementType<unknown>
  // An array type's modifier is its elements'.
  const { modify } = type
  const modified =
    modify &&
    ((
      value: PgArray<unknown, DimensionCount>,
      settings: Settings,
    ): Result<PgArray<unknown, DimensionCount>, SqlError> => {
      const text = arrayTextCarried(value)
      const under = text?.encoding ? { ...settings, serverEncoding: text.encoding } : settings
      const { dimensions, elements } = arrayParts(value)
      const held: unknown[] = []
      for (const item of elements) {
        const element = item === null ? unmodified : modify(item, under)
        if (!element.ok) return element
        held.push(element.value)
      }
      return elements.every((item, index) => identical(item, held[index]))
        ? { ok: true, value }
        : { ok: true, value: arrayOfParts(codecOf(type), { dimensions, elements: held }, text) }
    })
  const made: OrderedElementType<PgArray<unknown, DimensionCount>> = {
    type: type.type + '[]',
    identity: type.identity + '[]',
    family: 41,
    // An array type has the delimiter of its elements' type.
    delimiter: type.delimiter,
    // Whether the word NULL in its text is a NULL element turns on a setting.
    session: true,
    check: (value, settings) => {
      if (
        !(value instanceof PgArray) ||
        (value.dimensionCount !== 0 && !dimensions.includes(value.dimensionCount))
      )
        throw new TypeError('An element of ' + type.type + '[][] is an array of ' + type.type)
      return modified ? modified(value, settings) : { ok: true, value }
    },
    parse: (text, settings) => parseArray(settings, type, text),
    modify: modified,
    wrap: (value) => arrayElementFromArray(wrapped(type, value)),
    equals: (left, right) => arrayEquals(type, left, right),
    key: (value) => arrayKey(type, value),
    // A container with a collation of its own compares its arrays under that one.
    compare: (left, right, collation) =>
      collation ? compareUnder(type, left, right, collation) : arrayCompare(type, left, right),
  }
  return made
}
