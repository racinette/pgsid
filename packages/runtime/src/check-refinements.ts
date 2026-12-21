// A value is accepted where its encoder sends it: one of the wrong shape throws, and one its type
// allows that no driver sends is refused.
export function pgsidAccepts(encode: () => unknown): boolean {
  try {
    const encoded = encode()
    return encoded === null || typeof encoded === 'string'
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}
export function pgsidDomain(
  evaluate: (row: never) => PgsidCheckEvaluations,
  value: unknown,
): boolean {
  try {
    const evaluated = evaluate({ value } as never)
    if (!evaluated.ok) return false
    // A check undecided here leaves the rest to the server, which may fail there first.
    for (const { result } of evaluated.value) {
      if (result.ok ? result.value === false : result.error.kind === 'sql') return false
      if (!result.ok) return true
    }
    return true
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}
export type PgsidCheckResult =
  | { readonly ok: true; readonly value: boolean | null }
  | {
      readonly ok: false
      readonly error: { readonly kind: string; readonly code?: string; readonly message: string }
    }
export type PgsidCheckEvaluations =
  | {
      readonly ok: true
      readonly value: readonly ({
        constraint: string
        result: PgsidCheckResult
        read?: string
        readCheck?: { readonly constraint: string }
        column?: string
      } & ({ domain: string } | { relation: string | null }))[]
    }
  | {
      readonly ok: false
      readonly error:
        | { readonly kind: 'conversion'; readonly input: string; readonly message: string }
        | { readonly kind: 'partition'; readonly message: string }
        | {
            readonly kind: 'partition-key'
            readonly error: { readonly code: string; readonly message: string }
          }
    }
// What a refinement uses of a zod schema: the package depends on no library, so it names the part
// of the schema it calls and no type of zod's.
export interface PgsidRefinable {
  superRefine(
    refinement: (row: unknown, context: { addIssue(issue: PgsidRefinementIssue): void }) => void,
  ): this
}
export interface PgsidRefinementIssue {
  code: 'custom'
  message: string
  path?: (string | number)[]
  params?: Record<string, unknown>
}
// A violation's message names the relation the row is checked in, which for a row written through
// a partitioned table is the partition it lands in; where that is undecided the issue names none,
// and its relation parameter is null.
export function pgsidChecked<S extends PgsidRefinable>(
  schema: S,
  evaluate: (row: never) => PgsidCheckEvaluations,
): S {
  return schema.superRefine((row, context) => {
    const evaluated = evaluate(row as never)
    if (!evaluated.ok) {
      if (evaluated.error.kind === 'partition')
        context.addIssue({
          code: 'custom',
          message: evaluated.error.message,
          params: { code: '23514' },
        })
      else if (evaluated.error.kind === 'partition-key')
        context.addIssue({
          code: 'custom',
          message: evaluated.error.error.message,
          params: { code: evaluated.error.error.code },
        })
      else
        context.addIssue({
          code: 'custom',
          message: evaluated.error.message,
          path: [evaluated.error.input],
        })
      return
    }
    // The results come in the order the server meets them, the values' readings first; undecided
    // checks are skipped so every known failure is reported.
    for (const check of evaluated.value) {
      if (!check.result.ok && check.result.error.kind !== 'sql') continue
      // A NOT NULL constraint's refusal is the column's, and names no constraint.
      if (
        !check.result.ok &&
        check.result.error.kind === 'sql' &&
        check.column !== undefined &&
        !('domain' in check)
      )
        context.addIssue({
          code: 'custom',
          message: check.result.error.message,
          path: [check.column],
          params: { code: check.result.error.code },
        })
      // A domain's check false for a part of a value read is that check's violation.
      else if (
        !check.result.ok &&
        check.result.error.kind === 'sql' &&
        check.readCheck !== undefined
      )
        context.addIssue({
          code: 'custom',
          message: check.result.error.message,
          params: { code: check.result.error.code, constraint: check.readCheck.constraint },
        })
      else if (!check.result.ok && check.result.error.kind === 'sql')
        context.addIssue({
          code: 'custom',
          message: check.result.error.message,
          params: { code: check.result.error.code, constraint: check.constraint },
        })
      else if (check.result.ok && check.result.value === false) {
        const subject =
          'domain' in check
            ? 'value for domain ' + check.domain
            : check.relation === null
              ? 'new row'
              : 'new row for relation "' + check.relation + '"'
        context.addIssue({
          code: 'custom',
          message: subject + ' violates check constraint "' + check.constraint + '"',
          params: {
            code: '23514',
            constraint: check.constraint,
            ...('domain' in check ? {} : { relation: check.relation }),
          },
        })
      }
    }
  })
}
// A row an UPDATE through a table with inheritance children changes is checked in the relation that
// stores it, which only the stored rows decide: a constraint of the table some relation of the
// tree does not apply binds no row, and a violation names no relation. A NULL given is refused in
// that relation, whose name the refusal names, so that is undecided here; a column the UPDATE
// keeps holds no NULL where the table's constraint is validated, as the `kept` columns' are.
export function pgsidInherited(
  evaluated: PgsidCheckEvaluations,
  unshared: readonly string[],
  kept: readonly string[],
): PgsidCheckEvaluations {
  if (!evaluated.ok) return evaluated
  const shared: (typeof evaluated.value)[number][] = []
  for (const check of evaluated.value)
    if ('domain' in check) shared.push(check)
    else if (unshared.includes(check.constraint)) continue
    else if (check.column === undefined) shared.push({ ...check, relation: null })
    else if (check.result.ok) shared.push({ ...check, relation: null })
    else if (check.result.error.kind === 'sql')
      shared.push({
        ...check,
        relation: null,
        result: {
          ok: false,
          error: {
            kind: 'database',
            message:
              'The relation storing the row decides how the NULL given for ' +
              check.column +
              ' is refused.',
          },
        },
      })
    else
      shared.push({
        ...check,
        relation: null,
        ...(kept.includes(check.column) ? { result: { ok: true, value: true } } : {}),
      })
  return { ok: true, value: shared }
}
// A row an UPDATE may change in a foreign table is handed to its wrapper, which the server neither
// checks nor routes: only the domains' checks, applied as each value is coerced, bind it.
export function pgsidDomainsOnly(evaluated: PgsidCheckEvaluations): PgsidCheckEvaluations {
  if (!evaluated.ok)
    return evaluated.error.kind === 'conversion' ? evaluated : { ok: true, value: [] }
  return { ok: true, value: evaluated.value.filter((check) => 'domain' in check) }
}
