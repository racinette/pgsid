import { it } from 'vitest'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const repository = fileURLToPath(new URL('../../', import.meta.url))

// The evaluator crate's own Rust tests build and pass, the integration tests beside its sources
// included, which no generated target compiles. cargo fails on a test that does not build or pass.
it('builds and passes the evaluator crate tests', async () => {
  await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    ['test', '--quiet', '--locked', '--manifest-path', 'crates/check-evaluator/Cargo.toml'],
    { cwd: repository, maxBuffer: 64 * 1024 * 1024 },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`cargo test failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
}, 1_800_000)
