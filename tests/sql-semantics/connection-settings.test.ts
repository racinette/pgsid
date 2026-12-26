import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, ConnectionSettingsError } from '../../packages/runtime/src/connection.js'
import { fromPg, fromPglite, type Queryable } from '../../packages/runtime/src/queryable.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import * as settings from '../../packages/runtime/src/settings.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'

const run = promisify(execFile)
const go = process.env['PGSID_GO_BINARY'] ?? 'go'
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const goAvailable = spawnSync(go, ['version']).status === 0
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0
// A server of its own library and locale, with a role that may create databases and roles.
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

type Gap = [setting: string, reason: string]
type Report =
  | {
      settings: Record<string, unknown>
      gaps: Gap[]
      collation: [string, boolean, boolean]
      version: number | null
    }
  | { error: string; contradictions: string[][]; gaps: Gap[] }

const zone = must(settings.timeZone('Pacific/Chatham'))
const given: Settings[] = [
  {},
  { strict: true },
  { timeZone: zone },
  { timeZone: zone, strict: true },
  {
    mathLibrary: must(settings.mathLibrary('musl')),
    xpathRecursionLimit: must(settings.xpathRecursionLimit(100)),
    arrayNulls: must(settings.arrayNulls(true)),
  },
  // No server the suite connects to reads identifiers so.
  {
    identifierInput: must(
      settings.identifierInput({
        binaryPrefix: true,
        bareHexPrefix: true,
        longBits: 32,
      }),
    ),
  },
]

const unread = 'the server does not report it'
const unimplemented = (value: string) => `the server has "${value}", which pgsid does not implement`
const names = [
  'serverEncoding',
  'clientEncoding',
  'defaultCollation',
  'defaultCtype',
  'regexCharacterProfile',
  'nativeByteOrder',
  'maxIdentifierBytes',
  'trigonometry',
  'mathLibrary',
  'identifierInput',
  'arrayNulls',
  'quoteAllIdentifiers',
  'byteaOutput',
  'timeZoneAbbreviations',
  'timeZone',
  'intervalStyle',
  'dateStyle',
  'xmlOption',
  'xmlBinary',
  'timeLocale',
  'moneyLocale',
  'numericLocale',
  'moneyFractionDigits',
  'extraFloatDigits',
  'xpathRecursionLimit',
  'xpathPowerOfTenBits',
] as const satisfies readonly Exclude<keyof Settings, 'strict'>[]

const shown = (known: Settings): Record<string, unknown> =>
  Object.fromEntries(
    names.map((name) => {
      if (name === 'regexCharacterProfile') {
        const profile = known[name]?.value
        return [name, typeof profile === 'object' ? profile.ranges.length : (profile ?? null)]
      }
      if (name === 'xpathPowerOfTenBits') return [name, known[name]?.value.length ?? null]
      if (name === 'dateStyle') {
        const style = known[name]?.value
        return [name, style ? `${style.format}, ${style.order}` : null]
      }
      return [name, known[name]?.value ?? null]
    }),
  )

async function typescriptReports(db: Queryable): Promise<Report[]> {
  const reports: Report[] = []
  const report = async (item: Settings): Promise<void> => {
    const connected = await connect(db, item)
    if (connected.ok) {
      const shared = connected.value.with(db)
      const collation = shared.defaultCollation
      reports.push({
        settings: shown(shared.settings),
        gaps: shared.gaps.map(({ setting, reason }) => [setting, reason]),
        collation: [collation.name, collation.isDefault, collation.order !== null],
        version: shared.serverVersion ?? null,
      })
    } else {
      const { error } = connected
      if (!(error instanceof ConnectionSettingsError)) throw error
      reports.push({
        error: error.message,
        contradictions: error.contradictions.map((entry) => [
          entry.setting,
          entry.given,
          entry.server,
        ]),
        gaps: error.gaps.map(({ setting, reason }) => [setting, reason]),
      })
    }
  }
  for (const item of given) await report(item)
  // In a transaction, which goes on.
  await db.queryText('BEGIN', [])
  await report(given[0]!)
  await db.queryText('SAVEPOINT after', [])
  await db.queryText('COMMIT', [])
  return reports
}

