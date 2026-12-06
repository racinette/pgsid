import { builtinCast, builtinMetadata } from '../../postgres/builtins/inventory.js'
import {
  isCtypeCallable,
  isRegexArrayCallable,
  isTextOrderingCallable,
  supportsTextCallableCollation,
} from '../../sql-semantics/collation.js'
import type { SqlCallableExpression } from '../../sql-semantics/expressions.js'
import type { CheckExecutionContext } from './check-rust-evaluator.js'
import { checkRustRuntimeParameters } from './check-trigonometry-context.js'

type TextCall =
  | Pick<
      Extract<SqlCallableExpression, { kind: 'operator' | 'function' }>,
      'kind' | 'signature' | 'collation' | 'collationDefault'
    >
  | { readonly kind: 'cast'; readonly signature: string }

type CollationContext = Pick<
  CheckExecutionContext,
  'defaultCollation' | 'defaultCtype' | 'regexCharacterProfile'
>

// A SQL entry point takes only values that cannot be mutated, so the runtime gives a function
// that classifies characters by a captured regex profile a second entry point taking the
// profile's tables, named after the first.
export function regexProfiledName(rustName: string): string {
  return rustName.replace(/^sql__/u, 'regex_profiled__')
}

const textTypes = [
  'pg_catalog.name',
  'pg_catalog.text',
  'pg_catalog."varchar"',
  'pg_catalog.bpchar',
]

// How a call of a builtin that reads text is evaluated as to its collation.
export type TextCallCollation = {
  // The call orders text under the database's default collation.
  readonly defaultOrdering: boolean
  // The call reads the default collation's ctype: casing, case-insensitive matching, regex.
  readonly defaultCtype: boolean
  // Under a libc ctype other than C, regular expressions classify characters past ASCII as the
  // server's library does, which a declared character profile captures where the runtime
  // takes one.
  readonly profiledCtype: boolean
  // A strict call answers NULL on a NULL argument before any collation is consulted, so only
  // its other rows wait on what the catalog says about a declared collation.
  readonly declared: boolean
  readonly textArgument: boolean
  // The collation the evaluator applies, where it applies one.
  readonly collation: string | undefined
}

export function textCallCollation(call: TextCall, context: CollationContext): TextCallCollation {
  const metadata = builtinMetadata(call.signature)
  const implementation =
    metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  const defaultOrdering =
    call.kind !== 'cast' && call.collationDefault === true && isTextOrderingCallable(call.signature)
  const defaultCtype =
    call.kind !== 'cast' && call.collationDefault === true && isCtypeCallable(call.signature)
  const profiledCtype =
    (defaultCtype ||
      (call.kind !== 'cast' &&
        call.collationDefault === true &&
        isRegexArrayCallable(call.signature))) &&
    context.defaultCtype === 'C.UTF-8' &&
    context.regexCharacterProfile !== undefined &&
    implementation.kind === 'function' &&
    checkRustRuntimeParameters(regexProfiledName(implementation.rustName)).includes(
      'regex_profile_supplied',
    )
  const textArgument = implementation.args.some((type) => textTypes.includes(type))
  return {
    defaultOrdering,
    defaultCtype,
    profiledCtype,
    declared:
      textArgument &&
      call.kind !== 'cast' &&
      call.collation !== undefined &&
      implementation.strict === true,
    textArgument,
    collation:
      (defaultOrdering && context.defaultCollation === 'C') ||
      (defaultCtype && context.defaultCtype === 'C') ||
      profiledCtype
        ? 'C'
        : call.kind === 'cast'
          ? undefined
          : call.collation,
  }
}

// What a call's result waits on where the evaluator does not apply the collation it is under: the
// database's default ctype where none is declared; the character profile a declared libc ctype
// other than C classifies characters by, where the runtime takes one and none is declared; the
// server's C library, where it takes none; the database's default ordering; or the collation the
// catalog names. Null where it applies the collation itself or reads none.
export type TextCollationWait = 'ctype' | 'profile' | 'library' | 'ordering' | 'declared'

export function textCollationWait(
  call: TextCall,
  context: CollationContext,
): TextCollationWait | null {
  if (call.signature === builtinCast('pg_catalog.text', 'pg_catalog.xml')?.implementation)
    return null
  const collation = textCallCollation(call, context)
  // These classify characters and fold case themselves, as the C ctype and a declared profile do.
  if (isRegexArrayCallable(call.signature)) {
    if (call.kind === 'cast' || call.collation === 'C' || collation.profiledCtype) return null
    if (call.collationDefault !== true) return call.collation === undefined ? null : 'declared'
    if (context.defaultCtype === 'C') return null
  } else if (supportsTextCallableCollation(call.signature, collation.collation)) return null
  if (collation.defaultCtype || isRegexArrayCallable(call.signature)) {
    if (context.defaultCtype === undefined) return 'ctype'
    const metadata = builtinMetadata(call.signature)
    const implementation =
      metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
    return context.defaultCtype === 'C.UTF-8' &&
      context.regexCharacterProfile === undefined &&
      implementation.kind === 'function' &&
      checkRustRuntimeParameters(regexProfiledName(implementation.rustName)).includes(
        'regex_profile_supplied',
      )
      ? 'profile'
      : 'library'
  }
  if (collation.defaultOrdering) return 'ordering'
  return collation.declared ? 'declared' : null
}
