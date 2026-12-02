import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import type { CheckRustTranslation } from './runtime-translation.js'

export const typescriptCompilerFlags = [
  '--strict',
  '--skipLibCheck',
  '--target',
  'es2022',
  '--module',
  'esnext',
  '--moduleResolution',
  'bundler',
]

const typescriptRuntimes = new Map<string, Promise<string>>()

// The runtime TypeScript is written to the variant once and type-checked there, emitting its
// declarations: a group then type-checks its checks against the declarations alone, and
// imports the runtime from one path, so the modules load once per process.
export async function checkTypescriptRuntime(translation: CheckRustTranslation): Promise<string> {
  let prepared = typescriptRuntimes.get(translation.variant)
  if (prepared) {
    // Another run may have trimmed the variant since this process prepared it.
    const path = await prepared.catch(() => undefined)
    if (!path || !(await stat(join(path, 'declarations')).catch(() => undefined))) {
      typescriptRuntimes.delete(translation.variant)
      prepared = undefined
    }
  }
  if (!prepared) {
    prepared = prepareTypescriptRuntime(translation)
    typescriptRuntimes.set(translation.variant, prepared)
    prepared.catch(() => typescriptRuntimes.delete(translation.variant))
  }
  return prepared
}

async function prepareTypescriptRuntime(translation: CheckRustTranslation): Promise<string> {
  const target = join(translation.variant, 'typescript')
  try {
    await stat(join(target, 'declarations'))
    return target
  } catch {
    // Not prepared yet.
  }
  const work = await mkdtemp(join(translation.variant, 'typescript-'))
  try {
    const paths: string[] = []
    for (const artifact of checkTypescriptArtifacts({ ...translation.typescript, checks: '' })) {
      const path = join(work, 'source', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
      paths.push(path)
    }
    await promisify(execFile)(process.execPath, [
      'node_modules/typescript/bin/tsc',
      ...typescriptCompilerFlags,
      '--declaration',
      '--emitDeclarationOnly',
      '--rootDir',
      join(work, 'source'),
      '--outDir',
      join(work, 'declarations'),
      ...paths,
    ]).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    try {
      await rename(work, target)
    } catch {
      // Another run prepared the same runtime first.
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return target
}
