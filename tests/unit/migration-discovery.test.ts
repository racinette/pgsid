import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseConfigString } from '../../src/config/loader.js'
import {
  discoverMigrationFiles,
  MigrationDiscoveryError,
  migrationUpSection,
  type MigrationTool,
} from '../../src/migration-discovery.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// A project holding the given files, each with the given content or a trivial statement.
const project = async (files: Record<string, string> | readonly string[]): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-migrations-'))
  roots.push(root)
  const entries = Array.isArray(files)
    ? files.map((name) => [name, 'SELECT 1;'] as const)
    : Object.entries(files)
  for (const [name, content] of entries) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), content)
  }
  return root
}

const discover = async (root: string, migrations: string): Promise<string[]> =>
  (
    await discoverMigrationFiles(parseConfigString(`migrations: ${migrations}`), {
      baseDirectory: root,
    })
  ).map((migration) => migration.path)

// The paths one tool applies from `db`, in its order.
const applied = async (tool: MigrationTool, names: readonly string[]): Promise<string[]> =>
  (
    await discover(await project(names.map((name) => `db/${name}`)), `[{ tool: ${tool}, dir: db }]`)
  ).map((path) => path.slice('db/'.length))

const up = (tool: MigrationTool, source: string): string =>
  migrationUpSection(tool, Buffer.from(source), 'm.sql').toString()

