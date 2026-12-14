import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import {
  freshDatabaseKinds,
  freshDatabaseOptions,
  startPrebuiltDatabase,
} from '../../src/postgres/fresh-database.js'

// Everything a database holds that does not change by being started: every row of every table in
// the system schemas, each rendered whole, every setting, and the server's encoding and locale.
async function databaseState(pg: PGlite) {
  const tables = (
    await pg.query<{ name: string }>(
      `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('pg_catalog', 'information_schema') AND c.relkind = 'r'
       ORDER BY quote_ident(n.nspname) || '.' || quote_ident(c.relname) COLLATE "C"`,
    )
  ).rows.map((row) => row.name)
  const contents: Record<string, string[]> = {}
  for (const table of tables)
    contents[table] = (
      await pg.query<{ row: string }>(
        `SELECT t::text AS row FROM ${table} t ORDER BY t::text COLLATE "C"`,
      )
    ).rows.map((row) => row.row)
  const settings = (await pg.query<Record<string, string>>('SHOW ALL')).rows
  const server = (
    await pg.query(
      `SELECT current_setting('server_encoding') AS encoding,
         d.datname, pg_encoding_to_char(d.encoding) AS database_encoding, d.datcollate,
         d.datctype, d.datlocprovider, d.datlocale, d.daticurules, d.datcollversion,
         d.datistemplate, d.datallowconn
       FROM pg_database d ORDER BY d.datname COLLATE "C"`,
    )
  ).rows
  return { tables, contents, settings, server }
}

describe.each(freshDatabaseKinds)('the prebuilt %s database', (kind) => {
  it('holds what initdb makes', async () => {
    const prebuilt = await startPrebuiltDatabase(kind)
    expect(prebuilt, 'the prebuilt data directory is missing or was made elsewhere').toBeDefined()
    const initdb = await PGlite.create(freshDatabaseOptions(kind))
    try {
      const expected = await databaseState(initdb)
      const actual = await databaseState(prebuilt!)
      expect(expected.tables.length).toBeGreaterThan(60)
      expect(expected.contents['pg_catalog.pg_proc']!.length).toBeGreaterThan(3000)
      expect(actual).toEqual(expected)
    } finally {
      await initdb.close()
      await prebuilt!.close()
    }
  }, 120_000)
})
