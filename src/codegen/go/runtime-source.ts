import { existsSync, readFileSync } from 'node:fs'

// The Go runtime module, which generated Go imports for its values and for the evaluator.
export const goRuntimeModule = 'github.com/racinette/pgsid/go'

// The fixed Go sources written into a package beside generated declarations.
export type GoRuntimeSource =
  | 'null-pgx.go'
  | 'null-plans.go'
  | 'validation.go'
  | 'validation-queries.go'
  | 'array.go'
  | 'register.go'

export const runtimeSource = (name: GoRuntimeSource): string => {
  // In `_go` beside the bundle, which the go tool skips; in a checkout, where there is no bundle,
  // beside these sources.
  const bundled = new URL(`./_go/${name}`, import.meta.url)
  return readFileSync(
    existsSync(bundled) ? bundled : new URL(`./assets/${name}`, import.meta.url),
    'utf8',
  )
}

// A source's declarations, without its package clause and imports, to follow another source that
// imports what both use.
export const runtimeSourceBody = (name: GoRuntimeSource): string =>
  runtimeSource(name).replace(/^[\s\S]*?\nimport \([\s\S]*?\n\)\n/u, '')
