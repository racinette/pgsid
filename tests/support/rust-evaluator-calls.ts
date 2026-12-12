import type { RustExpression, RustItem } from '../../src/codegen/rust/ast.js'
import { rustItemNames } from '../../src/codegen/rust/ast.js'

// Every node of a generated Rust tree, read as plain data.
function* nodes(value: unknown): Generator<{ kind?: unknown }> {
  if (Array.isArray(value)) for (const item of value) yield* nodes(item)
  else if (typeof value === 'object' && value !== null) {
    yield value
    for (const item of Object.values(value)) yield* nodes(item)
  }
}

/** Each call in generated items of a function named by a path: its last segment and arguments. */
export function rustCalls(
  items: readonly RustItem[],
): { name: string; arguments: readonly RustExpression[] }[] {
  return [...nodes(items)].flatMap((node) => {
    const call = node as RustExpression
    return call.kind === 'call' && call.callee.kind === 'path'
      ? [{ name: call.callee.path.at(-1)!, arguments: call.arguments }]
      : []
  })
}

/** Every name generated items reach through their paths. */
export function rustNames(items: readonly RustItem[]): string[] {
  return [...new Set(items.flatMap((item) => [...rustItemNames(item)]))]
}
