import { builtinCast, builtinMetadata } from '../../postgres/builtins/inventory.js'
import {
  isCtypeCallable,
  isRegexArrayCallable,
  isTextOrderingCallable,
  supportsTextCallableCollation,
} from '../../sql-semantics/collation.js'
import type { SqlCallableExpression } from '../../sql-semantics/expressions.js'

type TextCall =
  | Pick<
      Extract<SqlCallableExpression, { kind: 'operator' | 'function' }>,
      'kind' | 'signature' | 'collation' | 'collationDefault' | 'ctype'
    >
  | { readonly kind: 'cast'; readonly signature: string }

// What a lowering has established of the settings an entry takes: whether the database's default
// collation is C and whether the order of jsonb is known. A fact absent is not established.
export type KnownSettings = {
  readonly collationC?: boolean
  readonly jsonbOrder?: boolean
}

// A SQL entry point takes the SQL function's arguments, so the runtime gives a function that asks a
// character type anything a second entry point, which also takes how far that is known.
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
  // The runtime decides the call by how far the character type of its collation is known.
  readonly profiledCtype: boolean
  // A strict call answers NULL on a NULL argument before any collation is consulted, so only
  // its other rows wait on what the catalog says about a declared collation.
  readonly declared: boolean
  readonly textArgument: boolean
  // The collation the evaluator applies, where it applies one.
  readonly collation: string | undefined
}

// Whether the call asks the character type of its collation, C's apart, and nothing else of it: the
// database's own, or that of a collation the catalog tells it of.
const readsCtype = (call: TextCall): boolean =>
  call.kind !== 'cast' &&
  (isRegexArrayCallable(call.signature) ||
    (isCtypeCallable(call.signature) &&
      (call.collationDefault === true || (call.ctype !== undefined && call.collation !== 'C'))))

export function textCallCollation(call: TextCall, known: KnownSettings): TextCallCollation {
  const metadata = builtinMetadata(call.signature)
  const implementation =
    metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  const defaultOrdering =
    call.kind !== 'cast' && call.collationDefault === true && isTextOrderingCallable(call.signature)
  const profiledCtype = readsCtype(call)
  const textArgument = implementation.args.some((type) => textTypes.includes(type))
  return {
    defaultOrdering,
    profiledCtype,
    declared:
      textArgument &&
      call.kind !== 'cast' &&
      call.collation !== undefined &&
      implementation.strict === true,
    textArgument,
    collation:
      (defaultOrdering && known.collationC === true) || profiledCtype
        ? 'C'
        : call.kind === 'cast'
          ? undefined
          : call.collation,
  }
}

// The fact about the default collation that decides whether the evaluator computes the call: null
// where none does.
export function textCallFact(call: TextCall): keyof KnownSettings | null {
  const collation = textCallCollation(call, {})
  return !collation.defaultOrdering ||
    supportsTextCallableCollation(call.signature, collation.collation) ||
    !supportsTextCallableCollation(call.signature, 'C')
    ? null
    : 'collationC'
}

// What a call's result can wait on where its collation is not C: the database's character type, or
// that of a collation the catalog tells the type of, which are `ctype` and `named`; the database's
// ordering; or the collation the catalog names, of which no more is known. Null where it reads none.
export type TextCollationWait = 'ctype' | 'named' | 'ordering' | 'declared'

export function textCollationWait(call: TextCall): TextCollationWait | null {
  if (
    call.kind === 'cast' ||
    call.collation === 'C' ||
    call.signature === builtinCast('pg_catalog.text', 'pg_catalog.xml')?.implementation
  )
    return null
  const collation = textCallCollation(call, {})
  if (collation.profiledCtype) {
    if (call.collationDefault === true) return 'ctype'
    if (call.ctype !== undefined) return 'named'
    return call.collation === undefined ? null : 'declared'
  }
  if (supportsTextCallableCollation(call.signature, collation.collation)) return null
  if (collation.defaultOrdering) return 'ordering'
  return collation.declared ? 'declared' : null
}
