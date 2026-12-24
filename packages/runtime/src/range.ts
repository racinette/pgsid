import {
  elementText,
  given,
  identical,
  type ArrayCollation,
  type ArrayElementCodec,
} from './array.js'
import { heldForm, type HeldForms } from './held-form.js'
import type { ServerEncoding } from './settings.js'

// The classes of ranges and multiranges, and what makes and reads one within the package. It loads
// nothing of the evaluator, so that a program that reads and sends ranges bundles none of it.

/** Whether each bound of a range is inclusive, `[` and `]`, or exclusive, `(` and `)`. */
export type RangeBounds = '[)' | '[]' | '(]' | '()'

/** What a range knows of its type to print and send its bounds. */
export interface RangeCodec {
  /** The range type's SQL name. */
  readonly type: string
  readonly bound: Omit<ArrayElementCodec, 'read' | 'delimiter'>
}

/** What a range of text carries once for its bounds. */
export interface RangeText {
  readonly encoding: ServerEncoding | undefined
  /** Undefined where a range was read from an output whose collation is not known. */
  readonly collation: ArrayCollation | undefined
}

/** A range's bounds, of which an absent one is unbounded, and its flags; the empty range has neither. */
export interface RangeParts {
  readonly empty: boolean
  readonly lower: unknown
  readonly upper: unknown
  readonly lowerInclusive: boolean
  readonly upperInclusive: boolean
}

interface Held<Parts> {
  readonly codec: RangeCodec
  readonly parts: Parts
  readonly text: RangeText | undefined
  // The text the server sent the value as.
  readonly sent: string | undefined
  forms: HeldForms | undefined
}

export type AnyRange = RangeValue<unknown, string>
export type AnyMultirange = MultirangeValue<AnyRange>
type HeldRange = Held<RangeParts>
type HeldMultirange = Held<readonly AnyRange[]>

const making = /* @__PURE__ */ Symbol('pgsid.range')
const expectMaking = (token: symbol): void => {
  if (token !== making)
    throw new TypeError('A range is made by the constructor of its type, such as pg.int4range')
}
let heldByRange: (value: AnyRange) => HeldRange
let heldByMultirange: (value: AnyMultirange) => HeldMultirange

// PostgreSQL's text of a range over the text each present bound is given.
export const rangeText = (
  { empty, lower, upper, lowerInclusive, upperInclusive }: RangeParts,
  bound: (value: unknown) => string,
): string =>
  empty
    ? 'empty'
    : (lowerInclusive ? '[' : '(') +
      (lower === null ? '' : bound(lower)) +
      ',' +
      (upper === null ? '' : bound(upper)) +
      (upperInclusive ? ']' : ')')

