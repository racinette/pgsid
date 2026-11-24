import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const fixture = new URL('../fixtures/rust/', import.meta.url)

// A Rust crate for generated code, with the fixture's dependencies and lockfile, which the local
// cargo registry already holds, so it builds offline. The crates share one target directory, and
// so their dependencies' builds; each is named for its suite, since a binary is named for its
// package and one suite's run would otherwise execute another's built in between.
export async function writeRustCrate(directory: string, name: string): Promise<void> {
  await mkdir(join(directory, 'src'), { recursive: true })
  for (const file of ['Cargo.toml', 'Cargo.lock']) {
    const content = await readFile(new URL(file, fixture), 'utf8')
    const renamed = content.replace('name = "pgsid-rust-deps"', `name = ${JSON.stringify(name)}`)
    if (renamed === content) throw new Error(`The fixture ${file} names no package to rename`)
    await writeFile(join(directory, file), renamed)
  }
}
