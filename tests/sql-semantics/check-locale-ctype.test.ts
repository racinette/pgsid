import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  ctypeRanges,
  settingCollationCtype,
  settingCtype,
} from '../../packages/runtime/src/evaluator/pg_catalog/ctype.js'
import { jsonpathMatchOprSession } from '../../packages/runtime/src/evaluator/pg_catalog/jsonpath_execute.js'
import { jsonpathFromTextUtf8 } from '../../packages/runtime/src/evaluator/pg_catalog/jsonpath_input.js'
import {
  jsonbFromText,
  makeTextValue,
} from '../../packages/runtime/src/evaluator/checkruntime/values.js'
import { ctypeLibraries } from '../../packages/runtime/src/evaluator/pg_catalog/ctype_tables.generated.js'
import { collationC } from '../../packages/runtime/src/pg/collation.js'
import { regexCharacterProfile } from '../../packages/runtime/src/settings.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'

const serverUrl = process.env['PGSID_TEST_SERVER_URL']

// The library of the server the outcomes are compared with.
const library = 'glibc 2.41'
const classes =
  'digit alpha upper space alnum ascii blank cntrl graph lower print punct xdigit word'.split(' ')

describe('the libraries', () => {
  it('are those a profile may name, and no other', () => {
    for (const name of ['glibc', ...ctypeLibraries])
      expect(regexCharacterProfile(name)).toMatchObject({ ok: true })
    for (const name of ['glibc 2.30', 'glibc 2.4', 'glibc 2.410', '2.41', 'musl', ''])
      expect(regexCharacterProfile(name)).toMatchObject({ ok: false })
    expect(regexCharacterProfile('glibc 2.30')).toMatchObject({
      error: {
        message: expect.stringContaining(
          ctypeLibraries
            .map((n) => `"${n}"`)
            .slice(0, -1)
            .join(', '),
        ),
      },
    })
  })

  it('are the same in Go and in Rust', async () => {
    for (const path of ['go/settings.go', 'crates/pgsid/src/settings.rs']) {
      const source = await readFile(join(import.meta.dirname, '../..', path), 'utf8')
      const list = /(?:func characterLibraries|const CHARACTER_LIBRARIES)[^;]*?"glibc [^;}]*/u.exec(
        source,
      )![0]
      expect([...list.matchAll(/"(glibc [\d.]+)"/gu)].map(([, name]) => name)).toEqual(
        ctypeLibraries,
      )
    }
  })

  it('tell the character types they were measured in', () => {
    const known = (name: string, ranges: string = library) => settingCtype(name, true, ranges)
    expect(
      ['C', 'C.UTF-8', 'en_US.UTF-8', 'de_DE.UTF-8@euro', 'ja_JP.UTF-8'].map((name) => known(name)),
    ).toEqual([1, 3, 3, 3, 3])
    // ASCII is ordinary under these, and characters beyond it are in other classes.
    expect(['am_ET.UTF-8', 'gez_ER.UTF-8@abegede'].map((name) => known(name))).toEqual([2, 2])
    expect(
      [
        'tr_TR.UTF-8',
        'az_AZ.UTF-8',
        'ku_TR.UTF-8',
        'crh_UA.UTF-8',
        'tr_CY.UTF-8',
        'tt_RU.UTF-8@iqtelif',
        'en_US',
        'en_US.ISO-8859-1',
        'xx_XX.UTF-8',
        '',
        'c',
      ].map((name) => known(name)),
    ).toEqual(Array.from({ length: 11 }, () => 0))
    // A version is matched exactly, and covers the character types measured with it.
    expect(['C.UTF-8', 'en_US.UTF-8'].map((name) => known(name, 'glibc 2.34'))).toEqual([2, 3])
    expect(['C.UTF-8', 'en_US.UTF-8'].map((name) => known(name, 'glibc 2.36'))).toEqual([3, 3])
    // Every library of glibc treats ASCII as C does, and what another does is not known, but that
    // C.UTF-8 differs in punctuation alone.
    expect(['C.UTF-8', 'en_US.UTF-8'].map((name) => known(name, 'glibc'))).toEqual([2, 2])
    expect(['C.UTF-8', 'en_US.UTF-8'].map((name) => known(name, ''))).toEqual([5, 0])
    expect(settingCtype('en_US.UTF-8', false, library)).toBe(2)
    // A captured profile is the database's own.
    const captured = '0,1114111,0'
    expect([known('en_US.UTF-8', captured), known('tr_TR.UTF-8', captured)]).toEqual([4, 0])
    expect(settingCollationCtype('en_US.UTF-8', true, captured)).toBe(0)
  })

  it('map an ASCII letter as a captured profile does, whatever the character type is called', () => {
    // The Turkish mappings of i, and the ordinary ones of k.
    const cases = [73, 305, 73, 75, 107, 75, 105, 105, 304, 107, 107, 75].join(',')
    const matches = (subject: string, pattern: string) =>
      jsonpathMatchOprSession(
        jsonbFromText(makeTextValue(JSON.stringify(subject))),
        jsonpathFromTextUtf8(makeTextValue(`$ like_regex "${pattern}" flag "i"`)),
        true,
        true,
        settingCtype('tr_TR.UTF-8', true, '0,1114111,0'),
        '',
        true,
        true,
        '0,1114111,0',
        cases,
      )
    expect([matches('I', 'i'), matches('K', 'k')]).toEqual([
      { kind: 'Value', value: false },
      { kind: 'Value', value: true },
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
  {
    name: 'turkish',
    collation: 'en_US.utf8',
    known: 'none',
    context: settings('tr_TR.UTF-8', library),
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
  {
    name: 'turkish_column',
    collation: 'en_US.utf8',
    known: 'none',
    context: settings('C', library),
  },
]
const columnsOf = (name: string): [string, string] =>
  name === 'turkish_column' ? ['ta', 'tb'] : name.startsWith('domain') ? ['da', 'db'] : ['ea', 'eb']

const ascii = (text: string | null): boolean => text === null || /^[\x00-\x7f]*$/u.test(text)
const value = (v: string): Input => ({ kind: 'Value', value: v })
const written = (text: string | null): Input => (text === null ? { kind: 'Null' } : value(text))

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

  it.each([
    ['en_US.utf8', ctypeRanges(library), ctypeCases(library, '')],
    ['C.utf8', ctypeRanges(library), ctypeCases(library, '')],
    [
      'C',
      ...(({ ranges, cases }) => [[...ranges], [...cases]] as [number[], number[]])(
        collationC.regexCharacterProfile!.value as { ranges: number[]; cases: number[] },
      ),
    ],
  ])(
    'has the classes and the cases of every character under %s',
    async (collation, ranges, cases) => {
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
      const masks = new Int32Array(0x110000)
      for (let index = 0; index < ranges.length; index += 3)
        masks.fill(ranges[index + 2]!, ranges[index]!, ranges[index + 1]! + 1)
      const wrong: unknown[] = []
      for (const [first, last, mask] of read[0].ranges as [number, number, number][])
        for (let point = first; point <= last; point++)
          if (masks[point] !== mask) wrong.push([point, masks[point], mask])
      expect(wrong.slice(0, 10)).toEqual([])
      const changed: number[][] = []
      for (let index = 0; index < cases.length; index += 3) {
        const entry = cases.slice(index, index + 3)
        if (entry[1] !== entry[0] || entry[2] !== entry[0]) changed.push(entry)
      }
      expect(changed).toEqual(read[0].cases)
    },
    120_000,
  )

  // What the server answers for a check of the row, or its error's code.
  const answered = async (
    sql: string,
    collation: string,
    [a, b]: [string | null, string | null],
  ): Promise<Outcome> => {
    try {
      const { rows: answer } = await client.query(
        `SELECT (${sql}) AS value FROM (SELECT $1::text COLLATE "${collation}" AS a, $2::text COLLATE "${collation}" AS b) AS args`,
        [a, b],
      )
      const held = answer[0].value as boolean | null
      return { kind: held === null ? 'Null' : held ? 'True' : 'False' }
    } catch (cause) {
      const code = (cause as { code?: string }).code
      if (code === undefined) throw cause
      return { kind: 'Error', value: { state: parseInt(code, 36) } } as Outcome
    }
  }

  // The checks as the catalog of a database in process has them, and its collations.
  let catalog: CatalogSnapshot
  beforeAll(async () => {
    const db = await PGlite.create()
    const under = (name: string) => {
      const [a, b] = columnsOf(name)
      const clause = name === 'clause' ? ' COLLATE "en_US"' : ''
      return (sql: string) => sql.replace(/\ba\b/gu, a + clause).replace(/\bb\b/gu, b)
    }
    try {
      await db.exec(`
        CREATE COLLATION turkish (provider = libc, locale = 'tr_TR.UTF-8');
        CREATE DOMAIN english AS text COLLATE "en_US";
        CREATE TABLE plain (a text, b text, ${profiles
          .map(({ name, sql }) => `CONSTRAINT plain_${name} CHECK (${sql})`)
          .join(', ')});
        CREATE TABLE collated (ea text COLLATE "en_US", eb text COLLATE "en_US",
          ta text COLLATE turkish, tb text COLLATE turkish, da english, db english, ${collated
            .flatMap(({ name }) =>
              profiles.map(
                (profile) =>
                  `CONSTRAINT ${name}_${profile.name} CHECK (${under(name)(profile.sql)})`,
              ),
            )
            .join(', ')});
      `)
      catalog = await snapshotCatalog(db)
    } finally {
      await db.close()
    }
  }, 60_000)

  it('gives a pattern and a case function its answer in every target, or none', async () => {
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
            const key = JSON.stringify([profile.name, item.collation, row])
            if (!answers.has(key))
              answers.set(key, await answered(profile.sql, item.collation, row))
            const read = profile.reads === 'a' ? [row[0]] : row
            const pattern = /reg|sub/u.test(profile.name)
            const plain = read.every(ascii) && !(pattern && /\\u/u.test(read[1] ?? ''))
            // Case mapping cannot fail, so a NULL beside it decides a strict comparison.
            const settled =
              profile.reads === 'none' ||
              (profile.name === 'email' ? row[0] === null : row.includes(null))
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
      for (const item of contexts) groups.push(await group('plain', item, 'plain_'))
      for (const item of collated) groups.push(await group('collated', item, `${item.name}_`))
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
  }, 600_000)
})
