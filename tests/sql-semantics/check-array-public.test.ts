import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { arrayOf, arraysOf } from '../support/typescript-arrays.js'
import { evaluating, malformedInput } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// A public array has as many dimensions as its column declares (grid declares two) and is sent as
// array text; each element converts as its own type does and the evaluator's array builder
// assembles them.
const schema = `CREATE TYPE mood AS ENUM ('low', 'mid', 'high');
CREATE TABLE notes (
  id integer PRIMARY KEY,
  counts int4[] CONSTRAINT few_counts CHECK (cardinality(counts) <= 3),
  grid int4[] CONSTRAINT corner_one CHECK (grid[1][1] = 1),
  tags text[] CONSTRAINT tagged_x CHECK ('x' = ANY (tags)),
  days date[] CONSTRAINT modern_days CHECK (days[1] >= '2000-01-01'),
  spans int4range[] CONSTRAINT short_spans CHECK (upper(spans[1]) <= 10),
  moods mood[] CONSTRAINT calm CHECK (NOT ('high' = ANY (moods))),
  ratios real[] CONSTRAINT small_ratios CHECK (ratios[1] < 0.5),
  labels text[] CONSTRAINT unlabeled CHECK (labels IS NULL),
  mood mood CONSTRAINT moodless CHECK (mood IS NULL)
);
`
const columns = [
  'counts',
  'grid',
  'tags',
  'days',
  'spans',
  'moods',
  'ratios',
  'labels',
  'mood',
] as const
const queries = `-- name: InsertNote :exec
INSERT INTO notes (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((column) => `@${column}`).join(', ')});
`
const span = (lower: unknown, upper: unknown, lowerInclusive = true, upperInclusive = false) => ({
  empty: false,
  lower: lower === null ? null : { value: lower, inclusive: lowerInclusive },
  upper: upper === null ? null : { value: upper, inclusive: upperInclusive },
})
const deep = (depth: number): unknown => (depth === 0 ? 1 : [deep(depth - 1)])
const arrays = <Row extends object>(row: Row): Row => arraysOf(row, { grid: 2 })
// Each case sets one column; the others stay NULL, so only that column's CHECK can decide. The array of a
// list has the dimensions its column declares.
const cases: Partial<Record<(typeof columns)[number], unknown>>[] = [
  { counts: [1, 2, 3] },
  { counts: [1, 2, 3, 4] },
  { counts: [] },
  { counts: [1, null, 3, null] },
  // Below its declared dimension a list is an element, which an integer cannot be.
  { counts: [[1, 2]] },
  { grid: arrayOf(deep(6) as unknown[], 6) },
  {
    grid: [
      [1, 2],
      [3, 4],
    ],
  },
  {
    grid: [
      [2, 1],
      [3, 4],
    ],
  },
  { grid: [[null, 1]] },
  { grid: arrayOf([1, 2]) },
  { tags: ['a', 'x'] },
  { tags: ['a', 'b'] },
  { tags: ['a', null] },
  { tags: ['say "x"', 'x'] },
  { days: ['2026-11-07'] },
  { days: ['1999-12-31', '2026-01-01'] },
  { days: ['2026-02-30'] },
  { spans: [span(1, 10, true, true)] },
  { spans: [span(1, 9, true, true), span(5, 3)] },
  { spans: [span(5, 3)] },
  { moods: ['low', 'mid'] },
  { moods: ['low', 'high'] },
  // A number that is no real is sent as its shortest text and rounded by the server.
  { ratios: [0.25] },
  { ratios: [0.1] },
  { ratios: [0.4999999999] },
  { ratios: [1e39] },
  { labels: ['a'] },
  { labels: arrayOf([['a'], ['b']], 2) },
  { grid: [[], []] },
]

const runtime = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const internal = (await import(
  typescriptRuntimeModule('array')
)) as typeof import('../../packages/runtime/src/array.js')

let root: string
let db: PGlite
let insertNote: (db: unknown, params: unknown) => Promise<unknown>
let fromPglite: (db: PGlite) => {
  queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
}
let checks: {
  evaluatePublicNotesChecks(row: object): { constraint: string; result: unknown }[]
}
let generated: { evaluatePublicNotesChecks(row: object): unknown }

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-array-checks-'))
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
      mappings:
        column:
          public.notes.grid: { dimensions: 2 }
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  ;({ insertNote } = (await import(join(root, 'generated/runtime/notes/InsertNote.ts'))) as {
    insertNote: typeof insertNote
  })
  ;({ fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite: typeof fromPglite
  })
  generated = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof generated
  checks = evaluating(generated) as unknown as typeof checks
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

