import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import { servePglite } from '../support/pglite-server.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { acceptedNumeric, succeeding } from './query-results.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf, arraysOf, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf, rangeOf } from '../support/typescript-ranges.js'

const schema = `CREATE TYPE textrange AS RANGE (subtype = text, collation = "C");
CREATE TYPE floatrange AS RANGE (subtype = float8);
CREATE DOMAIN shortspan AS int4range CHECK (upper(VALUE) - lower(VALUE) < 100);
CREATE TABLE spans (
  id integer PRIMARY KEY, small int4range, wide int8range, exact numrange, days daterange,
  local tsrange, instant tstzrange, words textrange, fractions floatrange, bounded shortspan,
  smalls int4multirange, instants tstzmultirange, wordsets textmultirange, list int4range[]
);
`
const columns =
  'id, small, wide, exact, days, local, instant, words, fractions, bounded, smalls, instants, wordsets, list'
const queries = `-- name: InsertSpan :exec
INSERT INTO spans (${columns}) VALUES (@id, @small, @wide, @exact, @days, @local, @instant, @words, @fractions, @bounded, @smalls, @instants, @wordsets, @list);
-- name: GetSpan :one
SELECT ${columns} FROM spans WHERE id = @id;
-- name: Canonical :one
SELECT int4range(1, 5, '[]') AS small, daterange('2026-01-01', '2026-01-31', '[]') AS days, '{[1,3),[2,6),[8,9)}'::int4multirange AS smalls;
`

// A null bound is unbounded and has no inclusivity; the flags apply only to present bounds.
const span = <T>(
  lower: T | null,
  upper: T | null,
  lowerInclusive = true,
  upperInclusive = false,
) => ({
  empty: false as const,
  lower: lower === null ? null : { value: lower, inclusive: lowerInclusive },
  upper: upper === null ? null : { value: upper, inclusive: upperInclusive },
})
const empty = { empty: true as const }
const tricky = 'a "quoted", \\ value (with) [brackets]'
let numeric: (value: string) => { toString(): string }
let date: (text: string) => { toString(): string }
let timestamp: Awaited<ReturnType<typeof publicValueConstructors>>['timestamp']
let timestamptz: typeof timestamp
// Every value is already in the canonical form the server stores, so it reads back unchanged.
// Numerics, dates and timestamps are values of their modules, built once those are loaded.
const rows = () => [
  {
    id: 1,
    small: span(1, 10),
    wide: span(-9223372036854775808n, null, true, false),
    exact: span(numeric('1.5'), numeric('2.50'), true, true),
    days: span(date('2026-01-01'), date('2026-02-01')),
    local: span(timestamp('-infinity'), timestamp(1n), false, true),
    instant: span(null, timestamptz(0n), false, false),
    words: span('', tricky, true, true),
    fractions: span(-0.5, Number.POSITIVE_INFINITY, false, false),
    bounded: span(5, 50),
    smalls: [span(1, 3), span(5, 8)],
    instants: [span(timestamptz('-infinity'), timestamptz(0n), false, false)],
    wordsets: [span('', 'b', true, false), span(`z ${tricky}`, null, false, false)],
    list: [span(1, 2), null, empty],
  },
  {
    id: 2,
    small: empty,
    wide: empty,
    exact: span(null, null, false, false),
    days: empty,
    local: empty,
    instant: span(timestamptz(-1n), timestamptz('infinity'), true, false),
    words: span(null, 'NULL', false, false),
    fractions: empty,
    bounded: null,
    smalls: [],
    instants: [],
    wordsets: [],
    list: [],
  },
  {
    id: 3,
    small: null,
    wide: null,
    exact: null,
    days: null,
    local: null,
    instant: null,
    words: null,
    fractions: null,
    bounded: null,
    smalls: null,
    instants: null,
    wordsets: null,
    list: null,
  },
]
const arrays = <Row extends object>(row: Row): Row =>
  arraysOf(row, { smalls: 0, instants: 0, wordsets: 0 })
