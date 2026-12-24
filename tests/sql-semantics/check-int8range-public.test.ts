import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { listsOf } from '../support/typescript-arrays.js'
import { multirangeOf, rangeOf, type PlainRange } from '../support/typescript-ranges.js'

const schema = `CREATE TABLE booking (
  id integer PRIMARY KEY,
  seats int8range NOT NULL CONSTRAINT bounded_seats CHECK (lower(seats) >= 0 AND upper(seats) <= 100)
);
`
const queries = `-- name: InsertBooking :exec
INSERT INTO booking (id, seats) VALUES (@id, @seats);
-- name: GetBooking :one
SELECT id, seats FROM booking WHERE id = @id;
-- name: MoveBooking :exec
UPDATE booking SET seats = @seats WHERE id = @id;
`

// The bounds as given, which the constructor would order and bring to their canonical form.
const range = (text: string): PlainRange<bigint> => {
  const match = /^([[(])(-?[0-9]*),(-?[0-9]*)([\])])$/u.exec(text)!
  // An unbounded side has no inclusivity: '[,5]' and '(,5]' are the same range.
  return {
    empty: false,
    lower: match[2] ? { value: BigInt(match[2]), inclusive: match[1] === '[' } : null,
    upper: match[3] ? { value: BigInt(match[3]), inclusive: match[4] === ']' } : null,
  }
}
const max = '9223372036854775807'
// Each value is written through the generated query and as text straight to PostgreSQL.
const values: { value: PlainRange<bigint>; text: string }[] = [
  '[1,10]',
  '(0,100]',
  '[0,100)',
  '[-1,5)',
  '(-1,5)',
  '(,5)',
  '[,5]',
  '[3,)',
  '[5,3)',
  '[5,5)',
  '[5,5]',
  '(5,6)',
  '(5,5]',
  `(${max},)`,
  `[1,${max}]`,
  `[0,${max})`,
].map((text) => ({ value: range(text), text }))
values.push({ value: { empty: true }, text: 'empty' })
// What is no range value: its parts as an object, its text, and one of another type's class.
const malformed: unknown[] = [
  { empty: true },
  range('[1,5)'),
  '[1,5)',
  [1n, 5n],
  multirangeOf([range('[1,5)')]),
  rangeOf({ empty: false, lower: { value: 1, inclusive: true }, upper: null }),
]

let root: string
let db: PGlite
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-int8range-public-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/booking.sql'), queries)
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
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// Only a violation names its constraint; an input error is the same error wherever it is raised.
const described = (error: { code?: string; constraint?: string }) =>
  error.code === '23514' ? `23514 ${error.constraint}` : String(error.code)
// PGlite throws a server error, while a generated query returns it as a failed result.
const outcome = (work: () => Promise<unknown>): Promise<string> =>
  work().then((result) => {
    const failed = result as { ok?: boolean; error?: { code?: string; constraint?: string } }
    return failed.ok === false ? described(failed.error!) : 'accepted'
  }, described)
const rolledBack = async <T>(work: () => Promise<T>): Promise<T> => {
  await db.exec('BEGIN')
  try {
    return await work()
  } finally {
    await db.exec('ROLLBACK')
  }
}
type Queryable = { queryText(text: string, values: readonly (string | null)[]): Promise<unknown> }
const queryable = async (calls: { count: number }) => {
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): Queryable
  }
  const text = fromPglite(db)
  return {
    queryText: (sql: string, values: readonly (string | null)[]) => {
      calls.count++
      return text.queryText(sql, values)
    },
  }
}
const load = async (name: string) =>
  (await import(join(root, `generated/runtime/booking/${name}.ts`))) as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >

