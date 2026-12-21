import ts from 'typescript'
import { checkRustAsset } from '../shared/check-rust-assets.js'
import { factory, qualifiedThrough } from './ast.js'
import { typescriptRuntimeHelpersModule } from './runtime-package.js'

// The helpers generated modules share, which the runtime package declares: the codecs that write
// values for the server and read them back, the readers of parameters, zod's acceptance of a value
// and its CHECK refinements, and an expression's conversions through the evaluator. A generated
// module names each through a namespace import of the package module that declares it, and imports
// only the modules it names.
const namespaceOf = (module: string): string =>
  `_pgsid${module
    .split('-')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join('')}`

// What the generator reads of the helpers, written beside its assets when the package is built.
export interface TypescriptRuntimeHelperFacts {
  // The functions, types and classes the helpers' modules export, each with its module.
  readonly modules: Readonly<Record<string, string>>
  // The encoders that may refuse a value their type allows, as each one's declared result says.
  readonly refusing: readonly string[]
}

export const typescriptRuntimeHelpersAsset = 'typescript-runtime-helpers.json'

let facts:
  | {
      names: ReadonlySet<string>
      modules: ReadonlyMap<string, string>
      refusing: ReadonlySet<string>
    }
  | undefined
const helperFacts = () => {
  if (!facts) {
    const read = JSON.parse(
      checkRustAsset(typescriptRuntimeHelpersAsset).toString('utf8'),
    ) as TypescriptRuntimeHelperFacts
    const modules = new Map(Object.entries(read.modules))
    facts = { names: new Set(modules.keys()), modules, refusing: new Set(read.refusing) }
  }
  return facts
}

// The names the helpers declare.
export const typescriptRuntimeHelperNames = (): ReadonlySet<string> => helperFacts().names

// The namespace a generated module names a helper through.
export const typescriptRuntimeHelperNamespace = (name: string): string => {
  const module = helperFacts().modules.get(name)
  if (module === undefined) throw new Error(`The runtime package declares no helper ${name}`)
  return namespaceOf(module)
}

// Whether a helper of a name may refuse a value its type allows.
export const typescriptRuntimeHelperRefuses = (name: string): boolean =>
  helperFacts().refusing.has(name)

// A module's own statements calling the helpers, each through the namespace of the package module
// that declares it, after the imports of the modules they name.
export const withSharedRuntimeHelpers = (statements: readonly ts.Statement[]): ts.Statement[] => {
  const qualified = qualifiedThrough(
    statements,
    typescriptRuntimeHelperNames(),
    typescriptRuntimeHelperNamespace,
  )
  const modules = [...new Set(helperFacts().modules.values())].sort()
  const named = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) named.add(node.text)
    ts.forEachChild(node, visit)
  }
  qualified.forEach(visit)
  return [
    ...modules
      .filter((module) => named.has(namespaceOf(module)))
      .map((module) =>
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamespaceImport(factory.createIdentifier(namespaceOf(module))),
          ),
          factory.createStringLiteral(typescriptRuntimeHelpersModule(module)),
        ),
      ),
    ...qualified,
  ]
}
