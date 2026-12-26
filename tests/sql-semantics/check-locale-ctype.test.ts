import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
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
  settingCollationCtype,
  settingCtype,
  settingCtypeAscii,
} from '../../packages/runtime/src/evaluator/pg_catalog/ctype.js'
import { regexProfiledPgCatalogLowerHcg0 } from '../../packages/runtime/src/evaluator/pg_catalog/text_case.js'
import { makeTextValue } from '../../packages/runtime/src/evaluator/checkruntime/values.js'
import { ctypeLibraries } from '../../packages/runtime/src/evaluator/pg_catalog/ctype_tables.generated.js'
import { connectionSettingsQuery } from '../../packages/runtime/src/connection-query.js'
import { collationC } from '../../packages/runtime/src/pg/collation.js'
import { regexCharacterProfile } from '../../packages/runtime/src/settings.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
// A server with the locales the captured answers are under: given one, they are captured again.
const localeServerUrl = process.env['PGSID_TEST_LOCALE_SERVER_URL']
const answersPath = join(import.meta.dirname, '../fixtures/locale-ctype/answers.json')

// The library of the servers the outcomes are compared with.
const library = 'glibc 2.41'
const held = ctypeLibraries.slice(1)
const classes =
  'digit alpha upper space alnum ascii blank cntrl graph lower print punct xdigit word'.split(' ')

describe('the libraries', () => {
  it('are those a profile may name, and no other', () => {
    for (const name of ctypeLibraries)
      expect(regexCharacterProfile(name)).toMatchObject({ ok: true })
    for (const name of ['glibc 2.25', 'glibc 2.4', 'glibc 2.410', '2.41', 'musl', ''])
      expect(regexCharacterProfile(name)).toMatchObject({ ok: false })
  })

  it('are packed and written from the measured files', async () => {
    await promisify(execFile)(process.execPath, [
      join(import.meta.dirname, '../../tools/check-glibc-ctype/generate.mjs'),
      '--check',
    ])
  })

  it('have every locale of a release, and no other', () => {
    const known = (name: string, ranges: string = library) => settingCtype(name, true, ranges)
    const decided = (name: string, ranges?: string) => known(name, ranges) >= 8
    for (const name of [
      'C.UTF-8',
      'en_US.UTF-8',
      'de_DE.UTF-8@euro',
      'am_ET.UTF-8',
      'am_ET',
      'gez_ER.UTF-8@abegede',
      'tr_TR.UTF-8',
      'tt_RU.UTF-8@iqtelif',
      'km_KH.UTF-8',
    ])
      expect(decided(name), name).toBe(true)
    // A name without a codeset stands for an encoding of one byte in most locales.
    for (const name of ['en_US', 'en_US.ISO-8859-1', 'xx_XX.UTF-8', '', 'c'])
      expect(known(name), name).toBe(0)
    expect(known('C')).toBe(1)
    // What the library does not tell is what every held one says of ASCII, and without a library
    // C.UTF-8 has the ASCII letters, digits and spaces of C.
    expect(decided('tr_TR.UTF-8', 'glibc')).toBe(true)
    expect(known('C.UTF-8', 'glibc 2.34')).toBe(known('C.UTF-8', 'glibc'))
    expect(known('C.UTF-8', 'glibc 2.35')).not.toBe(known('C.UTF-8', 'glibc'))
    expect(['C.UTF-8', 'en_US.UTF-8', 'tr_TR.UTF-8'].map((name) => known(name, ''))).toEqual([
      5, 0, 0,
    ])
    // The bytes of another encoding are ASCII at most, and in Turkish not mapped alike everywhere.
    expect(
      ['en_US.UTF-8', 'tr_TR.UTF-8'].map((name) => settingCtype(name, false, library)),
    ).toEqual([2, 0])
    // A captured profile is the database's own.
    const captured = '0,1114111,0'
    expect([known('en_US.UTF-8', captured), known('tr_TR.UTF-8', captured)]).toEqual([3, 4])
    expect(settingCollationCtype('en_US.UTF-8', true, captured)).toBe(0)
    expect(
      [known('en_US.UTF-8'), known('tr_TR.UTF-8'), 1, 2, 3, 4, 5, 0].map(settingCtypeAscii),
    ).toEqual([true, false, true, true, true, false, true, false])
  })

  it('make of ASCII under a version that is not held what every held one makes of it', () => {
    const told = (name: string, ranges: string) => {
      const ctype = settingCollationCtype(name, true, ranges)
      const spans = ctypeClasses(ctype, ranges)
      const cases = ctypeCases(ctype, '')
      return Array.from({ length: 127 }, (_, index) => {
        const point = index + 1
        const span = spans.findIndex((last, at) => at % 3 === 1 && last >= point)
        const at = cases.findIndex((entry, place) => place % 3 === 0 && entry === point)
        return [spans[span + 1], ...(at < 0 ? [point, point] : cases.slice(at + 1, at + 3))]
      })
    }
    for (const name of ['en_US.UTF-8', 'tr_TR.UTF-8', 'am_ET.UTF-8'])
      for (const version of held) expect(told(name, version)).toEqual(told(name, 'glibc'))
    // One release has other punctuation in Khmer, so the characters it differs in are left open.
    const lower = (text: string, ranges: string) =>
      regexProfiledPgCatalogLowerHcg0(
        makeTextValue(text),
        settingCollationCtype('km_KH.UTF-8', true, ranges),
        ranges,
        '',
      ).kind
    expect([lower('A', 'glibc'), lower('$', 'glibc'), lower('$', library)]).toEqual([
      'Value',
      'Unknown',
      'Value',
    ])
  })
})

