import type { PGlite } from '@electric-sql/pglite'
import { isDeepStrictEqual } from 'node:util'
import { expect } from 'vitest'

// The server's result for a check: its value, or the error it raises, which a generated result
// matches by its SQLSTATE, since the server's message text is its own.
export type ServerCheckResult = { ok: true; value: boolean | null } | { ok: false; error: unknown }

// A generated CHECK's result: its value, or why it has none.
export type CheckResult =
  | { readonly ok: true; readonly value: boolean | null }
  | {
      readonly ok: false
      readonly error:
        | { readonly kind: 'sql'; readonly code: string; readonly message: string }
        | { readonly kind: 'database'; readonly waits: readonly string[]; readonly message: string }
        | { readonly kind: 'unsupported'; readonly message: string }
    }

// A result as results are compared without a matcher: an error by its SQLSTATE alone, since the
// server's message text is its own.
export function comparable(result: unknown): unknown {
  if (result === null || typeof result !== 'object' || !('ok' in result) || result.ok !== false)
    return result
  if (!('error' in result) || result.error === null || typeof result.error !== 'object')
    return result
  // A matcher's sample is what it matches.
  const error = ('sample' in result.error ? result.error.sample : result.error) as {
    kind?: unknown
    code?: unknown
  }
  return error.kind === 'sql'
    ? { ok: false, error: { kind: 'sql', code: error.code } }
    : { ok: false, error }
}

// Whether a generated result decides the check as the server would: a value, or the server's error.
export const decided = (result: unknown): boolean =>
  resultCode(result) !== undefined || resultValue(result) !== undefined

// PostgreSQL's own result for each CHECK of a table on one row, given as each column's text (null
// or absent for SQL NULL), read as INSERT reads it: through the column's type, domain and typmod.
// Each constraint is evaluated alone over just the columns it reads, so a value the server cannot
// read fails only the checks that read it, as it fails them in the generated validators.
export async function serverCheckResults(
  pg: PGlite,
  table: string,
  row: Readonly<Record<string, string | null | undefined>>,
): Promise<Record<string, ServerCheckResult>> {
  const constraints = (
    await pg.query<{ name: string; expression: string; columns: string[]; types: string[] }>(
      `SELECT c.conname AS name, pg_get_expr(c.conbin, c.conrelid) AS expression,
          array(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS columns,
          array(SELECT format_type(a.atttypid, a.atttypmod) FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS types
        FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.contype = 'c' ORDER BY c.conname`,
      [table],
    )
  ).rows
  const results: Record<string, ServerCheckResult> = {}
  for (const { name, expression, columns, types } of constraints) {
    const inputs = columns.map(
      (column, index) => `$${index + 1}::${types[index]} AS "${column.replaceAll('"', '""')}"`,
    )
    try {
      const { rows } = await pg.query<{ result: boolean | null }>(
        `SELECT (${expression}) AS result FROM (SELECT ${inputs.join(', ') || '1'}) AS input`,
        columns.map((column) => row[column] ?? null),
      )
      results[name] = { ok: true, value: rows[0]!.result }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (typeof code !== 'string') throw error
      results[name] = { ok: false, error: expect.objectContaining({ kind: 'sql', code }) }
    }
  }
  return results
}

// The checks whose local result differs from the server's, named with the case that showed it, so
// one assertion over every case reports each difference.
export function differingChecks(
  shown: string,
  local: Readonly<Record<string, unknown>>,
  server: Readonly<Record<string, ServerCheckResult>>,
): { shown: string; constraint: string; local: unknown; server: unknown }[] {
  return [...new Set([...Object.keys(local), ...Object.keys(server)])]
    .filter(
      (constraint) =>
        !isDeepStrictEqual(comparable(local[constraint]), comparable(server[constraint])),
    )
    .map((constraint) => ({
      shown,
      constraint,
      local: local[constraint],
      server: server[constraint],
    }))
}

// A result's SQLSTATE where it is the server's error, matched or generated.
export function resultCode(result: unknown): string | undefined {
  const plain = comparable(result) as CheckResult
  return !plain.ok && plain.error.kind === 'sql' ? plain.error.code : undefined
}

// A result's value where it has one.
export function resultValue(result: unknown): boolean | null | undefined {
  const plain = comparable(result) as CheckResult
  return plain.ok ? plain.value : undefined
}

// The outcome an evaluator entry returns for a result: Unknown for the database's, Unimplemented
// for an unsupported one.
export function entryOutcome(
  result: unknown,
):
  | { kind: 'Error'; value: { state: number } }
  | { kind: 'True' | 'False' | 'Null' | 'Unknown' | 'Unimplemented' } {
  const code = resultCode(result)
  if (code !== undefined) return { kind: 'Error', value: { state: parseInt(code, 36) } }
  const value = resultValue(result)
  if (value !== undefined) return { kind: value === null ? 'Null' : value ? 'True' : 'False' }
  const { error } = comparable(result) as { error: { kind: string } }
  return { kind: error.kind === 'unsupported' ? 'Unimplemented' : 'Unknown' }
}

// An evaluator entry's outcome compared by SQLSTATE alone, dropping an error's message text.
export function comparableOutcome(outcome: unknown): unknown {
  if (
    outcome !== null &&
    typeof outcome === 'object' &&
    'kind' in outcome &&
    outcome.kind === 'Error' &&
    'value' in outcome &&
    outcome.value !== null &&
    typeof outcome.value === 'object' &&
    'state' in outcome.value
  )
    return { kind: 'Error', value: { state: (outcome.value as { state: number }).state } }
  return outcome
}

export function comparableOutcomes(
  results: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(results).map(([name, outcome]) => [name, comparableOutcome(outcome)]),
  )
}

// The result a generated check reports for an evaluator entry's outcome, an error matched by its
// SQLSTATE and an undecided one by its kind.
export function entryResult(outcome: unknown): unknown {
  const { kind, value } = outcome as { kind: string; value?: { state: number } }
  if (kind === 'True' || kind === 'False') return { ok: true, value: kind === 'True' }
  if (kind === 'Null') return { ok: true, value: null }
  if (kind === 'Error')
    return {
      ok: false,
      error: expect.objectContaining({
        kind: 'sql',
        code: value!.state.toString(36).toUpperCase().padStart(5, '0'),
      }),
    }
  if (kind === 'Unknown') return { ok: false, error: expect.objectContaining({ kind: 'database' }) }
  if (kind === 'Unimplemented')
    return { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) }
  throw new Error(`No CHECK result for the entry outcome ${kind}`)
}
