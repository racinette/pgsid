export type PgsidJsonValue =
  null | boolean | number | string | PgsidJsonValue[] | { [key: string]: PgsidJsonValue }
export interface PgsidJson<T = PgsidJsonValue> {
  readonly text: string
  value(): Result<T, Error>
}
export type Result<T, E> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }
// A JSON value to send: json(value) serializes it, jsonText(text) sends the text as written. A
// JSON null document is json(null); a plain null is SQL NULL.
export function json<T = PgsidJsonValue>(value: T): PgsidJson<T> {
  const text = JSON.stringify(value)
  if (typeof text !== 'string')
    throw new TypeError('A JSON value cannot be undefined, a function or a symbol')
  return jsonText<T>(text)
}
export function jsonText<T = PgsidJsonValue>(text: string): PgsidJson<T> {
  if (typeof text !== 'string') throw new TypeError('JSON text must be a string')
  let read: { value: T } | { error: Error } | undefined
  const parsed = () => {
    if (!read)
      try {
        read = { value: JSON.parse(text) as T }
      } catch (error) {
        read = { error: error instanceof Error ? error : new Error(String(error)) }
      }
    return read
  }
  return Object.assign(Object.create(null), {
    [Symbol.for('pgsid.json')]: true,
    text,
    value(): Result<T, Error> {
      const result = parsed()
      return 'error' in result
        ? { ok: false, error: result.error }
        : { ok: true, value: result.value }
    },
  }) as PgsidJson<T>
}
export interface Queryable {
  queryText(sql: string, values: readonly (string | null)[]): Promise<QueryText>
}
export type QueryText = { rows: readonly (readonly (string | null)[])[]; rowCount?: number | null }
// An error the server raised, or one the generated code raised in its place before sending: the
// SQLSTATE and message the server reports, and the table or domain and constraint it names.
export class SqlError<Code extends string = string> extends Error {
  readonly kind = 'sql'
  readonly code: Code
  readonly owner: string | undefined
  readonly constraint: string | undefined
  override readonly cause: unknown
  constructor(code: Code, message: string, owner?: string, constraint?: string, cause?: unknown) {
    super(message)
    this.name = 'SqlError'
    this.code = code
    this.owner = owner
    this.constraint = constraint
    this.cause = cause
  }
}
// A failure of the driver itself, such as a lost connection, which carries no SQLSTATE.
export class DriverError extends Error {
  readonly kind = 'driver'
  override readonly cause: unknown
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'DriverError'
    this.cause = cause
  }
}
export type QueryError = QueryValidationError | SqlError | DriverError | ConversionError
// A query's failure where the server refuses reading one of its parameters, returned before
// anything is sent: the parameter, as the query names it, and the error the server raises.
export type ParameterReadingFailure = {
  readonly ok: false
  readonly error: SqlError
  readonly parameter: string
}
// A value only the database can compute, because it depends on the database or the session, such
// as the collation's order of texts: why, as the message, and the declarable settings it waits on.
export class UndecidedDatabaseError extends Error {
  readonly kind = 'database'
  readonly waits: readonly string[]
  constructor(reason: string, waits: readonly string[] = []) {
    super(reason)
    this.name = 'UndecidedDatabaseError'
    this.waits = waits
  }
}
// A value the evaluator does not support computing, saying what as the message. Only the database
// can then compute it.
export class UnsupportedError extends Error {
  readonly kind = 'unsupported'
  constructor(reason: string) {
    super(reason)
    this.name = 'UnsupportedError'
  }
}
// A value the generated code cannot read into its type, failing as reading the server's value into
// that type would, with the reader's own error as the cause where it raised one; or a parameter
// value its type allows that no driver sends, such as a fractional integer or a lone surrogate in
// text, with the CHECK input that holds it as the cause where a CHECK read it.
export class ConversionError extends Error {
  readonly kind = 'conversion'
  override readonly cause: unknown
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ConversionError'
    this.cause = cause
  }
}
export type ExpressionError = SqlError | UndecidedDatabaseError | UnsupportedError | ConversionError
export async function queryResult(
  db: Queryable,
  sql: string,
  values: readonly (string | null)[],
): Promise<Result<QueryText, SqlError | DriverError>> {
  try {
    return { ok: true, value: await db.queryText(sql, values) }
  } catch (error) {
    return { ok: false, error: queryFailure(error) }
  }
}
// The rows of a query that returns columns, each holding the server's text of every column the
// query returns, which the row's type counts. A row holding other columns is output the query's
// decoders cannot read.
export async function queryRows<Row extends readonly (string | null)[]>(
  db: Queryable,
  sql: string,
  values: readonly (string | null)[],
  columns: Row['length'],
): Promise<Result<readonly Row[], SqlError | DriverError>> {
  const result = await queryResult(db, sql, values)
  if (!result.ok) return result
  for (const row of result.value.rows)
    if (row.length !== columns)
      throw new Error(
        'The server returned ' + row.length + ' columns where the query returns ' + columns,
      )
  return { ok: true, value: result.value.rows as readonly Row[] }
}
// Drivers report the server's error fields under these names; a code that is no SQLSTATE is the
// driver's own.
function queryFailure(error: unknown): SqlError | DriverError {
  if (typeof error !== 'object' || error === null) return new DriverError(error)
  const fields = error as {
    code?: unknown
    message?: unknown
    schema?: unknown
    table?: unknown
    dataType?: unknown
    constraint?: unknown
  }
  if (typeof fields.code !== 'string' || !/^[0-9A-Z]{5}$/u.test(fields.code))
    return new DriverError(error)
  const name =
    typeof fields.table === 'string'
      ? fields.table
      : typeof fields.dataType === 'string'
        ? fields.dataType
        : undefined
  const owner =
    name === undefined
      ? undefined
      : typeof fields.schema === 'string'
        ? fields.schema + '.' + name
        : name
  return new SqlError(
    fields.code,
    typeof fields.message === 'string' ? fields.message : 'SQL error ' + fields.code,
    owner,
    typeof fields.constraint === 'string' ? fields.constraint : undefined,
    error,
  )
}
// Each driver is asked for the server's text unchanged; built-in type identifiers are fixed by
// PostgreSQL, and every user-defined type is already left as text.
const textParser = (value: string): string => value
export function fromPg(client: {
  query(config: {
    text: string
    values: (string | null)[]
    rowMode: 'array'
    types: { getTypeParser: (...args: never[]) => (value: string) => string }
  }): Promise<{ rows: unknown[]; rowCount: number | null }>
}): Queryable {
  const types = { getTypeParser: () => textParser }
  return {
    async queryText(text, values) {
      const result = await client.query({ text, values: [...values], rowMode: 'array', types })
      return { rows: result.rows as (string | null)[][], rowCount: result.rowCount }
    },
  }
}
// PGlite copies the parsers a query is given into a new map every time, so the identities name only
// the types it converts: those the instance holds a parser or serializer for.
function pgliteText(converted: object): Record<string, (value: string) => string> {
  const text: Record<string, (value: string) => string> = {}
  for (const type of Object.keys(converted)) text[type] = textParser
  return text
}
// A transaction does not show the instance's maps. PGlite keys them by type and reads array types
// only outside a transaction, so a transaction's identities name every type the database holds
// when the adapter first queries in it, read in that transaction. A transaction that refuses the
// read refuses the query too, and the read's error is the query's.
type PgliteText = {
  parsers: Record<string, (value: string) => string>
  serializers: Record<string, (value: string) => string>
}
const pgliteTransactionText = new WeakMap<object, PgliteText>()
async function pgliteTypesText(db: Parameters<typeof fromPglite>[0]): Promise<PgliteText> {
  const known = pgliteTransactionText.get(db)
  if (known !== undefined) return known
  const types = await db.query('SELECT oid FROM pg_catalog.pg_type', [], {
    rowMode: 'array',
    parsers: { 26: textParser },
    serializers: {},
  })
  const text: Record<string, (value: string) => string> = {}
  for (const row of types.rows as (string | null)[][]) text[row[0]!] = textParser
  const read = { parsers: text, serializers: text }
  pgliteTransactionText.set(db, read)
  return read
}
export function fromPglite(db: {
  readonly parsers?: object
  readonly serializers?: object
  query(
    sql: string,
    params: unknown[],
    options: {
      rowMode: 'array'
      parsers: Record<number, (value: string) => string>
      serializers: Record<number, (value: unknown) => string>
    },
  ): Promise<{ rows: unknown[]; affectedRows?: number }>
}): Queryable {
  return {
    async queryText(sql, values) {
      const { parsers, serializers } =
        db.parsers !== undefined && db.serializers !== undefined
          ? { parsers: pgliteText(db.parsers), serializers: pgliteText(db.serializers) }
          : await pgliteTypesText(db)
      const result = await db.query(sql, [...values], {
        rowMode: 'array',
        parsers,
        serializers: serializers as Record<number, (value: unknown) => string>,
      })
      return { rows: result.rows as (string | null)[][], rowCount: result.affectedRows ?? null }
    },
  }
}
export type ValidationIssue = {
  path: readonly (string | number)[]
  keyword: string
  expected: unknown
  received: string
  message: string
}
export type ValidationResult = { valid: boolean; issues: ValidationIssue[] }
export class QueryValidationError extends Error {
  readonly kind = 'validation'
  readonly query: string
  readonly column: string
  readonly issues: readonly ValidationIssue[]
  constructor(query: string, column: string, issues: readonly ValidationIssue[]) {
    super(
      'Invalid ' +
        query +
        '.' +
        column +
        ': ' +
        issues
          .map((issue) => (issue.path.length ? issue.path.join('.') + ': ' : '') + issue.message)
          .join('; '),
    )
    this.name = 'QueryValidationError'
    this.query = query
    this.column = column
    this.issues = issues
  }
}
