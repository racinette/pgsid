import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renderGoEvaluators, type GoEvaluatorUse } from '../../src/codegen/go/evaluator.js'
import type { ProjectBuildUpdate } from '../../src/project-build.js'

// What a built project's packages use of the evaluator.
export const goEvaluatorUses = ({ state }: ProjectBuildUpdate): GoEvaluatorUse[] =>
  [
    state.schemaRenderCache['go:support'],
    state.schemaRenderCache['go'],
    ...Object.values(state.renderCache),
  ].flatMap((rendered) => (rendered?.shared ?? []) as GoEvaluatorUse[])

// Rewrites a built project's evaluator to hold what a Go test file beside its checks calls too: a
// project's own evaluator holds only what the generated code reaches.
export async function writeGoEvaluatorFor(
  built: ProjectBuildUpdate,
  testFile: string,
): Promise<void> {
  const source = await readFile(testFile, 'utf8')
  for (const file of renderGoEvaluators(
    goEvaluatorUses(built).map((use) => ({ ...use, sources: [...use.sources, source] })),
  )) {
    await mkdir(dirname(file.path), { recursive: true })
    await writeFile(file.path, file.content)
  }
}
