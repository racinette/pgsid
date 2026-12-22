import { describe, expect, it } from 'vitest'
import { connectionSettingsQuery } from '../../packages/runtime/src/connection-query.js'
import { connect, connectionSettings } from '../../packages/runtime/src/connection.js'
import { settingFields } from '../../src/codegen/shared/settings.js'

const columns = [...connectionSettingsQuery.matchAll(/ AS "(\w+)"/gu)].map(([, name]) => name!)
const names = columns.slice(0, -1)

describe('the settings query', () => {
  // The texts the query has run only once their conditions hold, and the query without them.
  const guarded = [...connectionSettingsQuery.matchAll(/\$\$(.*?)\$\$/gsu)].map(([, text]) => text!)
  const outer = connectionSettingsQuery.replace(/--.*$/gmu, '').replace(/\$\$.*?\$\$/gsu, "''")
  const code = (sql: string) => sql.replace(/'[^']*'/gu, "''")
  const called = (sql: string) =>
    [...new Set([...code(sql).matchAll(/pg_catalog\.(\w+)/gu)].map(([, name]) => name!))].sort()

  it('has a column for each setting and then one for the version', () => {
    expect([...names].sort()).toEqual(settingFields.map(({ name }) => name).sort())
    expect(columns.at(-1)).toBe('serverVersion')
  })

  it('names only what PostgreSQL 14 has, but for a text run where its function exists', () => {
    expect(called(outer)).toEqual([
      'current_setting',
      'has_function_privilege',
      'has_table_privilege',
      'hashtext',
      'jsonb',
      'money',
      'numeric',
      'scale',
      'text',
      'to_regprocedure',
      'ts_stat',
      'version',
    ])
    expect(guarded.map(called)).toEqual([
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
    expect(columns).toEqual([[], [], ['datname']])
  })
})

describe("the settings query's row", () => {
  it('gives a gap for a value of no form the setting has', () => {
    for (const text of ['', 'of another version', '1.5', '99999999999', 'z'.repeat(256)]) {
      const read = connectionSettings([...names.map(() => text), text], {})
      if (!read.ok) throw read.error
      // Any name may be a time zone's.
      const zone = text !== '' && text.length < 256
      expect(read.value.settings.timeZone?.value).toBe(zone ? text : undefined)
      expect(read.value.gaps).toEqual(
        names
          .filter((name) => !(zone && name === 'timeZone'))
          .map((setting) => ({
            setting,
            reason: `the server has "${text}", which pgsid does not implement`,
          })),
      )
      expect(read.value.serverVersion).toBeUndefined()
    }
  })

  it('gives the version, whatever it is and whether or not the settings are strict', async () => {
    const connected = (version: string | null, strict: boolean) =>
      connect(
        { queryText: async () => ({ rows: [[...names.map(() => null), version]] }) },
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
      expect(result.value.gaps.map(({ setting }) => setting)).toEqual(names)
      const refused = await connected(text, true)
      expect(!refused.ok && refused.error.message).not.toContain('ersion')
    }
  })
})
