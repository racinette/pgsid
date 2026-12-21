import ts from 'typescript'
import {
  describeCheckTypescript,
  printedExport,
  pruneDescribedCheckTypescript,
  type DescribedCheckTypescript,
  type DescribedStatement,
} from '../../../tools/check-transpiler/typescript/prune.js'
import {
  checkEvaluatorRuntime,
  checkEvaluatorTextAssets,
} from '../shared/check-evaluator-assets.js'
import type { CheckRustParts, CheckRustSource } from '../shared/check-rust-source.js'
import {
  checkTypescriptArtifacts,
  checkTypescriptNotices,
  describeCheckRustTypescriptChecks,
  type CheckRustFileParts,
  type CheckRustParses,
} from '../shared/check-rust-transpile.js'
import { withGeneratedHeader } from '../generated-header.js'
import { factory, printNode } from './ast.js'
import {
  typescriptEvaluator,
  typescriptEvaluatorModules,
  withTypescriptEvaluatorModules,
  type TypescriptEvaluatorIndex,
} from './evaluator-modules.js'
import { typescriptEvaluatorModule } from './runtime-package.js'
import { combineCheckRustParts } from './sql/check-rust-parts.js'

const checksPath = 'checks.ts'

export function typescriptEvaluatorAssets(
  source: CheckRustSource,
  translation: CheckRustFileParts,
): Record<string, Buffer> {
  const files = describeCheckTypescript(
    checkTypescriptArtifacts(translation).filter((file) => file.path !== checksPath),
  )
  const notices = checkTypescriptNotices(source)
  for (const file of files)
    if (file.header !== (notices.get(file.path) ?? ''))
      throw new Error(`${file.path} begins with more than its sources' notices`)
  return checkEvaluatorTextAssets(
    'typescript',
    files.map(({ path, statements }) => ({
      path,
      statements: statements.map(({ text: _text, ...statement }) => statement),
    })) satisfies TypescriptEvaluatorIndex,
    files.flatMap((file) => file.statements.map((statement) => statement.text)),
  )
}

const headed = (
  file: Omit<DescribedCheckTypescript, 'header'>,
  notices: ReadonlyMap<string, string>,
): DescribedCheckTypescript => ({
  ...file,
  header: withGeneratedHeader('typescript', notices.get(file.path) ?? '').trimEnd(),
})

/**
 * The whole evaluator as the runtime package holds it: each module under its path, with the
 * notices of its sources.
 */
export function typescriptPackageEvaluator(): { path: string; content: string }[] {
  const notices = checkTypescriptNotices(combineCheckRustParts([]))
  return typescriptEvaluatorModules((path) =>
    withGeneratedHeader('typescript', notices.get(path) ?? '').trimEnd(),
  )
}

const wholeExport = (specifier: string): ts.ExportDeclaration =>
  factory.createExportDeclaration(
    undefined,
    false,
    undefined,
    factory.createStringLiteral(specifier),
  )

// A module that calls a project's evaluations, and the specifier it imports their module by.
export interface TypescriptEvaluationsConsumer {
  readonly source: string
  readonly specifier: string
}

// The checks module's statement, naming the package's module of an evaluator file where the
// translation named the file beside it.
const packaged = (statement: DescribedStatement): DescribedStatement => {
  if (statement.kind === 'import' && statement.namespace)
    return {
      ...statement,
      text: printNode(
        factory.createImportDeclaration(
          undefined,
          factory.createImportClause(
            false,
            undefined,
            factory.createNamespaceImport(factory.createIdentifier(statement.namespace.alias)),
          ),
          factory.createStringLiteral(typescriptEvaluatorModule(statement.namespace.path)),
        ),
      ),
    }
  if (statement.kind === 'export') {
    const target = statement.elements[0]?.target[0]
    if (target === undefined || statement.elements.some((element) => element.target[0] !== target))
      throw new Error('A CHECK re-export names no one evaluator file')
    const moved = { ...statement, specifier: typescriptEvaluatorModule(target) }
    return { ...moved, text: printedExport(moved, moved.elements) }
  }
  return statement
}

/**
 * The module of several groups' evaluations, translated against the package's evaluator, which it
 * imports: every group's checks and expressions, of which it keeps what the modules importing it
 * call, with the evaluator's values and types those modules name through it. A name a consumer
 * takes from the evaluator that the evaluator does not declare fails here.
 */
export function renderTypescriptEvaluations(
  parts: readonly CheckRustParts[],
  // Without consumers the module is whole, for a caller that calls any of it.
  consumers?: readonly TypescriptEvaluationsConsumer[],
  parses?: CheckRustParses,
): string {
  const source = combineCheckRustParts(parts)
  const files = typescriptEvaluator()
  const checks = describeCheckRustTypescriptChecks(
    source,
    checkEvaluatorRuntime(),
    checksPath,
    new Set([checksPath, ...files.map((file) => file.path)]),
    parses,
  )
  const evaluatorModules = files.map(
    (file) => [typescriptEvaluatorModule(file.path), file.path] as const,
  )
  const pruned = pruneDescribedCheckTypescript(
    [
      {
        ...headed(checks, new Map([[checksPath, checks.header]])),
        statements: checks.statements.map(packaged),
      },
      ...files.map((file) => ({ ...file, header: '' })),
    ],
    consumers
      ? consumers.map((consumer) => ({
          source: consumer.source,
          modules: new Map([[consumer.specifier, checksPath], ...evaluatorModules]),
        }))
      : [
          {
            source: printNode(wholeExport(checksPath)),
            modules: new Map([[checksPath, checksPath]]),
          },
        ],
    // The evaluator's own files are the package's, so only the evaluations are written.
    new Set([checksPath]),
  )
  return withTypescriptEvaluatorModules(
    pruned.find((file) => file.path === checksPath)?.content ?? '',
  )
}

export { typescriptEvaluator } from './evaluator-modules.js'
