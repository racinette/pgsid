import {
  describeCheckTypescript,
  pruneDescribedCheckTypescript,
  type CheckTypescriptConsumer,
  type DescribedCheckTypescript,
  type DescribedStatement,
} from '../../../tools/check-transpiler/typescript/prune.js'
import {
  checkEvaluatorRuntime,
  checkEvaluatorTextAssets,
  readCheckEvaluatorTexts,
} from '../shared/check-evaluator-assets.js'
import type { CheckRustParts, CheckRustSource } from '../shared/check-rust-source.js'
import {
  checkTypescriptArtifacts,
  checkTypescriptNotices,
  translateCheckRustTypescriptChecks,
  type CheckRustFileParts,
  type CheckRustParses,
} from '../shared/check-rust-transpile.js'
import { withGeneratedHeader } from '../generated-header.js'
import { combineCheckRustParts } from './sql/check-rust-parts.js'

// The evaluator's TypeScript files as pruning reads them, described when the package is built. A
// file's notices are those of the sources a project's checks select, so they are added then.
type Untexted<T> = T extends unknown ? Omit<T, 'text'> : never
type EvaluatorIndex = { path: string; statements: Untexted<DescribedStatement>[] }[]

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
    })) satisfies EvaluatorIndex,
    files.flatMap((file) => file.statements.map((statement) => statement.text)),
  )
}

let evaluator: readonly Omit<DescribedCheckTypescript, 'header'>[] | undefined
export function typescriptEvaluator(): readonly Omit<DescribedCheckTypescript, 'header'>[] {
  if (!evaluator) {
    const { index, text } = readCheckEvaluatorTexts<EvaluatorIndex>('typescript')
    let position = 0
    evaluator = index.map((file) => ({
      path: file.path,
      statements: file.statements.map((statement): DescribedStatement => {
        const own = position++
        return {
          ...statement,
          get text() {
            return text(own)
          },
        }
      }),
    }))
  }
  return evaluator
}

/**
 * The evaluator files of several groups' checks: one module with every group's checks, and what it
 * and the modules importing the files use of the evaluator.
 */
export function renderTypescriptEvaluator(
  parts: readonly CheckRustParts[],
  consumers: readonly CheckTypescriptConsumer[],
  parses?: CheckRustParses,
): { path: string; content: string }[] {
  const source = combineCheckRustParts(parts)
  const checks = translateCheckRustTypescriptChecks(
    source,
    checkEvaluatorRuntime(),
    undefined,
    undefined,
    parses,
  )
  const files = typescriptEvaluator()
  const notices = checkTypescriptNotices(source)
  return pruneDescribedCheckTypescript(
    [
      ...describeCheckTypescript(
        [{ path: checksPath, content: checks }],
        new Set([checksPath, ...files.map((file) => file.path)]),
      ),
      ...files.map((file) => ({ ...file, header: notices.get(file.path) ?? '' })),
    ].map((file) => ({
      ...file,
      header: withGeneratedHeader('typescript', file.header).trimEnd(),
    })),
    consumers,
  )
}
