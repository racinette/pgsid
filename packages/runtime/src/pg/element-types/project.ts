import type {
  ElementType,
  Modifier,
  OrderedElementType,
  TextElementType,
} from '../../element-type.js'
import { arrayElementFromEnum, makeEnumValue } from '../../evaluator/checkruntime/values.js'
import { SqlError, type Result } from '../../queryable.js'
import { messageName } from '../../setting-arguments.js'
import type { Settings } from '../../settings.js'
import { UnansweredError } from '../../unanswered.js'
import type { Collation } from '../collation.js'

// The element types of a project's own types, which generated modules make a constant of for each type.
// Each names the types it is built from by a function, as two types may name each other's modules.

type AnyElementType = ElementType<any, any>

/** The element type of an enum, whose elements are its labels, in its order. */
export const enumType = <Label extends string>(
  name: string,
  labels: readonly Label[],
): OrderedElementType<Label> => {
  const place = (label: Label): number => labels.indexOf(label)
  const check = (value: string): Result<Label, SqlError> => {
    if (typeof value !== 'string') throw new TypeError('An element of ' + name + '[] is a label')
    if (labels.includes(value as Label)) return { ok: true, value: value as Label }
    const [, own] = /(?:^|\.)("(?:[^"]|"")*"|[^".]*)$/u.exec(name)!
    return {
      ok: false,
      error: new SqlError('22P02', `invalid input value for enum ${own}: "${value}"`),
    }
  }
  return {
    type: name,
    identity: name,
    family: 6,
    delimiter: ',',
    session: false,
    check,
    parse: check,
    wrap: (value) => arrayElementFromEnum(makeEnumValue(place(value))),
    equals: (left, right) => left === right,
    key: (value) => value,
    compare: (left, right) => place(left) - place(right),
  }
}

// What a generated check of a domain gives of each of its constraints.
type Evaluations =
  | {
      readonly ok: true
      readonly value: readonly {
        readonly owner: string
        readonly constraint: string
        readonly domain?: string
        readonly result:
          | { readonly ok: true; readonly value: boolean | null }
          | {
              readonly ok: false
              readonly error: {
                readonly kind: string
                readonly code?: string
                readonly message: string
              }
            }
      }[]
    }
  | { readonly ok: false; readonly error: { readonly kind: string; readonly message?: string } }

/**
 * The element type of a domain: that of the type it is over, whose elements its constraints are checked
 * for. A domain over text may have a collation of its own.
 */
export const domainType = <Type extends AnyElementType>({
  name,
  base,
  notNull,
  constraints,
  collation,
}: {
  readonly name: string
  readonly base: () => AnyElementType
  /** The domain's name as messages write it, plain and quoted, where it or a domain it is over refuses NULL. */
  readonly notNull?: readonly [plain: string, quoted: string]
  readonly constraints?: (settings: Settings, value: any) => Evaluations
  readonly collation?: Collation
}): Type => {
  const refused = (settings: Settings, value: unknown): SqlError | undefined => {
    const evaluated = constraints?.(settings, value)
    if (evaluated === undefined) return undefined
    if (!evaluated.ok)
      throw new TypeError(evaluated.error.message ?? 'An element of ' + name + '[] is of its type')
    for (const { owner, constraint, domain, result } of evaluated.value) {
      if (!result.ok) {
        const { kind, code, message } = result.error
        if (kind === 'sql') return new SqlError(code!, message, owner, constraint)
        throw new UnansweredError(name, message)
      }
      if (result.value === false)
        return new SqlError(
          '23514',
          `value for domain ${domain} violates check constraint "${constraint}"`,
          owner,
          constraint,
        )
    }
    return undefined
  }
  const checked = (
    read: Result<unknown, SqlError>,
    settings: Settings,
  ): Result<unknown, SqlError> => {
    if (!read.ok) return read
    const error = refused(settings, read.value)
    return error ? { ok: false, error } : read
  }
  const of = base as () => TextElementType
  const own: Omit<TextElementType, 'print' | 'collated' | 'check' | 'parse'> & {
    readonly print: TextElementType['print']
    readonly collated: true | undefined
    readonly check: (value: string, settings: Settings) => Result<unknown, SqlError>
    readonly parse: (text: string, settings: Settings) => Result<unknown, SqlError>
  } = {
    type: name,
    identity: name,
    get family() {
      return of().family
    },
    get delimiter() {
      return of().delimiter
    },
    get session() {
      return of().session
    },
    get print() {
      return of().print
    },
    get collated() {
      return of().collated
    },
    get collation() {
      return collation ?? of().collation
    },
    check: (value, settings) => checked(of().check(value, settings), settings),
    parse: (text, settings) => checked(of().parse(text, settings), settings),
    // The server tests NOT NULL before any CHECK, and names the outer domain.
    checkNull: (settings) =>
      notNull === undefined
        ? refused(settings, null)
        : new SqlError(
            '23502',
            `domain ${messageName(settings, ...notNull)} does not allow null values`,
            name,
            'NOT NULL',
          ),
    wrap: (value) => of().wrap(value),
    equals: (left, right) => of().equals(left, right),
    key: (value) => of().key(value),
    compare: (left, right, under) => of().compare(left, right, under),
  }
  return own as unknown as Type
}

/** A type under a modifier, which each element is brought to, or refused by, as a parameter of it is. */
export const modifiedType = <Type extends AnyElementType, T>(
  type: Type & ElementType<T, any>,
  modifier: Modifier<T>,
  typeMod: number,
): Type => {
  const modify = (value: T, settings: Settings) => modifier(value, typeMod, settings)
  const read =
    (reader: (value: any, settings: Settings) => Result<T, SqlError>) =>
    (value: unknown, settings: Settings): Result<T, SqlError> => {
      const element = reader(value, settings)
      return element.ok ? modify(element.value, settings) : element
    }
  return { ...type, modify, check: read(type.check), parse: read(type.parse) }
}

/**
 * The element type of a type pgsid has none of, such as an extension's, by its name: `pg.externalType(
 * 'public.citext')`. Its elements are the texts the server reads, which only the server refuses.
 */
export const externalType = (name: string): ElementType<string> => {
  const check = (value: string): Result<string, SqlError> => {
    if (typeof value !== 'string') throw new TypeError('An element of ' + name + '[] is its text')
    return { ok: true, value }
  }
  return {
    type: name,
    identity: name,
    family: 0,
    delimiter: ',',
    session: false,
    check,
    parse: check,
  }
}
