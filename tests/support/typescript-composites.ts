import type { AnyComposite } from '../../packages/runtime/src/composite.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// Composites as suites write them, objects of their fields, and the values generated TypeScript takes for
// them. No constructor has checked the ones made here, so that a suite may give one that is refused.

type Runtime = typeof import('../../packages/runtime/src/composite.js')
const runtime = (await import(typescriptRuntimeModule('composite'))) as Runtime
const { printComposite } = (await import(
  typescriptRuntimeModule('container-text')
)) as typeof import('../../packages/runtime/src/container-text.js')

type FieldConversion = (value: unknown, name: string) => unknown

/** Whether a value is a composite, of any type. */
export const isComposite = (value: unknown): value is AnyComposite =>
  runtime.compositeHeld(value) !== undefined

/** What a composite holds of its type. */
export const compositeType = (value: AnyComposite) => runtime.compositeHeld(value)!.codec

/** The composite of a type, named with its schema, whose fields left out are NULL. */
export const compositeOf = (
  type: string,
  names: readonly string[],
  fields: object,
  convert: FieldConversion = (value) => value,
): AnyComposite => {
  const values = names.map((name) =>
    Object.hasOwn(fields, name) ? convert(Reflect.get(fields, name), name) : null,
  )
  return runtime.compositeOfValues(
    { type, fields: names.map((name, index) => ({ name, print: printerOf([values[index]]) })) },
    values,
  )
}

/** What prints the elements of a container that holds composites, which have no text of their own. */
export const printerOf = (items: readonly unknown[]): ((value: unknown) => string) | undefined =>
  items.some(isComposite) ? printComposite : undefined

/**
 * A maker of the composites of a suite's types, each given with its fields' names in order: an object some of
 * whose fields are given is of the first type that has them all, and any other object is of none.
 */
export const compositesOf =
  (types: Readonly<Record<string, readonly string[]>>) =>
  (fields: object, convert?: FieldConversion): AnyComposite | undefined => {
    const keys = Object.keys(fields)
    if (
      keys.length === 0 ||
      Object.getPrototypeOf(fields) !== Object.prototype ||
      isComposite(fields)
    )
      return undefined
    const found = Object.entries(types).find(([, names]) =>
      keys.every((key) => names.includes(key)),
    )
    return found && compositeOf(...found, fields, convert)
  }

export type CompositeMaker = ReturnType<typeof compositesOf>
