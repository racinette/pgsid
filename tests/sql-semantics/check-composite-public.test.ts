import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { isPlainRange, rangeOf } from '../support/typescript-ranges.js'

// Public composites are objects of their fields in attribute order; queries send a missing field
// as NULL. Each field converts as its own type does, ranges and arrays inside included.
const schema = `CREATE TYPE address AS (street text, zip text);
CREATE TYPE slot AS (span int4range, label text, sizes int4[]);
CREATE TYPE tag AS (code varchar(3), amount numeric(4,1));
CREATE TABLE notes (
  id integer PRIMARY KEY,
  home address CONSTRAINT postal_zip CHECK (length((home).zip) = 5),
  homes address[] CONSTRAINT two_homes CHECK (cardinality(homes) <= 2),
  booking slot CONSTRAINT short_booking CHECK (upper((booking).span) <= 10 AND cardinality((booking).sizes) <= 2),
  tagged tag CONSTRAINT coded CHECK ((tagged).code IS NOT NULL),
  tags tag[] CONSTRAINT few_tags CHECK (cardinality(tags) <= 2),
  code varchar(3) CONSTRAINT has_code CHECK (code <> ''),
  amount numeric(4,1) CONSTRAINT small_amount CHECK (amount < 100),
  codes varchar(3)[] CONSTRAINT first_code CHECK (codes[1] <> 'abc'),
  amounts numeric(4,1)[] CONSTRAINT first_amount CHECK (amounts[1] < 100)
);
`
// A numeric is written here as { numeric: text } and sent as the numeric module's value, and an
// array as its list.
const n = (text: string) => ({ numeric: text })
let numeric: (value: string) => unknown
const send = (value: unknown): unknown =>
  Array.isArray(value)
    ? arrayOf(value.map(send))
    : value && typeof value === 'object'
      ? 'numeric' in value && typeof value.numeric === 'string'
        ? numeric(value.numeric)
        : isPlainRange(value)
          ? rangeOf(value, send)
          : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, send(item)]))
      : value
const columns = [
  'home',
  'homes',
  'booking',
  'tagged',
  'tags',
  'code',
  'amount',
  'codes',
  'amounts',
] as const
const queries = `-- name: InsertNote :exec
INSERT INTO notes (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((column) => `@${column}`).join(', ')});
`
const span = (lower: unknown, upper: unknown, lowerInclusive = true, upperInclusive = false) => ({
  empty: false,
  lower: lower === null ? null : { value: lower, inclusive: lowerInclusive },
  upper: upper === null ? null : { value: upper, inclusive: upperInclusive },
})
// Each case sets one column; the others stay NULL, so only that column's CHECK can decide.
const cases: Partial<Record<(typeof columns)[number], unknown>>[] = [
  { home: { street: 'Main', zip: '12345' } },
  { home: { street: 'Main', zip: '1234' } },
  { home: { street: 'Main' } },
  { home: { street: 'Main', zip: '12345', extra: 1 } },
  { home: { street: 'a "quoted", (street)', zip: '00000' } },
  { homes: [{ street: 'a', zip: '1' }] },
  { homes: [{ street: 'a' }, { street: 'b' }, { street: 'c' }] },
  { homes: [null, { street: 'b' }] },
  { homes: [] },
  { booking: { span: span(1, 10, true, true), label: 'x', sizes: [1] } },
  { booking: { span: span(1, 9, true, true), label: 'x', sizes: [1, 2] } },
  { booking: { span: span(1, 9, true, true), label: 'x', sizes: [1, 2, 3] } },
  { booking: { span: span(5, 3), label: 'x', sizes: [] } },
  { booking: { span: { empty: true }, sizes: [[1, 2], [3]] } },
  // Type modifiers apply as the server reads the value, before any check.
  { tagged: { code: 'abc', amount: n('1.25') } },
  { tagged: { amount: n('1') } },
  { tagged: { code: 'long' } },
  { tagged: { code: 'abc', amount: n('12345') } },
  { tags: [{ code: 'a' }, { code: 'b' }, { code: 'c' }] },
  { tags: [{ code: 'long' }, { code: 'b' }, { code: 'c' }] },
  { code: 'abc' },
  { code: '' },
  { code: 'long' },
  { code: 'ab   ' },
  { amount: n('99.94') },
  { amount: n('99.96') },
  { amount: n('12345') },
  // An array's modifier applies to each element as an assignment applies it: a value too long is
  // refused, not cut, even in an element no check reads.
  { codes: ['ab'] },
  { codes: ['abc'] },
  { codes: ['long'] },
  { codes: ['ab   '] },
  { codes: [null, 'long'] },
  { amounts: [n('99.96')] },
  { amounts: [null, n('12345')] },
]

