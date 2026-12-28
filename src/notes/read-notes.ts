import type { Node } from 'libpg-query'
import type { ScanToken } from 'libpg-query-scanner'
import { scanSql } from '../sql-scanner.js'
import {
  excludes,
  isNoteWord,
  misspelledNote,
  noteKind,
  placeOf,
  type NotedStatement,
  type NoteWord,
} from './kinds.js'

/** Bytes of a file. */
export interface FileRange {
  readonly start: number
  readonly end: number
}

/** A statement of a file, where it stands in it. */
export interface FileStatement extends FileRange {
  readonly stmt: Node
}

export interface Note {
  readonly word: NoteWord
  /** What follows the word, line breaks kept. */
  readonly text: string
  readonly range: FileRange
  /** Where the bytes of `text` stand in the file. */
  readonly place: (start: number, end: number) => FileRange
}

/** The notes of one statement: those above it, and those beside the columns it defines or changes. */
export interface StatementNotes {
  readonly above: readonly Note[]
  readonly beside: readonly { readonly column: string; readonly note: Note }[]
}

export interface NoteFault extends FileRange {
  readonly message: string
  readonly severity: 'error' | 'warning'
}

export interface NotesOfFile {
  /** By the statement's index. */
  readonly statements: ReadonlyMap<number, StatementNotes>
  readonly faults: readonly NoteFault[]
}

interface CommentLine extends FileRange {
  readonly text: string
  readonly row: number
  /** Whether nothing but comments stands before it in its row. */
  readonly alone: boolean
}

const COMMENTS = new Set(['SQL_COMMENT', 'C_COMMENT'])

/** What the statement below a note creates or runs. */
export function notedStatement(stmt: Node): NotedStatement {
  if ('CreateFunctionStmt' in stmt) {
    const { is_procedure, returnType } = stmt.CreateFunctionStmt
    if (is_procedure) return 'procedure'
    const names = returnType?.names?.map((name) => ('String' in name ? name.String.sval : '')) ?? []
    return /^(event_)?trigger$/u.test(names.at(-1) ?? '') ? 'trigger function' : 'function'
  }
  if ('DefineStmt' in stmt)
    return stmt.DefineStmt.kind === 'OBJECT_AGGREGATE' ? 'aggregate' : 'other'
  if ('ViewStmt' in stmt) return 'view'
  if ('CreateTableAsStmt' in stmt)
    return stmt.CreateTableAsStmt.objtype === 'OBJECT_MATVIEW' ? 'materialized view' : 'table'
  if ('CreateStmt' in stmt || 'CreateForeignTableStmt' in stmt) return 'table'
  if ('CreateDomainStmt' in stmt) return 'domain'
  return 'DoStmt' in stmt ? 'DO block' : 'other'
}

/**
 * Reads the notes of a file. A note is a line of a comment that begins with `@` and the word of a
 * note, and the lines of the comment after it, to an empty one or the next note.
 */
