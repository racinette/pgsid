import type { EvalBoolExpression } from './check-expressions.js'
import type { EvalExpression } from './eval-expressions.js'
import type { SqlExpression } from './expressions.js'

type BoundNode = EvalExpression | EvalBoolExpression

// The bound fields that hold a conversion the evaluator runs over each element or field of a
// value, a domain's constraints, or a parse fact's other form of a node: none is an expression
// the parser analysed in this place.
export const templateFields: ReadonlySet<string> = new Set([
  'inputConversion',
  'storedInputConversion',
  'conversion',
  'conversions',
  'checks',
  'parsedCall',
  'comparison',
  'equality',
])

// The keys only a binding with parse facts records.
export const parseFactKeys: ReadonlySet<string> = new Set([
  'facts',
  'parsed',
  'untyped',
  'omitted',
  'nominalType',
  'parsedCollation',
  'parsedOperand',
  'parsedCall',
  'parsedOperands',
  'parameter',
  'containerTypmod',
  'parsedInput',
  'parsedNode',
])

// A bound node as the binding without parse facts has it.
export function withoutParseFacts<T>(node: T): T {
  if (Array.isArray(node)) return node.map(withoutParseFacts) as T
  if (node === null || typeof node !== 'object') return node
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !parseFactKeys.has(key))
      .map(([key, value]) => [key, withoutParseFacts(value)]),
  ) as T
}

// The constants of a bound tree the parser computes from an untyped literal, in the order it
// meets them.
export function parsedLiterals(root: unknown, found: BoundNode[] = []): BoundNode[] {
  if (root === null || typeof root !== 'object') return found
  if (Array.isArray(root)) {
    for (const item of root) parsedLiterals(item, found)
    return found
  }
  const node = root as BoundNode
  if (
    typeof (node as { kind?: unknown }).kind === 'string' &&
    parsedLiteral(node) &&
    !found.includes(node)
  ) {
    found.push(node)
    return found
  }
  for (const [key, value] of Object.entries(root))
    if (!templateFields.has(key)) parsedLiterals(value, found)
  // A subquery's combining comparison reads its operand as written, where the parser coerces it.
  if (node.kind === 'sublink' && node.combine) parsedLiterals(node.combine.comparison, found)
  return found
}

// Whether a bound node is a constant the parser computes from an untyped literal.
export function parsedLiteral(node: BoundNode): boolean {
  if (node.kind === 'array-text-literal' || node.kind === 'interval-literal') return true
  // A literal held as the text its type's input reads; a boolean, a string and an integer the
  // binder reads itself.
  if (node.kind === 'certain')
    return (
      !('untyped' in node && node.untyped) &&
      !['boolean', 'text', 'integer'].includes(node.expression.kind) &&
      literalNullness(node.expression) === false
    )
  if (!node.kind.startsWith('text-to-')) return false
  const fields = node as { readonly parsed?: unknown; readonly literal?: unknown }
  return fields.parsed === 'constant' || (fields.parsed === undefined && fields.literal === true)
}

export function literalNullness(expression: SqlExpression): boolean | null {
  // A stored constant's bytes, which a NULL has none of.
  if (expression.kind === 'geometry-storage' || expression.kind === 'snapshot-storage') return false
  if (expression.kind === 'float') return expression.bits === null
  if (expression.kind === 'array') return expression.elements === null
  if ('value' in expression) return expression.value === null
  return null
}
