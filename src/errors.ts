import { messages } from '@electric-sql/pglite'
import { SqlError, hasSqlDetails } from 'libpg-query'
import { tokenAtCharacter } from './query-file.js'

// `DatabaseError` is exported inside the `messages` namespace in PGlite's
// type declarations. Pull it out for `instanceof` checks.
const DatabaseError: typeof messages.DatabaseError = messages.DatabaseError
type DatabaseError = InstanceType<typeof DatabaseError>

// Re-export so callers can `instanceof`-check without re-deriving.
export { DatabaseError, SqlError, hasSqlDetails }

/**
 * The raw error from a specific source, preserved for source-specific
 * inspection. The `source` tag discriminates which payload is present.
 */
export type DiagnosticSource =
  | { source: 'libpg-query'; error: SqlError }
  | { source: 'pglite'; error: DatabaseError }
  | { source: 'plpgsql-check'; row: PlpgsqlCheckRow }
  | { source: 'internal'; error: Error }

/**
 * A row returned by `plpgsql_check_function_tb(...)`. One row per issue
 * found in the function body.
 */
export interface PlpgsqlCheckRow {
  functionid: string
  lineno: number | null
  statement: string | null
  sqlstate: string
  message: string
  detail: string | null
  hint: string | null
  level: string
  position: number | null
  query: string | null
  context: string | null
}

/**
 * A structured SQL diagnostic extracted from any error source.
 *
 * `range` is a file-absolute byte range [start, end) to highlight, or
 * `null` when the error source gives us no location information (in which
 * case the caller falls back to the whole failing statement's range).
 *
 * Each extractor computes the most precise `range` it can from the source:
 * - libpg-query parse errors: the offending token (at cursorPosition).
 * - PGlite exec errors: the offending token (at `position`).
 * - plpgsql_check: the offending line (from `lineno`) or token
 *   (from `query` + `position` when the query is found verbatim in the body).
 *
 * The consumer doesn't need to know which source the error came from —
 * just underline `range` (or the whole statement if null).
 */
export interface SqlDiagnostic {
  /** Ordered migration index when the diagnostic has migration provenance. */
  migrationIndex?: number
  /** Primary error message, e.g. `column "emial" does not exist`. */
  message: string
  /** SQLSTATE code, e.g. `42703`. `undefined` for libpg-query parse errors (no SQLSTATE). */
  code: string | undefined
  /** Normalized severity. */
  severity: 'error' | 'warning' | 'info'
  /** "Did you mean?" suggestion from Postgres. */
  hint: string | undefined
  /** Additional detail (rare for PREPARE errors; populated for constraint violations). */
  detail: string | undefined

  /**
   * File-absolute byte range [start, end) to highlight, or `null` when
   * the source provides no location (caller underlines the whole statement).
   *
   * Precision varies by source:
   * - Token-level (libpg-query, PGlite with position): the error token.
   * - Line-level (plpgsql_check with lineno but no query): the whole line.
   * - Statement-level (PGlite without position): null → caller fills
   *   the statement range.
   */
  range: { start: number; end: number } | null

  /**
   * Zero or more related locations — secondary places the user should look.
   *
   * Maps to LSP `DiagnosticRelatedInformation`: IDEs render these as
   * clickable "see also" links. Each carries its own message and byte range.
   *
   * Use case: a trigger function error is reported at the function body
   * (primary `range`), but a related location points at the `CREATE TRIGGER`
   * statement ("trigger on table 'bar'") so the user sees the binding
   * that caused the error.
   */
  relatedLocations?: { range: { start: number; end: number }; message: string }[]

  /**
   * The original error, preserved for source-specific inspection.
   * Carries the raw error object from the source library.
   */
  original: DiagnosticSource
}

/**
 * Normalize a severity string from any source to our three-level scale.
 */
export function normalizeSeverity(raw: string | undefined): 'error' | 'warning' | 'info' {
  if (!raw) return 'error'
  const lower = raw.toLowerCase()
  if (lower === 'error' || lower === 'fatal' || lower === 'panic') return 'error'
  if (lower === 'warning') return 'warning'
  return 'info'
}