export async function readNotes(
  source: Buffer,
  statements: readonly FileStatement[],
): Promise<NotesOfFile> {
  const above = new Map<number, Note[]>()
  const beside = new Map<number, { column: string; note: Note }[]>()
  const faults: NoteFault[] = []
  const found = { statements: new Map<number, StatementNotes>(), faults }
  if (!source.includes('@')) return found
  const scan = await scanSql(source.toString('utf8'))
  if ('error' in scan) return found

  const rows = rowsOf(source)
  const tokens = scan.tokens.filter((token) => !COMMENTS.has(token.tokenName))
  const comments = scan.tokens.filter((token) => COMMENTS.has(token.tokenName))
  const lines = comments.flatMap((comment) => commentLines(comment, tokens, rows))
  const fault = (range: FileRange, message: string, severity: NoteFault['severity'] = 'error') =>
    faults.push({ start: range.start, end: range.end, message, severity })

  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!
    const word = /^@([A-Za-z_]\w*)(?=\s|$)/u.exec(line.text)?.[1]
    if (word === undefined) continue
    if (!isNoteWord(word)) {
      const meant = misspelledNote(word)
      if (meant)
        fault(
          { start: line.start, end: line.start + word.length + 1 },
          `@${word} is no note, and is read as a comment: the note is @${meant}`,
          'warning',
        )
      continue
    }
    const own = [line]
    if (line.alone)
      for (
        let next = lines[at + 1];
        next && continues(own.at(-1)!, next);
        next = lines[at + own.length]
      )
        own.push(next)
    const note = noteOf(word, own)
    if (!line.alone) {
      const column = columnBeside(line, tokens, statements, rows)
      if ('refused' in column) fault(note.range, `@${word} ${column.refused}`)
      else if (!noteKind(word).beside) fault(note.range, wrongPlace(word, 'beside a column'))
      else
        beside.set(column.statement, [
          ...(beside.get(column.statement) ?? []),
          { column: column.name, note },
        ])
      continue
    }
    // The comment goes on below the note, as with the next note, and what it stands above is below it.
    let last = own.at(-1)!
    for (const next of lines.slice(at + own.length))
      if (next.alone && next.row === last.row + 1) last = next
    const token = tokens.find((item) => item.start >= last.end)
    const index = token ? statements.findIndex((item) => within(token, item)) : -1
    const first =
      token &&
      index >= 0 &&
      !tokens.some((item) => within(item, statements[index]!) && item.start < token.start)
    if (!token || rows.of(token.start) !== last.row + 1 || index < 0)
      fault(note.range, `@${word} belongs to nothing: it stands ${placeOf(word)}`)
    else if (!first) fault(note.range, wrongPlace(word, 'on a line of its own within a statement'))
    else {
      const statement = notedStatement(statements[index]!.stmt)
      if (noteKind(word).above.includes(statement))
        above.set(index, [...(above.get(index) ?? []), note])
      else fault(note.range, wrongPlace(word, 'above this statement', statement))
    }
  }

  const several = (notes: readonly Note[]) => {
    for (const [index, note] of notes.entries()) {
      const other = notes.slice(0, index).find((item) => excludes(item.word, note.word))
      if (!other) continue
      const of = noteKind(note.word).beside ? 'column' : 'statement'
      fault(
        note.range,
        other.word === note.word
          ? `A second @${note.word} of one ${of}`
          : `@${note.word} and @${other.word} of one ${of}: one of them holds`,
      )
    }
  }
  for (const index of new Set([...above.keys(), ...beside.keys()])) {
    const columns = beside.get(index) ?? []
    several(above.get(index) ?? [])
    for (const name of new Set(columns.map((item) => item.column)))
      several(columns.filter((item) => item.column === name).map((item) => item.note))
    found.statements.set(index, { above: above.get(index) ?? [], beside: columns })
  }
  return found
}

const within = (token: FileRange, range: FileRange) =>
  token.start >= range.start && token.start < range.end

const wrongPlace = (word: NoteWord, where: string, statement?: NotedStatement): string => {
  const own =
    word === 'check' && statement === 'table'
      ? '; a condition on the rows of a table is a CHECK constraint of it'
      : word === 'notnull' && (statement === 'table' || where === 'beside a column')
        ? '; a column of a table is declared NOT NULL'
        : ''
  return `@${word} does not stand ${where}: it stands ${placeOf(word)}${own}`
}

// A line that a migration tool reads, which stands between the lines of a comment.
const ofTool = (text: string) => /^(\+|migrate:|migrate-)/u.test(text)

const continues = (line: CommentLine, next: CommentLine): boolean =>
  next.alone &&
  next.row === line.row + 1 &&
  next.text !== '' &&
  !next.text.startsWith('@') &&
  !ofTool(next.text)

function noteOf(word: NoteWord, lines: readonly CommentLine[]): Note {
  const skipped = /^@\w+\s*/u.exec(lines[0]!.text)![0].length
  const parts = lines.map((line, index) => {
    const text = index === 0 ? line.text.slice(skipped) : line.text
    const start = line.end - Buffer.byteLength(text)
    return { text, start }
  })
  const text = parts.map((part) => part.text).join('\n')
  // Each byte of the text, a line break as the end of its line.
  const at = (offset: number): number => {
    let before = 0
    for (const part of parts) {
      const length = Buffer.byteLength(part.text)
      if (offset <= before + length) return part.start + offset - before
      before += length + 1
    }
    return lines.at(-1)!.end
  }
  return {
    word,
    text,
    range: { start: lines[0]!.start, end: lines.at(-1)!.end },
    place: (start, end) => ({ start: at(start), end: at(end) }),
  }
}

/** The rows of a text, by the bytes they begin at. */
const rowsOf = (source: Buffer) => {
  const starts = [0]
  for (let at = source.indexOf(0x0a); at >= 0; at = source.indexOf(0x0a, at + 1))
    starts.push(at + 1)
  return {
    of: (offset: number): number => {
      let low = 0
      let high = starts.length - 1
      while (low < high) {
        const middle = (low + high + 1) >> 1
        if (starts[middle]! <= offset) low = middle
        else high = middle - 1
      }
      return low
    },
  }
}

type Rows = ReturnType<typeof rowsOf>