let root: string
const programs: { name: string; reports: (urls: string[]) => Promise<Record<string, Report[]>> }[] =
  []

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-connection-'))
  const fixture = (name: string) => new URL(`../fixtures/connection/${name}`, import.meta.url)
  const program = (name: string, binary: string) => ({
    name,
    reports: async (urls: string[]) =>
      JSON.parse(
        (
          await run(binary, [], {
            env: { ...process.env, PGSID_CONNECTION_URLS: urls.join(' ') },
            maxBuffer: 1 << 24,
          })
        ).stdout,
      ) as Record<string, Report[]>,
  })
  if (goAvailable) {
    const directory = join(root, 'go')
    await writeGoModule(directory, 'example.com/connection')
    await copyFile(fixture('main.go'), join(directory, 'main.go'))
    await run(go, ['build', '-o', 'connection', '.'], { cwd: directory })
    programs.push(program('Go', join(directory, 'connection')))
  }
  if (cargoAvailable) {
    const directory = join(root, 'rust')
    const target = join(sharedTempDirectory, 'pgsid-cargo-target')
    await writeRustCrate(directory, 'pgsid-connection')
    await copyFile(fixture('main.rs'), join(directory, 'src/main.rs'))
    await run(cargo, ['build', '--offline', '--quiet'], {
      cwd: directory,
      env: { ...process.env, CARGO_TARGET_DIR: target },
      maxBuffer: 1 << 24,
    })
    programs.push(program('Rust', join(target, 'debug/pgsid-connection')))
  }
}, 600_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function overPg<Value>(url: string, use: (client: pg.Client) => Promise<Value>) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    return await use(client)
  } finally {
    await client.end()
  }
}

// Whether a statement is neither a transaction's beginning, its end nor a savepoint's.
const asks = (sql: string): boolean =>
  !/^(begin|commit|rollback|release|savepoint|start transaction)/iu.test(sql)
const setting = async (db: PGlite, name: string): Promise<string> =>
  (await db.query<{ value: string }>('SELECT current_setting($1) AS value', [name])).rows[0]!.value

describe('connecting to PGlite', () => {
  it('asks one query a connection, in each target, and reads its answer alike', async () => {
    const db = await PGlite.create()
    const statements: string[] = []
    let executed = 0
    const server = await servePglite(db, (message) => {
      // The text of a Parse message follows the statement's name, and is a Query message's whole.
      if (message[0] === 0x50) statements.push(message.subarray(5).toString().split('\0')[1]!)
      if (message[0] === 0x45) executed++
      if (message[0] === 0x51) statements.push(message.subarray(5).toString().split('\0')[0]!)
    })
    try {
      const own: string[] = []
      const direct = fromPglite(db)
      const expected = await typescriptReports({
        queryText: (sql, values) => {
          own.push(sql)
          return direct.queryText(sql, values)
        },
      })
      const asked = own.filter(asks)
      expect(asked).toHaveLength(given.length + 1)
      expect(new Set(asked).size).toBe(1)
      const [first] = expected as [Report]
      expect(first).toMatchObject({
        settings: {
          serverEncoding: 'UTF8',
          clientEncoding: 'UTF8',
          defaultCollation: 'C',
          defaultCtype: 'C.UTF-8',
          trigonometry: 'fdlibm',
          mathLibrary: 'musl',
          identifierInput: { binaryPrefix: false, bareHexPrefix: true, longBits: 32 },
          moneyLocale: 'C',
          moneyFractionDigits: 2,
        },
        gaps: [
          ['regexCharacterProfile', unread],
          ['xpathRecursionLimit', unread],
          ['xpathPowerOfTenBits', unread],
        ],
        collation: ['default', true, true],
        version: Number(await setting(db, 'server_version_num')),
      })
      expect(expected.at(-1)).toEqual(first)
      expect(expected.at(-2)).toMatchObject({
        contradictions: [
          [
            'identifierInput',
            'binaryPrefix on, bareHexPrefix on, longBits 32',
            'binaryPrefix off, bareHexPrefix on, longBits 32',
          ],
        ],
      })
      const url = `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`
      expect(await overPg(url, (client) => typescriptReports(fromPg(client)))).toEqual(expected)
      for (const program of programs) {
        statements.length = 0
        executed = 0
        expect((await program.reports([url]))[url], program.name).toEqual(expected)
        expect([...new Set(statements.filter(asks))], program.name).toEqual([asked[0]])
        expect(executed, program.name).toBe(given.length + 1)
      }
    } finally {
      await server.close()
      await db.close()
    }
  }, 120_000)
})

