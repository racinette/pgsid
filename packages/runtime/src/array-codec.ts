import {
  arrayCodec,
  arrayForm,
  arrayOfSent,
  arrayParts,
  arraySent,
  arrayText,
  PgArray,
  quotedElement,
  sentDimensionCount,
  type ArrayCollation,
  type ArrayElementCodec,
  type ArrayParts,
  type DimensionCount,
} from './array.js'
import { encodeInvalid, plainValue } from './codecs.js'
import type { Settings } from './settings.js'

// An array is read into one that keeps the server's text, of which no more is read than the number of
// dimensions, and is sent as that text again where any session reads it alike.

type Encoder = (item: unknown, name: string) => string | null | { readonly refused: string }

/** How an array's elements are read, where it is not as the text of a type no setting changes. */
export interface ArrayReading {
  readonly delimiter?: ',' | ';'
  /** Whether a setting of the session changes the text the server writes for an element. */
  readonly session?: boolean
  /** Whether an element's text may be in a style that is not read here, so that all are read at once. */
  readonly eager?: boolean
  readonly print?: (value: unknown) => string
}

/** An array has a number of dimensions its type declares. */
export function arrayDimensionError(
  depth: number,
  dimensions: readonly number[],
  setting: string,
): never {
  throw new Error(
    'The server returned an array of ' +
      depth +
      ' dimensions where ' +
      setting +
      ' allows ' +
      dimensions.join(' or '),
  )
}

const dimensionsOf = (sent: string, dimensions: readonly number[], setting: string): number => {
  const count = sentDimensionCount(sent)
  return count === 0 || dimensions.includes(count)
    ? count
    : arrayDimensionError(count, dimensions, setting)
}

export function decodeArray(
  value: string | null,
  type: string,
  element: (item: string | null) => unknown,
  dimensions: readonly number[],
  setting: string,
  { delimiter = ',', session = false, eager = false, print }: ArrayReading = {},
): PgArray<unknown, DimensionCount> | null {
  if (value === null) return null
  const count = dimensionsOf(value, dimensions, setting)
  const array = arrayOfSent({ type, delimiter, session, read: element, print }, value, count)
  if (eager) arrayParts(array)
  return array
}

const readText = (text: string): string => text

/** An array of text, varchar, bpchar or name, with the encoding and the collation of its elements. */
export function decodeTextArray(
  value: string | null,
  type: string,
  dimensions: readonly number[],
  setting: string,
  settings?: Settings,
  collation?: ArrayCollation,
): PgArray<unknown, DimensionCount> | null {
  if (value === null) return null
  return arrayOfSent(
    { type, delimiter: ',', session: false, read: readText },
    value,
    dimensionsOf(value, dimensions, setting),
    {
      encoding: settings?.serverEncoding,
      collation: collation?.isDefault
        ? {
            ...collation,
            order: settings?.defaultCollation ?? null,
            characterType: settings?.defaultCtype ?? null,
            regexCharacterProfile: settings?.regexCharacterProfile ?? null,
          }
        : collation,
    },
  )
}

export const isArray = (value: unknown): value is PgArray<unknown, DimensionCount> =>
  value instanceof PgArray

// Whether the text the server sent has a NULL element, which it writes without quotes.
const sendsNull = (value: PgArray<unknown, DimensionCount>, sent: string): boolean =>
  sent.includes('NULL') && arrayParts(value).elements.includes(null)

/**
 * The text of an array for a session with the settings; without them, for one that reads NULL as a NULL
 * element, as every session does unless its array_nulls is off.
 */
export function encodeArray(
  value: unknown,
  element: Encoder,
  dimensions: readonly number[],
  name: string,
  settings?: Settings,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!isArray(value) || (value.dimensionCount !== 0 && !dimensions.includes(value.dimensionCount)))
    return encodeInvalid(name, 'array')
  const { delimiter, session } = arrayCodec(value)
  const sent = arraySent(value)
  const nullsRead = settings === undefined || settings.arrayNulls?.value === true
  if (
    !nullsRead &&
    (sent === undefined ? arrayParts(value).elements.includes(null) : sendsNull(value, sent))
  )
    return {
      refused:
        'Parameter ' +
        name +
        ' cannot be sent: whether the server reads NULL in the text of an array as a NULL element' +
        ' depends on the setting arrayNulls, which is ' +
        (settings.arrayNulls ? 'off' : 'not known'),
    }
  if (sent !== undefined && !session) return sent
  let refusal: { readonly refused: string } | undefined
  const text = arrayText(arrayParts(value), delimiter, (item) => {
    const written = element(item, name)
    if (typeof written === 'string') return quotedElement(written)
    refusal ??= written ?? encodeInvalid(name, 'array')
    return ''
  })
  return refusal ?? text
}

// What a check reads of an array: its parts, and the evaluator's form made of them once.
export const arrayPartsOf = (value: PgArray<unknown, DimensionCount>): ArrayParts =>
  arrayParts(value)
export { arrayForm }
export type { ArrayElementCodec }