const profiles: { name: string; sql: string; reads: 'a' | 'both' | 'none' }[] = [
  { name: 'lower', sql: 'lower(a) = b', reads: 'a' },
  { name: 'upper', sql: 'upper(a) = b', reads: 'a' },
  { name: 'initcap', sql: 'initcap(a) = b', reads: 'a' },
  { name: 'ilike', sql: 'a ILIKE b', reads: 'both' },
  { name: 'not_ilike', sql: 'a NOT ILIKE b', reads: 'both' },
  { name: 'regex', sql: 'a ~ b', reads: 'both' },
  { name: 'regex_insensitive', sql: 'a ~* b', reads: 'both' },
  { name: 'not_regex', sql: 'a !~ b', reads: 'both' },
  { name: 'regexp_like', sql: "regexp_like(a, b, 'i')", reads: 'both' },
  { name: 'regexp_count', sql: 'regexp_count(a, b) = 1', reads: 'both' },
  { name: 'regexp_replace', sql: "regexp_replace(a, b, 'x') = a", reads: 'both' },
  { name: 'regexp_substr', sql: 'regexp_substr(a, b) = a', reads: 'both' },
  { name: 'regexp_match', sql: 'regexp_match(a, b) = ARRAY[a::text]', reads: 'both' },
  { name: 'substring', sql: 'substring(a, b) = a', reads: 'both' },
  { name: 'email', sql: "a ~* '^[a-z]+@'", reads: 'a' },
  { name: 'like', sql: 'a LIKE b', reads: 'none' },
  {
    name: 'jsonpath',
    sql: `jsonb_path_match(to_jsonb(a), '$ like_regex "^[i-k]+$" flag "i"')`,
    reads: 'a',
  },
]
// Whether what the row's strings say is ASCII alone, in what they write and in what that names.
const rows: [string | null, string | null][] = [
  ['Abc', 'abc'],
  ['abc', 'ABC'],
  ['hello world', 'Hello World'],
  ['user@example.com', '^[a-z]+@'],
  ['USER@example.com', '^[a-z]+@'],
  ['A1', '[[:alpha:]][[:digit:]]'],
  ['$', '[[:punct:]]'],
  ['a b', '\\s'],
  ['a', '('],
  ['istanbul', 'ISTANBUL'],
  ['É', 'é'],
  ['é', '[[:alpha:]]'],
  ['Élan été', 'Élan Été'],
  ['ß', '\\w'],
  ['é@x', '^[a-z]+@'],
  ['É@x', '^[a-zé]+@'],
  // The Kelvin sign, the long s and the dotted capital are cased to ASCII letters or from them.
  ['\u212a', 'k'],
  ['k', '\u212a'],
  ['\u017f', 's'],
  ['\u0130', 'i'],
  ['\u0131', 'I'],
  ['Σ', 'ς'],
  ['ΟΔΟΣ', 'οδος'],
  ['ǆ', 'ǅ'],
  ['\u0663', '\\d'],
  ['\u2003', '\\s'],
  ['\u00a0', '[[:space:]]'],
  ['\u1c89', '\u1c8a'],
  ['漢字', '^[[:alpha:]]+$'],
  ['😀', '[[:punct:]]'],
  ['k', '\\u212A'],
  // What Turkish and Ethiopian locales make otherwise.
  ['I', 'i'],
  ['i', 'I'],
  ['İ', 'i'],
  ['I', 'ı'],
  ['i', 'İ'],
  ['ı', 'I'],
  ['I', '[a-z]'],
  ['i', '[A-Z]'],
  ['İ', '[a-z]'],
  ['ISPARTA ili', 'ısparta ili'],
  ['istanbul', 'İSTANBUL'],
  ['ırmak ili', 'Irmak İli'],
  ['\u1361', '\\s'],
  ['ሀ\u1361ለ', '^\\w+[[:space:]]\\w+$'],
  ['ሀ\u1361ለ', '[[:punct:]]'],
  [null, 'a'],
  ['a', null],
]
// A pattern whose own reading the character type decides stays open in every one but C.
const opens = (row: [string | null, string | null]): boolean => row[1]?.startsWith('(?x)') === true
rows.push(['a', '(?x)a|\u2003*'])

