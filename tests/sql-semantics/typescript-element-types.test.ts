import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import type * as pgTypes from '../../packages/runtime/src/pg/index.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import { domainMade } from '../support/typescript-domains.js'
import { buildProject, settingsOf } from '../support/declared-settings.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { succeeding } from './query-results.js'

// The constants a project's schema module has of its own types, which arrays of them are made with.

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const declared = {
  clientEncoding: 'UTF8',
  serverEncoding: 'UTF8',
  arrayNulls: true,
  dateStyle: { format: 'ISO', order: 'MDY' },
} as const
const settings = settingsOf(declared)

const schema = `CREATE TYPE level AS ENUM ('low', 'mid', 'high', 'a "b"');
CREATE DOMAIN positive AS integer CONSTRAINT above CHECK (VALUE > 0);
CREATE DOMAIN digit AS positive NOT NULL CONSTRAINT below CHECK (VALUE < 10);
CREATE DOMAIN amount AS numeric(6, 2) CHECK (VALUE >= 0);
CREATE DOMAIN label AS text COLLATE "C" CHECK (VALUE <> '');
CREATE DOMAIN corner AS box;
CREATE TYPE pair AS (n digit, "a word" text, at date);
CREATE TYPE span AS RANGE (subtype = numeric);
CREATE TYPE "Odd Name" AS ENUM ('x');
CREATE TABLE things (
  id integer PRIMARY KEY, levels level[], digits digit[], amounts amount[], labels label[],
  corners corner[], pairs pair[], spans span[], multi span_multirange[], odd "Odd Name"[]
);
`
const columns = [
  'levels',
  'digits',
  'amounts',
  'labels',
  'corners',
  'pairs',
  'spans',
  'multi',
  'odd',
] as const
const queries = `-- name: Insert :exec
INSERT INTO things (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: Read :one
SELECT ${columns.join(', ')} FROM things WHERE id = @id;
`

type ElementType = pgTypes.ElementType<unknown, unknown>
let root: string
let db: PGlite
let runtime: Record<string, (...args: unknown[]) => Promise<unknown>>
let queryable: unknown
let app: Record<string, never>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-element-types-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/things.sql'), queries)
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
  const built = await buildProject({ baseDirectory: root, settings: declared })
  expect(built.state.diagnostics).toEqual([])
  const exported = {}
  for (const name of ['Insert', 'Read'])
    Object.assign(exported, await import(join(root, `generated/runtime/things/${name}.ts`)))
  runtime = succeeding(exported)
  app = (await import(join(root, 'generated/schema/public/types.ts'))) as typeof app
  const helpers = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: unknown): unknown
  }
  db = new PGlite()
  await db.exec(schema)
  queryable = helpers.fromPglite(db)
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

const array = (type: ElementType, list: readonly unknown[]) =>
  pg.array(settings, type, list as never)

const level = (text: string) =>
  pg.must((app['parseLevel'] as unknown as (text: string) => Result<unknown, SqlError>)(text))
const day = () => pg.must(pg.date(2024, 2, 29))
const number = (text: string) => pg.must(pg.numeric(text))
const box = (x: number) => pg.box(pg.point(x, x), pg.point(0, 0))
const span = (lower: string, upper: string): unknown =>
  pg.must((app['span'] as unknown as typeof pg.numrange)(number(lower), number(upper)))
const spans = (...ranges: readonly unknown[]): unknown =>
  (app['spanMultirange'] as unknown as typeof pg.nummultirange)(ranges as never)
// A field of a domain is refused where it is made.
const pair = (fields: { readonly n: number | null; readonly [field: string]: unknown }) => {
  const digit = fields.n === null ? undefined : domainMade(app, 'digit', fields.n, settings)
  if (digit && !digit.ok) return digit
  return (
    app['pair'] as unknown as (settings: Settings, fields: object) => Result<unknown, SqlError>
  )(settings, fields)
}
const rows = () => ({
  levels: array(app['levelType']!, [level('high'), null, level('a "b"')]),
  digits: array(app['digitType']!, [1, 9]),
  amounts: array(app['amountType']!, [number('1.50'), null]),
  labels: array(app['labelType']!, ['NULL', 'é', 'a,b']),
  corners: array(app['cornerType']!, [box(1), null, box(2)]),
  pairs: array(app['pairType']!, [
    pg.must(pair({ n: 3, 'a word': 'a (b), "c"', at: day() })),
    pg.must(pair({ n: 4, 'a word': null, at: null })),
    null,
  ]),
  spans: array(app['spanType']!, [span('1.5', '3'), app['spanEmpty']!, null]),
  multi: array(app['spanMultirangeType']!, [spans(span('5', '6'), span('1', '2')), spans()]),
  odd: array(app['oddNameType']!, [(app['oddName'] as unknown as { x: unknown }).x]),
})

