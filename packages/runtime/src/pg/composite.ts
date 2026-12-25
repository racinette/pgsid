import {
  arrayCodec,
  arrayOfParts,
  arrayParts,
  arrayTextCarried,
  identical,
  PgArray,
} from '../array.js'
import {
  compositeForm,
  compositeHeld,
  compositeOfValues,
  isComposite,
  type AnyComposite,
  type CompositeFields,
  type CompositeText,
} from '../composite.js'
import { printComposite } from '../container-text.js'
import type {
  CompositeType,
  CompositeTypeField,
  ElementType,
  EqualCompositeType,
  OrderedCompositeType,
  OrderedElementType,
  TextElementType,
} from '../element-type.js'
import {
  arrayComparisonPair,
  arrayElementFromComposite,
  arrayPairRequiresScalar,
  makeCompositeValue,
  makeTextValue,
  type ArrayElement,
} from '../evaluator/checkruntime/values.js'
import {
  appendCompositeText,
  compositeTextField,
  compositeTextHasField,
  finishCompositeText,
  prepareCompositeText,
} from '../evaluator/pg_catalog/composite_text.js'
import type { Result, SqlError } from '../queryable.js'
import { expectSameEncoding } from '../server-encoding.js'
import type { Settings } from '../settings.js'
import { carriedText, databaseCollation, wholeCollation } from '../text-arguments.js'
import { UnansweredError } from '../unanswered.js'
import { collationDefault, type Collation } from './collation.js'
import { refusal } from './refusal.js'

export type { Composite, CompositeBrand, CompositeFields } from '../composite.js'

// What a composite type's constructor, reader and operations do, told the type's fields: one implementation
// for every type, of which generated modules make a function for each type and operation.

type AnyElementType = ElementType<any, any>
type AnyCompositeType = Pick<CompositeType<AnyComposite>, 'type' | 'fields'>
type Sign = -1 | 0 | 1

const none: ArrayElement = { kind: 'Null' }
// A value that is there, of whose type nothing is asked.
const present: ArrayElement = { kind: 'Bool', value: true }

const isTextType = (type: object): type is TextElementType =>
  (type as { readonly collated?: true }).collated === true

// The text of a composite with a text field: the encoding, and the database's default collation as it is known.
const textOf = (type: AnyCompositeType, settings: Settings): CompositeText | undefined =>
  type.fields.some((field) => isTextType(field.type))
    ? carriedText(type.type, settings, collationDefault)
    : undefined

// An array of text as the field holds it, under the field's collation whichever it was made under.
const underCollation = (
  value: PgArray<unknown, any>,
  collation: Collation,
  settings: Settings,
): unknown => {
  const text = arrayTextCarried(value)
  if (
    !text ||
    (text.collation?.name === collation.name && text.collation.isDefault === collation.isDefault)
  )
    return value
  return arrayOfParts(arrayCodec(value), arrayParts(value), {
    encoding: text.encoding,
    collation: collation.isDefault ? databaseCollation(settings, collation) : collation,
  })
}

// The value a field holds of one its type has read, or of a NULL, which a domain may refuse.
const heldField = (
  { type, collation = collationDefault }: CompositeTypeField,
  value: unknown,
  read: (value: any, settings: Settings) => Result<unknown, SqlError>,
  settings: Settings,
): Result<unknown, SqlError> => {
  if (value === null) {
    const error = type.checkNull?.(settings)
    return error ? { ok: false, error } : { ok: true, value: null }
  }
  const field = read(value, settings)
  return field.ok && field.value instanceof PgArray
    ? { ok: true, value: underCollation(field.value, collation, settings) }
    : field
}

