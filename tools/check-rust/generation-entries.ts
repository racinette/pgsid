import type { EntryPoints } from './suite-graph.js'

// The generation functions whose calls are recorded while a suite runs and replayed against the
// current tree to tell whether the suite could see a different result. Each one takes and returns
// plain data, so its effect on a suite is its output and what it does to its arguments.
export type GenerationEntry = {
  module: string
  names: readonly string[]
  // The part of an output a suite depends on, where the output also names a cache location whose
  // contents the rest of the output already determines.
  shape?: (output: unknown) => unknown
}

export const generationEntries: readonly GenerationEntry[] = [
  {
    module: 'src/codegen/shared/check-rust-source.ts',
    names: [
      'assembleCheckRust',
      'assembleWrittenCheckRust',
      'checkRustCallableNames',
      'prepareCheckRust',
      'prepareCheckRustGroup',
      'prepareCheckRustGroupParts',
      'prepareCheckRustValueGroup',
      'printCheckRustItems',
    ],
  },
  { module: 'src/codegen/shared/check-rust-evaluator.ts', names: ['emitCheckRustEvaluator'] },
  {
    module: 'src/codegen/shared/check-rust-transpile.ts',
    names: [
      'checkTypescriptArtifacts',
      'transpileCheckRust',
      'transpileCheckRustFiles',
      'transpileCheckRustGoFiles',
      'transpileCheckRustTypescriptFiles',
      'translateCheckRustChecks',
      'translateCheckRustRuntime',
      'translateCheckRustTypescriptChecks',
      'translateCheckRustTypescriptRuntime',
      'typescriptRuntimeName',
    ],
  },
  {
    module: 'tools/check-rust/runtime-translation.ts',
    names: ['checkRustTranslation'],
    shape: (output) => {
      const { variant: _variant, ...translation } = output as { variant: string }
      return translation
    },
  },
  {
    module: 'src/codegen/typescript/sql/catalog-checks.ts',
    names: ['renderTypescriptSchemaCheckArtifacts'],
  },
  { module: 'src/codegen/go/schema.ts', names: ['renderGoSchemaArtifacts'] },
  { module: 'src/codegen/go/nulls.ts', names: ['goValueArtifacts'] },
  { module: 'src/codegen/go/sql/catalog-checks.ts', names: ['renderGoSchemaCheckArtifacts'] },
  {
    module: 'src/sql-semantics/catalog-checks.ts',
    names: ['catalogCheckGroups', 'lowerDomainCheck', 'lowerTableCheck', 'tableCheckPlanning'],
  },
]

export const entryKey = (module: string, name: string): string => `${module}#${name}`

// Every recorded entry point, as a record lists them.
export const generationEntryKeys: readonly string[] = generationEntries
  .flatMap((entry) => entry.names.map((name) => entryKey(entry.module, name)))
  .sort()

export const generationEntryPoints: EntryPoints = new Map(
  generationEntries.map((entry) => [entry.module, new Set(entry.names)]),
)

export function generationEntry(key: string): { entry: GenerationEntry; name: string } {
  const [module, name] = key.split('#') as [string, string]
  const entry = generationEntries.find((item) => item.module === module)
  if (!entry || !entry.names.includes(name)) throw new Error(`Not a recorded entry point: ${key}`)
  return { entry, name }
}
