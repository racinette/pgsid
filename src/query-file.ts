import { SqlError, type Node } from 'libpg-query'
import type { ScanToken } from 'libpg-query-scanner'
import { parseSql, statementHash } from './ast.js'
import { scanSql } from './sql-scanner.js'

// An expression file's entries are values the generated code computes rather than statements.
export type QueryCommand = 'one' | 'many' | 'exec' | 'execrows' | 'value'

export type QueryFileErrorCode =
  | 'duplicate-name'
  | 'reserved-name'
  | 'invalid-name'
  | 'invalid-name-line'
  | 'empty-query'
  | 'expression-command'
  | 'expression-shape'
  | 'invalid-dimensions'
  | 'mixed-parameters'
  | 'multiple-statements'
  | 'parse-error'
  | 'unnamed-statement'
  | 'unsupported-command'

// Why a text is not a query or expression file: its first problem, and the bytes it is at.
export interface QueryFileFailure {
  code: QueryFileErrorCode
  message: string
  start: number
  end: number
}

const failure = (
  code: QueryFileErrorCode,
  message: string,
  start: number,
  end: number,
): { failure: QueryFileFailure } => ({ failure: { code, message, start, end } })

export interface QueryParameterOccurrence {
  sourceStart: number
  sourceEnd: number
  sqlStart: number
  sqlEnd: number
}

export interface QueryParameter {
  name: string
  index: number
  occurrences: readonly QueryParameterOccurrence[]
}

export interface NamedParameterRewrite {
  sql: string
  parameters: readonly QueryParameter[]
  replacements: readonly QueryParameterOccurrence[]
}

// The array dimensions an entry declares for its parameters, by number, and for its result
// columns, by name as PostgreSQL folds it.
/** The numbers of dimensions an array may have. */
export interface ArrayDimensions {
  dimensions: number | readonly number[]
}

export interface DeclaredDimensions {
  parameters: ReadonlyMap<number, ArrayDimensions>
  columns: ReadonlyMap<string, ArrayDimensions>
}

export interface QueryDefinition {
  name: string
  command: QueryCommand
  dimensions: DeclaredDimensions
  hash: string
  sql: string
  stmt: Node
  parameters: readonly QueryParameter[]
  replacements: readonly QueryParameterOccurrence[]
  annotationStart: number
  annotationEnd: number
  sourceStart: number
  sourceEnd: number
}

export interface ParsedQueryFile {
  queries: readonly QueryDefinition[]
}

interface Annotation {
  name: string
  command: QueryCommand
  start: number
  end: number
}

interface Replacement {
  name: string
  index: number
  sourceStart: number
  sourceEnd: number
}

const annotationPrefix = /^--[\t ]*name:/u
const annotationPattern =
  /^--[\t ]*name:[\t ]*([A-Za-z_][A-Za-z0-9_]*)[\t ]+:(one|many|exec|execrows)[\t ]*$/u
const expressionAnnotationPattern = /^--[\t ]*name:[\t ]*([A-Za-z_][A-Za-z0-9_]*)[\t ]*$/u
// The words of a line that starts like a name line, for saying what is wrong with it.
const annotationWords = /^--[\t ]*name:[\t ]*(\S*)[\t ]*(\S*)[\t ]*(.*)$/u
const queryNameLine = '`-- name: <Name> :one|:many|:exec|:execrows`'