describe('int8range as a public TypeScript value', () => {
  it('types parameters, rows and CHECK inputs with the public range type', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import { insertBooking } from './generated/runtime/booking/InsertBooking.js'
import { getBooking } from './generated/runtime/booking/GetBooking.js'
import { evaluatePublicBookingChecks } from './generated/schema/public/checks.js'
import type { Booking } from './generated/schema/public/tables.js'
import * as pg from '@pgsid/runtime/pg'
declare const db: Parameters<typeof insertBooking>[0]
const id = (value: number) => pg.must(pg.int4(value))
export async function usage(): Promise<bigint | null | undefined> {
  await insertBooking(db, { id: id(1), seats: pg.must(pg.int8range(1n, 5n)) })
  await insertBooking(db, { id: id(5), seats: pg.must(pg.int8range(null, 5n, '(]')) })
  await insertBooking(db, { id: id(2), seats: pg.int8rangeEmpty })
  // @ts-expect-error a bound is a bigint
  await insertBooking(db, { id: id(6), seats: pg.must(pg.int8range(1, 5)) })
  // @ts-expect-error an int4range is another type
  await insertBooking(db, { id: id(7), seats: pg.must(pg.int4range(1, 5)) })
  // @ts-expect-error range text is not the public value
  await insertBooking(db, { id: id(3), seats: '[1,5)' })
  // @ts-expect-error nor are its parts
  await insertBooking(db, { id: id(4), seats: { empty: true } })
  evaluatePublicBookingChecks({ seats: pg.int8rangeEmpty })
  const stored: Booking['select']['seats'] = pg.int8rangeEmpty
  void stored
  const read = await getBooking(db, { id: id(1) })
  if (!read.ok) return undefined
  const row = read.value
  return row && !row.seats.isEmpty ? row.seats.lower : undefined
}
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it.each(values)('decides $text locally exactly as PostgreSQL does', async ({ value, text }) => {
    const server = await rolledBack(() =>
      outcome(() => db.query('INSERT INTO booking (id, seats) VALUES ($1, $2)', [1, text])),
    )
    const { insertBooking } = await load('InsertBooking')
    const calls = { count: 0 }
    const local = await rolledBack(() =>
      outcome(async () => insertBooking!(await queryable(calls), { id: 1, seats: rangeOf(value) })),
    )
    expect({ local, calls: calls.count }).toEqual({
      local: server,
      calls: server === 'accepted' ? 1 : 0,
    })
    const { moveBooking } = await load('MoveBooking')
    const moved = { count: 0 }
    await expect(
      outcome(async () => moveBooking!(await queryable(moved), { id: 99, seats: rangeOf(value) })),
    ).resolves.toBe(server)
  })

  it('rejects malformed public ranges before any query', async () => {
    // The insert's local CHECK input and the update's parameter encoder each reject the shape.
    for (const [name, exported] of [
      ['InsertBooking', 'insertBooking'],
      ['MoveBooking', 'moveBooking'],
    ] as const) {
      const query = (await load(name))[exported]!
      for (const seats of malformed) {
        const calls = { count: 0 }
        const error = await rolledBack(async () =>
          query(await queryable(calls), { id: 1, seats }),
        ).then(
          () => undefined,
          (caught: unknown) => caught,
        )
        expect(error, `${name} ${String(error)}`).toBeInstanceOf(TypeError)
        expect(String(error)).toMatch(/malformed/u)
        expect(calls.count).toBe(0)
      }
    }
  })

  it('reads stored ranges back as canonical public values', async () => {
    const { insertBooking } = await load('InsertBooking')
    const { getBooking } = await load('GetBooking')
    const calls = { count: 0 }
    for (const [id, seats] of [
      [7, range('(0,10]')],
      [8, { empty: true }],
      [9, range('[,5]')],
    ] as const)
      expect(await insertBooking!(await queryable(calls), { id, seats: rangeOf(seats) })).toEqual({
        ok: true,
        value: undefined,
      })
    for (const [id, seats] of [
      [7, range('[1,11)')],
      [8, { empty: true }],
      [9, range('(,6)')],
    ] as const)
      expect(listsOf(await getBooking!(await queryable(calls), { id }))).toEqual({
        ok: true,
        value: { id, seats },
      })
  })

  it('evaluates the schema-level CHECK API on public values', async () => {
    const checks = evaluating(await import(join(root, 'generated/schema/public/checks.ts'))) as {
      evaluatePublicBookingChecks: (row: object) => { constraint: string; result: unknown }[]
    }
    expect(checks.evaluatePublicBookingChecks({ seats: rangeOf(range('(0,100]')) })).toMatchObject([
      { constraint: 'bounded_seats', result: { ok: true, value: false } },
    ])
    expect(checks.evaluatePublicBookingChecks({ seats: rangeOf(range('[0,100)')) })).toMatchObject([
      { constraint: 'bounded_seats', result: { ok: true, value: true } },
    ])
    expect(checks.evaluatePublicBookingChecks({})).toMatchObject([
      {
        constraint: 'bounded_seats',
        result: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      },
    ])
    expect(() => checks.evaluatePublicBookingChecks({ seats: '[0,100)' })).toThrow(TypeError)
    for (const seats of malformed)
      expect(() => checks.evaluatePublicBookingChecks({ seats }), String(seats)).toThrow(TypeError)
    expect(
      await readFile(join(root, 'generated/types/booking/InsertBooking.ts'), 'utf8'),
    ).not.toContain('unknown')
  })
})
