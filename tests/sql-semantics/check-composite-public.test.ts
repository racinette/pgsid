import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject, settingsOf } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf, isContainer } from '../support/typescript-arrays.js'
import {
  compositesOf,
  compositeType,
  isComposite,
  printerOf,
  type CompositeMaker,
} from '../support/typescript-composites.js'
import { isPlainRange, rangeOf, type PlainRange } from '../support/typescript-ranges.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const { must } = pg

// Public composites are made by their types' constructors, which refuse and round what the server does
// of a field. A field left out of a case is NULL.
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
const types = {
  'public.address': ['street', 'zip'],
  'public.slot': ['span', 'label', 'sizes'],
  'public.tag': ['code', 'amount'],
}
const unchecked = compositesOf(types)
const settings = settingsOf({ serverEncoding: 'UTF8' })
let constructors: Record<string, (settings: Settings, fields: object) => Result<unknown, SqlError>>
const int4range = (range: PlainRange<number>) =>
  range.empty
    ? pg.int4rangeEmpty
    : must(
        pg.int4range(
          range.lower?.value ?? null,
          range.upper?.value ?? null,
          `${range.lower?.inclusive ? '[' : '('}${range.upper?.inclusive ? ']' : ')'}`,
        ),
      )
// A composite of its type's constructor, whose refusal is thrown.
const checked: CompositeMaker = (fields, convert) => {
  const composite = unchecked(fields, (value, name) =>
    value === null
      ? null
      : name === 'span'
        ? int4range(value as PlainRange<number>)
        : name === 'sizes'
          ? must(pg.array(settings, pg.int4Type, value as number[]))
          : convert!(value, name),
  )
  if (!composite) return undefined
  const { type } = compositeType(composite)
  return must(constructors[type.slice('public.'.length)]!(settings, composite)) as typeof composite
}
const send = (value: unknown, make: CompositeMaker = checked): unknown => {
  const inner = (item: unknown): unknown => send(item, make)
  return Array.isArray(value)
    ? arrayOf(value.map(inner))
    : value && typeof value === 'object'
      ? 'numeric' in value && typeof value.numeric === 'string'
        ? numeric(value.numeric)
        : isPlainRange(value)
          ? rangeOf(value, inner)
          : (make(value, inner) ??
            Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inner(item)])))
      : value
}
// A row, whose columns may be named as a composite's fields are.
const sendRow = (row: object): object =>
  Object.fromEntries(Object.entries(row).map(([column, value]) => [column, send(value)]))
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
  { booking: { span: { empty: true }, sizes: [1, 2, 3] } },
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
  constructors = (await import(
    join(root, 'generated/schema/public/types.ts')
  )) as typeof constructors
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
    // The constructor's own refusal, given before there is a value to send.
    if ((error as SqlError).kind === 'sql') return (error as SqlError).code
    expect(error).toBeInstanceOf(TypeError)
    return 'malformed'
  }
  if (result.ok) return 'accepted'
  expect(result.error.kind).toBe('sql')
  return result.error.code === '23514'
    ? `23514 ${result.error.constraint}`
    : String(result.error.code)
}

const thrown = (work: () => unknown): unknown => {
  try {
    return work() && undefined
  } catch (error) {
    return error
  }
}

describe('CHECKs on public TypeScript composites', () => {
  it('decides each CHECK locally exactly as PostgreSQL does', async () => {
    const text = fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let decided = 0
    for (const [index, change] of cases.entries()) {
      const row = { id: index + 1, ...empty, ...change }
      let calls = 0
      const counted = {
        queryText: (sql: string, values: readonly (string | null)[]) => {
          calls++
          return text.queryText(sql, values)
        },
      }
      await db.exec('BEGIN')
      const local = await outcome(() => insertNote(counted, sendRow(row)))
      await db.exec('ROLLBACK')
      await db.exec('BEGIN')
      const server = await outcome(async () => {
        const [[column, value]] = Object.entries(change) as [[string, unknown]]
        const sent = send(value, unchecked)
        // An object of no type here is refused by both.
        if (!isContainer(sent) && !isComposite(sent)) return insertNote(text, sendRow(row))
        try {
          await db.query(`INSERT INTO notes (id, ${column}) VALUES (1, $1)`, [
            printerOf([sent])?.(sent) ?? String(sent),
          ])
        } catch (error) {
          return { ok: false, error: { kind: 'sql', ...(error as object) } }
        }
        return { ok: true }
      })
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
        .evaluatePublicNotesChecks(sendRow(row))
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
    // A composite whose field its type modifier rejects is not made.
    for (const row of [{ tagged: { code: 'long' } }, { tags: [{ code: 'long' }] }])
      expect(
        thrown(() => sendRow(row)),
        JSON.stringify(row),
      ).toMatchObject({
        kind: 'sql',
        code: '22001',
      })
    // Nor is one of a value that is none of its field's type.
    expect(() => sendRow({ home: { street: 1, zip: '12345' } })).toThrow(TypeError)
    // A value its type modifier rejects is never certainly within a check.
    for (const [row, constraint] of [
      [{ code: 'long' }, 'has_code'],
      [{ amount: n('12345') }, 'small_amount'],
      [{ amount: n('99.96') }, 'small_amount'],
      [{ codes: ['long'] }, 'first_code'],
      [{ amounts: [n('99.96')] }, 'first_amount'],
    ] as const)
      expect(result(row, constraint), JSON.stringify(row)).not.toMatchObject({ value: true })
    for (const home of ['Main,12345', ['Main', '12345']])
      expect(() => result({ home }, 'postal_zip'), JSON.stringify(home)).toThrow(TypeError)
    // A numeric is taken only as the numeric module's value, never as its text.
    for (const amount of ['99.96', 99.96, { toString: () => '99.96' }])
      expect(() => result({ amount }, 'small_amount'), String(amount)).toThrow(TypeError)
    // An object no constructor made is malformed, whatever fields it has.
    const plain = { street: 'Main', zip: '12345' }
    expect(() => checks.evaluatePublicNotesChecks({ home: plain })).toThrow(TypeError)
    expect(() => result({ home: { ...plain, extra: 1 } }, 'postal_zip')).toThrow(TypeError)
  })
})