interface Context {
  name: string
  // The server's collation the outcomes are those of.
  collation: string
  // How far the character type is told: of every character, of ASCII alone, of that but its
  // punctuation, or not at all.
  known: 'all' | 'ascii' | 'letters' | 'none'
  context: CheckExecutionContext
}
const settings = (defaultCtype: string, profile?: string): CheckExecutionContext =>
  ({
    defaultCtype,
    serverEncoding: 'UTF8',
    ...(profile === undefined ? {} : { regexCharacterProfile: profile }),
  }) as CheckExecutionContext
const contexts: Context[] = [
  {
    name: 'english',
    collation: 'en_US.utf8',
    known: 'all',
    context: settings('en_US.UTF-8', library),
  },
  { name: 'c_utf8', collation: 'C.utf8', known: 'all', context: settings('C.UTF-8', library) },
  { name: 'c', collation: 'C', known: 'all', context: settings('C') },
  {
    name: 'unversioned',
    collation: 'en_US.utf8',
    known: 'ascii',
    context: settings('en_US.UTF-8', 'glibc'),
  },
  {
    name: 'uncovered',
    collation: 'C.utf8',
    known: 'ascii',
    context: settings('C.UTF-8', 'glibc 2.34'),
  },
  {
    name: 'libraryless',
    collation: 'en_US.utf8',
    known: 'none',
    context: settings('en_US.UTF-8'),
  },
  {
    name: 'libraryless_c_utf8',
    collation: 'C.utf8',
    known: 'letters',
    context: settings('C.UTF-8'),
  },
  { name: 'unknown', collation: 'en_US.utf8', known: 'none', context: { serverEncoding: 'UTF8' } },
]
// The same under collations the catalog names, in a database whose own character type is C.
const collated: Context[] = [
  { name: 'column', collation: 'en_US.utf8', known: 'all', context: settings('C', library) },
  { name: 'clause', collation: 'en_US.utf8', known: 'all', context: settings('C', library) },
  { name: 'domain', collation: 'en_US.utf8', known: 'all', context: settings('C', library) },
  {
    name: 'column_unversioned',
    collation: 'en_US.utf8',
    known: 'ascii',
    context: settings('C', 'glibc'),
  },
  { name: 'column_libraryless', collation: 'en_US.utf8', known: 'none', context: settings('C') },
  // A library that has no such locale is taken as one whose version is not known.
  {
    name: 'column_lacking',
    collation: 'C.utf8',
    known: 'ascii',
    context: settings('C', 'glibc 2.34'),
  },
]
// What the database's own locale and an explicit collation make of the same in other locales, whose
// answers are captured from a server that has them.
const stated = (locale: string): CheckExecutionContext => {
  const ctype = settingCtype(locale, true, library)
  return {
    defaultCtype: locale,
    serverEncoding: 'UTF8',
    regexCharacterProfile: {
      ranges: ctypeClasses(ctype, library),
      cases: ctypeCases(ctype, ''),
    },
  } as unknown as CheckExecutionContext
}
const locales: { [name: string]: string } = { turkish: 'tr_TR', ethiopian: 'am_ET' }
const captured: Context[] = Object.entries(locales).flatMap(([name, locale]) => [
  {
    name: `${name}_own`,
    collation: `own ${locale}`,
    known: 'all' as const,
    context: settings(`${locale}.UTF-8`, library),
  },
  {
    name: `${name}_own_unversioned`,
    collation: `own ${locale}`,
    known: 'ascii' as const,
    context: settings(`${locale}.UTF-8`, 'glibc'),
  },
  ...(name === 'turkish'
    ? [
        {
          name: `${name}_own_captured`,
          collation: `own ${locale}`,
          known: 'all' as const,
          context: stated(`${locale}.UTF-8`),
        },
      ]
    : []),
  {
    name: `${name}_own_libraryless`,
    collation: `own ${locale}`,
    known: 'none' as const,
    context: settings(`${locale}.UTF-8`),
  },
])
const capturedCollated: Context[] = Object.entries(locales).flatMap(([name, locale]) => [
  {
    name: `${name}_column`,
    collation: `${locale}.utf8`,
    known: 'all' as const,
    context: settings('C', library),
  },
  {
    name: `${name}_column_unversioned`,
    collation: `${locale}.utf8`,
    known: 'ascii' as const,
    context: settings('C', 'glibc'),
  },
])
const columnsOf = (name: string): [string, string] =>
  name.startsWith('turkish')
    ? ['ta', 'tb']
    : name.startsWith('ethiopian')
      ? ['ma', 'mb']
      : name === 'column_lacking'
        ? ['ca', 'cb']
        : name.startsWith('domain')
          ? ['da', 'db']
          : ['ea', 'eb']

