import type { CheckHintPart, SettingCondition } from '../shared/check-diagnostics.js'
import {
  settingsWaitedOn,
  type SettingArgument,
  type SettingName,
} from '../shared/check-settings.js'
import { rust, type RustExpression, type RustStatement } from './ast.js'
import { rustRuntime } from './type-mapping.js'

// The settings generated checks read when they run, from the parameter that passes them on.

const parameterName = 'settings'
const readersModule = 'setting_arguments'

const settingsType = rust.ref(rust.path(...rustRuntime, 'Settings'))

/** The settings, as the functions given them name them. */
export const rustSettings = (): RustExpression => rust.ident(parameterName)

/** The parameter of a function that gives its body the settings, bound unused where it reads none. */
export const rustSettingsParameter = (body: unknown) => ({
  pattern: rust.binding(
    mentions(body, (path) => path.length === 1 && path[0] === parameterName)
      ? parameterName
      : `_${parameterName}`,
  ),
  type: settingsType,
})

const reader = (name: string, ...args: RustExpression[]): RustExpression =>
  rust.call(rust.expressionPath(...rustRuntime, readersModule, name), ...args)

/** A setting as the evaluator takes it. */
export const rustSettingRead = (
  name: SettingName,
  settings: RustExpression = rustSettings(),
): RustExpression => reader(name, settings)

/** A name as the server's messages write it. */
export const rustMessageName = (
  plain: string,
  quoted: string,
  settings: RustExpression = rustSettings(),
): RustExpression =>
  plain === quoted
    ? rust.string(plain)
    : reader('message_name', settings, rust.string(plain), rust.string(quoted))

const literalOf = (value: SettingArgument): RustExpression =>
  typeof value === 'string'
    ? rust.string(value)
    : typeof value === 'boolean'
      ? rust.bool(value)
      : value < 0
        ? { kind: 'unary', operator: '-', operand: rust.number(-value) }
        : rust.number(value)

const joined = (operator: string, items: readonly RustExpression[]): RustExpression =>
  items.reduce((left, right) => ({ kind: 'binary', operator, left, right }))

const holds = (condition: SettingCondition): RustExpression =>
  joined(
    '||',
    condition.map((tests) =>
      joined(
        '&&',
        tests.map(({ name, value, not }): RustExpression => {
          const read = rustSettingRead(name)
          const negated = (operand: RustExpression): RustExpression => ({
            kind: 'unary',
            operator: '!',
            operand,
          })
          if (typeof value === 'boolean') return value === (not === true) ? negated(read) : read
          if (value === '')
            return not ? negated(rust.method(read, 'is_empty')) : rust.method(read, 'is_empty')
          return {
            kind: 'binary',
            operator: not ? '!=' : '==',
            left: read,
            right: literalOf(value),
          }
        }),
      ),
    ),
  )

/** A check's hint, of the sentences its settings leave to say. */
export const rustHint = (parts: readonly CheckHintPart[]): RustExpression =>
  parts.every(({ when }) => when === null)
    ? rust.string(parts.map(({ text }) => text).join(' '))
    : rust.ref_(
        reader(
          'hint',
          rust.ref_({
            kind: 'array',
            items: parts.map(({ text, when }) => ({
              kind: 'tuple',
              items: [when === null ? rust.bool(true) : holds(when), rust.string(text)],
            })),
          }),
        ),
      )

/** What gives the absent ones of the settings an evaluation reads. */
export const rustAbsentSettings = (names: readonly SettingName[]): RustExpression =>
  names.length === 0
    ? rust.stdValue('Vec', 'new')
    : {
        kind: 'closure',
        parameters: [],
        body: reader(
          'absent',
          rustSettings(),
          rust.ref_({
            kind: 'array',
            items: settingsWaitedOn(names).map((name) => rust.string(name)),
          }),
        ),
      }

function mentions(node: unknown, found: (path: readonly string[]) => boolean): boolean {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some((item) => mentions(item, found))
  const record = node as Record<string, unknown>
  if (
    record['kind'] === 'path' &&
    Array.isArray(record['path']) &&
    found(record['path'] as string[])
  )
    return true
  return Object.values(record).some((value) => mentions(value, found))
}

// The checks module's functions, and the runtime's wraps, that read a setting themselves.
const readingHelpers: ReadonlySet<string> = new Set([
  'text',
  'text_value',
  'name_text',
  'refcursor_text',
  'sent_oid_alias',
  'sent_jsonpath',
  'sent_aclitem',
  'json',
  'jsonb',
  'undecided_document',
  'document_part',
  'latin1_part',
  'latin1_text_fault',
])

/**
 * Which settings generated functions read, themselves or through another. Every function that others
 * generated call takes the settings; one a project calls takes them only where it reads one, which
 * is known once every function is generated.
 */
