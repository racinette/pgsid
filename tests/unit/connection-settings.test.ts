import { describe, expect, it } from 'vitest'
import { connectionSettingsQuery } from '../../packages/runtime/src/connection-query.js'
import { connect, connectionSettings } from '../../packages/runtime/src/connection.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import {
  defaultCtype,
  regexCharacterProfile,
  type Settings,
} from '../../packages/runtime/src/settings.js'
import { settingFields } from '../../src/codegen/shared/settings.js'

const names = [...connectionSettingsQuery.matchAll(/ AS "(\w+)"/gu)].map(([, name]) => name!)

describe('the settings query', () => {
  // The texts the query has run only once their conditions hold, and the query without them.
  const guarded = [...connectionSettingsQuery.matchAll(/\$\$(.*?)\$\$/gsu)].map(([, text]) => text!)
  const outer = connectionSettingsQuery.replace(/--.*$/gmu, '').replace(/\$\$.*?\$\$/gsu, "''")
  const code = (sql: string) => sql.replace(/'[^']*'/gu, "''")
  const called = (sql: string) =>
    [...new Set([...code(sql).matchAll(/pg_catalog\.(\w+)/gu)].map(([, name]) => name!))].sort()

  it('has a column for each setting, the version last', () => {
    expect([...names].sort()).toEqual(settingFields.map(({ name }) => name).sort())
    expect(names.at(-1)).toBe('serverVersion')
  })

  it('names only what PostgreSQL 14 has, but for a text run where its function exists', () => {
    expect(called(outer)).toEqual([
      'current_setting',
      'getdatabaseencoding',
      'has_function_privilege',
      'has_table_privilege',
      'hashtext',
      'jsonb',
      'money',
      'numeric',
      'regexp_replace',
      'replace',
      'scale',
      'text',
      'to_regprocedure',
      'ts_stat',
      'version',
    ])
    expect(guarded.map(called)).toEqual([
      [
        'array_to_tsvector',
        'chr',
        'count',
        'format',
        'getdatabaseencoding',
        'initcap',
        'min',
        'pg_char_to_encoding',
        'pg_collation',
        'pg_collation_actual_version',
        'regnamespace',
        'right',
        'split_part',
        'string_agg',
        'string_to_array',
        'ts_stat',
        'unnest',
      ],
      [
        'array_to_tsvector',
        'chr',
        'initcap',
        'right',
        'split_part',
        'string_agg',
        'string_to_array',
        'unnest',
      ],
      ['array_to_tsvector', 'pg_char_to_encoding', 'pg_collation', 'regcollation', 'text'],
      ['array_to_tsvector', 'pg_input_is_valid'],
      [
        'array_to_tsvector',
        'current_database',
        'jsonb_build_object',
        'pg_database',
        'text',
        'to_jsonb',
      ],
    ])
  })

  it('names no column of pg_database but its name, reading the others from its JSON', () => {
    const columns = [outer, ...guarded].map((sql) => code(sql).match(/\bdat[a-z]+\b/gu) ?? [])
    expect(columns).toEqual([[], [], [], [], [], ['datname']])
  })
})

