import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repository = fileURLToPath(new URL('../../', import.meta.url))

// The runtime package of this checkout, which generated TypeScript imports.
export const typescriptRuntimeDirectory = join(repository, 'packages/runtime')

const installed = (directory: string): string => join(directory, 'node_modules/@pgsid/runtime')

// A directory's dependency on this checkout's runtime package: generated code in or beneath the
// directory finds the package as a project that installed it does.
export async function linkTypescriptRuntime(directory: string): Promise<void> {
  await mkdir(join(directory, 'node_modules/@pgsid'), { recursive: true })
  await rm(installed(directory), { recursive: true, force: true })
  await symlink(typescriptRuntimeDirectory, installed(directory))
}

// A built module of the package, by its path in the package's sources without the extension, as
// a URL a test imports: the same module generated code loads by the package's name.
export const typescriptRuntimeModule = (path: string): string =>
  pathToFileURL(join(typescriptRuntimeDirectory, 'dist', `${path}.js`)).href

const newest = (directory: string): number =>
  readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .reduce(
      (latest, entry) => Math.max(latest, statSync(join(entry.parentPath, entry.name)).mtimeMs),
      0,
    )

// Compiles the package where its sources are newer than what was compiled from them.
export function buildTypescriptRuntime(): void {
  const sources = join(typescriptRuntimeDirectory, 'src')
  const built = join(typescriptRuntimeDirectory, 'dist')
  if (!existsSync(join(sources, 'evaluator')))
    throw new Error(
      'The runtime package has no evaluator; run pnpm check-rust:build-wasm, which writes it',
    )
  if (existsSync(built) && newest(built) >= newest(sources)) return
  execFileSync(
    process.execPath,
    [join(repository, 'node_modules/typescript/bin/tsc'), '-p', typescriptRuntimeDirectory],
    { stdio: 'inherit' },
  )
}

// The package, compiled, as a dependency of every project a suite writes beneath the directory.
export function placeTypescriptRuntime(directory: string): void {
  buildTypescriptRuntime()
  mkdirSync(join(directory, 'node_modules/@pgsid'), { recursive: true })
  rmSync(installed(directory), { recursive: true, force: true })
  symlinkSync(typescriptRuntimeDirectory, installed(directory))
}
