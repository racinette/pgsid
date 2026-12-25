import type { OrderedElementType } from '../element-type.js'
import { arrayElementFromEnum, makeEnumValue } from '../evaluator/checkruntime/values.js'
import { enumCmpHjt6 } from '../evaluator/pg_catalog/enumeration.js'
import { scalarEnumFromText } from '../evaluator/pg_catalog/scalar_input.js'
import type { Result, SqlError } from '../queryable.js'
import { wrapText } from '../wraps.js'
import { evaluated } from './refusal.js'

// What an enum's constants, reader and order do, told the type's labels in its order: one implementation for
// every enum, of which generated modules make each type's own. Each takes the enum's type as `E`, which has no
// value: a label is its text at run time.

/** The type of an enum's labels, in the type's order. */
export interface EnumType<E extends string> extends OrderedElementType<E> {
  readonly type: string
  readonly labels: readonly `${E}`[]
}

/** The constants of an enum: each of its labels, under itself. */
export type EnumLabels<E extends string> = { readonly [Label in E as `${Label}`]: Label }

type AnyEnumType = { readonly type: string; readonly labels: readonly string[] }

// The type's name as the server's messages write it where the schema `public` is on the search path.
const printed = (name: string): string => (name.startsWith('public.') ? name.slice(7) : name)

// The label of a text, or the server's error refusing it.
const read = <E extends string>(
  { type, labels }: AnyEnumType,
  text: string,
): Result<E, SqlError> => {
  if (typeof text !== 'string') throw new TypeError('A label of ' + type + ' is a string')
  const result = evaluated(
    scalarEnumFromText(wrapText(text), labels.join('\0'), labels.length, printed(type)),
    ({ ordinal }: { readonly ordinal: number }) => labels[ordinal],
  )
  return 'error' in result
    ? { ok: false, error: result.error }
    : { ok: true, value: result.value as E }
}

// The evaluator's value of a label.
const wrap = ({ type, labels }: AnyEnumType, label: string) => {
  const place = labels.indexOf(label)
  if (place < 0)
    throw new TypeError(JSON.stringify(label) + ' is not a label of ' + type + ', by its type')
  return makeEnumValue(place)
}

const order = (type: AnyEnumType, left: string, right: string): -1 | 0 | 1 => {
  const result = enumCmpHjt6(wrap(type, left), wrap(type, right))
  if (result.kind !== 'Value') throw new Error('The evaluator left the order of labels undecided')
  return result.value as -1 | 0 | 1
}

/** The type of an enum, by its name and its labels in the type's order. */
export const enumType = <E extends string>(
  name: string,
  labels: readonly `${E}`[],
): EnumType<E> => {
  const known: readonly string[] = labels
  const type: EnumType<E> = {
    type: name,
    identity: name,
    family: 6,
    delimiter: ',',
    session: false,
    labels,
    check: (value) => {
      if (!known.includes(value))
        throw new TypeError(
          'A value of ' + name + ' is one of its labels, which its constants and its reader give',
        )
      return { ok: true, value }
    },
    parse: (text) => read(type, text),
    wrap: (value) => {
      const label = wrap(type, value)
      if (label.kind !== 'Value') throw new Error('The evaluator holds a label as its place')
      return arrayElementFromEnum(label)
    },
    equals: (left, right) => order(type, left, right) === 0,
    key: (value) => value,
    compare: (left, right) => order(type, left, right),
  }
  return type
}

/**
 * The constants of an enum, by its labels. The object has no prototype, so a label such as `toString`
 * is a property of it like any other.
 */
export const enumLabels = <E extends string>(labels: readonly `${E}`[]): EnumLabels<E> => {
  const constants = Object.create(null) as EnumLabels<E>
  for (const label of labels)
    Object.defineProperty(constants, label, { value: label, enumerable: true })
  Object.freeze(constants)
  return constants
}

/** The reader of a label's text, which refuses any other text as the server does. */
export const enumParser =
  <E extends string>(type: EnumType<E>) =>
  (text: string): Result<E, SqlError> =>
    read(type, text)

/** The server's order of two labels, which is their order in the type and not that of their texts. */
export const enumCompare =
  <E extends string>(type: EnumType<E>) =>
  (left: E, right: E): -1 | 0 | 1 =>
    order(type, left, right)