export class RustSettingReads {
  readonly #direct = new Map<string, Set<string>>()
  readonly #calls = new Map<string, Set<string>>()
  readonly #open: {
    called: string
    takes: () => boolean
    parameters: unknown[]
    body: RustStatement[]
  }[] = []

  readonly #choices: { takes: () => boolean; remake: () => void }[] = []

  #module = ''

  /** Enters the module of a schema, whose types' names those recorded from here on are. */
  enter(module: string): void {
    this.#module = module
  }

  #qualified(name: string): string {
    return /^part_\d+$/u.test(name) ? name : `${this.#module}::${name}`
  }

  /** Records what a function's body reads: a converter by its name, a type's checks by the type's. */
  record(of: string, body: unknown): void {
    const name = this.#qualified(of)
    const calls = this.#calls.get(name) ?? new Set()
    this.#calls.set(name, calls)
    const direct = this.#direct.get(name) ?? new Set()
    this.#direct.set(name, direct)
    mentions(body, (path) => {
      const last = path.at(-1)!
      if (path.includes(readersModule)) direct.add(last)
      else if (readingHelpers.has(last)) direct.add('server_encoding')
      else if (/^part_\d+$/u.test(last)) calls.add(last)
      else if (last === 'check_constraints')
        calls.add(
          path.at(-2)! === 'Self'
            ? name
            : path.length > 2
              ? path.slice(-3, -1).join('::')
              : this.#qualified(path[0]!),
        )
      return false
    })
  }

  // The settings a function reads, by the names of their readers; `quoteAllIdentifiers` where it
  // writes a name.
  #settings(name: string, seen: Set<string> = new Set()): ReadonlySet<string> {
    if (seen.has(name)) return new Set()
    seen.add(name)
    return new Set([
      ...[...(this.#direct.get(name) ?? [])].map((reader) =>
        reader === 'message_name' ? 'quoteAllIdentifiers' : reader,
      ),
      ...[...(this.#calls.get(name) ?? [])].flatMap((called) => [...this.#settings(called, seen)]),
    ])
  }

  /**
   * A function a project calls, which loses the settings where `takes` says so of those `name` reads,
   * once every function is recorded: where it reads none, unless told.
   */
  public<Item extends { name: string; parameters: unknown[]; body: RustStatement[] }>(
    name: string,
    item: Item,
    takes: (settings: readonly string[]) => boolean = (settings) => settings.length > 0,
  ): Item {
    this.record(name, item.body)
    const recorded = this.#qualified(name)
    const settled = {
      ...item,
      parameters: [
        { pattern: rust.binding(parameterName), type: settingsType },
        ...item.parameters,
      ],
    }
    this.#open.push({
      called: item.name,
      takes: () => takes([...this.#settings(recorded)]),
      parameters: settled.parameters,
      body: settled.body,
    })
    return settled
  }

  /**
   * An item that takes the settings as the public function `name` reads them, with `takes` as there: made with
   * them, and once more without where it proves to take none.
   */
  either<Item extends object>(
    name: string,
    made: (settings: boolean) => Item,
    takes: (settings: readonly string[]) => boolean,
  ): Item {
    const recorded = this.#qualified(name)
    const item = made(true)
    this.#choices.push({
      takes: () => takes([...this.#settings(recorded)]),
      remake: () => void Object.assign(item, made(false)),
    })
    return item
  }

  /** Decides which of those take the settings, before any is printed. */
  settle(): void {
    for (const { takes, remake } of this.#choices) if (!takes()) remake()
    const without = this.#open.filter(({ takes }) => !takes())
    const called = new Set(without.map((item) => item.called))
    for (const { parameters, body } of without) {
      parameters.shift()
      withoutSettings(body, called)
    }
  }
}

const isSettings = (item: RustExpression): boolean =>
  item.kind === 'path' && item.path.length === 1 && item.path[0] === parameterName

// Takes the settings from the calls of the functions that lost them, and gives every other call
// that passes them on none of them, in place.
function withoutSettings(node: unknown, lost: ReadonlySet<string>): void {
  if (node === null || typeof node !== 'object') return
  const call = node as RustExpression
  const callee =
    call.kind === 'method'
      ? call.name
      : call.kind === 'call' && call.callee.kind === 'path'
        ? call.callee.path.at(-1)
        : undefined
  if ((call.kind === 'method' || call.kind === 'call') && lost.has(callee ?? ''))
    call.arguments = call.arguments.filter((item) => !isSettings(item))
  for (const [key, value] of Object.entries(node)) {
    if (value !== null && typeof value === 'object' && isSettings(value as RustExpression))
      (node as Record<string, unknown>)[key] = rust.ref_(
        rust.call(rust.stdValue('Default', 'default')),
      )
    else withoutSettings(value, lost)
  }
}
