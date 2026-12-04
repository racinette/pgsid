import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { goEvaluatorAssets } from '../src/codegen/go/evaluator.js'
import { rustEvaluatorAssets } from '../src/codegen/rust/evaluator.js'
import { checkEvaluatorRuntimeAsset } from '../src/codegen/shared/check-evaluator-assets.js'
import { checkRustAsset } from '../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../src/codegen/shared/check-rust-source.js'
import {
  checkTypescriptArtifacts,
  translateCheckRustEvaluator,
} from '../src/codegen/shared/check-rust-transpile.js'
import { typescriptEvaluatorAssets } from '../src/codegen/typescript/evaluator.js'

// The whole evaluator translated, which takes long enough that it is done here, once: as
// JavaScript, for evaluating expressions inside the generator; as the Go and TypeScript
// declarations generated code is given the ones it reaches of; and what translating checks against
// any of them needs, the runtime's declarations and the facts each translation stage recorded.
export const checkEvaluationDirectory = fileURLToPath(
  new URL('../src/codegen/go/assets/check-evaluation', import.meta.url),
)

// Each file's contents by its path in that directory.
export function buildCheckEvaluation(): Record<string, string | Buffer> {
  const source = JSON.parse(
    checkRustAsset('check-rust-sources.json').toString('utf8'),
  ) as CheckRustSource
  const { typescript, go } = translateCheckRustEvaluator(source)
  return {
    ...Object.fromEntries(
      checkTypescriptArtifacts(typescript.typescript)
        .filter((artifact) => artifact.path !== 'checks.ts')
        .map((artifact) => [
          artifact.path.replace(/\.ts$/u, '.js'),
          ts.transpileModule(artifact.content, {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
          }).outputText,
        ]),
    ),
    ...checkEvaluatorRuntimeAsset(typescript),
    ...typescriptEvaluatorAssets(source, typescript.typescript),
    ...goEvaluatorAssets(go),
    ...rustEvaluatorAssets(source),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = buildCheckEvaluation()
  rmSync(checkEvaluationDirectory, { recursive: true, force: true })
  for (const [name, content] of Object.entries(files)) {
    const path = join(checkEvaluationDirectory, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
}
