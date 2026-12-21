import { join } from 'node:path'
import { go, printGoFile, type GoDeclaration, type GoExpression, type GoStatement } from './ast.js'
import { goNullArtifacts } from './nulls.js'
import { goRuntimeModule, runtimeSource } from './runtime-source.js'
import {
  bindingManifest,
  generatorVersion,
  memberDecides,
  type BindingMember,
} from '../shared/binding-manifest.js'
import {
  settingFields,
  settingPartName,
  type DeclaredSettings,
  type SettingField,
} from '../shared/settings.js'

// The package of a project's binding, and the name its files give the runtime package.
export const goBindingPackage = 'db'
const runtime = 'pgsid'

// The constant the runtime package of a version declares, which code generated for it names.
export const goVersionConstant = (version: string): string =>
  `IsVersion${version.replace(/[^0-9A-Za-z]/gu, '_')}`

const member = (name: string): GoExpression => go.selector(go.ident(runtime), name)
const declaredValue = (type: GoExpression, value: GoExpression): GoExpression =>
  go.composite(go.index(member('Null'), type), [
    go.keyValue('V', value),
    go.keyValue('Valid', go.ident('true')),
  ])
const integers = (values: readonly number[]): GoExpression =>
  go.composite(
    go.slice(go.ident('int32')),
    values.map((value) => go.number(value)),
  )

const settingValue = (field: SettingField, value: unknown): GoExpression => {
  const shape = field.shape
  if (shape === 'text') return declaredValue(go.ident('string'), go.string(value as string))
  if (shape === 'boolean') return declaredValue(go.ident('bool'), go.ident(String(value)))
  if (shape === 'integer') return declaredValue(go.ident('int32'), go.number(value as number))
  if (shape === 'texts')
    return declaredValue(
      go.slice(go.ident('string')),
      go.composite(
        go.slice(go.ident('string')),
        (value as readonly string[]).map((item) => go.string(item)),
      ),
    )
  const parts = value as Readonly<Record<string, unknown>>
  return declaredValue(
    member(shape.record),
    go.composite(
      member(shape.record),
      Object.entries(shape.fields).map(([name, part]) =>
        go.keyValue(
          settingPartName(name, 'go'),
          part === 'text'
            ? go.string(parts[name] as string)
            : integers(parts[name] as readonly number[]),
        ),
      ),
    ),
  )
}

// The settings variable is fixed text; what it holds is the function beneath it, built as nodes.
const settingsSource = `package ${goBindingPackage}

var Settings = declared()
`

const settingsFile = (version: string, declared: DeclaredSettings, importPath: string): string => {
  const values: Readonly<Record<string, unknown>> = declared
  return printGoFile({
    package: goBindingPackage,
    imports: [{ alias: runtime, path: importPath }],
    source: settingsSource,
    declarations: [
      go.const('_', member(goVersionConstant(version))),
      go.function(
        'declared',
        [],
        [{ type: member('Settings') }],
        [
          go.return(
            go.composite(
              member('Settings'),
              settingFields.flatMap((field) =>
                values[field.name] === undefined
                  ? []
                  : [go.keyValue(field.go, settingValue(field, values[field.name]))],
              ),
            ),
          ),
        ],
      ),
    ],
  })
}

