import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeRuntimeDependency } from '../support/rust-crate.js'
import { afterEach, expect, it, vi } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'

const { assets, parsed } = vi.hoisted(() => ({
  assets: new Set<string>(),
  parsed: new Set<string>(),
}))
vi.mock('../../src/codegen/shared/check-rust-assets.js', async (original) => {
  const real = await original<typeof import('../../src/codegen/shared/check-rust-assets.js')>()
  return {
    checkRustAsset: (name: string) => {
      assets.add(name)
      return real.checkRustAsset(name)
    },
    checkRustAssetUrl: real.checkRustAssetUrl,
  }
})
vi.mock('../../tools/check-transpiler/typescript/rust-wasm.js', async (original) => {
  const real =
    await original<typeof import('../../tools/check-transpiler/typescript/rust-wasm.js')>()
  return {
    parseRust: (source: string, wasm: Buffer) => {
      for (const module of (JSON.parse(source) as { modules: { name: string }[] }).modules)
        parsed.add(module.name)
      return real.parseRust(source, wasm)
    },
  }
})

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const outputs = {
  typescript: `typescript:
      schema: { outDir: generated/schema }
      queries: { out: { queries: { types: generated/types, runtime: generated/runtime } } }`,
  go: `go:
      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }`,
  rust: `rust:
      schema: { outDir: generated/schema, module: crate::db }`,
}

// The evaluator's files a build reads, each of which is kept for the rest of the process.
async function reads(target: keyof typeof outputs, check: string): Promise<string[]> {
  vi.resetModules()
  assets.clear()
  parsed.clear()
  const root = await mkdtemp(join(tmpdir(), 'pgsid-evaluator-reads-'))
  roots.push(root)
  await mkdir(join(root, 'queries'))
  await writeRuntimeDependency(root)
  await writeFile(join(root, 'schema.sql'), `CREATE TABLE items (id integer ${check});\n`)
  await writeFile(
    join(root, 'queries/items.sql'),
    '-- name: AddItem :exec\nINSERT INTO items (id) VALUES (@id);\n',
  )
  await writeGoModule(root, 'example.com/app')
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  paths: [queries/*.sql]\n  codegen:\n    ${outputs[target]}\n`,
  )
  const { buildProject: build } = await import('../../src/project-runtime.js')
  const built = await (build as typeof buildProject)({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  return [...assets]
    .filter((name) => /^check-evaluation\/(?:go|rust|typescript)/u.test(name))
    .sort()
}

it.each(['typescript', 'go', 'rust'] as const)(
  'reads the evaluator %s needs, only for a project with checks',
  async (target) => {
    expect(await reads(target, '')).toEqual([])
    // A generated project imports the evaluator in TypeScript and in Go, so a build reads what
    // the evaluator declares and none of its text; generated Rust carries hand-written items the
    // text holds.
    expect(await reads(target, 'CHECK (id > 0)')).toEqual([
      `check-evaluation/${target}.json.gz`,
      ...(target === 'rust' ? [`check-evaluation/${target}.txt.gz`] : []),
    ])
    // The evaluator itself is neither parsed nor translated.
    expect([...parsed].filter((name) => name !== 'checks')).toEqual([])
  },
  120_000,
)
