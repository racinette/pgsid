import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

const schema = `CREATE TABLE notes (
  id int PRIMARY KEY,
  t text CONSTRAINT t_check CHECK (length(t) > 0),
  n name CONSTRAINT n_check CHECK (length(n) > 0)
);
`

// Each text is evaluated, then inserted through tokio-postgres, whose session is UTF8.
const main = `mod db;

use db::pgsid::*;
use db::public::*;

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let offset: i32 = std::env::var("PGSID_RUST_TEST_OFFSET").unwrap().parse().unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    for (index, (name, text)) in [("ascii", "a\\u{0}b"), ("wide", "\\u{e9}\\u{0}"), ("plain", "\\u{e9}")].into_iter().enumerate() {
        let row = Notes { id: offset + index as i32, t: Some(text.to_owned()), n: Some(text.to_owned()) };
        let mut evaluations = NotesCheckInput::from(&row).evaluate();
        evaluations.sort_by(|left, right| left.constraint.cmp(right.constraint));
        let local = evaluations
            .iter()
            .map(|evaluation| match &evaluation.result {
                Err(CheckFailure::Sql(error)) => error.code().to_owned(),
                Err(CheckFailure::Rejected(rejection)) => rejection.sql_error().code().to_owned(),
                Err(CheckFailure::Database { .. }) => "database".to_owned(),
                Err(CheckFailure::Unsupported { .. }) => "unsupported".to_owned(),
                Ok(value) => format!("{value:?}"),
            })
            .collect::<Vec<_>>()
            .join(",");
        let stored = client
            .execute("INSERT INTO notes (id, t, n) VALUES ($1, $2, $3)", &[&row.id, &row.t, &row.n])
            .await;
        let server = stored.err().and_then(|error| error.code().map(|code| code.code().to_owned()));
        println!("{name} {local} {}", server.unwrap_or_else(|| "stored".to_owned()));
    }
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
const roots: string[] = []

beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const evaluate = async (settings: CheckExecutionContext, offset: number): Promise<string[]> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-rust-text-refusals-'))
  roots.push(root)
  await writeRustCrate(root, 'pgsid-rust-text-refusals')
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n      schema: { outDir: src/db }\n`,
  )
  const built = await buildProject({ baseDirectory: root, settings })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'src', 'main.rs'), main)
  // Every run shares the one PGlite session, while each new client numbers its statements afresh.
  await db.exec('DEALLOCATE ALL')
  const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
    cwd: root,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
      PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      PGSID_RUST_TEST_OFFSET: String(offset),
    },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
  return result.stdout.trim().split('\n')
}

// The server, UTF8 here, refuses each NUL; without a declared server encoding a character beyond
// ASCII ahead of it leaves the refusal to the encoding, and one anywhere leaves its conversion to it.
it.skipIf(!cargoAvailable)(
  'refuses text holding a NUL byte in Rust as the server does, where the session decides it',
  async () => {
    expect(await evaluate({}, 1)).toEqual([
      'ascii 22021,22021 22021',
      'wide database,database 22021',
      'plain database,database stored',
    ])
    expect(await evaluate({ serverEncoding: 'UTF8' }, 11)).toEqual([
      'ascii 22021,22021 22021',
      'wide 22021,22021 22021',
      'plain Some(true),Some(true) stored',
    ])
  },
  1_000_000,
)
