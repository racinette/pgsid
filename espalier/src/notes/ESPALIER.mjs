export const description =
  'the notes that comments in SQL give: reading them, and what each says of its object'
export const guidance = `
\`kinds.ts\` lists every note: how its text reads, what it may stand above, and whether it may stand
beside a column. \`read-notes.ts\` finds the notes of one file from the scanner's tokens and gives each
its statement or column. It knows no word itself, so a new note is one more entry of the list.

\`note-book.ts\` follows the objects while the files are applied: a note belongs to the object of its
statement in the database, by its oid, and is dropped when the object or its definition is replaced.
\`claims.ts\` has PostgreSQL read a condition as a CHECK constraint over the columns of the result, and
reads the dimensions of a column.

What the notes say goes into the snapshot of the catalog, which every later stage reads: a new fact is a
field there. A claim that a body contradicts is found in \`src/note-contradictions.ts\`, once the queries'
analysis can read bodies.

Every refusal is a diagnostic at the note, in the bytes of its file. A word that is no note's is prose
and never an error.

Tests are in \`tests/unit/notes/\`, the user's document is \`docs/notes.md\`.
`
