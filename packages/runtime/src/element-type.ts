import type { ArrayElementCodec } from './array.js'
import type { AnyComposite } from './composite.js'
import type { ArrayElement } from './evaluator/checkruntime/values.js'
import type { Collation } from './pg/collation.js'
import type { Result, SqlError } from './queryable.js'
import type { Multirange, Range, UncheckedMultirange, UncheckedRange } from './range.js'
import type { ServerEncoding, Settings } from './settings.js'

// What a container is told of the type of its elements: one constant for each type, which holds what a
// container does with an element and loads nothing of another type.

/**
 * The type of a container's elements. `Given` is what a constructor takes for an element, such as a plain
 * number for an int4, and `T` the element it holds.
 */
export interface ElementType<T, Given = T> extends Omit<ArrayElementCodec, 'read'> {
  /** The type's identity and its family, as the evaluator names them. */
  readonly identity: string
  readonly family: number
  /** The element of a value given for one, or the server's error refusing it. */
  readonly check: (value: Given, settings: Settings) => Result<T, SqlError>
  /** The element of a text, read as the type's own reader reads it. */
  readonly parse: (text: string, settings: Settings) => Result<T, SqlError>
  /**
   * The element an attribute's type modifier makes of one of the type, or the server's error refusing it: of a
   * type under a modifier, and of an array of one.
   */
  readonly modify?: Modify<T> | undefined
  /** The server's error refusing a NULL element, where the type is a domain that has one. */
  readonly checkNull?: (settings: Settings) => SqlError | undefined
  // The element's type, which tells the types of two elements apart at compile time.
  readonly element?: T
}

/**
 * The type of elements of any type. What it takes is `never`, and the second is the type of an enum without
 * labels, which has no element.
 */
export type AnyElementType = ElementType<any, never> | ElementType<never>

/** What a type modifier makes of a value, where a parameter is read. */
export type Modify<T> = (value: T, settings: Settings) => Result<T, SqlError>
/** The same of a modifier as the catalog has it. */
export type Modifier<T> = (value: T, typeMod: number, settings: Settings) => Result<T, SqlError>

/** The type of elements that have PostgreSQL's equality. */
export interface EqualElementType<T, Given = T> extends ElementType<T, Given> {
  /** The evaluator's form of an element. */
  readonly wrap: (value: T) => ArrayElement
  readonly equals: (left: T, right: T) => boolean
  readonly key: (value: T) => string
}

/** The type of elements that have PostgreSQL's order too. */
export interface OrderedElementType<T, Given = T> extends EqualElementType<T, Given> {
  readonly compare: (left: T, right: T, collation: Collation | undefined) => number
}

/** A type of text, whose elements' encoding and collation their container carries. */
export interface TextElementType<
  T extends string = string,
  Given = string,
> extends OrderedElementType<T, Given> {
  readonly collated: true
  /** The collation the type's values have where none is given. */
  readonly collation: Collation
}

/** What the type of a range is told of its subtype. */
interface RangeSubtype<Subtype> {
  /** The type of the bounds. */
  readonly bound: Subtype
  /** The collation the bounds are ordered under, where the subtype has one: the range type's own. */
  readonly collation?: Collation | undefined
}

/**
 * The type of a range whose bounds are ordered here. A constructor takes `Given` for a bound, such as a plain
 * number for an int4, and the range holds a `B`. `N` is the range type's name.
 */
export interface RangeType<B, N extends string, Given = B>
  extends OrderedElementType<Range<B, N>>, RangeSubtype<OrderedElementType<B, Given>> {
  readonly type: N
  /**
   * The value after a bound's, by which a type with a canonical function writes an exclusive lower bound and
   * an inclusive upper one the other way; null after one that has none.
   */
  readonly next?: ((value: B) => Result<B | null, SqlError>) | undefined
}

/** The type of the multirange of such a range type. */
export interface MultirangeType<B, N extends string, Given = B> extends OrderedElementType<
  Multirange<B, N>
> {
  readonly range: RangeType<B, N, Given>
  readonly bound: OrderedElementType<B, Given>
}

