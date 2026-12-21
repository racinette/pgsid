import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { createCodegenTargets } from '../../src/codegen/registry.js'
import { parseConfigString } from '../../src/config/loader.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'

// A defect met reading a module's go.mod, injected while set.
const injected = vi.hoisted(() => ({ goMod: null as Error | null }))
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    readFileSync: ((...args: Parameters<typeof original.readFileSync>) => {
      if (injected.goMod && String(args[0]).endsWith('go.mod')) throw injected.goMod
      return original.readFileSync(...args)
    }) as typeof original.readFileSync,
  }
})

const roots: string[] = []
const payload = { Payload: { type: 'object' as const } }
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Go codegen target', () => {
  it('routes SQL files to package directories while preserving nested paths', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.sql] }]
      sql:
        codegen:
          go:
            queries:
              exclude: ["**/ignored.sql"]
              out:
                sql/queries: {outDir: internal/database, importPath: example.com/app/internal/database}
    `)
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    expect(target.id).toBe('go')
    expect(target.outputRoots).toEqual(['/workspace/internal/database'])
    expect(target.routeQuery('sql/queries/ignored.sql')).toBeUndefined()
    expect(target.routeQuery('sql/queries/events.sql')).toEqual({
      target: 'go',
      outputs: [{ kind: 'types', path: '/workspace/internal/database/events' }],
    })
    expect(target.routeQuery('sql/queries/admin/events.sql')).toEqual({
      target: 'go',
      outputs: [{ kind: 'types', path: '/workspace/internal/database/admin/events' }],
    })
    expect(
      target.renderQueries([], target.routeQuery('sql/queries/events.sql')!).artifacts,
    ).toEqual([])
  })

  it.each([
    ['go', 'go: {schema: {outDir: /workspace, importPath: example.com/app}}', '/workspace'],
    ['typescript', 'typescript: {queries: {out: {queries: /}}}', '/'],
    ['rust', 'rust: {queries: {out: {queries: /workspace/..}}}', '/'],
  ])('rejects a %s output directory that is or holds the project directory', (id, target, root) => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql: {codegen: {${target}}}
    `)
    expect(() => createCodegenTargets(config, {}, { baseDirectory: '/workspace' })).toThrow(
      `The ${id} output directory ${root} is or holds the project directory /workspace`,
    )
  })

  it('accepts an output directory beside the project directory', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql: {codegen: {rust: {queries: {out: {queries: ../web/src/queries}}}}}
    `)
    expect(
      createCodegenTargets(config, {}, { baseDirectory: '/workspace/app' })[0]!.outputRoots,
    ).toEqual(['/workspace/web/src/queries'])
  })

  it('allows separate schema and query roots with an explicit schema import path', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.sql] }]
      sql:
        codegen:
          go:
            schema:
              outDir: internal/db
              importPath: example.com/app/internal/db
            queries:
              out:
                sql/queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
    `)
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    expect(target.outputRoots).toEqual(['/workspace/internal/db', '/workspace/internal/queries'])
  })

  it('routes executable queries and emits shared helpers with explicit query import paths', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            queries:
              out:
                queries:
                  outDir: internal/queries
                  importPath: example.com/app/internal/queries
    `)
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    expect(target.routeQuery('queries/admin/events.sql')?.outputs).toEqual([
      { kind: 'types', path: '/workspace/internal/queries/admin/events' },
    ])
    const support = target.renderSupport!()
    expect(support.diagnostics).toEqual([])
    expect(support.artifacts[0]?.path).toBe('/workspace/internal/queries/pgsid/pgx/db.go')
    expect(support.artifacts[0]?.content).toContain(
      'QueryRow(ctx context.Context, sql string, args ...any) pgx.Row',
    )
    expect(target.renderSchema).toBeUndefined()
  })

  it.each([
    'pgsid.sql',
    'pgsid/pgx.sql',
    'pgsid/pgx/nested.sql',
    'internal/pgsidcheck.sql',
    'internal/pgsidcheck/nested.sql',
  ])('reports SQL path %s occupying the helper namespace', (path) => {
    const config = parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              queries:
                out:
                  queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
      `)
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    const result = target.renderQueries([], target.routeQuery(`queries/${path}`)!)
    expect(result.artifacts).toEqual([])
    expect(result.diagnostics).toMatchObject([{ code: 'reserved-output-path', severity: 'error' }])
  })

  it.each(['pgsid.sql', 'pgsid/nested.sql', 'internal/pgsidcheck.sql'])(
    'reports expression path %s occupying a package pgsid writes beside it',
    (path) => {
      const config = parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              queries:
                out:
                  queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
              expressions:
                out:
                  queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
      `)
      const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
      const analysis = {
        query: { id: `queries/${path}#0`, name: 'Value', path: `queries/${path}` },
      } as unknown as QueryAnalysisItem
      const result = target.renderExpressions!(
        [analysis],
        target.routeExpression!(`queries/${path}`)!,
      )
      expect(result.artifacts).toEqual([])
      expect(result.diagnostics).toMatchObject([
        { code: 'reserved-output-path', severity: 'error' },
      ])
    },
  )

  it('writes the value and JSON Schema packages inside the schema output, and reserves them', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      types:
        jsonSchemas:
          Payload: {schema: {type: object}}
      sql:
        codegen:
          go:
            schema: {outDir: internal/schema, importPath: example.com/app/internal/schema}
            mappings:
              column:
                public.events.payload: {jsonSchema: Payload}
            queries:
              out:
                queries: {outDir: internal/schema, importPath: example.com/app/internal/schema}
    `)
    const target = createCodegenTargets(config, payload, { baseDirectory: '/workspace' })[0]!
    expect(target.outputRoots).toEqual(['/workspace/internal/schema'])
    for (const path of ['pgsid.sql', 'jsonschemas.sql'])
      expect(
        target.renderQueries([], target.routeQuery(`queries/${path}`)!).diagnostics,
      ).toMatchObject([{ code: 'reserved-output-path', severity: 'error' }])
    const catalog = {
      ...emptyCatalogSnapshot(),
      schemas: [{ name: 'public', owner: 'postgres' }],
      enums: [{ schema: 'public', name: 'mood', values: ['sad', 'ok'] }],
    } as CatalogSnapshot
    const paths = target.renderSchema!({ catalog, relations: {} })
      .artifacts.map((artifact) => artifact.path)
      .filter((path) => !path.includes('/evaluator/'))
    expect(paths).toContain('/workspace/internal/schema/public/schema.go')
    expect(paths).toContain('/workspace/internal/schema/jsonschemas/payload.go')
    expect(paths.every((path) => path.startsWith('/workspace/internal/schema/'))).toBe(true)
  })

  it.each([
    ['pgsid', '', 'pgsid'],
    ['jsonschemas', '', 'jsonschemas'],
    ['public', ', names: {public: pgsid}', 'pgsid'],
  ])(
    'reports a PostgreSQL schema %s whose directory is a generated package %s',
    (schema, names, directory) => {
      const config = parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        types:
          jsonSchemas:
            Payload: {schema: {type: object}}
        sql:
          codegen:
            go:
              schema: {outDir: internal/schema, importPath: example.com/app/internal/schema${names}}
              mappings:
                column:
                  public.events.payload: {jsonSchema: Payload}
      `)
      const target = createCodegenTargets(config, payload, { baseDirectory: '/workspace' })[0]!
      const catalog = {
        ...emptyCatalogSnapshot(),
        schemas: [{ name: schema, owner: 'postgres' }],
        enums: [{ schema, name: 'mood', values: ['sad', 'ok'] }],
      } as CatalogSnapshot
      expect(target.renderSchema!({ catalog, relations: {} })).toEqual({
        shared: [],
        artifacts: [],
        diagnostics: [
          {
            code: 'generated-name-collision',
            severity: 'error',
            queryId: '<schema>',
            message: `Database schema ${JSON.stringify(schema)} generates Go directory ${JSON.stringify(directory)}, which holds generated ${directory === 'pgsid' ? 'values' : 'JSON Schema types'}; set a sql.codegen.go.schema.names override`,
          },
        ],
      })
    },
  )

  it('emits null and JSON helpers without schema output and reserves their namespaces', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      types:
        jsonSchemas:
          Payload: {schema: {type: object, properties: {name: {type: string}}}}
      sql:
        codegen:
          go:
            nulls: structs
            mappings:
              column:
                public.events.payload: {jsonSchema: Payload}
            queries:
              out:
                queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
    `)
    const target = createCodegenTargets(
      config,
      {
        Payload: { type: 'object', properties: { name: { type: 'string' } } },
      },
      { baseDirectory: '/workspace' },
    )[0]!
    const support = target.renderSupport!()
    expect(support.diagnostics).toEqual([])
    expect(support.artifacts.map((item) => item.path)).toEqual([
      '/workspace/internal/queries/pgsid/pgx/db.go',
      '/workspace/internal/queries/pgsid/pgx/array.go',
      '/workspace/internal/queries/pgsid/null/null.go',
      '/workspace/internal/queries/pgsid/null.go',
      '/workspace/internal/queries/jsonschemas/payload.go',
      '/workspace/internal/queries/pgsid/runtime/null.go',
      '/workspace/internal/queries/pgsid/runtime/settings.go',
      '/workspace/internal/queries/pgsid/runtime/version.go',
      '/workspace/internal/queries/pgsid/db/settings.go',
    ])
    expect(
      support.artifacts.find(
        (item) => item.path === '/workspace/internal/queries/jsonschemas/payload.go',
      )!.content,
    ).toContain('pgsid "example.com/app/internal/queries/pgsid/null"')
    for (const path of ['pgsid.sql', 'jsonschemas.sql', 'jsonschemas/nested.sql'])
      expect(
        target.renderQueries([], target.routeQuery(`queries/${path}`)!).diagnostics,
      ).toMatchObject([{ code: 'reserved-output-path', severity: 'error' }])
  })

  it('emits named JSON schemas for query-only output with the default pointer policy', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      types:
        jsonSchemas:
          Payload: {schema: {type: object, properties: {name: {type: string}}}}
      sql:
        codegen:
          go:
            mappings:
              column:
                public.events.payload: {jsonSchema: Payload}
            queries:
              out:
                queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
    `)
    const target = createCodegenTargets(
      config,
      {
        Payload: { type: 'object', properties: { name: { type: 'string' } } },
      },
      { baseDirectory: '/workspace' },
    )[0]!
    const support = target.renderSupport!()
    expect(support.diagnostics).toEqual([])
    expect(support.artifacts.map((item) => item.path)).toEqual([
      '/workspace/internal/queries/pgsid/pgx/db.go',
      '/workspace/internal/queries/pgsid/pgx/array.go',
      '/workspace/internal/queries/jsonschemas/payload.go',
      '/workspace/internal/queries/pgsid/null/null.go',
      '/workspace/internal/queries/pgsid/runtime/null.go',
      '/workspace/internal/queries/pgsid/runtime/settings.go',
      '/workspace/internal/queries/pgsid/runtime/version.go',
      '/workspace/internal/queries/pgsid/db/settings.go',
    ])
    expect(
      target.renderQueries([], target.routeQuery('queries/jsonschemas.sql')!).diagnostics,
    ).toMatchObject([{ code: 'reserved-output-path', severity: 'error' }])
  })

  it('reports colliding JSON names in query-only support without partial artifacts', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      types:
        jsonSchemas:
          PayloadA: {schema: {type: object}}
          payload_a: {schema: {type: object}}
      sql:
        codegen:
          go:
            nulls: structs
            mappings:
              column:
                public.events.a: {jsonSchema: PayloadA}
                public.events.b: {jsonSchema: payload_a}
            queries:
              out:
                queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
    `)
    const target = createCodegenTargets(
      config,
      {
        PayloadA: { type: 'object' },
        payload_a: { type: 'object' },
      },
      { baseDirectory: '/workspace' },
    )[0]!
    const result = target.renderSupport!()
    expect(result.artifacts).toEqual([])
    expect(result.diagnostics).toMatchObject([
      { code: 'generated-name-collision', severity: 'error' },
    ])
  })

  it('discovers schema import paths from an enclosing Go module and includes them in the cache key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-module-'))
    roots.push(root)
    await mkdir(join(root, 'internal'), { recursive: true })
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            schema: {outDir: internal/db}
    `)
    await writeFile(join(root, 'go.mod'), 'module "example.com/first"\n\ngo 1.25\n')
    const first = createCodegenTargets(config, {}, { baseDirectory: root })[0]!
    expect(first.key).toContain('example.com/first/internal/db')
    await writeFile(join(root, 'go.mod'), 'module example.com/second\n\ngo 1.25\n')
    const second = createCodegenTargets(config, {}, { baseDirectory: root })[0]!
    expect(second.key).not.toBe(first.key)
    expect(second.key).toContain('example.com/second/internal/db')
  })

  it('reports each manifest it looked for, up to the nearest it found', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-module-'))
    roots.push(root)
    await mkdir(join(root, 'src'), { recursive: true })
    await Promise.all([
      writeFile(join(root, 'go.mod'), 'module example.com/app\n\ngo 1.25\n'),
      writeFile(join(root, 'Cargo.toml'), '[package]\nname = "app"\n'),
    ])
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            schema: {outDir: internal/db}
            queries: {out: {queries: {outDir: elsewhere, importPath: example.com/elsewhere}}}
          rust:
            schema: {outDir: src/db}
    `)
    const targets = createCodegenTargets(config, {}, { baseDirectory: root })
    const manifests = Object.fromEntries(targets.map((target) => [target.id, target.manifests]))

    // An output with its import path set looks for none.
    expect(manifests).toEqual({
      go: [join(root, 'internal/db/go.mod'), join(root, 'internal/go.mod'), join(root, 'go.mod')],
      rust: [
        join(root, 'src/db/Cargo.toml'),
        join(root, 'src/Cargo.toml'),
        join(root, 'Cargo.toml'),
      ],
    })
  })

  it('reports a query output in no module it can find', async () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            queries:
              out:
                queries: internal/queries
    `)
    const diagnostic = {
      code: 'go-import-path',
      severity: 'error',
      queryId: 'internal/queries',
      message:
        'No go.mod encloses this Go output, so its import path is unknown: add a go.mod or set importPath on the output',
    }
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    expect(target.renderSupport!()).toEqual({ artifacts: [], diagnostics: [diagnostic] })
    const query = {
      query: {
        id: 'queries/events.sql#ListEvents',
        path: 'queries/events.sql',
        name: 'ListEvents',
      },
    } as QueryAnalysisItem
    expect(target.renderQueries([query], target.routeQuery('queries/events.sql')!)).toEqual({
      artifacts: [],
      diagnostics: [diagnostic],
    })

    // With a go.mod to read, a defect met reading it fails the target.
    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-module-'))
    roots.push(root)
    await writeFile(join(root, 'go.mod'), 'module example.com/app\n\ngo 1.25\n')
    expect(
      createCodegenTargets(config, {}, { baseDirectory: root })[0]!.renderSupport!().diagnostics,
    ).toEqual([])
    injected.goMod = new Error('injected defect reading go.mod')
    try {
      expect(() => createCodegenTargets(config, {}, { baseDirectory: root })).toThrow(
        injected.goMod,
      )
    } finally {
      injected.goMod = null
    }
  })

  it('reports query outputs sharing a directory under conflicting import paths', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            queries:
              out:
                first: {outDir: internal/queries, importPath: example.com/first}
                second: {outDir: internal/queries, importPath: example.com/second}
    `)
    const diagnostic = {
      code: 'go-import-path',
      severity: 'error',
      queryId: 'internal/queries',
      message: 'Go query outputs in this directory have conflicting import paths',
    }
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    expect(target.renderSupport!()).toEqual({ artifacts: [], diagnostics: [diagnostic] })
    const query = {
      query: { id: 'second/events.sql#ListEvents', path: 'second/events.sql', name: 'ListEvents' },
    } as QueryAnalysisItem
    expect(target.renderQueries([query], target.routeQuery('second/events.sql')!)).toEqual({
      artifacts: [],
      diagnostics: [diagnostic],
    })
  })

  it('reports missing Go module information for schema imports', async () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        expressions: [expressions/*.sql]
        codegen:
          go:
            schema: {outDir: internal/db}
            queries:
              out:
                queries: {outDir: internal/queries, importPath: example.com/app/internal/queries}
            expressions:
              out:
                expressions: {outDir: internal/expressions, importPath: example.com/app/internal/expressions}
    `)
    const target = createCodegenTargets(config, {}, { baseDirectory: '/workspace' })[0]!
    // Every render that names the schema's packages reports the schema output.
    const diagnostic = {
      code: 'go-import-path',
      severity: 'error',
      queryId: 'internal/db',
      message:
        'No go.mod encloses this Go output, so its import path is unknown: add a go.mod or set importPath on the output',
    }
    expect(target.renderSchema!({ catalog: emptyCatalogSnapshot(), relations: {} })).toEqual({
      artifacts: [],
      diagnostics: [diagnostic],
    })
    expect(target.renderSupport!()).toEqual({
      artifacts: [],
      diagnostics: [diagnostic],
    })
    const query = {
      query: {
        id: 'queries/events.sql#ListEvents',
        path: 'queries/events.sql',
        name: 'ListEvents',
      },
    } as QueryAnalysisItem
    expect(target.renderQueries([query], target.routeQuery('queries/events.sql')!)).toEqual({
      artifacts: [],
      diagnostics: [diagnostic],
    })
    const expression = {
      query: { id: 'expressions/sum.sql#Sum', path: 'expressions/sum.sql', name: 'Sum' },
    } as QueryAnalysisItem
    expect(
      target.renderExpressions!([expression], target.routeExpression!('expressions/sum.sql')!),
    ).toEqual({ artifacts: [], diagnostics: [diagnostic] })

    const root = await mkdtemp(join(tmpdir(), 'pgsid-go-module-'))
    roots.push(root)
    await writeFile(join(root, 'go.mod'), 'go 1.25\n')
    expect(
      createCodegenTargets(config, {}, { baseDirectory: root })[0]!.renderSchema!({
        catalog: emptyCatalogSnapshot(),
        relations: {},
      }).diagnostics,
    ).toEqual([
      {
        code: 'go-import-path',
        severity: 'error',
        queryId: 'internal/db',
        message: `Cannot read a module path from ${join(root, 'go.mod')}`,
      },
    ])

    // A defect met reading the schema's go.mod fails the target.
    await writeFile(join(root, 'go.mod'), 'module example.com/app\n\ngo 1.25\n')
    injected.goMod = new Error('injected defect reading go.mod')
    try {
      expect(() => createCodegenTargets(config, {}, { baseDirectory: root })).toThrow(
        injected.goMod,
      )
    } finally {
      injected.goMod = null
    }
  })
})