const described = (error: { code?: string; constraint?: string }) =>
  error.code === '23514' ? `23514 ${error.constraint}` : String(error.code)
// PGlite throws a server error, while a generated query returns it as a failed result.
const outcome = (work: () => Promise<unknown>): Promise<string> =>
  work().then((result) => {
    const failed = result as { ok?: boolean; error?: { code?: string; constraint?: string } }
    return failed.ok === false ? described(failed.error!) : 'accepted'
  }, described)

describe('CHECKs on public TypeScript arrays', () => {
  it('decides each CHECK locally exactly as PostgreSQL does', async () => {
    const text = fromPglite(db)
    const empty = Object.fromEntries(columns.map((column) => [column, null]))
    let decided = 0
    for (const [index, change] of cases.entries()) {
      const params = { id: index + 1, ...empty, ...arrays(change) }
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
      const shown = `${index} ${JSON.stringify(change)}`
      expect({ shown, local }).toEqual({ shown, local: server })
      if (calls === 0) decided++
      else expect({ shown, calls }).toEqual({ shown, calls: 1 })
    }
    // CHECK violations and reversed range elements are decided before the server.
    expect(decided).toBeGreaterThanOrEqual(10)
  })

  it('reads the elements of an array once, however often it is checked', () => {
    const value = arrayOf([1, 2, 3]) as never
    const { dimensions, elements } = internal.arrayParts(value)
    let read = 0
    const watched = internal.arrayOfParts(internal.arrayCodec(value), {
      dimensions,
      elements: new Proxy(elements as unknown[], {
        get: (target, name, receiver) => {
          if (name === '0') read++
          return Reflect.get(target, name, receiver) as unknown
        },
      }),
    })
    for (let run = 0; run < 2; run++) checks.evaluatePublicNotesChecks({ counts: watched })
    expect(read).toBe(1)
  })

  it('takes only public arrays in the schema-level CHECK API', () => {
    const result = (row: object, constraint: string) =>
      checks
        .evaluatePublicNotesChecks(arrays(row))
        .find((check) => check.constraint === constraint)!.result
    expect(result({ counts: [1, 2, 3, 4] }, 'few_counts')).toEqual({ ok: true, value: false })
    // A lower bound is the array's own, and none is counted from 1.
    const pg = runtime
    const shifted = pg.must(
      pg.arrayOf(
        pg.int4Type,
        [
          { lower: 0, length: 2 },
          { lower: 1, length: 1 },
        ],
        [5, 1],
      ),
    )
    expect(result({ grid: shifted }, 'corner_one')).toEqual({ ok: true, value: true })
    // A NULL test reads the value as any other read does.
    expect(result({ labels: null }, 'unlabeled')).toEqual({ ok: true, value: true })
    expect(result({ labels: ['a'] }, 'unlabeled')).toEqual({ ok: true, value: false })
    expect(result({ mood: 'low' }, 'moodless')).toEqual({ ok: true, value: false })
    // A label outside the captured ones may have been added to the type since.
    expect(result({ mood: 'nope' }, 'moodless')).toMatchObject({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    for (const mood of [5, { kind: 'Null' }])
      expect(() => result({ mood }, 'moodless'), String(mood)).toThrow(TypeError)
    for (const labels of ['a', [1], { kind: 'Null' }, arrayOf([['a'], ['b']], 2)])
      expect(() => result({ labels }, 'unlabeled'), String(labels)).toThrow(TypeError)
    for (const counts of [
      1,
      '{1,2}',
      arrayOf([[1, 2]], 2),
      [1n],
      [undefined],
      { kind: 'Value', value: { elementType: 'pg_catalog.int4', elements: [] } },
    ])
      expect(() => result({ counts }, 'few_counts'), String(counts)).toThrow(TypeError)
    // A fraction is a number no driver sends as an integer, so nothing reaches the server.
    expect(generated.evaluatePublicNotesChecks(arrays({ counts: [1.5] }))).toEqual(
      malformedInput('counts'),
    )
  })
})
