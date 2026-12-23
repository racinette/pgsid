import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fromPg, type Queryable } from '../../packages/runtime/src/queryable.js'
import * as int4 from '../../packages/runtime/src/pg/integers.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import { timeZone, type Settings } from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { publicValueConstructors } from './public-value-constructors.js'

const run = promisify(execFile)
const go = process.env['PGSID_GO_BINARY'] ?? 'go'
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const goAvailable = spawnSync(go, ['version']).status === 0
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

// The day an instant falls on turns on the session's time zone, and whether 'a' sorts after 'B' on
// the database's default collation.
const schema = `CREATE TABLE stays (
  id integer PRIMARY KEY, at timestamptz NOT NULL, label text,
  CONSTRAINT arrival_day CHECK (at::date = DATE '2024-01-01'),
  CONSTRAINT late_label CHECK (label > 'B')
);
`
const queries = `-- name: InsertStay :exec
INSERT INTO stays (id, at, label) VALUES (@id, @at, @label);
-- name: GetStay :one
SELECT at FROM stays WHERE id = @id;
`

type Session = { URL: string; Setup: string }
type Outcomes = string[][]
// What each case comes to in each session, and the day the first case's instant falls on by the
// session's settings, by a copy of them with another zone, and by one with none.
type Said = { outcomes: Outcomes; days: string[][] }
type Query = (
  db: unknown,
  params: object,
) => Promise<{ ok: true; value: unknown } | { ok: false; error: Error }>

const cases = [
  { At: '2023-12-31T20:00:00Z', Label: 'C' },
  { At: '2024-01-01T10:00:00Z', Label: 'C' },
  { At: '2024-01-01T10:00:00Z', Label: 'a' },
]
const micros = (text: string): bigint => BigInt(Date.parse(text)) * 1000n
type Instant = { epochMicroseconds(): { toString(): string } }
const epochSeconds = (value: Instant): bigint =>
  BigInt(value.epochMicroseconds().toString()) / 1_000_000n
const { timestamptz } = await publicValueConstructors()
const seconds = (item: { At: string }): number => Date.parse(item.At) / 1000
const id = must(int4.int4(1))

let root: string
let insertStay: Query
let getStay: Query
let day: (settings: object, params: object) => { ok: boolean; value?: Instant }
const programs: { name: string; said: (sessions: Session[]) => Promise<Said> }[] = []

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-connection-queries-'))
  await writeGoModule(root, 'example.com/stays')
  await writeRustCrate(root, 'pgsid-connection-queries')
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/stays.sql'), queries)
  await mkdir(join(root, 'expressions'))
  await writeFile(
    join(root, 'expressions/days.sql'),
    "-- name: Day\nSELECT date_trunc('day', @at::timestamptz) AS value;\n",
  )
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
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
      expressions:
        out:
          expressions: generated/go/expressions
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
      expressions:
        out:
          expressions: src/expressions
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const load = async (name: string): Promise<Record<string, Query>> =>
    (await import(join(root, `generated/runtime/stays/${name}.ts`))) as Record<string, Query>
  insertStay = (await load('InsertStay'))['insertStay']!
  getStay = (await load('GetStay'))['getStay']!
  day = (
    (await import(join(root, 'generated/expressions/runtime/days/Day.ts'))) as { day: typeof day }
  ).day
  const fixture = (name: string) => new URL(`../fixtures/connection/stays/${name}`, import.meta.url)
  const program = (name: string, binary: string) => ({
    name,
    said: async (sessions: Session[]) =>
      JSON.parse(
        (
          await run(binary, [], {
            env: {
              ...process.env,
              PGSID_STAYS: JSON.stringify({ Sessions: sessions, Cases: cases }),
            },
          })
        ).stdout,
      ) as Said,
  })
  if (goAvailable) {
    await copyFile(fixture('main.go'), join(root, 'main.go'))
    await run(go, ['build', '-o', 'stays', '.'], { cwd: root })
    programs.push(program('Go', join(root, 'stays')))
  }
  if (cargoAvailable) {
    const target = join(sharedTempDirectory, 'pgsid-cargo-target')
    await copyFile(fixture('main.rs'), join(root, 'src/main.rs'))
    await run(cargo, ['build', '--offline', '--quiet'], {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: target },
      maxBuffer: 1 << 24,
    })
    programs.push(program('Rust', join(target, 'debug/pgsid-connection-queries')))
  }
}, 900_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function overPg<Value>(sessions: Session[], use: (clients: pg.Client[]) => Promise<Value>) {
  const clients = sessions.map(({ URL: url }) => new pg.Client({ connectionString: url }))
  try {
    for (const [index, client] of clients.entries()) {
      await client.connect()
      await client.query(sessions[index]!.Setup)
    }
    return await use(clients)
  } finally {
    for (const client of clients) await client.end()
  }
}

