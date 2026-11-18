import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { checkRustAsset } from '../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../src/codegen/shared/check-rust-source.js'
import {
  checkTypescriptArtifacts,
  translateCheckRustTypescriptRuntime,
} from '../src/codegen/shared/check-rust-transpile.js'

// The whole evaluator runtime as JavaScript, for evaluating expressions inside the generator,
// beside what translating an evaluator module against it needs: the runtime's declarations and
// the facts each translation stage recorded. Translating the runtime takes long enough that it
// is done here, once.
const directory = fileURLToPath(
  new URL('../src/codegen/go/assets/check-evaluation', import.meta.url),
)

const source = JSON.parse(
  checkRustAsset('check-rust-sources.json').toString('utf8'),
) as CheckRustSource
const runtime = translateCheckRustTypescriptRuntime(source)
rmSync(directory, { recursive: true, force: true })
for (const artifact of checkTypescriptArtifacts(runtime.typescript)) {
  if (artifact.path === 'checks.ts') continue
  const path = join(directory, artifact.path.replace(/\.ts$/u, '.js'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    ts.transpileModule(artifact.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText,
  )
}
// An evaluator module is translated against the runtime's declarations; its bodies change
// nothing about the module's own output.
const declarations = runtime.items.map((item) =>
  item.kind === 'function' ? { ...item, body: [] } : item,
)
writeFileSync(
  join(directory, 'runtime.json.gz'),
  gzipSync(
    JSON.stringify({
      items: declarations,
      parserFacts: runtime.parserFacts,
      typescriptFacts: runtime.typescriptFacts,
    }),
  ),
)