const ascii = (text: string | null): boolean => text === null || /^[\x00-\x7f]*$/u.test(text)
const value = (v: string): Input => ({ kind: 'Value', value: v })
const written = (text: string | null): Input => (text === null ? { kind: 'Null' } : value(text))

// What a server answers for a check of the row, or its error's code: under a collation, or under the
// database's own.
const answered = async (
  client: pg.Client,
  sql: string,
  collation: string | undefined,
  [a, b]: [string | null, string | null],
): Promise<Outcome> => {
  const clause = collation === undefined ? '' : ` COLLATE "${collation}"`
  try {
    const { rows: answer } = await client.query(
      `SELECT (${sql}) AS value FROM (SELECT $1::text${clause} AS a, $2::text${clause} AS b) AS args`,
      [a, b],
    )
    const said = answer[0].value as boolean | null
    return { kind: said === null ? 'Null' : said ? 'True' : 'False' }
  } catch (cause) {
    const code = (cause as { code?: string }).code
    if (code === undefined) throw cause
    return { kind: 'Error', value: { state: parseInt(code, 36) } } as Outcome
  }
}
// A server's classes of every character, in runs, and its characters with another case.
const facts = async (client: pg.Client, collation: string) => {
  const tests = classes.map(
    (name, bit) => `(c ~ '${name === 'word' ? '\\w' : `[[:${name}:]]`}')::int * ${1 << bit}`,
  )
  const { rows: read } = await client.query(
    `WITH points AS MATERIALIZED (
       SELECT n, chr(n) COLLATE "${collation}" AS c FROM generate_series(1, 1114111) AS n
        WHERE n NOT BETWEEN 55296 AND 57343
     ), told AS MATERIALIZED (
       SELECT n, ${tests.join(' + ')} AS mask, ascii(lower(c)) AS lower, ascii(upper(c)) AS upper FROM points
     ), runs AS (
       SELECT n, mask, n - row_number() OVER (PARTITION BY mask ORDER BY n) AS run FROM told
     )
     SELECT (SELECT json_agg(json_build_array(first, last, mask) ORDER BY first) FROM (
              SELECT min(n) AS first, max(n) AS last, mask FROM runs GROUP BY mask, run) AS spans) AS ranges,
            (SELECT json_agg(json_build_array(n, lower, upper) ORDER BY n) FROM told
              WHERE lower <> n OR upper <> n) AS cases`,
  )
  return read[0] as {
    ranges: [number, number, number][]
    cases: [number, number, number][]
  }
}
// The facts a list of runs and of cases states, in the server's form.
const agree = (
  read: Awaited<ReturnType<typeof facts>>,
  ranges: readonly number[],
  cases: readonly number[],
) => {
  const masks = new Int32Array(0x110000)
  for (let index = 0; index < ranges.length; index += 3)
    masks.fill(ranges[index + 2]!, ranges[index]!, ranges[index + 1]! + 1)
  const wrong: unknown[] = []
  for (const [first, last, mask] of read.ranges)
    for (let point = first; point <= last; point++)
      if (masks[point] !== mask) wrong.push([point, masks[point], mask])
  expect(wrong.slice(0, 10)).toEqual([])
  const changed: number[][] = []
  for (let index = 0; index < cases.length; index += 3) {
    const entry = cases.slice(index, index + 3)
    if (entry[1] !== entry[0] || entry[2] !== entry[0]) changed.push(entry)
  }
  expect(changed).toEqual(read.cases)
}

