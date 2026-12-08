import { PG18_BUILTIN_GROUPS } from './groups.generated.js'
import { PG18_BUILTIN_CASTS } from './casts.generated.js'
import { PG18_TYPE_RESOLUTION } from './type-resolution.generated.js'
import { PG18_BTREE_COMPARISONS } from './btree-comparisons.generated.js'
import { PG18_BTREE_IN_RANGE } from './btree-in-range.generated.js'
import { PG18_HASH_COMPARISONS } from './hash-comparisons.generated.js'
import { PG18_SQL_FUNCTIONS } from './sql-functions.generated.js'
import { PG18_TYPE_IO } from './type-io.generated.js'
import { PG18_TYPE_COMPARISONS } from './type-comparisons.generated.js'
import { PG18_RANGE_TYPES } from './type-ranges.generated.js'
import type { BuiltinTypeComparison } from './type-comparisons.js'
import type { RangeTypeMetadata } from '../range-types.js'
import type {
  BuiltinCastMetadata,
  BuiltinTypeResolution,
  BuiltinTypeIO,
  BuiltinBtreeComparison,
  BuiltinBtreeInRange,
  BuiltinHashComparison,
  BuiltinSqlFunction,
  FunctionMetadata,
  OperatorMetadata,
} from './catalog.js'
import type { BuiltinCallable } from './taxonomy.js'

const casts: Readonly<Record<string, BuiltinCastMetadata>> = PG18_BUILTIN_CASTS
const types: Readonly<Record<string, BuiltinTypeResolution>> = PG18_TYPE_RESOLUTION
const typeIO: Readonly<Record<string, BuiltinTypeIO>> = PG18_TYPE_IO
const comparisons: Readonly<Record<string, BuiltinTypeComparison>> = PG18_TYPE_COMPARISONS
const ranges: Readonly<Record<string, RangeTypeMetadata>> = PG18_RANGE_TYPES
const sqlFunctions: Readonly<Record<string, BuiltinSqlFunction>> = PG18_SQL_FUNCTIONS
const multiranges = new Map(
  Object.values(ranges).map((range) => [range.multirange, range] as const),
)

export function builtinRangeType(identity: string): RangeTypeMetadata | null {
  return Object.hasOwn(ranges, identity) ? ranges[identity]! : null
}

export function builtinMultirangeType(identity: string): RangeTypeMetadata | null {
  return multiranges.get(identity) ?? null
}

export function builtinTypeComparison(identity: string): BuiltinTypeComparison | null {
  return comparisons[identity] ?? null
}

export function builtinTypeIO(identity: string): BuiltinTypeIO | null {
  return typeIO[identity] ?? null
}

export function builtinTypeIOs(): readonly BuiltinTypeIO[] {
  return Object.values(typeIO)
}

export function builtinTypeComparisons(): readonly BuiltinTypeComparison[] {
  return Object.values(comparisons)
}
const btree = new Map<string, BuiltinBtreeComparison[]>()
for (const comparison of PG18_BTREE_COMPARISONS) {
  const entries = btree.get(comparison.operator) ?? []
  entries.push(comparison)
  btree.set(comparison.operator, entries)
}

export function builtinBtreeComparisons(operator: string): readonly BuiltinBtreeComparison[] {
  return btree.get(operator) ?? []
}

export function builtinBtreeComparisonRows(): readonly BuiltinBtreeComparison[] {
  return PG18_BTREE_COMPARISONS
}

const inRange: Readonly<Record<string, BuiltinBtreeInRange>> = PG18_BTREE_IN_RANGE

// A B-tree operator class of pg_catalog, with the in_range functions its family registers for
// its type.
export function builtinBtreeInRange(opclass: string): BuiltinBtreeInRange | null {
  return inRange[opclass] ?? null
}

const hash = new Map<string, BuiltinHashComparison[]>()
for (const comparison of PG18_HASH_COMPARISONS) {
  const entries = hash.get(comparison.operator) ?? []
  entries.push(comparison)
  hash.set(comparison.operator, entries)
}

export function builtinHashComparisons(operator: string): readonly BuiltinHashComparison[] {
  return hash.get(operator) ?? []
}

export function builtinSqlFunction(identity: string): BuiltinSqlFunction | null {
  return Object.hasOwn(sqlFunctions, identity) ? sqlFunctions[identity]! : null
}

export function builtinTypeResolution(identity: string): BuiltinTypeResolution | null {
  return types[identity] ?? null
}

export function builtinCast(source: string, target: string): BuiltinCastMetadata | null {
  return casts[JSON.stringify([source, target])] ?? null
}

// The length coercion that follows a cast to the type with a type modifier, which is the function
// of the type's cast to itself; none where the cast's own function is passed the modifier. A null
// function is a relabelling.
export function builtinCastLengthCoercion(
  target: string,
  implementation: string | null,
  modifier: number,
): string | null {
  if (modifier < 0) return null
  if (implementation !== null && builtinMetadata(implementation).args.length > 1) return null
  const length = builtinCast(target, target)
  return length?.method === 'f' ? length.implementation : null
}

const callables: readonly BuiltinCallable[] = PG18_BUILTIN_GROUPS.flatMap(({ inventory }) =>
  Object.values(inventory),
)

export function builtinCallables(): readonly BuiltinCallable[] {
  return callables
}

// The builtin a signature names; null for one no builtin has, such as a routine of the deployment.
export function builtinCallable(signature: string): BuiltinCallable | null {
  for (const { inventory } of PG18_BUILTIN_GROUPS) {
    if (Object.hasOwn(inventory, signature)) return inventory[signature]!
  }
  return null
}

export function builtinMetadata(signature: string): BuiltinCallable {
  const metadata = builtinCallable(signature)
  if (metadata === null) throw new Error(`Unknown builtin signature: ${signature}`)
  return metadata
}

export function operatorMetadata(signature: string): OperatorMetadata {
  const metadata = builtinMetadata(signature)
  if (metadata.kind !== 'operator') throw new Error(`Not an operator signature: ${signature}`)
  return metadata
}

export function functionMetadata(signature: string): FunctionMetadata {
  const metadata = builtinMetadata(signature)
  if (metadata.kind === 'operator') throw new Error(`Not a function signature: ${signature}`)
  return metadata
}

export function isBuiltinRangeConstructor(item: BuiltinCallable): boolean {
  if (item.kind !== 'function') return false
  const range = builtinRangeType(item.result)
  return (
    range !== null &&
    item.schema === 'pg_catalog' &&
    item.name === range.identity.slice('pg_catalog.'.length) &&
    !item.strict &&
    item.volatility === 'i' &&
    !item.returnsSet &&
    (item.args.length === 2 || item.args.length === 3) &&
    item.args[0] === range.subtype &&
    item.args[1] === range.subtype &&
    (item.args.length === 2 || item.args[2] === 'pg_catalog.text')
  )
}