// What each case comes to in each session, every session connected before the first case.
const typescriptSaid = (sessions: Session[]): Promise<Said> =>
  overPg(sessions, async (clients) => {
    let sent = 0
    const wrapped = []
    for (const client of clients) {
      const direct = fromPg(client!)
      const counted: Queryable = {
        queryText: (sql, values) => {
          sent++
          return direct.queryText(sql, values)
        },
      }
      wrapped.push({ client, own: await connected(counted) })
    }
    const outcomes: Outcomes = []
    for (const { client, own } of wrapped) {
      const said: string[] = []
      for (const item of cases) {
        await client.query('BEGIN')
        sent = 0
        const result = await insertStay(own, {
          id,
          at: timestamptz(micros(item.At)),
          label: item.Label,
        })
        if (result.ok) {
          const read = await getStay(own, { id })
          if (!read.ok) throw read.error
          const { at } = read.value as { at: Instant }
          said.push(`accepted ${epochSeconds(at)}`)
        } else {
          if (!('constraint' in result.error)) throw result.error
          said.push(`${sent ? 'sent' : 'unsent'} ${String(result.error.constraint)}`)
        }
        await client.query('ROLLBACK')
      }
      outcomes.push(said)
    }
    const at = timestamptz(micros(cases[0]!.At))
    const starts = (settings: Settings): string => {
      try {
        const answer = day(settings, { at })
        return String(epochSeconds(answer.value!))
      } catch (error) {
        return (error as Error).message
      }
    }
    return {
      outcomes,
      days: wrapped.map(({ own: { settings } }) => [
        starts(settings),
        starts({ ...settings, timeZone: must(timeZone('Asia/Kolkata')) }),
        starts({ ...settings, timeZone: undefined }),
      ]),
    }
  })

// The same days, as each session's server answers them, and the message of the call given no zone.
const serverDays = (sessions: Session[]): Promise<string[][]> =>
  overPg(sessions, async (clients) => {
    const days: string[][] = []
    for (const client of clients) {
      const start = async () =>
        (
          await client.query<{ day: string }>(
            "SELECT extract(epoch FROM date_trunc('day', $1::timestamptz))::bigint::text AS day",
            [cases[0]!.At],
          )
        ).rows[0]!.day
      const own = await start()
      await client.query("SET TIME ZONE 'Asia/Kolkata'")
      days.push([
        own,
        await start(),
        'pgsid: Day is unanswered: The value depends on the database or the session. (waits on timeZone)',
      ])
    }
    return days
  })

// The constraint the server itself refuses each case by in each session.
const serverOutcomes = (sessions: Session[]): Promise<(string | null)[][]> =>
  overPg(sessions, async (clients) => {
    const outcomes: (string | null)[][] = []
    for (const client of clients) {
      const own: (string | null)[] = []
      for (const { At, Label } of cases) {
        await client.query('BEGIN')
        own.push(
          await client.query('INSERT INTO stays VALUES (1, $1, $2)', [At, Label]).then(
            () => null,
            (error: { constraint: string }) => error.constraint,
          ),
        )
        await client.query('ROLLBACK')
      }
      outcomes.push(own)
    }
    return outcomes
  })
const refusals = (outcomes: Outcomes): (string | null)[][] =>
  outcomes.map((own) =>
    own.map((said) => (said.startsWith('accepted') ? null : said.split(' ')[1]!)),
  )

const inZone = (url: string, zone: string): Session => ({
  URL: url,
  Setup: `SET TIME ZONE '${zone}'`,
})

