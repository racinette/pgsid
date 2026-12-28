import { SqlError, type Result } from '../queryable.js'
import { messageName } from '../setting-arguments.js'
import type { Settings } from '../settings.js'
import { encodedBytesRefusal } from '../text-encoding.js'
import type { domainType } from './domain.js'

// What a list of values a CHECK admits gives a program: the constants of a domain's numbers, and the readers of a
// domain's and a column's values.

/** The constants of a domain's numbers, each under its own digits. */
export type NumberConstants<T, Values extends number | bigint> = {
  readonly [Value in Values as `${Value}`]: T & Value
}

/** The constants of a domain that holds one of a list of numbers. */
export const numberConstants = <T, Values extends number | bigint>(
  values: readonly Values[],
): NumberConstants<T, Values> =>
  Object.freeze(
    Object.fromEntries(values.map((value) => [String(value), value])),
  ) as NumberConstants<T, Values>

type Read = Result<unknown, SqlError>

/** What a reader of a list of numbers takes beside a text: a bigint where the type is int8. */
type Numbers = { readonly number: number; readonly bigint: bigint }

// The text of a number, which the server reads a parameter from: one that is no value of the type is refused as its text
// is, and none is rounded.
const numberText = (kind: keyof Numbers, name: string, given: unknown): string => {
  if (typeof given === 'string') return given
  if (typeof given !== kind)
    throw new TypeError(`A value of ${name} is read from a string or a ${kind}`)
  return typeof given === 'number' && !Number.isInteger(given)
    ? String(given)
    : BigInt(given as number | bigint).toString()
}

/** The reader of a list of numbers that takes a number as well as a text, made of the one of texts. */
export const takingNumber =
  <Kind extends keyof Numbers, R>(kind: Kind, name: string, read: (text: string) => R) =>
  (value: string | Numbers[Kind]): R =>
    read(numberText(kind, name, value))

/** The same of one that takes the settings first. */
export const takingNumberWithSettings =
  <Kind extends keyof Numbers, R>(
    kind: Kind,
    name: string,
    read: (settings: Settings, text: string) => R,
  ) =>
  (settings: Settings, value: string | Numbers[Kind]): R =>
    read(settings, numberText(kind, name, value))

const reader =
  <T extends string | number | bigint>(
    parse: (text: string) => Read,
    column: string,
    values: readonly T[],
  ) =>
  (text: string): Result<T, SqlError> => {
    if (typeof text !== 'string')
      throw new TypeError('A value of ' + column + ' is read from a string')
    const read = parse(text)
    return !read.ok || values.includes(read.value as T)
      ? (read as Result<T, SqlError>)
      : {
          ok: false,
          error: new SqlError(
            '23514',
            `${JSON.stringify(text)} is not a value the CHECKs of ${column} admit`,
          ),
        }
  }

/**
 * The reader of a text column's value, which refuses what is none of the values the table's CHECKs admit. The refusal
 * is the client's, with the code of the server's, which names one CHECK.
 */
export const columnReader = <T extends string>(
  column: string,
  values: readonly NoInfer<T>[],
): ((text: string) => Result<T, SqlError>) =>
  reader<T>((text) => ({ ok: true, value: text }), column, values)

/** The same of a column of an integer type, which reads the text first. */
export const numberColumnReader = <T extends number | bigint>(
  type: { readonly parse: (text: string, settings: Settings) => Read },
  column: string,
  values: readonly (number | bigint)[],
): ((text: string) => Result<T, SqlError>) =>
  reader<T>((text) => type.parse(text, {}), column, values as readonly T[])

type Named = readonly [owner: string, constraint: string]

/** A domain whose checks say which values it has and nothing else, so that what refuses any other is known. */
export type ListedDomain = {
  /** Its name as messages write it. */
  readonly name: readonly [plain: string, quoted: string]
  readonly values: readonly unknown[]
  /** The check that refuses a value, unless another refuses it first. */
  readonly usual: Named
  readonly named?: readonly (readonly [value: unknown, check: Named])[]
  readonly null?: Named
}

const refusing = (
  { values, usual, named, null: ofNull }: ListedDomain,
  value: unknown,
): Named | undefined =>
  value === null
    ? ofNull
    : (named?.find(([refused]) => refused === value)?.[1] ??
      (values.includes(value) ? undefined : usual))

/** The constraints of such a domain, of which none is evaluated. */
export const listedConstraints =
  (listed: ListedDomain): NonNullable<Parameters<typeof domainType>[0]['constraints']> =>
  (settings, value) => {
    const check = refusing(listed, value)
    return {
      ok: true,
      value: check
        ? [
            {
              owner: check[0],
              constraint: check[1],
              domain: messageName(settings, ...listed.name),
              result: { ok: true, value: false },
            },
          ]
        : [],
    }
  }

const listedReader =
  <T>(parse: (text: string) => Read, listed: ListedDomain) =>
  (text: string): Result<T, SqlError> => {
    const [name] = listed.name
    if (typeof text !== 'string')
      throw new TypeError('A value of ' + name + ' is read from a string')
    const read = parse(text)
    const check = read.ok ? refusing(listed, read.value) : undefined
    return check
      ? {
          ok: false,
          error: new SqlError(
            '23514',
            `value for domain ${name} violates check constraint "${check[1]}"`,
            ...check,
          ),
        }
      : (read as Result<T, SqlError>)
  }

/** The reader of the text of a value of such a domain over text. */
export const listedTextParser = <T>(
  listed: ListedDomain,
): ((text: string) => Result<T, SqlError>) =>
  listedReader<T>((text) => {
    const refused = encodedBytesRefusal(text, true, true)
    return refused
      ? { ok: false, error: new SqlError(refused.code, refused.message) }
      : { ok: true, value: text }
  }, listed)

/** The same of one over an integer type or an enum, which reads the text first. */
export const listedParser = <T>(
  type: () => { readonly parse: (text: string, settings: Settings) => Read },
  listed: ListedDomain,
): ((text: string) => Result<T, SqlError>) =>
  listedReader<T>((text) => type().parse(text, {}), listed)
