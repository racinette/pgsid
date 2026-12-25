import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeRustCrate } from '../support/rust-crate.js'

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

it.skipIf(!cargoAvailable)(
  'matches Rust composite types by both schema and name and round-trips binary values',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-rust-composite-schema-'))
    try {
      await writeRustCrate(root, 'pgsid-rust-composite-schema')
      await writeFile(
        join(root, 'schema.sql'),
        `CREATE SCHEMA alpha;
CREATE SCHEMA beta;
CREATE TYPE alpha.pair AS (left_side integer, right_side text);
CREATE TYPE beta.pair AS (left_side integer, right_side text);
`,
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
`,
      )
      const built = await buildProject({ baseDirectory: root })
      expect(
        built.state.diagnostics.filter(
          (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
        ),
      ).toEqual([])
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;
use bytes::BytesMut;
use postgres_types::{Field, FromSql, Kind, ToSql, Type};

fn main() {
    let fields = vec![
        Field::new("left_side".to_owned(), Type::INT4),
        Field::new("right_side".to_owned(), Type::TEXT),
    ];
    let ty_alpha = Type::new("pair".to_owned(), 90001, Kind::Composite(fields.clone()), "alpha".to_owned());
    let ty_beta = Type::new("pair".to_owned(), 90002, Kind::Composite(fields), "beta".to_owned());

    // Schema-qualified matching: alpha::Pair accepts alpha.pair only, beta::Pair accepts beta.pair only.
    assert!(<db::alpha::Pair as FromSql>::accepts(&ty_alpha));
    assert!(<db::alpha::Pair as ToSql>::accepts(&ty_alpha));
    assert!(!<db::alpha::Pair as FromSql>::accepts(&ty_beta));
    assert!(!<db::alpha::Pair as ToSql>::accepts(&ty_beta));

    assert!(<db::beta::Pair as FromSql>::accepts(&ty_beta));
    assert!(<db::beta::Pair as ToSql>::accepts(&ty_beta));
    assert!(!<db::beta::Pair as FromSql>::accepts(&ty_alpha));
    assert!(!<db::beta::Pair as ToSql>::accepts(&ty_alpha));

    // Round-trip binary encoding/decoding (including NULL field).
    let settings = pgsid::Settings { server_encoding: Some(pgsid::ServerEncoding::Utf8), ..Default::default() };
    let original = db::alpha::Pair::new(&settings, db::alpha::PairFields { left_side: Some(42), right_side: None }).unwrap();
    let mut buf = BytesMut::new();
    original.to_sql_checked(&ty_alpha, &mut buf).unwrap();
    let decoded = db::alpha::Pair::from_sql(&ty_alpha, &buf).unwrap();
    assert_eq!(decoded, original);

    // Passing wrong schema type to to_sql_checked is rejected.
    let mut bad = BytesMut::new();
    assert!(original.to_sql_checked(&ty_beta, &mut bad).is_err());
}
`,
      )
      await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        },
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`cargo run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  120_000,
)
