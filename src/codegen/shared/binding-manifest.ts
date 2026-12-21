import type { RustType } from '../rust/ast.js'
import { checkRustAsset } from './check-rust-assets.js'
import type { DeclaredSettings, SettingName } from './settings.js'

// The binding manifest: the members of the runtime packages that take the settings, which a
// project's generated code binds to the settings the project declares. It is built with the
// packages and names each member once, with its spelling and signature in each target.

// A parameter after the settings, as a Go source type and as a Rust type.
export interface GoBindingParameter {
  readonly name: string
  readonly type: string
}
export interface RustBindingParameter {
  readonly name: string
  readonly type: RustType
}

export interface BindingMember {
  // The member's one name, which is also its export in TypeScript.
  readonly name: string
  // The settings the member reads, sorted.
  readonly settings: readonly SettingName[]
  // Where declared settings leave the member nothing to wait on: for each setting named, the
  // declared values under which it decides, or any declared value. A member without this waits on
  // the database whatever is declared, so its bound form keeps the runtime member's type.
  readonly decided?: Readonly<
    Partial<Record<SettingName, readonly (string | number | boolean)[] | 'declared'>>
  >
  readonly typescript: {
    // The package module that exports it, as its path in the package without the extension.
    readonly module: string
  }
  readonly go: {
    // The function's name, or a method's as `Type.Method`.
    readonly runtime: string
    // The name the generated package declares it by.
    readonly bound: string
    readonly typeParameters: readonly GoBindingParameter[]
    // The value a method is called on, which the bound function takes first.
    readonly receiver?: GoBindingParameter
    readonly parameters: readonly GoBindingParameter[]
    readonly results: readonly string[]
    // The failure type the last result narrows to where the member decides.
    readonly decidedFailure?: string
  }
  readonly rust: {
    // The function's path in the crate, such as `Tsvector::parse`.
    readonly runtime: readonly string[]
    readonly bound: string
    readonly receiver?: RustType
    readonly parameters: readonly RustBindingParameter[]
    readonly result?: RustType
    // Where the member decides, the type of the error its result then has, and the variant of
    // the runtime member's error that holds it.
    readonly decided?: { readonly failure: RustType; readonly variant: readonly string[] }
  }
}

export interface BindingManifest {
  // The version of the generator and of the packages the manifest was built with.
  readonly version: string
  readonly members: readonly BindingMember[]
}

export const bindingManifestAsset = 'binding-manifest.json'

let loaded: BindingManifest | undefined
export const bindingManifest = (): BindingManifest =>
  (loaded ??= JSON.parse(checkRustAsset(bindingManifestAsset).toString('utf8')) as BindingManifest)

// The generator's own version, which is the version of the runtime packages its code runs on.
export const generatorVersion = (): string => bindingManifest().version

// Whether the member decides under the settings a project declares, so that its bound form has no
// answer that waits on the database.
export const memberDecides = (member: BindingMember, declared: DeclaredSettings): boolean => {
  if (!member.decided) return false
  const values: Readonly<Record<string, unknown>> = declared
  return Object.entries(member.decided).every(([name, accepted]) => {
    const value = values[name]
    if (value === undefined) return false
    return accepted === 'declared' || accepted.some((item) => item === value)
  })
}
