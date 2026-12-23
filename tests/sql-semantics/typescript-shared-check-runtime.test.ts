import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { typescriptSettings } from '../support/expression-settings.js'
import { acceptedNumeric } from './query-results.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const schema = `CREATE TABLE items (id int PRIMARY KEY, price numeric CHECK (price > 0), name text CHECK (length(name) < 5));
CREATE TABLE tags (id int PRIMARY KEY, label text CHECK (label ~ '^[a-z]+$'));
CREATE TABLE prices (id int PRIMARY KEY, amount numeric);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-shared-check-runtime-'))
  await mkdir(join(root, 'queries'))
  await mkdir(join(root, 'admin'))
  await mkdir(join(root, 'expressions'))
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
    join(root, 'admin/tags.sql'),
    `-- name: RelabelTag :exec
UPDATE tags SET label = @label WHERE id = @id;
`,
  )
  // Two expression files whose expressions share a name, routed to the queries' runtime root.
  for (const file of ['first', 'second'])
    await writeFile(
      join(root, `expressions/${file}.sql`),
      `-- name: Shout
SELECT @value::text || '${file}';
`,
    )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql, admin/*.sql]
  expressions: [expressions/*.sql]
  codegen:
    typescript:
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
          admin: { types: generated/admin-types, runtime: generated/admin-runtime }
      expressions:
        out:
          expressions: { types: generated/expression-types, runtime: generated/runtime }
`,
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

it('writes one support directory per runtime output root, shared by its query and expression files', async () => {
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const runtime = await files(join(root, 'generated/runtime'))
  // No file's directory holds support files of its own.
  expect(runtime.filter((path) => path.includes('pgsid/') && !path.startsWith('pgsid/'))).toEqual(
    [],
  )
  // The evaluator, the numeric and the helpers are the runtime package's, which no root copies.
  expect(runtime.filter((path) => path.startsWith('pgsid/'))).toEqual([
    'pgsid/checks.ts',
    'pgsid/evaluations.ts',
    'pgsid/version.ts',
  ])
  expect(runtime).toEqual(
    expect.arrayContaining([
      'pgsid/version.ts',
      'pgsid/checks.ts',
      'pgsid/evaluations.ts',
      'items/AddItem.ts',
      'tags/AddTag.ts',
      'prices/GetPrice.ts',
      'first/Shout.ts',
      'second/Shout.ts',
    ]),
  )
  // A table's check two files write is declared once, and each file's own checks are there.
  const checks = await readFile(join(root, 'generated/runtime/pgsid/evaluations.ts'), 'utf8')
  const declared = [...checks.matchAll(/export function (\w+)/gu)].map((match) => match[1]!)
  expect(new Set(declared).size).toBe(declared.length)
  expect(declared.filter((name) => /ItemsItemsNameCheck/u.test(name)).length).toBe(1)
  expect(declared.some((name) => /TagsTagsLabelCheck/u.test(name))).toBe(true)
  // Same-named expressions of two files keep entries of their own.
  expect(declared.filter((name) => /ExpressionsFirstShout/u.test(name)).length).toBeGreaterThan(0)
  expect(declared.filter((name) => /ExpressionsSecondShout/u.test(name)).length).toBeGreaterThan(0)
  const known = await typescriptSettings({})
  for (const file of ['first', 'second']) {
    const { shout } = (await import(join(root, `generated/runtime/${file}/Shout.ts`))) as {
      shout(
        settings: unknown,
        params: { value: string },
      ): { ok: true; value: string | null } | { ok: false }
    }
    expect(shout(known, { value: 'a' }), file).toEqual({ ok: true, value: `a${file}` })
  }
  // The evaluations call the package's evaluator, by the modules that hold what they call.
  expect(checks).toContain('from "@pgsid/runtime/internal/evaluator/checkruntime/values"')
  // Another root has its own support directory, with only what its files use.
  const admin = await files(join(root, 'generated/admin-runtime'))
  expect(admin).toEqual(
    expect.arrayContaining(['pgsid/version.ts', 'pgsid/evaluations.ts', 'tags/RelabelTag.ts']),
  )
  type Numeric = {
    add(other: Numeric): Outcome
    div(other: Numeric): Outcome
    toString(): string
  }
  type Outcome =
    | { ok: true; value: Numeric }
    | { ok: false; error: { kind: string; code: string; message: string } }
  const numericOf = async () =>
    acceptedNumeric(
      (
        (await import(typescriptRuntimeModule('pg/numeric'))) as {
          numeric(text: string): Outcome
        }
      ).numeric,
    )
  {
    const numeric = await numericOf()
    const sum = numeric('0.1').add(numeric('0.2'))
    expect(sum.ok && sum.value.toString()).toBe('0.3')
    expect(numeric('1').div(numeric('0'))).toMatchObject({
      ok: false,
      error: { kind: 'sql', code: '22012', message: expect.stringMatching(/division by zero/u) },
    })
  }

  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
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
      (await import(typescriptRuntimeModule('pg/numeric'))) as {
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

it('removes what no file of the root uses any more', async () => {
  await rm(join(root, 'queries/items.sql'))
  await rm(join(root, 'queries/tags.sql'))
  await rm(join(root, 'expressions'), { recursive: true })
  await writeFile(
    join(root, 'pgsid.yaml'),
    (await readFile(join(root, 'pgsid.yaml'), 'utf8')).replace(
      '  expressions: [expressions/*.sql]\n',
      '',
    ),
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const runtime = await files(join(root, 'generated/runtime'))
  expect(runtime).toEqual(['pgsid/version.ts', 'prices/GetPrice.ts'])
}, 300_000)