describe("the settings query's row", () => {
  it('gives a gap for a value of no form the setting has', () => {
    for (const text of ['', 'of another version', '1.5', '99999999999', 'z'.repeat(256)]) {
      const read = connectionSettings(
        names.map(() => text),
        {},
      )
      if (!read.ok) throw read.error
      // Any name may be a time zone's, and one without a space a locale's.
      const zone = text !== '' && text.length < 256
      const locale = zone && !text.includes(' ')
      expect(read.value.settings.timeZone?.value).toBe(zone ? text : undefined)
      expect(read.value.settings.defaultCtype?.value).toBe(locale ? text : undefined)
      expect(read.value.gaps).toEqual(
        names
          .filter((name) => !(zone && name === 'timeZone') && !(locale && name === 'defaultCtype'))
          .map((setting) => ({
            setting,
            reason: `the server has "${text}", which pgsid does not implement`,
          })),
      )
      expect(read.value.serverVersion).toBeUndefined()
    }
  })

  it('compares a character profile given with what the answer says of it', () => {
    const answered = (server: string | null, given: Settings) => {
      const read = connectionSettings(
        names.map((name) => (name === 'regexCharacterProfile' ? server : null)),
        given,
      )
      return read.ok
        ? read.value.settings.regexCharacterProfile
        : read.error.contradictions.map((item) => [item.given, item.server])
    }
    const named = must(regexCharacterProfile('glibc 2.41'))
    const unversioned = must(regexCharacterProfile('glibc'))
    const captured = must(regexCharacterProfile({ ranges: [0, 0x10ffff, 0], cases: [] }))
    expect(answered('glibc 2.41', {})).toEqual(named)
    // A version whose classes are not held says that the library is glibc, and no more.
    expect(answered('glibc 2.99', {})).toEqual(unversioned)
    expect(answered('glibc', {})).toEqual(unversioned)
    const musl = must(regexCharacterProfile('musl 1.2'))
    expect(answered('musl 1.2', {})).toEqual(musl)
    expect(answered('musl 9.9', {})).toEqual(must(regexCharacterProfile('musl')))
    expect(answered('bionic', {})).toBeUndefined()
    // A library without its version contradicts none with it, and none contradicts a captured
    // profile.
    for (const [server, profile] of [
      ['glibc 2.41', named],
      ['glibc', named],
      [null, named],
      ['glibc 2.41', unversioned],
      ['glibc 2.41', captured],
      ['musl', musl],
      [null, captured],
    ] as const)
      expect(answered(server, { regexCharacterProfile: profile })).toBe(profile)
    for (const server of ['glibc 2.39', 'glibc 2.99', 'glibc 2.41 (changed)', 'musl 1.2', 'musl'])
      expect(answered(server, { regexCharacterProfile: named })).toEqual([['glibc 2.41', server]])
  })

  it('has no gap for a library that is not told where the character type asks it nothing', () => {
    const gaps = (ctype: string, given: Settings) => {
      const read = connectionSettings(
        names.map((name) => (name === 'defaultCtype' ? ctype : null)),
        given,
      )
      if (!read.ok) throw read.error
      return read.value.gaps.some(({ setting }) => setting === 'regexCharacterProfile')
    }
    expect(['C', 'C.UTF-8 (builtin)', 'en_US.UTF-8'].map((ctype) => gaps(ctype, {}))).toEqual([
      false,
      false,
      true,
    ])
    expect(gaps('C', { defaultCtype: must(defaultCtype('C')) })).toBe(false)
  })

  it('gives the default collation where it orders by code point, and a gap for any other', () => {
    const read = (order: string, library: string | null, given: Settings = {}) => {
      const row = names.map((name) =>
        name === 'defaultCollation' ? order : name === 'regexCharacterProfile' ? library : null,
      )
      const connected = connectionSettings(row, given)
      if (!connected.ok) throw connected.error
      const { settings, gaps } = connected.value
      const gap = gaps.find(({ setting }) => setting === 'defaultCollation')
      return settings.defaultCollation?.value ?? gap?.reason
    }
    const refused = (order: string) => `the server has "${order}", which pgsid does not implement`
    expect(read('C', null)).toBe('C')
    expect(read('PG_UNICODE_FAST (builtin)', null)).toBe('PG_UNICODE_FAST (builtin)')
    expect(read('en_US.UTF-8', 'musl 1.2')).toBe('en_US.UTF-8')
    expect(read('C.UTF-8', 'glibc 2.35')).toBe('C.UTF-8')
    for (const [order, library] of [
      ['en_US.UTF-8', 'glibc 2.41'],
      ['en_US.UTF-8', null],
      ['C.UTF-8', 'glibc 2.34'],
      ['C.UTF-8', 'glibc'],
      ['en-US (icu)', 'musl 1.2'],
    ] as const)
      expect(read(order, library)).toBe(refused(order))
    const given = { regexCharacterProfile: must(regexCharacterProfile('musl')) }
    expect(read('en_US.UTF-8', null, given)).toBe('en_US.UTF-8')
  })

  it('gives the version, whatever it is and whether or not the settings are strict', async () => {
    const connected = (version: string | null, strict: boolean) =>
      connect(
        {
          queryText: async () => ({
            rows: [names.map((name) => (name === 'serverVersion' ? version : null))],
          }),
        },
        { strict },
      )
    for (const [text, version] of [
      ['140000', 140000],
      ['180006', 180006],
      ['250001', 250001],
      [null, undefined],
    ] as const) {
      const result = await connected(text, false)
      if (!result.ok) throw result.error
      expect(result.value.serverVersion).toBe(version)
      expect(result.value.gaps.map(({ setting }) => setting)).toEqual(
        names.filter((name) => name !== 'serverVersion' || version === undefined),
      )
      const refused = await connected(text, true)
      expect(!refused.ok && refused.error.message.includes('serverVersion')).toBe(
        version === undefined,
      )
    }
  })
})
