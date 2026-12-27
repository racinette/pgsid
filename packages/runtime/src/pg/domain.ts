import type {
  AnyElementType,
  DomainType,
  ElementType,
  Modify,
  TextElementType,
} from '../element-type.js'
import { SqlError, type Result } from '../queryable.js'
import { messageName } from '../setting-arguments.js'
import { clientEncoding, serverEncoding, type Settings } from '../settings.js'
import { UnansweredError } from '../unanswered.js'
import type { Collation } from './collation.js'

// What a domain's constructor does, told the type beneath it and its checks: one implementation for every domain,
// of which generated modules make each domain's own. The values of a domain are those of its base at run time.

/**
 * The type of a domain's values: its base's, marked with the domain's name. A domain over another has the marks of
 * both, so a value of it is one of the domain beneath too.
 */
export type Domain<Base, Name extends string> = Base & {
  readonly __domain: { readonly [Mark in Name]: true }
}

// What a generated check of a domain gives of each of its constraints, in the order the server meets them.
type Evaluations =
  | {
      readonly ok: true
      readonly value: readonly {
        readonly owner: string
        readonly constraint: string
        readonly domain?: string
        /** The reading of the value gave the result, not a check. */
        readonly read?: string
        /** The check of a domain within the value that is false. */
        readonly readCheck?: { readonly owner: string; readonly constraint: string }
        readonly result:
          | { readonly ok: true; readonly value: boolean | null }
          | {
              readonly ok: false
              readonly error: {
                readonly kind: string
                readonly code?: string
                readonly message: string
                readonly waits?: readonly string[]
              }
            }
      }[]
    }
  | { readonly ok: false; readonly error: { readonly kind: string; readonly message?: string } }

const isText = (type: object): type is TextElementType =>
  (type as { readonly collated?: true }).collated === true

/**
 * The type of a domain: that of its base, with its constructor. A container of its values takes them as they are,
 * since the constructor made each or the server sent it, and asks the domain of a NULL alone.
 */
