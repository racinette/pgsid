import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { acceptedNumeric } from './query-results.js'

const schema = `CREATE TABLE items (id int PRIMARY KEY, price numeric CHECK (price > 0), name text CHECK (length(name) < 5));
CREATE TABLE tags (id int PRIMARY KEY, label text CHECK (label ~ '^[a-z]+$'));
CREATE TABLE prices (id int PRIMARY KEY, amount numeric);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-shared-check-runtime-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'queries/items.sql'),
    `-- name: AddItem :exec
INSERT INTO items (id, price, name) VALUES (@id, @price, @name);
-- name: RenameItem :exec
UPDATE items SET name = @name WHERE id = @id;
`,
  )
  await writeFile(
    join(root, 'queries/tags.sql'),
    `-- name: AddTag :exec
INSERT INTO tags (id, label) VALUES (@id, @label);
`,
  )
  await writeFile(
    join(root, 'queries/prices.sql'),
    `-- name: GetPrice :one
SELECT amount FROM prices WHERE id = $1;
`,
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    'schema: schema.sql\nsql:\n  paths: [queries/*.sql]\n  codegen:\n    typescript:\n      queries:\n        out:\n          queries:\n            types: generated/types\n            runtime: generated/runtime\n',
  )
  db = await PGlite.create()
  await db.exec(schema)
}, 120_000)

afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

const files = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort()

it('translates one CHECK evaluator per runtime directory, shared by its queries', async () => {
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const items = await files(join(root, 'generated/runtime/items'))
  // No query carries an evaluator of its own.
  expect(items.filter((path) => path.includes('check-rust'))).toEqual(
    expect.arrayContaining([
      'pgsid/check-rust/checks.ts',
      'pgsid/check-rust/checkruntime/runtime.ts',
    ]),
  )
  expect(items.some((path) => /^[A-Za-z]+\.check-rust/u.test(path))).toBe(false)
  // A table's check both queries write is declared once.
  const checks = await readFile(
    join(root, 'generated/runtime/items/pgsid/check-rust/checks.ts'),
    'utf8',
  )
  const declared = [...checks.matchAll(/export function (\w+)/gu)].map((match) => match[1])
  expect(new Set(declared).size).toBe(declared.length)
  expect(declared.filter((name) => /ItemsItemsNameCheck/u.test(name!)).length).toBe(1)
  expect(
    (await files(join(root, 'generated/runtime/tags'))).filter((path) =>
      path.includes('check-rust'),
    ),
  ).toContain('pgsid/check-rust/checks.ts')
  // The numeric module computes with the directory's evaluator, pruned for it too; a directory
  // without checks has the numeric module's evaluator alone, in the same place.
  expect(items.filter((path) => path.startsWith('pgsid/numeric'))).toEqual(['pgsid/numeric.ts'])
  expect(await readFile(join(root, 'generated/runtime/items/pgsid/numeric.ts'), 'utf8')).toContain(
    '"./check-rust/pg_catalog/operations.js"',
  )
  const prices = await files(join(root, 'generated/runtime/prices'))
  expect(prices.filter((path) => path.startsWith('pgsid/numeric'))).toEqual(['pgsid/numeric.ts'])
  expect(prices).toContain('pgsid/check-rust/pg_catalog/operations.ts')
  expect(prices).not.toContain('pgsid/check-rust/checks.ts')
  for (const directory of ['items', 'prices']) {
    type Numeric = {
      add(other: Numeric): Outcome
      div(other: Numeric): Outcome
      toString(): string
    }
    type Outcome =
      | { ok: true; value: Numeric }
      | { ok: false; error: { kind: string; code: string; message: string } }
    const numeric = acceptedNumeric(
      (
        (await import(join(root, 'generated/runtime', directory, 'pgsid/numeric.ts'))) as {
          numeric(text: string): Outcome
        }
      ).numeric,
    )
    const sum = numeric('0.1').add(numeric('0.2'))
    expect(sum.ok && sum.value.toString(), directory).toBe('0.3')
    expect(numeric('1').div(numeric('0')), directory).toMatchObject({
      ok: false,
      error: { kind: 'sql', code: '22012', message: expect.stringMatching(/division by zero/u) },
    })
  }

  const { fromPglite } = (await import(
    join(root, 'generated/runtime/items/pgsid/queryable.ts')
  )) as {
    fromPglite(db: PGlite): unknown
  }
  const queryable = fromPglite(db)
  const add = (await import(join(root, 'generated/runtime/items/AddItem.ts'))) as {
    addItem(db: unknown, params: Record<string, unknown>): Promise<unknown>
  }
  const rename = (await import(join(root, 'generated/runtime/items/RenameItem.ts'))) as {
    renameItem(db: unknown, params: Record<string, unknown>): Promise<unknown>
  }
  const refused = async (work: Promise<unknown>) => {
    const result = (await work) as
      { ok: true } | { ok: false; error: { code?: string; constraint?: string; message: string } }
    if (result.ok) return null
    return result.error.code
      ? `${result.error.code} ${result.error.constraint}`
      : result.error.message
  }
  expect(await refused(rename.renameItem(queryable, { id: 1, name: 'too long' }))).toBe(
    '23514 items_name_check',
  )
  const numeric = acceptedNumeric(
    (
      (await import(join(root, 'generated/runtime/items/pgsid/numeric.ts'))) as {
        numeric(text: string): { ok: true; value: unknown } | { ok: false; error: Error }
      }
    ).numeric,
  )
  expect(
    await refused(add.addItem(queryable, { id: 1, price: numeric('2'), name: 'abcdef' })),
  ).toBe('23514 items_name_check')
  expect(await refused(add.addItem(queryable, { id: 1, price: numeric('-2'), name: 'abc' }))).toBe(
    '23514 items_price_check',
  )
}, 300_000)
