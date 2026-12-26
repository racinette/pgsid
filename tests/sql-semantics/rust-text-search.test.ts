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

// The server reads a text search value in binary wherever tokio-postgres sends one: inside an
// array, a record or a domain, each written by the value's own ToSql, and on its own. The
// generated values write what tsvectorsend and tsquerysend write for the value the text means,
// which the server reads back as that value.
const schema = `CREATE DOMAIN doc AS tsvector;
CREATE TYPE searchable AS (v tsvector, q tsquery);
`
const queries = `-- name: Echo :one
SELECT @vs::tsvector[] AS vs, @d::doc AS d, @s::searchable AS s, @qs::tsquery[] AS qs,
  @v::tsvector AS v, @q::tsquery AS q, @v::tsvector @@ @q::tsquery AS hit;

-- name: Texts :one
SELECT @vs::tsvector[]::text AS vs, @d::doc::text AS d, @s::searchable::text AS s,
  @qs::tsquery[]::text AS qs;
`

const main = `mod db;
mod queries {
    pub mod search;
}

use db::pgsid::{Tsquery, Tsvector};
use db::public::{Doc, Searchable, SearchableFields};
use queries::search as q;

fn utf8() -> pgsid::Settings {
    pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() }
}
fn vector(text: &str) -> Tsvector {
    Tsvector::parse(&utf8(), text).unwrap()
}
fn query(text: &str) -> Tsquery {
    Tsquery::parse(&utf8(), text).unwrap()
}
// A query has no equality, and what it shows holds every part.
fn same<V: std::fmt::Debug>(read: V, expected: V) {
    assert_eq!(format!("{read:?}"), format!("{expected:?}"));
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    let client = db::pgsid::Client::connect(client, pgsid::Settings::default()).await.unwrap();
    let echo = q::EchoParams {
        vs: Some(::pgsid::PgArray::new(vec![Some(vector("b a:2 b:1")), None]).unwrap()),
        d: Some(Doc::new(vector("y x"))),
        s: Some(Searchable::new(SearchableFields { v: Some(vector("c:3A")), q: Some(query("c & !d")) })),
        qs: Some(::pgsid::PgArray::new(vec![Some(query("a | b")), Some(query("x <-> y")), Some(query("é:*AB"))]).unwrap()),
        v: Some(vector("fat cat")),
        q: Some(query("cat")),
    };
    let row = q::echo(&client, &echo).await.unwrap().unwrap();
    assert_eq!(row.vs, Some(::pgsid::PgArray::new(vec![Some(vector("'a':2 'b':1")), None]).unwrap()));
    assert_eq!(row.d.map(|d| d.into_base()), Some(vector("'x' 'y'")));
    same(row.s, Some(Searchable::new(SearchableFields { v: Some(vector("'c':3A")), q: Some(query("'c' & !'d'")) })));
    // The client gives the values it reads its server's encoding, in a container too.
    let terms = row.qs.as_ref().unwrap().at([3]).unwrap();
    assert!(matches!(terms.root(), Some(pgsid::TsqueryNode::Term { text: "é", prefix: true, .. })));
    same(row.qs, Some(::pgsid::PgArray::new(vec![Some(query("'a' | 'b'")), Some(query("'x' <-> 'y'")), Some(query("'é':*AB"))]).unwrap()));
    assert_eq!(row.v, Some(vector("'cat' 'fat'")));
    same(row.q, Some(query("'cat'")));
    assert_eq!(row.hit, Some(true));
    let texts = q::texts(
        &client,
        &q::TextsParams { vs: echo.vs.clone(), d: echo.d.clone(), s: echo.s.clone(), qs: echo.qs.clone() },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(texts.vs.as_deref(), Some("{\\"'a':2 'b':1\\",NULL}"));
    assert_eq!(texts.d.as_deref(), Some("'x' 'y'"));
    assert_eq!(texts.s.as_deref(), Some("('c':3A,\\"'c' & !'d'\\")"));
    assert_eq!(texts.qs.as_deref(), Some("{\\"'a' | 'b'\\",\\"'x' <-> 'y'\\",'é':*AB}"));
    println!("round trips");
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-text-search-'))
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
  'sends tsvector and tsquery values in binary, alone and inside arrays, records and domains',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-text-search')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/search.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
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
  },
  1_000_000,
)