let root: string
let db: PGlite
let insertNote: (db: unknown, params: unknown) => Promise<unknown>
let fromPglite: (db: PGlite) => {
  queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
}
let checks: {
  evaluatePublicNotesChecks(row: object): { constraint: string; result: unknown }[]
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-composite-checks-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/notes.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: root, settings: { arrayNulls: true } })
  expect(built.state.diagnostics).toEqual([])
  ;({ insertNote } = (await import(join(root, 'generated/runtime/notes/InsertNote.ts'))) as {
    insertNote: typeof insertNote
  })
  ;({ fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite: typeof fromPglite
  })
  checks = evaluating(
    await import(join(root, 'generated/schema/public/checks.ts')),
  ) as typeof checks
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric(value: string): { ok: true; value: unknown } | { ok: false; error: Error }
  }
  // The suite writes only numeric texts PostgreSQL accepts, so a rejected one is a suite defect.
  numeric = (value) => {
    const parsed = generated.numeric(value)
    if (!parsed.ok) throw parsed.error
    return parsed.value
  }
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// A generated query returns a violation, local or from the server, as a failed result; a malformed
// value is a defect of the caller and still throws.
const outcome = async (work: () => Promise<unknown>): Promise<string> => {
  let result:
    { ok: true } | { ok: false; error: { kind: string; code?: string; constraint?: string } }
  try {
    result = (await work()) as typeof result
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError)
    return 'malformed'
  }
  if (result.ok) return 'accepted'
  expect(result.error.kind).toBe('sql')
  return result.error.code === '23514'
    ? `23514 ${result.error.constraint}`
    : String(result.error.code)
}

describe('CHECKs on public TypeScript composites', () => {
  it('decides each CHECK locally exactly as PostgreSQL does', async () => {
    const text = fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let decided = 0
    for (const [index, change] of cases.entries()) {
      const params = send({ id: index + 1, ...empty, ...change })
      let calls = 0
      const counted = {
        queryText: (sql: string, values: readonly (string | null)[]) => {
          calls++
          return text.queryText(sql, values)
        },
      }
      await db.exec('BEGIN')
      const local = await outcome(() => insertNote(counted, params))
      await db.exec('ROLLBACK')
      await db.exec('BEGIN')
      const server = await outcome(() => insertNote(text, params))
      await db.exec('ROLLBACK')
      const shown = JSON.stringify(change)
      expect({ shown, local }).toEqual({ shown, local: server })
      if (calls === 0) decided++
      else expect({ shown, calls }).toEqual({ shown, calls: 1 })
    }
    // CHECK violations and malformed field values are decided before the server.
    expect(decided).toBeGreaterThanOrEqual(5)
  })

  it('takes only public composites in the schema-level CHECK API', () => {
    const result = (row: object, constraint: string) =>
      checks
        .evaluatePublicNotesChecks(send(row) as object)
        .find((check) => check.constraint === constraint)!.result
    expect(result({ home: { street: 'a', zip: 'x' } }, 'postal_zip')).toEqual({
      ok: true,
      value: false,
    })
    // Type modifiers apply as the server reads the value: a varchar too long fails and a numeric
    // rounds to its scale before the check.
    expect(result({ code: 'long' }, 'has_code')).toMatchObject({
      ok: false,
      error: expect.objectContaining({ kind: 'sql', code: '22001' }),
    })
    expect(result({ code: 'ab   ' }, 'has_code')).toEqual({ ok: true, value: true })
    for (const codes of [['long'], [null, 'long']])
      expect(result({ codes }, 'first_code'), JSON.stringify(codes)).toMatchObject({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22001' }),
      })
    expect(result({ amount: n('99.96') }, 'small_amount')).toEqual({ ok: true, value: false })
    expect(result({ amount: n('12345') }, 'small_amount')).toMatchObject({
      ok: false,
      error: expect.objectContaining({ kind: 'sql', code: '22003' }),
    })
    // A value its type modifier rejects is never certainly within a check.
    for (const [row, constraint] of [
      [{ tagged: { code: 'long' } }, 'coded'],
      [{ tags: [{ code: 'long' }] }, 'few_tags'],
      [{ code: 'long' }, 'has_code'],
      [{ amount: n('12345') }, 'small_amount'],
      [{ amount: n('99.96') }, 'small_amount'],
      [{ codes: ['long'] }, 'first_code'],
      [{ amounts: [n('99.96')] }, 'first_amount'],
    ] as const)
      expect(result(row, constraint), JSON.stringify(row)).not.toMatchObject({ value: true })
    for (const home of ['Main,12345', ['Main', '12345'], { street: 1, zip: '12345' }])
      expect(() => result({ home }, 'postal_zip'), JSON.stringify(home)).toThrow(TypeError)
    // A numeric is taken only as the numeric module's value, never as its text.
    for (const amount of ['99.96', 99.96, { toString: () => '99.96' }])
      expect(() => result({ amount }, 'small_amount'), String(amount)).toThrow(TypeError)
    // A composite is any object of its fields: unknown keys are ignored and missing fields are
    // NULL, as queries send them, so a stray object is an all-NULL row rather than malformed.
    expect(result({ home: { kind: 'Value', value: {} } }, 'postal_zip')).toEqual({
      ok: true,
      value: null,
    })
  })
})