describe('connecting to a server that cannot tell a setting', () => {
  it('leaves a gap where a function is missing or a table may not be read, in each target', async () => {
    const db = await PGlite.create()
    await db.exec(`
      DELETE FROM pg_catalog.pg_proc WHERE proname = 'pg_input_is_valid';
      REVOKE SELECT ON pg_catalog.pg_database FROM PUBLIC;
      CREATE ROLE ordinary;
      SET ROLE ordinary;
    `)
    await expect(db.query(`SELECT pg_input_is_valid('1', 'oid')`)).rejects.toThrow('does not exist')
    await expect(db.query('SELECT datname FROM pg_database')).rejects.toThrow('permission denied')
    const server = await servePglite(db)
    try {
      const expected = await typescriptReports(fromPglite(db))
      expect(expected[0]).toMatchObject({
        settings: { serverEncoding: 'UTF8', moneyFractionDigits: 2, mathLibrary: 'musl' },
        gaps: [
          ['defaultCollation', unread],
          ['defaultCtype', unread],
          ['regexCharacterProfile', unread],
          ['identifierInput', unread],
          ['xpathRecursionLimit', unread],
          ['xpathPowerOfTenBits', unread],
        ],
        version: Number(await setting(db, 'server_version_num')),
      })
      expect(expected.at(-1)).toEqual(expected[0])
      const url = `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`
      for (const program of programs)
        expect((await program.reports([url]))[url], program.name).toEqual(expected)
    } finally {
      await server.close()
      await db.close()
    }
  }, 120_000)

  it("reads the default collation of each version's pg_database", async () => {
    const db = await PGlite.create()
    try {
      const own = fromPglite(db)
      // A table in pg_database's place, which has the columns a version has.
      const read = async (columns: Record<string, string>) => {
        await db.exec(`
          DROP SCHEMA IF EXISTS older CASCADE;
          CREATE SCHEMA older;
          CREATE TABLE older.pg_database AS SELECT current_database() AS datname
            ${Object.entries(columns)
              .map(([name, value]) => `, '${value}'::text AS ${name}`)
              .join('')};
        `)
        const connected = await connect({
          queryText: (sql, values) =>
            own.queryText(sql.replaceAll('pg_catalog.pg_database', 'older.pg_database'), values),
        })
        if (!connected.ok) throw connected.error
        const { settings: known, gaps } = connected.value
        return [
          known.defaultCollation?.value,
          known.defaultCtype?.value,
          ...gaps
            .filter(({ setting }) => /^(?:default|regex)/u.test(setting))
            .map(({ reason }) => reason),
        ]
      }
      const libc = { datcollate: 'POSIX', datctype: 'C' }
      const icu = { ...libc, datlocprovider: 'i' }
      const german = unimplemented('de-DE (icu)')
      expect({
        14: await read(libc),
        '14, another locale': await read({ datcollate: 'C', datctype: 'en_US.utf8' }),
        '15 and 16, ICU': await read({ ...icu, daticulocale: 'de-DE' }),
        '15 and 16, libc': await read({ ...libc, datlocprovider: 'c' }),
        '17, ICU': await read({ ...icu, datlocale: 'de-DE' }),
        '17, builtin': await read({ ...libc, datlocprovider: 'b', datlocale: 'C.UTF-8' }),
        'a provider of its own': await read({ ...libc, datlocprovider: 'x', datlocale: 'C' }),
        'no column': await read({}),
      }).toEqual({
        // Only C has no gap where the library is not told.
        14: ['C', 'C'],
        '14, another locale': ['C', 'en_US.UTF-8', unread],
        '15 and 16, ICU': [undefined, undefined, german, german, unread],
        '15 and 16, libc': ['C', 'C'],
        '17, ICU': [undefined, undefined, german, german, unread],
        '17, builtin': [
          undefined,
          undefined,
          unimplemented('C.UTF-8 (builtin)'),
          unimplemented('C.UTF-8 (builtin)'),
          unread,
        ],
        'a provider of its own': [undefined, undefined, unread, unread, unread],
        'no column': [undefined, undefined, unread, unread, unread],
      })
    } finally {
      await db.close()
    }
  }, 60_000)
})

