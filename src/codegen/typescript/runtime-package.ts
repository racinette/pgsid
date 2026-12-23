import { join } from 'node:path'

// The modules of the runtime package that generated TypeScript imports, by their specifiers. The
// ones an application names itself are the package's own subpaths; the rest lie under `internal`.
export const typescriptRuntimePackage = '@pgsid/runtime'

// Query support: the driver adapters, the result and error types, and the JSON container.
export const typescriptQueryableModule = `${typescriptRuntimePackage}/queryable`

// The settings' types, and the object that holds those known of a server.
export const typescriptSettingsModule = `${typescriptRuntimePackage}/settings`

// The types and the constructors of PostgreSQL's values.
export const typescriptValuesModule = `${typescriptRuntimePackage}/pg`

// The collations a text value carries.
export const typescriptCollationModule = `${typescriptValuesModule}/collation`

// A module of the helpers generated modules call: the codecs, the parameter readers, the CHECK
// refinements, an expression's conversions. Each is imported by the modules that call it, so a
// module that reads no numeric and evaluates nothing loads none of the evaluator.
export const typescriptRuntimeHelpersModule = (module: string): string =>
  `${typescriptRuntimePackage}/internal/${module}`

// A file of the evaluator's translation, or a module the package holds a file as, by its path in
// the evaluator.
export const typescriptEvaluatorModule = (path: string): string =>
  `${typescriptRuntimePackage}/internal/evaluator/${path.replace(/\.[jt]s$/u, '')}`

// The module of a project's evaluations in a support directory: its checks and expressions as
// the evaluator runs them, translated when the project is generated.
export const typescriptEvaluationsModule = (support: string): string =>
  join(support, 'evaluations.ts')
