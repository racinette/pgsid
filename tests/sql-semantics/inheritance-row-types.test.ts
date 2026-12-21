import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'

// A read of a table with inheritance children reads every row of its tree, so the Go and Rust row
// types of the table hold a NULL a child stores where the table's own NOT NULL NO INHERIT rules it
// out of the table's own rows.
const schema = `CREATE TABLE p (id integer NOT NULL, k text, v integer NOT NULL);
ALTER TABLE p ADD CONSTRAINT p_k_set NOT NULL k NO INHERIT;
CREATE TABLE c () INHERITS (p);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-inheritance-rows-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/q.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-inheritance-rows')
  await writeRustCrate(join(root, 'rust'), 'pgsid-inheritance-rows')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it("reads a child's NULL through the table", async () => {
  await db.exec("INSERT INTO c VALUES (1, NULL, 2); INSERT INTO p VALUES (2, 'a', 3)")
  expect((await db.query('SELECT * FROM p ORDER BY id')).rows).toEqual([
    { id: 1, k: null, v: 2 },
    { id: 2, k: 'a', v: 3 },
  ])
  await expect(db.query('INSERT INTO p VALUES (3, NULL, 4)')).rejects.toMatchObject({
    code: '23502',
  })
})

it("holds a child's NULL in the table's Go row type", async () => {
  await writeFile(
    join(root, 'generated/go/schema/public/rows_test.go'),
    `package public

import (
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestTreeRow(t *testing.T) {
	row := P{Id: 1, K: pgsid.Null[string]{}, V: 2}
	if row.K.Valid {
		t.Fatal("a child's NULL is lost")
	}
}
`,
  )
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/'],
    {
      cwd: root,
      env: { ...process.env, GOCACHE: join(sharedTempDirectory, 'pgsid-sql-semantics-go-cache') },
    },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
}, 300_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  "holds a child's NULL in the table's Rust row type",
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

fn main() {
    let row = db::public::P { id: 1, k: None, v: 2 };
    assert!(row.k.is_none());
    println!("{} {}", row.id, row.v);
}
`,
    )
    await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
  },
  1_000_000,
)
