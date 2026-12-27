import type { ScanToken } from 'libpg-query-scanner'
import { declarationsOf, declaredBody, statementStart } from './declarations.js'
import { plpgsqlParser, type PlpgsqlParser } from './parser.js'

/** The part of a database connection this uses. */
interface Connection {
  query<T>(sql: string, parameters?: unknown[]): Promise<{ rows: T[] }>
  exec(sql: string): Promise<unknown>
}

interface Routine {
  readonly schema: string
  readonly name: string
  readonly body: string
  readonly config: readonly string[] | null
  /** The names of the parameters, all or none, and their types. */
  readonly argumentNames: readonly string[] | null
  readonly argumentTypes: readonly string[]
}

// The function with the oid $1, and each whose name stands in the body $2 or in one of these.
const ROUTINES = `
  WITH RECURSIVE routine AS (
    SELECT p.oid, p.proname AS name, p.prosrc AS body
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    WHERE l.lanname = 'plpgsql'
  ), reached AS (
    SELECT oid, body FROM routine WHERE oid = $1 OR strpos(lower($2), lower(name)) > 0
    UNION
    SELECT other.oid, other.body
    FROM reached JOIN routine other ON strpos(lower(reached.body), lower(other.name)) > 0
  )
  SELECT p.oid, n.nspname AS schema, p.proname AS name, p.prosrc AS body, p.proconfig AS config,
         p.proargnames AS "argumentNames",
         ARRAY(SELECT CASE WHEN t.typtype = 'p' THEN 'record' ELSE format_type(t.oid, NULL) END
               FROM unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]))
                    WITH ORDINALITY AS a(oid, position)
               JOIN pg_type t ON t.oid = a.oid
               ORDER BY a.position) AS "argumentTypes"
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE p.oid IN (SELECT oid FROM reached)
  ORDER BY p.oid`

/**
 * Runs the check of a PL/pgSQL body with the temporary tables, views and sequences in place that
 * the body creates, and those that the functions it calls create, which are there when they
 * return. They are gone after it. The function is the one with the oid, null for a body of none.
 */
export async function withTemporaryRelations<T>(
  pg: Connection,
  target: { readonly oid: number | null; readonly body: string },
  check: () => Promise<T>,
): Promise<T> {
  const { rows } = await pg.query<Routine & { oid: number }>(ROUTINES, [
    target.oid ?? 0,
    target.body,
  ])
  const mentions = /\btemp(orary)?\b/iu
  if (!mentions.test(target.body) && !rows.some((row) => mentions.test(row.body))) return check()

  const parser = await plpgsqlParser()
  const own = rows.find((row) => row.oid === target.oid) ?? {
    schema: '',
    name: '',
    body: target.body,
    config: null,
    argumentNames: null,
    argumentTypes: [],
  }
  const statements = creations(parser, own, rows)
  if (statements.length === 0) return check()

  const nested = await opensSavepoint(pg)
  try {
    for (const { statement, path } of statements) await attempt(pg, statement, path)
    return await check()
  } finally {
    await pg.exec(
      nested
        ? 'ROLLBACK TO SAVEPOINT pgsid_temporary; RELEASE SAVEPOINT pgsid_temporary'
        : 'ROLLBACK',
    )
  }
}

// A transaction of its own where none is open.
async function opensSavepoint(pg: Connection): Promise<boolean> {
  try {
    await pg.exec('SAVEPOINT pgsid_temporary')
    return true
  } catch (error) {
    if ((error as { code?: string }).code !== NO_ACTIVE_TRANSACTION) throw error
    await pg.exec('BEGIN')
    return false
  }
}
const NO_ACTIVE_TRANSACTION = '25P01'

// A relation that cannot be made here, such as one made twice, is left for the check to miss.
async function attempt(pg: Connection, statement: string, path: string | null): Promise<void> {
  await pg.exec('SAVEPOINT pgsid_relation')
  try {
    if (path === null) await pg.exec(statement)
    else {
      const { rows } = await pg.query<{ path: string }>(
        `SELECT current_setting('search_path') AS path, set_config('search_path', $1, true)`,
        [path],
      )
      await pg.exec(statement)
      await pg.query(`SELECT set_config('search_path', $1, true)`, [rows[0]!.path])
    }
    await pg.exec('RELEASE SAVEPOINT pgsid_relation')
  } catch {
    await pg.exec('ROLLBACK TO SAVEPOINT pgsid_relation; RELEASE SAVEPOINT pgsid_relation')
  }
}

const unquoted = (text: string): string =>
  text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text.toLowerCase()

