import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renderGoEvaluators, type GoEvaluatorUse } from '../../src/codegen/go/evaluator.js'
import type { ProjectBuildUpdate, ProjectRenderCacheEntry } from '../../src/project-build.js'

const goTarget = 'go'

// A part the Go target's renders leave for its shared files, which is a use of the evaluator.
function goEvaluatorUse(part: unknown): GoEvaluatorUse {
  const use = part as Partial<GoEvaluatorUse> | null
  if (
    typeof use?.location?.directory !== 'string' ||
    typeof use.location.importPath !== 'string' ||
    typeof use.checks?.path !== 'string' ||
    !Array.isArray(use.sources)
  )
    throw new Error(`The Go target left a shared part that is no evaluator use: ${String(part)}`)
  return use as GoEvaluatorUse
}

// What a built project's packages use of the evaluator: what the Go target's renders left for the
// files it shares. Other targets' renders leave parts of their own, so a query or expression
// render counts where the build placed its files as the Go target's.
export const goEvaluatorUses = ({ state }: ProjectBuildUpdate): GoEvaluatorUse[] => {
  const renders: (ProjectRenderCacheEntry | undefined)[] = [
    state.schemaRenderCache[`${goTarget}:support`],
    state.schemaRenderCache[goTarget],
    ...Object.values(state.renderCache).filter((rendered) =>
      rendered.artifacts.some((artifact) => state.artifacts[artifact.path]?.target === goTarget),
    ),
  ]
  return renders.flatMap((rendered) => (rendered?.shared ?? []).map(goEvaluatorUse))
}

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