// The file bytes of the token PostgreSQL reports `characters` characters into `sql`, which starts at
// `offset` of the stripped content; null where the position lies outside `sql`.
async function tokenInFile(
  sql: string,
  characters: number,
  offset: number,
  removals: { offset: number; length: number }[],
  mapStrippedToOriginal: (removals: { offset: number; length: number }[], pos: number) => number,
): Promise<{ start: number; end: number } | null> {
  if (characters < 0 || characters > Array.from(sql).length) return null
  const token = await tokenAtCharacter(sql, characters)
  const start = mapStrippedToOriginal(removals, offset + token.start)
  // A token never spans a removal, so its last byte maps beside its first.
  return {
    start,
    end:
      token.end > token.start ? mapStrippedToOriginal(removals, offset + token.end - 1) + 1 : start,
  }
}

// ---------------------------------------------------------------------------
// Extractor 1: libpg-query parse errors
// ---------------------------------------------------------------------------

/**
 * Extract a diagnostic from a libpg-query parse error.
 *
 * @param err The thrown error from `parse()`.
 * @param sqlOffset 0-based byte offset of the parsed SQL string in the file.
 *   If parsing the whole file, pass 0. If parsing one statement, pass the
 *   statement's file offset.
 * @param sql The SQL string passed to `parse()`. If omitted, `range` is null
 *   (caller falls back to statement range).
 */
export async function extractParseDiagnostic(
  err: unknown,
  sqlOffset: number,
  sql?: string,
): Promise<SqlDiagnostic> {
  if (err instanceof SqlError && err.sqlDetails) {
    const d = err.sqlDetails
    // cursorPosition counts the characters of `sql` before the token, as PostgreSQL's scanner does.
    const range =
      d.cursorPosition !== undefined && sql !== undefined
        ? await tokenInFile(sql, d.cursorPosition, sqlOffset, [], (_, pos) => pos)
        : null
    return {
      message: d.message,
      code: undefined, // parse errors have no SQLSTATE
      severity: 'error',
      hint: undefined,
      detail: undefined,
      range,
      original: { source: 'libpg-query', error: err },
    }
  }
  // Non-SqlError (shouldn't happen from parse(), but defensive).
  const message = err instanceof Error ? err.message : String(err)
  return {
    message,
    code: undefined,
    severity: 'error',
    hint: undefined,
    detail: undefined,
    range: null,
    original:
      err instanceof SqlError
        ? { source: 'libpg-query', error: err }
        : { source: 'libpg-query', error: new SqlError(message) },
  }
}

// ---------------------------------------------------------------------------
// Extractor 2: PGlite exec/PREPARE errors (DatabaseError)
// ---------------------------------------------------------------------------

/**
 * @param removals The removals from `preprocess` (for CONCURRENTLY
 *   position remapping). Pass `[]` if no preprocessing was applied.
 */
export interface ExtractExecOptions {
  /** 0-based byte offset of `sql` in the STRIPPED content. */
  stmtStrippedOffset: number
  /** Removals from `preprocess` (for CONCURRENTLY remapping). `[]` if none. */
  removals: { offset: number; length: number }[]
  /** A function that maps stripped positions to original file positions. */
  mapStrippedToOriginal: (removals: { offset: number; length: number }[], pos: number) => number
  /**
   * The part of the text sent that a position is found in: the statement, or
   * a function body within it. If omitted, `range` is null.
   */
  sql?: string
}

/**
 * Extract a diagnostic from a PGlite exec/PREPARE error.
 *
 * Handles position translation:
 * - PostgreSQL reports `position` as one more than the number of
 *   characters (not bytes) before the token in the FULL query string we
 *   sent (e.g. `"PREPARE p_42 AS SELECT badcol FROM t"` or
 *   `"CREATE INDEX u_idx ON ..."`).
 * - We subtract `prefixLen`, the characters sent before `sql`, to count
 *   into `sql`, and find the token there as bytes of `sql`.
 * - We add `stmtStrippedOffset` to get offsets into the stripped content,
 *   and map through `removals` to get offsets into the original file.
 *
 * @param prefixLen the characters of the text sent before `ctx.sql`: 0 for
 *   `exec` of a statement, `preparePrefixLength(name)` for PREPARE.
 */
