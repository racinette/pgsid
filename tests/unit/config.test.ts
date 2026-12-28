import { describe, it, expect } from 'vitest'
import { findConfigPath, parseConfigString } from '../../src/config/loader.js'

describe('config schema', () => {
  it('takes the file of an extension under its name, and the files of further declarations', () => {
    const stubs = (text: string) =>
      parseConfigString(`migrations: [{ tool: sql, paths: [m.sql] }]\nstubs: ${text}`).stubs
    expect(stubs('{ extensions: { vector: ./v.sql, "a-b": b.sql } }')).toEqual({
      extensions: { vector: './v.sql', 'a-b': 'b.sql' },
      schema: [],
    })
    expect(stubs('{ schema: [stubs/*.sql] }')).toEqual({ extensions: {}, schema: ['stubs/*.sql'] })
    expect(stubs('{}')).toEqual({ extensions: {}, schema: [] })
    for (const refused of [
      '{ other: {} }',
      '{ schema: stubs/a.sql }',
      '{ schema: [""] }',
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
    expect(cfg.jsonSchemas).toEqual([])
    expect(cfg.sql.searchPath).toEqual(['public'])
    expect(cfg.sql.analysis.nullability.materializedViews).toEqual({
      default: 'definition',
    })
  })

  it('parses every supported config section', () => {
    const cfg = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.up.sql, "!migrations/*_test.up.sql"] }]

      jsonSchemas: [schemas/*.json]

      stubs:
        schema: [stubs/schema/*.sql]

      sql:
        paths:
          - sql/queries/**/*.sql
        searchPath:
          - public
          - app
        analysis:
          nullability:
            materializedViews:
              default: conservative

        codegen:
          typescript:
            jsonSchemas:
              runtime: {outDir: generated/validation, validate: true}
            schema:
              outDir: packages/db-types/src/schema
            queries:
              out:
                sql/queries/reporting: packages/db-types/src/queries/reporting
                sql/queries/accounts:
                  types: packages/db-types/src/queries/accounts
                  runtime: apps/api/src/db/queries/accounts
          go:
            schema:
              outDir: internal/db
            queries:
              out:
                sql/queries: internal/db
    `)
    expect(cfg.migrations).toEqual([
      { tool: 'sql', paths: ['migrations/*.up.sql', '!migrations/*_test.up.sql'] },
    ])
    expect(cfg.jsonSchemas).toEqual(['schemas/*.json'])
    expect(cfg.stubs.schema).toEqual(['stubs/schema/*.sql'])
    expect(cfg.sql.paths).toEqual(['sql/queries/**/*.sql'])
    expect(cfg.sql.searchPath).toEqual(['public', 'app'])
    expect(cfg.sql.analysis.nullability.materializedViews).toEqual({
      default: 'conservative',
    })
    expect(cfg.sql.codegen?.typescript?.jsonSchemas.runtime?.validate).toBe(true)
    expect(cfg.sql.codegen?.typescript?.schema?.outDir).toBe('packages/db-types/src/schema')
    expect(cfg.sql.codegen?.go).toMatchObject({
      schema: { outDir: 'internal/db' },
      queries: {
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
    expect(cfg.sql.codegen?.typescript?.jsonSchemas).toEqual({})
  })

  it.each([
    ['typescript', 'mappings: {}'],
    ['go', 'mappings: {}'],
    ['rust', 'mappings: {}'],
    ['go', 'package: db'],
    ['typescript', 'queries: { exclude: [a.sql] }'],
    ['go', 'queries: { exclude: [a.sql] }'],
  ])('has no %s key %s', (target, option) => {
    expect(() =>
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        sql:
          codegen:
            ${target}:
              ${option}
      `),
    ).toThrow('Unrecognized key')
  })

  it.each([
    'types: { jsonSchemas: {} }',
    'jsonSchemas: { Payload: { file: payload.json } }',
    'sql: { typecheck: { plpgsql: false } }',
    'sql: { analysis: { nullability: { materializedViews: { overrides: {} } } } }',
  ])('leaves what is said of one object to the SQL: %s', (section) => {
    expect(() =>
      parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]\n${section}`),
    ).toThrow(/Unrecognized key|jsonSchemas/u)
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
      queries: { out: {} },
      expressions: { out: {} },
    })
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
