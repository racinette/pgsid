import { messages } from '@electric-sql/pglite'
import { SqlError, hasSqlDetails } from 'libpg-query'
import type { ScanToken } from 'libpg-query-scanner'
import { tokenAtCharacter } from './query-file.js'
import { scanSql } from './sql-scanner.js'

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

/** The file a project gives for an extension, as it was read. */
export interface ExtensionStubSource {
  readonly name: string
  readonly path: string
  readonly content: Buffer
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
  /** The extension's stub the range is in, where the fault is the stub's and not the migration's. */
  stub?: ExtensionStubSource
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
 * - When `row.position` is set and `row.query` is set: find the text `query`
 *   was read from in the function body, add the body's file offset, and take
 *   the token `position - 1` characters into `query`.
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
    const source = await querySource(
      row.query,
      Buffer.from(functionBodyText, 'utf8'),
      row.lineno,
      row.position - 1,
    )
    const characters = source?.character(row.position - 1)
    if (source && characters !== undefined)
      range = await tokenInFile(
        source.text,
        characters,
        functionBodyOffset + source.offset,
        [],
        (_, pos) => pos,
      )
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

// The text of a function body a query plpgsql_check reports was read from: its byte offset in the
// body, and the character of that text a character of the query came from. PL/pgSQL's grammar
// (pl_gram.y) stores some queries rewritten: PERFORM's with SELECT over the keyword, one less
// character; a SELECT's INTO target as a space for each of its bytes; a simple CASE's WHEN
// expression as `"__Case__Variable_N__" IN (expression)`; an OPEN's cursor arguments in the
// cursor's order, joined by ", " and, where any is given by name, each followed by
// " AS <name>". Of the places the text appears, the first on or after the statement's line is
// taken, or else the first.
const querySource = async (
  query: string,
  body: Buffer,
  lineno: number | null,
  // The character of the query the diagnostic points at.
  position: number,
): Promise<
  { offset: number; text: string; character: (character: number) => number | undefined } | undefined
> => {
  const found: { offset: number; text: string; character: (c: number) => number | undefined }[] = []
  const occurrences = function* (text: Buffer | string): Generator<number> {
    for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + 1)) yield at
  }
  const identity = (c: number) => c
  for (const offset of occurrences(query)) found.push({ offset, text: query, character: identity })

  const selected = /^SELECT/u.exec(query)
  if (selected)
    for (const at of occurrences(query.slice(6))) {
      if (at < 7 || body.toString('utf8', at - 7, at).toLowerCase() !== 'perform') continue
      const text = body.toString('utf8', at - 7, at + Buffer.byteLength(query) - 6)
      found.push({ offset: at - 7, text, character: (c) => (c < 6 ? c : c + 1) })
    }

  const casePrefix = /^"__Case__Variable_\d+__" IN \(/u.exec(query)?.[0]
  if (casePrefix && query.endsWith(')')) {
    const expression = query.slice(casePrefix.length, -1)
    const skipped = Array.from(casePrefix).length
    const length = Array.from(expression).length
    for (const offset of occurrences(expression))
      found.push({
        offset,
        text: expression,
        character: (c) => (c >= skipped && c - skipped <= length ? c - skipped : undefined),
      })
  }

  // The INTO target's bytes, spaces in the query, are the only bytes that differ.
  const bytes = Buffer.from(query, 'utf8')
  const head = bytes.indexOf(' ')
  if (head > 0)
    for (const at of occurrences(bytes.subarray(0, head))) {
      const text = body.subarray(at, at + bytes.length)
      if (text.length !== bytes.length || text.equals(bytes)) continue
      let first = head
      while (text[first] === bytes[first]) first++
      let last = first
      while (bytes[last] === 0x20) last++
      if (
        !/^into\b/iu.test(text.toString('latin1', first, first + 5)) ||
        !text.subarray(last).equals(bytes.subarray(last))
      )
        continue
      found.push({
        offset: at,
        text: text.toString('utf8'),
        character: (c) =>
          Array.from(
            text
              .subarray(0, Buffer.byteLength(Array.from(query).slice(0, c).join('')))
              .toString('utf8'),
          ).length,
      })
    }

  // Each argument is the body's text, so the one holding the position is looked for alone.
  if (!found.length) {
    const argument = (await cursorArguments(query)).find(
      (item) => item.start <= position && position <= item.start + item.length,
    )
    if (argument)
      for (const offset of occurrences(argument.text))
        found.push({
          offset,
          text: argument.text,
          character: (c) =>
            c >= argument.start && c - argument.start <= argument.length
              ? c - argument.start
              : undefined,
        })
  }

  found.sort((left, right) => left.offset - right.offset)
  const lineOf = (offset: number) => body.subarray(0, offset).toString('utf8').split('\n').length
  return found.find((item) => lineno === null || lineOf(item.offset) >= lineno) ?? found[0]
}

// The arguments of a query PL/pgSQL built for an OPEN of a cursor (read_cursor_args): the text of
// each, its first character in the query and its length in characters. The arguments are split at
// the commas outside parentheses and brackets; where every one ends `AS <name>`, as every one does
// when any is given by name, that is not its text. An expression has no AS outside parentheses.
const cursorArguments = async (
  query: string,
): Promise<{ text: string; start: number; length: number }[]> => {
  const scanned = await scanSql(query)
  if (!('tokens' in scanned)) return []
  const groups: ScanToken[][] = [[]]
  let depth = 0
  for (const token of scanned.tokens) {
    if (token.text === '(' || token.text === '[') depth++
    else if (token.text === ')' || token.text === ']') depth--
    if (depth === 0 && token.text === ',') groups.push([])
    else groups.at(-1)!.push(token)
  }
  const named = (group: readonly ScanToken[]) =>
    group.length > 2 &&
    group.at(-2)!.text.toLowerCase() === 'as' &&
    (group.at(-1)!.tokenName === 'IDENT' || group.at(-1)!.keywordKind !== 0)
  const byName = groups.every(named)
  const bytes = Buffer.from(query, 'utf8')
  const arguments_: { text: string; start: number; length: number }[] = []
  for (const group of groups) {
    const tokens = byName ? group.slice(0, -2) : group
    const first = tokens[0]
    const last = tokens.at(-1)
    if (!first || !last) return []
    const text = bytes.toString('utf8', first.start, last.end)
    arguments_.push({
      text,
      start: Array.from(bytes.toString('utf8', 0, first.start)).length,
      length: Array.from(text).length,
    })
  }
  return arguments_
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