// The composite of fields given, each read as the server reads a parameter's, in order.
function made<T extends AnyComposite>(
  type: CompositeType<T>,
  settings: Settings,
  fields: CompositeFields<T>,
): Result<T, SqlError> {
  if (typeof fields !== 'object' || fields === null)
    throw new TypeError('A composite is made of an object of its fields')
  const values: unknown[] = []
  for (const field of type.fields) {
    const value: unknown = Object.hasOwn(fields, field.name)
      ? Reflect.get(fields, field.name)
      : undefined
    if (value === undefined)
      throw new TypeError(
        'The field ' + field.name + ' of ' + type.type + ' is a value of its type or null',
      )
    const held = heldField(field, value, field.type.check, settings)
    if (!held.ok) return held
    values.push(held.value)
  }
  return { ok: true, value: compositeOfValues(type, values, textOf(type, settings)) as T }
}

/** The constructor of a composite type that refuses no value of its fields' types. */
export const compositeConstructor =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (fields: CompositeFields<T>): T => {
    const value = made(type, {}, fields)
    if (!value.ok)
      throw new TypeError('A field of ' + type.type + ' is a value of its type', {
        cause: value.error,
      })
    return value.value
  }

/** The constructor of a composite type that may refuse one, by a type modifier or a domain's constraints. */
export const compositeChecked =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (fields: CompositeFields<T>): Result<T, SqlError> =>
    made(type, {}, fields)

/** The same of a type whose constructor takes the settings first. */
export const compositeWithSettings =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (settings: Settings, fields: CompositeFields<T>): Result<T, SqlError> =>
    made(type, settings, fields)

/** The reader of a composite's text, of a type whose fields' text no setting changes the reading of. */
export const compositeParser =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (text: string): Result<T, SqlError> =>
    parsed(type, {}, text)

/** The same of a type whose reader takes the settings first. */
export const compositeParserWithSettings =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (settings: Settings, text: string): Result<T, SqlError> =>
    parsed(type, settings, text)

function parsed<T extends AnyComposite>(
  type: CompositeType<T>,
  settings: Settings,
  text: string,
): Result<T, SqlError> {
  if (typeof text !== 'string') throw new TypeError('A composite is parsed from a string')
  const { fields } = type
  const carried = textOf(type, settings)
  const values: unknown[] = []
  let plan = prepareCompositeText(makeTextValue(text), fields.length)
  while (compositeTextHasField(plan)) {
    const field = fields[values.length]!
    const item = compositeTextField(plan)
    const value = heldField(
      field,
      item.kind === 'Value' ? item.value : null,
      field.type.parse,
      settings,
    )
    if (!value.ok) return value
    values.push(value.value)
    // The reader is told that a field was read, and asks nothing of it.
    plan = appendCompositeText(plan, none, true)
  }
  const read = finishCompositeText(plan, type.type)
  if (read.kind === 'Error') return { ok: false, error: refusal(read.value) }
  if (read.kind !== 'Value') throw new Error('The evaluator left the text of a composite undecided')
  return { ok: true, value: compositeOfValues(type, values, carried) as T }
}

const operands = (type: AnyCompositeType, values: readonly unknown[]) =>
  values.map((value) => {
    if (!isComposite(value, type.type))
      throw new TypeError('An operand is not a value of ' + type.type)
    return compositeHeld(value)!
  })

// The collation the values of a text field compare under.
const fieldCollation = (
  { type, collation = (type as TextElementType).collation }: CompositeTypeField,
  text: CompositeText | undefined,
  call: string,
): Collation => {
  const under = collation.isDefault && text?.collation ? wholeCollation(text.collation) : collation
  if (!under.deterministic)
    throw new UnansweredError(
      call,
      `The collation "${under.name}" is not deterministic, so its equality is not that of the characters.`,
    )
  return under
}