export const domainType = <Type extends AnyElementType>({
  name,
  base,
  modified = base,
  notNull,
  constraints,
  plans = false,
  collation,
  under = (settings) => settings,
}: {
  readonly name: string
  /** The type beneath every domain it is over. */
  readonly base: () => AnyElementType
  /** The same under the type modifier the domain has. */
  readonly modified?: () => AnyElementType
  /** The domain's name as messages write it, plain and quoted, where it or a domain it is over refuses NULL. */
  readonly notNull?: readonly [plain: string, quoted: string]
  readonly constraints?: (settings: Settings, value: any) => Evaluations
  /** Whether the server may fail as it plans a check, which it does before it reads a value. */
  readonly plans?: boolean
  readonly collation?: Collation
  /** The settings a text is read and checked under, of those given. */
  readonly under?: (settings: Settings) => Settings
}): Type => {
  // The first refusal among the constraints' results. One that is undecided before it throws, unless no value was
  // read, of which nothing but the checks' planning is told.
  const refused = (settings: Settings, value: unknown, unread = false): SqlError | undefined => {
    const evaluated = constraints?.(under(settings), value)
    if (evaluated === undefined) return undefined
    if (!evaluated.ok)
      throw new TypeError(evaluated.error.message ?? 'A value of ' + name + ' is one of its type')
    for (const { owner, constraint, domain, read, readCheck, result } of evaluated.value) {
      if (!result.ok) {
        const { kind, code, message, waits = [] } = result.error
        if (kind === 'sql')
          return read === undefined
            ? new SqlError(code!, message, owner, constraint)
            : new SqlError(code!, message, readCheck?.owner, readCheck?.constraint)
        if (!unread)
          throw new UnansweredError(
            constraint === 'NOT NULL' || constraint === ''
              ? name
              : `the check "${constraint}" of ${owner}`,
            message,
            { settings: waits },
          )
      } else if (result.value === false)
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
    held: Result<unknown, SqlError>,
    settings: Settings,
    given: unknown,
    unread = false,
  ): Result<unknown, SqlError> => {
    // The server plans the checks before it reads the value, and may fail there.
    const error = held.ok
      ? refused(settings, held.value)
      : ((plans ? refused(settings, given, unread) : undefined) ?? held.error)
    return error ? { ok: false, error } : held
  }
  const of = base as () => TextElementType
  // The value as the domain's type modifier leaves it. A string is held as it is: what its encoding cannot hold is
  // told where it is sent.
  const held = (value: unknown, settings: Settings): Result<unknown, SqlError> => {
    const type = modified() as ElementType<unknown, unknown>
    if (!isText(type)) return type.check(value, settings)
    if (typeof value !== 'string')
      throw new TypeError('A value of ' + name + ' is made of a string')
    return (type.modify as Modify<unknown> | undefined)?.(value, settings) ?? { ok: true, value }
  }
  const own: Omit<TextElementType, 'print' | 'collated' | 'check' | 'parse'> &
    Pick<DomainType<unknown, unknown>, 'construct'> & {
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
    check: (value, settings) => of().check(value, settings),
    parse: (text, settings) => {
      const read = (modified() as TextElementType).parse(text, under(settings))
      // Of a text that is not read there is no value to check, and nothing but the planning refuses it before.
      return checked(read, settings, undefined, !read.ok)
    },
    // The server tests NOT NULL before any CHECK, and names the outer domain.
    checkNull: (settings) =>
      notNull === undefined || plans
        ? refused(settings, null)
        : new SqlError(
            '23502',
            `domain ${messageName(settings, ...notNull)} does not allow null values`,
            name,
            'NOT NULL',
          ),
    construct: (value, settings) => {
      // What is given may be no value of the type beneath, as a number out of its range is.
      const given = isText(of())
        ? undefined
        : (base() as ElementType<unknown, unknown>).check(value, settings)
      return given?.ok === false
        ? checked(given, settings, undefined, true)
        : checked(held(value, settings), settings, value)
    },
    wrap: (value) => of().wrap(value),
    equals: (left, right) => of().equals(left, right),
    key: (value) => of().key(value),
    compare: (left, right, under) => of().compare(left, right, under),
  }
  return own as unknown as Type
}

type Constructing<T, Given> = Pick<DomainType<T, Given>, 'type' | 'construct'>

/** The constructor of a domain whose value nothing here refuses. */
export const domainConstructor =
  <T, Given>(type: Constructing<T, Given>) =>
  (value: Given): T => {
    const made = type.construct(value, {})
    if (!made.ok)
      throw new TypeError('A value of ' + type.type + ' is one of its base', { cause: made.error })
    return made.value
  }

/** The constructor of a domain that may refuse a value: by the type beneath it, its type modifier or a check. */
export const domainChecked =
  <T, Given>(type: Constructing<T, Given>) =>
  (value: Given): Result<T, SqlError> =>
    type.construct(value, {})

/** The same of a domain whose constructor takes the settings first. */
export const domainWithSettings =
  <T, Given>(type: Constructing<T, Given>) =>
  (settings: Settings, value: Given): Result<T, SqlError> =>
    type.construct(value, settings)

type Parsing<T> = Pick<ElementType<T>, 'type' | 'parse'>

/** The reader of the text of a value, of a domain that holds one of a list. */
export const domainParser =
  <T>(type: Parsing<T>) =>
  (text: string): Result<T, SqlError> => {
    if (typeof text !== 'string')
      throw new TypeError('A value of ' + type.type + ' is read from a string')
    return type.parse(text, {})
  }

/** The same of a domain whose reader takes the settings first. */
export const domainParserWithSettings =
  <T>(type: Parsing<T>) =>
  (settings: Settings, text: string): Result<T, SqlError> => {
    if (typeof text !== 'string')
      throw new TypeError('A value of ' + type.type + ' is read from a string')
    return type.parse(text, settings)
  }

/** Settings under which checks read a text whose answer turns on no encoding: any will do. */
export const anyEncoding = (settings: Settings): Settings => {
  const client = clientEncoding('UTF8')
  const server = serverEncoding('UTF8')
  return client.ok && server.ok
    ? { ...settings, clientEncoding: client.value, serverEncoding: server.value }
    : settings
}
