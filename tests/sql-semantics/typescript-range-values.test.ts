import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type * as pgTypes from '../../packages/runtime/src/pg/index.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { connected } from '../support/connected.js'
import { buildProject } from '../../src/project-runtime.js'
import { settingsOf } from '../support/declared-settings.js'
import {
  multirangeTexts,
  rangeAnswers,
  rangeFixture,
  rangeTexts,
  type RangeAnswers,
} from '../support/range-cases.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import type { CheckResult } from '../support/check-server-results.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { evaluating } from './check-evaluations.js'

// Ranges and multiranges of PostgreSQL's types and of a project's own, held against the server's: what each
// refuses and stores, how it orders two, and what a query gives back of one it sent.

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')
const { UnansweredError } = (await import(
  typescriptRuntimeModule('unanswered')
)) as typeof import('../../packages/runtime/src/unanswered.js')
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: string) =>
  `pgsid_enc_probe_ranges_${process.pid}_${encoding.toLowerCase()}`
// The last database has the server's own default collation, which no order is implemented of.
const linguistic = 'linguistic'
const settingsIn = (encoding: Encoding): Settings =>
  settingsOf({ serverEncoding: encoding, defaultCollation: 'C' })

type AnyRange = pgTypes.Range<unknown, string>
type AnyMultirange = pgTypes.Multirange<unknown, string>
type RangeType = pgTypes.RangeType<unknown, string>
type Unchecked = pgTypes.UncheckedRange<string, 'public.textrange_u'>

const columns = {
  small: 'int4range',
  exact: 'numrange',
  days: 'daterange',
  local: 'tsrange',
  instant: 'tstzrange',
  floats: 'floatrange',
  bare: 'int4r2',
  words: 'textrange_c',
  smalls: 'int4multirange',
  instants: 'tstzmultirange',
  wordsets: 'textmultirange_c',
} as const
const names = Object.keys(columns) as (keyof typeof columns)[]
const schema = `${rangeFixture}CREATE TABLE held (
  id integer PRIMARY KEY, ${names.map((name) => `${name} ${columns[name]}`).join(', ')}
);
CREATE TABLE ordered (words textrange_d CHECK (words @> 'b'::text));
CREATE TABLE loose (id integer PRIMARY KEY, words textrange_u, wordsets textmultirange_u);
`
const queries = `-- name: InsertHeld :exec
INSERT INTO held (id, ${names.join(', ')}) VALUES (@id, ${names.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${names.join(', ')} FROM held WHERE id = @id;
-- name: InsertLoose :exec
INSERT INTO loose (id, words, wordsets) VALUES (@id, @words, @wordsets);
-- name: GetLoose :one
SELECT words, wordsets FROM loose WHERE id = @id;
-- name: Infinite :one
SELECT 'empty'::int4range AS nothing, '(,)'::tsrange AS everything;
`

let root: string
let app: Record<string, unknown>
let query: Record<string, (...args: unknown[]) => Promise<Result<unknown, SqlError>>>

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

