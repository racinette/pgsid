import { existsSync, readFileSync } from 'node:fs'

// The Go runtime module, whose files name its own packages by this path. A file copied into a
// project names the project's copies instead.
export const goRuntimeModule = 'github.com/racinette/pgsid/go'

// Where each fixed Go source is kept: in the runtime module, by its path there, or among the
// generator's own files, which hold what is written into a package beside generated declarations.
const runtimeFiles = {
  'null.go': { module: 'null/null.go' },
  'null-alias.go': { module: 'null.go' },
  'temporal.go': { module: 'temporal.go' },
  'range.go': { module: 'range.go' },
  'json.go': { module: 'json.go' },
  'dimensions.go': { module: 'dimensions.go' },
  'time.go': { module: 'time.go' },
  'geometry.go': { module: 'geometry.go' },
  'tsvector.go': { module: 'tsvector.go' },
  'expression.go': { module: 'expression.go' },
  'check.go': { module: 'check.go' },
  'vectors.go': { module: 'vectors.go' },
  'numeric.go': { module: 'numeric.go' },
  'settings.go': { module: 'settings.go' },
  'version.go': { module: 'version.go' },
  'null-pgx.go': { asset: 'null-pgx.go' },
  'validation.go': { asset: 'validation.go' },
  'array.go': { asset: 'array.go' },
  'register.go': { asset: 'register.go' },
} as const

export type GoRuntimeSource = keyof typeof runtimeFiles

// The runtime module's files a built package carries, by their paths in the module.
export const goRuntimeModuleFiles: readonly string[] = Object.values(runtimeFiles).flatMap(
  (file) => ('module' in file ? [file.module] : []),
)

export const runtimeSource = (name: GoRuntimeSource): string => {
  const file = runtimeFiles[name]
  // In `_go` beside the bundle, which the go tool skips; in a checkout, where there is no bundle,
  // in the module or beside these sources.
  const bundled = new URL(`./_go/${'module' in file ? file.module : file.asset}`, import.meta.url)
  return readFileSync(
    existsSync(bundled)
      ? bundled
      : 'module' in file
        ? new URL(`../../../go/${file.module}`, import.meta.url)
        : new URL(`./assets/${file.asset}`, import.meta.url),
    'utf8',
  )
}
