import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseConfigString } from '../../src/config/loader.js'
import {
  discoverMigrationFiles,
  MigrationDiscoveryError,
  migrationUpSection,
} from '../../src/migration-discovery.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const fixture = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-migrations-'))
  roots.push(root)
  await Promise.all([
    mkdir(join(root, 'baseline'), { recursive: true }),
    mkdir(join(root, 'changes'), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(root, 'baseline/schema.sql'), 'SELECT 1;'),
    writeFile(join(root, 'changes/002.sql'), 'SELECT 2;'),
    writeFile(join(root, 'changes/001.sql'), 'SELECT 1;'),
    writeFile(join(root, 'changes/003.test.sql'), 'SELECT 3;'),
  ])
  return root
}

describe('discoverMigrationFiles', () => {
  it('preserves source order and sorts within each source', async () => {
    const root = await fixture()
    const config = parseConfigString(`
      schema:
        - baseline/schema.sql
        - changes/*.sql
        - "!changes/*.test.sql"
    `)

    const migrations = await discoverMigrationFiles(config, { baseDirectory: root })

    expect(migrations.map((migration) => migration.path)).toEqual([
      'baseline/schema.sql',
      'changes/001.sql',
      'changes/002.sql',
    ])
    expect(migrations.map((migration) => migration.index)).toEqual([0, 1, 2])
  })

  it('rejects duplicates and sources that match nothing', async () => {
    const root = await fixture()
    const duplicate = parseConfigString(`
      schema: [changes/001.sql, changes/*.sql]
    `)
    await expect(discoverMigrationFiles(duplicate, { baseDirectory: root })).rejects.toBeInstanceOf(
      MigrationDiscoveryError,
    )

    const missing = parseConfigString('schema: missing/*.sql')
    await expect(discoverMigrationFiles(missing, { baseDirectory: root })).rejects.toThrow(
      'matched no files',
    )
  })

  const ordered = async (names: readonly string[], schema = 'migrations/**/*.sql') => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-migrations-'))
    roots.push(root)
    for (const name of names) {
      await mkdir(join(root, 'migrations', name, '..'), { recursive: true })
      await writeFile(join(root, 'migrations', name), 'SELECT 1;')
    }
    const migrations = await discoverMigrationFiles(parseConfigString(`schema: ${schema}`), {
      baseDirectory: root,
    })
    return migrations.map((migration) => migration.path.slice('migrations/'.length))
  }

  it('orders version prefixes by their numbers', async () => {
    expect(await ordered(['10_add_age.sql', '2_users.sql', '1_init.sql'])).toEqual([
      '1_init.sql',
      '2_users.sql',
      '10_add_age.sql',
    ])
    expect(
      await ordered([
        '20240301120000_c.sql',
        '20231231235959_b.sql',
        '20240101000000_d.sql',
        '9_a.sql',
      ]),
    ).toEqual(['9_a.sql', '20231231235959_b.sql', '20240101000000_d.sql', '20240301120000_c.sql'])
  })

  it('orders prefixes of mixed widths by value, breaking ties by bytes', async () => {
    expect(
      await ordered(['002_b.sql', '10_d.sql', '1_a.sql', '01_a.sql', '0010_c.sql', '3.sql']),
    ).toEqual(['01_a.sql', '1_a.sql', '002_b.sql', '3.sql', '0010_c.sql', '10_d.sql'])
  })

  it('orders unnumbered names and directories by their digit runs', async () => {
    expect(
      await ordered([
        'v10/1.sql',
        'v2/1.sql',
        'v2/schema.sql',
        'V1.10__more.sql',
        'V1.9__base.sql',
        'seed.sql',
      ]),
    ).toEqual([
      'V1.9__base.sql',
      'V1.10__more.sql',
      'seed.sql',
      'v2/1.sql',
      'v2/schema.sql',
      'v10/1.sql',
    ])
  })

  it('skips down migrations kept in files of their own', async () => {
    expect(
      await ordered(['1_init.up.sql', '1_init.down.sql', '2_users.up.sql', '2_users.down.sql']),
    ).toEqual(['1_init.up.sql', '2_users.up.sql'])
    await expect(ordered(['1_init.down.sql'], 'migrations/*.down.sql')).rejects.toThrow(
      'matched only down migrations',
    )
  })

  it('cuts each migration at the mark where its rollback starts', () => {
    const up = (source: string): string => migrationUpSection(Buffer.from(source)).toString()
    expect(up('-- +goose Up\nCREATE TABLE a ();\n-- +goose Down\nDROP TABLE a;\n')).toBe(
      '-- +goose Up\nCREATE TABLE a ();\n',
    )
    expect(up('-- +migrate Up\nCREATE TABLE a ();\r\n-- +migrate Down\r\nDROP TABLE a;')).toBe(
      '-- +migrate Up\nCREATE TABLE a ();\r\n',
    )
    expect(up('-- migrate:up\nCREATE TABLE a ();\n\n-- migrate:down\nDROP TABLE a;\n')).toBe(
      '-- migrate:up\nCREATE TABLE a ();\n\n',
    )
    expect(up('CREATE TABLE a ();\n---- create above / drop below ----\nDROP TABLE a;\n')).toBe(
      'CREATE TABLE a ();\n',
    )
    const plain = 'CREATE TABLE a ();\n-- going down: a comment\nSELECT 1;\n'
    expect(up(plain)).toBe(plain)
  })
})
