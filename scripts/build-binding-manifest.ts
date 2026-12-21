import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { parseRust } from '../tools/check-transpiler/typescript/rust-wasm.js'
import type { RustType } from '../src/codegen/rust/ast.js'
import {
  bindingManifestAsset,
  type BindingManifest,
  type BindingMember,
  type GoBindingParameter,
  type RustBindingParameter,
} from '../src/codegen/shared/binding-manifest.js'
import {
  bindingMemberDeclarations,
  type BindingMemberDeclaration,
} from '../src/codegen/shared/binding-members.js'
import { checkRustAsset } from '../src/codegen/shared/check-rust-assets.js'
import { settingFields } from '../src/codegen/shared/settings.js'
import { packageVersion } from './build-runtime-packages.js'

// The binding manifest: the members of the three runtime packages whose first parameter is the
// settings type, read from each package's sources and joined with what is declared of each. The
// generator carries it among its assets and binds each member in a project's generated code.
const repository = fileURLToPath(new URL('../', import.meta.url))
const asset = join(repository, 'src/codegen/go/assets', bindingManifestAsset)
const settingsType = 'Settings'

export interface TypescriptSurfaceMember {
  readonly module: string
  readonly name: string
}
export interface GoSurfaceMember {
  readonly runtime: string
  readonly typeParameters: readonly GoBindingParameter[]
  readonly receiver?: GoBindingParameter
  readonly parameters: readonly GoBindingParameter[]
  readonly results: readonly string[]
}
export interface RustSurfaceMember {
  readonly path: readonly string[]
  readonly receiver?: RustType
  readonly parameters: readonly RustBindingParameter[]
  readonly result?: RustType
}
export interface RuntimeSurfaces {
  readonly typescript: readonly TypescriptSurfaceMember[]
  readonly go: readonly GoSurfaceMember[]
  readonly rust: readonly RustSurfaceMember[]
}

const takesSettings = (parameter: ts.ParameterDeclaration | undefined): boolean => {
  const type = parameter?.type
  if (!type || !ts.isTypeReferenceNode(type) || type.typeArguments) return false
  const name = type.typeName
  return (ts.isIdentifier(name) ? name : name.right).text === settingsType
}
const exported = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)

// The exported functions of a package's modules, each module by its path there, that take the
// settings first: function declarations, constants holding a function, and the methods of
// exported classes, a method by its class and its name.
export function typescriptSurface(
  modules: Readonly<Record<string, string>>,
): TypescriptSurfaceMember[] {
  const members: TypescriptSurfaceMember[] = []
  for (const [path, source] of Object.entries(modules)) {
    const module = path.replace(/\.ts$/u, '')
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
    for (const statement of file.statements) {
      if (!exported(statement)) continue
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        if (takesSettings(statement.parameters[0]))
          members.push({ module, name: statement.name.text })
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const value = declaration.initializer
          if (
            ts.isIdentifier(declaration.name) &&
            value &&
            (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
            takesSettings(value.parameters[0])
          )
            members.push({ module, name: declaration.name.text })
        }
      } else if (ts.isClassDeclaration(statement) && statement.name) {
        for (const item of statement.members)
          if (
            ts.isMethodDeclaration(item) &&
            ts.isIdentifier(item.name) &&
            !(ts.getModifiers(item) ?? []).some(
              (modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword,
            ) &&
            takesSettings(item.parameters[0])
          )
            members.push({ module, name: `${statement.name.text}.${item.name.text}` })
      }
    }
  }
  return members.sort((left, right) =>
    `${left.module}:${left.name}` < `${right.module}:${right.name}` ? -1 : 1,
  )
}