function commentLines(
  comment: ScanToken,
  tokens: readonly ScanToken[],
  rows: Rows,
): readonly CommentLine[] {
  const row = rows.of(comment.start)
  const before = tokens.filter((token) => token.end <= comment.start).at(-1)
  const alone = !before || rows.of(before.end - 1) !== row
  const block = comment.tokenName === 'C_COMMENT'
  let start = comment.start
  return comment.text.split('\n').map((written, index) => {
    const opening = !block ? /^--\s*/u : index === 0 ? /^\/\*+\s*/u : /^\s*(?:\*(?!\/)\s*)?/u
    const skipped = opening.exec(written)![0]
    const rest = written.slice(skipped.length)
    const text = (block ? rest.replace(/\*+\/$/u, '') : rest).trimEnd()
    const from = start + Buffer.byteLength(skipped)
    start += Buffer.byteLength(written) + 1
    return {
      text,
      start: from,
      end: from + Buffer.byteLength(text),
      row: row + index,
      alone: alone || index > 0,
    }
  })
}

interface ColumnPart extends FileRange {
  readonly statement: number
  /** The column it defines or changes, or null for a part that is of no column. */
  readonly name: string | null
}

/** The column whose definition, or whose change, stands in the row of a comment behind it. */
function columnBeside(
  line: CommentLine,
  tokens: readonly ScanToken[],
  statements: readonly FileStatement[],
  rows: Rows,
): { statement: number; name: string } | { refused: string } {
  const row = tokens.filter(
    (token) => token.start < line.start && rows.of(token.end - 1) === line.row,
  )
  const indexes = new Set(
    row.map((token) => statements.findIndex((item) => within(token, item))).filter((at) => at >= 0),
  )
  const parts = [...indexes].flatMap((index) => columnParts(index, statements[index]!, tokens))
  const beside = parts.filter((part) =>
    row.some((token) => token.start >= part.start && token.start < part.end),
  )
  const [part] = beside
  if (beside.length === 1 && part!.name !== null)
    return { statement: part!.statement, name: part!.name }
  return {
    refused:
      beside.length > 1
        ? 'stands beside several columns: give each a line of its own'
        : 'stands beside no column: it stands at the end of the line that defines or alters one',
  }
}

// The parts of CREATE TABLE and of ALTER TABLE, which commas outside every bracket divide.
function columnParts(
  statement: number,
  { stmt, start, end }: FileStatement,
  tokens: readonly ScanToken[],
): readonly ColumnPart[] {
  const own = tokens.filter((token) => token.start >= start && token.start < end)
  const name = (node: Node | undefined): string | null =>
    node && 'ColumnDef' in node ? (node.ColumnDef.colname ?? null) : null
  let names: (string | null)[]
  let from = 0
  let within = 0
  if ('CreateStmt' in stmt || 'CreateForeignTableStmt' in stmt) {
    const table = 'CreateStmt' in stmt ? stmt.CreateStmt : stmt.CreateForeignTableStmt.base
    names = (table?.tableElts ?? []).map(name)
    from = own.findIndex((token) => token.text === '(') + 1
    within = 1
  } else if ('AlterTableStmt' in stmt) {
    const { relation } = stmt.AlterTableStmt
    from = own.findIndex((token) => token.start >= (relation?.location ?? start))
    while (own[from + 1]?.text === '.') from += 2
    from += own[from + 1]?.text === '*' ? 2 : 1
    names = (stmt.AlterTableStmt.cmds ?? []).map((node) => {
      if (!('AlterTableCmd' in node)) return null
      const { subtype, name: column, def } = node.AlterTableCmd
      if (subtype === 'AT_AddColumn') return name(def)
      return /^AT_(AlterColumn|Column|SetNotNull|DropNotNull|Set(Statistics|Storage|Compression|Options)|DropIdentity|AddIdentity|SetIdentity|SetExpression|DropExpression)/u.test(
        subtype ?? '',
      )
        ? (column ?? null)
        : null
    })
  } else return []
  const parts: FileRange[] = []
  let depth = within
  let first = own[from]
  for (const token of own.slice(from)) {
    if (token.text === '(' || token.text === '[') depth++
    else if (token.text === ')' || token.text === ']') depth--
    if (depth < within || (depth === within && token.text === ',')) {
      if (first) parts.push({ start: first.start, end: token.start })
      first = undefined
      if (depth < within) break
    } else first ??= token
  }
  if (first && within === 0) parts.push({ start: first.start, end })
  return parts.length === names.length
    ? parts.map((part, index) => ({ ...part, statement, name: names[index]! }))
    : []
}
