import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrderedElementType } from '../../packages/runtime/src/element-type.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import type { CheckResult } from '../support/check-server-results.js'
import { connected } from '../support/connected.js'
import { settingsOf } from '../support/declared-settings.js'
import {
  addedLabels,
  enumAnswers,
  enumFixture,
  enumLabels,
  enumNames,
  enumOrder,
  enumTexts,
  type EnumName,
} from '../support/enum-cases.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { evaluating } from './check-evaluations.js'

// The enums of a project's types, held against the server's: what each reads and refuses, how it orders two,
// what a query gives back of one it sent, and what becomes of a label the code was not generated with.

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_enums_ts_${process.pid}_${encoding.toLowerCase()}`
const settings: Settings = settingsOf({ serverEncoding: 'UTF8', arrayNulls: true } as never)

const schema = `${enumFixture}CREATE TABLE app.held (
  id integer PRIMARY KEY, level app.level, odd app.odd, one app.one, none app.none, other level,
  levels app.level[], span app.level_range, spans app.level_multirange, least app.least, pair app.pair
);
CREATE TABLE app.checked (
  lvl app.level CHECK (lvl >= 'mid'), cap app.level, CONSTRAINT capped CHECK (lvl <= cap)
);
`
const columns = [
  'level',
  'odd',
  'one',
  'none',
  'other',
  'levels',
  'span',
  'spans',
  'least',
  'pair',
] as const
const queries = `-- name: Insert :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: Get :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
${columns.map((name) => `-- name: Get${name[0]!.toUpperCase()}${name.slice(1)} :one\nSELECT ${name} FROM app.held WHERE id = @id;\n`).join('')}`

type Values = Readonly<Record<string, unknown>>
type Queries = Record<string, (...args: unknown[]) => Promise<Result<unknown, SqlError>>>

const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  const client = new Client({ connectionString: url.href })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

const generated = async (root: string, schemas: string) => {
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), schemas)
  await writeFile(join(root, 'queries/held.sql'), queries)
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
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
          queries: { types: generated/types, runtime: generated/runtime }
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([])
  const query: Queries = {}
  for (const name of ['', ...columns])
    Object.assign(
      query,
      await import(
        join(root, `generated/runtime/held/Get${name.slice(0, 1).toUpperCase()}${name.slice(1)}.ts`)
      ),
    )
  Object.assign(query, await import(join(root, 'generated/runtime/held/Insert.ts')))
  return {
    app: (await import(join(root, 'generated/schema/app/index.ts'))) as Values,
    main: (await import(join(root, 'generated/schema/public/index.ts'))) as Values,
    query,
  }
}

describe.skipIf(!serverUrl)('enums in TypeScript', () => {
  const roots: string[] = []
  let root: string
  let made: Awaited<ReturnType<typeof generated>>
  const project = async (): Promise<string> => {
    const path = await mkdtemp(join(tmpdir(), 'pgsid-ts-enums-'))
    roots.push(path)
    return path
  }
  beforeAll(async () => {
    root = await project()
    made = await generated(root, schema)
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), database(encoding))
    }
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    for (const path of roots) await rm(path, { recursive: true, force: true })
  })

  const own = (type: EnumName) => {
    const name = type.replace('app.', '')
    const from = type.startsWith('app.') ? made.app : made.main
    const pascal = name[0]!.toUpperCase() + name.slice(1)
    return {
      constants: from[name] as Readonly<Record<string, string>>,
      type: from[`${name}Type`] as OrderedElementType<string>,
      parse: from[`parse${pascal}`] as (text: string) => Result<string, SqlError>,
      compare: from[`${name}Compare`] as (left: string, right: string) => number,
    }
  }

  it.each(encodings)('reads and orders what the server does in %s', async (encoding) => {
    await over(async (client) => {
      for (const name of enumNames) {
        const { constants, type, parse, compare } = own(name)
        const labels: readonly string[] = enumLabels[name]
        expect(Reflect.ownKeys(constants).sort()).toEqual([...labels].sort())
        for (const label of labels) expect(constants[label]).toBe(label)
        const answers = await enumAnswers(client, name)
        for (const [index, text] of enumTexts(name).entries()) {
          const read = parse(text)
          expect([
            name,
            text,
            read.ok ? 'read' : { code: read.error.code, message: read.error.message },
          ]).toEqual([name, text, answers[index]])
          if (read.ok) expect(read.value).toBe(text)
          else expect(() => pg.must(parse(text))).toThrow(read.error)
        }
        const order = await enumOrder(client, name)
        expect(order.length).toBe(labels.length)
        for (const [i, left] of labels.entries())
          for (const [j, right] of labels.entries()) {
            const shown = [name, left, right]
            expect([...shown, compare(left, right)]).toEqual([...shown, order[i]![j]])
            expect([...shown, type.compare(left, right, undefined)]).toEqual([
              ...shown,
              order[i]![j],
            ])
            expect([...shown, type.equals(left, right)]).toEqual([...shown, order[i]![j] === 0])
            expect([...shown, type.key(left) === type.key(right)]).toEqual([...shown, i === j])
          }
        expect([...labels].sort().sort(compare)).toEqual(labels)
      }
    }, database(encoding))
  })

  it('has its labels alone on the object of its constants', () => {
    const { constants, compare, type } = own('app.odd')
    expect(Object.getPrototypeOf(constants)).toBeNull()
    expect(Object.isFrozen(constants)).toBe(true)
    expect('hasOwnProperty' in constants).toBe(false)
    expect(JSON.stringify(own('app.level').constants['mid'])).toBe('"mid"')
    // What is no label was forced past the type.
    expect(() => compare('nope', '')).toThrow(TypeError)
    expect(() => compare('', 'hasOwnProperty')).toThrow(TypeError)
    expect(() => type.check('nope', {})).toThrow(TypeError)
  })

  const label = (text: string) => own('app.level').constants[text]!
  const value = <T>(result: unknown): T => pg.must(result as Result<T, SqlError>)
  const make = (name: string, ...args: unknown[]): unknown =>
    (made.app[name] as (...args: unknown[]) => unknown)(...args)
  const array = (labels: readonly (string | null)[]): unknown =>
    value(pg.array(settings, own('app.level').type as never, labels as never))
  const row = (level: string | null, odd: string | null): Values => ({
    level,
    odd,
    one: '',
    none: null,
    other: own('level').constants['other'],
    levels: array([label('high'), null, label('low')]),
    span: value(make('levelRange', label('low'), label('high'))),
    spans: make('levelMultirange', [
      value(make('levelRange', label('high'), null)),
      value(make('levelRange', label('low'), label('mid'))),
    ]),
    least: label('high'),
    pair: value(
      ((result: unknown) =>
        typeof result === 'object' && result && 'ok' in result
          ? result
          : { ok: true, value: result })(make('pair', { one: level, many: array([label('mid')]) })),
    ),
  })
  const comparable = (values: Values): Values =>
    Object.fromEntries(
      Object.entries(values).map(([name, held]) => [
        name,
        ['levels', 'span', 'spans'].includes(name)
          ? String(held)
          : name === 'pair'
            ? (make('pairToString', held) as string)
            : held,
      ]),
    )

  it.each(encodings)('gives back unchanged what it sent in %s', async (encoding) => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const levels = [null, ...enumLabels['app.level']]
      for (const [id, odd] of [null, ...enumLabels['app.odd']].entries()) {
        const sent = row(levels[id % levels.length]!, odd)
        value(await made.query['insert']!(session, { id, ...sent }))
        const back = value<Values>(await made.query['get']!(session, { id }))
        expect(comparable(back)).toEqual(comparable(sent))
        expect(
          (await client.query('SELECT odd::text, level::text FROM app.held WHERE id = $1', [id]))
            .rows,
        ).toEqual([{ odd, level: sent['level'] }])
      }
      // A range's bounds are ordered as the type orders them.
      expect(make('levelRange', label('high'), label('low'))).toMatchObject({
        ok: false,
        error: { code: '22000' },
      })
      expect(make('levelRange', label('low'), label('high'))).toMatchObject({ ok: true })
      // What is no label is refused before anything is sent.
      await expect(
        made.query['insert']!(session, { id: 999, ...row(null, null), level: 'nope' }),
      ).rejects.toThrow(new TypeError('Parameter level holds a malformed app.level value'))
    }, database(encoding))
  })

  it('checks the label it holds', async () => {
    const checks = evaluating(await import(join(root, 'generated/schema/app/checks.ts'))) as Record<
      string,
      (settings: Settings, row: object) => readonly { readonly result: CheckResult }[]
    >
    const decided = (lvl: string, cap: string) =>
      checks['evaluateAppCheckedChecks']!(settings, { lvl: label(lvl), cap: label(cap) })
        .map(({ result }) => result.ok && result.value)
        .sort()
    expect(decided('mid', 'mid')).toEqual([true, true])
    expect(decided('high', 'mid')).toEqual([false, true])
    expect(decided('low', 'high')).toEqual([false, true])
    expect(decided('low', 'low')).toEqual([false, true])
  })

  it('reads no label its code was not generated with, and one it was as before', async () => {
    await over(async (client) => {
      await client.query('DELETE FROM app.held')
      await client.query(addedLabels)
      const session = await connected(fromPg(client as never))
      const stored: Readonly<Record<string, string>> = {
        level: "'top'",
        levels: "ARRAY['low', NULL, 'top']::app.level[]",
        span: "app.level_range('low', 'top')",
        spans:
          "app.level_multirange(app.level_range('low', 'lowmid'), app.level_range('high', 'top'))",
        least: "'top'",
        pair: "ROW('low', ARRAY['top']::app.level[])::app.pair",
      }
      for (const [index, [name, sql]] of Object.entries(stored).entries()) {
        const id = 1000 + index
        await client.query(`INSERT INTO app.held (id, ${name}) VALUES (${id}, ${sql})`)
        const read = made.query[`get${name[0]!.toUpperCase()}${name.slice(1)}`]!
        const outcome = await read(session, { id }).then(
          (result) => (result.ok ? 'read' : String(result.error.message)),
          (error: Error) => `thrown ${error.message}`,
        )
        expect([name, outcome]).toEqual([
          name,
          expect.stringMatching(/"(top|lowmid)" is not among the labels app\.level had .*again/u),
        ])
      }
      const sent = row(label('high'), null)
      value(await made.query['insert']!(session, { id: 2000, ...sent }))
      const back = value<Values>(await made.query['get']!(session, { id: 2000 }))
      expect(comparable(back)).toEqual(comparable(sent))
      const again = await generated(await project(), schema + addedLabels)
      const { levelCompare: compare } = again.app as { levelCompare(l: string, r: string): number }
      const all = ['low', 'lowmid', 'mid', 'high', 'top']
      for (const [i, left] of all.entries())
        for (const [j, right] of all.entries())
          expect([left, right, compare(left, right)]).toEqual([left, right, Math.sign(i - j)])
      expect(await again.query['getLevel']!(session, { id: 1000 })).toEqual({
        ok: true,
        value: { level: 'top' },
      })
    }, database('UTF8'))
  }, 180_000)

  it('has a type no text and no label of another enum is one of', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as app from './generated/schema/app/index.js'
import { level as other } from './generated/schema/public/index.js'
import * as pg from '@pgsid/runtime/pg'
const { level, mood } = app
export const take = (value: app.Level): string => {
  switch (value) {
    case 'low':
    case 'mid':
      return value satisfies app.Level.low | app.Level.mid
    case 'high':
      return JSON.stringify(value)
  }
  // @ts-expect-error texts do not exhaust an enum's members to the compiler, as constants do
  return value satisfies never
}
export const byConstant = (value: app.Level): string => {
  switch (value) {
    case level.low:
    case level.mid:
      return value satisfies app.Level.low | app.Level.mid
    case level.high:
      return value satisfies 'high'
    default:
      return value satisfies never
  }
}
take(level.mid)
declare const titles: Record<app.Level, string>
void titles[level.mid]
const text: string = level.high
const same: boolean = level.mid === pg.must(app.parseLevel('mid'))
const order: -1 | 0 | 1 = app.levelCompare(level.low, level.high)
const levels: app.Level[] = [level.high, level.low].sort(app.levelCompare)
const places = new Map<app.Level, number>([[level.low, 1]])
const odd: app.Odd[] = [app.odd[''], app.odd['with space'], app.odd.toString, app.odd.__proto__, app.odd.compare]
const none: never = null as unknown as app.None
// @ts-expect-error a label's text
take('mid')
// @ts-expect-error a label of another enum
take(mood.low)
// @ts-expect-error a label of an enum of one name in another schema
take(other.low)
// @ts-expect-error no label
void level.nope
// @ts-expect-error no label
void (level.mid === 'nope')
// @ts-expect-error the enum has no labels
void app.none.low
// @ts-expect-error the type has no value
void app.Level.low
// @ts-expect-error the constants are not assigned
level.low = level.high
void [text, same, order, levels, places, odd, none]
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)
})
