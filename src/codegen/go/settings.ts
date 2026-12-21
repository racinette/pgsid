import { join } from 'node:path'
import { go, printGoFile, type GoDeclaration, type GoExpression } from './ast.js'
import { goProjectPackage } from './nulls.js'
import { goRuntimeModule } from './runtime-source.js'
import { generatorVersion } from '../shared/generator-version.js'
import {
  declaredSettings,
  settingMember,
  type DeclaredSettings,
  type SettingField,
} from '../shared/settings.js'

// The package of a project's settings, beneath its value directory, and the name its file gives
// the runtime package.
export const goSettingsPackage = 'settings'
const runtime = 'pgsid'

// The constant the runtime package of a version declares, which code generated for it names.
export const goVersionConstant = (version: string): string =>
  `IsVersion${version.replace(/[^0-9A-Za-z]/gu, '_')}`

const member = (name: string): GoExpression => go.selector(go.ident(runtime), name)
const list = (type: string, values: readonly (number | bigint)[]): GoExpression =>
  go.composite(
    go.slice(go.ident(type)),
    values.map((value) => go.number(value)),
  )
const made = (name: string, result: GoExpression): GoDeclaration =>
  go.function(name, [], [{ type: member(name) }], [go.return(result)])

// A declared setting, by its type's name: a constant where Go has constants of the type, and
// where the type holds several parts, a function that returns the value.
const declaration = (field: SettingField, value: unknown): GoDeclaration => {
  const shape = field.shape
  switch (shape.kind) {
    case 'enum':
      return go.const(
        field.go,
        member(`${field.go}${settingMember(field, shape.members, value).go}`),
      )
    case 'boolean':
      return go.const(field.go, go.ident(String(value as boolean)), member(field.go))
    case 'integer':
      return go.const(field.go, go.number(value as number), member(field.go))
    case 'text':
      return go.const(field.go, go.string(value as string), member(field.go))
    case 'dateStyle': {
      const parts = value as { format: string; order: string }
      return made(
        field.go,
        go.composite(member(field.go), [
          go.keyValue(
            'Format',
            member(`${field.go}Format${settingMember(field, shape.format, parts.format).go}`),
          ),
          go.keyValue(
            'Order',
            member(`${field.go}Order${settingMember(field, shape.order, parts.order).go}`),
          ),
        ]),
      )
    }
    case 'regexCharacterProfile': {
      const parts = value as { ranges: readonly number[]; cases: readonly number[] }
      return made(
        field.go,
        go.call(member(`MustNew${field.go}`), [
          list('int32', parts.ranges),
          list('int32', parts.cases),
        ]),
      )
    }
    case 'words':
      return made(
        field.go,
        go.call(member(`MustNew${field.go}`), [
          list(
            'uint64',
            (value as readonly string[]).map((word) => BigInt(`0x${word}`)),
          ),
        ]),
      )
  }
}

export interface GoSettingsInput {
  readonly settings: DeclaredSettings
  // The import path of the runtime package.
  readonly runtime: string
}

/**
 * A project's settings package: each setting the project declares, by the name of the runtime
 * package's type for it, and nothing for a setting it does not declare. The package declares no
 * variable.
 */
export function renderGoSettings(input: GoSettingsInput): string {
  const declared = declaredSettings(input.settings)
  return printGoFile({
    package: goSettingsPackage,
    // A file that declares nothing names nothing of the runtime package.
    imports: declared.length ? [{ alias: runtime, path: input.runtime }] : [],
    declarations: declared.map(({ field, value }) => declaration(field, value)),
  })
}

// The file of a project's own package that names the runtime package's version, so that the
// package compiles against no other.
export function renderGoVersion(version: string, runtimePath: string): string {
  return printGoFile({
    package: goProjectPackage,
    imports: [{ alias: runtime, path: runtimePath }],
    declarations: [go.const('_', member(goVersionConstant(version)))],
  })
}

// What a value directory holds of the project's settings and of the generator's version: the
// settings package, and the version's file in the project's own package.
export function goSettingsArtifacts(
  valueDirectory: string,
  settings: DeclaredSettings,
): { path: string; content: string }[] {
  return [
    {
      path: join(valueDirectory, goProjectPackage, 'version.go'),
      content: renderGoVersion(generatorVersion(), goRuntimeModule),
    },
    {
      path: join(valueDirectory, goSettingsPackage, 'settings.go'),
      content: renderGoSettings({ settings, runtime: goRuntimeModule }),
    },
  ]
}
