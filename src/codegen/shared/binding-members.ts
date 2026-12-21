import type { BindingMember } from './binding-manifest.js'
import type { SettingName } from './settings.js'

// What a signature does not say of a hand-written member of the runtime packages that takes the
// settings: that the three targets' spellings are one member, the name a generated package binds
// it by where that is not the member's own, the settings it reads, and when it decides. The
// packages' sources are read for the rest, and a member found in a package and missing here, or
// declared here and missing in a package, fails the manifest's build.
export interface BindingMemberDeclaration {
  readonly name: string
  readonly settings: readonly SettingName[]
  readonly decided?: BindingMember['decided']
  readonly typescript: { readonly module: string }
  readonly go: {
    readonly runtime: string
    readonly bound: string
    readonly decidedFailure?: string
  }
  readonly rust: {
    // The function's path in the crate, such as `Tsvector::parse`.
    readonly runtime: string
    readonly bound: string
    // The paths of the narrower error and of the variant holding it, from the crate's name.
    readonly decided?: { readonly failure: string; readonly variant: string }
  }
}

export const bindingMemberDeclarations: readonly BindingMemberDeclaration[] = []