/** The statements that create a body's relations, after those of the functions it calls. */
function creations(
  parser: PlpgsqlParser,
  routine: Routine,
  routines: readonly Routine[],
  seen: Set<Routine> = new Set(),
): readonly { statement: string; path: string | null }[] {
  if (seen.has(routine)) return []
  seen.add(routine)
  const tokens = parser.scan(routine.body)
  if (!tokens) return []
  const called = routines.filter((other) =>
    tokens.some(
      (token, index) =>
        tokens[index + 1]?.text === '(' &&
        unquoted(token.text) === other.name &&
        (tokens[index - 1]?.text !== '.' ||
          unquoted(tokens[index - 2]?.text ?? '') === other.schema),
    ),
  )
  const setting = routine.config?.find((item) => /^search_path=/iu.test(item))
  const path = setting === undefined ? null : setting.slice(setting.indexOf('=') + 1)
  return [
    ...called.flatMap((other) => creations(parser, other, routines, seen)),
    ...ownCreations(parser, routine, tokens).map((statement) => ({ statement, path })),
  ]
}

function ownCreations(
  parser: PlpgsqlParser,
  routine: Routine,
  tokens: readonly ScanToken[],
): readonly string[] {
  const statements: string[] = []
  const created = new Set<string>()
  const read = (source: string, from: readonly ScanToken[]) => {
    const bytes = Buffer.from(source)
    const word = (at: number) => from[at]?.text.toLowerCase() ?? ''
    for (let at = 0; at < from.length; at++) {
      if (!statementStart(from, at)) continue
      let end = at
      while (end < from.length && word(end) !== ';') end++
      const statement = bytes.subarray(from[at]!.start, from[end - 1]?.end ?? 0).toString('utf8')
      if (word(at) === 'execute' && end === at + 2) {
        const text = plainString(from[at + 1]!.text)
        const inner = text === null ? null : parser.scan(text)
        if (text !== null && inner) read(text, inner)
      } else if (word(at) === 'create') {
        const relation = temporaryRelation(word, at)
        if (!relation) continue
        created.add(unquoted(from[relation.name]?.text ?? ''))
        statements.push(relation.query ? declaredIn(parser, routine, statement) : statement)
      } else if (word(at) === 'alter' && word(at + 1) === 'table') {
        // A column added to it later is one of it to the check.
        if (from.slice(at, end).some((token) => created.has(unquoted(token.text))))
          statements.push(statement)
      }
    }

    function temporaryRelation(word: (at: number) => string, at: number) {
      let next = at + 1
      if (word(next) === 'or' && word(next + 1) === 'replace') next += 2
      if (word(next) === 'global' || word(next) === 'local') next++
      if (word(next) !== 'temp' && word(next) !== 'temporary') return null
      if (word(++next) === 'recursive') next++
      const kind = word(next++)
      if (!['table', 'view', 'sequence'].includes(kind)) return null
      if (word(next) === 'if') next += 3
      if (word(next) === 'pg_temp' && word(next + 1) === '.') next += 2
      let query = false
      let depth = 0
      if (kind === 'table')
        for (let i = next; i < from.length && word(i) !== ';'; i++) {
          if (word(i) === '(') depth++
          if (word(i) === ')') depth--
          if (depth === 0 && word(i) === 'as') query = true
        }
      return { name: next, query }
    }
  }
  read(routine.body, tokens)
  return statements
}

const plainString = (text: string): string | null => {
  if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'")
  const tag = /^\$[^$]*\$/u.exec(text)?.[0]
  return tag ? text.slice(tag.length, -tag.length) : null
}

/**
 * CREATE TABLE AS in a block that declares the body's variables, which its query may read, none of
 * them with a value. The query is planned and not run.
 */
function declaredIn(parser: PlpgsqlParser, routine: Routine, statement: string): string {
  const query = /\bwith\s+(no\s+)?data\s*$/iu.test(statement)
    ? statement.replace(/\bwith\s+(no\s+)?data\s*$/iu, 'WITH NO DATA')
    : `${statement} WITH NO DATA`
  const variables = new Map<string, string>()
  routine.argumentTypes.forEach((type, index) => {
    const name = routine.argumentNames?.[index]
    if (name) variables.set(name, `"${name.replaceAll('"', '""')}" ${type};`)
  })
  const tokens = parser.scan(routine.body)
  const body = tokens && declaredBody(routine.body, tokens, () => false)
  for (const each of body ? declarationsOf(body) : [])
    if (each.kind === 'variable') variables.set(unquoted(each.name), `${each.name} ${each.type};`)
  const directive = body?.conflict ? `#variable_conflict ${body.conflict}\n` : ''
  const block = `${directive}DECLARE ${[...variables.values()].join(' ')} BEGIN ${query}; END`
  let tag = 'pgsid'
  while (block.includes(`$${tag}$`)) tag += '_'
  return `DO $${tag}$${block}$${tag}$`
}
