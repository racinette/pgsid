import { execFile, spawnSync } from 'node:child_process'
import { access, mkdtemp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import {
  buildProject,
  ProjectRuntime,
  ProjectSchemaError,
  watchProject,
} from '../../src/project-runtime.js'
import { ConfigError } from '../../src/config/loader.js'
import { locateProjectDiagnostic } from '../../src/diagnostic-location.js'
import type { ProjectBuildState, ProjectDiagnostic } from '../../src/project-build.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

const roots: string[] = []
const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

// The sources an error holds back, without the outputs shared by all of them.
const heldOf = (held: readonly { sourcePath: string }[]): string[] =>
  [...new Set(held.map((item) => item.sourcePath))].filter((path) => path.endsWith('.sql')).sort()
const locate = (diagnostic: ProjectDiagnostic, state: ProjectBuildState): string =>
  locateProjectDiagnostic(diagnostic, state).path ?? ''

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const project = async (options: { jsonSchema?: boolean; schemaCodegen?: boolean } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-'))
  roots.push(root)
  await Promise.all([
    mkdir(join(root, 'migrations'), { recursive: true }),
    mkdir(join(root, 'queries'), { recursive: true }),
    mkdir(join(root, 'schemas'), { recursive: true }),
  ])
  await writeFile(
    join(root, 'pgsid.yaml'),
    `
      schema: migrations/*.sql
      ${
        options.jsonSchema
          ? `types:
        jsonSchemas:
          Payload: { file: schemas/payload.json }`
          : ''
      }
      sql:
        paths: [queries/*.sql]
        typecheck: { plpgsql: false }
        codegen:
          typescript:
            ${
              options.jsonSchema
                ? `mappings:
              column:
                public.events.payload: { jsonSchema: Payload }`
                : ''
            }
            ${options.schemaCodegen ? 'schema: { outDir: generated/schema }' : ''}
            queries:
              out:
                queries:
                  types: generated/types
                  runtime: generated/runtime
    `,
  )
  return root
}

describe('ProjectRuntime', () => {
  it('writes and caches configured schema artifacts', async () => {
    const root = await project({ schemaCodegen: true })
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        `CREATE TYPE event_state AS ENUM ('ready', 'done');
         CREATE DOMAIN event_id AS bigint;
         CREATE TABLE events (
           id event_id PRIMARY KEY,
           state event_state NOT NULL DEFAULT 'ready',
           note text
         );`,
      ),
      writeFile(join(root, 'queries/empty.sql'), '-- name: Ping :one\nSELECT 1 AS value;'),
    ])
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      const first = await runtime.build()
      const second = await runtime.build()

      expect(first.state.diagnostics).toEqual([])
      await expect(
        readFile(join(root, 'generated/schema/helpers.d.ts'), 'utf8'),
      ).resolves.toContain('export type InferSelect')
      await expect(
        readFile(join(root, 'generated/schema/public/tables.d.ts'), 'utf8'),
      ).resolves.toContain('export type Events = TableTypes<')
      await expect(
        readFile(join(root, 'generated/schema/public/enums.d.ts'), 'utf8'),
      ).resolves.toContain('export type EventState = "ready" | "done";')
      expect(second.events).toEqual([])
      expect(second.stats.renderCacheHits).toBe(3)

      const configPath = join(root, 'pgsid.yaml')
      await writeFile(
        configPath,
        (await readFile(configPath, 'utf8')).replace(
          '            schema: { outDir: generated/schema }\n',
          '',
        ),
      )
      const disabled = await runtime.build()
      expect(disabled.events.some((event) => event.kind === 'artifact-removed')).toBe(true)
      // The schema directory is no output directory any more, so nothing in it is removed.
      expect(disabled.outputs).toEqual({ removed: [] })
      await expect(access(join(root, 'generated/schema/helpers.d.ts'))).resolves.toBeUndefined()
    } finally {
      await runtime.close()
    }
  })

  it('builds a configured project and reuses every query cache', async () => {
    const root = await project({ jsonSchema: true })
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);',
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: GetEvent :one\nSELECT id, payload FROM events WHERE id = @id;',
      ),
      writeFile(
        join(root, 'schemas/payload.json'),
        JSON.stringify({ type: 'object', properties: { actor: { type: 'integer' } } }),
      ),
    ])
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      const first = await runtime.build()
      const second = await runtime.build()
      const typesPath = join(root, 'generated/types/events/GetEvent.d.ts')
      const schemaPath = join(root, 'generated/types/jsonschemas/Payload.d.ts')

      expect(first.state.diagnostics).toEqual([])
      expect(await readFile(typesPath, 'utf8')).toContain(
        'import("../jsonschemas/index.js").Payload',
      )
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: number;')
      expect(second.events).toEqual([])
      expect(second.stats).toMatchObject({
        parseCacheHits: 1,
        analysisCacheHits: 1,
        renderCacheHits: 2,
      })

      await writeFile(
        join(root, 'schemas/payload.json'),
        JSON.stringify({ type: 'object', properties: { actor: { type: 'string' } } }),
      )
      const schemaChanged = await runtime.build()
      expect(schemaChanged.stats).toMatchObject({ analysisCacheHits: 1, renderCacheMisses: 2 })
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: string;')

      await writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (')
      await expect(runtime.build()).rejects.toBeInstanceOf(ProjectSchemaError)
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: string')
    } finally {
      await runtime.close()
    }
  })

  it('reads the config from its overlay, as it reads the other inputs', async () => {
    const root = await project()
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id bigint PRIMARY KEY);'),
      writeFile(join(root, 'queries/events.sql'), '-- name: GetEvent :one\nSELECT id FROM events;'),
    ])
    const onDisk = await readFile(join(root, 'pgsid.yaml'), 'utf8')
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      runtime.setFileOverlay(
        'pgsid.yaml',
        onDisk.replace('types: generated/types', 'types: edited'),
      )
      const edited = await runtime.build()
      expect(edited.state.diagnostics).toEqual([])
      expect(Object.keys(edited.state.artifacts).map((path) => relative(root, path))).toContain(
        'edited/events/GetEvent.d.ts',
      )
      expect(await readFile(join(root, 'pgsid.yaml'), 'utf8')).toBe(onDisk)

      runtime.setFileOverlay('pgsid.yaml', undefined)
      const saved = await runtime.build()
      expect(Object.keys(saved.state.artifacts).map((path) => relative(root, path))).toContain(
        'generated/types/events/GetEvent.d.ts',
      )
    } finally {
      await runtime.close()
    }
  })

  it('reads a JSON Schema file from its overlay, as it reads the other inputs', async () => {
    const root = await project({ jsonSchema: true })
    const payload = (type: string) =>
      JSON.stringify({ type: 'object', properties: { actor: { type } } })
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);',
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: GetEvent :one\nSELECT id, payload FROM events;',
      ),
      writeFile(join(root, 'schemas/payload.json'), payload('integer')),
    ])
    const schemaPath = join(root, 'generated/types/jsonschemas/Payload.d.ts')
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      expect(runtime.reads('schemas/payload.json')).toBe(false)
      expect((await runtime.build()).state.diagnostics).toEqual([])
      expect(runtime.reads('schemas/payload.json')).toBe(true)
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: number;')

      runtime.setFileOverlay('schemas/payload.json', payload('string'))
      expect((await runtime.build()).state.diagnostics).toEqual([])
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: string;')
      expect(await readFile(join(root, 'schemas/payload.json'), 'utf8')).toBe(payload('integer'))

      runtime.setFileOverlay('schemas/payload.json', undefined)
      await runtime.build()
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: number;')
    } finally {
      await runtime.close()
    }
  })

  it('applies materialized-view nullability defaults and exact overrides', async () => {
    const root = await project()
    const configPath = join(root, 'pgsid.yaml')
    await Promise.all([
      writeFile(
        configPath,
        (await readFile(configPath, 'utf8')).replace(
          '        typecheck: { plpgsql: false }\n',
          `        typecheck: { plpgsql: false }
        analysis:
          nullability:
            materializedViews:
              default: conservative
              overrides:
                public.stale_two: definition
`,
        ),
      ),
      writeFile(
        join(root, 'migrations/001.sql'),
        `CREATE TABLE source_rows (payload jsonb);
         INSERT INTO source_rows VALUES (NULL);
         CREATE MATERIALIZED VIEW stale_one AS SELECT payload FROM source_rows;
         CREATE MATERIALIZED VIEW stale_two AS SELECT payload FROM source_rows;
         DELETE FROM source_rows;
         ALTER TABLE source_rows ALTER COLUMN payload SET NOT NULL;`,
      ),
      writeFile(
        join(root, 'queries/materialized.sql'),
        `-- name: ReadSnapshots :many
         SELECT a.payload AS stale_payload, b.payload AS current_payload
         FROM stale_one a, stale_two b;`,
      ),
    ])
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      const first = await runtime.build()
      const queryId = 'queries/materialized.sql#ReadSnapshots'
      expect(
        first.state.queryAnalysis.analyses[queryId]?.contract.outputs.map(
          (output) => output.notNull,
        ),
      ).toEqual([false, true])

      await writeFile(
        configPath,
        (await readFile(configPath, 'utf8')).replace(
          '              default: conservative',
          '              default: definition',
        ),
      )
      const changed = await runtime.build()
      expect(changed.stats.analysisCacheMisses).toBe(1)
      expect(
        changed.state.queryAnalysis.analyses[queryId]?.contract.outputs.map(
          (output) => output.notNull,
        ),
      ).toEqual([true, true])
    } finally {
      await runtime.close()
    }
  })

  it('rejects a materialized-view override that names another relation kind', async () => {
    const root = await project()
    const configPath = join(root, 'pgsid.yaml')
    await Promise.all([
      writeFile(
        configPath,
        (await readFile(configPath, 'utf8')).replace(
          '        typecheck: { plpgsql: false }\n',
          `        typecheck: { plpgsql: false }
        analysis:
          nullability:
            materializedViews:
              overrides:
                public.events: conservative
`,
        ),
      ),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id bigint PRIMARY KEY);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ReadEvents :many\nSELECT id FROM events;',
      ),
    ])

    await expect(buildProject({ baseDirectory: root })).rejects.toThrow(
      'Materialized-view nullability override "public.events" names a table',
    )
  })

  it('rejects column mappings and schema names that name nothing the migrations create', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-'))
    roots.push(root)
    await mkdir(join(root, 'migrations'))
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id bigint PRIMARY KEY, tags text[]);\n' +
          'CREATE VIEW event_tags AS SELECT tags FROM events;\n' +
          'CREATE SCHEMA billing;',
      ),
      writeFile(
        join(root, 'pgsid.yaml'),
        `schema: migrations/*.sql
sql:
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      mappings:
        column:
          public.events.tags: { dimensions: 1 }
          public.event_tags.tags: { dimensions: 1 }
          pg_catalog.pg_class.relacl: { dimensions: 1 }
          public.events.tag: { dimensions: 1 }
    go:
      mappings:
        column:
          public.event.tags: { dimensions: 1 }
      schema:
        outDir: generated/go
        importPath: example.com/app/generated/go
        names: { billing: bills, accounting: accounts }
    rust:
      mappings:
        column:
          public.events.tags: { dimensions: 1 }
      schema:
        outDir: generated/rust
        names: { public: public_schema, billng: bills }
`,
      ),
    ])
    const failure = buildProject({ baseDirectory: root })
    await expect(failure).rejects.toThrow(
      [
        `Invalid config in ${join(root, 'pgsid.yaml')}:`,
        '  at sql.codegen.typescript.mappings.column.public.events.tag: names no column of a table, view or materialized view',
        '  at sql.codegen.go.mappings.column.public.event.tags: names no column of a table, view or materialized view',
        '  at sql.codegen.go.schema.names.accounting: names no schema',
        '  at sql.codegen.rust.schema.names.billng: names no schema',
      ].join('\n'),
    )
    await expect(failure).rejects.toBeInstanceOf(ConfigError)
  })

  it('applies numbered migrations by number, without their rollbacks', async () => {
    const root = await project()
    await Promise.all([
      writeFile(
        join(root, 'migrations/2_events.sql'),
        '-- +goose Up\nCREATE TABLE events (id bigint);\n-- +goose Down\nDROP TABLE events;\n',
      ),
      writeFile(
        join(root, 'migrations/10_note.sql'),
        '-- migrate:up\nALTER TABLE events ADD note text;\n-- migrate:down\nALTER TABLE events DROP note;\n',
      ),
      writeFile(join(root, 'migrations/10_note.down.sql'), 'DROP TABLE events;'),
      writeFile(join(root, 'queries/events.sql'), '-- name: Notes :many\nSELECT note FROM events;'),
    ])

    const update = await buildProject({ baseDirectory: root })

    expect(update.state.diagnostics).toEqual([])
    await expect(
      readFile(join(root, 'generated/types/events/Notes.d.ts'), 'utf8'),
    ).resolves.toContain('"note": string | null;')
  })

  it('reports deferred schema diagnostics with their migration path', async () => {
    const root = await project()
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        `CREATE FUNCTION broken() RETURNS integer
       LANGUAGE sql AS 'SELECT missing FROM absent';`,
      ),
      writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;'),
    ])

    const update = await buildProject({ baseDirectory: root })

    expect(update.state.diagnostics).toHaveLength(1)
    expect(update.state.diagnostics[0]).toMatchObject({
      source: 'schema',
      path: 'migrations/001.sql',
      diagnostic: { severity: 'error' },
    })
  })

  it('reports a statement the server refuses and fails on a server error after describing one', async () => {
    const root = await project()
    const queryPath = join(root, 'queries/events.sql')
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer PRIMARY KEY);'),
      writeFile(queryPath, '-- name: ListEvents :many\nSELECT nope FROM events;'),
    ])

    const refused = await buildProject({ baseDirectory: root })
    expect(refused.state.diagnostics).toEqual([
      {
        source: 'analysis',
        queryId: 'queries/events.sql#ListEvents',
        diagnostic: {
          code: 'describe-error',
          severity: 'error',
          message: 'column "nope" does not exist',
          position: { start: 7, end: 11 },
        },
      },
    ])

    // Once a statement is described, every query the project sends meets a server error.
    await writeFile(queryPath, '-- name: ListEvents :many\nSELECT id FROM events;')
    const { describeQuery, query } = PGlite.prototype
    let described = false
    vi.spyOn(PGlite.prototype, 'describeQuery').mockImplementation(async function (
      this: PGlite,
      ...args: Parameters<PGlite['describeQuery']>
    ) {
      const result = await describeQuery.apply(this, args)
      described = true
      return result
    })
    vi.spyOn(PGlite.prototype, 'query').mockImplementation(function (
      this: PGlite,
      ...args: Parameters<PGlite['query']>
    ) {
      return described ? query.call(this, 'SELECT 1 / 0') : query.apply(this, args)
    } as PGlite['query'])
    try {
      await expect(buildProject({ baseDirectory: root })).rejects.toThrow('division by zero')
    } finally {
      vi.restoreAllMocks()
    }
    expect(described).toBe(true)
  })

  it('resolves project paths from an explicit config and enables PL/pgSQL checks by default', async () => {
    const root = await project()
    const configPath = join(root, 'pgsid.yaml')
    await Promise.all([
      writeFile(
        configPath,
        (await readFile(configPath, 'utf8')).replace('        typecheck: { plpgsql: false }\n', ''),
      ),
      writeFile(
        join(root, 'migrations/001.sql'),
        `CREATE TABLE events (id integer PRIMARY KEY);
         CREATE FUNCTION event_id(value integer) RETURNS integer
         LANGUAGE plpgsql AS $$ BEGIN RETURN value; END $$;`,
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT event_id(id) AS id FROM events;',
      ),
    ])

    const update = await buildProject({ configPath })

    expect(update.state.diagnostics).toEqual([])
    await expect(
      readFile(join(root, 'generated/types/events/ListEvents.d.ts'), 'utf8'),
    ).resolves.toContain('"id": number')
  })

  it('skips PL/pgSQL validation when it is disabled', async () => {
    const root = await project()
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        `CREATE FUNCTION broken() RETURNS integer
         LANGUAGE plpgsql AS $$ BEGIN RETURN missing FROM absent; END $$;`,
      ),
      writeFile(join(root, 'queries/empty.sql'), '-- name: Empty :one\nSELECT 1 AS value;'),
    ])

    const update = await buildProject({ baseDirectory: root })

    expect(update.state.diagnostics).toEqual([])
  })

  it('watches migrations, preserves the live generation on failure, and recovers', async () => {
    const root = await project()
    const migrationPath = join(root, 'migrations/001.sql')
    const typesPath = join(root, 'generated/types/events/ListEvents.d.ts')
    await Promise.all([
      writeFile(migrationPath, 'CREATE TABLE events (id integer PRIMARY KEY);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT id FROM events;',
      ),
    ])
    const errors: unknown[] = []
    const runtime = await watchProject({
      baseDirectory: root,
      debounceMs: 10,
      onError: (error) => errors.push(error),
    })
    try {
      await expect(readFile(typesPath, 'utf8')).resolves.toContain('"id": number')

      await writeFile(migrationPath, 'CREATE TABLE events (')
      await vi.waitFor(
        () => {
          expect(errors.at(-1)).toBeInstanceOf(ProjectSchemaError)
        },
        { timeout: 5_000, interval: 20 },
      )
      await expect(readFile(typesPath, 'utf8')).resolves.toContain('"id": number')

      await writeFile(migrationPath, 'CREATE TABLE events (id boolean PRIMARY KEY);')
      await vi.waitFor(
        async () => {
          await expect(readFile(typesPath, 'utf8')).resolves.toContain('"id": boolean')
        },
        { timeout: 5_000, interval: 20 },
      )
      expect(runtime.state.diagnostics).toEqual([])
      await expect(access(typesPath)).resolves.toBeUndefined()
    } finally {
      await runtime.close()
    }
  })

  it('rebuilds on a change to what the build reads and on nothing else', async () => {
    const root = await project({ jsonSchema: true })
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id integer, payload jsonb);',
      ),
      writeFile(join(root, 'queries/a.sql'), '-- name: ListA :many\nSELECT id FROM events;'),
      writeFile(join(root, 'schemas/payload.json'), '{ "type": "object" }'),
    ])
    const updates: string[][] = []
    const errors: unknown[] = []
    const runtime = await watchProject({
      baseDirectory: root,
      debounceMs: 10,
      onUpdate: (update) => updates.push(Object.keys(update.state.queryBatch.files).sort()),
      onError: (error) => errors.push(error),
    })
    // Each step waits for the rebuild it causes, so that a rebuild the unrelated writes before it
    // caused would show as one more.
    const expectRebuild = async (count: number, files?: string[]) => {
      await vi.waitFor(() => expect(updates.length).toBe(count), { timeout: 10_000, interval: 20 })
      await runtime.drain()
      expect(errors).toEqual([])
      if (files) expect(updates.at(-1)).toEqual(files)
    }
    const unrelated = async () => {
      await mkdir(join(root, 'target/debug'), { recursive: true })
      await Promise.all([
        writeFile(join(root, 'target/debug/a.o'), 'a'),
        writeFile(join(root, 'target/debug/b.o'), 'b'),
        writeFile(join(root, 'NOTES.md'), `# notes ${updates.length}\n`),
        writeFile(join(root, 'queries/notes.txt'), 'not a query file'),
        writeFile(join(root, 'generated/types/stray.ts'), 'export {}\n'),
      ])
      await new Promise((done) => setTimeout(done, 300))
      await runtime.drain()
    }
    try {
      await expectRebuild(1, ['queries/a.sql'])

      await unrelated()
      expect(updates).toHaveLength(1)
      await writeFile(join(root, 'queries/b.sql'), '-- name: ListB :many\nSELECT id FROM events;')
      await expectRebuild(2, ['queries/a.sql', 'queries/b.sql'])

      await unrelated()
      await writeFile(join(root, 'queries/b.sql'), '-- name: ListB :one\nSELECT id FROM events;')
      await expectRebuild(3)

      await unrelated()
      await rm(join(root, 'queries/b.sql'))
      await expectRebuild(4, ['queries/a.sql'])

      await unrelated()
      await writeFile(join(root, 'schemas/payload.json'), '{ "type": "array" }')
      await expectRebuild(5)

      await unrelated()
      await writeFile(
        join(root, 'pgsid.yaml'),
        (await readFile(join(root, 'pgsid.yaml'), 'utf8')).replace(
          'queries/*.sql',
          'queries/a.sql',
        ),
      )
      await expectRebuild(6, ['queries/a.sql'])

      // The globs the changed config names no longer take a new file in.
      await writeFile(join(root, 'queries/c.sql'), '-- name: ListC :many\nSELECT id FROM events;')
      await unrelated()
      expect(updates).toHaveLength(6)
    } finally {
      await runtime.close()
    }
  })

  it('watches the directories the globs can match in, outside the project directory too', async () => {
    const outer = await mkdtemp(join(tmpdir(), 'pgsid-runtime-globs-'))
    roots.push(outer)
    const root = join(outer, 'project')
    const config = (paths: string) => `schema: migrations/*.sql
sql:
  paths: [${paths}]
  typecheck: { plpgsql: false }
`
    await Promise.all(
      ['migrations', 'queries/nested/deeper', '../shared'].map((directory) =>
        mkdir(join(root, directory), { recursive: true }),
      ),
    )
    // A compiler's output: many directories no glob can match in.
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        mkdir(join(root, `target/debug/build/crate-${index}/out`), { recursive: true }),
      ),
    )
    await Promise.all([
      writeFile(join(root, 'pgsid.yaml'), config('queries/*.sql, ../shared/*.sql')),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(join(root, 'queries/a.sql'), '-- name: ListA :many\nSELECT id FROM events;'),
      writeFile(join(outer, 'shared/s.sql'), '-- name: ListS :many\nSELECT id FROM events;'),
    ])
    const updates: string[][] = []
    const runtime = new ProjectRuntime({ baseDirectory: root, write: false })
    try {
      const watcher = await runtime.watch({
        debounceMs: 10,
        onUpdate: (update) => updates.push(Object.keys(update.state.queryBatch.files).sort()),
      })
      // The directories chokidar watches, and those it lists without reading them.
      const watched = () =>
        Object.entries(watcher.watchedPaths())
          .filter(([directory]) => directory.startsWith(outer))
          .map(([directory, entries]) => [relative(outer, directory), entries] as const)
      expect(watched()).toEqual([
        ['', ['project', 'shared']],
        ['project', ['migrations', 'pgsid.yaml', 'queries']],
        ['project/migrations', ['001.sql']],
        ['project/queries', ['a.sql', 'nested']],
        // `queries/*.sql` matches no deeper, so chokidar lists `nested` and does not read it.
        ['project/queries/nested', []],
        ['shared', ['s.sql']],
      ])

      await writeFile(join(outer, 'shared/t.sql'), '-- name: ListT :many\nSELECT id FROM events;')
      await vi.waitFor(() => expect(updates.at(-1)).toContain('../shared/t.sql'), {
        timeout: 10_000,
        interval: 20,
      })

      // A config that names other globs watches other directories.
      await writeFile(join(root, 'pgsid.yaml'), config('queries/**/*.sql'))
      await vi.waitFor(() => expect(updates.at(-1)).toEqual(['queries/a.sql']), {
        timeout: 10_000,
        interval: 20,
      })
      await runtime.drain()
      expect(watched().map(([directory]) => directory)).toEqual([
        '',
        'project',
        'project/migrations',
        'project/queries',
        'project/queries/nested',
        'project/queries/nested/deeper',
      ])
    } finally {
      await runtime.close()
    }
  })

  it('rebuilds when a go.mod appears above a Go output, outside the project directory', async () => {
    const outer = await mkdtemp(join(tmpdir(), 'pgsid-runtime-module-'))
    roots.push(outer)
    const root = join(outer, 'project')
    await mkdir(join(root, 'migrations'), { recursive: true })
    await mkdir(join(root, 'queries'), { recursive: true })
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        `schema: migrations/*.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      queries:
        out:
          queries: generated
`,
      ),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(join(root, 'queries/a.sql'), '-- name: ListA :many\nSELECT id FROM events;'),
    ])
    const runtime = await watchProject({ baseDirectory: root, debounceMs: 10 })
    try {
      await runtime.drain()
      expect(runtime.state.diagnostics.map((item) => item.diagnostic.message).join('\n')).toContain(
        'No go.mod encloses this Go output',
      )
      await writeFile(join(outer, 'go.mod'), 'module example.com/outer\n\ngo 1.22\n')
      await vi.waitFor(() => expect(runtime.state.diagnostics).toEqual([]), {
        timeout: 10_000,
        interval: 20,
      })
    } finally {
      await runtime.close()
    }
  })

  it('removes the files with its header it no longer generates for a renamed query file', async () => {
    const root = await project()
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT id FROM events;',
      ),
    ])
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    const old = join(root, 'generated/types/events/ListEvents.d.ts')
    const own = join(root, 'generated/types/events/Notes.ts')
    const stray = join(root, 'generated/runtime/stray/Old.ts')
    const header = '// Code generated by pgsid. DO NOT EDIT.\n'
    await expect(readFile(old, 'utf8')).resolves.toMatch(new RegExp(`^${header}`, 'u'))
    await expect(
      readFile(join(root, 'generated/runtime/events/ListEvents.ts'), 'utf8'),
    ).resolves.toMatch(new RegExp(`^${header}`, 'u'))

    // A file written by hand beside the generated ones, and one with the header no build wrote.
    await writeFile(own, 'export const mine = 1\n')
    await mkdir(dirname(stray))
    await writeFile(stray, `${header}export {}\n`)
    await rename(join(root, 'queries/events.sql'), join(root, 'queries/renamed.sql'))
    const update = await buildProject({ baseDirectory: root })

    expect(update.state.diagnostics).toEqual([])
    expect(update.outputs).toEqual({
      removed: [
        'generated/runtime/events/ListEvents.ts',
        'generated/runtime/stray/Old.ts',
        'generated/types/events/ListEvents.d.ts',
      ],
    })
    await expect(access(old)).rejects.toThrow()
    await expect(access(join(root, 'generated/runtime/events'))).rejects.toThrow()
    await expect(access(dirname(stray))).rejects.toThrow()
    await expect(readFile(own, 'utf8')).resolves.toBe('export const mine = 1\n')
    await expect(
      readFile(join(root, 'generated/types/renamed/ListEvents.d.ts'), 'utf8'),
    ).resolves.toContain('"id": number | null')
    await expect(access(join(root, '.pgsid'))).rejects.toThrow()
  })

  it('writes default JSON Schema types inside the schema output', async () => {
    const root = await project({ jsonSchema: true, schemaCodegen: true })
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);',
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: GetEvent :one\nSELECT id, payload FROM events WHERE id = @id;',
      ),
      writeFile(join(root, 'schemas/payload.json'), JSON.stringify({ type: 'object' })),
    ])
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    const generated = Object.keys(update.state.artifacts).map((path) => relative(root, path))
    expect(
      generated.filter((path) => path.startsWith('generated/schema/jsonschemas/')).sort(),
    ).toEqual([
      'generated/schema/jsonschemas/Payload.d.ts',
      'generated/schema/jsonschemas/index.d.ts',
    ])
    expect(generated.every((path) => path.startsWith('generated/'))).toBe(true)
    await expect(
      readFile(join(root, 'generated/schema/jsonschemas/index.d.ts'), 'utf8'),
    ).resolves.toContain('Payload')
  })

  it('keeps the last output of a query file with an error, built anew or watched', async () => {
    const root = await project()
    const typesPath = join(root, 'generated/types/events/ListEvents.d.ts')
    const queryPath = join(root, 'queries/events.sql')
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(queryPath, '-- name: ListEvents :many\nSELECT id FROM events;'),
    ])
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    const generated = await readFile(typesPath, 'utf8')
    const held = [{ target: 'typescript', sourcePath: 'queries/events.sql' }]
    // A file with the header no build generates, which goes only with a build without errors.
    const stale = join(root, 'generated/types/old/Old.d.ts')
    await mkdir(dirname(stale))
    await writeFile(stale, '// Code generated by pgsid. DO NOT EDIT.\nexport {}\n')

    await writeFile(queryPath, '-- name: ListEvents :many\nSELECT missing FROM events;')
    const broken = await buildProject({ baseDirectory: root })
    expect(broken.state.diagnostics).not.toEqual([])
    expect(broken.state.held).toEqual(held)
    expect(broken.state.artifacts).toEqual({})
    expect(broken.outputs).toEqual({ removed: [] })
    await expect(readFile(typesPath, 'utf8')).resolves.toBe(generated)
    await expect(access(stale)).resolves.toBeUndefined()

    // The fixed file's first build in watch mode has no errors, so the stale file goes.
    await writeFile(queryPath, '-- name: ListEvents :many\nSELECT id FROM events;')
    const runtime = await watchProject({ baseDirectory: root, debounceMs: 10 })
    try {
      await expect(access(dirname(stale))).rejects.toThrow()
      await mkdir(dirname(stale))
      await writeFile(stale, '// Code generated by pgsid. DO NOT EDIT.\nexport {}\n')
      await writeFile(queryPath, '-- name: ListEvents :many\nSELECT missing FROM events;')
      await vi.waitFor(() => expect(runtime.state.held).toEqual(held), {
        timeout: 10_000,
        interval: 20,
      })
      await runtime.drain()
      await expect(readFile(typesPath, 'utf8')).resolves.toBe(generated)
      await expect(access(stale)).resolves.toBeUndefined()

      await writeFile(queryPath, '-- name: ListEvents :many\nSELECT id::bigint AS id FROM events;')
      await vi.waitFor(
        async () => {
          await expect(readFile(typesPath, 'utf8')).resolves.toContain('"id": bigint | null')
          await expect(access(stale)).rejects.toThrow()
        },
        { timeout: 10_000, interval: 20 },
      )
    } finally {
      await runtime.close()
    }
  })

  it('keeps the shared files a query with an error used until a build without errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-'))
    roots.push(root)
    await Promise.all([
      mkdir(join(root, 'migrations')),
      mkdir(join(root, 'queries')),
      writeFile(join(root, 'go.mod'), 'module example.com/app\n\ngo 1.24\n'),
      writeFile(
        join(root, 'pgsid.yaml'),
        `schema: migrations/*.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      queries:
        out:
          queries: gen
`,
      ),
    ])
    const amounts = join(root, 'queries/amounts.sql')
    await Promise.all([
      writeFile(
        join(root, 'migrations/001.sql'),
        'CREATE TABLE events (id integer, at timestamptz);',
      ),
      writeFile(join(root, 'queries/ids.sql'), '-- name: ListIds :many\nSELECT id FROM events;'),
      writeFile(amounts, '-- name: ListTimes :many\nSELECT at FROM events;'),
    ])
    // The value package's file only the second query file's rows need.
    const temporal = join(root, 'gen/pgsid/temporal.go')
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    const written = await readFile(temporal, 'utf8')

    await writeFile(amounts, '-- name: ListTimes :many\nSELECT at, missing FROM events;')
    const broken = await buildProject({ baseDirectory: root })
    expect(broken.state.held).toEqual([{ target: 'go', sourcePath: 'queries/amounts.sql' }])
    expect(Object.keys(broken.state.artifacts)).not.toContain(temporal)
    expect(broken.outputs).toEqual({ removed: [] })
    await expect(readFile(temporal, 'utf8')).resolves.toBe(written)
    await expect(access(join(root, 'gen/amounts/listtimes.go'))).resolves.toBeUndefined()

    await writeFile(amounts, '-- name: ListTimes :many\nSELECT id AS at FROM events;')
    const fixed = await buildProject({ baseDirectory: root })
    expect(fixed.state.diagnostics).toEqual([])
    expect(fixed.outputs).toEqual({ removed: ['gen/pgsid/temporal.go'] })
    await expect(access(temporal)).rejects.toThrow()
  })

  // The checks a held file's modules call stay in the files every module of the target shares:
  // TypeScript's evaluator of a runtime root, Go's evaluator of an expression package's value
  // package, and Rust's parameter reads in the schema tree.
  it.skipIf(!goAvailable || !cargoAvailable)(
    "keeps what a held file's last output calls in the files it shares, rebuilt or built anew",
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-held-'))
      roots.push(root)
      await Promise.all(
        ['migrations', 'queries', 'expressions', 'ts'].map((name) => mkdir(join(root, name))),
      )
      await writeGoModule(root, 'example.com/app')
      await writeRustCrate(root, 'pgsid-runtime-held')
      await Promise.all([
        writeFile(join(root, 'ts/package.json'), '{"type":"module"}\n'),
        writeFile(
          join(root, 'src/main.rs'),
          'mod db;\nmod queries {\n    pub mod a;\n    pub mod b;\n}\n\nfn main() {}\n',
        ),
        writeFile(
          join(root, 'pgsid.yaml'),
          `schema: migrations/*.sql
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries: {types: ts/types, runtime: ts/runtime}
      expressions:
        out:
          expressions: {types: ts/expression-types, runtime: ts/expressions}
    go:
      queries:
        out:
          queries: go/queries
      expressions:
        out:
          expressions: go/expressions
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
        ),
        writeFile(
          join(root, 'migrations/001.sql'),
          `CREATE TABLE a (id integer, v integer CHECK (v > 0), c varchar(5) CHECK (c <> ''));
CREATE TABLE b (id integer, s text CHECK (length(s) < 10));`,
        ),
      ])
      const good = {
        'queries/a.sql': '-- name: InsA :exec\nINSERT INTO a (id, v, c) VALUES (@id, @v, @c);\n',
        'queries/b.sql': '-- name: InsB :exec\nINSERT INTO b (id, s) VALUES (@id, @s);\n',
        'expressions/x.sql': '-- name: AddOne\nSELECT @x::int4 + 1;\n',
        'expressions/y.sql': '-- name: Upper\nSELECT upper(@s::text);\n',
      }
      // An error in one query file and one expression file, and another query in the other.
      const broken = {
        ...good,
        'queries/a.sql': '-- name: InsA :exec\nINSERT INTO a (id, v, c) VALUES (@id, @v, nope);\n',
        'queries/b.sql': `${good['queries/b.sql']}\n-- name: InsB2 :exec\nINSERT INTO b (id) VALUES (@id);\n`,
        'expressions/x.sql': '-- name: AddOne\nSELECT @x::int4 + nope;\n',
      }
      const write = (files: Record<string, string>) =>
        Promise.all(
          Object.entries(files).map(([path, content]) => writeFile(join(root, path), content)),
        )
      const heldSources = ['expressions/x.sql', 'queries/a.sql']
      const compiles = async () => {
        const typescript = (await readdir(join(root, 'ts'), { recursive: true }))
          .filter((path) => path.endsWith('.ts'))
          .map((path) => join(root, 'ts', path))
        expect(strictestDiagnostics(typescript)).toEqual([])
        await run(goBinary, ['build', '-mod=readonly', './go/...'], {
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
        })
        await run(cargo, ['build', '--offline', '--quiet'], {
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        })
      }
      const run = (command: string, args: string[], env: Record<string, string>) =>
        promisify(execFile)(command, args, {
          cwd: root,
          env: { ...process.env, ...env },
          timeout: 600_000,
          maxBuffer: 64 * 1024 * 1024,
        }).catch((error: { stdout?: string; stderr?: string }) => {
          throw new Error(`${command} failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
        })

      await write(good)
      const runtime = new ProjectRuntime({ baseDirectory: root })
      try {
        expect((await runtime.build()).state.diagnostics).toEqual([])
        await compiles()

        // Rebuilt from the state that saw the held files' last output, the other files are
        // generated as they are now.
        await write(broken)
        const rebuilt = await runtime.build()
        expect(
          [...new Set(rebuilt.state.diagnostics.map((item) => locate(item, rebuilt.state)))].sort(),
        ).toEqual(heldSources)
        expect(heldOf(rebuilt.state.held)).toEqual(heldSources)
        await expect(readFile(join(root, 'ts/types/b/InsB2.d.ts'), 'utf8')).resolves.toContain(
          'InsB2',
        )
        await compiles()
      } finally {
        await runtime.close()
      }

      // Built anew, what the held files' output calls is not known, so the files sharing it and
      // the files they share keep what they last were.
      await write(good)
      expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
      await expect(access(join(root, 'ts/types/b/InsB2.d.ts'))).rejects.toThrow()
      await write(broken)
      const anew = await buildProject({ baseDirectory: root })
      expect(heldOf(anew.state.held)).toEqual([
        'expressions/x.sql',
        'expressions/y.sql',
        'queries/a.sql',
        'queries/b.sql',
      ])
      await expect(access(join(root, 'ts/types/b/InsB2.d.ts'))).rejects.toThrow()
      await compiles()
    },
    900_000,
  )

  it('writes and removes nothing when asked only to build', async () => {
    const root = await project()
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT id FROM events;',
      ),
    ])
    const stale = join(root, 'generated/types/old/Old.d.ts')
    await mkdir(dirname(stale), { recursive: true })
    await writeFile(stale, '// Code generated by pgsid. DO NOT EDIT.\nexport {}\n')
    const update = await buildProject({ baseDirectory: root, write: false })
    expect(Object.keys(update.state.artifacts).length).toBeGreaterThan(0)
    expect(update.outputs).toBeUndefined()
    expect(await readdir(join(root, 'generated'), { recursive: true })).toEqual([
      'types',
      'types/old',
      'types/old/Old.d.ts',
    ])
  })
})