/** The type of a range whose bounds only the server orders, which has no operators. */
export interface UncheckedRangeType<B, N extends string, Given = B>
  extends ElementType<UncheckedRange<B, N>>, RangeSubtype<ElementType<B, Given>> {
  readonly type: N
}

/** The type of the multirange of such a range type. */
export interface UncheckedMultirangeType<B, N extends string, Given = B> extends ElementType<
  UncheckedMultirange<B, N>
> {
  readonly range: UncheckedRangeType<B, N, Given>
  readonly bound: ElementType<B, Given>
}

/** A field of a composite type, in the type's order. */
export interface CompositeTypeField {
  readonly name: string
  readonly type: AnyElementType
  /** The collation of the field, where its type has one and the field another. */
  readonly collation?: Collation | undefined
}

/** The type of a composite, whose fields' types may have no equality. */
export interface CompositeType<T extends AnyComposite> extends ElementType<T> {
  readonly fields: readonly CompositeTypeField[]
}
/** The type of a composite each of whose fields' types has PostgreSQL's equality. */
export interface EqualCompositeType<T extends AnyComposite>
  extends EqualElementType<T>, Pick<CompositeType<T>, 'fields'> {}
/** The type of a composite each of whose fields' types has PostgreSQL's order too. */
export interface OrderedCompositeType<T extends AnyComposite>
  extends OrderedElementType<T>, Pick<CompositeType<T>, 'fields'> {}

/** What the type of a domain's values has beside that of its base's: the domain's constructor. */
interface Constructed<T, Given> {
  /**
   * The value the domain holds of what is given for one of the type beneath it, or the server's error refusing it. It throws where a
   * check that the server meets before a refusal is not decided here.
   */
  readonly construct: (value: Given, settings: Settings) => Result<T, SqlError>
}

/** The type of a domain, whose constructor takes the `Given` of the type beneath every domain it is over. */
export interface DomainType<T, Given> extends ElementType<T>, Constructed<T, Given> {}
/** The type of a domain whose values have PostgreSQL's equality. */
export interface EqualDomainType<T, Given> extends EqualElementType<T>, Constructed<T, Given> {}
/** The type of a domain whose values have PostgreSQL's order too. */
export interface OrderedDomainType<T, Given> extends OrderedElementType<T>, Constructed<T, Given> {}
/** The type of a domain over text. */
export interface TextDomainType<T extends string, Given = string>
  extends TextElementType<T, T>, Constructed<T, Given> {}

/** What a container of text carries. */
export interface CarriedText {
  readonly encoding: ServerEncoding
  readonly collation: Collation
}

/** The methods a value's class has where its type has the operators. */
interface Equal<T> {
  equals(other: T): boolean
  key(): string
}
interface Ordered<T> extends Equal<T> {
  compare(other: T): number
}

type Parts<T> = Pick<ElementType<T>, 'identity' | 'family' | 'parse'> &
  Partial<Pick<ElementType<T>, 'delimiter' | 'session' | 'print'>> & {
    readonly type: string
    readonly is: (value: unknown) => boolean
  }

type EqualParts<T> = Parts<T> & Pick<EqualElementType<T>, 'wrap'>

/** The element type of a class whose values are valid as they are. */
export const valueElementType = <T>({ is, ...parts }: Parts<T>): ElementType<T> => ({
  delimiter: ',',
  session: false,
  ...parts,
  check: (value) => {
    if (!is(value))
      throw new TypeError('An element of ' + parts.type + '[] is a value of that type')
    return { ok: true, value }
  },
})

/** The same of a class whose values are equal by its method. */
export const equalElementType = <T extends Equal<T>>({
  wrap,
  ...parts
}: EqualParts<T>): EqualElementType<T> => ({
  ...valueElementType(parts),
  wrap,
  equals: (left, right) => left.equals(right),
  key: (value) => value.key(),
})

/** The same of a class whose values its method orders. */
export const orderedElementType = <T extends Ordered<T>>(
  parts: EqualParts<T>,
): OrderedElementType<T> => ({
  ...equalElementType(parts),
  compare: (left, right) => left.compare(right),
})
