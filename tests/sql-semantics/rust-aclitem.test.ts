import { afterAll, beforeAll, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildProject } from '../../src/project-runtime.js'
import { writeRustCrate } from '../support/rust-crate.js'

// aclitem has no binary input or output. A Rust query sends an aclitem parameter as its text,
// which the server reads, but tokio-postgres reads every column in binary and sends an aclitem
// inside an array, a record or a domain in binary, which the server fails (42883) whatever the
// value; such a query is refused at generation, and nothing is written.
const schema = `CREATE DOMAIN acl_domain AS aclitem;
CREATE TYPE grant_pair AS (item aclitem, note text);
`

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-aclitem-'))
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

const build = async (directory: string, queries: string) => {
  await writeRustCrate(directory, 'pgsid-rust-aclitem')
  await mkdir(join(directory, 'queries'), { recursive: true })
  await writeFile(join(directory, 'schema.sql'), schema)
  await writeFile(join(directory, 'queries/acl.sql'), queries)
  await writeFile(
    join(directory, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
  )
  const built = await buildProject({ baseDirectory: directory })
  return built.state.diagnostics.flatMap((item) =>
    'severity' in item.diagnostic && item.diagnostic.severity === 'error'
      ? [{ code: item.diagnostic.code, message: item.diagnostic.message }]
      : [],
  )
}

it('generates a query sending an aclitem parameter as its text', async () => {
  const directory = join(root, 'text')
  expect(await build(directory, `-- name: Spelled :one\nSELECT @a::aclitem::text AS a;\n`)).toEqual(
    [],
  )
  expect(existsSync(join(directory, 'src/queries/acl.rs'))).toBe(true)
}, 120_000)

it.each([
  [
    'a column',
    `SELECT @a::text::aclitem AS a;`,
    'Column "a" of Refused holds a value of type aclitem',
  ],
  ['a column inside an array', `SELECT ARRAY[@a::text::aclitem] AS a;`, 'Column "a"'],
  [
    'a column inside a record',
    `SELECT ROW(@a::text::aclitem, 'x')::grant_pair AS a;`,
    'Column "a"',
  ],
  ['a parameter inside an array', `SELECT @a::aclitem[]::text AS a;`, 'Parameter $1 of Refused'],
  ['a parameter of a domain', `SELECT @a::acl_domain::text AS a;`, 'Parameter $1 of Refused'],
  ['a parameter inside a record', `SELECT @a::grant_pair::text AS a;`, 'Parameter $1 of Refused'],
])(
  'refuses %s at generation, writing nothing',
  async (label, sql, message) => {
    const directory = join(root, label.replaceAll(' ', '-'))
    const diagnostics = await build(directory, `-- name: Refused :one\n${sql}\n`)
    expect(diagnostics).toEqual([
      { code: 'invalid-type-mapping', message: expect.stringContaining(message) },
    ])
    expect(existsSync(join(directory, 'src/queries'))).toBe(false)
    expect(existsSync(join(directory, 'src/db'))).toBe(false)
  },
  120_000,
)
