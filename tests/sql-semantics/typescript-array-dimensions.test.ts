import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import type * as pgTypes from '../../packages/runtime/src/pg/index.js'
import { buildProject, settingsOf } from '../support/declared-settings.js'
import { serverCheckResults } from '../support/check-server-results.js'
import { succeeding } from './query-results.js'
import { evaluating } from './check-evaluations.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicValueConstructors, type PublicJson } from './public-value-constructors.js'
import { arrayOf, listsOf } from '../support/typescript-arrays.js'
import { multirangeOf } from '../support/typescript-ranges.js'

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const settings = settingsOf({ serverEncoding: 'UTF8', arrayNulls: true })

const schema = `CREATE DOMAIN ints AS integer[];
-- @check array_ndims(VALUE) = 2
CREATE DOMAIN matrix AS integer[];
CREATE DOMAIN layers AS integer[] CONSTRAINT layered CHECK (array_ndims(VALUE) IN (1, 2));
CREATE TABLE plots (id integer PRIMARY KEY, m matrix, l layers, many matrix[]);
CREATE TABLE grids (
  id integer PRIMARY KEY, plain integer[],
  matrix integer[], -- @check array_ndims(matrix) = 2
  flexible integer[], -- @check array_ndims(flexible) IN (1, 2)
  nested ints[],
  spans int4multirange[], docs jsonb[], days date[], boxes box[], labels text[], floats float8[],
  CONSTRAINT matrix_rows CHECK (array_length(matrix, 1) <= 3),
  CONSTRAINT flexible_size CHECK (cardinality(flexible) < 4),
  CONSTRAINT nested_count CHECK (cardinality(nested) <= 2),
  CONSTRAINT spans_count CHECK (cardinality(spans) <= 2)
);
`
const queries = `-- name: InsertGrid :exec
INSERT INTO grids (id, plain, matrix, flexible, nested, spans, docs)
VALUES (@id, @plain, @matrix, @flexible, @nested, @spans, @docs);
-- name: UpdateOthers :exec
UPDATE grids SET plain = @plain, days = @days, boxes = @boxes, labels = @labels, floats = @floats
WHERE id = @id;
-- name: GetOthers :one
SELECT plain, days, boxes, labels, floats FROM grids WHERE id = @id;
-- name: GetGrid :one
SELECT id, plain, matrix, flexible, nested, spans, docs FROM grids WHERE id = @id;
-- name: AddPlot :exec
INSERT INTO plots (id, m, l, many) VALUES (@id, @m, @l, @many);
-- name: GetPlot :one
SELECT m, l, many, m::integer[] AS beneath, l[1:1] AS sliced FROM plots WHERE id = @id;
-- name: GetMixed :one
SELECT CASE WHEN @two::boolean THEN matrix ELSE plain END AS mixed FROM grids WHERE id = @id;
`

const span = (lower: number, upper: number) => ({
  empty: false,
  lower: { value: lower, inclusive: true },
  upper: { value: upper, inclusive: false },
})
type Json = PublicJson
let json: (value: unknown) => Json
// An array's element may itself be an array, of a domain over one, or a multirange. A JSON element
// is a container, even of a JSON array.
const full = () => ({
  id: 1,
  plain: arrayOf([1, null]),
  matrix: arrayOf(
    [
      [1, 2],
      [3, null],
    ],
    2,
  ),
  flexible: arrayOf([[1], [2]], 2),
  nested: arrayOf([arrayOf([1, 2]), null]),
  spans: arrayOf([multirangeOf([span(1, 3), span(5, 7)]), multirangeOf([])]),
  // A JSON null element is a container, apart from a NULL element.
  docs: arrayOf([json([1, 2]), json({ a: [3] }), json('text'), json(null), null]),
})
const none = arrayOf([])
const empty = {
  id: 2,
  plain: none,
  matrix: none,
  flexible: none,
  nested: none,
  spans: none,
  docs: none,
}

let root: string
let db: PGlite
let runtime: Record<string, (...args: unknown[]) => Promise<unknown>>
let queryable: unknown
let checks: { evaluatePublicGridsChecks(row: object): { constraint: string; result: unknown }[] }

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-array-dimensions-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/grids.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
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
  const built = await buildProject({
    baseDirectory: root,
    settings: {
      arrayNulls: true,
      serverEncoding: 'UTF8',
      dateStyle: { format: 'ISO', order: 'MDY' },
    },
  })
  expect(built.state.diagnostics).toEqual([])
  const exported = {}
  for (const name of [
    'InsertGrid',
    'GetGrid',
    'GetMixed',
    'UpdateOthers',
    'GetOthers',
    'AddPlot',
    'GetPlot',
  ])
    Object.assign(exported, await import(join(root, `generated/runtime/grids/${name}.ts`)))
  runtime = succeeding(exported)
  const helpers = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: unknown): unknown
  }
  json = (await publicValueConstructors()).jsonb
  checks = evaluating(
    await import(join(root, 'generated/schema/public/checks.ts')),
  ) as typeof checks
  db = new PGlite()
  await db.exec(schema)
  queryable = helpers.fromPglite(db)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