export async function rewriteNamedParameters(
  sql: string,
): Promise<{ rewrite: NamedParameterRewrite } | { failure: QueryFileFailure }> {
  const source = Buffer.from(sql)
  const scanned = await scanTokens(sql)
  if ('failure' in scanned) return scanned
  const { tokens } = scanned
  const positional = tokens.find((token) => token.tokenName === 'PARAM')
  const replacements: Replacement[] = []
  const indexes = new Map<string, number>()

  for (let index = 0; index + 1 < tokens.length; index++) {
    const at = tokens[index]!
    const identifier = tokens[index + 1]!
    if (at.text !== '@' || at.end !== identifier.start || !isIdentifier(identifier)) continue
    const name = identifierName(identifier.text)
    const parameterIndex = indexes.get(name) ?? indexes.size + 1
    indexes.set(name, parameterIndex)
    replacements.push({
      name,
      index: parameterIndex,
      sourceStart: at.start,
      sourceEnd: identifier.end,
    })
  }

  if (positional && replacements.length > 0)
    return failure(
      'mixed-parameters',
      'Named and positional parameters cannot be mixed in one query',
      positional.start,
      positional.end,
    )

  const chunks: Buffer[] = []
  const occurrences = new Map<string, QueryParameterOccurrence[]>()
  const rewritten: QueryParameterOccurrence[] = []
  let sourceCursor = 0
  let sqlCursor = 0
  for (const replacement of replacements) {
    const before = source.subarray(sourceCursor, replacement.sourceStart)
    const parameter = Buffer.from(`$${replacement.index}`)
    chunks.push(before, parameter)
    sqlCursor += before.length
    const occurrence = {
      sourceStart: replacement.sourceStart,
      sourceEnd: replacement.sourceEnd,
      sqlStart: sqlCursor,
      sqlEnd: sqlCursor + parameter.length,
    }
    rewritten.push(occurrence)
    const namedOccurrences = occurrences.get(replacement.name) ?? []
    namedOccurrences.push(occurrence)
    occurrences.set(replacement.name, namedOccurrences)
    sqlCursor += parameter.length
    sourceCursor = replacement.sourceEnd
  }
  chunks.push(source.subarray(sourceCursor))

  const parameters = [...indexes].map(([name, index]) => ({
    name,
    index,
    occurrences: occurrences.get(name) ?? [],
  }))
  return {
    rewrite: { sql: Buffer.concat(chunks).toString('utf8'), parameters, replacements: rewritten },
  }
}

export function mapRewrittenOffset(
  rewrite: Pick<NamedParameterRewrite, 'replacements'>,
  offset: number,
): number {
  let adjustment = 0
  for (const replacement of rewrite.replacements) {
    if (offset < replacement.sqlStart) break
    if (offset < replacement.sqlEnd) return replacement.sourceStart
    adjustment +=
      replacement.sourceEnd - replacement.sourceStart - (replacement.sqlEnd - replacement.sqlStart)
  }
  return offset + adjustment
}

// The bytes of the token `characters` code points into `sql`, or of the one character there when
// it starts no token, such as whitespace, or `sql` does not scan; past the end, the empty range at
// the end.
export async function tokenAtCharacter(
  sql: string,
  characters: number,
): Promise<{ start: number; end: number }> {
  const codePoints = Array.from(sql)
  const offset = Buffer.byteLength(codePoints.slice(0, characters).join(''))
  const token = (await tokensIfScanned(sql))?.find(
    (candidate) => candidate.start <= offset && offset < candidate.end,
  )
  if (token) return { start: token.start, end: token.end }
  return { start: offset, end: offset + Buffer.byteLength(codePoints[characters] ?? '') }
}

export const normalizeQueryName = (name: string): string =>
  name.replace(/[^A-Za-z0-9]/gu, '').toLowerCase()

export interface ParseQueryFileOptions {
  // Entries of an expression file name a value and carry no command.
  expressions?: boolean
}

