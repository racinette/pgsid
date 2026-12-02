import { builtinMetadata } from '../../src/postgres/builtins/inventory.js'

export function hasUncertain(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if ('kind' in value && value.kind === 'uncertain') return true
  return Object.values(value).some(hasUncertain)
}

// Whether the expression calls a builtin that is not immutable, so that only declared session or
// database settings can decide it.
export function readsSessionState(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' &&
        typeof item === 'string' &&
        builtinMetadata(item).volatility !== 'i') ||
      readsSessionState(item),
  )
}