describe('sql sources', () => {
  const ordered = async (names: readonly string[]) =>
    (
      await discover(
        await project(names.map((name) => `m/${name}`)),
        '[{ tool: sql, paths: [m/**/*.sql] }]',
      )
    ).map((path) => path.slice('m/'.length))

  it('apply in source order, each source in path order', async () => {
    const root = await project([
      'baseline/schema.sql',
      'changes/002.sql',
      'changes/001.sql',
      'changes/003.test.sql',
      'later/2_b.up.sql',
      'later/1_a.up.sql',
      'seed.sql',
    ])
    const migrations = await discoverMigrationFiles(
      parseConfigString(`
        migrations:
          - { tool: sql, paths: [baseline/schema.sql, changes/*.sql, "!changes/*.test.sql"] }
          - { tool: golang-migrate, dir: later }
          - { tool: sql, paths: [seed.sql] }
      `),
      { baseDirectory: root },
    )
    expect(migrations.map(({ path, index, tool }) => [path, index, tool])).toEqual([
      ['baseline/schema.sql', 0, 'sql'],
      ['changes/001.sql', 1, 'sql'],
      ['changes/002.sql', 2, 'sql'],
      ['later/1_a.up.sql', 3, 'golang-migrate'],
      ['later/2_b.up.sql', 4, 'golang-migrate'],
      ['seed.sql', 5, 'sql'],
    ])
  })

  it('refuse a file named twice and a glob that matches nothing', async () => {
    const root = await project(['changes/001.sql'])
    await expect(
      discover(root, '[{ tool: sql, paths: [changes/001.sql, changes/*.sql] }]'),
    ).rejects.toBeInstanceOf(MigrationDiscoveryError)
    await expect(
      discover(
        root,
        '[{ tool: sql, paths: [changes/*.sql] }, { tool: sql, paths: [changes/001.sql] }]',
      ),
    ).rejects.toThrow('both include "changes/001.sql"')
    await expect(discover(root, '[{ tool: sql, paths: [missing/*.sql] }]')).rejects.toThrow(
      'matched no files',
    )
  })

  it('order version prefixes by their numbers', async () => {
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

  it('order prefixes of mixed widths by value, breaking ties by bytes', async () => {
    expect(
      await ordered(['002_b.sql', '10_d.sql', '1_a.sql', '01_a.sql', '0010_c.sql', '3.sql']),
    ).toEqual(['01_a.sql', '1_a.sql', '002_b.sql', '3.sql', '0010_c.sql', '10_d.sql'])
  })

  it('order unnumbered names and directories by their digit runs', async () => {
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

  it('apply every file they name, whole', async () => {
    expect(await ordered(['1_init.up.sql', '1_init.down.sql'])).toEqual([
      '1_init.down.sql',
      '1_init.up.sql',
    ])
    const file = '-- +goose Up\nCREATE TABLE a ();\n-- +goose Down\nDROP TABLE a;\n'
    expect(up('sql', file)).toBe(file)
  })
})

describe('tool directories', () => {
  it('must exist and hold a migration', async () => {
    const root = await project(['db/notes.txt'])
    await expect(discover(root, '[{ tool: goose, dir: absent }]')).rejects.toThrow('does not exist')
    await expect(discover(root, '[{ tool: golang-migrate, dir: db }]')).rejects.toThrow(
      'holds no golang-migrate migrations',
    )
  })
})

describe('golang-migrate', () => {
  it('applies the up files by version and nothing else', async () => {
    expect(
      await applied('golang-migrate', [
        '10_more.up.sql',
        '2_users.up.sql',
        '2_users.down.sql',
        '1_init.up.sql',
        '1_init.down.sql',
        '3_any.up.txt',
        'readme.md',
        'x_1.up.sql',
        `${2n ** 64n}_overflow.up.sql`,
        'nested/4_deeper.up.sql',
      ]),
    ).toEqual(['1_init.up.sql', '2_users.up.sql', '3_any.up.txt', '10_more.up.sql'])
  })

  it('refuses two up files of one version', async () => {
    await expect(applied('golang-migrate', ['1_a.up.sql', '01_b.up.sql'])).rejects.toThrow(
      'share version 1',
    )
  })

  it('applies a file whole', () => {
    const file = 'CREATE TABLE a ();\n-- migrate:down\nDROP TABLE a;\n'
    expect(up('golang-migrate', file)).toBe(file)
  })
})

describe('goose', () => {
  it('applies its SQL files by version', async () => {
    expect(
      await applied('goose', [
        '10_c.sql',
        '2_b.sql',
        '00001_a.sql',
        'helpers.go',
        '3_helpers_test.go',
        'readme.md',
      ]),
    ).toEqual(['00001_a.sql', '2_b.sql', '10_c.sql'])
  })

  it('refuses what it cannot version or apply', async () => {
    await expect(applied('goose', ['1_a.sql', 'seed.sql'])).rejects.toThrow(
      'cannot read a version from',
    )
    await expect(applied('goose', ['0_a.sql'])).rejects.toThrow('cannot read a version from')
    await expect(applied('goose', ['1_a.sql', '2_b.go'])).rejects.toThrow('written in Go')
    await expect(applied('goose', ['1_a.sql', '01_b.sql'])).rejects.toThrow('share version 1')
  })

  it('applies the part up to -- +goose Down', () => {
    expect(
      up(
        'goose',
        '-- a comment\n\n-- +goose Up\nCREATE TABLE a ();\n-- +goose Down\nDROP TABLE a;\n',
      ),
    ).toBe(
      '-- a comment\n\n-- +goose Up\nCREATE TABLE a ();\n' +
        ' '.repeat(14) +
        '\n' +
        ' '.repeat(13) +
        '\n',
    )
    expect(
      up('goose', '--+goose up\r\nCREATE TABLE a ();\r\n--  +goose  DOWN\r\nDROP TABLE a;'),
    ).toBe('--+goose up\r\nCREATE TABLE a ();\r\n' + ' '.repeat(16) + '\r\n' + ' '.repeat(13))
    const whole =
      '-- +goose Up\n-- +goose StatementBegin\nCREATE TABLE a ();\n-- +goose StatementEnd\n'
    expect(up('goose', whole)).toBe(whole)
  })

  it('refuses a file goose would refuse', () => {
    expect(() => up('goose', 'CREATE TABLE a ();\n')).toThrow('must start with -- +goose Up')
    expect(() => up('goose', 'CREATE TABLE a ();\n-- +goose Up\n')).toThrow(
      'must start with -- +goose Up',
    )
    expect(() => up('goose', '-- +goose Down\n-- +goose Up\n')).toThrow('must start with')
    expect(() => up('goose', '-- +goose Up\n-- +goose Up\n')).toThrow('more than one -- +goose Up')
    expect(() => up('goose', '-- +goose Up\n-- +goose Down\n-- +goose Down\n')).toThrow(
      'more than one -- +goose Down',
    )
    expect(() => up('goose', '  -- +goose Up\n')).toThrow('starts with whitespace')
    expect(() => up('goose', '-- +goose Upward\n')).toThrow('no such annotation')
    expect(() => up('goose', '-- +goose Up\n-- +goose StatementBegin\nSELECT 1;\n')).toThrow(
      'never ends',
    )
    expect(() => up('goose', '-- +goose Up\n-- +goose StatementEnd\n')).toThrow(
      'without a -- +goose StatementBegin',
    )
  })

  it('refuses environment substitution in the up part only', () => {
    expect(() => up('goose', '-- +goose ENVSUB ON\n-- +goose Up\nCREATE TABLE ${T} ();\n')).toThrow(
      'substitutes environment variables',
    )
    expect(
      up('goose', '-- +goose Up\n-- +goose ENVSUB ON\n-- +goose ENVSUB OFF\nCREATE TABLE a ();\n'),
    ).toContain('CREATE TABLE a')
    expect(
      up(
        'goose',
        '-- +goose Up\nCREATE TABLE a ();\n-- +goose Down\n-- +goose ENVSUB ON\nDROP TABLE ${T};\n',
      ),
    ).toContain('CREATE TABLE a')
  })
})

describe('dbmate', () => {
  it('applies its files in byte order of their names, across its directories', async () => {
    expect(await applied('dbmate', ['2_b.sql', '10_c.sql', '1_a.sql', 'x.sql', '3.txt'])).toEqual([
      '10_c.sql',
      '1_a.sql',
      '2_b.sql',
    ])
    const root = await project(['one/20240102_b.sql', 'two/20240101_a.sql', 'two/20240103_c.sql'])
    expect(await discover(root, '[{ tool: dbmate, dir: [one, two] }]')).toEqual([
      'two/20240101_a.sql',
      'one/20240102_b.sql',
      'two/20240103_c.sql',
    ])
    const twice = await project(['one/1_a.sql', 'two/1_b.sql'])
    await expect(discover(twice, '[{ tool: dbmate, dir: [one, two] }]')).rejects.toThrow(
      'share version 1',
    )
  })

  it('applies each up block of a file', () => {
    expect(
      up(
        'dbmate',
        '-- note\n-- migrate:up\nCREATE TABLE a ();\n-- migrate:down\nDROP TABLE a;\n' +
          '-- migrate:up transaction:false\nCREATE TABLE b ();\n-- migrate:down\nDROP TABLE b;\n',
      ),
    ).toBe(
      '       \n-- migrate:up\nCREATE TABLE a ();\n' +
        ' '.repeat(15) +
        '\n' +
        ' '.repeat(13) +
        '\n' +
        '-- migrate:up transaction:false\nCREATE TABLE b ();\n' +
        ' '.repeat(15) +
        '\n' +
        ' '.repeat(13) +
        '\n',
    )
    expect(up('dbmate', '\ufeff-- migrate:up\nSELECT 1;\n-- migrate:down\n')).toBe(
      '   -- migrate:up\nSELECT 1;\n               \n',
    )
  })

  it('refuses a file dbmate would refuse', () => {
    expect(() => up('dbmate', 'SELECT 1;\n')).toThrow('-- migrate:up')
    expect(() => up('dbmate', '-- migrate:upgrade\nSELECT 1;\n-- migrate:down\n')).toThrow(
      '-- migrate:up',
    )
    expect(() => up('dbmate', '-- migrate:up\nSELECT 1;\n')).toThrow('-- migrate:down')
    expect(() => up('dbmate', 'SELECT 0;\n-- migrate:up\nSELECT 1;\n-- migrate:down\n')).toThrow(
      'statements before',
    )
    expect(() =>
      up('dbmate', '-- migrate:up\nSELECT 1;\n-- migrate:down\n-- migrate:down\n'),
    ).toThrow('more than one -- migrate:down')
  })
})

describe('sql-migrate', () => {
  it('applies numbered files by number, then the rest by name', async () => {
    expect(
      await applied('sql-migrate', ['10_c.sql', '2_b.sql', 'b.sql', 'a.sql', '02_a.sql', 'x.txt']),
    ).toEqual(['02_a.sql', '2_b.sql', '10_c.sql', 'a.sql', 'b.sql'])
  })

  it('applies the lines after each -- +migrate Up', () => {
    expect(
      up(
        'sql-migrate',
        'SELECT 0;\n-- +migrate Up\nCREATE TABLE a ();\n-- +migrate Down\nDROP TABLE a;\n' +
          '-- +migrate Up\nCREATE TABLE b ();\n',
      ),
    ).toBe(
      '         \n-- +migrate Up\nCREATE TABLE a ();\n' +
        ' '.repeat(16) +
        '\n' +
        ' '.repeat(13) +
        '\n' +
        '-- +migrate Up\nCREATE TABLE b ();\n',
    )
    const lowercase = '-- +migrate Up\nCREATE TABLE a ();\n-- +migrate down\nDROP TABLE a;\n'
    expect(up('sql-migrate', lowercase)).toBe(lowercase)
  })

  it('refuses a file without an Up or Down', () => {
    expect(() => up('sql-migrate', 'CREATE TABLE a ();\n')).toThrow('no -- +migrate Up')
    expect(() => up('sql-migrate', '-- +migrate \nCREATE TABLE a ();\n')).toThrow('incomplete')
  })
})

describe('tern', () => {
  it('applies its numbered files by number', async () => {
    expect(await applied('tern', ['2_b.sql', '1_a.sql', '10.sql', 'shared.sql'])).toEqual([
      '1_a.sql',
      '2_b.sql',
    ])
  })

  it('refuses a gap or a number twice', async () => {
    await expect(applied('tern', ['1_a.sql', '3_c.sql'])).rejects.toThrow('skip number 2')
    await expect(applied('tern', ['1_a.sql', '01_b.sql'])).rejects.toThrow('share number 1')
    await expect(applied('tern', ['0_a.sql'])).rejects.toThrow('from 1 to')
  })

  it('applies the text before its rollback marker', () => {
    expect(
      up('tern', 'CREATE TABLE a ();\n---- create above / drop below ----\nDROP TABLE a;\n'),
    ).toBe('CREATE TABLE a ();\n' + ' '.repeat(35) + '\n' + ' '.repeat(13) + '\n')
    const spaced = 'CREATE TABLE a ();\n----  create above / drop below ----\n'
    expect(up('tern', spaced)).toBe(spaced)
  })

  it('refuses a template or an empty up part', () => {
    expect(() => up('tern', 'CREATE TABLE {{.prefix}}_a ();\n')).toThrow('Go template')
    expect(() =>
      up('tern', '-- nothing\n---- create above / drop below ----\nDROP TABLE a;\n'),
    ).toThrow('holds no SQL')
  })
})