describe('TypeScript array dimensions', () => {
  it('types an array by its declared dimension counts, of which several make a union', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import type { GetGridRow } from './generated/types/grids/GetGrid.js'
import type { GetMixedRow } from './generated/types/grids/GetMixed.js'
import type * as pg from '@pgsid/runtime/pg'
declare function expectType<T>(value: T): void
declare const row: GetGridRow
expectType<pg.PgArray<pg.Int4, 1> | null>(row.plain)
expectType<(number | null)[][] | undefined>(row.matrix?.toList())
type Flexible = pg.PgArray<pg.Int4, 1> | pg.PgArray<pg.Int4, 2>
expectType<Flexible | null>(row.flexible)
expectType<Flexible | null>(({} as GetMixedRow).mixed)
expectType<pg.PgArray<pg.Jsonb, 1> | null>(row.docs)
declare const vector: pg.PgArray<pg.Int4, 1>
// @ts-expect-error A declared matrix is not a vector.
const matrix: GetGridRow['matrix'] = vector
void matrix
// @ts-expect-error A list is no array.
const docs: GetGridRow['docs'] = [[1, 2]]
void docs
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it('round-trips declared dimensions with elements that are lists and empty arrays', async () => {
    const sent = full()
    await db.exec('BEGIN')
    try {
      for (const row of [sent, empty]) await runtime['insertGrid']!(queryable, row)
      const row = (await runtime['getGrid']!(queryable, { id: 1 })) as Record<string, never>
      const { docs, ...read } = listsOf(row) as { docs: (Json | null)[] }
      const { docs: _docs, ...expected } = sent
      expect(read).toEqual(listsOf(expected))
      // JSON elements read back as the server's text of each element, parsed on demand.
      const texts = (
        await db.query<{ texts: (string | null)[] }>(
          `SELECT array(SELECT element::text FROM unnest(docs) WITH ORDINALITY AS u(element, n)
           ORDER BY n) AS texts FROM grids WHERE id = 1`,
        )
      ).rows[0]!.texts
      expect(texts).toEqual(['[1, 2]', '{"a": [3]}', '"text"', 'null', null])
      expect(docs.map((element) => element && String(element))).toEqual(texts)
      expect(docs.map((element) => element && element.value())).toEqual([
        { ok: true, value: [1, 2] },
        { ok: true, value: { a: [3] } },
        { ok: true, value: 'text' },
        { ok: true, value: null },
        null,
      ])
      expect(docs[3]).not.toBeNull()
      expect(docs[4]).toBeNull()
      // An empty array has no dimensions, whatever its column declares.
      const nothing = (await runtime['getGrid']!(queryable, { id: 2 })) as {
        flexible: { dimensionCount: number }
      }
      expect(nothing.flexible.dimensionCount).toBe(0)
      expect(listsOf(nothing)).toEqual(listsOf(empty))
      expect(
        (await db.query<{ text: string }>('SELECT nested::text AS text FROM grids WHERE id = 1'))
          .rows[0]!.text,
      ).toBe('{"{1,2}",NULL}')
      for (const two of [true, false]) {
        const { mixed } = (await runtime['getMixed']!(queryable, { id: 1, two })) as {
          mixed: { dimensionCount: number }
        }
        expect(mixed.dimensionCount).toBe(two ? 2 : 1)
        expect(listsOf(mixed)).toEqual(listsOf(two ? sent.matrix : sent.plain))
      }
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('sends an array it read as it was, lower bounds and elements included', async () => {
    await db.exec('BEGIN')
    try {
      await db.exec(`INSERT INTO grids (id, plain, days, boxes, labels, floats) VALUES
        (4, '[0:2]={10,NULL,30}', '{2024-02-29,infinity,NULL}', '{(1,1),(0,0);(2,2),(1,1)}',
         '{"NULL",NULL,"a \\"b\\"",""}', '{1e-7,-0,NaN,1e300}')`)
      const stored = async () =>
        (
          await db.query(
            `SELECT plain::text, days::text, boxes::text, labels::text, floats::text,
               array_lower(plain, 1) AS lower FROM grids WHERE id = 4`,
          )
        ).rows[0]
      const before = await stored()
      const read = async () =>
        (await runtime['getOthers']!(queryable, { id: 4 })) as Record<
          string,
          pgTypes.PgArray<unknown, 1>
        >
      const row = await read()
      await runtime['updateOthers']!(queryable, { ...row, id: 4 })
      expect(await stored()).toEqual(before)
      expect(before).toMatchObject({ lower: 0 })
      expect(row['plain']!.at(0)).toBe(10)
      expect(row['labels']!.toList()).toEqual(['NULL', null, 'a "b"', ''])
      // Its text is the server's, but for a style of the session.
      for (const name of ['plain', 'days', 'boxes', 'labels', 'floats'])
        expect(String(row[name]), name).toBe((before as Record<string, string>)[name])
      // An array made of the same parts is sent as the same value.
      const made = Object.fromEntries(
        Object.entries(row).map(([name, array]) => {
          const type = {
            plain: pg.int4Type,
            days: pg.dateType,
            boxes: pg.boxType,
            labels: pg.textType,
            floats: pg.float8Type,
          }[name] as never
          return [
            name,
            pg.must(
              pg.arrayOf(
                settings,
                type,
                array.dimensions as pgTypes.ArrayDimensions,
                array.toList() as never[],
              ),
            ),
          ]
        }),
      )
      await runtime['updateOthers']!(queryable, { ...made, id: 4 })
      expect(await stored()).toEqual(before)
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('compares arrays as the server does', async () => {
    const texts: Readonly<Record<string, readonly string[]>> = {
      int4: [
        '{1,2}',
        '[0:1]={1,2}',
        '{{1,2}}',
        '{{1},{2}}',
        '{1,2,3}',
        '{NULL}',
        '{1}',
        '{}',
        '{2}',
      ],
      numeric: ['{1.0}', '{1.00}', '{NaN}', '{Infinity}', '{-1,NULL}'],
      float8: ['{0}', '{-0}', '{NaN}', '{Infinity}', '{1e-7}'],
      text: ['{a}', '{A}', '{é}', '{"\u{10000}"}', '{"\uFFFF"}', '{NULL}', '{"NULL"}', '{a,b}'],
      bpchar: ['{"a  "}', '{a}', '{b}'],
      interval: ['{P1M}', '{P30D}', '{P31D}'],
      inet: ['{10.0.0.0/8}', '{10.0.0.1}', '{10.0.0.1/8}'],
      bool: ['{t}', '{f}', '{t,f}'],
      uuid: ['{00000000-0000-0000-0000-000000000001}', '{f0000000-0000-0000-0000-000000000001}'],
      bit: ['{101}', '{1011}', '{100}'],
      timestamptz: ['{2024-01-01T00:00:00Z}', '{2024-01-01T01:00:00+01:00}', '{infinity}'],
    }
    for (const [name, list] of Object.entries(texts)) {
      const type = (pg as unknown as Record<string, typeof pg.int4Type>)[`${name}Type`]!
      const collated = name === 'text' || name === 'bpchar'
      const values = list.map((text) =>
        pg.must(pg.parseArray(settings, type, text, ...(collated ? [pg.collationC] : []))),
      )
      for (const [left, a] of values.entries())
        for (const [right, b] of values.entries()) {
          const cast = (text: string) =>
            `'${text}'::pg_catalog."${name}"[]${collated ? ' COLLATE "C"' : ''}`
          const { equal, order } = (
            await db.query<{ equal: boolean; order: number }>(
              `SELECT ${cast(list[left]!)} = ${cast(list[right]!)} AS equal,
                 btarraycmp(${cast(list[left]!)}, ${cast(list[right]!)}) AS order`,
            )
          ).rows[0]!
          const shown = `${name} ${list[left]} ${list[right]}`
          expect([shown, pg.arrayEquals(type, a, b)]).toEqual([shown, equal])
          expect([shown, pg.arrayKey(type, a) === pg.arrayKey(type, b)]).toEqual([shown, equal])
          expect([shown, pg.arrayCompare(type, a, b)]).toEqual([shown, Math.sign(order)])
        }
    }
  })

  it('rejects values that do not have a declared dimension count', async () => {
    for (const [column, value] of [
      ['flexible', [1, 2]],
      ['flexible', arrayOf([[[1]]], 3)],
      ['matrix', arrayOf([1, 2])],
      ['plain', arrayOf([[1]], 2)],
      // A JSON element is sent only as a container.
      ['docs', arrayOf([[1, 2]])],
      ['docs', arrayOf([{ a: 1 }])],
      ['docs', arrayOf(['text'])],
    ] as const)
      await expect(
        runtime['insertGrid']!(queryable, { ...empty, id: 9, [column]: value }),
      ).rejects.toThrow(new RegExp(`(?:Parameter|CHECK input) ${column} holds a malformed`, 'u'))
    for (const row of [{ flexible: [1, 2] }, { matrix: arrayOf([1, 2]) }])
      expect(() => checks.evaluatePublicGridsChecks(row)).toThrow(TypeError)
  })

  it('fails loudly naming the note when the server returns other dimensions', async () => {
    await db.exec('BEGIN')
    try {
      await db.exec(`INSERT INTO grids (id, plain) VALUES (3, '{{1},{2}}')`)
      await expect(runtime['getGrid']!(queryable, { id: 3 })).rejects.toThrow(
        'The server returned an array of 2 dimensions where the default of one array dimension allows 1',
      )
      await db.exec(`UPDATE grids SET plain = NULL, matrix = '{1,2}' WHERE id = 3`)
      await expect(runtime['getGrid']!(queryable, { id: 3 })).rejects.toThrow(
        'the `-- @check array_ndims(…)` note or the CHECK of public.grids.matrix allows 2',
      )
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('gives a domain over an array the dimensions of its note or its CHECK', async () => {
    const types = (await import(join(root, 'generated/schema/public/types.ts'))) as {
      matrix(value: unknown): unknown
      matrixType: pgTypes.ElementType<unknown>
      layers(value: unknown): { value: unknown }
    }
    const m = types.matrix(arrayOf([[1, 2]], 2))
    const l = types.layers(arrayOf([[5], [6]], 2)).value
    const many = pg.must(pg.array(types.matrixType, [m, null]))
    await db.exec('BEGIN')
    try {
      await runtime['addPlot']!(queryable, { id: 1, m, l, many })
      expect(await runtime['getPlot']!(queryable, { id: 1 })).toEqual({
        m,
        l,
        many,
        beneath: m,
        sliced: arrayOf([[5]], 2),
      })
      await db.exec(`UPDATE plots SET m = '{1,2}'`)
      await expect(runtime['getPlot']!(queryable, { id: 1 })).rejects.toThrow(
        'the `-- @check array_ndims(VALUE)` note or the CHECK of domain public.matrix allows 2',
      )
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  it('checks elements and declared dimensions as the server does', async () => {
    const rows: {
      matrix?: number[][]
      flexible?: { dimensions: number; elements: unknown[] }
      nested?: number[][]
      spans?: ReturnType<typeof span>[][]
    }[] = [
      { matrix: [[1], [2], [3], [4]] },
      {
        flexible: {
          dimensions: 2,
          elements: [
            [1, 2],
            [3, 4],
          ],
        },
      },
      { flexible: { dimensions: 1, elements: [1, 2, 3] } },
      { nested: [[1, 2], [3]] },
      { nested: [[1], [2], [3]] },
      { spans: [[span(1, 2)], [], []] },
      { spans: [[span(1, 2)], [span(3, 4), span(4, 6)]] },
    ]
    for (const row of rows) {
      const text = {
        matrix: row.matrix
          ? JSON.stringify(row.matrix).replaceAll('[', '{').replaceAll(']', '}')
          : null,
        flexible: row.flexible
          ? JSON.stringify(row.flexible.elements).replaceAll('[', '{').replaceAll(']', '}')
          : null,
        nested: row.nested
          ? `{${row.nested.map((item) => `"{${item.join(',')}}"`).join(',')}}`
          : null,
        spans: row.spans
          ? `{${row.spans
              .map(
                (ranges) =>
                  `"{${ranges.map((range) => `[${range.lower.value},${range.upper.value})`).join(',')}}"`,
              )
              .join(',')}}`
          : null,
      }
      const server = await serverCheckResults(db, 'grids', text)
      const local = Object.fromEntries(
        checks
          .evaluatePublicGridsChecks({
            ...(row.matrix ? { matrix: arrayOf(row.matrix, 2) } : {}),
            ...(row.flexible
              ? { flexible: arrayOf(row.flexible.elements, row.flexible.dimensions) }
              : {}),
            ...(row.nested ? { nested: arrayOf(row.nested.map((item) => arrayOf(item))) } : {}),
            ...(row.spans
              ? { spans: arrayOf(row.spans.map((ranges) => multirangeOf(ranges))) }
              : {}),
          })
          .filter(({ constraint }) => constraint.startsWith(Object.keys(row)[0]!.slice(0, 4)))
          .map(({ constraint, result }) => [constraint, result]),
      )
      expect(Object.keys(local)).toHaveLength(1)
      expect(local).toEqual(
        Object.fromEntries(
          Object.keys(local).map((constraint) => [constraint, server[constraint]]),
        ),
      )
    }
  })
})
