import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import {
  expectedSets,
  literalAnswer,
  literalSetExpressions,
  literalSetFixture,
  literalSetQueries,
  literalTexts,
  expectedRefusals,
  literalIntegers,
  numberSets,
} from '../support/literal-set-cases.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The constants and the readers of a project's lists of values, held against what the server makes of the same
// texts, and the queries and types that hold their values.

const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')
const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_literals_ts_${process.pid}`

type Values = Readonly<Record<string, unknown>>
type Made = Result<unknown, SqlError>
const alias = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())
const camel = (name: string): string => alias(name)[0]!.toLowerCase() + alias(name).slice(1)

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

describe.skipIf(!serverUrl)('literal sets in TypeScript', () => {
  let root: string
  let app: Values
  let queries: Readonly<Record<string, (...args: unknown[]) => Promise<Result<never, SqlError>>>>

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-ts-literals-'))
    await mkdir(join(root, 'queries'), { recursive: true })
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), literalSetFixture)
    await writeFile(join(root, 'queries/held.sql'), literalSetQueries)
    await writeFile(join(root, 'expressions/held.sql'), literalSetExpressions)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
      expressions:
        out:
          expressions: { types: generated/expression-types, runtime: generated/expression-runtime }
`,
    )
    await over((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await over((client) => client.query(literalSetFixture), database)
    await buildProject({ baseDirectory: root })
    app = (await import(join(root, 'generated/schema/app/index.ts'))) as Values
    const loaded: Record<string, never> = {}
    for (const [, name] of literalSetQueries.matchAll(/-- name: (\w+)/gu))
      Object.assign(loaded, await import(join(root, `generated/runtime/held/${name}.ts`)))
    queries = loaded
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('has a constant of each value the server is certain to take', () => {
    for (const [name, members] of Object.entries(expectedSets)) {
      const constants = members?.filter((member) => !member.startsWith('~')) ?? []
      const held = app[camel(name)]
      if (members === null) {
        // Another domain has its constructor.
        expect([name, typeof held]).toEqual([name, 'function'])
        continue
      }
      expect([name, held ? Object.keys(held).sort() : []]).toEqual([name, [...constants].sort()])
      for (const constant of constants)
        expect([name, String((held as Values)[constant])]).toEqual([name, constant])
      // The reader is left out where a check has no translation.
      expect([name, typeof app[`parse${alias(name)}`]]).toEqual([
        name,
        name === 'asked' ? 'undefined' : 'function',
      ])
    }
  })

  it('reads a text of each set as the server does', async () => {
    await over(async (client) => {
      const { settings } = await connected(fromPg(client as never))
      const undecided: string[] = []
      for (const name of Object.keys(expectedSets)) {
        const parse = app[`parse${alias(name)}`] as ((...args: unknown[]) => Made) | undefined
        if (!parse) continue
        for (const text of literalTexts) {
          const answer = await literalAnswer(client, name, text)
          let made: Made
          try {
            made = parse.length === 1 ? parse(text) : parse(settings, text)
          } catch (error) {
            undecided.push(`${name} ${text}: ${(error as Error).message}`)
            continue
          }
          expect([
            name,
            text,
            made.ok
              ? { text: String(made.value) }
              : {
                  code: made.error.code,
                  message: made.error.message,
                  ...(made.error.code === '23514' ? { constraint: made.error.constraint } : {}),
                },
          ]).toEqual([name, text, answer])
        }
      }
      // A comparison under a collation the catalog does not decide.
      expect(undecided.map((item) => item.split(':')[0])).toEqual([
        'folded_open a',
        'folded_open A',
      ])
    }, database)
  })

  it('reads a number of each set as its text', async () => {
    await over(async (client) => {
      const { settings } = await connected(fromPg(client as never))
      const failed = ({ code, message }: { code: string; message: string }) => ({ code, message })
      for (const [name, type] of Object.entries(numberSets)) {
        const read = app[`parse${alias(name)}`] as (...args: unknown[]) => Made
        const parse = (value: unknown): Made =>
          read.length === 1 ? read(value) : read(settings, value)
        const wide = type === 'int8'
        const given: readonly (readonly [unknown, string])[] = wide
          ? literalIntegers.map((value) => [value, String(value)])
          : [
              ...literalIntegers
                .filter((value) => BigInt(Number(value)) === value)
                .map((value) => [Number(value), String(value)] as const),
              [-0, '0'],
              [1.5, '1.5'],
              [NaN, 'NaN'],
              [-Infinity, '-Infinity'],
              [1e21, '1000000000000000000000'],
            ]
        for (const [value, text] of given) {
          const answer = await literalAnswer(client, name, text)
          const made = parse(value)
          expect([
            name,
            text,
            made.ok ? { text: String(made.value) } : failed(made.error),
            made.ok ? made.value : null,
          ]).toEqual([
            name,
            text,
            'code' in answer ? failed(answer) : answer,
            made.ok ? (wide ? value : Number(text)) : null,
          ])
        }
        // A number for int8 may have been rounded before it came.
        expect(() => parse(wide ? 1 : 1n)).toThrow(TypeError)
      }
      expect(() => (app['parseStatus'] as (value: unknown) => Made)(1)).toThrow(TypeError)
      const column = app['parseUsersPriority'] as (value: unknown) => Made
      expect(column(-1)).toEqual({ ok: true, value: -1 })
      expect(column(7)).toEqual(column('7'))
      expect((app['parseUsersRank'] as (value: unknown) => Made)(9007199254740993n)).toEqual({
        ok: true,
        value: 9007199254740993n,
      })
    }, database)
  })

  it('looks a text up where no check has to be evaluated to refuse it', async () => {
    const types = await readFile(join(root, 'generated/schema/app/types.ts'), 'utf8')
    const looking = [...types.matchAll(/^export const (parse\w+) = .* _listed(?:Text)?Parser</gmu)]
    expect(looking.map(([, name]) => name).sort()).toEqual(
      Object.keys(expectedRefusals)
        .map((name) => `parse${alias(name)}`)
        .sort(),
    )
    // A NUL, which no driver sends, and half a character are refused as the server refuses their bytes.
    for (const [text, bytes] of [
      ['\0', '0x00'],
      ['\ud800', '0xed 0xa0 0x80'],
    ] as const)
      expect((app['parseStatus'] as (text: string) => Made)(text)).toMatchObject({
        ok: false,
        error: { code: '22021', message: `invalid byte sequence for encoding "UTF8": ${bytes}` },
      })
  })

  it('reads a column of a list and refuses what its checks do', async () => {
    await over(async (client) => {
      for (const column of ['status', 'priority', 'rank', 'code'])
        for (const text of literalTexts) {
          const parse = app[`parseUsers${alias(column)}`] as (text: string) => Made
          const answer = await client
            .query({
              text: `INSERT INTO app.users (id, ${column}) VALUES (1, $1)
                ON CONFLICT (id) DO UPDATE SET ${column} = excluded.${column} RETURNING ${column}::text AS v`,
              values: [text],
            })
            .then(
              ({ rows }) => (rows[0] as { v: string }).v,
              ({ code }: { code: string }) => ({ code }),
            )
          const made = parse(text)
          // A text longer than the column's length is none of its values, whichever refusal comes first.
          const expected =
            column === 'code' && typeof answer === 'object' ? { code: '23514' } : answer
          expect([column, text, made.ok ? String(made.value) : { code: made.error.code }]).toEqual([
            column,
            text,
            expected,
          ])
        }
      expect((app['parseUsersStatus'] as (text: string) => Made)('gone')).toMatchObject({
        ok: false,
        error: { message: '"gone" is not a value the CHECKs of app.users.status admit' },
      })
    }, database)
  })

  it('sends and reads the values', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const { status, priority } = app as Record<string, Values>
      const user = {
        status: 'active',
        priority: -1,
        rank: 9007199254740993n,
        code: '',
        role: status!['banned'],
        weight: priority!['1'],
      }
      expect(await queries['putUser']!(session, { id: 1, ...user })).toEqual({
        ok: true,
        value: user,
      })
      const list = pg.must(
        pg.array(
          app['priorityType'] as never,
          [priority!['1'], null, priority!['-1']] as never,
        ) as never,
      )
      const pair = pg.must(
        (app['pair'] as (...args: unknown[]) => Made)(session.settings, {
          state: status!['active'],
          many: list,
        }) as never,
      )
      const span = pg.must(
        (app['span'] as (...args: unknown[]) => Made)(
          priority!['0'],
          priority!['1'],
          '[]',
        ) as never,
      )
      expect(await queries['roles']!(session, { many: list, span, pair })).toEqual({
        ok: true,
        value: { many: list, span, pair },
      })
      expect(await queries['typedRole']!(session, { role: null })).toMatchObject({
        ok: true,
        value: { role: 'banned' },
      })
    }, database)
  })

  it('compiles its uses and refuses the wrong ones', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as app from './generated/schema/app/index.js'
import type { InferInsert, InferSelect } from './generated/schema/helpers.js'
import { isActive } from './generated/expression-runtime/held/IsActive.js'
import type { GetUsersRow } from './generated/types/held/GetUsers.js'
import type { PutUserParams } from './generated/types/held/PutUser.js'
import type { TypedRoleRow } from './generated/types/held/TypedRole.js'
import type * as pg from '@pgsid/runtime/pg'

const same = <T>() => <U>(_: [T] extends [U] ? ([U] extends [T] ? true : false) : false): void => {}
declare const text: string
declare const row: GetUsersRow

// A list of numbers takes one, of int8 a bigint.
const counted = app.parsePriority(1)
if (counted.ok) same<typeof counted.value>()<app.Priority>(true)
app.parseBig(9007199254740993n)
app.parseUsersPriority(1)
app.parseUsersRank(-5n)
// @ts-expect-error a number may have lost digits of one
app.parseBig(1)
// @ts-expect-error a text's reader takes no number
app.parseStatus(1)

// A domain's value is a constant, or read from a text.
export const constant: app.Status = app.status.active
export const read = app.parseStatus(text)
if (read.ok) same<typeof read.value>()<app.Status>(true)
// @ts-expect-error a bare text is no value of a domain
export const bare: app.Status = 'active'
// @ts-expect-error nor of one of numbers
export const bareNumber: app.Priority = 1
// @ts-expect-error a domain of another name is another type
export const other: app.Status = app.standing.active
// @ts-expect-error a domain with a list has no constructor
app.status('active')
// @ts-expect-error no value of the list
app.status.nope
// @ts-expect-error a value the server may refuse has no constant
app.later.b
export const later = app.later.a
export const upward: app.Status = app.status[app.subStatus.active]
export const level: app.Level = app.level[app.hi.mid]
export const small: app.Priority = app.priority[-1]
export const wide: app.Big = app.big['9007199254740993']
same<app.Priority>()<typeof app.priority[1]>(false)
export const quoted: app.Odd = app.odd['a-b']

export const words = (value: app.Status): string => {
  switch (value) {
    case app.status.active:
      return 'a'
    case app.status.banned:
      return 'b'
  }
}
export const labels = (value: app.Hi): string => {
  switch (value) {
    case app.hi.mid:
      return 'a'
    case app.hi.high:
      return 'b'
  }
}
export const numbers = (value: app.Priority): string => {
  switch (value) {
    case 0:
      return 'zero'
    case 1:
      return 'one'
    case -1:
      return 'less'
    default:
      return value satisfies never
  }
}
export const missing = (value: app.Status): string => {
  switch (value) {
    case app.status.active:
      return 'a'
    default:
      // @ts-expect-error one is left
      return value satisfies never
  }
}
export const wrong = (value: app.Priority): boolean =>
  // @ts-expect-error no value of the list
  value === 7

// A column's value is a plain one.
export const plain: InferInsert<app.Orders>['status'] = 'banned'
export const plainRead = app.parseOrdersStatus(text)
if (plainRead.ok) same<typeof plainRead.value>()<'active' | 'banned'>(true)
// @ts-expect-error no value of the list
export const unlisted: InferInsert<app.Orders>['status'] = 'gone'
const params: PutUserParams = {
  id: 1 as pg.Int4,
  status: 'active',
  priority: null,
  rank: null,
  code: 'ab',
  role: app.status.active,
  weight: app.priority[0],
}
export { params }
// @ts-expect-error the column of the domain takes no bare text
export const wrongRole: PutUserParams['role'] = 'active'
// @ts-expect-error nor a column of a list another text
export const wrongStatus: PutUserParams['status'] = 'gone'
export const columns = (value: 'active' | 'banned'): string => {
  switch (value) {
    case 'active':
      return 'a'
    case 'banned':
      return 'b'
  }
}
if (row.status !== null) columns(row.status)
const priority = app.parseUsersPriority(text)
if (priority.ok) same<typeof priority.value>()<NonNullable<InferSelect<app.Users>['priority']>>(true)
same<GetUsersRow['role']>()<app.Status | null>(true)
// The server resolves the result of COALESCE with a constant to the type beneath.
same<TypedRoleRow['role']>()<string>(true)
export const active = isActive({}, { v: app.status.active })
// @ts-expect-error an expression's domain takes no bare text
isActive({}, { v: 'active' })
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it('takes a wider type nowhere a row is told apart by a set', async () => {
    await writeFile(
      join(root, 'narrowing.ts'),
      `import * as app from './generated/schema/app/index.js'
import type { ParcelsRow } from './generated/types/held/Parcels.js'
import type { PutParcelParams } from './generated/types/held/PutParcel.js'
import type { CratesRow } from './generated/types/held/Crates.js'
import type { BoxesRow } from './generated/types/held/Boxes.js'
declare const id: ParcelsRow['id']
declare const parcel: ParcelsRow
if (parcel.state === app.status.banned) parcel.at satisfies string
else parcel.at satisfies null
export const parcelAt = (row: ParcelsRow): string | null => {
  switch (row.state) {
    case app.status.banned:
      return row.at satisfies string
    case app.status.active:
      return row.at satisfies null
  }
}
export const put: PutParcelParams = { id, state: app.status.banned, at: 'x' }
// @ts-expect-error the row's CHECK ties the two
export const unput: PutParcelParams = { id, state: app.status.active, at: 'x' }
export const boxAt = (row: BoxesRow): string | null => {
  switch (row.state) {
    case 'x':
      return row.at satisfies string
    case 'y':
      return row.at satisfies null
  }
}
export const crate: CratesRow = { id, mark: app.priority[0], at: null }
// @ts-expect-error the row's CHECK ties the two
export const uncrate: CratesRow = { id, mark: app.priority[1], at: null }
declare const crated: CratesRow
if (crated.at === null) crated.mark satisfies 0 | -1
declare const row: { kind: app.Status.active; at: string } | { kind: app.Status.banned; at: null }
if (row.kind === app.status.active) row.at satisfies string
else row.at satisfies null
`,
    )
    expect(strictestDiagnostics([join(root, 'narrowing.ts')])).toEqual([])
  }, 120_000)
})
