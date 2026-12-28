import { describe, expect, it } from 'vitest'
import { getStatements, parseSql } from '../../../src/ast.js'
import { readNotes } from '../../../src/notes/read-notes.js'

const read = async (text: string) => {
  const source = Buffer.from(text)
  const statements = getStatements(await parseSql(text), source)
  const { statements: found, faults } = await readNotes(source, statements)
  return {
    above: [...found.values()].flatMap(({ above }) =>
      above.map(({ word, text }) => `${word}: ${text}`),
    ),
    beside: [...found.values()].flatMap(({ beside }) =>
      beside.map(({ column, note }) => `${column} ${note.word}: ${note.text}`),
    ),
    faults: faults.map(
      ({ start, end, severity, message }) =>
        `${severity} ${JSON.stringify(source.subarray(start, end).toString())}: ${message}`,
    ),
  }
}

const view = 'CREATE VIEW v AS SELECT 1 AS n;'

describe('the notes of a file', () => {
  it('reads a note from the comment above a statement, among its other lines', async () => {
    expect(
      await read(`-- What the view is for.
-- @check n > 0
--     AND n < 10
--
-- More of the view.
-- @notnull n
${view}
/* @check n = 1 */
CREATE VIEW w AS SELECT 1 AS n;
/*
 * Prose.
 * @check n = 2
 *   OR n = 3
 */
CREATE MATERIALIZED VIEW x AS SELECT 1 AS n;
-- @notnull
-- +goose StatementBegin
CREATE FUNCTION f() RETURNS integer LANGUAGE sql AS 'SELECT 1';`),
    ).toEqual({
      above: [
        'check: n > 0\nAND n < 10',
        'notnull: n',
        'check: n = 1',
        'check: n = 2\nOR n = 3',
        'notnull: ',
      ],
      beside: [],
      faults: [],
    })
  })

  it('reads a note beside the column whose definition or change is in its line', async () => {
    expect(
      await read(`CREATE TABLE t (
  a jsonb, -- @json One
  b numeric(10, 2)
    CHECK (b > 0), c jsonb DEFAULT '{}', -- Prose.
  "D d" integer[] -- @check array_ndims("D d") = 2
);
CREATE TABLE one (e jsonb); -- @json Two
ALTER TABLE t
  ADD COLUMN f jsonb NOT NULL, -- @json Three
  ALTER COLUMN a TYPE json; -- @json Four`),
    ).toEqual({
      above: [],
      beside: [
        'a json: One',
        'D d check: array_ndims("D d") = 2',
        'e json: Two',
        'f json: Three',
        'a json: Four',
      ],
      faults: [],
    })
  })

  it('takes no `@` of prose, a string or a body for a note', async () => {
    expect(
      await read(`-- @author ada@example.com
-- See @notnull in the documents.
-- @param n the number
-- @check: the old way
-- @@check n > 0
-- mail to @check
${view}
SELECT '
-- @notnull
', $$
-- @notnull
$$;`),
    ).toEqual({ above: [], beside: [], faults: [] })
  })

  it('warns of a word that looks to be a note misspelled', async () => {
    const { above, faults } = await read(`-- @not_null n
-- @chekc n > 0
-- @JSON Payload
-- @uncheck
${view}`)
    expect(above).toEqual([])
    expect(faults).toEqual([
      'warning "@not_null": @not_null is no note, and is read as a comment: the note is @notnull',
      'warning "@chekc": @chekc is no note, and is read as a comment: the note is @check',
      'warning "@JSON": @JSON is no note, and is read as a comment: the note is @json',
      'warning "@uncheck": @uncheck is no note, and is read as a comment: the note is @unchecked',
    ])
  })

  it('refuses a note with nothing to belong to', async () => {
    const nothing =
      'belongs to nothing: it stands directly above CREATE FUNCTION, CREATE AGGREGATE, CREATE VIEW or CREATE MATERIALIZED VIEW'
    expect(
      (
        await read(`-- @notnull a

${view}
CREATE TABLE t (
  a jsonb,
  -- @json One
  b jsonb,
  PRIMARY KEY (a), -- @json Two
  c jsonb, d jsonb -- @json Three
);
-- @notnull b`)
      ).faults,
    ).toEqual([
      `error "@notnull a": @notnull ${nothing}`,
      `error "@json One": @json does not stand on a line of its own within a statement: it stands at the end of a column's line in CREATE TABLE or ALTER TABLE`,
      'error "@json Two": @json stands beside no column: it stands at the end of the line that defines or alters one',
      'error "@json Three": @json stands beside several columns: give each a line of its own',
      `error "@notnull b": @notnull ${nothing}`,
    ])
  })

  it('refuses a note on the wrong kind of object, saying what there is for it', async () => {
    const { above, beside, faults } = await read(`-- @check a > 0
CREATE TABLE t (a integer); -- @notnull
-- @json One
${view}
-- @unchecked
CREATE VIEW w AS SELECT 1 AS n;
-- @notnull
CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
-- @unchecked one
-- @unchecked two
DO $$ BEGIN END $$;`)
    expect(above).toEqual(['unchecked: one', 'unchecked: two'])
    expect(beside).toEqual([])
    expect(faults.map((fault) => fault.replace(/: it stands .*?(;|$)/u, ' …$1'))).toEqual([
      'error "@check a > 0": @check does not stand above this statement …; a condition on the rows of a table is a CHECK constraint of it',
      'error "@notnull": @notnull does not stand beside a column …; a column of a table is declared NOT NULL',
      'error "@json One": @json does not stand above this statement …',
      'error "@unchecked": @unchecked does not stand above this statement …',
      'error "@notnull": @notnull does not stand above this statement …',
      'error "@unchecked two": A second @unchecked of one statement',
    ])
  })
})