describe.skipIf(serverUrl === undefined)('connecting to a server', () => {
  const suffix = randomBytes(4).toString('hex')
  const role = `pgsid_enc_probe_${suffix}`
  const database = `pgsid_enc_probe_latin_${suffix}`
  const at = (change: (url: URL) => void): string => {
    const url = new URL(serverUrl!)
    url.searchParams.set('sslmode', 'disable')
    change(url)
    return url.href.replaceAll('+', '%20')
  }
  const session = (options: string, change: (url: URL) => void = () => {}): string =>
    at((url) => {
      url.searchParams.set('options', options)
      change(url)
    })

  beforeAll(async () => {
    await overPg(serverUrl!, async (client) => {
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${suffix}'`)
      await client.query(
        `CREATE DATABASE ${database} ENCODING 'LATIN1' LOCALE 'C' TEMPLATE template0`,
      )
    })
  })
  afterAll(async () => {
    await overPg(serverUrl!, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${database}`)
      await client.query(`DROP ROLE IF EXISTS ${role}`)
    })
  })

  it('fills settings in, reports the gaps and refuses contradictions alike in each target', async () => {
    const urls = {
      plain: session('-c client_encoding=UTF8 -c TimeZone=UTC'),
      ordinary: session('-c client_encoding=UTF8 -c TimeZone=UTC', (url) => {
        url.username = role
        url.password = suffix
      }),
      changed: session(
        '-c client_encoding=UTF8 -c TimeZone=Asia/Tokyo -c DateStyle=SQL,DMY -c IntervalStyle=iso_8601 -c extra_float_digits=-3 -c array_nulls=off -c quote_all_identifiers=on -c bytea_output=escape -c xmlbinary=hex -c xmloption=document -c timezone_abbreviations=India -c lc_monetary=C -c lc_numeric=POSIX -c lc_time=C',
      ),
      latin: session('-c client_encoding=UTF8', (url) => {
        url.pathname = `/${database}`
      }),
    }
    const expected: Record<string, Report[]> = {}
    for (const url of Object.values(urls))
      expected[url] = await overPg(url, (client) => typescriptReports(fromPg(client)))

    const filled = {
      serverEncoding: 'UTF8',
      clientEncoding: 'UTF8',
      defaultCollation: null,
      defaultCtype: 'en_US.UTF-8',
      regexCharacterProfile: 'glibc 2.41',
      nativeByteOrder: 'little',
      maxIdentifierBytes: 63,
      trigonometry: null,
      mathLibrary: null,
      identifierInput: { binaryPrefix: true, bareHexPrefix: false, longBits: 64 },
      arrayNulls: true,
      quoteAllIdentifiers: false,
      byteaOutput: 'hex',
      timeZoneAbbreviations: 'Default',
      timeZone: 'UTC',
      intervalStyle: 'postgres',
      dateStyle: 'ISO, MDY',
      xmlOption: 'content',
      xmlBinary: 'base64',
      timeLocale: null,
      moneyLocale: null,
      numericLocale: null,
      moneyFractionDigits: 2,
      extraFloatDigits: 1,
      xpathRecursionLimit: null,
      xpathPowerOfTenBits: null,
    }
    const gaps: Gap[] = [
      ['defaultCollation', unimplemented('en_US.utf8')],
      ['trigonometry', unread],
      ['mathLibrary', unread],
      ['timeLocale', unimplemented('en_US.utf8')],
      ['moneyLocale', unimplemented('en_US.utf8')],
      ['numericLocale', unimplemented('en_US.utf8')],
      ['xpathRecursionLimit', unread],
      ['xpathPowerOfTenBits', unread],
    ]
    const version = await overPg(serverUrl!, async (client) =>
      Number((await client.query('SHOW server_version_num')).rows[0].server_version_num),
    )
    const contradiction = [['timeZone', 'Pacific/Chatham', 'UTC']]
    const open = (without: string[]) => gaps.filter(([name]) => !without.includes(name))
    expect(expected[urls.plain]).toEqual([
      { settings: filled, gaps, collation: ['default', true, false], version },
      { error: expect.stringContaining('defaultCollation is not known'), contradictions: [], gaps },
      {
        error:
          'pgsid: the settings do not hold for the server: timeZone is given as "Pacific/Chatham" and the server has "UTC"',
        contradictions: contradiction,
        gaps: [],
      },
      { error: expect.any(String), contradictions: contradiction, gaps },
      {
        settings: { ...filled, mathLibrary: 'musl', xpathRecursionLimit: 100 },
        gaps: open(['mathLibrary', 'xpathRecursionLimit']),
        collation: ['default', true, false],
        version,
      },
      {
        error: expect.any(String),
        contradictions: [
          [
            'identifierInput',
            'binaryPrefix on, bareHexPrefix on, longBits 32',
            'binaryPrefix on, bareHexPrefix off, longBits 64',
          ],
        ],
        gaps: [],
      },
      { settings: filled, gaps, collation: ['default', true, false], version },
    ])
    expect(expected[urls.ordinary]).toEqual(expected[urls.plain])
    expect(expected[urls.changed]![0]).toEqual({
      settings: {
        ...filled,
        arrayNulls: false,
        quoteAllIdentifiers: true,
        byteaOutput: 'escape',
        timeZoneAbbreviations: null,
        timeZone: 'Asia/Tokyo',
        intervalStyle: 'iso_8601',
        dateStyle: 'SQL, DMY',
        xmlOption: 'document',
        xmlBinary: 'hex',
        timeLocale: 'C',
        moneyLocale: 'C',
        numericLocale: 'C',
        extraFloatDigits: -3,
      },
      gaps: [
        ...gaps.slice(0, 3),
        ['timeZoneAbbreviations', unimplemented('India')],
        ...gaps.slice(6),
      ],
      collation: ['default', true, false],
      version,
    })
    expect(expected[urls.latin]![0]).toMatchObject({
      settings: {
        serverEncoding: 'LATIN1',
        defaultCollation: 'C',
        defaultCtype: 'C',
        regexCharacterProfile: 'glibc 2.41',
      },
      collation: ['default', true, true],
    })
    for (const program of programs)
      expect(await program.reports(Object.values(urls)), program.name).toEqual(expected)
  }, 120_000)

  it("shares a transaction's and a pool's settings, and gives them back as they can be given", async () => {
    const pool = new pg.Pool({ connectionString: session('-c TimeZone=UTC') })
    try {
      const connected = await connect(fromPg(pool))
      if (!connected.ok) throw connected.error
      const again = await connect(fromPg(pool), connected.value.settings)
      expect(again.ok && again.value.settings).toEqual(connected.value.settings)
      const client = await pool.connect()
      const shared = connected.value.with(fromPg(client))
      expect(shared.settings).toBe(connected.value.settings)
      expect(shared.serverVersion).toBe(connected.value.serverVersion)
      expect((await shared.queryText('SELECT 1', [])).rows).toEqual([['1']])
      client.release()
    } finally {
      await pool.end()
    }
  })
})
