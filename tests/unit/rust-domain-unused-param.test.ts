import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeRustCrate } from '../support/rust-crate.js'

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

it.skipIf(!cargoAvailable)(
  'avoids unused-variable warnings on Rust domains whose checks read no input',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-rust-unused-domain-'))
    try {
      await writeRustCrate(root, 'pgsid-rust-unused-domain')
      await writeFile(
        join(root, 'schema.sql'),
        'CREATE DOMAIN always_ok AS integer CHECK (1 > 0);\n',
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
      const generated = await readFile(join(root, 'src/db/public.rs'), 'utf8')
      expect(generated).toContain('fn check_constraints(_settings: &::pgsid::Settings, _value: ')
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;
fn main() {
    let ok = db::public::AlwaysOk::new(1).unwrap();
    assert!(ok.validate_checks().is_ok());
}
`,
      )
      await promisify(execFile)(cargo, ['check', '--offline', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          RUSTFLAGS: '-D unused-variables',
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        },
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`cargo check failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  120_000,
)