describe.skipIf(!serverUrl)('ranges in TypeScript', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-ts-ranges-'))
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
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
    // Each range type only the server orders is reported, with the reason.
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([
      {
        code: 'unchecked-range-type',
        queryId: '<schema>',
        severity: 'info',
        message:
          'Range type public.textrange_u is unchecked: the order of the collation en_US is not implemented, so its values have no operators and are checked by the server alone',
      },
    ])
    app = (await import(join(root, 'generated/schema/public/types.ts'))) as typeof app
    query = {}
    for (const name of ['InsertHeld', 'GetHeld', 'InsertLoose', 'GetLoose', 'Infinite'])
      Object.assign(query, await import(join(root, `generated/runtime/held/${name}.ts`)))
    for (const [name, options] of [
      ...encodings.map((encoding) => [encoding, `ENCODING '${encoding}' LOCALE 'C'`] as const),
      [linguistic, `ENCODING 'UTF8' LOCALE 'en_US.utf8'`] as const,
    ]) {
      await over(async (client) => {
        await client.query(`CREATE DATABASE ${database(name)} ${options} TEMPLATE template0`)
      })
      // The collation of one type is of a UTF8 database alone.
      const usable = name === 'UTF8' || name === linguistic
      await over(
        (client) =>
          client.query(
            usable
              ? schema
              : rangeFixture
                  .split('\n')
                  .filter((line) => !line.includes('en_US'))
                  .join('\n'),
          ),
        database(name),
      )
    }
  }, 300_000)
  afterAll(async () => {
    for (const name of [...encodings, linguistic])
      await over((client) => client.query(`DROP DATABASE IF EXISTS ${database(name)} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  const constants = { ...pg } as unknown as Record<string, unknown>
  const typeOf = (name: string): unknown => {
    const constant = {
      int4r2: 'int4r2Type',
      floatrange: 'floatrangeType',
      textrange_c: 'textrangeCType',
      textrange_d: 'textrangeDType',
      int4multirange2: 'int4r2MultirangeType',
      textmultirange_c: 'textmultirangeCType',
    }[name]
    return constant ? app[constant] : constants[`${name}Type`]
  }

  const compared = async (
    client: Client,
    name: string,
    texts: readonly string[],
    settings: Settings,
  ) => {
    const answers: RangeAnswers = await rangeAnswers(client, name, texts)
    const type = typeOf(name) as RangeType
    const values: (AnyRange | AnyMultirange)[] = []
    const many = name.includes('multirange')
    for (const [index, text] of texts.entries()) {
      const answer = answers.stored[index]!
      const read = type.parse(text, settings) as Result<AnyRange, SqlError>
      const shown = `${name} ${text}`
      if ('refused' in answer) {
        expect([shown, read.ok ? String(read.value) : read.error.code]).toEqual([
          shown,
          answer.refused,
        ])
        if (!read.ok) expect([shown, read.error.message]).toEqual([shown, answer.message])
        continue
      }
      const value = pg.must(read)
      values.push(value)
      // The server reads the value's own text as what it stores for the text given.
      const { rows } = await client.query<{ text: string }>(
        `SELECT $1::${name === 'int4multirange2' ? 'int4r2_multirange' : name}::text AS text`,
        [String(value)],
      )
      expect([shown, rows[0]!.text]).toEqual([shown, answer.text])
      expect(JSON.stringify(value)).toBe(JSON.stringify(String(value)))
      expect(value.isEmpty).toBe(answer.text === (many ? '{}' : 'empty'))
      if (!many) {
        const range = value as AnyRange
        const flags = (range.lowerInclusive ? '[' : '(') + (range.upperInclusive ? ']' : ')')
        expect(answer.text === 'empty' ? '()' : answer.text.at(0)! + answer.text.at(-1)!).toBe(
          flags,
        )
      }
    }
    const [equals, compare, key] = many
      ? [pg.multirangeEquals, pg.multirangeCompare, pg.multirangeKey]
      : [pg.rangeEquals, pg.rangeCompare, pg.rangeKey]
    for (const [i, left] of values.entries())
      for (const [j, right] of values.entries()) {
        const shown = `${name} ${String(left)} ${String(right)}`
        const order = answers.order[i]![j]
        expect([shown, compare(type as never, left as never, right as never)]).toEqual([
          shown,
          order,
        ])
        expect([shown, equals(type as never, left as never, right as never)]).toEqual([
          shown,
          order === 0,
        ])
        expect([
          shown,
          key(type as never, left as never) === key(type as never, right as never),
        ]).toEqual([shown, order === 0])
      }
    return values.length
  }

  it('reads, prints and orders what the server does', async () => {
    await over(async (client) => {
      await client.query("SET TimeZone = 'UTC'")
      for (const [name, texts] of Object.entries({ ...rangeTexts, ...multirangeTexts }))
        expect(await compared(client, name, texts, settingsIn('UTF8')), name).toBeGreaterThan(2)
    }, database('UTF8'))
  }, 120_000)

  it.each(encodings)('orders text by code points in a database of %s', async (encoding) => {
    const settings = settingsIn(encoding)
    // What the server holds in each: a character past U+FFFF has no place in LATIN1.
    const texts = ['[e,)', '[é,)', '[z,é]', '(é,z)', '[e,é)', '[,é)']
    if (encoding !== 'LATIN1') texts.push('[\u{10000},)', '[\uffff,\u{10000}]', '[\u{10000},é]')
    await over(async (client) => {
      for (const name of ['textrange_c', 'textrange_d'])
        await compared(client, name, texts, settings)
    }, database(encoding))
  })

  it('gives back unchanged what it sent, and what the server gave', async () => {
    const settings = settingsIn('UTF8')
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      let id = 0
      const parse = (name: string, text: string) =>
        pg.must((typeOf(name) as RangeType).parse(text, settings)) as AnyRange
      const texts = (name: string): readonly string[] =>
        (rangeTexts[name] ?? multirangeTexts[name] ?? ['{[2026-01-01T00:00:00Z,infinity)}']).filter(
          (text) => (typeOf(name) as RangeType).parse(text, settings).ok,
        )
      const rows = Math.max(...names.map((name) => texts(columns[name]).length))
      for (; id < rows; id++) {
        const sent = Object.fromEntries(
          names.map((name) => {
            const all = texts(columns[name])
            return [name, id < all.length ? parse(columns[name], all[id]!) : null]
          }),
        )
        pg.must(await query['insertHeld']!(session, { id, ...sent }))
        // Whatever zone the session writes its moments in, they are the same ones.
        for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata']) {
          await client.query(`SET TimeZone = '${zone}'`)
          const back = pg.must(await query['getHeld']!(session, { id })) as typeof sent
          for (const name of names) {
            const [made, read] = [sent[name], back[name]]
            expect([id, zone, name, read && String(read)]).toEqual([
              id,
              zone,
              name,
              made && String(made),
            ])
            if (made) expect(made.isIdentical(read as never), `${id} ${name}`).toBe(true)
          }
          pg.must(await query['insertHeld']!(session, { ...back, id: 1000 + id }))
          const columnsText = `(${names.join(', ')})::text`
          const { rows: same } = await client.query<{ n: string }>(
            `SELECT count(DISTINCT ${columnsText}) AS n FROM held WHERE id IN ($1, $2)`,
            [id, 1000 + id],
          )
          expect(same).toEqual([{ n: '1' }])
          await client.query('DELETE FROM held WHERE id = $1', [1000 + id])
        }
      }
      const { nothing, everything } = pg.must(await query['infinite']!(session)) as Record<
        string,
        AnyRange
      >
      expect([String(nothing), nothing!.isEmpty, nothing!.lower]).toEqual(['empty', true, null])
      expect([String(everything), everything!.isEmpty, everything!.lower]).toEqual([
        '(,)',
        false,
        null,
      ])
    }, database('UTF8'))
  }, 120_000)

  it('leaves a type whose collation has no order here to the server', async () => {
    const settings = settingsIn('UTF8')
    const make = app['textrangeU'] as (
      settings: Settings,
      lower: string | null,
      upper: string | null,
      bounds?: pgTypes.RangeBounds,
    ) => Unchecked
    const reversed = make(settings, 'b', 'a', '[]')
    const nothing = make(settings, 'a', 'a', '()')
    expect([String(reversed), reversed.isEmpty]).toEqual(['[b,a]', false])
    expect([String(nothing), nothing.isEmpty, nothing.lower]).toEqual(['(a,a)', false, 'a'])
    expect(nothing.isIdentical(make(settings, 'a', 'a', '()'))).toBe(true)
    expect(nothing.isIdentical(make(settings, 'a', 'a', '(]'))).toBe(false)
    const parse = app['parseTextrangeU'] as (
      settings: Settings,
      text: string,
    ) => Result<Unchecked, SqlError>
    expect(String(pg.must(parse(settings, '["b",a]')))).toBe('[b,a]')
    expect(parse(settings, '[b,a')).toMatchObject({ ok: false, error: { code: '22P02' } })
    const sets = app['textmultirangeU'] as (ranges: readonly Unchecked[]) => unknown
    expect(String(sets([nothing, make(settings, 'a', 'b')]))).toBe('{(a,a),[a,b)}')
    for (const operation of [pg.rangeEquals, pg.rangeCompare])
      expect(() =>
        operation(app['textrangeUType'] as never, nothing as never, nothing as never),
      ).toThrow(TypeError)
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      expect(
        await query['insertLoose']!(session, { id: 1, words: reversed, wordsets: null }),
      ).toMatchObject({ ok: false, error: { code: '22000' } })
      pg.must(
        await query['insertLoose']!(session, {
          id: 1,
          words: nothing,
          wordsets: sets([make(settings, 'é', null), make(settings, 'a', 'b'), nothing]),
        }),
      )
      const back = pg.must(await query['getLoose']!(session, { id: 1 })) as Record<
        string,
        Unchecked
      >
      expect([String(back['words']), back['words']!.isEmpty]).toEqual(['empty', true])
      expect(String(back['wordsets'])).toBe('{[a,b),[é,)}')
    }, database('UTF8'))
  })

  it('reads a range of the default collation where only the server orders it, and orders none', async () => {
    await over(async (client) => {
      const { rows } = await client.query<{ text: string }>(
        `SELECT textrange_d('a', 'B')::text AS text`,
      )
      expect(rows).toEqual([{ text: '[a,B)' }])
    }, database(linguistic))
    const settings = settingsOf({ serverEncoding: 'UTF8' })
    const type = app['textrangeDType'] as RangeType
    // Its bounds are in the wrong order by code points and in the right one there.
    expect(() => type.parse('[a,B)', settings)).toThrow(UnansweredError)
    const { decodeRange } = (await import(
      typescriptRuntimeModule('range-codec')
    )) as typeof import('../../packages/runtime/src/range-codec.js')
    const read = (text: string) =>
      decodeRange(text, 'public.textrange_d', (item) => item, {
        collation: { name: 'default', isDefault: true, deterministic: true },
        settings,
      }) as unknown as AnyRange
    const [range, other] = [read('[a,B)'), read('[a,C)')]
    expect(String(range)).toBe('[a,B)')
    expect(pg.rangeEquals(type, range, read('[a,B)'))).toBe(true)
    expect(pg.rangeEquals(type, range, other)).toBe(false)
    expect(() => pg.rangeCompare(type, range, other)).toThrow(/collation/u)
    // A check that orders its bounds is the server's to decide, and is decided here where the default
    // collation is known.
    const checks = evaluating(
      await import(join(root, 'generated/schema/public/checks.ts')),
    ) as Record<
      string,
      (settings: Settings, row: object) => readonly { readonly result: CheckResult }[]
    >
    const decided = (under: Settings, words: unknown) =>
      checks['evaluatePublicOrderedChecks']!(under, { words }).map(({ result }) => result)
    for (let run = 0; run < 2; run++) {
      expect(decided(settings, range)).toEqual([
        { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      ])
      const known = settingsIn('UTF8')
      const [holds, lacks] = ['[a,c)', '[c,d)'].map((text) => pg.must(type.parse(text, known)))
      expect(decided(known, holds)).toEqual([{ ok: true, value: true }])
      expect(decided(known, lacks)).toEqual([{ ok: true, value: false }])
    }
  })

  it('has one type for each range type', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as pg from '@pgsid/runtime/pg'
import type { Settings } from '@pgsid/runtime'
import * as app from './generated/schema/public/index.js'
declare const settings: Settings
const own: app.Int4r2 = pg.must(app.int4r2(1, 5, '[]'))
const other: pg.Int4Range = pg.must(pg.int4range(1, 5))
// @ts-expect-error a range type over the same subtype is another
const wrong: pg.Int4Range = own
// @ts-expect-error and the other way
const reversed: app.Int4r2 = other
// @ts-expect-error in an operation too
pg.rangeEquals(pg.int4rangeType, own, other)
const order: -1 | 0 | 1 = pg.rangeCompare(app.int4r2Type, own, app.int4r2Empty)
const words: app.TextrangeC = pg.must(app.textrangeC(settings, 'a', null))
// @ts-expect-error text carries its server's encoding
app.textrangeC('a', null)
const loose: app.TextrangeU = app.textrangeU(settings, 'b', 'a', '[]')
const same: boolean = loose.isIdentical(loose)
// @ts-expect-error only the server orders its bounds
pg.rangeEquals(app.textrangeUType, loose, loose)
// @ts-expect-error
pg.rangeCompare(app.textrangeUType, loose, loose)
// @ts-expect-error
pg.rangeKey(app.textrangeUType, loose)
// @ts-expect-error an unchecked range is no checked one
const checked: pg.Range<string, 'public.textrange_u'> = loose
const sets: app.TextmultirangeU = app.textmultirangeU([loose])
// @ts-expect-error a multirange of an unchecked type has no operators
pg.multirangeCompare(app.textmultirangeUType, sets, sets)
const both: app.Int4r2Multirange = app.int4r2Multirange([own, app.int4r2Empty])
const bound: pg.Int4 | null = both.ranges[0]!.lower
void [wrong, reversed, order, words, same, checked, bound]
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)
})
