import type { ScanToken } from 'libpg-query-scanner'

/** What a DECLARE section says of one name, read from its tokens. */
export type Declaration =
  | {
      readonly kind: 'variable'
      /** The name as it is written. */
      readonly name: string
      readonly type: string
      readonly constant: boolean
      readonly notNull: boolean
      readonly collation: string | null
      readonly initial: string | null
    }
  | { readonly kind: 'alias' }
  | { readonly kind: 'cursor' }

export type VariableConflict = 'error' | 'use_variable' | 'use_column'

export interface DeclaredBody {
  /**
   * The body as the parser is given it. A declared type is one the parser holds a value of (a
   * scalar) or a record of, numbered by its declaration, for the parser knows no type of the
   * schema and takes each for a record. A block with declarations begins with an assertion of its
   * section's number, for the tree does not say which variables a block declares.
   */
  readonly source: string
  readonly sections: readonly (readonly Declaration[])[]
  /** The body's own directive, or null where the server's setting decides. */
  readonly conflict: VariableConflict | null
}

/** Every declaration of the sections, in the order of the text. */
export const declarationsOf = (body: DeclaredBody): readonly Declaration[] => body.sections.flat()

const SCALAR_MARK = 1_000_000
const RECORD_MARK = 'pgsid_record_'

/** The number of the declaration a type the parser reports stands for. */
export function markedDeclaration(typeName: string): number | null {
  const scalar = /^varchar\((\d+)\)$/u.exec(typeName)
  if (scalar && Number(scalar[1]) >= SCALAR_MARK) return Number(scalar[1]) - SCALAR_MARK
  return typeName.startsWith(RECORD_MARK) ? Number(typeName.slice(RECORD_MARK.length)) : null
}

export const scalarMark = (declaration: number): string => `varchar(${SCALAR_MARK + declaration})`
export const recordMark = (declaration: number): string => `${RECORD_MARK}${declaration}`

const SECTION_MARK = 2_000_000

/** The section whose block an assertion of this text begins. */
export function markedSection(assertion: string): number | null {
  const at = /^\d+$/u.test(assertion) ? Number(assertion) - SECTION_MARK : -1
  return at >= 0 ? at : null
}

// What a statement of a body follows.
const STATEMENT_PRECEDERS = new Set([';', '>>', 'begin', 'then', 'else', 'loop'])

/** Whether a statement may begin at a token, by the one before it. */
export const statementStart = (tokens: readonly ScanToken[], at: number): boolean =>
  at === 0 || STATEMENT_PRECEDERS.has(tokens[at - 1]!.text.toLowerCase())

/**
 * Reads the DECLARE sections of a body. `isRecord` tells the declared types that hold a record.
 * Null where the text does not have the form PL/pgSQL gives a section.
 */
export function declaredBody(
  source: string,
  tokens: readonly ScanToken[],
  isRecord: (type: string) => boolean,
): DeclaredBody | null {
  const bytes = Buffer.from(source)
  const slice = (from: number, to: number) => bytes.subarray(from, to).toString('utf8')
  const word = (at: number): string => tokens[at]?.text.toLowerCase() ?? ''
  const textOf = (from: number, to: number): string =>
    from < to ? slice(tokens[from]!.start, tokens[to - 1]!.end) : ''
  // The first token from `at` on, outside brackets, that `stop` takes.
  const find = (at: number, stop: (word: string) => boolean): number | null => {
    let depth = 0
    for (let i = at; i < tokens.length; i++) {
      const text = word(i)
      if (depth === 0 && stop(text)) return i
      if (text === '(' || text === '[') depth++
      if (text === ')' || text === ']') depth--
    }
    return null
  }

  const edits: { start: number; end: number; text: string }[] = []
  const sections: Declaration[][] = []
  let conflict: VariableConflict | null = null
  let at = 0
  while (word(at) === '#') {
    if (word(at + 1) === 'variable_conflict') {
      const value = word(at + 2)
      if (value !== 'error' && value !== 'use_variable' && value !== 'use_column') return null
      conflict = value
    }
    at += 3
  }
  const first = at
  let count = 0
  for (; at < tokens.length; at++) {
    if (word(at) !== 'declare' || !(at === first || statementStart(tokens, at))) continue
    const section: Declaration[] = []
    sections.push(section)
    at++
    while (word(at) !== 'begin') {
      if (at >= tokens.length) return null
      if (word(at) === 'declare') {
        at++
        continue
      }
      const end = find(at, (text) => text === ';')
      if (end === null) return null
      const next = word(at + 1)
      if (next === 'alias' && word(at + 2) === 'for') section.push({ kind: 'alias' })
      else if (
        next === 'cursor' ||
        (next === 'scroll' && word(at + 2) === 'cursor') ||
        (next === 'no' && word(at + 2) === 'scroll')
      )
        section.push({ kind: 'cursor' })
      else {
        const constant = next === 'constant'
        const typeAt = at + (constant ? 2 : 1)
        const typeEnd = find(typeAt, (text) =>
          [';', ':=', '=', 'default', 'not', 'collate'].includes(text),
        )
        if (typeEnd === null || typeEnd === typeAt) return null
        let rest = typeEnd
        let collation: string | null = null
        if (word(rest) === 'collate') {
          const collationEnd = find(rest + 1, (text) =>
            [';', ':=', '=', 'default', 'not'].includes(text),
          )
          if (collationEnd === null) return null
          collation = textOf(rest + 1, collationEnd)
          rest = collationEnd
        }
        const notNull = word(rest) === 'not'
        if (notNull) rest += 2
        const initial = rest < end ? textOf(rest + 1, end) : null
        const type = textOf(typeAt, typeEnd)
        // The parser wants a cursor variable of the cursor's own type.
        if (type.toLowerCase() !== 'refcursor') {
          const written = slice(tokens[typeAt]!.start, tokens[rest - 1]!.end)
          edits.push({
            start: tokens[typeAt]!.start,
            end: tokens[rest - 1]!.end,
            text:
              (isRecord(type) ? recordMark(count) : scalarMark(count)) +
              '\n'.repeat(written.split('\n').length - 1),
          })
        }
        section.push({
          kind: 'variable',
          name: tokens[at]!.text,
          type,
          constant,
          notNull,
          collation,
          initial,
        })
      }
      count++
      at = end + 1
    }
    const begin = tokens[at]!
    edits.push({
      start: begin.end,
      end: begin.end,
      text: ` ASSERT ${SECTION_MARK + sections.length - 1};`,
    })
  }

  let text = ''
  let done = 0
  for (const edit of edits) {
    text += slice(done, edit.start) + edit.text
    done = edit.end
  }
  return { source: text + slice(done, bytes.length), sections, conflict }
}
