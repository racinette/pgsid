import ts from 'typescript'
import { checkRustAsset } from '../shared/check-rust-assets.js'
import { factory, qualifiedThrough } from './ast.js'
import { typescriptRuntimeHelpersModule } from './runtime-package.js'

// The helpers generated modules share, which the runtime package declares: the codecs that write
// values for the server and read them back, the readers of parameters, zod's acceptance of a value
// and its CHECK refinements, and an expression's conversions through the evaluator. A generated
// module names them through one namespace import of the package's module.
export const typescriptRuntimeHelpersNamespace = '_pgsidRuntime'

// What the generator reads of the helpers, written beside its assets when the package is built.
export interface TypescriptRuntimeHelperFacts {
  // The functions, types and classes the helpers' module exports.
  readonly names: readonly string[]
  // The encoders that may refuse a value their type allows, as each one's declared result says.
  readonly refusing: readonly string[]
}

export const typescriptRuntimeHelpersAsset = 'typescript-runtime-helpers.json'

let facts: { names: ReadonlySet<string>; refusing: ReadonlySet<string> } | undefined
const helperFacts = () => {
  if (!facts) {
    const read = JSON.parse(
      checkRustAsset(typescriptRuntimeHelpersAsset).toString('utf8'),
    ) as TypescriptRuntimeHelperFacts
    facts = { names: new Set(read.names), refusing: new Set(read.refusing) }
  }
  return facts
}

// The names the helpers declare.
export const typescriptRuntimeHelperNames = (): ReadonlySet<string> => helperFacts().names

// Whether a helper of a name may refuse a value its type allows.
export const typescriptRuntimeHelperRefuses = (name: string): boolean =>
  helperFacts().refusing.has(name)

// A module's own statements calling the helpers through the package module's namespace, which an
// import of it brings in.
export const withSharedRuntimeHelpers = (statements: readonly ts.Statement[]): ts.Statement[] => [
  factory.createImportDeclaration(
    undefined,
    factory.createImportClause(
      false,
      undefined,
      factory.createNamespaceImport(factory.createIdentifier(typescriptRuntimeHelpersNamespace)),
    ),
    factory.createStringLiteral(typescriptRuntimeHelpersModule),
  ),
  ...qualifiedThrough(
    statements,
    typescriptRuntimeHelperNames(),
    typescriptRuntimeHelpersNamespace,
  ),
]
