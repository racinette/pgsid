import type { FunctionMetadata } from '../../src/postgres/builtins/catalog.js'
import { callableIdentity } from '../../src/postgres/builtins/catalog.js'
import {
  builtinCallables,
  builtinCast,
  builtinMetadata,
} from '../../src/postgres/builtins/inventory.js'
import type { BuiltinCallable } from '../../src/postgres/builtins/taxonomy.js'
import {
  isBooleanEquality,
  plannerSupportHandling,
} from '../../src/sql-semantics/expression-simplification.js'
import type { Catalog, Volatility } from './catalog.js'
import type { Step } from './steps.js'

// The kind of a step: what the binder, the planner's port and the emitter tell steps apart by, and
// nothing they do not. A construct is a kind of its own, as each is a node of its own to them.

const volatilities: Readonly<Record<Volatility, string>> = {
  i: 'immutable',
  s: 'stable',
  v: 'volatile',
}

// The function a call runs: an operator's is the function behind it, whose facts the planner reads.
const routineOf = (callable: BuiltinCallable): FunctionMetadata =>
  (callable.kind === 'operator'
    ? builtinMetadata(callable.implementation)
    : callable) as FunctionMetadata

// Whether some overload of the name, the call's own among them, turns the binder from resolving by
// exact and integer types to the general resolution: one that takes its operands' types as they
// are, coerces them to a common one, spreads them, or takes fewer with defaults.
function generallyResolved(callable: BuiltinCallable): boolean {
  const own = callable.args.length
  return builtinCallables().some((item) => {
    if (item.kind !== callable.kind || item.schema !== 'pg_catalog' || item.name !== callable.name)
      return false
    if (item.args.includes('pg_catalog.anyelement') || item.args.includes('pg_catalog."any"'))
      return true
    if (
      item.args.length === own &&
      item.args.some(
        (type) => type === 'pg_catalog.anycompatible' || type === 'pg_catalog.anycompatiblearray',
      )
    )
      return true
    if (item.kind !== 'function') return false
    return (
      item.variadic !== null ||
      (item.args.length > own && item.args.length - own <= item.numArgDefaults)
    )
  })
}

function callableKind(callable: BuiltinCallable, catalog: Catalog): string {
  const routine = routineOf(callable)
  const types = new Map([...catalog.types.values()].map((type) => [type.identity, type]))
  const pseudo = (identity: string): string | null => {
    const type = types.get(identity)
    return type?.kind === 'pseudo' ? type.key : null
  }
  const parameters = [
    ...new Set(callable.args.flatMap((identity) => pseudo(identity) ?? [])),
  ].sort()
  const result = pseudo(callable.result)
  const support =
    routine.plannerSupport !== undefined &&
    plannerSupportHandling(routine.plannerSupport) === 'simplifies'
      ? builtinMetadata(routine.plannerSupport).name
      : null
  const identity = callableIdentity(callable)
  const properties = [
    callable.strict ? 'strict' : 'not strict',
    volatilities[callable.volatility],
    ...(parameters.length > 0 ? [`over ${parameters.join(' and ')}`] : []),
    ...(result === null ? [] : [`giving ${result}`]),
    ...(routine.variadic === null
      ? []
      : [routine.variadic === 'pg_catalog."any"' ? 'variadic "any"' : 'variadic']),
    ...(callable.args.some((identity) => types.get(identity)?.collatable === true)
      ? ['collatable operand']
      : []),
    ...(generallyResolved(callable) ? ['resolved generally'] : []),
    ...(support === null ? [] : [`simplified by ${support}`]),
    ...(routine.sqlBody ? ['SQL body'] : []),
    ...(callable.kind === 'operator' && callable.negator !== null ? ['negator'] : []),
    ...(callable.kind === 'operator' && isBooleanEquality(identity) ? ['boolean equality'] : []),
    ...(callable.kind === 'function' &&
    builtinCast(callable.args[0] ?? '', callable.result)?.implementation === identity
      ? ['a cast’s function']
      : []),
  ]
  return `${callable.kind}: ${properties.join(', ')}`
}

function castKind(step: Step, catalog: Catalog): string {
  const { source, target, method } = step.conversion!
  const type = (key: string) => catalog.types.get(key)!
  const properties: string[] = []
  if (source === target) properties.push('to its own type')
  if (method === 'f') {
    const implementation = builtinCast(
      type(source).identity,
      type(target).identity,
    )!.implementation!
    const routine = builtinMetadata(implementation)
    properties.push(
      `by a ${routine.strict ? 'strict' : 'not strict'} ${volatilities[routine.volatility]} function`,
    )
    if (routine.args.length > 1) properties.push('the function taking the length')
  } else if (method === 'b') properties.push('binary')
  else
    properties.push(
      `${method === 'i' ? 'by the catalog' : 'by no cast'} through text, written by a ${
        volatilities[type(source).io.output]
      } function and read by a ${volatilities[type(target).io.input]} one`,
    )
  if (step.kind.includes('length')) {
    const length = builtinCast(type(target).identity, type(target).identity)
    properties.push(
      length?.method === 'f' && length.implementation !== null
        ? `a length function of ${builtinMetadata(length.implementation).args.length} arguments`
        : 'no length function',
    )
  }
  return `${step.kind}: ${properties.join(', ')}`
}

export function kindOf(step: Step, catalog: Catalog): string {
  if (step.callable !== undefined) return callableKind(step.callable, catalog)
  if (step.conversion !== undefined) return castKind(step, catalog)
  return step.kind
}