// The checks as the catalog of a database in process has them, and its collations.
let catalog: CatalogSnapshot
beforeAll(async () => {
  const db = await PGlite.create()
  const under = (name: string) => {
    const [a, b] = columnsOf(name)
    const clause = name === 'clause' ? ' COLLATE "en_US"' : ''
    return (sql: string) => sql.replace(/\ba\b(?!-)/gu, a + clause).replace(/\bb\b/gu, b)
  }
  const constraints = (items: Context[]) =>
    items
      .flatMap(({ name }) =>
        profiles.map(
          (profile) => `CONSTRAINT ${name}_${profile.name} CHECK (${under(name)(profile.sql)})`,
        ),
      )
      .join(', ')
  try {
    await db.exec(`
      CREATE COLLATION turkish (provider = libc, locale = 'tr_TR.UTF-8');
      CREATE COLLATION ethiopian (provider = libc, locale = 'am_ET');
      CREATE COLLATION coded (provider = libc, locale = 'C.UTF-8');
      CREATE DOMAIN english AS text COLLATE "en_US";
      CREATE TABLE plain (a text, b text, ${profiles
        .map(({ name, sql }) => `CONSTRAINT plain_${name} CHECK (${sql})`)
        .join(', ')});
      CREATE TABLE collated (ea text COLLATE "en_US", eb text COLLATE "en_US",
        ta text COLLATE turkish, tb text COLLATE turkish,
        ma text COLLATE ethiopian, mb text COLLATE ethiopian,
        ca text COLLATE coded, cb text COLLATE coded, da english, db english,
        ${constraints([...collated, ...capturedCollated])});
    `)
    catalog = await snapshotCatalog(db)
  } finally {
    await db.close()
  }
}, 60_000)

