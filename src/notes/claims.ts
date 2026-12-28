import type { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../ast.js'
import { admittedDimensions } from '../catalog/array-dimensions.js'
import { checkedDimensions } from '../catalog/snapshot.js'
import { catalogIdentifierSql } from '../postgres/catalog-identities.js'
import { DatabaseError } from '../errors.js'
import { quoteIdentifier, quoteLiteral } from '../extensions/stub-file.js'
import { scanSql } from '../sql-scanner.js'
import type { Note } from './read-notes.js'

/** Why a note's text cannot be held of its object, with the bytes of the text that are at fault. */
export class ClaimError extends Error {
  constructor(
    message: string,
    readonly at: { readonly start: number; readonly end: number } | null = null,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ClaimError'
  }
}

interface ResultColumn {
  /** The column's number in its relation or type, or its place among the function's arguments. */
  readonly position: number
  readonly name: string
  readonly type: string
}

/** What a condition on a function's or view's rows may name. */
export interface ResultShape {
  readonly label: string
  readonly key: string
  readonly columns: readonly ResultColumn[]
  /** Whether the result is one value, which is VALUE. */
  readonly single: boolean
  /** Every argument, by its place. */
  readonly arguments: readonly { readonly name: string; readonly type: string }[]
  /** Why a condition cannot be held of the result, or null. */
  readonly refused: string | null
}

const VALUE = 'value'
const COLUMNS = 'pg_temp.pgsid_columns'
const TABLE = 'pg_temp.pgsid_note'
const ANY_TYPE = 'pg_temp.pgsid_any'

const RELATION_COLUMNS = `
  SELECT a.attnum::int AS position, a.attname::text AS name,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS type
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`

export async function resultShape(
  pg: PGlite,
  kind: 'function' | 'view',
  oid: number,
): Promise<ResultShape> {
  if (kind === 'view') {
    const { rows: columns } = await pg.query<ResultColumn>(RELATION_COLUMNS, [oid])
    const { rows } = await pg.query<{ key: string; kind: string }>(
      `SELECT n.nspname || '.' || c.relname AS key, c.relkind::text AS kind FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = $1`,
      [oid],
    )
    const { key, kind } = rows[0]!
    const label = `${kind === 'm' ? 'materialized view' : 'view'} ${key}`
    return { label, key, columns, single: false, arguments: [], refused: null }
  }
  const { rows } = await pg.query<{
    key: string
    name: string
    result: string
    pseudo: boolean
    relation: number
    names: string[] | null
    modes: string[] | null
    types: string[]
  }>(
    `SELECT n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS key,
            ${catalogIdentifierSql('p.proname')} AS name,
            pg_catalog.format_type(t.oid, NULL) AS result, t.typtype = 'p' AS pseudo,
            coalesce(nullif(t.typrelid, 0), base.typrelid, 0)::int AS relation,
            p.proargnames AS names, p.proargmodes::text[] AS modes,
            ARRAY(SELECT CASE
                WHEN a.typtype <> 'p' OR a.typname = 'record' THEN pg_catalog.format_type(a.oid, NULL)
                WHEN a.typname ~ 'array' THEN '${ANY_TYPE}[]' ELSE '${ANY_TYPE}' END
              FROM pg_catalog.unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) WITH ORDINALITY AS u(oid, place)
              JOIN pg_catalog.pg_type a ON a.oid = u.oid ORDER BY u.place) AS types
     FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_catalog.pg_type t ON t.oid = p.prorettype
     LEFT JOIN pg_catalog.pg_type base ON base.oid = t.typbasetype
     WHERE p.oid = $1`,
    [oid],
  )
  const row = rows[0]!
  const args = row.types.map((type, index) => ({
    name: row.names?.[index] ?? '',
    type,
    mode: row.modes?.[index] ?? 'i',
  }))
  const out = args.flatMap((arg, index) =>
    'obt'.includes(arg.mode)
      ? [{ position: index + 1, name: arg.name || `column${index + 1}`, type: arg.type }]
      : [],
  )
  const base = { label: `function ${row.key}`, key: row.key, arguments: args }
  if (out.length) return { ...base, columns: out, single: false, refused: null }
  if (row.relation) {
    const { rows: columns } = await pg.query<ResultColumn>(RELATION_COLUMNS, [row.relation])
    return { ...base, columns, single: false, refused: null }
  }
  if (row.pseudo && !/^any/u.test(row.result))
    return {
      ...base,
      columns: [],
      single: false,
      refused: `the function returns ${row.result}, and no condition can be written over that`,
    }
  const type = !row.pseudo ? row.result : row.result.includes('array') ? `${ANY_TYPE}[]` : ANY_TYPE
  return { ...base, columns: [{ position: 0, name: VALUE, type }], single: true, refused: null }
}

/** Bytes of a text that was rewritten, with where they were. */
interface Piece {
  readonly written: string
  readonly start: number
  readonly end: number
}

const joined = (pieces: readonly Piece[]) => pieces.map((piece) => piece.written).join('')

// The bytes of the original text that a character of the rewritten one, and what is after it to the
// end of its token, come of.
async function placed(pieces: readonly Piece[], character: number) {
  const text = joined(pieces)
  const from = Buffer.byteLength(Array.from(text).slice(0, character).join(''))
  const scan = await scanSql(text)
  const token = 'error' in scan ? undefined : scan.tokens.find((item) => item.end > from)
  const at = (offset: number): number => {
    let before = 0
    for (const piece of pieces) {
      const length = Buffer.byteLength(piece.written)
      if (offset <= before + length)
        return piece.end - piece.start === length ? piece.start + offset - before : piece.start
      before += length
    }
    return pieces.at(-1)?.end ?? 0
  }
  const start = at(from)
  return { start, end: Math.max(start, at(token?.end ?? from)) }
}

const savepoint = async <T>(pg: PGlite, run: () => Promise<T>): Promise<T> => {
  await pg.query('SAVEPOINT pgsid_note')
  try {
    return await run()
  } finally {
    await pg.query('ROLLBACK TO SAVEPOINT pgsid_note')
    await pg.query('RELEASE SAVEPOINT pgsid_note')
  }
}

interface ShadowColumn {
  /** The name while the condition is read, and the one it is written with. */
  readonly then: string
  readonly now: string
  readonly type: string
}

/**
 * The condition as the server writes a CHECK constraint of a table of these columns, or its refusal.
 * The columns are renamed once it is read, by which the server writes it with their names of today.
 */
async function checked(
  pg: PGlite,
  columns: readonly ShadowColumn[],
  pieces: readonly Piece[],
  searchPath: string,
): Promise<{ condition: string; reads: readonly string[] }> {
  // The server tells where in a condition an error is for the table's definition alone.
  const opening = `CREATE TABLE ${TABLE} (LIKE ${COLUMNS}, CONSTRAINT pgsid_note CHECK (\n`
  const statement = `${opening}${joined(pieces)}\n))`
  const refuse = async (message: string, position: number | undefined, code?: string) => {
    const character = position === undefined ? undefined : position - opening.length
    throw new ClaimError(
      message,
      character === undefined || character < 0 ? null : await placed(pieces, character),
      code,
    )
  }
  let parsed
  try {
    parsed = await parseSql(statement)
  } catch (error) {
    const { message, sqlDetails } = error as Error & { sqlDetails?: { cursorPosition: number } }
    if ((sqlDetails?.cursorPosition ?? 0) >= opening.length + Array.from(joined(pieces)).length)
      throw new ClaimError('the condition is not complete')
    return refuse(message, sqlDetails?.cursorPosition)
  }
  const stmt = parsed.stmts?.length === 1 ? parsed.stmts[0]!.stmt! : null
  if (!stmt || !('CreateStmt' in stmt) || stmt.CreateStmt.tableElts?.length !== 2)
    throw new ClaimError('it is not one condition')

  return savepoint(pg, async () => {
    if (columns.some((column) => column.type.startsWith(ANY_TYPE)))
      await pg.exec(`CREATE TYPE ${ANY_TYPE} AS ENUM ()`)
    await pg.exec(
      `CREATE TABLE ${COLUMNS} (${columns
        .map((column) => `${quoteIdentifier(column.then)} ${column.type}`)
        .join(', ')})`,
    )
    await pg.query(`SELECT pg_catalog.set_config('search_path', $1, true)`, [searchPath])
    try {
      await pg.exec(statement)
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error
      const known =
        error.code === '42703'
          ? `; it may name ${columns.map((column) => column.then).join(', ')}`
          : ''
      return refuse(
        `${error.message.replace(/ of relation "pgsid_note"/u, '')}${known}`,
        error.position === undefined ? undefined : Number(error.position) - 1,
        error.code,
      )
    }
    const renamed = columns
      .map((column, index) => ({ ...column, index }))
      .filter((column) => column.then !== column.now)
    for (const to of [(column: { index: number }) => `pgsid renamed ${column.index}`, null])
      for (const column of renamed)
        await pg.exec(
          to
            ? `ALTER TABLE ${TABLE} RENAME COLUMN ${quoteIdentifier(column.then)} TO ${quoteIdentifier(to(column))}`
            : `ALTER TABLE ${TABLE} RENAME COLUMN ${quoteIdentifier(`pgsid renamed ${column.index}`)} TO ${quoteIdentifier(column.now)}`,
        )
    await pg.query(`SELECT pg_catalog.set_config('search_path', '', true)`)
    const { rows } = await pg.query<{ condition: string; reads: string[] }>(
      `SELECT pg_catalog.pg_get_expr(c.conbin, c.conrelid) AS condition,
              ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
                    WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) ORDER BY a.attnum) AS reads
       FROM pg_catalog.pg_constraint c
       WHERE c.conname = 'pgsid_note' AND c.conrelid = ${quoteLiteral(TABLE)}::pg_catalog.regclass`,
    )
    return rows[0]!
  })
}

// An argument has its name, or `$n` where that is none or a column's.
const argumentNames = (shape: ResultShape, columns: readonly string[]): readonly string[] =>
  shape.arguments.map(({ name }, index) =>
    name &&
    !columns.includes(name) &&
    shape.arguments.findIndex((item) => item.name === name) === index
      ? name
      : `$${index + 1}`,
  )

/** The conditions a note gives of a function's or view's rows, as the server writes them. */
export async function claimOf(
  pg: PGlite,
  shape: ResultShape,
  note: Note,
  names: ReadonlyMap<number, string>,
  searchPath: string,
): Promise<readonly string[]> {
  if (shape.refused !== null) throw new ClaimError(shape.refused)
  const taken = new Set(names.values())
  const columns = shape.columns
    .map((column) => ({ ...column, then: names.get(column.position) ?? column.name }))
    .filter((column) => names.has(column.position) || !taken.has(column.name))
  const then = argumentNames(
    shape,
    columns.map((column) => column.then),
  )
  const now = argumentNames(
    shape,
    columns.map((column) => column.name),
  )
  const shadow: ShadowColumn[] = [
    ...columns.map(({ then, name, type }) => ({ then, now: name, type })),
    ...shape.arguments.map(({ type }, index) => ({ then: then[index]!, now: now[index]!, type })),
  ].filter((column) => !['record', 'void'].includes(column.type))

  const conditions =
    note.word === 'notnull' ? await notNullOf(note, columns) : [await conditionOf(note, then)]
  const said: string[] = []
  for (const pieces of conditions) {
    const { condition, reads } = await checked(pg, shadow, pieces, searchPath)
    if (!reads.some((name) => shape.columns.some((column) => column.name === name)))
      throw new ClaimError(
        shape.single
          ? 'it says nothing of the result, which is VALUE'
          : 'it names no column of the result',
      )
    said.push(await written(condition, shape.single))
  }
  return said
}

async function conditionOf(note: Note, names: readonly string[]): Promise<readonly Piece[]> {
  if (note.text.trim() === '') throw new ClaimError('it gives no condition')
  const scan = await scanSql(note.text)
  if ('error' in scan) throw new ClaimError(scan.error.message, scan.error)
  const bytes = Buffer.from(note.text)
  const pieces: Piece[] = []
  let at = 0
  const plain = (end: number) => {
    if (end > at) pieces.push({ written: bytes.subarray(at, end).toString('utf8'), start: at, end })
    at = end
  }
  for (const token of scan.tokens) {
    if (token.tokenName !== 'PARAM') continue
    const name = names[Number(token.text.slice(1)) - 1]
    if (name === undefined) throw new ClaimError(`there is no argument ${token.text}`, token)
    plain(token.start)
    pieces.push({ written: quoteIdentifier(name), start: token.start, end: token.end })
    at = token.end
  }
  plain(bytes.length)
  return pieces
}

/** `a IS DISTINCT FROM NULL` is of the value itself; `IS NOT NULL` of a row is of its fields. */
async function notNullOf(
  note: Note,
  columns: readonly { readonly then: string }[],
): Promise<readonly (readonly Piece[])[]> {
  const isNotNull = (name: string, start: number, end: number): readonly Piece[] => [
    { written: `${quoteIdentifier(name)} IS DISTINCT FROM NULL`, start, end },
  ]
  if (note.text.trim() === '')
    return columns.map((column) => isNotNull(column.then, 0, Buffer.byteLength(note.text)))
  const scan = await scanSql(note.text)
  if ('error' in scan) throw new ClaimError(scan.error.message, scan.error)
  return scan.tokens.flatMap((token, index) => {
    if (index % 2 === 1) {
      if (token.text === ',') return []
      throw new ClaimError(
        'it takes the names of columns with commas between them; a comment of another matter stands above the note, or after an empty line of the comment',
        token,
      )
    }
    const name = token.text.startsWith('"')
      ? token.text.slice(1, -1).replaceAll('""', '"')
      : token.text.toLowerCase()
    if (!columns.some((column) => column.then === name))
      throw new ClaimError(
        `there is no column ${token.text} in the result, which has ${columns.map((column) => column.then).join(', ')}`,
        token,
      )
    return [isNotNull(name, token.start, token.end)]
  })
}

// VALUE and `$n` as they are written in a condition, where the server names columns.
async function written(condition: string, single: boolean): Promise<string> {
  const scan = await scanSql(condition)
  if ('error' in scan) return condition
  const bytes = Buffer.from(condition)
  let text = ''
  let at = 0
  for (const token of scan.tokens) {
    const instead = /^"\$\d+"$/u.test(token.text)
      ? token.text.slice(1, -1)
      : single && token.text === VALUE
        ? 'VALUE'
        : null
    if (instead === null) continue
    text += bytes.subarray(at, token.start).toString('utf8') + instead
    at = token.end
  }
  return text + bytes.subarray(at).toString('utf8')
}

export interface ColumnShape {
  readonly relation: number
  readonly label: string
  readonly name: string
  readonly type: string
  readonly array: boolean
  /** The domain over an array that the type is, or null. */
  readonly domain: { readonly oid: number; readonly name: string } | null
  readonly json: boolean
}

export async function columnShape(
  pg: PGlite,
  relation: number,
  position: number,
): Promise<ColumnShape> {
  const { rows } = await pg.query<ColumnShape>(
    `SELECT n.nspname || '.' || c.relname || '.' || a.attname AS label, a.attname::text AS name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
            t.typcategory = 'A' AND t.typtype = 'b' AS array,
            CASE WHEN t.typcategory = 'A' AND t.typtype = 'd' THEN pg_catalog.json_build_object(
              'oid', t.oid::int, 'name', pg_catalog.format_type(t.oid, NULL)) END AS domain,
            EXISTS (
              WITH RECURSIVE beneath AS (
                SELECT t.oid, t.typbasetype
                UNION ALL
                SELECT b.oid, b.typbasetype FROM beneath d JOIN pg_catalog.pg_type b ON b.oid = d.typbasetype
              ) SELECT FROM beneath WHERE oid IN ('pg_catalog.json'::pg_catalog.regtype, 'pg_catalog.jsonb'::pg_catalog.regtype)
            ) AS json
     FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE a.attrelid = $1 AND a.attnum = $2`,
    [relation, position],
  )
  return { ...rows[0]!, relation }
}

interface ArrayCondition {
  /** The name the array had where the note was written, and the one it has. */
  readonly written: string
  readonly name: string
  readonly type: string
  /** What the server holds the note's object to, for a refusal of any other condition. */
  readonly own: string
}

/** The numbers of dimensions a note allows an array. */
async function arrayDimensions(
  pg: PGlite,
  { written, name, type, own }: ArrayCondition,
  note: Note,
  searchPath: string,
): Promise<readonly number[]> {
  const pieces = await conditionOf(note, [])
  const { condition } = await checked(pg, [{ then: written, now: name, type }], pieces, searchPath)
  const parsed = await parseSql(`SELECT ${condition}`)
  const select = parsed.stmts![0]!.stmt!
  const target = 'SelectStmt' in select ? select.SelectStmt.targetList?.[0] : undefined
  const node = target && 'ResTarget' in target ? target.ResTarget.val : undefined
  const dimensions = node ? admittedDimensions(node, name) : null
  if (!dimensions)
    throw new ClaimError(
      `it tells no number of dimensions: here it compares array_ndims(${name === VALUE ? 'VALUE' : name}) with one or several, and ${own}`,
    )
  return dimensions
}

/** The numbers of dimensions a note allows the arrays of a column. */
export async function columnDimensions(
  pg: PGlite,
  column: ColumnShape & { readonly written: string },
  note: Note,
  searchPath: string,
  domains: ReadonlyMap<number, readonly number[]>,
): Promise<readonly number[]> {
  const own = 'a condition on a column is a CHECK constraint of its table'
  const { domain } = column
  if (!column.array && !domain)
    throw new ClaimError(
      `the note tells how many dimensions an array has, and the column is of type ${column.type}: ${own}`,
    )
  const dimensions = await arrayDimensions(pg, { ...column, own }, note, searchPath)
  if (domain) {
    const all = await heldDimensions(pg, domain.oid, domains)
    if (all?.join() !== dimensions.join())
      throw new ClaimError(
        `the column has the type of domain ${domain.name}, ${all ? `whose arrays have ${all.join(' or ')} dimensions` : 'of whose arrays nothing is said'}: how many they have is said above CREATE DOMAIN`,
      )
    return dimensions
  }
  const { rows: checks } = await pg.query<{ name: string; definition: string }>(
    `SELECT conname::text AS name, pg_catalog.pg_get_constraintdef(oid) AS definition FROM pg_catalog.pg_constraint
     WHERE conrelid = $1 AND contype = 'c' AND convalidated`,
    [column.relation],
  )
  for (const { name, definition } of checks) {
    const held = await checkedDimensions(column.name, [definition])
    if (held && !held.some((count) => dimensions.includes(count)))
      throw new ClaimError(`the CHECK constraint ${name} of the table refuses such arrays`)
  }
  return dimensions
}

/** A domain and those beneath it, the outermost first, with the type beneath them all. */
const domainShape = async (pg: PGlite, oid: number) => {
  const { rows } = await pg.query<{ oid: number; type: string; array: boolean; checks: string[] }>(
    `WITH RECURSIVE chain(oid, depth) AS (
       SELECT $1::oid, 0
       UNION ALL
       SELECT t.typbasetype, depth + 1 FROM chain JOIN pg_catalog.pg_type t ON t.oid = chain.oid
       WHERE t.typtype = 'd')
     SELECT t.oid::int AS oid, pg_catalog.format_type(t.typbasetype, t.typtypmod) AS type,
            b.typcategory = 'A' AND b.typtype = 'b' AS array,
            ARRAY(SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                  WHERE c.contypid = t.oid AND c.contype = 'c' AND c.convalidated ORDER BY c.conname) AS checks
     FROM chain JOIN pg_catalog.pg_type t ON t.oid = chain.oid
     JOIN pg_catalog.pg_type b ON b.oid = t.typbasetype
     WHERE t.typtype = 'd' ORDER BY chain.depth`,
    [oid],
  )
  const { type, array } = rows.at(-1)!
  return { type, array, domains: rows }
}

// The numbers of dimensions that the CHECKs of a domain, those beneath it and their notes leave.
async function heldDimensions(
  pg: PGlite,
  oid: number,
  noted: ReadonlyMap<number, readonly number[]>,
): Promise<readonly number[] | null> {
  let left: readonly number[] | null = null
  for (const domain of (await domainShape(pg, oid)).domains)
    for (const own of [await checkedDimensions(VALUE, domain.checks), noted.get(domain.oid)])
      if (own) left = left ? left.filter((count) => own.includes(count)) : own
  return left
}

/** The numbers of dimensions a note allows the arrays of a domain. */
export async function domainDimensions(
  pg: PGlite,
  oid: number,
  note: Note,
  searchPath: string,
  domains: ReadonlyMap<number, readonly number[]>,
): Promise<readonly number[]> {
  const own = 'a condition on the values of a domain is a CHECK constraint of it'
  const { type, array } = await domainShape(pg, oid)
  if (!array)
    throw new ClaimError(
      `the note tells how many dimensions an array has, and the domain is over ${type}: ${own}`,
    )
  const value = { written: VALUE, name: VALUE, type, own }
  const dimensions = await arrayDimensions(pg, value, note, searchPath)
  const held = await heldDimensions(pg, oid, domains)
  if (held && !held.some((count) => dimensions.includes(count)))
    throw new ClaimError('its CHECK constraints, or a domain beneath it, refuse such arrays')
  return dimensions
}