describe("the constants of a project's types", () => {
  it('make arrays the server stores and gives back, whose text is its own', async () => {
    const made = Object.fromEntries(
      Object.entries(rows()).map(([name, value]) => [name, pg.must(value)]),
    )
    await runtime['insert']!(queryable, { id: 1, ...made })
    const stored = (
      await db.query<Record<string, string>>(
        `SELECT ${columns.map((name) => `${name}::text`).join(', ')} FROM things WHERE id = 1`,
      )
    ).rows[0]!
    const read = (await runtime['read']!(queryable, { id: 1 })) as Record<
      string,
      pgTypes.PgArray<unknown, 1>
    >
    for (const name of columns) {
      expect(String(made[name]), `${name} made`).toBe(stored[name])
      expect(String(read[name]), `${name} read`).toBe(stored[name])
      // Written anew of the parts it holds.
      read[name]!.toList()
      expect(String(read[name]), `${name} read into`).toBe(stored[name])
    }
    await runtime['insert']!(queryable, { ...read, id: 2 })
    expect(
      (await db.query(`SELECT count(DISTINCT (${columns.join(', ')})::text) AS n FROM things`))
        .rows,
    ).toEqual([{ n: 1 }])
  })

  it('refuse what the server refuses', async () => {
    for (const [type, list, text] of [
      ['level', ['none'], '{none}'],
      ['positive', [0], '{0}'],
      ['positive', [2147483648], '{2147483648}'],
      // A label is refused where it is read.
      // The constraints of the domain beneath are checked first.
      ['digit', [0], '{0}'],
      ['digit', [10], '{10}'],
      ['digit', [1, null], '{1,NULL}'],
      ['label', ['a', ''], '{a,""}'],
      // A composite is refused where it is made.
      ['pair', [{ n: 11, 'a word': null, at: null }], '{"(11,,)"}'],
      ['pair', [{ n: null, 'a word': null, at: null }], '{"(,,)"}'],
    ] as const) {
      const parse = (value: unknown) =>
        (app['parseLevel'] as unknown as (value: unknown) => unknown)(value)
      // An element of a domain is refused where it is made, and a NULL by the array.
      const elements = () => {
        const present = (list as readonly unknown[]).filter((element) => element !== null)
        return (
          present
            .map((element) => domainMade(app, type, element, settings))
            .find((element) => !element.ok) ?? array(app[`${type}Type`]!, list)
        )
      }
      const made = (
        type === 'pair' ? pair(list[0]) : type === 'level' ? parse(list[0]) : elements()
      ) as {
        ok: boolean
        error: SqlError
      }
      const refused = await db.query(`SELECT $1::${type}[]`, [text]).then(
        () => 'taken',
        // The server names no constraint where a domain holds no NULL, whose checks call it NOT NULL.
        ({ code, constraint }: { code: string; constraint?: string }) =>
          `${code} ${constraint ?? (code === '23502' ? 'NOT NULL' : '')}`,
      )
      expect(
        [type, text, made.ok ? 'taken' : `${made.error.code} ${made.error.constraint ?? ''}`],
        text,
      ).toEqual([type, text, refused])
    }
    expect(array(app['positiveType']!, [1, null]).ok).toBe(true)
  })

  it('compare the elements of an array as the server does', async () => {
    const cases = {
      level: ['{low}', '{high}', '{mid,low}', '{NULL}'],
      positive: ['{1}', '{2}', '{1,2}'],
      label: ['{a}', '{B}', '{é}'],
    }
    for (const [name, texts] of Object.entries(cases)) {
      const type = app[`${name}Type`]! as typeof pg.int4Type
      const values = texts.map((text) => pg.must(pg.parseArray(settings, type, text)))
      for (const [left, a] of values.entries())
        for (const [right, b] of values.entries()) {
          const { order } = (
            await db.query<{ order: number }>(
              `SELECT btarraycmp($1::${name}[], $2::${name}[]) AS order`,
              [texts[left], texts[right]],
            )
          ).rows[0]!
          const shown = `${name} ${texts[left]} ${texts[right]}`
          expect([shown, pg.arrayCompare(type, a, b)]).toEqual([shown, Math.sign(order)])
          expect([shown, pg.arrayEquals(type, a, b)]).toEqual([shown, order === 0])
          expect([shown, pg.arrayKey(type, a) === pg.arrayKey(type, b)]).toEqual([
            shown,
            order === 0,
          ])
        }
    }
  })

  it('type the arrays they make as the columns hold them', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as pg from '@pgsid/runtime/pg'
import type { Settings } from '@pgsid/runtime'
import * as app from './generated/schema/public/index.js'
declare const settings: Settings
type Thing = app.Things['select']
const levels: Thing['levels'] = pg.must(pg.array(settings, app.levelType, [app.level.low, null]))
const digits: Thing['digits'] = pg.must(pg.array(settings, app.digitType, [pg.must(app.digit(1))]))
const pairs: Thing['pairs'] = pg.must(pg.array(settings, app.pairType, []))
const spans: Thing['spans'] = pg.must(pg.array(settings, app.spanType, [app.spanEmpty]))
const multi: Thing['multi'] = pg.must(pg.array(settings, app.spanMultirangeType, [app.spanMultirange([])]))
const made: app.Span = pg.must(app.span(null, pg.must(pg.numeric('1.5')), '(]'))
const read: app.SpanMultirange = pg.must(app.parseSpanMultirange('{[1,2)}'))
// @ts-expect-error a label of another enum
pg.array(settings, app.levelType, [app.oddName.x])
// @ts-expect-error a label's text
pg.array(settings, app.levelType, ['low'])
// @ts-expect-error a number its constructor did not make a digit of
pg.array(settings, app.digitType, [1])
// @ts-expect-error an array of integers is none of a domain over them
const wrong: Thing['digits'] = pg.must(pg.array(pg.int4Type, [1]))
// @ts-expect-error a range type over the same subtype is another
const other: app.Span = pg.numrangeEmpty
void [levels, digits, pairs, spans, multi, made, read, wrong, other]
`,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)
})
