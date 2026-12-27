import { beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import {
  assembleWrittenCheckRust,
  prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import {
  ctypeCases,
  ctypeClasses,
  settingCtype,
} from '../../packages/runtime/src/evaluator/pg_catalog/ctype.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'

// The names of months and days a TM template reads, under each kind of character type.

// A server whose answers are the captured ones: given one, they are captured again.
const localeServerUrl = process.env['PGSID_TEST_LOCALE_SERVER_URL']
const path = join(import.meta.dirname, '../fixtures/locale-ctype/names.json')

const library = 'glibc 2.41'
const databases: { [label: string]: string } = {
  c: "LOCALE 'C'",
  english: "LOCALE 'en_US.UTF-8'",
  turkish: "LOCALE 'tr_TR.UTF-8'",
  builtin: "LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8'",
  fast: "LOCALE_PROVIDER builtin BUILTIN_LOCALE 'PG_UNICODE_FAST'",
}

const hex = (call: string, type: string) => `encode(${type}_send(${call}), 'hex') COLLATE "C"`
const forms: { [name: string]: string } = {
  date: hex('to_date(input, picture)', 'date'),
  instant: hex('to_timestamp(input, picture)', 'timestamptz'),
  path: 'jsonb_path_query_first(to_jsonb(input), path)::text COLLATE "C"',
}
const rows: [string, string][] = [
  ...[
    'September',
    'SEPTEMBER',
    'september',
    'sePTember',
    'April',
    'APRIL',
    'april',
    'APRİL',
    'aprıl',
    'APRI\u0307L',
    'AUGUST',
    'March',
    'MARCH',
    'JULY',
    // Characters one of whose cases is a letter of ASCII, or several of them.
    'ſeptember',
    'auguſt',
    'auguﬆ',
    'auguﬅ',
    'AUGUﬆ',
    'marcẖ',
    'auguẗ',
    '\u212aarch',
    'Fébruary',
    'sept',
    'é',
    '1',
  ].map((name): [string, string] => [`${name} 2024`, 'TMMonth YYYY']),
  ...['Sep', 'SEP', 'ſep', 'APR', 'apr', 'JUNI', 'junı', 'Auguﬆ', 'auﬆ'].map(
    (name): [string, string] => [`${name} 2024`, 'TMMon YYYY'],
  ),
  ...['Friday', 'FRIDAY', 'friday', 'FRİDAY', 'frıday', 'ſaturday', 'ﬆaturday', 'Sunday'].map(
    (name): [string, string] => [`${name} 2024-09`, 'TMDay IYYY-IW'],
  ),
  ...['Fri', 'FRI', 'FRİ', 'frı', 'ſun', 'thu'].map((name): [string, string] => [
    `${name} 2024-09`,
    'TMDy IYYY-IW',
  ]),
  // A name that ends the text, and one that nothing separates from what follows.
  ['auguﬆ', 'TMMonth'],
  ['ſeptember', 'TMMonth'],
  ['AUGUST', 'TMMonth'],
  ['auguﬆ2024', 'TMMonthYYYY'],
  ['ſEP2024', 'TMMonYYYY'],
  ['', 'TMMonth'],
  [' ', 'TMMonth'],
  ['2024', 'YYYY TMMonth'],
  ['bad APRIL', 'YYYY TMMonth'],
]
const months =
  'January February March April May June July August September October November December'
const days = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'
const namesOf = (picture: string) =>
  (picture.startsWith('TMD') ? days : months)
    .split(' ')
    .map((name) => (/^TM(?:Mon(?!th)|Dy)/u.test(picture) ? name.slice(0, 3) : name))
// Whether the text has a name where the template reads one, as it is written in English.
const written = ([input, picture]: [string, string]) =>
  namesOf(picture).some((name) => input.startsWith(name))
// Whether a name is read as far as a character beyond ASCII, which it then turns on.
const beyond = ([input, picture]: [string, string], turkish: boolean) => {
  const [start] = /^[\x00-\x7f]*/u.exec(input)!
  if (start === input) return false
  const folded = (turkish ? start.replaceAll('I', 'ı') : start).toLowerCase()
  return namesOf(picture).some(
    (name) => name.length > start.length && name.toLowerCase().startsWith(folded),
  )
}
// Whether the template's name is reached at all.
const reached = ([input, picture]: [string, string]) => picture.startsWith('TM') && input !== ''

const settings = (
  locale: string | undefined,
  profile?: unknown,
  version?: number,
): CheckExecutionContext =>
  ({
    timeZone: 'UTC',
    timeZoneAbbreviations: 'Default',
    timeLocale: 'C',
    defaultCollation: 'C',
    serverEncoding: 'UTF8',
    ...(locale === undefined ? {} : { defaultCtype: locale }),
    ...(profile === undefined ? {} : { regexCharacterProfile: profile }),
    ...(version === undefined ? {} : { serverVersion: version }),
  }) as CheckExecutionContext
const stated = (locale: string) => {
  const ctype = settingCtype(locale, true, library, 0)
  return settings(locale, {
    ranges: ctypeClasses(ctype, library),
    cases: ctypeCases(ctype, ''),
  })
}
interface Context {
  // The database the outcomes are those of.
  database: string
  // How far the character type is told, by which a name in another case is read: of every character,
  // of ASCII alone, or not at all.
  known: 'all' | 'ascii' | 'none'
  context: CheckExecutionContext
}
const contexts: { [name: string]: Context } = {
  c: { database: 'c', known: 'all', context: settings('C') },
  english: { database: 'english', known: 'all', context: settings('en_US.UTF-8', library) },
  english_unversioned: {
    database: 'english',
    known: 'ascii',
    context: settings('en_US.UTF-8', 'glibc'),
  },
  english_stated: { database: 'english', known: 'all', context: stated('en_US.UTF-8') },
  english_libraryless: { database: 'english', known: 'none', context: settings('en_US.UTF-8') },
  turkish: { database: 'turkish', known: 'all', context: settings('tr_TR.UTF-8', library) },
  turkish_unversioned: {
    database: 'turkish',
    known: 'ascii',
    context: settings('tr_TR.UTF-8', 'glibc'),
  },
  turkish_stated: { database: 'turkish', known: 'all', context: stated('tr_TR.UTF-8') },
  turkish_libraryless: { database: 'turkish', known: 'none', context: settings('tr_TR.UTF-8') },
  builtin: {
    database: 'builtin',
    known: 'all',
    context: settings('C.UTF-8 (builtin)', undefined, 180006),
  },
  builtin_unversioned: {
    database: 'builtin',
    known: 'ascii',
    context: settings('C.UTF-8 (builtin)'),
  },
  fast: {
    database: 'fast',
    known: 'all',
    context: settings('PG_UNICODE_FAST (builtin)', undefined, 180006),
  },
  fast_unversioned: {
    database: 'fast',
    known: 'ascii',
    context: settings('PG_UNICODE_FAST (builtin)'),
  },
  // Of ASCII these are as the builtin locale of the name is.
  libraryless_c_utf8: { database: 'builtin', known: 'ascii', context: settings('C.UTF-8') },
  uncovered: { database: 'builtin', known: 'ascii', context: settings('C.UTF-8', 'glibc 2.34') },
  musl_unversioned: { database: 'builtin', known: 'ascii', context: settings('en_US', 'musl') },
  unknown: { database: 'english', known: 'none', context: settings(undefined) },
}

type Answers = {
  source: string
  databases: { [label: string]: { [row: string]: { [form: string]: string | null } } }
}

const pathOf = (picture: string) => `$.datetime(${JSON.stringify(picture)})`

const capture = async (address: string): Promise<Answers | undefined> => {
  const over = async <Value>(database: string, use: (client: pg.Client) => Promise<Value>) => {
    const url = new URL(address)
    url.pathname = `/${database}`
    const client = new pg.Client({ connectionString: url.href })
    await client.connect()
    try {
      return await use(client)
    } finally {
      await client.end()
    }
  }
  const read: Answers = { source: '', databases: {} }
  const { rows: version } = await over('postgres', (client) =>
    client.query(`SELECT version(), current_setting('server_version_num')::integer AS number`),
  )
  // An earlier release takes as many bytes of the text as the name has, whatever stands there, and
  // musl has no Turkish.
  if (version[0].number < 180006 || version[0].version.includes('linux-musl')) return undefined
  read.source = version[0].version
  for (const [label, made] of Object.entries(databases)) {
    const database = `pgsid_names_${label}`
    await over('postgres', (client) =>
      client.query(
        `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8' ${made.startsWith('LOCALE ') ? made : `${made} LOCALE 'C'`}`,
      ),
    )
    try {
      read.databases[label] = await over(database, async (client) => {
        await client.query(`SET TimeZone = 'UTC'; SET lc_time = 'C'`)
        const said: Answers['databases'][string] = {}
        for (const row of rows) {
          const answers: { [form: string]: string | null } = (said[JSON.stringify(row)] = {})
          for (const [form, sql] of Object.entries(forms))
            answers[form] = await client
              .query(
                `SELECT ${sql} AS value FROM (SELECT $1::text AS input, $2::text AS picture, $3::jsonpath AS path) AS args`,
                [...row, pathOf(row[1])],
              )
              .then(
                ({ rows: answer }) => answer[0].value as string | null,
                (cause: { code?: string }) => {
                  if (cause.code === undefined) throw cause
                  return `error ${cause.code}`
                },
              )
        }
        return said
      })
    } finally {
      await over('postgres', (client) => client.query(`DROP DATABASE ${database}`))
    }
  }
  return read
}

let answers: Answers
beforeAll(async () => {
  const read = localeServerUrl === undefined ? undefined : await capture(localeServerUrl)
  if (read) await writeFile(path, `${JSON.stringify(read, undefined, 1)}\n`)
  answers = JSON.parse(await readFile(path, 'utf8')) as Answers
}, 300_000)

it('reads the names of months and days as a server of each locale does, or not at all', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-localized-names-'))
  const db = await PGlite.create()
  try {
    // A column's own collation decides in a database of another.
    const collations = { english: '"en_US"', turkish: 'turkish', builtin: 'pg_c_utf8' }
    const tables = { plain: '', ...collations }
    await db.exec(`CREATE COLLATION turkish (provider = libc, locale = 'tr_TR.UTF-8');
      ${Object.entries(tables)
        .map(
          ([
            name,
            collation,
          ]) => `CREATE TABLE ${name} (input text ${collation && `COLLATE ${collation}`},
            picture text ${collation && `COLLATE ${collation}`}, path jsonpath, expected text,
            ${Object.entries(forms)
              .map(
                ([form, sql]) =>
                  `CONSTRAINT ${name}_${form} CHECK ((${sql}) IS NOT DISTINCT FROM expected)`,
              )
              .join(', ')});`,
        )
        .join('\n')}`)
    const catalog = await snapshotCatalog(db)
    const names: string[] = []
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const value = (text: string): Input => ({ kind: 'Value', value: text })
    const group = (label: string, table: string, item: Context) => {
      const info = catalog.tables.find(({ name }) => name === table)!
      // A path reads the database's own character type, whatever the column's.
      const read = Object.keys(forms).filter((form) => table === 'plain' || form !== 'path')
      const checks = read.map((form) => {
        const name = `${label}_${form}`
        names.push(name)
        for (const row of rows) {
          const answer = answers.databases[item.database]![JSON.stringify(row)]![form]!
          const told =
            !reached(row) ||
            (item.context.timeLocale !== undefined &&
              (item.known === 'all' ||
                (item.known === 'ascii' && !beyond(row, item.database === 'turkish')) ||
                written(row) ||
                // The functions pass the blanks before a name over, and a path does not.
                (form !== 'path' && row[0].trim() === '')))
          const failure = /^error (.*)$/u.exec(answer ?? '')?.[1]
          for (const expected of failure === undefined ? [answer, 'another'] : [null])
            fixtures.push({
              name,
              row: {
                input: value(row[0]),
                picture: value(row[1]),
                path: value(pathOf(row[1])),
                expected: expected === null ? { kind: 'Null' } : value(expected),
              },
              expected: !told
                ? { kind: 'Unknown' }
                : failure !== undefined
                  ? ({ kind: 'Error', value: { state: parseInt(failure, 36) } } as Outcome)
                  : { kind: expected === answer ? 'True' : 'False' },
            })
        }
        return {
          identity: { schema: 'public', kind: 'table' as const, owner: table, constraint: name },
          expression: portableCheckAtoms(
            lowerTableCheck(
              info,
              info.constraints.find((c) => c.name === `${table}_${form}`)!,
              catalog.enums,
              catalog.domains,
              'stored',
              catalog.rangeTypes,
              catalog.compositeTypeGraph,
            )!.expression,
          ),
        }
      })
      return prepareCheckRustGroup(checks, item.context)
    }
    const { timeLocale: _, ...timeless } = contexts['english']!.context
    const groups = [
      ...Object.entries(contexts).map(([label, item]) => group(label, 'plain', item)),
      group('timeless', 'plain', { ...contexts['english']!, context: timeless }),
      ...Object.keys(collations).map((label) =>
        group(`column_${label}`, label, {
          database: label,
          known: 'all',
          context: settings('C', library, 180006),
        }),
      ),
      group('column_libraryless', 'turkish', {
        database: 'turkish',
        known: 'none',
        context: settings('C'),
      }),
    ]
    for (const { checks } of groups)
      for (const check of checks) expect(check.kind, JSON.stringify(check)).toBe('supported')
    const evaluatorSource = groups.map((item) => item.evaluatorSource!).join('\n')
    await runCheckParity(
      directory,
      'pgsid-localized-names',
      {
        checks: groups.flatMap((item) => item.checks),
        evaluatorSource,
        source: assembleWrittenCheckRust({
          source: evaluatorSource,
          callsTimezone: groups.some((item) => item.callsTimezone),
          callables: [...new Set(groups.flatMap((item) => item.callables ?? []))],
          requiresRegex: true,
        }),
        requiresRegex: true,
      },
      names,
      fixtures,
    )
  } finally {
    await db.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 600_000)
