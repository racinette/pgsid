import type { BuiltinCallable } from '../../postgres/builtins/taxonomy.js'
import { checkRustAsset } from './check-rust-assets.js'
import { checkRustSourceParameters, createCheckRustSourceCache } from './check-rust-source-cache.js'

export function circlePolygonTrigonometry(item: BuiltinCallable): boolean {
  return (
    item.kind === 'function' &&
    item.schema === 'pg_catalog' &&
    item.name === 'polygon' &&
    item.result === 'pg_catalog.polygon' &&
    item.strict &&
    item.volatility === 'i' &&
    !item.returnsSet &&
    ['pg_catalog.circle', 'pg_catalog.int4,pg_catalog.circle'].includes(item.args.join(','))
  )
}

// Trigonometric float8 results come from the deployment's libm, which only the declared fdlibm
// profile pins down.
const unaryTrigonometry = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sind',
  'cosd',
  'tand',
  'cotd',
  'asin',
  'acos',
  'atan',
  'asind',
  'acosd',
  'atand',
])
const binaryTrigonometry = new Set(['atan2', 'atan2d'])

export function floatTrigonometry(item: BuiltinCallable): boolean {
  return (
    item.kind === 'function' &&
    item.schema === 'pg_catalog' &&
    item.result === 'pg_catalog.float8' &&
    item.strict &&
    item.volatility === 'i' &&
    !item.returnsSet &&
    ((unaryTrigonometry.has(item.name) && item.args.join(',') === 'pg_catalog.float8') ||
      (binaryTrigonometry.has(item.name) &&
        item.args.join(',') === 'pg_catalog.float8,pg_catalog.float8'))
  )
}

export function trigonometryContext(item: BuiltinCallable): boolean {
  return circlePolygonTrigonometry(item) || floatTrigonometry(item)
}

// Exponentials, logarithms, roots, powers, hyperbolic, error and gamma functions come from musl's routines, so only a
// PostgreSQL built against musl, as PGlite is, reproduces their exact bits.
const unaryMathLibrary = new Set([
  'exp',
  'dexp',
  'ln',
  'dlog1',
  'log',
  'log10',
  'dlog10',
  'cbrt',
  'dcbrt',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'erf',
  'erfc',
  'gamma',
  'lgamma',
])
const binaryMathLibrary = new Set(['pow', 'power', 'dpow'])

export function floatMathLibrary(item: BuiltinCallable): boolean {
  return (
    item.kind === 'function' &&
    item.schema === 'pg_catalog' &&
    item.result === 'pg_catalog.float8' &&
    item.strict &&
    item.volatility === 'i' &&
    !item.returnsSet &&
    ((unaryMathLibrary.has(item.name) && item.args.join(',') === 'pg_catalog.float8') ||
      (binaryMathLibrary.has(item.name) &&
        item.args.join(',') === 'pg_catalog.float8,pg_catalog.float8'))
  )
}

// Numeric logarithms and powers truncate floating-point logarithms to choose their working
// precision, and text search ranks normalised by document length divide by a logarithm, so a math
// library that rounds the logarithm differently can change their results.
const numericLogarithms = new Set(['ln', 'numeric_ln', 'log', 'numeric_log', 'log10'])
const numericPowers = new Set(['power', 'pow', 'numeric_power'])
const textRanks = new Set(['ts_rank', 'ts_rank_cd'])

export function numericMathLibrary(item: BuiltinCallable): boolean {
  if (item.kind !== 'function' || item.schema !== 'pg_catalog' || item.returnsSet) return false
  const numeric = 'pg_catalog."numeric"'
  if (item.result === numeric && item.args.every((arg) => arg === numeric))
    return (
      (numericLogarithms.has(item.name) && item.args.length >= 1) ||
      (numericPowers.has(item.name) && item.args.length === 2)
    )
  return (
    textRanks.has(item.name) &&
    item.result === 'pg_catalog.float4' &&
    item.args.includes('pg_catalog.int4')
  )
}

// The runtime declares what a comparator returning memcmp's result needs by its parameters: one
// named `memcmp_musl` takes whether the library is declared as musl, whose memcmp returns the
// difference of the first differing bytes, and one named `sign_only` takes whether the caller
// reads only the sign, which a btree comparison does and which no library changes.
const maintained = createCheckRustSourceCache(() => checkRustAsset('check-rust-sources.json'))
const runtimeParameters = new Map<string, readonly string[]>()
// A name's parameters, once read, are kept for the run, so the sources they are read from are too.
let runtimeSource: ReturnType<typeof maintained.source> | undefined

// The parameter names of the runtime function, read from its definition the way the runtime's
// function names are.
export function checkRustRuntimeParameters(name: string): readonly string[] {
  let known = runtimeParameters.get(name)
  if (known === undefined) {
    known = checkRustSourceParameters((runtimeSource ??= maintained.source()), name)
    runtimeParameters.set(name, known)
  }
  return known
}

export function memcmpMagnitude(item: BuiltinCallable): boolean {
  return (
    item.kind === 'function' && checkRustRuntimeParameters(item.rustName).includes('memcmp_musl')
  )
}

// A comparator whose value past its sign no declared setting tells: only its sign is computed.
export function buildDependentComparator(item: BuiltinCallable): boolean {
  if (item.kind !== 'function') return false
  const parameters = checkRustRuntimeParameters(item.rustName)
  return parameters.includes('sign_only') && !parameters.includes('memcmp_musl')
}

// A temporal field function whose unit the server clips to its identifier byte limit, as the
// runtime declares by taking that limit.
export function clipsIdentifier(item: BuiltinCallable): boolean {
  return (
    item.kind === 'function' &&
    checkRustRuntimeParameters(item.rustName).includes('identifier_limit')
  )
}
