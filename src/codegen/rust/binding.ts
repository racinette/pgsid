import { rust, rustStdPath, type RustExpression, type RustItem, type RustType } from './ast.js'
import { memberDecides, type BindingMember } from '../shared/binding-manifest.js'
import { settingFields, type DeclaredSettings, type SettingField } from '../shared/settings.js'

const some = (value: RustExpression): RustExpression => rust.call(rust.stdValue('Some'), value)
const borrowed = (value: RustExpression): RustExpression =>
  rust.call(rust.expressionPath('', 'std', 'borrow', 'Cow', 'Borrowed'), value)
const text = (value: string): RustExpression => borrowed(rust.string(value))
const list = (items: RustExpression[]): RustExpression =>
  borrowed({ kind: 'unary', operator: '&', operand: { kind: 'array', items } })

const settingValue = (
  field: SettingField,
  value: unknown,
  runtime: readonly string[],
): RustExpression => {
  const shape = field.shape
  if (shape === 'text') return text(value as string)
  if (shape === 'boolean') return rust.bool(value as boolean)
  if (shape === 'integer') return rust.number(value as number)
  if (shape === 'texts') return list((value as readonly string[]).map(text))
  const parts = value as Readonly<Record<string, unknown>>
  return {
    kind: 'struct',
    path: [...runtime, shape.record],
    fields: Object.entries(shape.fields).map(([name, part]) => ({
      name,
      value:
        part === 'text'
          ? text(parts[name] as string)
          : list((parts[name] as readonly number[]).map((item) => rust.number(item))),
    })),
  }
}

// A type of the manifest, whose paths into the crate start at its name, with those paths starting
// where the binding reaches the runtime instead.
const placed = (type: RustType, runtime: readonly string[]): RustType => {
  const each = (items: RustType[]): RustType[] => items.map((item) => placed(item, runtime))
  switch (type.kind) {
    case 'path':
      return {
        kind: 'path',
        path: type.path[0] === 'pgsid' ? [...runtime, ...type.path.slice(1)] : type.path,
        ...(type.generics ? { generics: each(type.generics) } : {}),
      }
    case 'reference':
      return { ...type, type: placed(type.type, runtime) }
    case 'slice':
      return { kind: 'slice', type: placed(type.type, runtime) }
    case 'tuple':
      return { kind: 'tuple', items: each(type.items) }
    default:
      throw new Error(`pgsid: a bound member's signature holds a ${type.kind} type`)
  }
}

const result = (type: RustType): { ok: RustType; error: RustType } | undefined =>
  type.kind === 'path' && type.path.at(-1) === 'Result' && type.generics?.length === 2
    ? { ok: type.generics[0]!, error: type.generics[1]! }
    : undefined

// A member with the project's settings given: a function of the member's other parameters, and of
// the value first where the member is a method. Where the member decides under the declared
// settings its error is the narrower type, and any other error is a defect.
const boundFunction = (
  item: BindingMember,
  decides: boolean,
  runtime: readonly string[],
): RustItem => {
  const target = item.rust
  const settings: RustExpression = { kind: 'unary', operator: '&', operand: rust.ident('SETTINGS') }
  const arguments_ = target.parameters.map((parameter) => rust.ident(parameter.name))
  const call = target.receiver
    ? rust.method(rust.ident('value'), target.runtime.at(-1)!, settings, ...arguments_)
    : rust.call(rust.expressionPath(...runtime, ...target.runtime), settings, ...arguments_)
  const wide = target.result ? placed(target.result, runtime) : undefined
  const parts = wide && decides && target.decided ? result(wide) : undefined
  const decided = parts && target.decided
  return {
    kind: 'fn',
    name: target.bound,
    visibility: 'pub',
    parameters: [
      ...(target.receiver
        ? [
            {
              pattern: { kind: 'ident' as const, name: 'value' },
              type: placed(target.receiver, runtime),
            },
          ]
        : []),
      ...target.parameters.map((parameter) => ({
        pattern: { kind: 'ident' as const, name: parameter.name },
        type: placed(parameter.type, runtime),
      })),
    ],
    ...(wide
      ? { result: decided ? rust.result(parts.ok, placed(decided.failure, runtime)) : wide }
      : {}),
    body: [
      {
        kind: 'expression',
        semicolon: false,
        value: decided
          ? {
              kind: 'match',
              value: call,
              arms: [
                {
                  pattern: {
                    kind: 'tuple-struct',
                    path: rustStdPath('Ok'),
                    items: [{ kind: 'ident', name: 'bound' }],
                  },
                  body: rust.call(rust.stdValue('Ok'), rust.ident('bound')),
                },
                {
                  pattern: {
                    kind: 'tuple-struct',
                    path: rustStdPath('Err'),
                    items: [
                      {
                        kind: 'tuple-struct',
                        path: [...runtime, ...decided.variant.slice(1)],
                        items: [{ kind: 'ident', name: 'bound' }],
                      },
                    ],
                  },
                  body: rust.call(rust.stdValue('Err'), rust.ident('bound')),
                },
                {
                  pattern: {
                    kind: 'tuple-struct',
                    path: rustStdPath('Err'),
                    items: [{ kind: 'ident', name: 'bound' }],
                  },
                  body: {
                    kind: 'macro',
                    name: 'panic',
                    arguments: [
                      rust.string(
                        `pgsid: ${target.bound} waits on the database under the declared settings: {}`,
                      ),
                      rust.ident('bound'),
                    ],
                  },
                },
              ],
            }
          : call,
      },
    ],
  }
}

export interface RustBindingInput {
  readonly version: string
  readonly settings: DeclaredSettings
  // The path the binding's module reaches the runtime by: the crate's, or that of a project's
  // copy of it.
  readonly runtime: readonly string[]
  readonly members: readonly BindingMember[]
}

// A project's binding, as items of the module that holds it: the declared settings as a constant,
// the version it was generated for asserted against the runtime's, and the members that take the
// settings.
export function rustBindingItems(input: RustBindingInput): RustItem[] {
  const runtime = input.runtime
  const values: Readonly<Record<string, unknown>> = input.settings
  return [
    {
      kind: 'const',
      name: 'SETTINGS',
      visibility: 'pub',
      type: rust.path(...runtime, 'Settings'),
      value: {
        kind: 'struct',
        path: [...runtime, 'Settings'],
        fields: settingFields.map((field) => ({
          name: field.rust,
          value:
            values[field.name] === undefined
              ? rust.stdValue('None')
              : some(settingValue(field, values[field.name], runtime)),
        })),
      },
      doc: 'The settings the project declares.',
    },
    {
      kind: 'const',
      name: '_',
      type: { kind: 'tuple', items: [] },
      value: {
        kind: 'macro',
        name: 'assert',
        arguments: [
          rust.call(rust.expressionPath(...runtime, 'version_is'), rust.string(input.version)),
          rust.string(
            `pgsid: this code was generated by pgsid ${input.version}, and the runtime beside it has another version`,
          ),
        ],
      },
    },
    ...input.members.map((item) =>
      boundFunction(item, memberDecides(item, input.settings), runtime),
    ),
  ]
}