// A member with the project's settings given: a function of the member's other parameters, and of
// the value first where the member is a method. Where the member decides under the declared
// settings its failure is the narrower type, and any other failure is a defect.
const boundFunction = (item: BindingMember, decides: boolean): GoDeclaration => {
  const target = item.go
  const typeParameters = target.typeParameters.map((parameter) => ({
    names: [parameter.name],
    type: go.parsed(parameter.type),
  }))
  const method = target.runtime.includes('.') ? target.runtime.split('.')[1]! : undefined
  if ((method === undefined) !== (target.receiver === undefined))
    throw new Error(`pgsid: ${target.runtime} names a method exactly where it has a receiver`)
  // An instantiation of several type parameters is a node the tree has no form for.
  if (target.typeParameters.length > 1)
    throw new Error(`pgsid: ${target.runtime} has more type parameters than a binding writes`)
  const callee = target.receiver
    ? go.selector(go.ident(target.receiver.name), method!)
    : target.typeParameters.reduce<GoExpression>(
        (left, parameter) => go.index(left, go.ident(parameter.name)),
        member(target.runtime),
      )
  const call = go.call(callee, [
    go.ident('Settings'),
    ...target.parameters.map((parameter) => go.ident(parameter.name)),
  ])
  const narrowed = decides ? target.decidedFailure : undefined
  const results = target.results.map((type, index) => ({
    type: go.parsed(narrowed && index === target.results.length - 1 ? narrowed : type),
  }))
  const values = target.results.slice(0, -1).map((_, index) => go.ident(`bound${index}`))
  const body: GoStatement[] = narrowed
    ? [
        go.assign([...values, go.ident('boundFailure')], [call]),
        go.if(go.equal(go.ident('boundFailure'), go.ident('nil')), [
          go.return(...values, go.ident('nil')),
        ]),
        go.assign(
          [go.ident('boundDecided'), go.ident('boundOK')],
          [go.parsed(`boundFailure.(${narrowed})`)],
        ),
        go.if(go.not(go.ident('boundOK')), [
          go.expression(
            go.call(go.ident('panic'), [
              go.parsed(
                `"pgsid: ${target.bound} waits on the database under the declared settings: " + boundFailure.Error()`,
              ),
            ]),
          ),
        ]),
        go.return(...values, go.ident('boundDecided')),
      ]
    : [target.results.length ? go.return(call) : go.expression(call)]
  return go.function(
    target.bound,
    [
      ...(target.receiver
        ? [{ names: [target.receiver.name], type: go.parsed(target.receiver.type) }]
        : []),
      ...target.parameters.map((parameter) => ({
        names: [parameter.name],
        type: go.parsed(parameter.type),
      })),
    ],
    results,
    body,
    undefined,
    typeParameters.length ? typeParameters : undefined,
  )
}

export interface GoBindingInput {
  readonly version: string
  readonly settings: DeclaredSettings
  // The import path of the runtime package: the module's, or a project's copy of it.
  readonly runtime: string
  readonly members: readonly BindingMember[]
}

// A project's binding, each file by its name in the binding's package: the settings, and the
// members that take them.
export function renderGoBinding(input: GoBindingInput): Record<string, string> {
  return {
    'settings.go': settingsFile(input.version, input.settings, input.runtime),
    ...(input.members.length
      ? {
          'bound.go': printGoFile({
            package: goBindingPackage,
            imports: [{ alias: runtime, path: input.runtime }],
            declarations: input.members.map((item) =>
              boundFunction(item, memberDecides(item, input.settings)),
            ),
          }),
        }
      : {}),
  }
}

// The binding of a project that copies the runtime, under its value package's directory: the
// binding's package, and beside it a package of the runtime's settings type and version, which
// the binding names as it would name the runtime module.
export function goBindingArtifacts(
  valueDirectory: string,
  valueImportPath: string,
  settings: DeclaredSettings,
): { path: string; content: string }[] {
  const copied = (source: string): string =>
    printGoFile({ package: runtime, imports: [], declarations: [], source })
  return [
    goNullArtifacts(valueDirectory, valueImportPath)[0]!,
    {
      path: join(valueDirectory, 'runtime', 'null.go'),
      content: copied(
        runtimeSource('null-alias.go').replaceAll(
          `"${goRuntimeModule}/null"`,
          `"${valueImportPath}/null"`,
        ),
      ),
    },
    ...(['settings.go', 'version.go'] as const).map((name) => ({
      path: join(valueDirectory, 'runtime', name),
      content: copied(runtimeSource(name)),
    })),
    ...Object.entries(
      renderGoBinding({
        version: generatorVersion(),
        settings,
        runtime: `${valueImportPath}/runtime`,
        members: bindingManifest().members,
      }),
    ).map(([name, content]) => ({ path: join(valueDirectory, goBindingPackage, name), content })),
  ]
}