export async function parseQueryFile(
  sourceText: string | Buffer,
  options: ParseQueryFileOptions = {},
): Promise<{ file: ParsedQueryFile } | { failure: QueryFileFailure }> {
  const source = typeof sourceText === 'string' ? Buffer.from(sourceText) : sourceText
  const text = source.toString('utf8')
  const scanned = await scanTokens(text)
  if ('failure' in scanned) return scanned
  const { tokens } = scanned
  const found = findAnnotations(source, tokens, options.expressions === true)
  if ('failure' in found) return found
  const { annotations } = found
  const firstAnnotation = annotations[0]
  const unnamed = tokens.find(
    (token) =>
      (!firstAnnotation || token.start < firstAnnotation.start) &&
      token.tokenName !== 'SQL_COMMENT' &&
      token.tokenName !== 'C_COMMENT' &&
      token.text !== ';',
  )
  if (unnamed)
    return failure(
      'unnamed-statement',
      'Every statement in a generated query file must have a name annotation',
      unnamed.start,
      unnamed.end,
    )

  const names = new Map<string, Annotation>()
  const queries: QueryDefinition[] = []
  for (let index = 0; index < annotations.length; index++) {
    const annotation = annotations[index]!
    const normalizedName = normalizeQueryName(annotation.name)
    if (!normalizedName)
      return failure(
        'invalid-name',
        `Query name ${JSON.stringify(annotation.name)} must contain a letter or digit`,
        annotation.start,
        annotation.end,
      )
    if (normalizedName === 'queries' || normalizedName === 'pgsid')
      return failure(
        'reserved-name',
        `Query name ${JSON.stringify(annotation.name)} normalizes to reserved name ${JSON.stringify(normalizedName)}`,
        annotation.start,
        annotation.end,
      )
    const duplicate = names.get(normalizedName)
    if (duplicate)
      return failure(
        'duplicate-name',
        `Query names ${JSON.stringify(duplicate.name)} and ${JSON.stringify(annotation.name)} are not unique after removing symbols and lowercasing (${JSON.stringify(normalizedName)})`,
        annotation.start,
        annotation.end,
      )
    names.set(normalizedName, annotation)

    const next = annotations[index + 1]
    const range = statementRange(
      source,
      tokens,
      lineEnd(source, annotation.end),
      next?.start ?? source.length,
    )
    if (range.start === range.end)
      return failure(
        'empty-query',
        `Query ${JSON.stringify(annotation.name)} has no statement`,
        annotation.start,
        annotation.end,
      )
    const rewriting = await rewriteNamedParameters(
      source.subarray(range.start, range.end).toString('utf8'),
    )
    if ('failure' in rewriting) {
      const { code, message, start, end } = rewriting.failure
      return failure(code, message, range.start + start, range.start + end)
    }
    const rewritten = rewriting.rewrite
    let parsed
    try {
      parsed = await parseSql(rewritten.sql)
    } catch (error) {
      if (!(error instanceof SqlError)) throw error
      // cursorPosition counts characters, as PostgreSQL's scanner does.
      const token = await tokenAtCharacter(
        rewritten.sql,
        Math.max(0, error.sqlDetails?.cursorPosition ?? 0),
      )
      const start = mapRewrittenOffset(rewritten, token.start)
      return failure(
        'parse-error',
        `Query ${JSON.stringify(annotation.name)} does not parse`,
        range.start + start,
        range.start + Math.max(start, mapRewrittenOffset(rewritten, token.end)),
      )
    }
    if ((parsed.stmts?.length ?? 0) !== 1)
      return failure(
        'multiple-statements',
        `Query ${JSON.stringify(annotation.name)} must contain exactly one statement`,
        range.start,
        range.end,
      )
    const raw = parsed.stmts![0]!
    if (options.expressions) {
      const problem = expressionShapeProblem(raw.stmt!)
      if (problem)
        return failure(
          'expression-shape',
          `Expression ${JSON.stringify(annotation.name)} ${problem}`,
          range.start,
          range.end,
        )
    }
    const dimensions = declaredDimensions(
      source,
      tokens,
      annotation,
      next?.start ?? source.length,
      rewritten.parameters,
    )
    if ('failure' in dimensions) return dimensions
    queries.push({
      name: annotation.name,
      command: annotation.command,
      dimensions,
      hash: statementHash(raw.stmt!),
      sql: rewritten.sql,
      stmt: raw.stmt!,
      parameters: rewritten.parameters,
      replacements: rewritten.replacements,
      annotationStart: annotation.start,
      annotationEnd: annotation.end,
      sourceStart: range.start,
      sourceEnd: range.end,
    })
  }
  return { file: { queries } }
}

const findAnnotations = (
  source: Buffer,
  tokens: readonly ScanToken[],
  expressions: boolean,
): { annotations: Annotation[] } | { failure: QueryFileFailure } => {
  const annotations: Annotation[] = []
  for (const token of tokens) {
    if (token.tokenName !== 'SQL_COMMENT' || !isLineOwnComment(source, token.start)) continue
    if (!annotationPrefix.test(token.text)) continue
    const match = (expressions ? expressionAnnotationPattern : annotationPattern).exec(token.text)
    if (!match) return { failure: malformedAnnotation(token, expressions) }
    annotations.push({
      name: match[1]!,
      command: expressions ? 'value' : (match[2] as QueryCommand),
      start: token.start,
      end: token.end,
    })
  }
  return { annotations }
}

