import type { CatalogSnapshot, RangeCallInfo, RangeCallResolution } from '../catalog/types.js'
import { builtinCallables } from '../postgres/builtins/inventory.js'
import { rangeCallTypeKey, resolveRangeCall } from './range-callables.js'

// PostgreSQL's routine selection over the builtins and the user routines a search path makes
// visible: candidates gathered along the path with pg_catalog searched first unless the path
// places it, a candidate hidden by an identical signature earlier on the path, then the exact
// match and the heuristics of func_select_candidate. An operator first tries binary_oper_exact,
// where an unknown operand beside a known one is assumed to share its type.

type Candidate = RangeCallInfo & { position: number }

export interface RoutineSelection {
  selectsBuiltinRoutine(
    kind: 'function' | 'operator',
    name: string,
    args: readonly (string | null)[] | null,
    explicitVariadic: boolean,
  ): boolean
}

// A rendered array type in the spelling the selection's type keys read.
const selectionType = (type: string): string =>
  type.endsWith('[]') ? `array:${selectionType(type.slice(0, -2))}` : type

const candidate = (
  schema: string,
  name: string,
  args: string[],
  variadic: string | null,
  numArgDefaults: number,
  argumentNames: (string | null)[],
  position: number,
): Candidate => ({
  schema,
  name,
  kind: 'function',
  args,
  argumentNames,
  result: '',
  strict: false,
  volatility: 'i',
  returnsSet: false,
  variadic,
  numArgDefaults,
  implementation: null,
  position,
})

export function createRoutineSelection(
  snapshot: Pick<CatalogSnapshot, 'functions' | 'operators' | 'builtinImplicitCasts'> & {
    userTypeResolution?: CatalogSnapshot['userTypeResolution']
  },
  searchPath: readonly string[],
): RoutineSelection {
  const path = searchPath.includes('pg_catalog') ? searchPath : ['pg_catalog', ...searchPath]
  const userFunctions = new Map<string, Candidate[]>()
  for (const f of snapshot.functions) {
    const position = path.indexOf(f.schema)
    if (position < 0 || f.isProcedure) continue
    const inputs = f.args.filter(
      (a) => a.mode === 'in' || a.mode === 'inout' || a.mode === 'variadic',
    )
    const variadic = inputs.at(-1)?.mode === 'variadic' ? inputs.at(-1)!.typeName : null
    const rows = userFunctions.get(f.name) ?? []
    rows.push(
      candidate(
        f.schema,
        f.name,
        inputs.map((a) => selectionType(a.typeName)),
        variadic?.endsWith('[]') ? selectionType(variadic.slice(0, -2)) : null,
        inputs.filter((a) => a.hasDefault).length,
        inputs.map((a) => a.name || null),
        position,
      ),
    )
    userFunctions.set(f.name, rows)
  }
  const userOperators = new Map<string, Candidate[]>()
  for (const o of snapshot.operators) {
    const position = path.indexOf(o.schema)
    if (position < 0 || o.rightType === null) continue
    const rows = userOperators.get(o.name) ?? []
    rows.push(
      candidate(
        o.schema,
        o.name,
        (o.leftType === null ? [o.rightType] : [o.leftType, o.rightType]).map(selectionType),
        null,
        0,
        [],
        position,
      ),
    )
    userOperators.set(o.name, rows)
  }
  const builtins = new Map<string, Candidate[]>()
  const pgCatalog = path.indexOf('pg_catalog')
  for (const item of builtinCallables()) {
    const key = `${item.kind === 'operator' ? 'operator' : 'function'}:${item.name}`
    const rows = builtins.get(key) ?? []
    rows.push(
      candidate(
        item.schema,
        item.name,
        [...item.args],
        item.kind === 'operator' ? null : item.variadic,
        item.kind === 'operator' ? 0 : item.numArgDefaults,
        [],
        pgCatalog,
      ),
    )
    builtins.set(key, rows)
  }
  const resolution: RangeCallResolution = {
    types: snapshot.userTypeResolution ?? [],
    implicitCasts: snapshot.builtinImplicitCasts.map((c) => ({
      source: selectionType(c.source),
      target: selectionType(c.target),
      method: c.binary ? 'b' : 'f',
    })),
  }
  const signature = (c: Candidate): string =>
    JSON.stringify([c.args.map(rangeCallTypeKey), c.variadic === null])
  // A signature earlier on the path hides the same signature later on it.
  const visible = (pool: readonly Candidate[]): Candidate[] => {
    const first = new Map<string, Candidate>()
    for (const c of [...pool].sort((a, b) => a.position - b.position))
      if (!first.has(signature(c))) first.set(signature(c), c)
    return [...first.values()]
  }
  const sameType = (a: string, b: string): boolean => rangeCallTypeKey(a) === rangeCallTypeKey(b)
  const baseOf = (type: string): string => {
    const seen = new Set<string>()
    let current = type
    while (!seen.has(current)) {
      seen.add(current)
      const base = resolution.types.find((t) => sameType(t.identity, current))?.base
      if (!base) break
      current = base
    }
    return current
  }
  const exactOperator = (
    pool: readonly Candidate[],
    args: readonly (string | null)[],
  ): Candidate | undefined => {
    const find = (types: readonly string[]) =>
      pool.find(
        (c) => c.args.length === types.length && c.args.every((t, i) => sameType(t, types[i]!)),
      )
    if (args.length === 1) return args[0] == null ? undefined : find([args[0]])
    const left = args[0] ?? null,
      right = args[1] ?? null
    if (left !== null && right !== null) return find([left, right])
    if (left === null && right === null) return undefined
    const known = (left ?? right)!
    return (
      find([known, known]) ??
      (baseOf(known) === known ? undefined : find([baseOf(known), baseOf(known)]))
    )
  }
  const select = (
    kind: 'function' | 'operator',
    pool: readonly Candidate[],
    args: readonly (string | null)[],
    explicitVariadic: boolean,
  ): Candidate | null => {
    const candidates = visible(pool)
    if (kind === 'operator') {
      const exact = exactOperator(candidates, args)
      if (exact) return exact
    }
    const selection = resolveRangeCall(
      candidates,
      args.map((type) => ({ type, base: type === null ? null : baseOf(type) })),
      explicitVariadic,
      null,
      resolution,
    )
    return selection.kind === 'call' ? (selection.callable as Candidate) : null
  }
  return {
    selectsBuiltinRoutine(kind, name, args, explicitVariadic) {
      const users = (kind === 'function' ? userFunctions : userOperators).get(name) ?? []
      if (users.length === 0) return true
      if (args === null) return false
      const types = args.map((type) => (type === null ? null : selectionType(type)))
      const builtin = builtins.get(`${kind}:${name}`) ?? []
      const chosen = select(kind, [...builtin, ...users], types, explicitVariadic)
      return chosen !== null && chosen === select(kind, builtin, types, explicitVariadic)
    },
  }
}
