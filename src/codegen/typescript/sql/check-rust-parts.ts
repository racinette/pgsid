import {
  assembleCheckRust,
  type CheckRustParts,
  type CheckRustSource,
} from '../../shared/check-rust-source.js'
import type { RustFunction } from '../../rust/ast.js' // espalier-debt: import_against_direction (the parts to join are typed by the Rust target's tree; both belong in the shared part)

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
  // One group's entries are its own, already printed.
  const printed =
    parts.length === 1 && entries.size === parts[0]!.evaluatorItems.length
      ? parts[0]!.evaluatorSource
      : undefined
  return assembleCheckRust({
    items: [...entries.values()],
    ...(printed === undefined ? {} : { printed }),
    callables: [...new Set(parts.flatMap((part) => part.callables))],
    requiresRegex: parts.some((part) => part.requiresRegex),
    sharedDeclarations: [...declarations.values()],
  })
}
