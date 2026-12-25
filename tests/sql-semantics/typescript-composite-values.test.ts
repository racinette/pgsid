import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AnyComposite } from '../../packages/runtime/src/composite.js'
import type { OrderedCompositeType } from '../../packages/runtime/src/element-type.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import type { CheckResult } from '../support/check-server-results.js'
import {
  compositeAnswers,
  compositeFixture,
  compositeTexts,
  orderedComposites,
} from '../support/composite-cases.js'
import { connected } from '../support/connected.js'
import { settingsOf } from '../support/declared-settings.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { evaluating } from './check-evaluations.js'

// Composites of a project's types and the row types of its relations, held against the server's: what each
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
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_composites_${process.pid}_${encoding.toLowerCase()}`
const settingsIn = (encoding: Encoding): Settings =>
  settingsOf({
    serverEncoding: encoding,
    defaultCollation: 'C',
    TimeZone: 'UTC',
    DateStyle: 'ISO, MDY',
    IntervalStyle: 'postgres',
    arrayNulls: true,
    xmlOption: 'content',
  } as never)

const names = Object.keys(compositeTexts)
const plain = (type: string): string => type.slice(4)
const schema = `${compositeFixture}CREATE TABLE app.held (
  id integer PRIMARY KEY, ${names.map((name) => `${plain(name)} ${name}`).join(', ')},
  addresses app.address[], places app.place[], amts app.amt_range, rows app.tbl[]
);
CREATE TABLE app.checked (
  addr app.address CHECK ((addr).street <> 'bad'),
  m app.m CHECK ((m).n < 1.01),
  c app.c CHECK ((c).a > 0),
  place app.place CHECK (((place).addr).city IS DISTINCT FROM 'no' AND (place).tags[1] <> 'x'),
  amts app.amt_range CHECK (amts @> ROW(1, 1)::app.amt)
);
CREATE TABLE app.api_key (id int4);
CREATE TYPE app.api AS (x int4);
CREATE TYPE app.order AS (x int4);
`.replace('app.order', 'app."order"')
const columns = [...names.map(plain), 'addresses', 'places', 'amts', 'rows']
const queries = `-- name: InsertHeld :exec
INSERT INTO app.held (id, ${columns.join(', ')}) VALUES (@id, ${columns.map((name) => `@${name}`).join(', ')});
-- name: GetHeld :one
SELECT ${columns.join(', ')} FROM app.held WHERE id = @id;
-- name: WholeRow :one
SELECT t, (SELECT count(*) FROM app.held) AS n FROM app.tbl t WHERE a = @a;
-- name: Differ :one
SELECT @a::app.address IS DISTINCT FROM @b::app.address AS differs, @a::app.address AS a, @b::app.address AS b;
`

type AnyResult = Result<AnyComposite, SqlError>
type Values = Readonly<Record<string, unknown>>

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

// An xml declaration is held, and the server prints none.
const declared = (text: string): boolean => text.includes('<?xml')

describe.skipIf(!serverUrl)('composites in TypeScript', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-ts-composites-'))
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
    expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([])
    const types = (await import(join(root, 'generated/schema/app/index.ts'))) as {
      rowTypes: Record<string, unknown>
    }
    // The cases' types and relations have different names.
    app = { ...types, ...types.rowTypes }
    query = {}
    for (const name of ['InsertHeld', 'GetHeld', 'WholeRow', 'Differ'])
      Object.assign(query, await import(join(root, `generated/runtime/held/${name}.ts`)))
    for (const encoding of encodings) {
      await over(async (client) => {
        await client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        )
      })
      await over((client) => client.query(schema), database(encoding))
    }
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  const typeOf = (name: string) => app[`${plain(name)}Type`] as OrderedCompositeType<AnyComposite>
  const operation = <T>(name: string, suffix: string): T => app[`${plain(name)}${suffix}`] as T
  const make = (name: string, ...args: unknown[]): unknown =>
    (app[name] as (...args: unknown[]) => unknown)(...args)
  const built = (name: string, ...args: unknown[]): AnyComposite & Values =>
    pg.must(make(name, ...args) as Result<AnyComposite & Values, SqlError>)
  const parse = (name: string, text: string, settings: Settings): AnyResult =>
    typeOf(name).parse(text, settings)

  it.each(encodings)(
    'reads, prints and orders what the server does in %s',
    async (encoding) => {
      const settings = settingsIn(encoding)
      await over(async (client) => {
        await client.query("SET TimeZone = 'UTC'")
        for (const [name, texts] of Object.entries(compositeTexts)) {
          const answers = await compositeAnswers(client, name, texts)
          const values: AnyComposite[] = []
          const print = operation<(value: AnyComposite) => string>(name, 'ToString')
          for (const [index, text] of texts.entries()) {
            const answer = answers.stored[index]!
            const read = parse(name, text, settings)
            const shown = `${name} ${text}`
            if ('refused' in answer) {
              expect([shown, read.ok ? print(read.value) : read.error.code]).toEqual([
                shown,
                answer.refused,
              ])
              if (!read.ok) expect([shown, read.error.message]).toEqual([shown, answer.message])
              continue
            }
            const value = pg.must(read)
            values.push(value)
            const { rows } = await client.query<{ text: string }>(
              `SELECT $1::${name}::text AS text`,
              [print(value)],
            )
            expect([shown, rows[0]!.text]).toEqual([shown, answer.text])
            expect([
              shown,
              operation<(l: unknown, r: unknown) => boolean>(name, 'IsIdentical')(
                value,
                pg.must(parse(name, print(value), settings)),
              ),
            ]).toEqual([shown, !declared(text)])
          }
          if (!orderedComposites.includes(name)) {
            for (const suffix of ['Equals', 'Compare', 'Key'])
              expect(app[`${plain(name)}${suffix}`]).toBeUndefined()
            continue
          }
          const equals = operation<(l: unknown, r: unknown) => boolean>(name, 'Equals')
          const compare = operation<(l: unknown, r: unknown) => number>(name, 'Compare')
          const key = operation<(value: unknown) => string>(name, 'Key')
          for (const [i, left] of values.entries())
            for (const [j, right] of values.entries()) {
              const shown = `${name} ${print(left)} ${print(right)}`
              const order = answers.order[i]![j]
              expect([shown, compare(left, right)]).toEqual([shown, order])
              expect([shown, equals(left, right)]).toEqual([shown, order === 0])
              expect([shown, key(left) === key(right)]).toEqual([shown, order === 0])
            }
        }
      }, database(encoding))
    },
    180_000,
  )

  it('makes a value of its fields, which it holds as the server stores them', () => {
    const settings = settingsIn('UTF8')
    const address = built('address', settings, { street: '1 Main St', city: null })
    expect(address).toEqual({ street: '1 Main St', city: null })
    expect(JSON.stringify(address)).toBe('{"street":"1 Main St","city":null}')
    expect(Object.isFrozen(address)).toBe(true)
    expect(() => Object.assign(address, { street: 'other' })).toThrow(TypeError)
    expect(() => make('address', {}, { street: 'a', city: null })).toThrow(UnansweredError)
    expect(() => make('address', settings, { street: 'a' })).toThrow(/city/u)
    expect(() => make('address', settings, { street: 1, city: null })).toThrow(TypeError)
    const n = (text: string) => pg.must(pg.numeric(text))
    expect(make('m', settings, { s: 'abcd', n: null })).toMatchObject({
      ok: false,
      error: { code: '22001' },
    })
    expect(make('m', settings, { s: null, n: n('1000') })).toMatchObject({
      ok: false,
      error: { code: '22003' },
    })
    expect(String(built('m', settings, { s: 'abc', n: n('1.005') })['n'])).toBe('1.01')
    expect(make('c', settings, { a: null, b: n('2') })).toMatchObject({
      ok: false,
      error: { code: '23502', message: 'domain app.dnn does not allow null values' },
    })
    expect(make('c', settings, { a: 1, b: null })).toMatchObject({
      ok: false,
      error: { code: '23514' },
    })
    // The domain's own modifier rounds the value before its CHECK sees it.
    expect((app['dck'] as (value: unknown) => unknown)(n('1.004'))).toMatchObject({
      ok: false,
      error: { code: '23514' },
    })
    // A field of the domain takes what the domain's constructor made, as it is.
    expect(built('c', settings, { a: 1, b: n('1.01') })['b']).toEqual(n('1.01'))
    // A row type has the relation's modifiers and none of its constraints.
    expect(built('tbl', settings, { a: null, s: null })).toEqual({ a: null, s: null })
    expect(built('tbl', settings, { a: -5, s: 'abc' })).toEqual({ a: -5, s: 'abc' })
    expect(make('tbl', settings, { a: 1, s: 'abcd' })).toMatchObject({
      ok: false,
      error: { code: '22001' },
    })
    expect(make('address', settingsIn('LATIN1'), { street: '€', city: null })).toMatchObject({
      ok: false,
      error: { code: '22P05' },
    })
    // The width of a type is of the server's characters, which are bytes in SQL_ASCII.
    expect(make('m', settingsIn('SQL_ASCII'), { s: 'éa', n: null })).toMatchObject({ ok: true })
    expect(make('m', settingsIn('SQL_ASCII'), { s: 'éé', n: null })).toMatchObject({
      ok: false,
      error: { code: '22001' },
    })
  })

  it('holds fields of any name and gives copies of bytes', () => {
    const fields = {
      constructor: 1,
      ['__proto__']: 2,
      toString: 3,
      then: 4,
      'a.b': 5,
      'q"uo\'te': 6,
      '2': 7,
      '1': 8,
      equals: 9,
      key: 10,
      isIdentical: 11,
    }
    const odd = make('odd', fields) as AnyComposite & Values
    expect(Object.getPrototypeOf(odd)).toBe(Object.prototype)
    expect(Object.entries(odd).sort()).toEqual(Object.entries(fields).sort())
    expect(operation<(value: unknown) => string>('app.odd', 'ToString')(odd)).toBe(
      '(1,2,3,4,5,6,7,8,9,10,11)',
    )
    expect(
      operation<(l: unknown, r: unknown) => boolean>('app.odd', 'IsIdentical')(
        odd,
        make('odd', { ...fields, isIdentical: 12 }),
      ),
    ).toBe(false)
    // A field left out is not read from the prototype.
    const { toString: left, ...rest } = fields
    void left
    expect(() => make('odd', rest)).toThrow(/toString/u)
    const bytes = Uint8Array.of(1, 2)
    const raw = make('raw', { b: bytes, d: null, x: null, j: null, p: null }) as Values
    bytes[0] = 9
    const given = raw['b'] as Uint8Array
    expect([...given]).toEqual([1, 2])
    given[0] = 9
    expect([...(raw['b'] as Uint8Array)]).toEqual([1, 2])
  })

  it('compares under the collations its fields have', () => {
    const settings = settingsIn('UTF8')
    const unknown = settingsOf({ serverEncoding: 'UTF8' })
    const of = (street: string, under: Settings) => built('address', under, { street, city: null })
    const equals = operation<(l: unknown, r: unknown) => boolean>('app.address', 'Equals')
    const compare = operation<(l: unknown, r: unknown) => number>('app.address', 'Compare')
    expect(equals(of('a', unknown), of('B', unknown))).toBe(false)
    expect(() => compare(of('a', unknown), of('B', unknown))).toThrow(UnansweredError)
    expect(compare(of('a', settings), of('B', settings))).toBe(1)
    // A field of a collation of its own needs no setting, nor does an array of text in one.
    const array = pg.must(pg.array(unknown, pg.textType, ['a']))
    const other = pg.must(pg.array(unknown, pg.textType, ['B']))
    const colls = (a: string, b: unknown) => built('colls', unknown, { a, b, c: null, d: null })
    const ordered = operation<(l: unknown, r: unknown) => number>('app.colls', 'Compare')
    expect(ordered(colls('a', null), colls('B', null))).toBe(1)
    expect(ordered(colls('a', array), colls('a', other))).toBe(1)
    const latin = built('address', settingsIn('LATIN1'), { street: 'a', city: null })
    expect(() => equals(latin, of('a', settings))).toThrow(/encoding/iu)
    expect(() => equals(built('label', settings, { street: 'a', city: null }), latin)).toThrow(
      TypeError,
    )
    expect(() => equals({ street: 'a', city: null }, latin)).toThrow(TypeError)
  })

  it('gives back unchanged what it sent, and what the server gave', async () => {
    const settings = settingsIn('UTF8')
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const taken = Object.fromEntries(
        names.map((name) => [
          name,
          compositeTexts[name]!.flatMap((text) => {
            const read = parse(name, text, settings)
            return read.ok && !declared(text) ? [read.value] : []
          }),
        ]),
      )
      const address = taken['app.address']!
      const addresses = pg.must(
        pg.array(
          settings,
          typeOf('app.address') as never,
          [...address, null, built('address', settings, { street: null, city: null })] as never,
        ),
      )
      const rows = pg.must(
        pg.array(settings, typeOf('app.tbl') as never, [taken['app.tbl']![0], null] as never),
      )
      const places = pg.must(
        pg.array(settings, typeOf('app.place') as never, taken['app.place'] as never),
      )
      const amts = pg.must(
        make('amtRange', taken['app.amt']![2], null) as Result<unknown, SqlError>,
      )
      const count = Math.max(...names.map((name) => taken[name]!.length))
      for (let id = 0; id <= count; id++) {
        const sent = {
          ...Object.fromEntries(names.map((name) => [plain(name), taken[name]![id] ?? null])),
          addresses,
          places,
          rows,
          amts,
        } as Values
        pg.must(await query['insertHeld']!(session, { id, ...sent }))
        for (const [zone, dates, intervals] of [
          ['UTC', 'ISO, MDY', 'postgres'],
          ['Asia/Kolkata', 'ISO, DMY', 'iso_8601'],
        ]) {
          await client.query(
            `SET TimeZone = '${zone}'; SET DateStyle = '${dates}'; SET IntervalStyle = '${intervals}'`,
          )
          const styled = await connected(fromPg(client as never))
          const back = pg.must(await query['getHeld']!(styled, { id })) as Values
          for (const name of names) {
            const print = operation<(value: unknown) => string>(name, 'ToString')
            const [made, read] = [sent[plain(name)], back[plain(name)]]
            const shown = [id, zone, name]
            expect([...shown, read && print(read)]).toEqual([...shown, made && print(made)])
            if (made)
              expect([
                ...shown,
                operation<(l: unknown, r: unknown) => boolean>(name, 'IsIdentical')(made, read),
              ]).toEqual([...shown, true])
          }
          for (const name of ['addresses', 'places', 'rows', 'amts'])
            expect(
              (sent[name] as { isIdentical(other: unknown): boolean }).isIdentical(back[name]),
            ).toBe(true)
          // A NULL element and one whose fields are all NULL are two values.
          const list = (back['addresses'] as { toList(): readonly unknown[] }).toList()
          expect(list.slice(address.length)).toEqual([null, { street: null, city: null }])
          pg.must(await query['insertHeld']!(styled, { ...back, id: 1000 + id }))
          const { rows: same } = await client.query<{ n: string }>(
            `SELECT count(DISTINCT (${columns.join(', ')})::text) AS n FROM app.held WHERE id IN ($1, $2)`,
            [id, 1000 + id],
          )
          expect(same).toEqual([{ n: '1' }])
          await client.query('DELETE FROM app.held WHERE id = $1', [1000 + id])
        }
        await client.query(
          "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres'",
        )
      }
      const nothing = built('address', settings, { street: null, city: null })
      expect(pg.must(await query['differ']!(session, { a: null, b: nothing }))).toEqual({
        differs: true,
        a: null,
        b: { street: null, city: null },
      })
      await client.query("INSERT INTO app.tbl VALUES (7, 'abc')")
      const whole = pg.must(await query['wholeRow']!(session, { a: 7 })) as Values
      expect(whole['t']).toEqual({ a: 7, s: 'abc' })
      expect(
        operation<(l: unknown, r: unknown) => boolean>('app.tbl', 'Equals')(
          whole['t'],
          built('tbl', settings, { a: 7, s: 'abc' }),
        ),
      ).toBe(true)
      // Fields are read under the session's own styles, and one that is not read here is no guess.
      await client.query("SET DateStyle = 'German'")
      expect(
        await query['getHeld']!(await connected(fromPg(client as never)), { id: 0 }),
      ).toMatchObject({ ok: false, error: { name: 'ConversionError' } })
      await client.query("SET DateStyle = 'ISO, MDY'")
      // A session may read NULL in the text of an array within one as a word.
      await client.query('SET array_nulls = off')
      const words = await connected(fromPg(client as never))
      const read = pg.must(await query['getHeld']!(words, { id: 0 })) as Values
      for (const sent of [{ places: read['places'] }, { place: read['place'] }])
        expect(
          await query['insertHeld']!(words, {
            id: 3000,
            ...Object.fromEntries(columns.map((name) => [name, null])),
            ...sent,
          }),
        ).toMatchObject({
          ok: false,
          error: { name: 'ConversionError', message: expect.stringContaining('arrayNulls') },
        })
      await client.query('RESET array_nulls')
      // What no constructor of the type made is not sent.
      for (const a of [
        { street: 'a', city: null },
        built('label', settings, { street: 'a', city: null }),
      ])
        await expect(query['differ']!(session, { a, b: null })).rejects.toThrow(
          'Parameter a holds a malformed app.address value',
        )
    }, database('UTF8'))
  }, 180_000)

  it('reads no value of a type whose fields changed since its code was generated', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      await client.query('BEGIN')
      try {
        await client.query('INSERT INTO app.held (id, gone) VALUES (5000, ROW(1, 2, NULL))')
        await client.query('ALTER TYPE app.gone ADD ATTRIBUTE e text')
        await expect(query['getHeld']!(session, { id: 5000 })).rejects.toThrow(
          'The server sent 4 fields of app.gone, which had 3 when this code was generated',
        )
        await client.query('ALTER TYPE app.gone DROP ATTRIBUTE e, DROP ATTRIBUTE d')
        await expect(query['getHeld']!(session, { id: 5000 })).rejects.toThrow(/sent 2 fields/u)
      } finally {
        await client.query('ROLLBACK')
      }
    }, database('UTF8'))
  })

  it('checks the value it holds', async () => {
    const settings = settingsIn('UTF8')
    const checks = evaluating(await import(join(root, 'generated/schema/app/checks.ts'))) as Record<
      string,
      (settings: Settings, row: object) => readonly { readonly result: CheckResult }[]
    >
    const n = (text: string) => pg.must(pg.numeric(text))
    const address = (street: string | null, city: string | null) =>
      built('address', settings, { street, city })
    const tags = (tag: string) => pg.must(pg.array(settings, pg.textType, [tag]))
    const amt = (value: string, f: number) => make('amt', { n: n(value), f })
    const range = (lower: unknown, upper: unknown) =>
      pg.must(make('amtRange', lower, upper) as Result<unknown, SqlError>)
    const row = {
      addr: address('bad', null),
      m: built('m', settings, { s: null, n: n('1.005') }),
      c: built('c', settings, { a: 0, b: n('2') }),
      place: make('place', { id: null, addr: address(null, 'no'), tags: tags('y') }),
      amts: range(amt('1', 2), null),
    }
    const good = {
      addr: address('good', null),
      m: built('m', settings, { s: null, n: n('1.004') }),
      c: built('c', settings, { a: 1, b: n('2') }),
      place: make('place', { id: null, addr: null, tags: tags('y') }),
      amts: range(amt('1', 0), amt('1', 1.5)),
    }
    for (let run = 0; run < 2; run++) {
      const decided = (values: object) =>
        checks['evaluateAppCheckedChecks']!(settings, values).map(({ result }) => result)
      expect(decided(row)).toEqual(Array(5).fill({ ok: true, value: false }))
      expect(decided(good)).toEqual(Array(5).fill({ ok: true, value: true }))
    }
  })

  it('has one type for each composite type', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as pg from '@pgsid/runtime/pg'
import type { Settings } from '@pgsid/runtime'
import * as app from './generated/schema/app/index.js'
declare const settings: Settings
const own: app.Address = pg.must(app.address(settings, { street: 'a', city: null }))
// @ts-expect-error a type of the same fields is another
const label: app.Label = own
// @ts-expect-error an object of the fields is no value
const bare: app.Address = { street: 'a', city: null }
// @ts-expect-error
own.street = 'b'
const street: string | null = own.street
// @ts-expect-error text carries its server's encoding
app.address({ street: 'a', city: null })
// @ts-expect-error every field is given
app.address(settings, { street: 'a' })
const amount: app.Amt = app.amt({ n: null, f: 1 })
const order: -1 | 0 | 1 = app.amtCompare(amount, amount)
// @ts-expect-error a point has no equality
app.geoEquals
// @ts-expect-error
app.geoKey
const geo: boolean = app.geoIsIdentical(app.geo({ p: null, n: null }), app.geo({ p: null, n: null }))
const row: app.rowTypes.Tbl = pg.must(app.rowTypes.tbl(settings, { a: null, s: null }))
// @ts-expect-error a relation's rows are no row values
const stored: app.Tbl = row
const nested: app.Address | null = app.place({ id: null, addr: own, tags: null }).addr
const many: pg.PgArray<app.Address, 1> = pg.must(pg.array(settings, app.addressType, [own, null]))
const amounts: app.AmtRange = pg.must(app.amtRange(amount, null))
const compared: number = pg.rangeCompare(app.amtRangeType, amounts, amounts)
const parsed: app.M = pg.must(app.parseM(settings, '(a,1)'))
const keyed: string = app.apiKey(app.api({ x: null })) + app.orderToString(app.order({ x: null }))
const given: pg.CompositeFields<app.Address> = own
void [label, bare, street, order, geo, stored, nested, many, compared, parsed, keyed, given]
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)
})
