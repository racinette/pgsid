import { compositeHeld } from './composite.js'
import { heldForm, type HeldForms } from './held-form.js'
import type { CollationParts } from './pg/collation.js'
import type { ServerEncoding, Settings } from './settings.js'

// The class of arrays, and what makes and reads one within the package. It loads nothing of the
// evaluator, so that a program that reads and sends arrays bundles none of it.

/** A dimension of an array: the subscript of its first element, and how many elements it has. */
export interface ArrayDimension {
  readonly lower: number
  readonly length: number
}

/** How many dimensions an array can be declared to have. */
export type DimensionCount = 1 | 2 | 3 | 4 | 5 | 6

/** A list of elements nested as deep as the array has dimensions. */
export type ArrayList<T, D extends DimensionCount> = D extends 1
  ? (T | null)[]
  : D extends 2
    ? (T | null)[][]
    : D extends 3
      ? (T | null)[][][]
      : D extends 4
        ? (T | null)[][][][]
        : D extends 5
          ? (T | null)[][][][][]
          : (T | null)[][][][][][]

type Subscripts<D extends DimensionCount> = D extends 1
  ? [number]
  : D extends 2
    ? [number, number]
    : D extends 3
      ? [number, number, number]
      : D extends 4
        ? [number, number, number, number]
        : D extends 5
          ? [number, number, number, number, number]
          : [number, number, number, number, number, number]

/** What an array knows of its element type to read, print and send its elements. */
export interface ArrayElementCodec {
  /** The element type's SQL name. */
  readonly type: string
  /** What separates two elements in the text of an array of the type. */
  readonly delimiter: string
  /** Whether a setting of the session changes how the server writes or reads the text of an element. */
  readonly session: boolean
  /** An element of the text the server wrote for it. */
  readonly read: (text: string) => unknown
  /** The canonical text of an element, where it is not the one the element's own value tells. */
  readonly print?: ((value: unknown) => string) | undefined
}

/** What an array of text carries once for all its elements. */
export interface ArrayText {
  readonly encoding: ServerEncoding | undefined
  /** Undefined where an array was read from an output whose collation is not known. */
  readonly collation: ArrayCollation | undefined
}

/**
 * What text the server sent carries: the encoding of the settings, and the collation given, whose parts
 * the settings tell where it is the database's default.
 */
export const textCarried = (
  settings: Settings | undefined,
  collation: ArrayCollation | undefined,
): ArrayText => ({
  encoding: settings?.serverEncoding,
  collation: collation?.isDefault
    ? {
        ...collation,
        order: settings?.defaultCollation ?? null,
        characterType: settings?.defaultCtype ?? null,
        regexCharacterProfile: settings?.regexCharacterProfile ?? null,
      }
    : collation?.order
      ? { regexCharacterProfile: settings?.regexCharacterProfile ?? null, ...collation }
      : collation,
})

/** A collation, whose parts are left out where it is `C` or one not implemented here. */
export type ArrayCollation = CollationParts

/** An array's dimensions, and its elements with the last dimension varying fastest. */
export interface ArrayParts {
  readonly dimensions: readonly ArrayDimension[]
  readonly elements: readonly unknown[]
}

interface Held {
  readonly codec: ArrayElementCodec
  readonly text: ArrayText | undefined
  // The number of dimensions, which reading the server's text tells before any element is read.
  readonly count: number
  // The server's text, of which the parts are made when first needed.
  readonly sent: string | undefined
  parts: ArrayParts | undefined
  // The evaluator's forms of the value, by what made them.
  forms: HeldForms | undefined
}

// An element as it is given out. Bytes are the one element that can be changed in place, so they are
// copied: a container never holds a value other than the one a check has read.
export const given = (value: unknown): unknown =>
  value instanceof Uint8Array ? new Uint8Array(value) : value

const making = /* @__PURE__ */ Symbol('pgsid.array')
let heldBy: (value: PgArray<unknown, DimensionCount>) => Held
let made: (held: Held) => PgArray<unknown, DimensionCount>

/**
 * A PostgreSQL array, whose type declares how many dimensions it has: a value has that many, or none
 * where it is empty. Its constructor is private: `pg.array` makes one from a list, nested as deep as the
 * array has dimensions, `pg.arrayOf` from dimensions and a flat list, and `pg.parseArray` from text. It is
 * frozen. `null` is an element that is NULL.
 *
 * `pg.arrayEquals`, `pg.arrayCompare` and `pg.arrayKey` compare arrays whose element type has the
 * operators.
 */
