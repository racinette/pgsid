import { parseSync } from 'libpg-query'
import type { ColumnInfo, EnumInfo } from '../../src/catalog/types.js'
import {
  bindCatalogCheck,
  catalogScalarType,
  type CheckColumn,
} from '../../src/sql-semantics/catalog-check-binder.js'
import type { EvalBoolExpression } from '../../src/sql-semantics/check-expressions.js'
import { UnsupportedCheckRustExpression } from '../../src/codegen/shared/check-rust-unsupported.js'
import { emitCheckRustEvaluator } from '../../src/codegen/shared/check-rust-evaluator.js'
import { prepareCheckRust } from '../../src/codegen/shared/check-rust-source.js'
import { builtinMetadata } from '../../src/postgres/builtins/inventory.js'
import { arrayElementFamily } from '../../src/codegen/shared/check-array-types.js'
import {
  isArrayLikeType,
  arrayLikeElementType,
  arrayElementBaseType,
} from '../../src/sql-semantics/expressions.js'

export const quote = (name: string): string => '"' + name.replaceAll('"', '""') + '"'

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

export function inspectExpression(
  expression: EvalBoolExpression,
  columns: readonly Pick<ColumnInfo, 'name' | 'typeName' | 'generated' | 'defaultExpr'>[] = [],
) {
  const prepared = prepareCheckRust(expression)
  const inputs = new Set(
    prepared.kind === 'supported' ? prepared.evaluator.inputs.map((input) => input.name) : [],
  )
  return {
    fullyBound: !hasUncertain(expression),
    preparation:
      prepared.kind === 'supported'
        ? {
            kind: prepared.kind,
            callables: prepared.evaluator.callables,
            inputs: prepared.evaluator.inputs,
          }
        : prepared,
    expression,
    materializedInputs: columns
      .filter((column) => column.generated !== 'none' && inputs.has(column.name))
      .map((column) => ({
        name: column.name,
        type: column.typeName,
        generated: column.generated,
        expression: column.defaultExpr,
      })),
  }
}

export function bindProbe(
  sql: string,
  columns: readonly CheckColumn[],
  enums: readonly EnumInfo[] = [],
) {
  const parsed = parseSync(`SELECT 1 WHERE ${sql}`)
  const statement = parsed.stmts?.[0]?.stmt
  if (!statement || !('SelectStmt' in statement)) throw new Error('Expected a SELECT probe')
  return inspectExpression(
    bindCatalogCheck(columns, statement.SelectStmt.whereClause, [], enums).expression,
  )
}

export function valueRepresentation(typeName: string) {
  const type = catalogScalarType(typeName)
  if (!type) return { represented: false, reason: 'No scalar binding type' }
  if (isArrayLikeType(type)) {
    let element: string = type
    while (isArrayLikeType(element)) element = arrayElementBaseType(arrayLikeElementType(element)!)
    if (arrayElementFamily(element) === null)
      return { represented: false, type, reason: 'Array element has no portable value carrier' }
  }
  try {
    emitCheckRustEvaluator({
      kind: 'eval-scalar',
      expression: {
        kind: 'null-test',
        type: 'pg_catalog.bool',
        negated: false,
        // A relabel forces a value read instead of the input-nullness shortcut.
        operand: {
          kind: 'call',
          call: { kind: 'cast', signature: null, type },
          operands: [{ kind: 'input', name: 'value', type }],
        },
      },
    })
    return { represented: true, type }
  } catch (error) {
    if (!(error instanceof UnsupportedCheckRustExpression)) throw error
    return { represented: false, type, reason: error.message }
  }
}
