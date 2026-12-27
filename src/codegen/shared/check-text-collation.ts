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
      'kind' | 'signature' | 'collation' | 'collationDefault' | 'ctype' | 'order'
    >
  | { readonly kind: 'cast'; readonly signature: string }

// What turns on the settings an entry takes: whether text is ordered by its characters' code points
// under the database's default collation or under a libc collation of the locale, and whether the
// order of jsonb is known.
export type SettingFact = 'defaultOrder' | `order ${string}` | 'jsonbOrder'

// What a lowering has established of them. A fact absent is not established.
export type KnownSettings = { readonly [fact in SettingFact]?: boolean }

// The fact that tells the order of a collation the catalog does not: null where none does.
export const orderFact = (of: {
  readonly collationDefault?: boolean
  readonly order?: string | null
}): Exclude<SettingFact, 'jsonbOrder'> | null =>
  of.collationDefault === true ? 'defaultOrder' : of.order ? `order ${of.order}` : null

export const orderLocale = (fact: `order ${string}`): string => fact.slice('order '.length)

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
  // What tells the order of text the call asks for, where the catalog does not.
  readonly ordering: Exclude<SettingFact, 'jsonbOrder'> | null
  // The runtime decides the call by how far the character type of its collation is known.
  readonly profiledCtype: boolean
  // A strict call answers NULL on a NULL argument before any collation is consulted, so only
  // its other rows wait on what the catalog says about a declared collation.
  readonly declared: boolean
  readonly textArgument: boolean
  // The collation the evaluator applies, where it applies one.
  readonly collation: string | undefined
}

// Whether the call asks the character type of its collation, C's apart: the database's own, or that of
// a collation the catalog tells it of.
const readsCtype = (call: TextCall): boolean =>
  call.kind !== 'cast' &&
  (isRegexArrayCallable(call.signature) ||
    (isCtypeCallable(call.signature) &&
      (call.collationDefault === true || call.ctype !== undefined)))

export function textCallCollation(call: TextCall, known: KnownSettings): TextCallCollation {
  const metadata = builtinMetadata(call.signature)
  const implementation =
    metadata.kind === 'operator' ? builtinMetadata(metadata.implementation) : metadata
  const ordering =
    call.kind !== 'cast' && isTextOrderingCallable(call.signature) ? orderFact(call) : null
  const profiledCtype = readsCtype(call)
  const textArgument = implementation.args.some((type) => textTypes.includes(type))
  return {
    ordering,
    profiledCtype,
    declared:
      textArgument &&
      call.kind !== 'cast' &&
      call.collation !== undefined &&
      implementation.strict === true,
    textArgument,
    collation:
      (ordering !== null && known[ordering] === true) || profiledCtype
        ? 'C'
        : call.kind === 'cast'
          ? undefined
          : call.collation,
  }
}

// The fact about the collation that decides whether the evaluator computes the call: null where none
// does.
export function textCallFact(call: TextCall): SettingFact | null {
  const { ordering, collation } = textCallCollation(call, {})
  return supportsTextCallableCollation(call.signature, collation) ||
    !supportsTextCallableCollation(call.signature, 'C')
    ? null
    : ordering
}

// What a call's result can wait on where its collation is not C: the database's character type, or
// that of a collation the catalog tells the type of, which are `ctype` and `named`, or
// `named-builtin` where it is the builtin provider's; the order of either, which are `ordering` and `named-ordering`; or the collation the catalog names, of which no
// more is known. Null where it reads none.
export type TextCollationWait =
  'ctype' | 'named' | 'named-builtin' | 'ordering' | 'named-ordering' | 'declared'

export function textCollationWait(call: TextCall): TextCollationWait | null {
  if (
    call.kind === 'cast' ||
    (call.collation === 'C' && call.ctype === undefined) ||
    call.signature === builtinCast('pg_catalog.text', 'pg_catalog.xml')?.implementation
  )
    return null
  const collation = textCallCollation(call, {})
  if (collation.profiledCtype) {
    if (call.collationDefault === true) return 'ctype'
    if (call.ctype !== undefined)
      return call.ctype.endsWith(' (builtin)') ? 'named-builtin' : 'named'
    return call.collation === undefined ? null : 'declared'
  }
  if (supportsTextCallableCollation(call.signature, collation.collation)) return null
  if (collation.ordering !== null)
    return collation.ordering === 'defaultOrder' ? 'ordering' : 'named-ordering'
  return collation.declared ? 'declared' : null
}