// A numeric, a date and a timestamp have no fields of their own to compare, so each is compared by
// its class and text.
const comparable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(comparable)
    : value === null || typeof value !== 'object'
      ? value
      : value.constructor === Object
        ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, comparable(item)]))
        : `${value.constructor.name} ${String(value)}`

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
let client: pg.Client
let runtime: Record<string, (...args: unknown[]) => Promise<unknown>>
let helpers: { fromPg(client: unknown): unknown; fromPglite(db: unknown): unknown }

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-range-codecs-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/spans.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const exported = {}
  for (const name of ['InsertSpan', 'GetSpan', 'Canonical'])
    Object.assign(exported, await import(join(root, `generated/runtime/spans/${name}.ts`)))
  runtime = succeeding(exported)
  helpers = (await import(typescriptRuntimeModule('queryable'))) as typeof helpers
  numeric = acceptedNumeric(
    (
      (await import(typescriptRuntimeModule('pg/numeric'))) as {
        numeric: Parameters<typeof acceptedNumeric<ReturnType<typeof numeric>>>[0]
      }
    ).numeric,
  )
  ;({ date, timestamp, timestamptz } = await publicValueConstructors())
  db = new PGlite()
  await db.exec(schema)
  server = await servePglite(db)
  client = new pg.Client({
    host: '127.0.0.1',
    port: server.port,
    user: 'postgres',
    database: 'postgres',
  })
  await client.connect()
}, 300_000)
afterAll(async () => {
  await client?.end()
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

describe('TypeScript range codecs', () => {
  it('compiles the generated range runtime under strict settings', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import type { GetSpanRow } from './generated/types/spans/GetSpan.js'
import * as pg from '@pgsid/runtime/pg'
declare function expectType<T>(value: T): void
declare const row: GetSpanRow
expectType<pg.Range<pg.Int4, 'int4range'> | null>(row.small)
expectType<pg.Int4Range | null>(row.small)
expectType<pg.Int8Range | null>(row.wide)
expectType<pg.Range<string, 'public.textrange'> | null>(row.words)
expectType<pg.Int4Multirange | null>(row.smalls)
expectType<pg.Multirange<string, 'public.textrange'> | null>(row.wordsets)
expectType<pg.PgArray<pg.Int4Range, 1> | null>(row.list)
expectType<pg.Int4 | null | undefined>(row.small?.lower)
const small: GetSpanRow['small'] = pg.must(pg.int4range(1, null, '[]'))
const smalls: GetSpanRow['smalls'] = pg.int4multirange([pg.must(pg.int4range(1, 2))])
// @ts-expect-error a range over another subtype
const wide: GetSpanRow['small'] = pg.must(pg.int8range(1n, 2n))
// @ts-expect-error a range type of another name
const other: pg.Range<pg.Int4, 'public.span'> = pg.must(pg.int4range(1, 2))
// @ts-expect-error a range is made by its constructor
const plain: GetSpanRow['small'] = { empty: true }
// @ts-expect-error a multirange is no list
const listed: GetSpanRow['smalls'] = [pg.int4rangeEmpty]
// @ts-expect-error the flags are one of four
pg.int4range(1, 2, '[')
// @ts-expect-error a bound is absent as null
pg.int4range(1)
// @ts-expect-error the class has no public constructor
new pg.Range()
void [small, smalls, wide, other, plain, listed]
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(
      strictestDiagnostics([
        ...['InsertSpan', 'GetSpan', 'Canonical'].map((name) =>
          join(root, `generated/runtime/spans/${name}.ts`),
        ),
        join(root, 'usage.ts'),
      ]),
    ).toEqual([])
  }, 120_000)

  it.each([
    ['PGlite', () => helpers.fromPglite(db)],
    ['node-postgres', () => helpers.fromPg(client)],
  ] as const)(
    'round-trips ranges, multiranges and range arrays through %s',
    async (_name, connect) => {
      const queryable = await connected(connect())
      await db.exec('BEGIN')
      try {
        for (const row of rows()) await runtime['insertSpan']!(queryable, arrays(row))
        for (const row of rows())
          expect(comparable(listsOf(await runtime['getSpan']!(queryable, { id: row.id })))).toEqual(
            comparable(row),
          )
        expect(
          (await db.query<{ words: string }>('SELECT words::text AS words FROM spans WHERE id = 2'))
            .rows[0]!.words,
        ).toBe('(,NULL)')
      } finally {
        await db.exec('ROLLBACK')
      }
    },
  )

  it('reads the server canonical form of discrete ranges and multiranges', async () => {
    const read = await runtime['canonical']!(await connected(helpers.fromPglite(db)))
    expect(comparable(listsOf(read))).toEqual(
      comparable({
        small: span(1, 6),
        days: span(date('2026-01-01'), date('2026-02-01')),
        smalls: [span(1, 6), span(8, 9)],
      }),
    )
  })

  it('rejects malformed range parameters', async () => {
    const queryable = await connected(helpers.fromPglite(db))
    const plain = [
      ['small', '[1,2)'],
      ['small', span(1, 2)],
      ['small', empty],
      ['smalls', [span(1, 2)]],
      ['smalls', []],
      ['smalls', rangeOf(span(1, 2))],
      ['small', multirangeOf([span(1, 2)])],
      ['small', { empty: false, lower: 1, upper: 2 }],
      ['small', { lower: 1, upper: 2, lowerInclusive: true, upperInclusive: false }],
      ['small', { empty: false, lower: 1, upper: 2, lowerInclusive: true, upperInclusive: false }],
      [
        'small',
        { empty: false, lower: null, upper: 2, lowerInclusive: false, upperInclusive: false },
      ],
      ['small', { lower: { value: 1, inclusive: true }, upper: { value: 2, inclusive: false } }],
      ['small', { empty: false, lower: { value: 1, inclusive: true } }],
      ['small', { empty: false, lower: { value: null, inclusive: true }, upper: null }],
      ['small', { empty: false, lower: null, upper: { inclusive: false } }],
      ['small', { empty: false, lower: { value: 1 }, upper: null }],
      ['small', { empty: false, lower: { value: 1, inclusive: 'true' }, upper: null }],
      ['smalls', span(1, 2)],
      // A bound no value of its type, in a range that is one.
      ['small', rangeOf(span(1.5, 2))],
      ['wide', rangeOf(span(1, 2))],
      ['smalls', multirangeOf([span(1, 2), span('3', null)])],
      ['list', arrayOf([span(1, 2), span('1', null)])],
      // A numeric bound is a numeric value, not its text.
      ['exact', rangeOf(span('1.5', '2.50'))],
    ] as const
    for (const [column, value] of plain)
      await expect(
        runtime['insertSpan']!(queryable, { ...rows()[2], id: 9, [column]: value }),
      ).rejects.toThrow(new RegExp(`Parameter ${column} holds a malformed`, 'u'))
  })
})
