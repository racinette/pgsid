import { join } from 'node:path'

// The modules of the runtime package that generated TypeScript imports, by their specifiers. The
// ones an application names itself are the package's own subpaths; the rest lie under `internal`.
export const typescriptRuntimePackage = '@pgsid/runtime'

// Query support: the driver adapters, the result and error types, and the JSON container.
export const typescriptQueryableModule = `${typescriptRuntimePackage}/queryable`

// The numeric value.
export const typescriptNumericModule = `${typescriptRuntimePackage}/numeric`

// The codecs, parameter readers, CHECK refinements and expression conversions generated modules
// call.
export const typescriptRuntimeHelpersModule = `${typescriptRuntimePackage}/internal/runtime`

// The evaluator's files, each by its path in the evaluator.
export const typescriptEvaluatorFiles = [
  'checkruntime/runtime.ts',
  'pg_catalog/operations.ts',
  'regexengine/regex.ts',
  'langruntime/runtime.ts',
] as const

// An evaluator file's module in the package.
export const typescriptEvaluatorModule = (path: string): string =>
  `${typescriptRuntimePackage}/internal/evaluator/${path.replace(/\.[jt]s$/u, '')}`

// The module of a project's evaluations in a support directory: its checks and expressions as
// the evaluator runs them, translated when the project is generated.
export const typescriptEvaluationsModule = (support: string): string =>
  join(support, 'evaluations.ts')
