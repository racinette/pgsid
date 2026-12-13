import type { DomainInfo } from '../../catalog/types.js'
import { builtinCast, builtinMetadata } from '../../postgres/builtins/inventory.js'
import { rustCallableName } from '../../postgres/builtins/rust-name.js'
import { checkRustCallableNames } from './check-rust-source.js'

/**
 * How the server applies a type modifier when it reads a parameter of the type: through the
 * type's length coercion, given the modifier and, where it takes one, that the cast is implicit,
 * with `callable` the evaluator's name for it; or, where the type has no length coercion, by
 * relabelling the value, which leaves it as it is. Unsupported where the evaluator has no such
 * function, or where the type is the deployment's own, whose casts are not captured here.
 */
export type CheckTypeModifierCoercion =
  | { kind: 'function'; callable: string; explicit: boolean }
  | { kind: 'relabel' }
  | { kind: 'unsupported' }

export function checkTypeModifierCoercion(type: string): CheckTypeModifierCoercion {
  const conversion = builtinCast(type, type)
  // A pg_cast row from the type to itself with a function is its length coercion; without one the
  // server applies a RelabelType.
  if (!conversion?.implementation)
    return type.startsWith('pg_catalog.') ? { kind: 'relabel' } : { kind: 'unsupported' }
  const callable = builtinMetadata(conversion.implementation)
  if (
    callable.kind !== 'function' ||
    ![2, 3].includes(callable.args.length) ||
    callable.args[1] !== 'pg_catalog.int4' ||
    (callable.args.length === 3 && callable.args[2] !== 'pg_catalog.bool')
  )
    return { kind: 'unsupported' }
  const name = rustCallableName(callable)
  return checkRustCallableNames().has(name)
    ? { kind: 'function', callable: name, explicit: callable.args.length === 3 }
    : { kind: 'unsupported' }
}

/**
 * The type modifier the base type's input reads a value of a domain under, given the domain's chain
 * from it down to the domain over the base type: each level overrides the one above, so the bottom
 * domain's applies, as getBaseTypeAndTypmod resolves it. Null where the catalog did not record a
 * level's modifier.
 */
export function domainChainTypeMod(chain: readonly DomainInfo[]): number | null {
  let typeMod = -1
  for (const layer of chain) {
    if (layer.baseTypeMod === undefined) return null
    typeMod = layer.baseTypeMod
  }
  return typeMod
}