export async function extractExecDiagnostic(
  err: unknown,
  prefixLen: number,
  ctx: ExtractExecOptions,
): Promise<SqlDiagnostic> {
  if (err instanceof DatabaseError) {
    let range: { start: number; end: number } | null = null
    const parsed = err.position === undefined ? NaN : parseInt(err.position, 10)
    if (!Number.isNaN(parsed) && ctx.sql !== undefined) {
      range = await tokenInFile(
        ctx.sql,
        parsed - 1 - prefixLen,
        ctx.stmtStrippedOffset,
        ctx.removals,
        ctx.mapStrippedToOriginal,
      )
    }
    return {
      message: err.message,
      code: err.code,
      severity: normalizeSeverity(err.severity),
      hint: err.hint,
      detail: err.detail,
      range,
      original: { source: 'pglite', error: err },
    }
  }
  // Non-DatabaseError (e.g. a JS-side bug). Surface the message; no range.
  const message = err instanceof Error ? err.message : String(err)
  return {
    message,
    code: undefined,
    severity: 'error',
    hint: undefined,
    detail: undefined,
    range: null,
    original: { source: 'pglite', error: new Error(message) as DatabaseError },
  }
}

// ---------------------------------------------------------------------------
// Extractor 3: plpgsql_check errors
// ---------------------------------------------------------------------------

/**
 * Extract a diagnostic from a plpgsql_check_function_tb row.
 *
 * Range computation (decreasing precision):
 * - When `row.position` is set and `row.query` is set: find `query` in
 *   the function body, add the body's file offset, and take the token
 *   `position - 1` characters into `query`. (Fragile — `query` may be transformed by
 *   plpgsql_check e.g. PERFORM → SELECT. First match is used; falls back
 *   to `lineno` when not found.)
 * - When `query` isn't found but `lineno` is set: compute the byte range
 *   of the whole line (from line start to line end, excluding the newline),
 *   add the body's file offset. Set as `range`.
 * - When neither is set: `range` is null (caller underlines the whole
 *   statement).
 *
 * @param row The plpgsql_check_function_tb row.
 * @param functionBodyOffset 0-based byte offset of the function body
 *   (the text between `$$` and the closing `$$`) in the file.
 * @param functionBodyText The function body text (between `$$` and `$$`).
 */
export async function extractPlpgsqlCheckDiagnostic(
  row: PlpgsqlCheckRow,
  functionBodyOffset: number,
  functionBodyText: string,
): Promise<SqlDiagnostic> {
  let range: { start: number; end: number } | null = null

  // Strategy 1: find `query` in the body, and the token `position` points
  // at in it.
  //
  // The query is searched for as bytes, since the file offset is in bytes;
  // `String.indexOf` would count UTF-16 code units. `position` counts the
  // characters of `query` before the token, plus one, as PostgreSQL's parser
  // does.
  if (row.position !== null && row.query) {
    const bodyBytes = Buffer.from(functionBodyText, 'utf8')
    const queryOffsetInBody = bodyBytes.indexOf(row.query, 0, 'utf8')
    if (queryOffsetInBody !== -1) {
      range = await tokenInFile(
        row.query,
        row.position - 1,
        functionBodyOffset + queryOffsetInBody,
        [],
        (_, pos) => pos,
      )
    }
    // If query not found (e.g. PERFORM → SELECT transformation), fall through
    // to the lineno-based fallback below.
  }

  // Strategy 2: use `lineno` to compute the byte range of the whole line.
  if (range === null && row.lineno !== null) {
    const lines = functionBodyText.split('\n')
    if (row.lineno >= 1 && row.lineno <= lines.length) {
      let lineStart = 0
      for (let i = 0; i < row.lineno - 1; i++) {
        lineStart += Buffer.byteLength(lines[i]!, 'utf8') + 1 // +1 for \n
      }
      const lineText = lines[row.lineno - 1]!
      const lineEnd = lineStart + Buffer.byteLength(lineText, 'utf8')
      range = {
        start: functionBodyOffset + lineStart,
        end: functionBodyOffset + lineEnd,
      }
    }
  }

  return {
    message: row.message,
    code: row.sqlstate,
    severity: normalizeSeverity(row.level),
    hint: row.hint ?? undefined,
    detail: row.detail ?? undefined,
    range,
    original: { source: 'plpgsql-check', row },
  }
}

/**
 * The character length of a `PREPARE <name> AS ` prefix.
 *
 * A statement sent as `PREPARE pgsid_stmt_N AS <stmt>` reports an error
 * position that counts the characters of this whole string. We need the
 * prefix length to count into <stmt>.
 *
 * Computed from the actual prefix string (not hardcoded) so renames
 * (e.g. `pgsid_stmt_N` → `pgsid_stmt_NN`) don't silently break offsets.
 */
export function preparePrefixLength(name: string): number {
  // "PREPARE " + name + " AS " — all ASCII, so byte length === char length.
  return 'PREPARE '.length + name.length + ' AS '.length
}