// A line that starts as a name line is one, so a mistake in it is reported rather than leaving an
// ordinary comment and a statement without a name.
const malformedAnnotation = (token: ScanToken, expressions: boolean): QueryFileFailure => {
  const [, name, command, rest] = annotationWords.exec(token.text) ?? []
  const fail = (code: QueryFileErrorCode, message: string): QueryFileFailure => ({
    code,
    message,
    start: token.start,
    end: token.end,
  })
  const validName = name !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)
  if (expressions) {
    if (validName && command?.startsWith(':'))
      return fail(
        'expression-command',
        `Expression ${JSON.stringify(name)} takes no command: an expression file holds values, not statements`,
      )
    return fail('invalid-name-line', 'An expression name line is `-- name: <Name>`')
  }
  if (validName && command?.startsWith(':') && !rest)
    return fail(
      'unsupported-command',
      `Query ${JSON.stringify(name)} has the command ${JSON.stringify(command)}, which pgsid does not support; the commands are :one, :many, :exec and :execrows`,
    )
  if (validName && !command)
    return fail(
      'invalid-name-line',
      `Query ${JSON.stringify(name)} has no command: a name line is ${queryNameLine}`,
    )
  return fail('invalid-name-line', `A name line is ${queryNameLine}`)
}

const dimensionsPattern = /^--[\t ]*dimensions:/u
const dimensionsDeclaration =
  /^--[\t ]*dimensions:[\t ]*(@?(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+")|\$[1-9][0-9]*)[\t ]+([0-9]+|\[[\t ]*[0-9]+(?:[\t ]*,[\t ]*[0-9]+)*[\t ]*\])[\t ]*$/u

// The `-- dimensions:` lines of an entry's header, the comments between its name line and its
// statement. A parameter is written as the statement writes it, `@name` or `$n`; a result
// column by its name.
const declaredDimensions = (
  source: Buffer,
  tokens: readonly ScanToken[],
  annotation: Annotation,
  end: number,
  named: readonly QueryParameter[],
): DeclaredDimensions | { failure: QueryFileFailure } => {
  const parameters = new Map<number, ArrayDimensions>()
  const columns = new Map<string, ArrayDimensions>()
  let header = true
  for (const token of tokens) {
    if (token.start < annotation.end || token.start >= end) continue
    const comment = token.tokenName === 'SQL_COMMENT' && isLineOwnComment(source, token.start)
    if (!comment) {
      if (token.tokenName !== 'C_COMMENT') header = false
      continue
    }
    if (!dimensionsPattern.test(token.text)) continue
    const fail = (problem: string) =>
      failure(
        'invalid-dimensions',
        `${JSON.stringify(annotation.name)} ${problem}`,
        token.start,
        token.end,
      )
    if (!header)
      return fail('declares dimensions after its statement starts; declare them under its name')
    const match = dimensionsDeclaration.exec(token.text)
    if (!match)
      return fail(
        'declares dimensions as `-- dimensions: <@parameter, $n or column> <count or [counts]>`',
      )
    const counts = match[2]!.startsWith('[')
      ? match[2]!
          .slice(1, -1)
          .split(',')
          .map((count) => Number(count.trim()))
      : Number(match[2])
    const listed = typeof counts === 'number' ? [counts] : counts
    if (
      new Set(listed).size !== listed.length ||
      listed.some((count) => !Number.isInteger(count) || count < 1 || count > 6)
    )
      return fail('declares dimensions outside 1 to 6, or one count twice')
    const declared: ArrayDimensions = { dimensions: counts }
    const target = match[1]!
    if (target.startsWith('$')) {
      if (named.length) return fail(`names ${target}, but its parameters are named`)
      const number = Number(target.slice(1))
      if (parameters.has(number)) return fail(`declares ${target}'s dimensions twice`)
      parameters.set(number, declared)
    } else if (target.startsWith('@')) {
      const name = identifierName(target.slice(1))
      const parameter = named.find((item) => item.name === name)
      if (!parameter) return fail(`has no parameter ${target}`)
      if (parameters.has(parameter.index)) return fail(`declares ${target}'s dimensions twice`)
      parameters.set(parameter.index, declared)
    } else {
      const name = identifierName(target)
      if (columns.has(name)) return fail(`declares ${target}'s dimensions twice`)
      columns.set(name, declared)
    }
  }
  return { parameters, columns }
}

// An expression is a single value over its parameters: one SELECT target and no clause that reads
// rows, since nothing it names may come from the database.
const expressionShapeProblem = (stmt: Node): string | null => {
  const select = (stmt as { SelectStmt?: Record<string, unknown> }).SelectStmt
  if (!select) return 'must be a SELECT of one expression'
  if (select['op'] !== undefined && select['op'] !== 'SETOP_NONE')
    return 'must be a single SELECT, not a set operation'
  const targets = select['targetList']
  if (!Array.isArray(targets) || targets.length !== 1) return 'must select exactly one expression'
  for (const [clause, description] of [
    ['withClause', 'a WITH clause'],
    ['fromClause', 'a FROM clause'],
    ['whereClause', 'a WHERE clause'],
    ['groupClause', 'a GROUP BY clause'],
    ['havingClause', 'a HAVING clause'],
    ['windowClause', 'a WINDOW clause'],
    ['sortClause', 'an ORDER BY clause'],
    ['limitCount', 'a LIMIT clause'],
    ['limitOffset', 'an OFFSET clause'],
    ['distinctClause', 'DISTINCT'],
    ['lockingClause', 'a locking clause'],
    ['intoClause', 'an INTO clause'],
    ['valuesLists', 'a VALUES list'],
  ] as const)
    if (select[clause] !== undefined) return `cannot have ${description}`
  return null
}

// The tokens of `sql`, or the error PostgreSQL's scanner refuses it with, such as an unterminated
// quoted string, where it stopped.
const scanTokens = async (
  sql: string,
): Promise<{ tokens: ScanToken[] } | { failure: QueryFileFailure }> => {
  const scanned = await scanSql(sql)
  if ('tokens' in scanned) return { tokens: scanned.tokens }
  const { message, start, end } = scanned.error
  return failure('parse-error', message, start, end)
}

const tokensIfScanned = async (sql: string): Promise<ScanToken[] | null> => {
  const scanned = await scanSql(sql)
  return 'tokens' in scanned ? scanned.tokens : null
}

const isLineOwnComment = (source: Buffer, start: number): boolean => {
  let cursor = start - 1
  while (cursor >= 0 && source[cursor] !== 0x0a && source[cursor] !== 0x0d) {
    if (source[cursor] !== 0x20 && source[cursor] !== 0x09) return false
    cursor--
  }
  return true
}

const isIdentifier = (token: ScanToken): boolean =>
  token.tokenName === 'IDENT' || token.keywordKind !== 0

const identifierName = (text: string): string =>
  text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text.toLowerCase()

const lineEnd = (source: Buffer, start: number): number => {
  let cursor = start
  if (source[cursor] === 0x0d) cursor++
  if (source[cursor] === 0x0a) cursor++
  return cursor
}

// Comments after a statement's last token are about whatever follows, such as the next query.
const statementRange = (
  source: Buffer,
  tokens: readonly ScanToken[],
  start: number,
  end: number,
): { start: number; end: number } => {
  let last = start
  for (const token of tokens) {
    if (token.start < start || token.end > end) continue
    if (token.tokenName === 'SQL_COMMENT' || token.tokenName === 'C_COMMENT') continue
    last = Math.max(last, token.end)
  }
  return trimSqlRange(source, start, last)
}

const trimSqlRange = (
  source: Buffer,
  start: number,
  end: number,
): { start: number; end: number } => {
  while (start < end && isWhitespace(source[start]!)) start++
  while (end > start && isWhitespace(source[end - 1]!)) end--
  return { start, end }
}

const isWhitespace = (byte: number): boolean =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0b || byte === 0x0c
