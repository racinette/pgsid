/** What a statement below a note creates or runs, as far as notes tell statements apart. */
export type NotedStatement =
  | 'function'
  | 'trigger function'
  | 'aggregate'
  | 'procedure'
  | 'view'
  | 'materialized view'
  | 'domain'
  | 'DO block'
  | 'table'
  | 'other'

/**
 * How a note's text reads: a condition as a CHECK constraint has, a list of columns, the name of a
 * file, or a reason for the reader alone.
 */
export type NoteText = 'condition' | 'columns' | 'name' | 'reason'

export interface NoteKind {
  readonly text: NoteText
  /** What it may stand directly above. */
  readonly above: readonly NotedStatement[]
  /** Whether it may stand beside a column. */
  readonly beside: boolean
  /** Whether an object may have several. */
  readonly several: boolean
  /** The note that says the opposite, which one object cannot have beside this one. */
  readonly rival?: string
}

const RESULTS = ['function', 'aggregate', 'view', 'materialized view'] as const

/** Every note there is, by its word. */
export const noteKinds = {
  check: { text: 'condition', above: [...RESULTS, 'domain'], beside: true, several: true },
  notnull: { text: 'columns', above: RESULTS, beside: false, several: true },
  json: { text: 'name', above: [], beside: true, several: false },
  unchecked: {
    text: 'reason',
    above: ['function', 'trigger function', 'procedure', 'DO block'],
    beside: false,
    several: false,
  },
  conservative: {
    text: 'reason',
    above: ['materialized view'],
    beside: false,
    several: false,
    rival: 'definition',
  },
  definition: {
    text: 'reason',
    above: ['materialized view'],
    beside: false,
    several: false,
    rival: 'conservative',
  },
} as const satisfies Record<string, NoteKind>

export type NoteWord = keyof typeof noteKinds

export const noteKind = (word: NoteWord): NoteKind => noteKinds[word]

/** Whether one object cannot have both notes. */
export const excludes = (one: NoteWord, other: NoteWord): boolean =>
  (one === other && !noteKind(one).several) || noteKind(one).rival === other

export const isNoteWord = (word: string): word is NoteWord => Object.hasOwn(noteKinds, word)

const written: Record<NotedStatement, string> = {
  function: 'CREATE FUNCTION',
  'trigger function': 'the CREATE FUNCTION of a trigger function',
  aggregate: 'CREATE AGGREGATE',
  procedure: 'CREATE PROCEDURE',
  view: 'CREATE VIEW',
  'materialized view': 'CREATE MATERIALIZED VIEW',
  domain: 'CREATE DOMAIN',
  'DO block': 'DO',
  table: 'CREATE TABLE',
  other: '',
}

/** Where a note stands, for a message about one that stands elsewhere. */
export const placeOf = (word: NoteWord): string => {
  const { above, beside } = noteKind(word)
  const statements = above.map((statement) => written[statement])
  const last = statements.pop()
  const listed =
    last === undefined ? null : statements.length ? `${statements.join(', ')} or ${last}` : last
  return [
    ...(beside ? ["at the end of a column's line in CREATE TABLE or ALTER TABLE"] : []),
    ...(listed === null ? [] : [`directly above ${listed}`]),
  ].join(', or ')
}

/** The word a comment's `@word` looks to be a misspelling of, or null for a word of its own. */
export function misspelledNote(word: string): NoteWord | null {
  const lower = word.toLowerCase()
  const near = (Object.keys(noteKinds) as NoteWord[]).filter(
    (known) => distance(lower, known) <= (known.length > 5 ? 2 : 1),
  )
  return near.length === 1 ? near[0]! : null
}

// The fewest letters put in, left out, changed or swapped with their neighbour.
function distance(left: string, right: string): number {
  const rows: number[][] = [Array.from({ length: right.length + 1 }, (_, index) => index)]
  for (let i = 1; i <= left.length; i++) {
    const row = [i]
    for (let j = 1; j <= right.length; j++) {
      const same = left[i - 1] === right[j - 1]
      let least = Math.min(
        rows[i - 1]![j]! + 1,
        row[j - 1]! + 1,
        rows[i - 1]![j - 1]! + (same ? 0 : 1),
      )
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1])
        least = Math.min(least, rows[i - 2]![j - 2]! + 1)
      row.push(least)
    }
    rows.push(row)
  }
  return rows[left.length]![right.length]!
}