// Compares what every target makes of the rows with the answers, or with none where the character
// type does not tell.
const compare = async (
  plain: Context[],
  explicit: Context[],
  answer: (sql: string, collation: string, row: [string | null, string | null]) => Promise<Outcome>,
) => {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-locale-ctype-'))
  try {
    const names: string[] = []
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const answers = new Map<string, Outcome>()
    const group = async (table: string, item: Context, prefix: string) => {
      const info = catalog.tables.find(({ name }) => name === table)!
      const [a, b] = table === 'plain' ? ['a', 'b'] : columnsOf(item.name)
      const checks = []
      for (const profile of profiles) {
        const name = `${item.name}_${profile.name}`
        names.push(name)
        const lowered = lowerTableCheck(
          info,
          info.constraints.find((c) => c.name === prefix + profile.name)!,
          catalog.enums,
          catalog.domains,
          'stored',
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
        )!
        checks.push({
          identity: { schema: 'public', kind: 'table' as const, owner: table, constraint: name },
          expression: portableCheckAtoms(lowered.expression),
        })
        for (const row of rows) {
          // The path matches by the database's character type, whatever the column's.
          if (profile.name === 'jsonpath' && table !== 'plain') continue
          const key = JSON.stringify([profile.name, item.collation, row])
          if (!answers.has(key)) answers.set(key, await answer(profile.sql, item.collation, row))
          const read = profile.reads === 'a' ? [row[0]] : row
          const pattern = /reg|sub/u.test(profile.name)
          const plain = read.every(ascii) && !(pattern && /\\u/u.test(read[1] ?? ''))
          // Case mapping cannot fail, so a NULL beside it decides a strict comparison.
          const settled =
            profile.reads === 'none' ||
            (profile.name === 'email' || profile.name === 'jsonpath'
              ? row[0] === null
              : row.includes(null))
          const told =
            item.known === 'all' ||
            (plain && item.known === 'ascii') ||
            (plain &&
              item.known === 'letters' &&
              !(pattern && read[1]?.includes('[:punct:]') === true))
          const declined = opens(row) && pattern && item.collation !== 'C'
          fixtures.push({
            name,
            row: { [a!]: written(row[0]), [b!]: written(row[1]) },
            expected:
              !settled && !told
                ? { kind: 'Unknown' }
                : !settled && declined
                  ? { kind: 'Unimplemented' }
                  : answers.get(key)!,
          })
        }
      }
      return prepareCheckRustGroup(checks, item.context)
    }
    const groups = []
    for (const item of plain) groups.push(await group('plain', item, 'plain_'))
    for (const item of explicit) groups.push(await group('collated', item, `${item.name}_`))
    for (const { checks } of groups)
      for (const check of checks) expect(check.kind, JSON.stringify(check)).toBe('supported')
    const evaluatorSource = groups.map((item) => item.evaluatorSource!).join('\n')
    await runCheckParity(
      directory,
      'pgsid-locale-ctype',
      {
        checks: groups.flatMap((item) => item.checks),
        evaluatorSource,
        source: assembleWrittenCheckRust({
          source: evaluatorSource,
          callsTimezone: groups.some((item) => item.callsTimezone),
          callables: [...new Set(groups.flatMap((item) => item.callables ?? []))],
        }),
        requiresRegex: true,
      },
      names,
      fixtures,
    )
    expect(fixtures.filter(({ expected }) => expected.kind === 'Unknown').length).toBeLessThan(
      fixtures.length / 2,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe.skipIf(serverUrl === undefined)('against a server', () => {
  let client: pg.Client
  beforeAll(async () => {
    client = new pg.Client({ connectionString: serverUrl! })
    await client.connect()
    const { rows: version } = await client.query(
      `SELECT pg_collation_actual_version('"en_US.utf8"'::regcollation) AS version`,
    )
    expect(`glibc ${version[0].version}`).toBe(library)
  })
  afterAll(() => client?.end())

  const tables = (locale: string): [number[], number[]] => {
    const ctype = settingCollationCtype(locale, true, library)
    return [ctypeClasses(ctype, library), ctypeCases(ctype, '')]
  }
  it.each([
    ['en_US.utf8', ...tables('en_US.UTF-8')],
    ['C.utf8', ...tables('C.UTF-8')],
    [
      'C',
      ...(({ ranges, cases }) => [[...ranges], [...cases]] as [number[], number[]])(
        collationC.regexCharacterProfile!.value as { ranges: number[]; cases: number[] },
      ),
    ],
  ])(
    'has the classes and the cases of every character under %s',
    async (collation, ranges, cases) => agree(await facts(client, collation), ranges, cases),
    120_000,
  )

  it('is told from one of the same version with other tables', async () => {
    const reported = async (query: string) =>
      (await client.query(query)).rows[0].regexCharacterProfile as string
    const release = / 2\.41=([xX]+)/u
    expect(connectionSettingsQuery).toMatch(release)
    expect(await reported(connectionSettingsQuery)).toBe(library)
    expect(await reported(connectionSettingsQuery.replace(release, ' 2.41=x 2.41-other=$1'))).toBe(
      'glibc 2.41-other',
    )
    expect(await reported(connectionSettingsQuery.replace(release, ' 2.41=x'))).toBe(
      'glibc 2.41 (changed)',
    )
  })

  it('gives a pattern and a case function its answer in every target, or none', async () => {
    await compare(contexts, collated, (sql, collation, row) =>
      answered(client, sql, collation, row),
    )
  }, 600_000)
})

// The captured answers of the locales: of each what it makes of the characters it differs in from
// the common table, and what each check says of each row, as a letter or an error's code.
interface Answers {
  source: string
  changes: { [collation: string]: { classes: number[][]; cases: number[][] } }
  checks: { [collation: string]: { [sql: string]: { [row: string]: string } } }
}
const letters: { [letter: string]: Outcome } = {
  t: { kind: 'True' },
  f: { kind: 'False' },
  n: { kind: 'Null' },
}

describe('under locales that differ from the common table', () => {
  let answers: Answers
  const differing = [
    'tr_TR',
    'az_AZ',
    'ku_TR',
    'crh_UA',
    'am_ET',
    'ti_ER',
    'gez_ER@abegede',
    'km_KH',
  ]
  const collationOf = (locale: string) => locale.replace(/(?=@|$)/u, '.utf8')

  // Reads the answers of a server that has the locales, in databases of their own.
  const capture = async (): Promise<Answers> => {
    const over = async <Value>(database: string, use: (client: pg.Client) => Promise<Value>) => {
      const address = new URL(localeServerUrl!)
      address.pathname = `/${database}`
      const client = new pg.Client({ connectionString: address.href })
      await client.connect()
      try {
        return await use(client)
      } finally {
        await client.end()
      }
    }
    const read: Answers = { source: '', changes: {}, checks: {} }
    const checked = async (client: pg.Client, label: string, collation: string | undefined) => {
      const said: Answers['checks'][string] = (read.checks[label] = {})
      for (const { sql } of profiles) {
        said[sql] = {}
        for (const row of rows) {
          const outcome = await answered(client, sql, collation, row)
          said[sql]![JSON.stringify(row)] =
            Object.keys(letters).find((letter) => letters[letter]!.kind === outcome.kind) ??
            String((outcome as { value: { state: number } }).value.state)
        }
      }
    }
    await over('postgres', async (client) => {
      const { rows: version } = await client.query(
        `SELECT version(), pg_collation_actual_version('"tr_TR.utf8"'::regcollation) AS library`,
      )
      expect(`glibc ${version[0].library}`).toBe(library)
      read.source = version[0].version
      const spread = ({ ranges, cases }: Awaited<ReturnType<typeof facts>>) => {
        const masks = new Map<number, number>()
        for (const [first, last, mask] of ranges)
          for (let point = first; point <= last; point++) masks.set(point, mask)
        return { masks, cases: new Map(cases.map(([point, ...to]) => [point, to])) }
      }
      const common = spread(await facts(client, 'en_US.utf8'))
      for (const locale of differing) {
        const own = spread(await facts(client, collationOf(locale)))
        const differs = [...own.masks].filter(([point, mask]) => common.masks.get(point) !== mask)
        const cased = [...new Set([...own.cases.keys(), ...common.cases.keys()])]
          .sort((a, b) => a - b)
          .filter((point) => String(own.cases.get(point)) !== String(common.cases.get(point)))
          .map((point) => [point, ...(own.cases.get(point) ?? [point, point])])
        read.changes[locale] = { classes: differs, cases: cased }
      }
      for (const locale of Object.values(locales)) {
        await checked(client, collationOf(locale), collationOf(locale))
        await client.query(
          `CREATE DATABASE "own_${locale}" TEMPLATE template0 LOCALE '${locale}.UTF-8'`,
        )
      }
    })
    for (const locale of Object.values(locales))
      await over(`own_${locale}`, (client) => checked(client, `own ${locale}`, undefined))
    await over('postgres', async (client) => {
      for (const locale of Object.values(locales))
        await client.query(`DROP DATABASE "own_${locale}"`)
    })
    return read
  }

  beforeAll(async () => {
    if (localeServerUrl !== undefined)
      await writeFile(answersPath, `${JSON.stringify(await capture(), undefined, 1)}\n`)
    answers = JSON.parse(await readFile(answersPath, 'utf8')) as Answers
  }, 600_000)

  it.each(differing)('has the classes and the cases of %s', (locale) => {
    const tables = (name: string) => {
      const ctype = settingCollationCtype(name.replace(/(?=@|$)/u, '.UTF-8'), true, library)
      const ranges = ctypeClasses(ctype, library)
      const masks = new Map<number, number>()
      for (let index = 0; index < ranges.length; index += 3)
        for (let point = ranges[index]!; point <= ranges[index + 1]!; point++)
          masks.set(point, ranges[index + 2]!)
      const cases = ctypeCases(ctype, '')
      const mapped = new Map<number, number[]>()
      for (let index = 0; index < cases.length; index += 3)
        mapped.set(cases[index]!, cases.slice(index + 1, index + 3))
      return { masks, mapped }
    }
    const [own, common] = [tables(locale), tables('en_US')]
    expect({
      classes: [...own.masks].filter(([point, mask]) => common.masks.get(point) !== mask),
      cases: [...own.mapped]
        .filter(([point, to]) => String(common.mapped.get(point) ?? [point, point]) !== String(to))
        .map(([point, to]) => [point, ...to]),
    }).toEqual(answers.changes[locale])
  })

  it('gives a pattern and a case function the answers of the server in every target', async () => {
    await compare(captured, capturedCollated, async (sql, collation, row) => {
      const said = answers.checks[collation]![sql]![JSON.stringify(row)]!
      return (
        letters[said] ?? ({ kind: 'Error', value: { state: Number(said) } } as unknown as Outcome)
      )
    })
  }, 600_000)
})