// The same of the Go package in a directory, read with the go tool's own parser.
export function goSurface(directory: string): GoSurfaceMember[] {
  const output = execFileSync(
    process.env['PGSID_GO_BINARY'] ?? 'go',
    ['run', '.', '-dir', directory, '-settings', settingsType],
    {
      cwd: join(repository, 'tools/binding-surface'),
      encoding: 'utf8',
      env: { ...process.env, GOFLAGS: '-mod=mod', GOWORK: 'off' },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  return (JSON.parse(output) as { members: GoSurfaceMember[] }).members
}

// The same of a crate's source files.
export function rustSurface(sources: readonly string[], crate: string): RustSurfaceMember[] {
  const { members } = JSON.parse(
    parseRust(
      JSON.stringify({ schemaVersion: 1, surface: { sources, settings: settingsType, crate } }),
      checkRustAsset('check-rust-parser.wasm'),
    ),
  ) as { members: RustSurfaceMember[] }
  return members.sort((left, right) => (left.path.join('::') < right.path.join('::') ? -1 : 1))
}

const rustPath = (text: string): RustType => ({ kind: 'path', path: text.split('::') })

// The manifest of the members declared, each with the signature its packages give it. A member a
// package has and the declarations lack, or the reverse, is an error naming it: the three targets
// then do not hold the same members.
export function assembleBindingManifest(
  version: string,
  declarations: readonly BindingMemberDeclaration[],
  surfaces: RuntimeSurfaces,
): BindingManifest {
  const problems: string[] = []
  const known = new Set<string>(settingFields.map((field) => field.name))
  const compare = (target: string, declared: readonly string[], found: readonly string[]): void => {
    for (const name of found)
      if (!declared.includes(name))
        problems.push(`${target}: ${name} takes the settings and is not declared`)
    for (const name of declared)
      if (!found.includes(name))
        problems.push(`${target}: ${name} is declared and takes no settings in the package`)
  }
  compare(
    'TypeScript',
    declarations.map((item) => `${item.typescript.module}:${item.name}`),
    surfaces.typescript.map((item) => `${item.module}:${item.name}`),
  )
  compare(
    'Go',
    declarations.map((item) => item.go.runtime),
    surfaces.go.map((item) => item.runtime),
  )
  compare(
    'Rust',
    declarations.map((item) => item.rust.runtime),
    surfaces.rust.map((item) => item.path.join('::')),
  )
  const names = new Set<string>()
  for (const item of declarations) {
    if (names.has(item.name)) problems.push(`${item.name} is declared twice`)
    names.add(item.name)
    if (!item.settings.length) problems.push(`${item.name} is declared to read no setting`)
    for (const name of [...item.settings, ...Object.keys(item.decided ?? {})])
      if (!known.has(name)) problems.push(`${item.name} names the setting ${name}, which is none`)
    for (const name of Object.keys(item.decided ?? {}))
      if (!(item.settings as readonly string[]).includes(name))
        problems.push(`${item.name} decides by ${name}, which it is not declared to read`)
  }
  if (problems.length) throw new Error(`The binding manifest:\n  ${problems.join('\n  ')}`)
  const members = declarations.map((item): BindingMember => {
    const go = surfaces.go.find((found) => found.runtime === item.go.runtime)!
    const rust = surfaces.rust.find((found) => found.path.join('::') === item.rust.runtime)!
    return {
      name: item.name,
      settings: [...item.settings].sort(),
      ...(item.decided ? { decided: item.decided } : {}),
      typescript: { module: item.typescript.module },
      go: {
        runtime: go.runtime,
        bound: item.go.bound,
        typeParameters: go.typeParameters,
        ...(go.receiver ? { receiver: go.receiver } : {}),
        parameters: go.parameters,
        results: go.results,
        ...(item.go.decidedFailure ? { decidedFailure: item.go.decidedFailure } : {}),
      },
      rust: {
        runtime: rust.path,
        bound: item.rust.bound,
        ...(rust.receiver ? { receiver: rust.receiver } : {}),
        parameters: rust.parameters,
        ...(rust.result ? { result: rust.result } : {}),
        ...(item.rust.decided
          ? {
              decided: {
                failure: rustPath(item.rust.decided.failure),
                variant: item.rust.decided.variant.split('::'),
              },
            }
          : {}),
      },
    }
  })
  return { version, members: members.sort((left, right) => (left.name < right.name ? -1 : 1)) }
}

const sourcesUnder = (
  directory: string,
  extension: string,
  skip?: string,
): Record<string, string> =>
  Object.fromEntries(
    readdirSync(directory, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
      .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
      .filter((path) => !skip || !path.startsWith(skip))
      .sort()
      .map((path) => [path, readFileSync(join(directory, path), 'utf8')]),
  )

// The three packages' surfaces as the repository holds them. The TypeScript package's sources are
// built, so they are read after `pnpm runtime-packages:build`; its evaluator modules are the
// translation, which takes no settings type.
export function runtimeSurfaces(): RuntimeSurfaces {
  return {
    typescript: typescriptSurface(
      sourcesUnder(join(repository, 'packages/runtime/src'), '.ts', 'evaluator/'),
    ),
    go: goSurface(join(repository, 'go')),
    rust: rustSurface(
      Object.values(sourcesUnder(join(repository, 'crates/pgsid/src'), '.rs')),
      'pgsid',
    ),
  }
}

export const builtBindingManifest = (): string =>
  JSON.stringify(
    assembleBindingManifest(packageVersion(), bindingMemberDeclarations, runtimeSurfaces()),
    null,
    2,
  ) + '\n'

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = builtBindingManifest()
  if (process.argv.includes('--check')) {
    if (!existsSync(asset) || readFileSync(asset, 'utf8') !== built) {
      console.error(`${relative(repository, asset)}: stale; run pnpm binding-manifest:build`)
      process.exit(1)
    }
  } else writeFileSync(asset, built)
}
