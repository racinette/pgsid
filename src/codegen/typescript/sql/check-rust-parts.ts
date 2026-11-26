import {
  assembleCheckRust,
  printCheckRustItems,
  type CheckRustParts,
  type CheckRustSource,
} from '../../shared/check-rust-source.js'
import type { RustFunction } from '../../rust/ast.js'

/**
 * One evaluator source for several groups' checks: an entry two groups both evaluate, such as a
 * table's check that two queries write, is declared once.
 */
export function combineCheckRustParts(parts: readonly CheckRustParts[]): CheckRustSource {
  const entries = new Map<string, RustFunction>()
  for (const part of parts)
    for (const item of part.evaluatorItems)
      if (!entries.has(item.name)) entries.set(item.name, item)
  const declarations = new Map(
    parts.flatMap((part) => part.sharedDeclarations.map((item) => [item.name, item] as const)),
  )
  return assembleCheckRust({
    source: printCheckRustItems([...entries.values()]),
    callables: [...new Set(parts.flatMap((part) => part.callables))],
    requiresRegex: parts.some((part) => part.requiresRegex),
    sharedDeclarations: [...declarations.values()],
  })
}
