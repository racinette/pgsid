import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { pruneDescribedCheckTypescript } from '../../tools/check-transpiler/typescript/prune.js'
import { typescriptEvaluator } from '../../src/codegen/typescript/evaluator.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

// A project receives the part of the evaluator its checks reach, so any part of it may reach a
// project: the whole evaluator compiles under the strictest settings a project uses.
it('compiles the whole TypeScript evaluator under the strictest settings', async () => {
  const evaluator = typescriptEvaluator()
  const files = pruneDescribedCheckTypescript(
    evaluator.map((file) => ({ ...file, header: '' })),
    [
      {
        source: evaluator
          .map((file) => `export * from "./${file.path.replace(/\.ts$/u, '.js')}";`)
          .join('\n'),
        prefix: './',
      },
    ],
  )
  expect(files.map((file) => file.path).sort()).toEqual(evaluator.map((file) => file.path).sort())
  const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-evaluator-'))
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    for (const file of files) {
      await mkdir(dirname(join(root, file.path)), { recursive: true })
      await writeFile(join(root, file.path), file.content)
    }
    expect(strictestDiagnostics(files.map((file) => join(root, file.path)))).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
