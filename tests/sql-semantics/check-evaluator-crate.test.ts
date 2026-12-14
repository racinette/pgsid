import { expect, it } from 'vitest'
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

// The crate, and the regex engine it builds on, compile without a warning: every allowance is
// stated where the crate mounts its modules.
it('builds the evaluator crate without a warning', async () => {
  const { stdout } = await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    [
      'check',
      '--locked',
      '--message-format',
      'json',
      '--manifest-path',
      'crates/check-evaluator/Cargo.toml',
    ],
    { cwd: repository, maxBuffer: 256 * 1024 * 1024 },
  )
  const warnings = stdout
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as { reason: string; message?: { level: string; rendered: string } },
    )
    .flatMap((record) =>
      record.reason === 'compiler-message' && record.message!.level === 'warning'
        ? [record.message!.rendered]
        : [],
    )
  expect(warnings).toEqual([])
}, 1_800_000)