export class PgArray<T, D extends DimensionCount> {
  declare private readonly elementType: T
  readonly #held: Held
  private constructor(token: symbol, held: Held) {
    if (token !== making) throw new TypeError('An array is made by pg.array')
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldBy = (value) => value.#held
    made = (held) => new PgArray(making, held)
  }
  /** Each dimension's lower bound and length; none for the empty array. */
  get dimensions(): readonly ArrayDimension[] {
    return partsOf(this.#held).dimensions
  }
  /** The number of dimensions, 0 for the empty array. */
  get dimensionCount(): D | 0 {
    return this.#held.count as D | 0
  }
  /** The elements in a new list, nested as deep as the array has dimensions; its indexes start at 0. */
  toList(): ArrayList<T, D> {
    const { dimensions, elements } = partsOf(this.#held)
    let lists: unknown[] = elements.map(given)
    for (const { length } of dimensions.slice(1).reverse())
      lists = Array.from({ length: lists.length / length }, (_, index) =>
        lists.slice(index * length, (index + 1) * length),
      )
    return lists as ArrayList<T, D>
  }
  /**
   * The element at PostgreSQL's subscripts, which start at each dimension's lower bound. A subscript
   * outside the array gives null, as a NULL element does.
   */
  at(...subscripts: Subscripts<D>): T | null {
    const { dimensions, elements } = partsOf(this.#held)
    if (subscripts.length !== dimensions.length) return null
    let place = 0
    for (const [axis, { lower, length }] of dimensions.entries()) {
      const offset = (subscripts as readonly number[])[axis]! - lower
      if (!Number.isInteger(offset) || offset < 0 || offset >= length) return null
      place = place * length + offset
    }
    return given(elements[place]) as T | null
  }
  /**
   * PostgreSQL's array syntax over each element's own text: `{1,NULL,3}`, or `[0:1]={1,2}` where a lower
   * bound is not 1. It does not turn on a setting of a session.
   */
  toString(): string {
    const { codec } = this.#held
    return arrayText(partsOf(this.#held), codec.delimiter, (value) => {
      const text = elementText(codec, value)
      return /^null$|^$|["\\{} \t\n\r\v\f]/iu.test(text) || text.includes(codec.delimiter)
        ? quotedElement(text)
        : text
    })
  }
  /** An array is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the dimensions are the same and each element is the other array's, not merely equal to it. */
  isIdentical(other: PgArray<T, D>): boolean {
    if (!(other instanceof PgArray)) throw new TypeError('An array is compared with an array')
    const left = partsOf(this.#held)
    const right = partsOf(other.#held)
    return (
      left.dimensions.length === right.dimensions.length &&
      left.dimensions.every(({ lower, length }, axis) => {
        const against = right.dimensions[axis]!
        return lower === against.lower && length === against.length
      }) &&
      left.elements.every((value, index) => identical(value, right.elements[index]))
    )
  }
  [Symbol.toPrimitive](hint: string): string {
    // Comparison operators would act on the text, which orders elements by their characters.
    if (hint !== 'string') throw new TypeError('An array has no operators')
    return this.toString()
  }
}

/** Whether two values of one type are the same value, where equality may hold of values that differ. */
export function identical(left: unknown, right: unknown): boolean {
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null)
    return Object.is(left, right)
  if (left instanceof Uint8Array)
    return (
      right instanceof Uint8Array &&
      left.length === right.length &&
      left.every((byte, index) => byte === right[index])
    )
  // A field of a composite may be named as a method is, so its type tells it from every other value.
  const [composite, against] = [compositeHeld(left), compositeHeld(right)]
  if (composite || against)
    return (
      composite?.codec.type === against?.codec.type &&
      composite!.values.every((value, index) => identical(value, against!.values[index]))
    )
  const own = left as {
    readonly isIdentical?: (other: unknown) => boolean
    readonly equals?: (other: unknown) => boolean
  }
  if (typeof own.isIdentical === 'function') return own.isIdentical(right)
  if (typeof own.equals === 'function') return own.equals(right)
  // A class whose equal values are the same prints them alike.
  if (left.toString !== Object.prototype.toString && !Array.isArray(left))
    return String(left) === String(right)
  throw new TypeError('A container holds a value of no type it is told of')
}

/** An element's canonical text. */
export function elementText(
  { type, print }: Pick<ArrayElementCodec, 'type' | 'print'>,
  value: unknown,
): string {
  if (print) return print(value)
  if (typeof value === 'boolean') return value ? 't' : 'f'
  if (value instanceof Uint8Array)
    return '\\x' + Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (typeof value !== 'object' || value === null || value.toString !== Object.prototype.toString)
    return String(value)
  throw new TypeError('A container of ' + type + ' holds a value of another type')
}

/** An element's text in quotes, as an array's text has one that needs them. */
export const quotedElement = (text: string): string => '"' + text.replace(/["\\]/gu, '\\$&') + '"'

/** An array's text over the text each present element is given, which is written as it is. */
export function arrayText(
  { dimensions, elements }: ArrayParts,
  delimiter: string,
  element: (value: unknown) => string,
): string {
  if (dimensions.length === 0) return '{}'
  let items = elements.map((value) => (value === null ? 'NULL' : element(value)))
  for (const { length } of [...dimensions].reverse())
    items = Array.from(
      { length: items.length / length },
      (_, index) => '{' + items.slice(index * length, (index + 1) * length).join(delimiter) + '}',
    )
  return dimensions.every(({ lower }) => lower === 1)
    ? items[0]!
    : dimensions
        .map(({ lower, length }) => '[' + lower + ':' + (lower + length - 1) + ']')
        .join('') +
        '=' +
        items[0]!
}

/** The parts of the empty array. */
export const emptyParts: ArrayParts = /* @__PURE__ */ Object.freeze({
  dimensions: [],
  elements: [],
})

// Where the braces of the server's text begin, after the bounds it writes where one is not 1.
const bodyStart = (text: string): number => (text.startsWith('[') ? text.indexOf('=') + 1 : 0)

/** The number of dimensions the server's text has, which is a fault where it opens none. */
export function sentDimensionCount(text: string): number {
  const start = bodyStart(text)
  let count = 0
  while (text[start + count] === '{') count++
  if (count === 0) throw new TypeError('The server sent text that is no array')
  return text[start + count] === '}' ? 0 : count
}

const malformed = (codec: ArrayElementCodec): never => {
  throw new TypeError('The server sent a malformed ' + codec.type + '[]')
}

// The parts of the server's text. Text the server does not write is a fault, not a value refused.
function readParts(codec: ArrayElementCodec, text: string, count: number): ArrayParts {
  if (count === 0) return text.slice(bodyStart(text)) === '{}' ? emptyParts : malformed(codec)
  const start = bodyStart(text)
  const bounds = [...text.slice(0, start).matchAll(/\[(-?\d+):(-?\d+)\]/gu)]
  if (start > 0 && bounds.length !== count) malformed(codec)
  const elements: unknown[] = []
  const lengths: (number | undefined)[] = Array.from({ length: count }, () => undefined)
  let index = start
  const list = (level: number): void => {
    if (text[index++] !== '{') malformed(codec)
    let length = 0
    for (;;) {
      if (level + 1 < count) list(level + 1)
      else if (text[index] === '"') {
        let item = ''
        for (index++; text[index] !== '"'; index++) {
          if (index >= text.length) malformed(codec)
          item += text[index] === '\\' ? text[++index] : text[index]
        }
        index++
        elements.push(codec.read(item))
      } else {
        const from = index
        while (text[index] !== codec.delimiter && text[index] !== '}')
          if (text[index] === '{' || ++index > text.length) malformed(codec)
        if (index === from) malformed(codec)
        const item = text.slice(from, index)
        elements.push(item === 'NULL' ? null : codec.read(item))
      }
      length++
      const next = text[index++]
      if (next === '}') break
      if (next !== codec.delimiter) malformed(codec)
    }
    lengths[level] ??= length
    if (lengths[level] !== length) malformed(codec)
  }
  list(0)
  if (index !== text.length) malformed(codec)
  return {
    dimensions: Object.freeze(
      lengths.map((length, axis) => {
        const lower = start > 0 ? Number(bounds[axis]![1]) : 1
        if (start > 0 && Number(bounds[axis]![2]) !== lower + length! - 1) malformed(codec)
        return Object.freeze({ lower, length: length! })
      }),
    ),
    elements,
  }
}

const partsOf = (held: Held): ArrayParts =>
  (held.parts ??= readParts(held.codec, held.sent!, held.count))

/** The array of its parts, which are valid. */
export const arrayOfParts = (
  codec: ArrayElementCodec,
  parts: ArrayParts,
  text?: ArrayText,
): PgArray<unknown, DimensionCount> =>
  made({
    codec,
    text,
    count: parts.dimensions.length,
    sent: undefined,
    parts,
    forms: undefined,
  })

/** The array of the text the server sent, of which nothing but the number of dimensions is read. */
export const arrayOfSent = (
  codec: ArrayElementCodec,
  sent: string,
  count: number,
  text?: ArrayText,
): PgArray<unknown, DimensionCount> =>
  made({ codec, text, count, sent, parts: undefined, forms: undefined })

type AnyArray = PgArray<unknown, DimensionCount>

/** An array's parts, its element type's codec, the text it was read from, and what its text carries. */
export const arrayParts = (value: AnyArray): ArrayParts => partsOf(heldBy(value))
export const arrayCodec = (value: AnyArray): ArrayElementCodec => heldBy(value).codec
export const arraySent = (value: AnyArray): string | undefined => heldBy(value).sent
export const arrayTextCarried = (value: AnyArray): ArrayText | undefined => heldBy(value).text

/** The evaluator's form of an array, made once for each maker. */
export function arrayForm<Form>(
  value: AnyArray,
  maker: unknown,
  under: unknown,
  make: () => { readonly form: Form; readonly kept: boolean },
): Form {
  return heldForm(heldBy(value), maker, under, make)
}
