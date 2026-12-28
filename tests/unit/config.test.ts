import { describe, it, expect } from 'vitest'
import { findConfigPath, parseConfigString } from '../../src/config/loader.js'

describe('config schema', () => {
  it('takes the file of an extension under its name, and nothing else', () => {
    const stubs = (text: string) =>
      parseConfigString(`migrations: [{ tool: sql, paths: [m.sql] }]\nstubs: ${text}`).stubs
    expect(stubs('{ extensions: { vector: ./v.sql, "a-b": b.sql } }')).toEqual({
      extensions: { vector: './v.sql', 'a-b': 'b.sql' },
    })
    expect(stubs('{}')).toEqual({ extensions: {} })
    for (const refused of [
      '{ other: {} }',
      '{ extensions: { v: "" } }',
      '{ extensions: { v: { stub: v.sql } } }',
      '{ extensions: { "a--b": v.sql } }',
      '{ extensions: { "../v": v.sql } }',
    ])
      expect(() => stubs(refused), refused).toThrow(/stubs/u)
  })

  it('parses a minimal config with defaults', () => {
    const cfg = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.up.sql] }]
    `)
    expect(cfg.migrations).toEqual([{ tool: 'sql', paths: ['migrations/*.up.sql'] }])
    expect(cfg.types.jsonSchemas).toEqual({})
    expect(cfg.sql.searchPath).toEqual(['public'])
    expect(cfg.sql.typecheck.plpgsql).toBe(true)
    expect(cfg.sql.analysis.nullability.materializedViews).toEqual({
      default: 'definition',
      overrides: {},
    })
  })

  it('parses every supported config section', () => {
    const cfg = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.up.sql, "!migrations/*_test.up.sql"] }]

      types:
        jsonSchemas:
          EventPayload:
            file: schemas/event-payload.schema.json
          AuditContext:
            schema:
              type: object
              required: [actorId]
              properties:
                actorId:
                  type: integer
              additionalProperties: false
          Anything:
            schema: true

      sql:
        paths:
          - sql/queries/**/*.sql
        searchPath:
          - public
          - app
        typecheck:
          plpgsql: false
        analysis:
          nullability:
            materializedViews:
              default: conservative
              overrides:
                public.current_rollup: definition
                reporting.stale_rollup: conservative

        codegen:
          typescript:
            mappings:
              column:
                public.events.payload:
                  jsonSchema: EventPayload
                  runtime: {validate: false}
                public.audit_log.context:
                  jsonSchema: AuditContext
            jsonSchemas:
              runtime: {outDir: generated/validation, validate: true}
            schema:
              outDir: packages/db-types/src/schema
            queries:
              exclude:
                - "**/*_test.sql"
              out:
                sql/queries/reporting: packages/db-types/src/queries/reporting
                sql/queries/accounts:
                  types: packages/db-types/src/queries/accounts
                  runtime: apps/api/src/db/queries/accounts
          go:
            package: db
            mappings:
              pgType:
                pg_catalog.numeric:
                  type: decimal.Decimal
                  imports:
                    - path: github.com/shopspring/decimal
                      as: decimal
              column:
                public.events.payload:
                  jsonSchema: EventPayload
            schema:
              outDir: internal/db
            queries:
              exclude: ["**/*_test.sql"]
              out:
                sql/queries: internal/db
    `)
    expect(cfg.migrations).toEqual([
      { tool: 'sql', paths: ['migrations/*.up.sql', '!migrations/*_test.up.sql'] },
    ])
    expect(cfg.types.jsonSchemas.EventPayload).toEqual({
      file: 'schemas/event-payload.schema.json',
    })
    expect(cfg.types.jsonSchemas.AuditContext).toEqual({
      schema: {
        type: 'object',
        required: ['actorId'],
        properties: { actorId: { type: 'integer' } },
        additionalProperties: false,
      },
    })
    expect(cfg.sql.paths).toEqual(['sql/queries/**/*.sql'])
    expect(cfg.sql.searchPath).toEqual(['public', 'app'])
    expect(cfg.sql.typecheck.plpgsql).toBe(false)
    expect(cfg.sql.analysis.nullability.materializedViews).toEqual({
      default: 'conservative',
      overrides: {
        'public.current_rollup': 'definition',
        'reporting.stale_rollup': 'conservative',
      },
    })
    expect(cfg.sql.codegen?.typescript?.mappings.column['public.events.payload']).toEqual({
      jsonSchema: 'EventPayload',
      runtime: { validate: false },
    })
    expect(cfg.sql.codegen?.typescript?.jsonSchemas.runtime?.validate).toBe(true)
    expect(cfg.sql.codegen?.typescript?.schema?.outDir).toBe('packages/db-types/src/schema')
    expect(cfg.sql.codegen?.typescript?.queries.exclude).toEqual(['**/*_test.sql'])
    expect(cfg.sql.codegen?.go).toMatchObject({
      package: 'db',
      mappings: {
        pgType: {
          'pg_catalog.numeric': {
            type: 'decimal.Decimal',
            imports: [{ path: 'github.com/shopspring/decimal', as: 'decimal' }],
          },
        },
        column: { 'public.events.payload': { jsonSchema: 'EventPayload' } },
      },
      schema: { outDir: 'internal/db' },
      queries: {
        exclude: ['**/*_test.sql'],
        out: { 'sql/queries': 'internal/db' },
      },
    })
  })

  it('takes migration sources by the tool that runs them', () => {
    const cfg = parseConfigString(`
      migrations:
        - { tool: sql, paths: [a.sql, b.sql] }
        - { tool: golang-migrate, dir: migrate }
        - { tool: goose, dir: goose }
        - { tool: dbmate, dir: dbmate }
        - { tool: dbmate, dir: [one, two] }
        - { tool: sql-migrate, dir: sql-migrate }
        - { tool: tern, dir: tern }
    `)
    expect(cfg.migrations).toEqual([
      { tool: 'sql', paths: ['a.sql', 'b.sql'] },
      { tool: 'golang-migrate', dir: 'migrate' },
      { tool: 'goose', dir: 'goose' },
      { tool: 'dbmate', dir: ['dbmate'] },
      { tool: 'dbmate', dir: ['one', 'two'] },
      { tool: 'sql-migrate', dir: 'sql-migrate' },
      { tool: 'tern', dir: 'tern' },
    ])
    for (const invalid of [
      'schema: schema.sql',
      'migrations: []',
      'migrations: [{ paths: [schema.sql] }]',
      'migrations: [{ tool: flyway, dir: db }]',
      'migrations: [{ tool: sql, paths: [] }]',
      'migrations: [{ tool: sql, dir: db }]',
      'migrations: [{ tool: goose, dir: [a, b] }]',
      'migrations: [{ tool: goose, paths: [a.sql] }]',
    ]) {
      expect(() => parseConfigString(invalid), invalid).toThrow()
    }
  })

  it('uses default codegen typescript config', () => {
    const cfg = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        paths: [queries/*.sql]
        codegen:
          typescript:
            queries: {}
    `)
    expect(cfg.sql.codegen?.typescript?.mappings).toEqual({ column: {} })
    expect(cfg.sql.codegen?.typescript?.jsonSchemas.runtime).toBeUndefined()
  })

  it('refuses the setting that made a Go domain another name for its base type, saying what it is', () => {
    for (const domains of [true, false])
      expect(() =>
        parseConfigString(`
          migrations: [{ tool: sql, paths: [schema.sql] }]
          sql:
            paths: [queries/*.sql]
            codegen:
              go:
                domains: ${domains}
      `),
      ).toThrow(/sql\.codegen\.go\.domains.*a domain is always a type of its own/su)
  })

  it("refuses the setting of a domain's brands, saying what is in its place", () => {
    for (const brands of ['[__brand]', '[]'])
      expect(() =>
        parseConfigString(`
          migrations: [{ tool: sql, paths: [schema.sql] }]
          sql:
            paths: [queries/*.sql]
            codegen:
              typescript:
                brands: ${brands}
                queries: {}
      `),
      ).toThrow(/sql\.codegen\.typescript\.brands.*a domain is always a type of its own/su)
  })

  it.each([
    ['a PostgreSQL type', 'pgType:\n                pg_catalog.int8: bigint'],
    ['a column type', 'column:\n                public.users.external_id: string'],
  ])('rejects a TypeScript mapping that replaces %s', (_name, mapping) => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            typescript:
              mappings:
                ${mapping}
      `),
    ).toThrow()
  })

  it('fills in the settings of Go', () => {
    const cfg = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go: {}
    `)
    expect(cfg.sql.codegen?.go).toEqual({
      jsonSchemas: {},
      mappings: { pgType: {}, column: {} },
      queries: { exclude: [], out: {} },
      expressions: { out: {} },
    })
  })

  it.each([
    ['nulls: pointers', 'sql.codegen.go.nulls'],
    ['nulls: structs', 'sql.codegen.go.nulls'],
    ['jsonSchemas: {nulls: pointers}', 'sql.codegen.go.jsonSchemas.nulls'],
    ['jsonSchemas: {nulls: structs}', 'sql.codegen.go.jsonSchemas.nulls'],
  ])('refuses the removed Go setting %s, saying it is gone', (option, path) => {
    const parse = (): unknown =>
      parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go:
            ${option}
    `)
    expect(parse).toThrow(
      `Invalid config in <string>:\n  at ${path}: The nulls setting is removed: a nullable value is always a pgsid.Null[T], whose Ptr method gives the pointer; delete the setting`,
    )
    expect(parse).not.toThrow(/Unrecognized/u)
  })

  it.each(['{ defaultCollation: C, timeZone: UTC }', '{ role: writer }', '{}', ''])(
    'refuses the removed section of settings, saying where they come from: checks: %s',
    (checks) => {
      const parse = (): unknown =>
        parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          checks: ${checks}
          go: {}
    `)
      expect(parse).toThrow(
        'Invalid config in <string>:\n  at sql.codegen.checks: The checks section is removed: generated code states no server or session setting. A connection asks the server for its settings, and validators and expression functions take them as their Settings argument; delete the section, and give a value the server cannot report in the Settings the connection is made with',
      )
      expect(parse).not.toThrow(/Unrecognized/u)
    },
  )

  it('still reports a key it does not know beside a removed one', () => {
    expect(() =>
      parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          go: { nulls: structs, nils: true }
    `),
    ).toThrow(
      /at sql\.codegen\.go\.nulls: The nulls setting is removed[^\n]*\n {2}at sql\.codegen\.go: Unrecognized key/u,
    )
  })

  it.each(['driver: postgres', 'executor: false'])(
    'rejects unsupported Go options: %s',
    (option) => {
      expect(() =>
        parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              ${option}
      `),
      ).toThrow()
    },
  )

  it.each(['数据', 'Uppercase', '../public', 'nested/path', '_hidden', 'trailing.', 'con'])(
    'rejects nonportable Go schema override %s',
    (name) => {
      expect(() =>
        parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              schema:
                outDir: generated
                names: {public: ${JSON.stringify(name)}}
      `),
      ).toThrow('Go schema directory must be a portable lowercase ASCII path segment')
    },
  )

  it('rejects Go keywords as package names', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              package: type
      `),
    ).toThrow('Go package name cannot be a keyword')
  })

  it.each([
    ['typescript', 'driver: pg', 'sql.codegen.typescript', 'driver'],
    ['typescript', 'convention: sqlc', 'sql.codegen.typescript', 'convention'],
    ['go', 'driver: pgx', 'sql.codegen.go', 'driver'],
    ['go', 'schema: { outDir: generated, zod: false }', 'sql.codegen.go.schema', 'zod'],
  ])('rejects the %s key %s, which nothing reads', (target, option, path, key) => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            ${target}:
              ${option}
      `),
    ).toThrow(`at ${path}: Unrecognized key(s) in object: '${key}'`)
  })

  it('rejects obsolete and unknown options instead of silently stripping them', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            typescript:
              target: pg
              typeMappings: {}
      `),
    ).toThrow()
  })

  it('rejects references to undefined JSON Schemas', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            typescript:
              mappings:
                column:
                  public.events.payload:
                    jsonSchema: Missing
      `),
    ).toThrow('Unknown JSON Schema "Missing"')
  })

  it('validates Go JSON Schema references', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            go:
              mappings:
                column:
                  public.events.payload:
                    jsonSchema: Missing
      `),
    ).toThrow('Unknown JSON Schema "Missing"')
  })

  it('only accepts runtime validation on JSON Schema column mappings', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            typescript:
              mappings:
                column:
                  public.events.payload:
                    type: EventPayload
                    runtime: {outDir: generated/validation, validate: true}
      `),
    ).toThrow()
  })

  it.each(['{}', '{queries: generated/types}', '{queries: {types: generated/types}}'])(
    'rejects query zod schemas when no route of %s has a runtime',
    (out) => {
      expect(() =>
        parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            typescript:
              queries: {zod: true, out: ${out}}
      `),
      ).toThrow(
        'at sql.codegen.typescript.queries.zod: Query zod schemas go in runtime modules, and no queries.out route has a runtime',
      )
    },
  )

  it('accepts query zod schemas when a route has a runtime', () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [schema.sql] }]
      sql:
        codegen:
          typescript:
            queries:
              zod: true
              out:
                reports: generated/reports
                queries: {types: generated/types, runtime: generated/runtime}
    `)
    expect(config.sql.codegen?.typescript?.queries.zod).toBe(true)
  })

  it('rejects column validation without validators, whatever the routes', () => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        types:
          jsonSchemas:
            Payload: {schema: true}
        sql:
          codegen:
            typescript:
              mappings:
                column:
                  public.events.payload: {jsonSchema: Payload, runtime: {validate: true}}
      `),
    ).toThrow(
      'at sql.codegen.typescript.mappings.column.public.events.payload.runtime.validate: Automatic JSON Schema validation requires jsonSchemas.runtime output',
    )
  })

  it.each([
    ['typescript', 'schema: {outDir: ""}', 'sql.codegen.typescript.schema.outDir'],
    ['typescript', 'jsonSchemas: {types: .}', 'sql.codegen.typescript.jsonSchemas.types'],
    ['typescript', 'jsonSchemas: {runtime: ./}', 'sql.codegen.typescript.jsonSchemas.runtime'],
    [
      'typescript',
      'queries: {out: {queries: {types: generated, runtime: a/..}}}',
      'sql.codegen.typescript.queries.out.queries.runtime',
    ],
    [
      'typescript',
      'expressions: {out: {expressions: {types: "", runtime: generated}}}',
      'sql.codegen.typescript.expressions.out.expressions.types',
    ],
    ['go', 'schema: {outDir: .}', 'sql.codegen.go.schema.outDir'],
    ['go', 'queries: {out: {queries: ""}}', 'sql.codegen.go.queries.out.queries'],
    [
      'go',
      'expressions: {out: {expressions: {outDir: "./."}}}',
      'sql.codegen.go.expressions.out.expressions.outDir',
    ],
    ['rust', 'schema: {outDir: ""}', 'sql.codegen.rust.schema.outDir'],
    ['rust', 'queries: {out: {queries: .}}', 'sql.codegen.rust.queries.out.queries'],
    ['rust', 'queries: {out: {queries: ../..}}', 'sql.codegen.rust.queries.out.queries'],
    [
      'rust',
      'expressions: {out: {expressions: ""}}',
      'sql.codegen.rust.expressions.out.expressions',
    ],
  ])('rejects a %s output path naming the project directory: %s', (target, option, path) => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            ${target}:
              ${option}
      `),
    ).toThrow(
      `at ${path}: An output path cannot be empty, the project directory or a directory holding it`,
    )
  })

  it.each(['self', 'super', 'crate', '_'])('rejects the Rust schema module name %s', (name) => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            rust:
              schema: {outDir: src/db, names: {billing: ${JSON.stringify(name)}}}
      `),
    ).toThrow(
      'at sql.codegen.rust.schema.names.billing: Rust schema module names cannot be self, super, crate or _',
    )
  })

  it('rejects missing migrations', () => {
    expect(() => parseConfigString(`sql: { paths: [] }`)).toThrow(
      'at migrations: Required, but missing',
    )
  })

  it('says a required key is missing beside the misspelling that stands for it', () => {
    let message = ''
    try {
      parseConfigString('migration: [{ tool: sql, paths: [migrations/*.sql] }]\n', 'pgsid.yaml')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toBe(
      [
        'Invalid config in pgsid.yaml:',
        '  at migrations: Required, but missing',
        "  at the top level: Unrecognized key(s) in object: 'migration'",
      ].join('\n'),
    )
    expect(() =>
      parseConfigString(
        'migrations: [{ tool: sql, paths: [s.sql] }]\nsql:\n  codegen:\n    go:\n      schema: {}\n',
      ),
    ).toThrow('at sql.codegen.go.schema.outDir: Required, but missing')
  })

  it('says how to write an empty object for a key without a value', () => {
    expect(() =>
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n',
      ),
    ).toThrow(
      'at sql.codegen.rust: Expected an object, but the key has no value; an empty object is written `rust: {}`',
    )
  })

  it('words an issue with the whole document without an empty key path', () => {
    let message = ''
    try {
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql: { paths: [q.sql] }\nwat: 1\n',
        'pgsid.yaml',
      )
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toBe(
      "Invalid config in pgsid.yaml:\n  at the top level: Unrecognized key(s) in object: 'wat'",
    )
  })

  it('names both config file names it looks for', () => {
    expect(() => findConfigPath('/nonexistent-pgsid-directory')).toThrow(
      'No pgsid.yaml or pgsid.yml found in /nonexistent-pgsid-directory',
    )
  })
})
