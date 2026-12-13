import { createHash } from 'node:crypto'
import { access, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import {
  buildProject,
  ProjectRuntime,
  ProjectSchemaError,
  watchProject,
} from '../../src/project-runtime.js'
import { ConfigError } from '../../src/config/loader.js'

const roots: string[] = []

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
      expect(second.stats.renderCacheHits).toBe(2)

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
      await expect(access(join(root, 'generated/schema/helpers.d.ts'))).rejects.toThrow()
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
        renderCacheHits: 1,
      })

      await writeFile(
        join(root, 'schemas/payload.json'),
        JSON.stringify({ type: 'object', properties: { actor: { type: 'string' } } }),
      )
      const schemaChanged = await runtime.build()
      expect(schemaChanged.stats).toMatchObject({ analysisCacheHits: 1, renderCacheMisses: 1 })
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: string;')

      await writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (')
      await expect(runtime.build()).rejects.toBeInstanceOf(ProjectSchemaError)
      expect(await readFile(schemaPath, 'utf8')).toContain('"actor"?: string')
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

  it('removes the files it generated for a renamed query file, and only those', async () => {
    const root = await project()
    const manifest = join(root, '.pgsid/pgsid.yaml.outputs.json')
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT id FROM events;',
      ),
      writeFile(join(root, 'queries/edited.sql'), '-- name: Edited :many\nSELECT id FROM events;'),
    ])
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    const old = join(root, 'generated/types/events/ListEvents.d.ts')
    const edited = join(root, 'generated/types/edited/Edited.d.ts')
    const own = join(root, 'generated/types/events/Notes.ts')
    await expect(readFile(old, 'utf8')).resolves.toContain('"id": number | null')
    const recorded = JSON.parse(await readFile(manifest, 'utf8')) as {
      files: { path: string; source: string; target: string; sha256: string }[]
    }
    expect(recorded.files).toContainEqual({
      path: 'generated/types/events/ListEvents.d.ts',
      source: 'queries/events.sql',
      target: 'typescript',
      sha256: createHash('sha256')
        .update(await readFile(old))
        .digest('hex'),
    })

    await writeFile(own, 'export const mine = 1\n')
    await writeFile(edited, `${await readFile(edited, 'utf8')}// changed by hand\n`)
    await rename(join(root, 'queries/events.sql'), join(root, 'queries/renamed.sql'))
    await rm(join(root, 'queries/edited.sql'))
    const update = await buildProject({ baseDirectory: root })

    expect(update.state.diagnostics).toEqual([])
    expect(update.outputs).toEqual({
      removed: [
        'generated/runtime/edited/Edited.ts',
        'generated/runtime/edited/pgsid/queryable.ts',
        'generated/runtime/events/ListEvents.ts',
        'generated/runtime/events/pgsid/queryable.ts',
        'generated/types/events/ListEvents.d.ts',
      ],
      kept: ['generated/types/edited/Edited.d.ts'],
    })
    await expect(access(old)).rejects.toThrow()
    await expect(access(join(root, 'generated/runtime/events'))).rejects.toThrow()
    await expect(readFile(own, 'utf8')).resolves.toBe('export const mine = 1\n')
    await expect(readFile(edited, 'utf8')).resolves.toContain('// changed by hand')
    await expect(
      readFile(join(root, 'generated/types/renamed/ListEvents.d.ts'), 'utf8'),
    ).resolves.toContain('"id": number | null')
    const now = (JSON.parse(await readFile(manifest, 'utf8')) as { files: { path: string }[] })
      .files
    expect(now.map((file) => file.path).filter((path) => path.includes('/events/'))).toEqual([])
    expect(now.map((file) => file.path)).not.toContain('generated/types/edited/Edited.d.ts')
  })

  it('writes default JSON Schema types inside the schema output, removing those it recorded beside it', async () => {
    const root = await project({ jsonSchema: true, schemaCodegen: true })
    const manifest = join(root, '.pgsid/pgsid.yaml.outputs.json')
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
    expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
    type Entry = { path: string; source: string; target: string; sha256: string }
    const recorded = (JSON.parse(await readFile(manifest, 'utf8')) as { files: Entry[] }).files
    const moved = recorded.filter((entry) => entry.path.startsWith('generated/schema/jsonschemas/'))
    expect(moved.map((entry) => entry.path).sort()).toEqual([
      'generated/schema/jsonschemas/Payload.d.ts',
      'generated/schema/jsonschemas/index.d.ts',
    ])
    expect(recorded.every((entry) => entry.path.startsWith('generated/'))).toBe(true)

    // The files an earlier version wrote beside the schema output, as its manifest records them.
    const earlier = moved.map((entry) => ({
      ...entry,
      path: entry.path.replace('generated/schema/jsonschemas/', 'generated/jsonschemas/'),
    }))
    await mkdir(join(root, 'generated/jsonschemas'))
    for (const [index, entry] of earlier.entries())
      await writeFile(join(root, entry.path), await readFile(join(root, moved[index]!.path)))
    await writeFile(manifest, JSON.stringify({ files: [...recorded, ...earlier] }))

    const update = await buildProject({ baseDirectory: root })
    expect(update.outputs).toEqual({
      removed: earlier.map((entry) => entry.path).sort(),
      kept: [],
    })
    await expect(access(join(root, 'generated/jsonschemas'))).rejects.toThrow()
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

    await writeFile(queryPath, '-- name: ListEvents :many\nSELECT missing FROM events;')
    const broken = await buildProject({ baseDirectory: root })
    expect(broken.state.diagnostics).not.toEqual([])
    expect(broken.state.held).toEqual([{ target: 'typescript', sourcePath: 'queries/events.sql' }])
    expect(broken.outputs).toEqual({ removed: [], kept: [] })
    await expect(readFile(typesPath, 'utf8')).resolves.toBe(generated)

    await writeFile(queryPath, '-- name: ListEvents :many\nSELECT id FROM events;')
    const runtime = await watchProject({ baseDirectory: root, debounceMs: 10 })
    try {
      await writeFile(queryPath, '-- name: ListEvents :many\nSELECT missing FROM events;')
      await vi.waitFor(() => expect(runtime.state.held).toHaveLength(1), {
        timeout: 10_000,
        interval: 20,
      })
      await runtime.drain()
      await expect(readFile(typesPath, 'utf8')).resolves.toBe(generated)
      expect(runtime.state.artifacts[typesPath]?.content).toBe(generated)

      await writeFile(queryPath, '-- name: ListEvents :many\nSELECT id::bigint AS id FROM events;')
      await vi.waitFor(
        async () => {
          await expect(readFile(typesPath, 'utf8')).resolves.toContain('"id": bigint | null')
        },
        { timeout: 10_000, interval: 20 },
      )
    } finally {
      await runtime.close()
    }
  })

  it('writes and removes nothing when asked only to build', async () => {
    const root = await project()
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: ListEvents :many\nSELECT id FROM events;',
      ),
    ])
    const update = await buildProject({ baseDirectory: root, write: false })
    expect(Object.keys(update.state.artifacts).length).toBeGreaterThan(0)
    expect(update.outputs).toBeUndefined()
    await expect(access(join(root, 'generated'))).rejects.toThrow()
    await expect(access(join(root, '.pgsid'))).rejects.toThrow()
  })
})
