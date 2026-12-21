import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeGoModule } from '../support/go-module.js'
import { writeRuntimeDependency } from '../support/rust-crate.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectBuildUpdate } from '../../src/project-build.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

type Inputs = { config: string; migration: string }

const query = `-- name: AddItem :exec
INSERT INTO items (amount, state, size) VALUES (@amount, @state, @size);
-- name: ListItems :many
SELECT amount, state, size, area FROM items;`

const initial: Inputs = {
  config: `
      migrations: [{ tool: sql, paths: [migrations/*.sql] }]
      sql:
        paths: [queries/*.sql]
        typecheck: { plpgsql: false }
        searchPath: [public]
        codegen:
          checks: { defaultCollation: C }
          typescript:
            queries:
              out: { queries: { types: generated/types, runtime: generated/runtime } }
          go:
            queries:
              out: { queries: { outDir: generated/go, importPath: example.com/app/go } }
          rust:
            schema: { outDir: generated/rust/schema, module: crate::db }
            queries:
              out: { queries: generated/rust/queries }
    `,
  migration: `
      CREATE SCHEMA other;
      CREATE TYPE state AS ENUM ('open', 'done');
      CREATE TYPE other.area AS ENUM ('north', 'south');
      CREATE DOMAIN amount AS integer CHECK (VALUE > 0);
      CREATE FUNCTION in_stock(size integer) RETURNS boolean
        LANGUAGE sql IMMUTABLE RETURN size > 10;
      CREATE TABLE items (
        amount amount NOT NULL,
        state state NOT NULL,
        size integer NOT NULL CHECK (in_stock(size)),
        area other.area,
        note text CHECK (note < 'm')
      );`,
}

const changed = (
  inputs: Inputs,
  name: keyof Inputs,
  from: string,
  to: string,
): { before: Inputs; after: Inputs } => {
  expect(inputs[name]).toContain(from)
  return { before: inputs, after: { ...inputs, [name]: inputs[name].replace(from, to) } }
}

// What a build writes and reports, and how the server describes each statement.
const described = ({ state }: ProjectBuildUpdate) => ({
  artifacts: state.artifacts,
  diagnostics: state.diagnostics,
  descriptions: Object.fromEntries(
    Object.entries(state.queryAnalysis.analyses).map(([id, item]) => [id, item.description]),
  ),
})

describe('a project built again after its inputs change', () => {
  it.each([
    ['an enum gains a label', 'migration', "('open', 'done')", "('open', 'done', 'lost')"],
    ['a domain has another CHECK', 'migration', 'VALUE > 0', 'VALUE > 5'],
    ['a routine a CHECK calls has another body', 'migration', 'size > 10', 'size > 20'],
    ['the settings CHECKs run under change', 'config', 'defaultCollation: C', 'byteaOutput: hex'],
    ['the search path changes', 'config', 'searchPath: [public]', 'searchPath: [public, other]'],
  ] as const)(
    'gives what a new process gives when %s',
    async (_, name, from, to) => {
      const { before, after } = changed(initial, name, from, to)
      const root = await mkdtemp(join(tmpdir(), 'pgsid-rebuild-'))
      roots.push(root)
      await writeRuntimeDependency(root)
      await writeGoModule(root, 'example.com/app')
      const write = async ({ config, migration }: Inputs): Promise<void> => {
        await Promise.all([
          writeFile(join(root, 'pgsid.yaml'), config),
          writeFile(join(root, 'migrations/001.sql'), migration),
        ])
      }
      await Promise.all(['migrations', 'queries'].map((item) => mkdir(join(root, item))))
      await writeFile(join(root, 'queries/items.sql'), query)
      await write(before)

      vi.resetModules()
      const { ProjectRuntime } = await import('../../src/project-runtime.js')
      const runtime = new ProjectRuntime({ baseDirectory: root })
      try {
        const first = await runtime.build()
        expect(first.state.diagnostics.filter((item) => item.source !== 'codegen')).toEqual([])
        await write(after)
        const rebuilt = await runtime.build()

        vi.resetModules()
        const { buildProject } = await import('../../src/project-runtime.js')
        const fresh = await buildProject({ baseDirectory: root })
        expect(Object.keys(fresh.state.artifacts).length).toBeGreaterThan(10)
        expect(described(rebuilt)).toEqual(described(fresh))
        // The change reaches the output, so a kept part of it that misses the change would show.
        expect(described(first)).not.toEqual(described(fresh))
      } finally {
        await runtime.close()
      }
    },
    240_000,
  )
})