// The order of two values' first fields that differ, by the rules of a NULL field the evaluator has.
function compared(
  call: string,
  type: AnyCompositeType,
  left: unknown,
  right: unknown,
  equality: boolean,
): number {
  const [a, b] = operands(type, [left, right])
  if (a!.text && b!.text) expectSameEncoding(call, a!.text.encoding, b!.text.encoding)
  for (const [index, field] of type.fields.entries()) {
    const [one, other] = [a!.values[index], b!.values[index]]
    const order = arrayComparisonPair(
      one === null ? none : present,
      other === null ? none : present,
      equality,
    )
    let difference: number
    if (arrayPairRequiresScalar(order)) {
      const of = field.type as OrderedElementType<unknown>
      const collation = isTextType(of) ? fieldCollation(field, a!.text, call) : undefined
      difference = equality ? (of.equals(one, other) ? 0 : 1) : of.compare(one, other, collation)
    } else if (order.kind === 'Value') difference = order.value
    else throw new Error('The evaluator left the order of NULL undecided')
    if (difference !== 0) return difference
  }
  return 0
}

/** Whether two composites of a type are equal, as the server's `=` tells of two values of it. */
export const compositeEquals =
  <T extends AnyComposite>(type: EqualCompositeType<T>) =>
  (left: T, right: T): boolean =>
    compared('record_eq', type, left, right, true) === 0

/** The server's order of two composites of a type. */
export const compositeCompare =
  <T extends AnyComposite>(type: OrderedCompositeType<T>) =>
  (left: T, right: T): Sign =>
    Math.sign(compared('btrecordcmp', type, left, right, false)) as Sign

/** A string two composites of a type share exactly when they are equal. */
export const compositeKey =
  <T extends AnyComposite>(type: EqualCompositeType<T>) =>
  (value: T): string => {
    const [held] = operands(type, [value])
    const keys = type.fields.map((field, index) => {
      const item = held!.values[index]
      if (item === null) return ''
      if (isTextType(field.type)) fieldCollation(field, held!.text, 'record_eq')
      const key = (field.type as OrderedElementType<unknown>).key(item)
      return '"' + key.replace(/["\\]/gu, '\\$&') + '"'
    })
    return '(' + keys.join(',') + ')'
  }

/** Whether each field of two composites of a type is the same value, not merely an equal one. */
export const compositeIsIdentical =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (left: T, right: T): boolean => {
    operands(type, [left, right])
    return identical(left, right)
  }

/** PostgreSQL's text of a composite of a type, over each field's own text. */
export const compositeToString =
  <T extends AnyComposite>(type: CompositeType<T>) =>
  (value: T): string => {
    operands(type, [value])
    return printComposite(value)
  }

/** A field as generated code tells of it: its name, its type and, where it is not its type's, its collation. */
type FieldParts = readonly [name: string, type: AnyElementType, collation?: Collation]

/**
 * The type of a composite, by its name and its fields in their order. They are named by a function, as two
 * types may name each other's modules.
 */
export const compositeType = <Type extends CompositeType<any>>(
  name: string,
  parts: () => readonly FieldParts[],
): Type => {
  let fields: readonly (CompositeTypeField & Pick<AnyElementType, 'print'>)[] | undefined
  const type: OrderedCompositeType<AnyComposite> = {
    type: name,
    identity: name,
    family: 44,
    delimiter: ',',
    get fields() {
      return (fields ??= parts().map(([field, of, collation]) => ({
        name: field,
        type: of,
        collation,
        print: of.print,
      })))
    },
    get session() {
      return type.fields.some((field) => field.type.session)
    },
    print: printComposite,
    check: (value) => {
      if (!isComposite(value, name))
        throw new TypeError('A value of ' + name + ' is made by its constructor')
      return { ok: true, value }
    },
    parse: (text, settings) => parsed(type, settings, text),
    // The operators are asked of a type each of whose fields has them.
    wrap: (value) =>
      compositeForm(value, type, undefined, () => ({
        form: arrayElementFromComposite(
          makeCompositeValue({
            typeName: name,
            fields: compositeHeld(value)!.values.map((item, index) =>
              item === null
                ? none
                : (type.fields[index]!.type as OrderedElementType<any>).wrap(item),
            ),
          }),
        ),
        kept: true,
      })),
    equals: (left, right) => compositeEquals(type)(left, right),
    key: (value) => compositeKey(type)(value),
    compare: (left, right) => compositeCompare(type)(left, right),
  }
  return type as unknown as Type
}