const quotedBound = (text: string): string =>
  /^$|["\\()[\], \t\n\r\v\f]/u.test(text) ? '"' + text.replace(/["\\]/gu, '$&$&') + '"' : text

const operators = (hint: string, name: string): void => {
  // Comparison operators would act on the text, which orders values by their characters.
  if (hint !== 'string') throw new TypeError('A ' + name + ' has no operators')
}

/** What every range has. */
abstract class RangeValue<B, N extends string> {
  /**
   * The range type, which tells ranges over one subtype apart at compile time. A declaration file gives the
   * type of a protected member and none of a private one.
   */
  declare protected readonly rangeType: N
  readonly #held: HeldRange
  protected constructor(token: symbol, held: HeldRange) {
    expectMaking(token)
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldByRange = (value) => value.#held
  }
  /** Whether this is the empty range, which has no bounds. */
  get isEmpty(): boolean {
    return this.#held.parts.empty
  }
  /** The lower bound, or null where the range is unbounded below or empty. */
  get lower(): B | null {
    return given(this.#held.parts.lower) as B | null
  }
  /** The upper bound, or null where the range is unbounded above or empty. */
  get upper(): B | null {
    return given(this.#held.parts.upper) as B | null
  }
  /** Whether the lower bound is in the range; false where it is absent. */
  get lowerInclusive(): boolean {
    return this.#held.parts.lowerInclusive
  }
  /** Whether the upper bound is in the range; false where it is absent. */
  get upperInclusive(): boolean {
    return this.#held.parts.upperInclusive
  }
  /**
   * PostgreSQL's range syntax over each bound's own text: `[1,5)`, `(,5]` or `empty`. It does not turn on
   * a setting of a session.
   */
  toString(): string {
    const { codec, parts } = this.#held
    return rangeText(parts, (value) => quotedBound(elementText(codec.bound, value)))
  }
  /** A range is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether the flags are the same and each bound is the other range's, not merely equal to it. */
  isIdentical(other: this): boolean {
    if (!(other instanceof RangeValue)) throw new TypeError('A range is compared with a range')
    const [left, right] = [this.#held.parts, heldByRange(other).parts]
    return (
      left.empty === right.empty &&
      left.lowerInclusive === right.lowerInclusive &&
      left.upperInclusive === right.upperInclusive &&
      identical(left.lower, right.lower) &&
      identical(left.upper, right.upper)
    )
  }
  [Symbol.toPrimitive](hint: string): string {
    operators(hint, 'range')
    return this.toString()
  }
}

/** What every multirange has. */
abstract class MultirangeValue<R extends AnyRange> {
  readonly #held: HeldMultirange
  protected constructor(token: symbol, held: HeldMultirange) {
    expectMaking(token)
    this.#held = held
    Object.freeze(this)
  }
  static {
    heldByMultirange = (value) => value.#held
  }
  /** The ranges, in a frozen list. */
  get ranges(): readonly R[] {
    return this.#held.parts as readonly R[]
  }
  /** Whether there are no ranges. */
  get isEmpty(): boolean {
    return this.#held.parts.length === 0
  }
  /** PostgreSQL's multirange syntax, `{[1,3),[5,7)}`, which does not turn on a setting of a session. */
  toString(): string {
    return '{' + this.#held.parts.join(',') + '}'
  }
  /** A multirange is a JSON string of its text. */
  toJSON(): string {
    return this.toString()
  }
  /** Whether each range is identical to the other multirange's. */
  isIdentical(other: this): boolean {
    if (!(other instanceof MultirangeValue))
      throw new TypeError('A multirange is compared with a multirange')
    const [left, right] = [this.#held.parts, heldByMultirange(other).parts]
    return (
      left.length === right.length &&
      left.every((range, index) => range.isIdentical(right[index]! as never))
    )
  }
  [Symbol.toPrimitive](hint: string): string {
    operators(hint, 'multirange')
    return this.toString()
  }
}

let madeRange: (held: HeldRange, unchecked: boolean) => AnyRange
let madeMultirange: (held: HeldMultirange, unchecked: boolean) => AnyMultirange

/**
 * A range over a subtype `B`, in the form the server stores it: `pg.int4range(1, 5, '[]')` is `[1,6)`.
 * `N` names its range type, so that ranges of two types over one subtype are two types. Its constructor is
 * private: `pg.int4range` makes an int4range, `pg.parseInt4range` reads one, and `pg.int4rangeEmpty` is the
 * empty one. It is frozen.
 *
 * `pg.rangeEquals`, `pg.rangeCompare` and `pg.rangeKey` compare ranges, given their type, such as
 * `pg.int4rangeType`.
 */
export class Range<B, N extends string> extends RangeValue<B, N> {
  declare private readonly checked: true
  private constructor(token: symbol, held: HeldRange) {
    super(token, held)
  }
  static {
    madeRange = (held, unchecked) =>
      unchecked ? madeUncheckedRange(held) : new Range<unknown, string>(making, held)
  }
}

/**
 * A multirange over a subtype `B`, whose ranges are sorted, are not empty and do not touch one another. `N`
 * names the type of its ranges. `pg.int4multirange` makes one from int4ranges. It is frozen.
 *
 * `pg.multirangeEquals`, `pg.multirangeCompare` and `pg.multirangeKey` compare multiranges, given their type,
 * such as `pg.int4multirangeType`.
 */
export class Multirange<B, N extends string> extends MultirangeValue<Range<B, N>> {
  declare private readonly checked: true
  private constructor(token: symbol, held: HeldMultirange) {
    super(token, held)
  }
  static {
    madeMultirange = (held, unchecked) =>
      unchecked ? madeUncheckedMultirange(held) : new Multirange<unknown, string>(making, held)
  }
}

let madeUncheckedRange: (held: HeldRange) => AnyRange
let madeUncheckedMultirange: (held: HeldMultirange) => AnyMultirange

/**
 * A range whose bounds only the server can order or bring to the form it stores. One made here holds its
 * bounds and flags as they were given, and the server checks it when it is sent: `(a,a)` is not `isEmpty`
 * although the server stores the empty range for it. It has no operators.
 */
export class UncheckedRange<B, N extends string> extends RangeValue<B, N> {
  declare private readonly checked: false
  private constructor(token: symbol, held: HeldRange) {
    super(token, held)
  }
  static {
    madeUncheckedRange = (held) => new UncheckedRange<unknown, string>(making, held)
  }
}

/** A multirange of such ranges. One made here holds them as they were given, in the order given. */
export class UncheckedMultirange<B, N extends string> extends MultirangeValue<
  UncheckedRange<B, N>
> {
  declare private readonly checked: false
  private constructor(token: symbol, held: HeldMultirange) {
    super(token, held)
  }
  static {
    madeUncheckedMultirange = (held) => new UncheckedMultirange<unknown, string>(making, held)
  }
}

/** The parts of the empty range. */
export const emptyRangeParts: RangeParts = /* @__PURE__ */ Object.freeze({
  empty: true,
  lower: null,
  upper: null,
  lowerInclusive: false,
  upperInclusive: false,
})

interface Making {
  readonly unchecked?: boolean | undefined
  readonly text?: RangeText | undefined
  readonly sent?: string | undefined
}

/** The range of its parts, which are those of a value of its type. Bytes given as a bound are copied. */
export const rangeOfParts = (
  codec: RangeCodec,
  { empty, lower, upper, lowerInclusive, upperInclusive }: RangeParts,
  { unchecked = false, text, sent }: Making = {},
): AnyRange =>
  madeRange(
    {
      codec,
      parts: { empty, lower: given(lower), upper: given(upper), lowerInclusive, upperInclusive },
      text,
      sent,
      forms: undefined,
    },
    unchecked,
  )

/** The multirange of its ranges, which are those of a value of its type. */
export const multirangeOfRanges = (
  codec: RangeCodec,
  ranges: readonly AnyRange[],
  { unchecked = false, text, sent }: Making = {},
): AnyMultirange =>
  madeMultirange(
    { codec, parts: Object.freeze([...ranges]), text, sent, forms: undefined },
    unchecked,
  )

export const isRange = (value: unknown): value is AnyRange => value instanceof RangeValue
export const isMultirange = (value: unknown): value is AnyMultirange =>
  value instanceof MultirangeValue

/** What a range or a multirange holds beside its public parts. */
export const rangeParts = (value: AnyRange): RangeParts => heldByRange(value).parts
export const rangeHeld = (value: AnyRange): Omit<HeldRange, 'forms'> => heldByRange(value)
export const multirangeHeld = (value: AnyMultirange): Omit<HeldMultirange, 'forms'> =>
  heldByMultirange(value)

/** The evaluator's form of a range or a multirange, made once for each maker. */
export const rangeForm = <Form>(
  value: AnyRange | AnyMultirange,
  maker: unknown,
  under: unknown,
  make: () => { readonly form: Form; readonly kept: boolean },
): Form =>
  heldForm(isRange(value) ? heldByRange(value) : heldByMultirange(value), maker, under, make)
