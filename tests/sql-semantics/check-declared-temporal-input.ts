import { expect } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import {
  assembleWrittenCheckRust,
  prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { builtinTypeResolution } from '../../src/postgres/builtins/inventory.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

// The date and time types (pg_type.typcategory 'D'), whose input functions read the session's date
// order, zone and abbreviation table.
export const calendarType = (type: string): boolean => builtinTypeResolution(type)?.category === 'D'

// Sessions that declare every setting date and time input reads: the zone, the date order and the
// abbreviation table, with zones of fixed, daylight and fractional-hour offsets.
const profiles = [
  { zone: 'UTC', order: 'MDY' },
  { zone: 'America/New_York', order: 'DMY' },
  { zone: 'Asia/Kathmandu', order: 'YMD' },
] as const

const contextFor = (profile: (typeof profiles)[number]): CheckExecutionContext => ({
  timeZone: profile.zone,
  dateStyle: { format: 'ISO', order: profile.order },
  timeZoneAbbreviations: 'Default',
  maxIdentifierBytes: 63,
  serverEncoding: 'UTF8',
})

// The deployment's zone files decide what pg_tzset makes of a name the bundled zone data lack, as
// it looks the name up as a file before it reads it as a rule. No file can have a name with an empty
// path component or one led by a dot, once one leading colon is dropped, nor a name past its length
// limit. The returned test also leaves out the words the PGlite session's zone and, where
// `abbreviations` says the table is declared, the abbreviation table name, which the zone-name
// functions look up first, and the session's own zone, which pg_tzset finds in its cache.
export async function zoneFilesDecide(
  pg: PGlite,
  abbreviations: boolean,
): Promise<(name: string) => boolean> {
  const zones = new Set(
    (await pg.query<{ name: string }>('SELECT name FROM pg_timezone_names')).rows.map((row) =>
      row.name.toLowerCase(),
    ),
  )
  const words = (
    await pg.query<{ abbrev: string }>('SELECT abbrev FROM pg_timezone_abbrevs')
  ).rows.map((row) => row.abbrev.toLowerCase())
  // strncmp over the ten characters an abbreviation keeps.
  const named = (word: string) =>
    words.some((abbrev) =>
      word.length >= 10
        ? abbrev.length >= 10 && word.slice(0, 10) === abbrev.slice(0, 10)
        : word === abbrev,
    )
  const session = (
    await pg.query<{ abbrev: string }>('SELECT abbrev FROM pg_timezone_abbrevs_zone()')
  ).rows.map((row) => row.abbrev.toLowerCase())
  const own = (
    await pg.query<{ zone: string }>("SELECT current_setting('TimeZone') AS zone")
  ).rows[0]!.zone.toLowerCase()
  return (name) => {
    if (session.includes(name.toLowerCase()) || name.toLowerCase() === own) return false
    if (abbreviations && named(name.toLowerCase())) return false
    const file = name.startsWith(':') ? name.slice(1) : name
    if (zones.has(file.toLowerCase())) return false
    if (Buffer.byteLength(name, 'utf8') > 255) return false
    return file.split('/').every((part) => part !== '' && !part.startsWith('.'))
  }
}

// The words of date and time text, as the abbreviation lookup compares them: lowercased, with any
// sign before them, and cut to the ten characters a table keeps.
const wordsOf = (text: string): string[] => {
  const words = new Set<string>()
  for (const match of text.toLowerCase().matchAll(/[+-]?[a-z]+/gu))
    for (const word of [match[0], match[0].replace(/^[+-]/u, '')]) words.add(word.slice(0, 10))
  return [...words]
}

let tables = 0
// The probe tables each PGlite already has, by their lines.
const written = new WeakMap<PGlite, Map<string, string>>()

// Whether the session's abbreviation table decides what `read` makes of `text`: it is read under
// the Default table and under tables that give each word of the text, independently, no meaning, a
// fixed offset, a daylight offset, a zone or a zone that does not exist, and the table decides
// wherever they disagree.
//
// Where the session zone is not declared, its abbreviations, looked up first, may name none of
// the words, so the text is also read under a zone whose only abbreviation is +14; `read` should
// then give the value, not text the session zone prints.
export async function tableDecides(
  pg: PGlite,
  text: string,
  read: () => Promise<unknown>,
  sessionDeclared = true,
): Promise<boolean> {
  const words = wordsOf(text)
  if (words.length === 0) return false
  const outcome = async () => {
    try {
      return JSON.stringify(await read())
    } catch (error) {
      return 'error ' + (error as { code: string }).code
    }
  }
  const before = (
    await pg.query<{ table: string; zone: string }>(
      "SELECT current_setting('timezone_abbreviations') AS table, current_setting('TimeZone') AS zone",
    )
  ).rows[0]!
  const first = await outcome()
  const zones = sessionDeclared ? [before.zone] : [before.zone, 'Etc/GMT-14']
  // A table checks no zone it names, so a word may also name one that does not load.
  const meanings = ['', ' 5400', ' 5400 D', ' Asia/Kathmandu', ' Nowhere/Nothing']
  try {
    for (let choice = 0; choice < meanings.length ** words.length; choice++) {
      const lines = ['# probe']
      let rest = choice
      for (const word of words) {
        const meaning = meanings[rest % meanings.length]!
        rest = Math.floor(rest / meanings.length)
        if (meaning !== '') lines.push(word + meaning)
      }
      const known = written.get(pg) ?? new Map<string, string>()
      written.set(pg, known)
      const content = lines.join('\n')
      let name = known.get(content)
      if (name === undefined) {
        // A table's file name is letters only.
        tables += 1
        name =
          'Probe' +
          [...tables.toString(26)]
            .map((digit) => 'abcdefghijklmnopqrstuvwxyz'[parseInt(digit, 26)])
            .join('')
        await pg.exec(
          `COPY (SELECT unnest(ARRAY[${lines.map((line) => `'${line}'`).join(',')}])) TO '/pglite/share/postgresql/timezonesets/${name}'`,
        )
        known.set(content, name)
      }
      await pg.query("SELECT set_config('timezone_abbreviations',$1,false)", [name])
      for (const zone of zones) {
        await pg.query("SELECT set_config('TimeZone',$1,false)", [zone])
        if ((await outcome()) !== first) return true
      }
    }
  } finally {
    await pg.query(
      "SELECT set_config('timezone_abbreviations',$1,false),set_config('TimeZone',$2,false)",
      [before.table, before.zone],
    )
  }
  return false
}

// tableDecides for casts of text to `type` where the session zone is not declared, reading the
// value, remembered for each text under each session's zone and date order.
export function castTableDecides(pg: PGlite, type: string): (text: string) => Promise<boolean> {
  const seen = new Map<string, boolean>()
  return async (text) => {
    const session = (
      await pg.query<{ zone: string; style: string }>(
        "SELECT current_setting('TimeZone') AS zone, current_setting('DateStyle') AS style",
      )
    ).rows[0]!
    const key = `${session.zone}|${session.style}|${text}`
    let decides = seen.get(key)
    if (decides === undefined) {
      decides = await tableDecides(pg, text, () => sendOf(pg, type, text), false)
      seen.set(key, decides)
    }
    return decides
  }
}

// The value a cast of text to a date or time type gives, as its send function writes it.
export async function sendOf(pg: PGlite, type: string, text: string): Promise<unknown> {
  return (await pg.query(`SELECT encode(${type}_send($1::text::${type}),'hex') AS value`, [text]))
    .rows
}

// A word that is no abbreviation and no keyword is read as a zone's name, which pg_tzset looks up
// among the deployment's zone files before it reads it as a rule.
export const zoneFiles = "the deployment's zone files"

// DecodeNumberField reads the year of a run of six or more digits with atoi, whose
// value past int's range C leaves undefined: glibc's strtol gives the low 32 bits of the number
// where long is 64 bits wide and int's largest value where it is 32.
export const platformAtoi = "the platform's atoi past int's range"

// Text input that the settings decide, read where all of them are declared: each text's value, as
// the server prints it, or its error. `undecided` names the texts that something no setting declares
// still decides, each with what that is.
export async function checkDeclaredTemporalInput(
  pg: PGlite,
  directory: string,
  type: 'date' | 'timestamp' | 'timestamptz' | 'time' | 'timetz',
  texts: readonly string[],
  undecided: Readonly<Record<string, string>> = {},
): Promise<void> {
  const tableName = `declared_${type}_input`
  await pg.exec(`CREATE TABLE ${tableName} (raw text, shown text,
    CONSTRAINT declared CHECK ((raw::${type})::text = shown))`)
  const table = (await snapshotCatalog(pg)).tables.find((table) => table.name === tableName)!
  const names = profiles.map((_, index) => `declared_p${index}`)
  const groups = profiles.map((profile, index) =>
    prepareCheckRustGroup(
      [
        {
          identity: {
            schema: 'public',
            kind: 'table',
            owner: tableName,
            constraint: names[index]!,
          },
          expression: lowerTableCheck(
            table,
            table.constraints.find((constraint) => constraint.name === 'declared')!,
          )!.expression,
        },
      ],
      contextFor(profile),
    ),
  )
  const evaluatorSource = groups.map((group) => group.evaluatorSource!).join('\n')
  const group = {
    checks: groups.flatMap((group) => group.checks),
    evaluatorSource,
    source: assembleWrittenCheckRust({
      source: evaluatorSource,
      callsTimezone: groups.some((group) => group.callsTimezone),
      callables: [...new Set(groups.flatMap((group) => group.callables ?? []))],
      sharedDeclarations: [
        ...new Map(
          groups.flatMap((group) =>
            (group.sharedDeclarations ?? []).map(
              (declaration) => [declaration.name, declaration] as const,
            ),
          ),
        ).values(),
      ],
    }),
    requiresRegex: groups.some((group) => group.requiresRegex),
  }
  group.checks.forEach((check, index) => expect(check.kind, names[index]).toBe('supported'))
  const fixtures: { name: string; row: Row; expected: Outcome }[] = []
  const before = (
    await pg.query<{ zone: string; style: string }>(
      "SELECT current_setting('TimeZone') AS zone, current_setting('DateStyle') AS style",
    )
  ).rows[0]!
  try {
    for (const [index, profile] of profiles.entries()) {
      await pg.query("SELECT set_config('TimeZone',$1,false),set_config('DateStyle',$2,false)", [
        profile.zone,
        `ISO, ${profile.order}`,
      ])
      for (const raw of texts) {
        let shown = ''
        let expected: Outcome = { kind: 'True' }
        try {
          shown = (
            await pg.query<{ shown: string }>(`SELECT ($1::text::${type})::text AS shown`, [raw])
          ).rows[0]!.shown
        } catch (error) {
          expected = {
            kind: 'Error',
            value: { state: Number.parseInt((error as { code: string }).code, 36) },
          }
        }
        if (raw in undecided) expected = { kind: 'Unknown' }
        fixtures.push({
          name: names[index]!,
          row: { raw: { kind: 'Value', value: raw }, shown: { kind: 'Value', value: shown } },
          expected,
        })
      }
    }
  } finally {
    await pg.query("SELECT set_config('TimeZone',$1,false),set_config('DateStyle',$2,false)", [
      before.zone,
      before.style,
    ])
    await pg.exec(`DROP TABLE ${tableName}`)
  }
  const packet = join(directory, tableName)
  await mkdir(packet, { recursive: true })
  await runCheckParity(packet, tableName, group, names, fixtures)
}
