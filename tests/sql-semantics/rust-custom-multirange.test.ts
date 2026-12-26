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
// one looks its subtype up through its range type, once for the types its client holds, and then
// reads and writes it as it does a built-in one: alone, inside an array, a record or a domain, over
// a built-in subtype or an enum. A transaction holds its client's types, and so does another
// client given them, so neither looks a type up again; a client with types of its own does, and so
// does a table's row read from a statement run directly through such a client, once, and so does
// SQL the client runs itself, sending and returning such values with no other call.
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

use pgsid::Settings;
use db::pgsid::{Client, TypeCache};
use db::public::{CalmSpans, Floatmultirange, Floatrange, Mood, Moodmultirange, Moodrange, Spanned, SpannedFields, Spans};
use queries::spans as q;

fn span(lower: Bound<f64>, upper: Bound<f64>) -> Floatrange {
    Floatrange::new(lower, upper).unwrap()
}

async fn connect(url: &str) -> tokio_postgres::Client {
    let (client, connection) = tokio_postgres::connect(url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    client
}

// Marks where the run is, among the lookups the server receives.
async fn phase(client: &tokio_postgres::Client, name: &str) {
    client.simple_query(&format!("SELECT 'phase {name}'")).await.unwrap();
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let f = Floatmultirange::new(vec![
        span(Bound::Included(5.5), Bound::Excluded(8.0)),
        span(Bound::Unbounded, Bound::Included(1.0)),
        span(Bound::Included(7.0), Bound::Included(9.0)),
        Floatrange::EMPTY,
    ]);
    let sorted = Floatmultirange::new(vec![
        span(Bound::Unbounded, Bound::Included(1.0)),
        span(Bound::Included(5.5), Bound::Included(9.0)),
    ]);
    let m = Moodmultirange::new(vec![Moodrange::new(Bound::Included(Mood::Calm), Bound::Excluded(Mood::Wild)).unwrap()]);
    let echo = q::EchoParams {
        f: Some(f.clone()),
        m: Some(m.clone()),
        fs: Some(::pgsid::PgArray::new(vec![Some(f.clone()), None, Some(Floatmultirange::new(vec![]))]).unwrap()),
        s: Some(Spanned::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, SpannedFields { f: Some(f.clone()), label: Some("x".to_owned()) }).unwrap()),
        d: Some(CalmSpans::new(f.clone()).unwrap()),
    };
    let echoed = |row: q::EchoRow| {
        assert_eq!(row.f, Some(sorted.clone()));
        assert_eq!(row.ft.as_deref(), Some("{(,1],[5.5,9]}"));
        assert_eq!(row.m, Some(m.clone()));
        assert_eq!(row.fs.map(|fs| fs.to_list()), Some(vec![Some(sorted.clone()), None, Some(Floatmultirange::new(vec![]))]));
        assert_eq!(row.s, Some(Spanned::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, SpannedFields { f: Some(sorted.clone()), label: Some("x".to_owned()) }).unwrap()));
        assert_eq!(row.d.map(|d| d.into_base()), Some(sorted.clone()));
        assert_eq!(row.dt.as_deref(), Some("{(,1],[5.5,9]}"));
    };

    // A client with types of its own looks the types up on its first query, once.
    let mut first = Client::connect(connect(&url).await, Settings::default()).await.unwrap();
    phase(&first, "fresh").await;
    for _ in 0..2 {
        echoed(q::echo(&first, &echo).await.unwrap().unwrap());
    }

    // A transaction, and a savepoint in it, share the client's types.
    phase(&first, "transaction").await;
    let mut transaction = first.transaction().await.unwrap();
    q::keep(&transaction, &q::KeepParams { id: 1, f: Some(f.clone()), m: Some(m.clone()) }).await.unwrap();
    let savepoint = transaction.savepoint("nested").await.unwrap();
    q::keep(&savepoint, &q::KeepParams { id: 3, f: Some(f.clone()), m: None }).await.unwrap();
    assert_eq!(q::kept(&savepoint).await.unwrap().len(), 2);
    savepoint.rollback().await.unwrap();
    q::keep(&transaction, &q::KeepParams { id: 2, f: None, m: Some(Moodmultirange::new(vec![])) }).await.unwrap();
    transaction.commit().await.unwrap();

    // Another connection given the same types looks nothing up, as a query or as a table's row.
    phase(&first, "shared").await;
    let types: TypeCache = first.types().clone();
    let mut other = connect(&url).await;
    let second = Client::connect_with_types(&other, Settings::default(), types.clone()).await.unwrap();
    echoed(q::echo(&second, &echo).await.unwrap().unwrap());
    let kept = q::kept(&second).await.unwrap();
    assert_eq!(kept.len(), 2);
    assert_eq!((kept[0].id, kept[0].f.clone(), kept[0].m.clone()), (1, Some(sorted.clone()), Some(m.clone())));
    assert_eq!((kept[1].id, kept[1].f.clone(), kept[1].m.clone()), (2, None, Some(Moodmultirange::new(vec![]))));
    let rows = second.query("SELECT id, f, m FROM spans ORDER BY id", &[]).await.unwrap();
    let row = Spans::from_row(&second, &rows[0]).await.unwrap();
    assert_eq!((row.id, row.f, row.m), (1, Some(sorted.clone()), Some(m.clone())));

    // Types of its own look the types up again, on the same connection, here in a transaction.
    phase(&first, "own").await;
    let mut third = Client::connect(&mut other, Settings::default()).await.unwrap();
    let transaction = third.transaction().await.unwrap();
    echoed(q::echo(&transaction, &echo).await.unwrap().unwrap());
    transaction.rollback().await.unwrap();

    // A table's row read from a statement run directly, through a client whose types have looked
    // nothing up, looks the row's types up once, and a second row looks nothing up.
    phase(&first, "raw").await;
    let fresh = Client::connect(first.get_ref(), Settings::default()).await.unwrap();
    let rows = fresh.query("SELECT id, f, m FROM spans ORDER BY id", &[]).await.unwrap();
    let row = Spans::from_row(&fresh, &rows[0]).await.unwrap();
    assert_eq!((row.id, row.f, row.m), (1, Some(sorted.clone()), Some(m.clone())));
    phase(&first, "again").await;
    let row = Spans::from_row(&fresh, &rows[1]).await.unwrap();
    assert_eq!((row.id, row.f, row.m), (2, None, Some(Moodmultirange::new(vec![]))));

    // SQL run directly through a client whose types have looked nothing up sends and returns
    // declared multiranges with no call but the query: the first statement looks its types up,
    // the second, which the client prepared beforehand, looks nothing up.
    phase(&first, "query").await;
    let direct = Client::connect(first.get_ref(), Settings::default()).await.unwrap();
    let rows = direct.query("SELECT $1::floatmultirange AS f, $2::moodmultirange AS m", &[&f, &m]).await.unwrap();
    let back: Floatmultirange = direct.read_column(&rows[0], "f").await.unwrap();
    assert_eq!(back, sorted.clone());
    let back: Moodmultirange = direct.read_column(&rows[0], 1).await.unwrap();
    assert_eq!(back, m.clone());
    phase(&first, "query again").await;
    let statement = direct.prepare("SELECT $1::floatmultirange[] AS fs").await.unwrap();
    let row = direct.query_one(&statement, &[&::pgsid::PgArray::<_, 1>::new(vec![Some(f.clone()), None]).unwrap()]).await.unwrap();
    let back: ::pgsid::PgArray<Floatmultirange, 1> = direct.read_column(&row, 0).await.unwrap();
    assert_eq!(back.to_list(), vec![Some(sorted.clone()), None]);
    assert_eq!(direct.execute("UPDATE spans SET f = $1 WHERE id = 2", &[&f]).await.unwrap(), 1);
    let row = direct.query_opt("SELECT f FROM spans WHERE id = 2", &[]).await.unwrap().unwrap();
    let back: Floatmultirange = direct.read_column(&row, 0).await.unwrap();
    assert_eq!(back, sorted.clone());
    println!("round trips");
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
const received: string[] = []

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-custom-multirange-'))
  db = await PGlite.create()
  await db.exec(schema)
  // The lookups and the phases the program marks, in the order the server receives them.
  server = await servePglite(db, (message) => {
    const text = (start: number) => message.toString('utf8', start, message.indexOf(0, start))
    // A Parse message holds its statement's name and then its query; a Query message its query.
    if (message[0] === 0x50 && text(message.indexOf(0, 5) + 1).startsWith('SELECT rngmultitypid'))
      received.push('lookup')
    if (message[0] === 0x51 && text(5).startsWith("SELECT 'phase "))
      received.push(text(5).slice("SELECT '".length, -1))
  })
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it.skipIf(!cargoAvailable)(
  'reads and writes multiranges a schema declares, alone and inside arrays, records and domains, looking each up once for the types its clients share',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-custom-multirange')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/spans.sql'), queries)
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
    expect(result.stderr).not.toContain('warning')
    expect(received).toEqual([
      'phase fresh',
      'lookup',
      'phase transaction',
      'phase shared',
      'phase own',
      'lookup',
      'phase raw',
      'lookup',
      'phase again',
      'phase query',
      'lookup',
      'phase query again',
    ])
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
