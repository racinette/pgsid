import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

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

type Range =
  | { empty: true }
  | {
      empty: false
      lower: { value: bigint; inclusive: boolean } | null
      upper: { value: bigint; inclusive: boolean } | null
    }
const range = (text: string): Range => {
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
const values: { value: Range; text: string }[] = [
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
// Shapes the public range type rules out, such as an unbounded side with an inclusivity or the
// former flat bounds with flags beside them.
const malformed: unknown[] = [
  { empty: false, lower: { value: null, inclusive: true }, upper: { value: 5n, inclusive: true } },
  { empty: false, lower: { inclusive: true }, upper: null },
  { empty: false, lower: { value: 1n }, upper: null },
  { empty: false, lower: { value: 1n, inclusive: 'true' }, upper: null },
  { empty: false, lower: null, upper: { value: undefined, inclusive: false } },
  { empty: false, lower: 1n, upper: 5n, lowerInclusive: true, upperInclusive: false },
  { empty: false, lower: null },
  { empty: false },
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
// An integer is its type's value, which its constructor makes, a range's bound included.
const id = (value: number) => pg.must(pg.int4(value))
const int8 = (value: bigint) => pg.must(pg.int8(value)).value
export async function usage(): Promise<bigint | null | undefined> {
  await insertBooking(db, { id: id(1), seats: { empty: false, lower: { value: int8(1n), inclusive: true }, upper: { value: int8(5n), inclusive: false } } })
  await insertBooking(db, { id: id(5), seats: { empty: false, lower: null, upper: { value: int8(5n), inclusive: true } } })
  // @ts-expect-error bounds are { value, inclusive } objects, not bare values with flags
  await insertBooking(db, { id: id(6), seats: { empty: false, lower: int8(1n), upper: int8(5n), lowerInclusive: true, upperInclusive: false } })
  // @ts-expect-error a present bound states its inclusivity
  await insertBooking(db, { id: id(7), seats: { empty: false, lower: { value: int8(1n) }, upper: null } })
  // @ts-expect-error a bound is an int8, not a bare bigint
  await insertBooking(db, { id: id(8), seats: { empty: false, lower: { value: 1n, inclusive: true }, upper: null } })
  await insertBooking(db, { id: id(2), seats: { empty: true } })
  // @ts-expect-error range text is not the public value
  await insertBooking(db, { id: id(3), seats: '[1,5)' })
  // @ts-expect-error a non-empty range needs its bounds
  await insertBooking(db, { id: id(4), seats: { empty: false } })
  evaluatePublicBookingChecks({ seats: { empty: true } })
  const stored: Booking['select']['seats'] = { empty: true }
  void stored
  const read = await getBooking(db, { id: id(1) })
  if (!read.ok) return undefined
  const row = read.value
  return row && !row.seats.empty ? (row.seats.lower?.value ?? null) : undefined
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
      outcome(async () => insertBooking!(await queryable(calls), { id: 1, seats: value })),
    )
    expect({ local, calls: calls.count }).toEqual({
      local: server,
      calls: server === 'accepted' ? 1 : 0,
    })
    const { moveBooking } = await load('MoveBooking')
    const moved = { count: 0 }
    await expect(
      outcome(async () => moveBooking!(await queryable(moved), { id: 99, seats: value })),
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
      expect(await insertBooking!(await queryable(calls), { id, seats })).toEqual({
        ok: true,
        value: undefined,
      })
    for (const [id, seats] of [
      [7, range('[1,11)')],
      [8, { empty: true }],
      [9, range('(,6)')],
    ] as const)
      expect(await getBooking!(await queryable(calls), { id })).toEqual({
        ok: true,
        value: { id, seats },
      })
  })

  it('evaluates the schema-level CHECK API on public values', async () => {
    const checks = evaluating(await import(join(root, 'generated/schema/public/checks.ts'))) as {
      evaluatePublicBookingChecks: (row: object) => { constraint: string; result: unknown }[]
    }
    expect(checks.evaluatePublicBookingChecks({ seats: range('(0,100]') })).toMatchObject([
      { constraint: 'bounded_seats', result: { ok: true, value: false } },
    ])
    expect(checks.evaluatePublicBookingChecks({ seats: range('[0,100)') })).toMatchObject([
      { constraint: 'bounded_seats', result: { ok: true, value: true } },
    ])
    expect(checks.evaluatePublicBookingChecks({})).toMatchObject([
      {
        constraint: 'bounded_seats',
        result: { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      },
    ])
    expect(() => checks.evaluatePublicBookingChecks({ seats: '[0,100)' })).toThrow(TypeError)
    // A bound is null when unbounded or a value with its inclusivity; anything else is malformed.
    for (const seats of malformed)
      expect(
        () => checks.evaluatePublicBookingChecks({ seats }),
        JSON.stringify(seats, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item)),
      ).toThrow(TypeError)
    expect(
      await readFile(join(root, 'generated/types/booking/InsertBooking.ts'), 'utf8'),
    ).not.toContain('unknown')
  })
})
