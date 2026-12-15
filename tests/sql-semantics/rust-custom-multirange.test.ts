import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// tokio-postgres knows a multirange type a schema declares only by its name, so the generated
// Multirange could neither write nor read one. A query whose parameters or columns are built from
// one looks its subtype up through its range type, once, and then reads and writes it as it does a
// built-in one: alone, inside an array, a record or a domain, over a built-in subtype or an enum.
const schema = `CREATE TYPE floatrange AS RANGE (subtype = float8);
CREATE TYPE mood AS ENUM ('calm', 'loud', 'wild');
CREATE TYPE moodrange AS RANGE (subtype = mood);
CREATE DOMAIN calm_spans AS floatmultirange CHECK (NOT isempty(VALUE));
CREATE TYPE spanned AS (f floatmultirange, label text);
CREATE TABLE spans (id int PRIMARY KEY, f floatmultirange, m moodmultirange);
`
const queries = `-- name: Echo :one
SELECT @f::floatmultirange AS f, @f::floatmultirange::text AS ft, @m::moodmultirange AS m,
  @fs::floatmultirange[] AS fs, @s::spanned AS s, @d::calm_spans AS d, @d::calm_spans::text AS dt;

-- name: Keep :exec
INSERT INTO spans (id, f, m) VALUES (@id, @f, @m);

-- name: Kept :many
SELECT id, f, m FROM spans ORDER BY id;
`

const main = `mod db;
mod queries {
    pub mod spans;
}

use std::ops::Bound;

use db::pgsid::{Multirange, Range};
use db::public::{CalmSpans, Mood, Spanned};
use queries::spans as q;

fn span(lower: Bound<f64>, upper: Bound<f64>) -> Range<f64> {
    Range::Bounds { lower, upper }
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let f = Multirange(vec![
        span(Bound::Included(5.5), Bound::Excluded(8.0)),
        span(Bound::Unbounded, Bound::Included(1.0)),
        span(Bound::Included(7.0), Bound::Included(9.0)),
        Range::Empty,
    ]);
    let sorted = Multirange(vec![
        span(Bound::Unbounded, Bound::Included(1.0)),
        span(Bound::Included(5.5), Bound::Included(9.0)),
    ]);
    let m = Multirange(vec![Range::Bounds { lower: Bound::Included(Mood::Calm), upper: Bound::Excluded(Mood::Wild) }]);
    let echo = q::EchoParams {
        f: Some(f.clone()),
        m: Some(m.clone()),
        fs: Some(vec![Some(f.clone()), None, Some(Multirange(vec![]))]),
        s: Some(Spanned { f: Some(f.clone()), label: Some("x".to_owned()) }),
        d: Some(CalmSpans(f.clone())),
    };
    for _ in 0..2 {
        let row = q::echo(&client, &echo).await.unwrap().unwrap();
        assert_eq!(row.f, Some(sorted.clone()));
        assert_eq!(row.ft.as_deref(), Some("{(,1],[5.5,9]}"));
        assert_eq!(row.m, Some(m.clone()));
        assert_eq!(row.fs, Some(vec![Some(sorted.clone()), None, Some(Multirange(vec![]))]));
        assert_eq!(row.s, Some(Spanned { f: Some(sorted.clone()), label: Some("x".to_owned()) }));
        assert_eq!(row.d, Some(sorted.clone()));
        assert_eq!(row.dt.as_deref(), Some("{(,1],[5.5,9]}"));
    }
    q::keep(&client, &q::KeepParams { id: 1, f: Some(f.clone()), m: Some(m.clone()) }).await.unwrap();
    q::keep(&client, &q::KeepParams { id: 2, f: None, m: Some(Multirange(vec![])) }).await.unwrap();
    let kept = q::kept(&client).await.unwrap();
    assert_eq!(kept.len(), 2);
    assert_eq!((kept[0].f.clone(), kept[0].m.clone()), (Some(sorted.clone()), Some(m.clone())));
    assert_eq!((kept[1].f.clone(), kept[1].m.clone()), (None, Some(Multirange(vec![]))));
    println!("round trips");
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-custom-multirange-'))
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it.skipIf(!cargoAvailable)(
  'reads and writes multiranges a schema declares, alone and inside arrays, records and domains',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-custom-multirange')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/spans.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `schema: schema.sql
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
    const built = await buildProject({ baseDirectory: root })
    expect(
      built.state.diagnostics.filter(
        (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
      ),
    ).toEqual([])
    await writeFile(join(root, 'src', 'main.rs'), main)
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('round trips')
    expect(result.stderr).not.toContain('warning')
    // Clippy's default lints find nothing in the generated lookup either.
    if (spawnSync(cargo, ['clippy', '--version'], { encoding: 'utf8' }).status === 0) {
      const linted = await promisify(execFile)(cargo, ['clippy', '--offline', '--quiet'], {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      })
      expect(linted.stderr).not.toContain('warning')
    }
  },
  1_000_000,
)
