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
  settingCodepointOrder,
  settingCollationCtype,
  settingCtype,
  settingCtypeNames,
} from '../../packages/runtime/src/evaluator/pg_catalog/ctype.js'
import {
  regexProfiledPgCatalogLowerHcg0,
  regexProfiledPgCatalogUpperValc,
} from '../../packages/runtime/src/evaluator/pg_catalog/text_case.js'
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

// The library of the servers the outcomes are compared with.
const library = 'glibc 2.41'
const held = ctypeLibraries.filter((name) => /^glibc ./u.test(name))
const classes =
  'digit alpha upper space alnum ascii blank cntrl graph lower print punct xdigit word'.split(' ')

describe('the libraries', () => {
  it('are those a profile may name but for PostgreSQL itself, and no other', () => {
    for (const name of ctypeLibraries.filter((library) => !library.startsWith('postgresql')))
      expect(regexCharacterProfile(name)).toMatchObject({ ok: true })
    for (const name of [
      'glibc 2.25',
      'glibc 2.4',
      'glibc 2.410',
      '2.41',
      'musl 1',
      'postgresql 18.6',
      '',
    ])
      expect(regexCharacterProfile(name)).toMatchObject({ ok: false })
  })

  it('are packed and written from the measured files', async () => {
    await promisify(execFile)(process.execPath, [
      join(import.meta.dirname, '../../tools/character-types/generate.mjs'),
      '--check',
    ])
  })

  it('have every locale of a release, and no other', () => {
    const known = (name: string, ranges: string = library) => settingCtype(name, true, ranges, 0)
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
      ['en_US.UTF-8', 'tr_TR.UTF-8'].map((name) => settingCtype(name, false, library, 0)),
    ).toEqual([2, 0])
    // A captured profile is the database's own.
    const captured = '0,1114111,0'
    expect([known('en_US.UTF-8', captured), known('tr_TR.UTF-8', captured)]).toEqual([3, 4])
    expect(settingCollationCtype('en_US.UTF-8', true, captured, 0)).toBe(0)
    expect(
      [
        known('en_US.UTF-8'),
        known('tr_TR.UTF-8'),
        settingCtype('C.UTF-8 (builtin)', true, '', 0),
        settingCtype('PG_UNICODE_FAST (builtin)', true, '', 0),
        settingCtype('C.UTF-8 (builtin)', true, '', 180006),
        settingCtype('PG_UNICODE_FAST (builtin)', true, '', 180006),
        known('en_US.UTF-8', 'glibc'),
        known('tr_TR.UTF-8', 'glibc'),
        known('en_US.UTF-8', 'musl'),
        known('C.UTF-8', 'glibc 2.34'),
        known('C.UTF-8', ''),
        ...[1, 2, 3, 0],
      ].map((ctype) => settingCtypeNames(ctype, '')),
    ).toEqual([2, 3, 5, 5, 2, 4, 5, 6, 5, 5, 5, 1, 5, 5, 0])
    // A captured profile tells it by the mappings it states.
    expect(
      ['en_US.UTF-8', 'tr_TR.UTF-8']
        .map((name) => settingCtypeNames(4, ctypeCases(known(name), '').join(',')))
        .concat(settingCtypeNames(4, '')),
    ).toEqual([2, 3, 0])
    const letters = Array.from({ length: 26 }, (_, at) => [
      [at + 65, at + 97, at + 65],
      [at + 97, at + 97, at + 65],
    ])
    expect(settingCtypeNames(3, letters.flat(2).join(','))).toBe(1)
  })

  it('hold a locale of the builtin provider by the version of the server', () => {
    const known = (name: string, version: number) => settingCtype(name, true, '', version)
    const majors = ctypeLibraries.flatMap((name) =>
      name.startsWith('postgresql ') ? [Number.parseInt(name.slice(11), 10)] : [],
    )
    // A major version whose tables are not held, and one without the provider, tell ASCII alone.
    const unknown = known('C.UTF-8 (builtin)', 0)
    expect(unknown).toBeGreaterThanOrEqual(8)
    expect(
      [16, Math.max(...majors) + 1].map((major) => known('C.UTF-8 (builtin)', major * 10000)),
    ).toEqual([unknown, unknown])
    for (const major of majors)
      expect(known('C.UTF-8 (builtin)', major * 10000 + 99)).not.toBe(unknown)
    const versions = [170000, 170099, 180000, 180005, 180006, 180099]
    const held = versions.map((version) => known('PG_UNICODE_FAST (builtin)', version))
    expect(held.map((ctype) => held.indexOf(ctype))).toEqual([0, 0, 2, 2, 4, 4])
    expect(held).not.toContain(unknown)
    expect(['en_US.UTF-8 (builtin)', 'C.UTF-8 (icu)'].map((name) => known(name, 180006))).toEqual([
      0, 0,
    ])
  })

  it('order text by code point under C, the builtin provider, musl and a later C.UTF-8', () => {
    const orders = (name: string, ranges = '') => settingCodepointOrder(name, ranges)
    expect([orders('C'), orders('C.UTF-8 (builtin)'), orders('PG_UNICODE_FAST (builtin)')]).toEqual(
      [true, true, true],
    )
    expect([orders('tr_TR.UTF-8', 'musl'), orders('C.UTF-8', 'musl 1.1')]).toEqual([true, true])
    expect(
      ['glibc 2.35', library].flatMap((name) => [orders('C.UTF-8', name), orders('en_US', name)]),
    ).toEqual([true, false, true, false])
    for (const ranges of ['', 'glibc', 'glibc 2.34', 'glibc 2.31-debian', '0,1114111,0'])
      expect(orders('C.UTF-8', ranges), ranges).toBe(false)
    expect(orders('')).toBe(false)
  })

  it('make of ASCII under a version that is not held what every held one makes of it', () => {
    const told = (name: string, ranges: string) => {
      const ctype = settingCollationCtype(name, true, ranges, 0)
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
        settingCollationCtype('km_KH.UTF-8', true, ranges, 0),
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

const profiles: { name: string; sql: string; reads: 'a' | 'both' | 'none' | 'order' }[] = [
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
  { name: 'casefold', sql: 'casefold(a) = b', reads: 'a' },
  { name: 'less', sql: 'a < b', reads: 'order' },
  { name: 'jsonb_less', sql: 'to_jsonb(a) < to_jsonb(b)', reads: 'order' },
]
// A path and a jsonb value read the database's own locale, whatever the column's.
const own = ['jsonpath', 'jsonb_less']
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
  // What the builtin provider maps to several characters, by where it stands, or to a title case.
  ['ß', 'SS'],
  ['STRASSE straße', 'ß'],
  ['ﬁn ŉa', 'Fin ʼNa'],
  ['ΌΣΟΣ ΣΑΣ. Σ', 'όσος σας. σ'],
  ['\u00adΣ', '\u00adς'],
  ['1Σ', '1σ'],
  ['ǆ ᾳ', 'ǅ ᾼ'],
  ['x²y ⅷz', 'X²Y Ⅷz'],
  ['\u{10400}', '\u{10428}'],
  ['\uffff', '\u{10000}'],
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
  // Whether its order is told, which is by code point then.
  ordered?: true
  context: CheckExecutionContext
}
const settings = (locale: string, profile?: string, version?: number): CheckExecutionContext =>
  ({
    defaultCollation: locale,
    defaultCtype: locale,
    ...(version === undefined ? {} : { serverVersion: version }),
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
  {
    name: 'c_utf8',
    collation: 'C.utf8',
    known: 'all',
    ordered: true,
    context: settings('C.UTF-8', library),
  },
  { name: 'c', collation: 'C', known: 'all', ordered: true, context: settings('C') },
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
  {
    name: 'coded_column',
    collation: 'C.utf8',
    known: 'all',
    ordered: true,
    context: settings('C', library),
  },
  {
    name: 'builtin_column',
    collation: 'pg_c_utf8',
    known: 'all',
    ordered: true,
    context: settings('C', undefined, 180001),
  },
  {
    name: 'fast_column',
    collation: 'pg_unicode_fast',
    known: 'all',
    ordered: true,
    context: settings('C', undefined, 180001),
  },
  {
    name: 'fast_column_unversioned',
    collation: 'pg_unicode_fast',
    known: 'ascii',
    ordered: true,
    context: settings('C'),
  },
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
  const ctype = settingCtype(locale, true, library, 0)
  return {
    defaultCollation: locale,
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
// The servers whose answers are captured, and what they are asked under: the database's own locale, by
// how a database of it is created, and an explicit collation, by how that is.
interface Source {
  library: string
  version: number
  databases: { [label: string]: string }
  collations: { [label: string]: string }
}
const libc = (locale: string) => `LOCALE '${locale}.UTF-8'`
const builtin = (locale: string) => `LOCALE_PROVIDER builtin BUILTIN_LOCALE '${locale}'`
const servers: { [file: string]: Source } = {
  glibc: {
    library,
    version: 180001,
    databases: {
      'own tr_TR': libc('tr_TR'),
      'own am_ET': libc('am_ET'),
      'own 18.1 builtin': builtin('C.UTF-8'),
      'own 18.1 fast': builtin('PG_UNICODE_FAST'),
    },
    collations: { 'tr_TR.utf8': libc('tr_TR'), 'am_ET.utf8': libc('am_ET') },
  },
  musl: {
    library: 'musl 1.2',
    version: 180007,
    databases: {
      'own musl': libc('en_US'),
      'own 18.7 builtin': builtin('C.UTF-8'),
      'own 18.7 fast': builtin('PG_UNICODE_FAST'),
    },
    collations: { 'musl en_US': libc('en_US') },
  },
  'musl-17': {
    library: 'musl 1.2',
    version: 170012,
    databases: { 'own 17 builtin': builtin('C.UTF-8') },
    collations: { '17 builtin': "PROVIDER = builtin, LOCALE = 'C.UTF-8'" },
  },
  'postgresql-19': {
    library,
    version: 190000,
    databases: {
      'own 19 builtin': builtin('C.UTF-8'),
      'own 19 fast': builtin('PG_UNICODE_FAST'),
    },
    collations: {},
  },
}
const {
  musl,
  glibc,
  'musl-17': seventeen,
  'postgresql-19': nineteen,
} = servers as Record<string, Source>
captured.push(
  {
    name: 'musl_own',
    collation: 'own musl',
    known: 'all',
    ordered: true,
    context: settings('en_US.UTF-8', musl!.library),
  },
  {
    name: 'musl_own_unversioned',
    collation: 'own musl',
    known: 'ascii',
    ordered: true,
    context: settings('en_US.UTF-8', 'musl'),
  },
  ...(
    [
      ['builtin_18_1', '18.1 builtin', 'C.UTF-8', glibc],
      ['fast_18_1', '18.1 fast', 'PG_UNICODE_FAST', glibc],
      ['builtin_18_7', '18.7 builtin', 'C.UTF-8', musl],
      ['fast_18_7', '18.7 fast', 'PG_UNICODE_FAST', musl],
      ['builtin_17', '17 builtin', 'C.UTF-8', seventeen],
      ['builtin_19', '19 builtin', 'C.UTF-8', nineteen],
      ['fast_19', '19 fast', 'PG_UNICODE_FAST', nineteen],
    ] as const
  ).map(([name, label, locale, source]) => ({
    name,
    collation: `own ${label}`,
    known: 'all' as const,
    ordered: true as const,
    context: settings(`${locale} (builtin)`, undefined, source!.version),
  })),
  {
    name: 'fast_unversioned',
    collation: 'own 18.7 fast',
    known: 'ascii',
    ordered: true,
    context: settings('PG_UNICODE_FAST (builtin)'),
  },
)
capturedCollated.push(
  {
    name: 'column_musl',
    collation: 'musl en_US',
    known: 'all',
    ordered: true,
    context: settings('C', musl!.library),
  },
  {
    name: 'builtin_column_17',
    collation: '17 builtin',
    known: 'all',
    ordered: true,
    context: settings('C', undefined, seventeen!.version),
  },
)
// The columns of each collation, by how the names of the contexts that read them begin.
const columnPrefixes: { [prefix: string]: string } = {
  turkish: 't',
  ethiopian: 'm',
  column_lacking: 'c',
  coded: 'c',
  domain: 'd',
  builtin: 'p',
  fast: 'f',
}
const columnsOf = (name: string): [string, string] => {
  const prefix = Object.keys(columnPrefixes).find((item) => name.startsWith(item))
  const letter = prefix === undefined ? 'e' : columnPrefixes[prefix]!
  return [`${letter}a`, `${letter}b`]
}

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
       SELECT n, ${tests.join(' + ')} AS mask, ascii(lower(c)) AS lower, ascii(upper(c)) AS upper,
              CASE WHEN length(lower(c)) <> 1 OR length(upper(c)) <> 1 THEN ARRAY[c, lower(c), upper(c)] END AS strings
         FROM points
     ), runs AS (
       SELECT n, mask, n - row_number() OVER (PARTITION BY mask ORDER BY n) AS run FROM told
     )
     SELECT (SELECT json_agg(json_build_array(first, last, mask) ORDER BY first) FROM (
              SELECT min(n) AS first, max(n) AS last, mask FROM runs GROUP BY mask, run) AS spans) AS ranges,
            (SELECT json_agg(json_build_array(n, lower, upper) ORDER BY n) FROM told
              WHERE lower <> n OR upper <> n) AS cases,
            (SELECT coalesce(json_agg(strings ORDER BY n), '[]') FROM told WHERE strings IS NOT NULL) AS strings`,
  )
  return read[0] as {
    ranges: [number, number, number][]
    cases: [number, number, number][]
    // The characters one case of which is several, with both.
    strings: [string, string, string][]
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
  // Several characters are the text functions' to map, not the table's of one to one.
  const several = new Set(read.strings.map(([character]) => character.codePointAt(0)))
  const single = (entry: number[]) => !several.has(entry[0]!)
  expect(changed.filter(single)).toEqual(read.cases.filter(single))
}

// Compares a locale of the builtin provider, by its collation's name, with the tables of a version.
const agreeProvided = async (
  client: pg.Client,
  collation: string,
  locale: string,
  version: number,
) => {
  const ctype = settingCollationCtype(locale, true, '', version)
  const read = await facts(client, collation)
  agree(read, ctypeClasses(ctype, ''), ctypeCases(ctype, ''))
  expect(read.strings.length > 0).toBe(locale.startsWith('PG_UNICODE_FAST'))
  for (const [character, lower, upper] of read.strings)
    expect(
      [regexProfiledPgCatalogLowerHcg0, regexProfiledPgCatalogUpperValc].map((map) =>
        map(makeTextValue(character), ctype, '', ''),
      ),
    ).toEqual([makeTextValue(lower), makeTextValue(upper)])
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
        pa text COLLATE pg_c_utf8, pb text COLLATE pg_c_utf8,
        fa text COLLATE pg_unicode_fast, fb text COLLATE pg_unicode_fast,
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
        // A release before 18 has no such function.
        if (profile.name === 'casefold' && (item.context.serverVersion ?? 180000) < 180000) continue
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
          if (own.includes(profile.name) && table !== 'plain') continue
          // The order of the database asked is not that of a collation named to it.
          if (profile.name === 'jsonb_less' && item.ordered && !item.collation.startsWith('own '))
            continue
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
            (profile.reads === 'order' ? item.ordered === true : item.known === 'all') ||
            (profile.reads !== 'order' && plain && item.known === 'ascii') ||
            (profile.reads !== 'order' &&
              plain &&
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
    const ctype = settingCollationCtype(locale, true, library, 180001)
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
    async (collation, ranges, cases) => {
      const read = await facts(client, collation)
      agree(read, ranges, cases)
      expect(read.strings).toEqual([])
    },
    120_000,
  )

  it.each([
    ['pg_c_utf8', 'C.UTF-8 (builtin)'],
    ['pg_unicode_fast', 'PG_UNICODE_FAST (builtin)'],
  ])(
    'has the classes and the cases of every character under %s',
    (collation, locale) => agreeProvided(client, collation, locale, 180001),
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
  changes?: { [collation: string]: { classes: number[][]; cases: number[][] } }
  checks: { [collation: string]: { [sql: string]: { [row: string]: string } } }
}
const letters: { [letter: string]: Outcome } = {
  t: { kind: 'True' },
  f: { kind: 'False' },
  n: { kind: 'Null' },
}

describe('under locales that differ from the common table', () => {
  const answers: { [file: string]: Answers } = {}
  const pathOf = (file: string) =>
    join(import.meta.dirname, `../fixtures/locale-ctype/${file}.json`)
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
  const capture = async (): Promise<[string, Answers]> => {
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
    const read: Answers = { source: '', checks: {} }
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
    const { rows: version } = await over('postgres', (client) =>
      client.query(`SELECT version(), current_setting('server_version_num')::integer AS number`),
    )
    read.source = version[0].version
    const [file, source] = Object.entries(servers).find(
      ([, server]) =>
        server.version === version[0].number &&
        read.source.includes(`linux-${server.library.startsWith('musl') ? 'musl' : 'gnu'}`),
    )!
    const spread = ({ ranges, cases }: Awaited<ReturnType<typeof facts>>) => {
      const masks = new Map<number, number>()
      for (const [first, last, mask] of ranges)
        for (let point = first; point <= last; point++) masks.set(point, mask)
      return { masks, cases: new Map(cases.map(([point, ...to]) => [point, to])) }
    }
    await over('postgres', async (client) => {
      expect((await client.query(connectionSettingsQuery)).rows[0].regexCharacterProfile).toBe(
        source.library,
      )
      // The builtin provider's locales are measured whole, under the names initdb gives them.
      const { rows: provided } = await client.query(
        `SELECT collname AS name, colllocale AS locale FROM pg_collation WHERE collprovider = 'b'
          AND collname <> 'ucs_basic'`,
      )
      for (const { name, locale } of provided)
        await agreeProvided(client, name, `${locale} (builtin)`, source.version)
      if (file === 'glibc') {
        read.changes = {}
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
      }
      await client.query('CREATE SCHEMA probe')
      await client.query('SET search_path = probe')
      for (const [label, made] of Object.entries(source.collations)) {
        const parts = made.startsWith('LOCALE ')
          ? `PROVIDER = libc, ${made.replace('LOCALE', 'LOCALE =')}`
          : made
        await client.query(`CREATE COLLATION "${label}" (${parts})`)
        await checked(client, label, label)
      }
      await client.query('DROP SCHEMA probe CASCADE')
      for (const [label, made] of Object.entries(source.databases))
        await client.query(`CREATE DATABASE "${label}" TEMPLATE template0 ENCODING 'UTF8' ${made}`)
    })
    for (const label of Object.keys(source.databases))
      await over(encodeURIComponent(label), (client) => checked(client, label, undefined))
    await over('postgres', async (client) => {
      for (const label of Object.keys(source.databases))
        await client.query(`DROP DATABASE "${label}"`)
    })
    return [file, read]
  }

  beforeAll(async () => {
    if (localeServerUrl !== undefined) {
      const [file, read] = await capture()
      await writeFile(pathOf(file), `${JSON.stringify(read, undefined, 1)}\n`)
    }
    for (const file of Object.keys(servers))
      answers[file] = JSON.parse(await readFile(pathOf(file), 'utf8')) as Answers
  }, 600_000)

  it.each(differing)('has the classes and the cases of %s', (locale) => {
    const tables = (name: string) => {
      const ctype = settingCollationCtype(name.replace(/(?=@|$)/u, '.UTF-8'), true, library, 0)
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
    }).toEqual(answers['glibc']!.changes![locale])
  })

  it('gives a pattern and a case function the answers of the server in every target', async () => {
    await compare(captured, capturedCollated, async (sql, collation, row) => {
      const said = Object.values(answers).find(({ checks }) => collation in checks)!.checks[
        collation
      ]![sql]![JSON.stringify(row)]!
      return (
        letters[said] ?? ({ kind: 'Error', value: { state: Number(said) } } as unknown as Outcome)
      )
    })
  }, 600_000)
})