describe('generated queries over PGlite', () => {
  let db: PGlite
  let server: Awaited<ReturnType<typeof servePglite>>
  let url: string
  beforeAll(async () => {
    db = await PGlite.create()
    await db.exec(schema)
    server = await servePglite(db)
    url = `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`
  })
  afterAll(async () => {
    await server?.close()
    await db?.close()
  })

  it('decide what a time zone decides by the zone of the session they were connected in', async () => {
    const expected: Record<string, string[]> = {
      UTC: [
        'unsent arrival_day',
        `accepted ${seconds(cases[1]!)}`,
        `accepted ${seconds(cases[2]!)}`,
      ],
      'Asia/Tokyo': cases.map((item) => `accepted ${seconds(item)}`),
      'Pacific/Kiritimati': [
        `accepted ${seconds(cases[0]!)}`,
        'unsent arrival_day',
        'unsent arrival_day',
      ],
    }
    for (const [zone, outcomes] of Object.entries(expected)) {
      // One backend serves every client, so its sessions follow one another.
      const sessions = [inZone(url, zone)]
      const said = { outcomes: [outcomes], days: await serverDays(sessions) }
      expect(await typescriptSaid(sessions), zone).toEqual(said)
      expect(await serverOutcomes(sessions), zone).toEqual(refusals([outcomes]))
      for (const program of programs) {
        // The backend keeps the statements an earlier client prepared.
        await db.exec('DEALLOCATE ALL')
        expect(await program.said(sessions), `${program.name} ${zone}`).toEqual(said)
      }
    }
    await db.exec('RESET TIME ZONE')
  }, 120_000)

  it('fail to read an instant under a date style without a reader, naming dateStyle', async () => {
    const styled = (style: string): Session => ({ URL: url, Setup: `SET datestyle = '${style}'` })
    await db.exec("INSERT INTO stays VALUES (7, '2024-01-01 10:00Z', 'C')")
    const read = (style: string) =>
      overPg([styled(style)], async ([client]) =>
        getStay(await connected(fromPg(client!)), { id: must(int4.int4(7)) }),
      )
    try {
      const answered = await read('ISO, DMY')
      if (!answered.ok) throw answered.error
      expect(String((answered.value as { at: Instant }).at)).toBe('2024-01-01T10:00:00.000000Z')
      const refused = await read('SQL, DMY')
      expect(refused).toMatchObject({ ok: false, error: { kind: 'conversion' } })
      expect(!refused.ok && refused.error.message).toMatch(/\bdateStyle\b/u)
      // A setting that is not known is no style either.
      const unknown = await overPg([styled('ISO, MDY')], async ([client]) => {
        const direct = fromPg(client!)
        return getStay(
          { settings: {}, queryText: direct.queryText.bind(direct) },
          { id: must(int4.int4(7)) },
        )
      })
      expect(unknown).toMatchObject({ ok: false, error: { kind: 'conversion' } })
      expect(!unknown.ok && unknown.error.message).toMatch(/\bdateStyle\b/u)
    } finally {
      await db.exec('DELETE FROM stays; RESET datestyle')
    }
  })
})

describe.skipIf(serverUrl === undefined)('generated queries over a server', () => {
  const database = `pgsid_enc_probe_stays_${randomBytes(4).toString('hex')}`
  const url = (): string => {
    const own = new URL(serverUrl!)
    own.pathname = `/${database}`
    own.searchParams.set('sslmode', 'disable')
    return own.href
  }
  beforeAll(async () => {
    await overPg([{ URL: serverUrl!, Setup: `CREATE DATABASE ${database}` }], async () => {})
    await overPg([{ URL: url(), Setup: schema }], async () => {})
  })
  afterAll(async () => {
    await overPg(
      [{ URL: serverUrl!, Setup: `DROP DATABASE IF EXISTS ${database}` }],
      async () => {},
    )
  })

  it('decide each of two sessions by its own zone, and leave to the server what its collation decides', async () => {
    const sessions = [inZone(url(), 'UTC'), inZone(url(), 'Asia/Tokyo')]
    const expected = [
      ['unsent arrival_day', `accepted ${seconds(cases[1]!)}`, 'sent late_label'],
      [`accepted ${seconds(cases[0]!)}`, `accepted ${seconds(cases[1]!)}`, 'sent late_label'],
    ]
    const said = { outcomes: expected, days: await serverDays(sessions) }
    expect(await typescriptSaid(sessions)).toEqual(said)
    expect(await serverOutcomes(sessions)).toEqual(refusals(expected))
    for (const program of programs) expect(await program.said(sessions), program.name).toEqual(said)
  }, 120_000)
})
