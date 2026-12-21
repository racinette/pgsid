import { defineConfig } from 'vitest/config'
import { checkGoCacheDirectory } from './tools/check-rust/go-cache.js'
import { useTestRunDirectory } from './tools/test-run-temp.js'

// Before Vitest creates its own temporary directory, so a killed run leaves nothing outside the
// directory a later run removes.
const testRunDirectory = useTestRunDirectory()

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const tempJavascriptModule = new RegExp(
  `^${escapeRegExp(testRunDirectory.replace(/\/+$/u, ''))}/.*\\.[mc]?js$`,
  'u',
)

const runtimePackageModule = /\/packages\/runtime\/dist\/.*\.js$/u

// Suites that run `go test` without naming a cache would otherwise build into the user's
// ~/.cache/go-build, which nothing trims; it reached 54 GB and filled the disk. Workers inherit
// this, so those builds land in the cache the global setup trims.
process.env['GOCACHE'] = checkGoCacheDirectory

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 180000,
    hookTimeout: 60000,
    // The exhaustive query suites each host a PGlite instance and are both
    // CPU- and memory-heavy. Letting Vitest match all 16 logical CPUs makes
    // those workers starve one another badly enough for a 63-second isolated
    // setup to hit its 240-second suite limit. Match the eight physical cores
    // instead; this preserves file parallelism without oversubscribing them.
    maxWorkers: 8,
    include: ['tests/**/*.test.ts'],
    // Trims the CHECK parity Go build cache before any worker can be compiling into it, and
    // compiles the TypeScript runtime package that generated code imports.
    globalSetup: [
      'tools/check-rust/go-cache-setup.ts',
      'tests/support/typescript-runtime-setup.ts',
    ],
    // Keeps a worker answering Vitest while a suite awaits long runs of PGlite queries; records
    // what each CHECK suite's run depended on, for selecting the suites a change can affect.
    setupFiles: ['tools/pglite-yield.ts', 'tools/check-rust/generation-recorder.ts'],
    reporters: ['default', './tools/check-rust/generation-reporter.ts'],
    // Generated JavaScript modules tests compile into this run's temporary directory are pure ESM
    // with no repo mocks. Letting Node import them directly avoids Vite SSR-transforming and
    // base64-sourcemapping multi-megabyte generated runtimes in the main process.
    // The compiled runtime package is imported by Node alike, so a suite and the generated code
    // it loads share one instance of each of the package's modules.
    server: {
      deps: {
        external: [tempJavascriptModule, runtimePackageModule],
      },
    },
    // Coverage is a DORMANCY map, not a quality score. The question it
    // answers is "which conservative guards has the corpus never made fire",
    // and an unfired guard is a case nobody has invented yet rather than a
    // line to delete (tests/unit/query/AGENTS.md rule 1). Off by default —
    // it costs a run and answers nothing on a green suite.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'json'],
      reportsDirectory: './coverage',
      // Never fail a run on a threshold. A number here would turn a map of
      // unexplored input space into a chore.
      thresholds: undefined,
    },
  },
})
