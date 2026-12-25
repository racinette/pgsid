import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const fixture = new URL('../fixtures/rust/', import.meta.url)

const runtime = fileURLToPath(new URL('../../crates/pgsid', import.meta.url))

// A Rust crate for generated code, with the fixture's dependencies and lockfile, which the local
// cargo registry already holds, so it builds offline. It depends on the runtime crate of this
// checkout by its path. The crates share one target directory, and so their dependencies' builds;
// each is named for its suite, since a binary is named for its package and one suite's run would
// otherwise execute another's built in between.
export async function writeRustCrate(directory: string, name: string): Promise<void> {
  await mkdir(join(directory, 'src'), { recursive: true })
  for (const file of ['Cargo.toml', 'Cargo.lock']) {
    const content = await readFile(new URL(file, fixture), 'utf8')
    const renamed = content.replace('name = "pgsid-rust-deps"', `name = ${JSON.stringify(name)}`)
    if (renamed === content) throw new Error(`The fixture ${file} names no package to rename`)
    const placed = renamed.replace(
      'pgsid = { path = "../../../crates/pgsid" }',
      `pgsid = { path = ${JSON.stringify(runtime)} }`,
    )
    if (file === 'Cargo.toml' && placed === renamed)
      throw new Error('The fixture Cargo.toml names no runtime crate to place')
    await writeFile(join(directory, file), placed)
  }
}

// The least a directory needs for Rust to be generated beneath it: a crate that depends on the
// runtime crate of this checkout. Nothing is compiled from it.
export async function writeRuntimeDependency(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'Cargo.toml'),
    `[package]\nname = "project"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\npgsid = { path = ${JSON.stringify(runtime)} }\n`,
  )
}

// The source of functions that read a value as a server would send it, which evaluates no check of its domain, so
// that a value its constructor refuses is there for a check or the server to refuse.
export const rustDecoded = `
#[allow(dead_code)]
fn unchecked<T: postgres_types::FromSqlOwned>(ty: postgres_types::Type, value: impl postgres_types::ToSql) -> T {
    let mut raw = bytes::BytesMut::new();
    value.to_sql(&ty, &mut raw).unwrap();
    T::from_sql(&ty, &raw).unwrap()
}
#[allow(dead_code)]
fn sent_integer<T: postgres_types::FromSqlOwned>(value: i32) -> T {
    unchecked(postgres_types::Type::INT4, value)
}
#[allow(dead_code)]
fn sent_text<T: postgres_types::FromSqlOwned>(value: &str) -> T {
    unchecked(postgres_types::Type::TEXT, value)
}
`
