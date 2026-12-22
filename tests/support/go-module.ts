import { readFileSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const fixture = new URL('../fixtures/codegen/project/', import.meta.url)

// The runtime module of this checkout, which generated Go imports.
export const goRuntimeDirectory = fileURLToPath(new URL('../../go', import.meta.url))

// The module making the connection generated queries take over what a test sends them through.
const connectionDirectory = fileURLToPath(new URL('./go-connection', import.meta.url))

const replaced = /^replace github\.com\/racinette\/pgsid\/go => .*$/mu

// A go.mod's text with the runtime module replaced by this checkout's, wherever the file lies, and
// the tests' connection module beside it.
export function placeGoRuntime(manifest: string): string {
  if (!replaced.test(manifest)) throw new Error('The go.mod replaces no runtime module to place')
  return manifest.replace(
    replaced,
    `replace github.com/racinette/pgsid/go => ${goRuntimeDirectory}

require example.com/pgsidtest v0.0.0

replace example.com/pgsidtest => ${connectionDirectory}`,
  )
}

// The text of a go.mod for generated code: the fixture project's requirements, with the runtime
// module of this checkout in place of the one it requires.
export function goModuleText(module: string): string {
  return placeGoRuntime(readFileSync(new URL('go.mod', fixture), 'utf8')).replace(
    /^module .*$/mu,
    `module ${module}`,
  )
}

// A Go module for generated code, with the fixture project's requirements and checksums: the
// generated code imports the runtime module, which imports pgx.
export async function writeGoModule(directory: string, module: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'go.mod'), goModuleText(module))
  await copyFile(new URL('go.sum', fixture), join(directory, 'go.sum'))
}

// A copied fixture project's go.mod, rewritten to find the runtime module from where it now lies.
export async function placeGoRuntimeIn(directory: string): Promise<void> {
  const path = join(directory, 'go.mod')
  await writeFile(path, placeGoRuntime(readFileSync(path, 'utf8')))
}
