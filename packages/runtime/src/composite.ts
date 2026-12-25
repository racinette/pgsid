import type { ArrayElementCodec, ArrayText } from './array.js'
import { heldForm, type HeldForms } from './held-form.js'

// The values of a project's composite types and of its relations' row types, and what makes and reads one
// within the package. A value is a frozen object of its fields and of nothing else, since a field may have
// any name, so what it holds beside them is found by the object. It loads nothing of the evaluator, so that
// a program that reads and sends composites bundles none of it.

/** The key of a composite's brand, which no value holds. */
export declare const compositeBrand: unique symbol

/**
 * A value of a composite type: an object of its fields, each of which may be null. `Name` is the type's
 * name, so that two types of the same fields are two types. Only the constructor of the type makes one, such
 * as `app.address` of the type `app.address`, and it is frozen.
 */
export type Composite<Fields extends object, Name extends string> = {
  readonly [Field in keyof Fields]: Fields[Field] | null
} & CompositeBrand<Name>

/**
 * What tells a composite type from another of the same fields. It has a name because a declaration written for
 * a value of the type must name it.
 */
export interface CompositeBrand<Name extends string> {
  readonly [compositeBrand]: { readonly [Type in Name]: true }
}

/** The value of any composite type. */
export interface AnyComposite {
  readonly [compositeBrand]: object
}

/** The fields a composite is made of. */
export type CompositeFields<Value extends AnyComposite> = {
  readonly [Field in Exclude<keyof Value, typeof compositeBrand>]: Value[Field]
}

/** What a composite knows of its type to print its fields. */
export interface CompositeCodec {
  /** The composite type's SQL name. */
  readonly type: string
  readonly fields: readonly CompositeFieldCodec[]
}
export interface CompositeFieldCodec {
  readonly name: string
  readonly print?: ArrayElementCodec['print']
}

/** What a composite of text carries once for its fields: the collation is the database's default. */
export type CompositeText = ArrayText

interface Held {
  readonly codec: CompositeCodec
  /** The fields in the type's order, of which an absent one is null. */
  readonly values: readonly unknown[]
  readonly text: CompositeText | undefined
  forms: HeldForms | undefined
}

const holding = /* @__PURE__ */ new WeakMap<object, Held>()

const heldBy = (value: unknown): Held | undefined =>
  typeof value === 'object' && value !== null ? holding.get(value) : undefined

/** What a composite holds beside its public fields, or nothing of any other value. */
export const compositeHeld = (value: unknown): Omit<Held, 'forms'> | undefined => heldBy(value)

/** Whether a value is of the composite type of a name. */
export const isComposite = (value: unknown, type: string): value is AnyComposite =>
  heldBy(value)?.codec.type === type

/** The composite of its fields' values, which are those of a value of its type. */
export function compositeOfValues(
  codec: CompositeCodec,
  values: readonly unknown[],
  text?: CompositeText,
): AnyComposite {
  const made: object = {}
  for (const [index, { name }] of codec.fields.entries()) {
    const value = values[index]
    // Bytes can be changed in place, so each reading of the field gives a copy.
    Object.defineProperty(
      made,
      name,
      value instanceof Uint8Array
        ? { enumerable: true, get: () => new Uint8Array(value) }
        : { enumerable: true, value },
    )
  }
  Object.freeze(made)
  holding.set(made, { codec, values, text, forms: undefined })
  return made as AnyComposite
}

/** The evaluator's form of a composite, made once for each maker. */
export const compositeForm = <Form>(
  value: AnyComposite,
  maker: unknown,
  under: unknown,
  make: () => { readonly form: Form; readonly kept: boolean },
): Form => heldForm(heldBy(value)!, maker, under, make)
