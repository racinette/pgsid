import type { Node } from 'libpg-query'

/**
 * What `IS [NOT] NULL` says of a column.
 *
 * - `value`: whether it is NULL, for a scalar.
 * - `fields`: whether all of its fields are NULL, or none. The two tests are both FALSE where some
 *   are, and a value that is not NULL passes `IS NULL` where all of its fields are.
 * - `either`: that of one or the other, for a column whose type is not known here, and for a row
 *   type of no fields, whose values pass both tests.
 */
export type NullTestKind = 'value' | 'fields' | 'either'

/** What `IS [NOT] NULL` or `IS [NOT] DISTINCT FROM NULL` asks. */
export interface NullTest {
  arg: Node
  isNotNull: boolean
  /**
   * Whether the test is of the value itself, as `IS DISTINCT FROM NULL` is for a value of any type.
   * `IS NULL` is of the value for a scalar alone: of a row type's it is TRUE where the value is NULL
   * and also where every field is, and `IS NOT NULL` is TRUE where no field is (measured).
   */
  ofValue: boolean
}

export function nullTestOf(node: Node): NullTest | null {
  const rec = node as Record<string, unknown>
  const test = rec['NullTest'] as { arg?: Node; nulltesttype?: string } | undefined
  if (test)
    return test.arg
      ? { arg: test.arg, isNotNull: test.nulltesttype === 'IS_NOT_NULL', ofValue: false }
      : null
  const expr = rec['A_Expr'] as { kind?: string; lexpr?: Node; rexpr?: Node } | undefined
  if (expr?.kind !== 'AEXPR_DISTINCT' && expr?.kind !== 'AEXPR_NOT_DISTINCT') return null
  const isNull = (side: Node | undefined): boolean => {
    const { A_Const: constant, TypeCast: cast } = (side ?? {}) as {
      A_Const?: { isnull?: boolean }
      TypeCast?: { arg?: Node }
    }
    return cast ? isNull(cast.arg) : constant?.isnull === true
  }
  const arg = isNull(expr.rexpr) ? expr.lexpr : isNull(expr.lexpr) ? expr.rexpr : undefined
  return arg ? { arg, isNotNull: expr.kind === 'AEXPR_DISTINCT', ofValue: true } : null
}

/** `arg IS DISTINCT FROM NULL`, which says that the value of `arg` is not NULL whatever its type. */
export const isDistinctFromNull = (arg: Node): Node =>
  ({
    A_Expr: {
      kind: 'AEXPR_DISTINCT',
      name: [{ String: { sval: '=' } }],
      lexpr: arg,
      rexpr: { A_Const: { isnull: true } },
    },
  }) as unknown as Node
