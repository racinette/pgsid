import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeRuntimeDependency } from '../support/rust-crate.js'
import { PGlite } from '@electric-sql/pglite'
import { emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { renderRustExpressionModule } from '../../src/codegen/rust/expression.js'
import { GeneratedRustNameCollisionError } from '../../src/codegen/rust/names.js'
import { UnsupportedRustTypeError } from '../../src/codegen/rust/type-mapping.js'
import { createRustCodegenTarget } from '../../src/codegen/rust/target.js'
import { renderRustQueryModule } from '../../src/codegen/rust/query.js'
import { createGoCodegenTarget } from '../../src/codegen/go/target.js'
import { GeneratedGoNameCollisionError } from '../../src/codegen/go/names.js'
import { renderGoQueryArtifacts } from '../../src/codegen/go/query.js'
import { createGoTypeContext } from '../../src/codegen/go/type-mapping.js'
import { renderGoExpressionPackage } from '../../src/codegen/go/expression.js'
import { createTypescriptCodegenTarget } from '../../src/codegen/typescript/target.js'
import { renderTypescriptQueryArtifacts } from '../../src/codegen/typescript/query.js'
import { renderTypescriptExpressionArtifacts } from '../../src/codegen/typescript/expression.js'
import { UnsupportedJsonSchemaError } from '../../src/codegen/typescript/json-schema-validator.js'
import { InvalidTypeMappingError } from '../../src/codegen/shared/invalid-type-mapping.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { buildProject } from '../../src/project-runtime.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'

// The generators and the targets routing to them report what the configuration or an entry asks
// for that generated code cannot have (a name two sources generate, array dimensions on a value
// that is no array, a type a target has no mapping for) as a diagnostic. Any other failure on the
// way is a defect, which fails the generation. A defect is injected where a type is resolved, for
// one column or type at a time, or in one named function.
const injected = vi.hoisted(() => {
  const state = {
    defect: new Error('defect while resolving a column type'),
    columns: new Set<string>(),
    rustTypes: new Map<string, Error>(),
    jsonSchemas: false,
    names: null as Error | null,
    builtins: new Set<string>(),
    pgTypes: new Map<string, Error>(),
    goNames: null as { kind: string; error: Error } | null,
    functions: new Map<string, Error>(),
  }
  return {
    ...state,
    // The original function, throwing what is injected under its name.
    failing:
      <A extends unknown[], R>(name: string, original: (...args: A) => R) =>
      (...args: A): R => {
        const failure = state.functions.get(name)
        if (failure) throw failure
        return original(...args)
      },
  }
})

vi.mock('../../src/codegen/typescript/type-mapping.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/codegen/typescript/type-mapping.js')>()
  return {
    ...original,
    resolveTypescriptColumnType: (
      ...args: Parameters<typeof original.resolveTypescriptColumnType>
    ) => {
      if (injected.columns.has(args[2].name)) throw injected.defect
      return original.resolveTypescriptColumnType(...args)
    },
    resolveTypescriptPgType: (...args: Parameters<typeof original.resolveTypescriptPgType>) => {
      const failure = injected.pgTypes.get(args[0])
      if (failure) throw failure
      return original.resolveTypescriptPgType(...args)
    },
  }
})
vi.mock('../../src/codegen/typescript/jsonschemas.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/codegen/typescript/jsonschemas.js')>()
  return {
    ...original,
    createTypescriptJsonSchemaGraphs: (
      ...args: Parameters<typeof original.createTypescriptJsonSchemaGraphs>
    ) => {
      if (injected.jsonSchemas) throw injected.defect
      return original.createTypescriptJsonSchemaGraphs(...args)
    },
    renderTypescriptJsonSchemaArtifacts: injected.failing(
      'renderTypescriptJsonSchemaArtifacts',
      original.renderTypescriptJsonSchemaArtifacts,
    ),
  }
})
vi.mock('../../src/codegen/typescript/json-schema-validator.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/codegen/typescript/json-schema-validator.js')>()
  return {
    ...original,
    typescriptJsonSchemaLineageValidatorDeclaration: injected.failing(
      'typescriptJsonSchemaLineageValidatorDeclaration',
      original.typescriptJsonSchemaLineageValidatorDeclaration,
    ),
  }
})
vi.mock('../../src/codegen/typescript/query.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/typescript/query.js')>()
  return {
    ...original,
    encodeExpression: injected.failing('encodeExpression', original.encodeExpression),
  }
})
vi.mock('../../src/codegen/go/type-mapping.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/type-mapping.js')>()
  return {
    ...original,
    resolveGoColumnType: (...args: Parameters<typeof original.resolveGoColumnType>) => {
      if (injected.columns.has(args[2].name)) throw injected.defect
      return original.resolveGoColumnType(...args)
    },
    resolveGoPgType: (...args: Parameters<typeof original.resolveGoPgType>) => {
      const failure = injected.pgTypes.get(args[0])
      if (failure) throw failure
      return original.resolveGoPgType(...args)
    },
  }
})
vi.mock('../../src/codegen/go/names.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/names.js')>()
  return {
    ...original,
    assertUniqueGoNames: (...args: Parameters<typeof original.assertUniqueGoNames>) => {
      if (injected.goNames?.kind === args[1]) throw injected.goNames.error
      return original.assertUniqueGoNames(...args)
    },
  }
})
vi.mock('../../src/codegen/go/imports.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/imports.js')>()
  return {
    ...original,
    normalizeGoImports: injected.failing('normalizeGoImports', original.normalizeGoImports),
  }
})
vi.mock('../../src/codegen/go/evaluator.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/evaluator.js')>()
  return {
    ...original,
    renderGoEvaluators: injected.failing('renderGoEvaluators', original.renderGoEvaluators),
  }
})
vi.mock('../../src/codegen/go/executor.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/executor.js')>()
  return {
    ...original,
    renderGoExecutorInterface: injected.failing(
      'renderGoExecutorInterface',
      original.renderGoExecutorInterface,
    ),
  }
})
vi.mock('../../src/codegen/rust/ast.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/rust/ast.js')>()
  return {
    ...original,
    printRustFile: injected.failing('printRustFile', original.printRustFile),
  }
})
vi.mock('../../src/codegen/rust/type-mapping.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/rust/type-mapping.js')>()
  return {
    ...original,
    resolveRustColumnType: (...args: Parameters<typeof original.resolveRustColumnType>) => {
      const failure = injected.rustTypes.get(args[0].typeName)
      if (failure) throw failure
      return original.resolveRustColumnType(...args)
    },
  }
})

vi.mock('../../src/codegen/rust/names.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/rust/names.js')>()
  return {
    ...original,
    assertUniqueRustNames: (...args: Parameters<typeof original.assertUniqueRustNames>) => {
      if (injected.names) throw injected.names
      return original.assertUniqueRustNames(...args)
    },
  }
})
vi.mock('../../src/postgres/builtins/inventory.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/postgres/builtins/inventory.js')>()
  return {
    ...original,
    builtinCallable: (signature: string) => {
      if (injected.builtins.has(signature)) throw injected.defect
      return original.builtinCallable(signature)
    },
  }
})

let pg: PGlite
let catalog: CatalogSnapshot
let colliding: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`
    CREATE TABLE notes (id integer, body text, payload jsonb, amount numeric);
  `)
  catalog = await snapshotCatalog(pg)
  await pg.exec(`
    CREATE TABLE "line item" (id integer);
    CREATE TABLE line_item (id integer);
    CREATE TABLE pairs ("a b" integer, a_b integer);
  `)
  colliding = await snapshotCatalog(pg)
}, 60_000)

afterAll(async () => {
  await pg.close()
})

const withDefect =
  <T>(column: string, generate: () => T) =>
  (): T => {
    injected.columns.add(column)
    try {
      return generate()
    } finally {
      injected.columns.delete(column)
    }
  }

const typescriptConfig = (mappings = '') =>
  parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Payload: {schema: {type: object}}
    PAYLOAD: {schema: {type: object}}
sql:
  codegen:
    typescript:
      schema: {outDir: generated}
${mappings}`)
const typescript = (snapshot: CatalogSnapshot, mappings = '') =>
  renderTypescriptSchemaArtifacts(
    snapshot,
    typescriptConfig(mappings),
    { Payload: { type: 'object' }, PAYLOAD: { type: 'object' } },
    '/generated',
  )

const goConfig = (mappings = '') =>
  parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    go:
      schema: {outDir: generated}
${mappings}`)
const go = (snapshot: CatalogSnapshot, mappings = '') =>
  renderGoSchemaArtifacts(
    snapshot,
    goConfig(mappings),
    {},
    '/generated',
    'example.com/app/generated',
  )

const rust = (snapshot: CatalogSnapshot) =>
  createRustCodegenTarget(
    parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    rust:
      schema: {outDir: src/db, module: crate::db}
`),
    { baseDirectory: '/project', key: 'rust' },
  )!.renderSchema!({ catalog: snapshot, relations: {} })

const codes = (result: { diagnostics: readonly { code: string; severity: string }[] }) =>
  result.diagnostics.filter((item) => item.severity === 'error').map((item) => item.code)

describe('the TypeScript schema generator', () => {
  it('generates the fixture', () => {
    expect(typescript(catalog).diagnostics).toEqual([])
  })

  it('reports generated names that collide and array dimensions on a value that is no array', () => {
    expect(codes(typescript(colliding))).toEqual(['generated-name-collision'])
    const dimensioned = typescript(
      catalog,
      `      mappings:
        column:
          public.notes.body: {dimensions: 2}
`,
    )
    expect(dimensioned.diagnostics).toEqual([
      expect.objectContaining({
        code: 'invalid-type-mapping',
        message: expect.stringContaining('requires a PostgreSQL array'),
      }),
    ])
  })

  it('reports JSON Schema files that collide', () => {
    const result = typescript(
      catalog,
      `      mappings:
        column:
          public.notes.payload: {jsonSchema: Payload}
          public.notes.body: {jsonSchema: PAYLOAD}
`,
    )
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'invalid-type-mapping',
        message: expect.stringContaining('filenames collide'),
      }),
    ])
  })

  it("fails on a defect met resolving a column's type", () => {
    expect(withDefect('body', () => typescript(catalog))).toThrow(injected.defect)
  })

  it('fails on a defect met reading the JSON Schemas', () => {
    injected.jsonSchemas = true
    try {
      expect(() => typescript(catalog)).toThrow(injected.defect)
    } finally {
      injected.jsonSchemas = false
    }
  })
})

describe('the Go schema generator', () => {
  it('generates the fixture', () => {
    expect(go(catalog).diagnostics).toEqual([])
  })

  it('reports generated names that collide and array dimensions on a value that is no array', () => {
    expect(codes(go(colliding))).toEqual(['generated-name-collision'])
    const dimensioned = go(
      catalog,
      `      mappings:
        column:
          public.notes.body: {dimensions: 2}
`,
    )
    expect(dimensioned.diagnostics).toEqual([
      expect.objectContaining({
        code: 'invalid-type-mapping',
        message: expect.stringContaining('requires a PostgreSQL array'),
      }),
    ])
  })

  it("fails on a defect met resolving a column's type", () => {
    expect(withDefect('body', () => go(catalog))).toThrow(injected.defect)
  })
})

describe('the Rust schema generator', () => {
  it('generates the fixture', () => {
    expect(rust(catalog).diagnostics).toEqual([])
  })

  it('reports generated names that collide and a type it has no mapping for', () => {
    expect(rust(colliding).diagnostics).toEqual([
      expect.objectContaining({
        code: 'generated-name-collision',
        message: expect.stringContaining('both generate'),
      }),
    ])
    injected.rustTypes.set('numeric', new UnsupportedRustTypeError('no mapping for numeric'))
    try {
      expect(rust(catalog).diagnostics).toEqual([
        expect.objectContaining({ code: 'rust-codegen', message: 'no mapping for numeric' }),
      ])
    } finally {
      injected.rustTypes.clear()
    }
  })

  it.each([
    ['pgsid', ''],
    ['PGSID', ''],
    ['billing', ', names: {billing: pgsid}'],
  ])('reports a schema %s whose module would be the values module', (schema, names) => {
    const target = createRustCodegenTarget(
      parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    rust:
      schema: {outDir: src/db, module: crate::db${names}}
`),
      { baseDirectory: '/project', key: 'rust' },
    )!
    const catalog = {
      ...emptyCatalogSnapshot(),
      enums: [{ schema, name: 'mood', values: ['sad', 'ok'] }],
    } as CatalogSnapshot
    expect(target.renderSchema!({ catalog, relations: {} })).toEqual({
      artifacts: [],
      diagnostics: [
        {
          code: 'generated-name-collision',
          severity: 'error',
          queryId: '<schema>',
          message: `Database schema ${JSON.stringify(schema)} generates Rust module pgsid, which holds the generated values; set a sql.codegen.rust.schema.names override`,
        },
      ],
    })
  })

  it("fails on a defect met resolving a column's type", () => {
    injected.rustTypes.set('numeric', injected.defect)
    try {
      expect(() => rust(catalog)).toThrow(injected.defect)
    } finally {
      injected.rustTypes.clear()
    }
  })

  it('reports a schema tree in no crate it can find, without a module path', () => {
    const target = createRustCodegenTarget(
      parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    rust:
      schema: {outDir: src/db}
      queries: {out: {queries: src/queries}}
`),
      { baseDirectory: '/nonexistent-pgsid-project', key: 'rust', catalog },
    )!
    expect(target.renderQueries!([], { target: 'rust', outputs: [] })).toEqual({
      artifacts: [],
      diagnostics: [
        expect.objectContaining({
          code: 'rust-codegen',
          message: expect.stringContaining('inside a crate source directory'),
        }),
      ],
    })
  })
})

describe('the Rust expression generator', () => {
  let root: string
  let analyses: QueryAnalysisItem[]
  const config = parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  codegen:
    rust:
      schema: {outDir: src/db, module: crate::db}
      expressions: {out: {expressions: src/expressions}}
`)
  const render = (entries: readonly QueryAnalysisItem[] = analyses) =>
    renderRustExpressionModule(entries, catalog, config, ['crate', 'db'])

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-codegen-defects-'))
    await writeRuntimeDependency(root)
    await mkdir(join(root, 'expressions'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE TABLE notes (id integer, body text, payload jsonb, amount numeric);\n',
    )
    await writeFile(
      join(root, 'expressions/values.sql'),
      [
        '-- name: Sum\nSELECT @a::integer + @b::integer AS value;',
        '-- name: Flat\n-- dimensions: value 2\nSELECT @a::integer AS value;',
      ].join('\n') + '\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
`,
    )
    const built = await buildProject({ baseDirectory: root })
    analyses = Object.values(built.state.queryAnalysis.analyses)
  }, 120_000)
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const entry = (name: string) => analyses.filter((item) => item.query.name === name)

  it('generates an entry', () => {
    expect(entry('Sum')).toHaveLength(1)
    expect(render(entry('Sum')).diagnostics).toEqual([])
  })

  it('reports generated names that collide and array dimensions on a value that is no array', () => {
    injected.names = new GeneratedRustNameCollisionError('names collide')
    try {
      expect(render(entry('Sum')).diagnostics).toEqual([
        expect.objectContaining({ code: 'generated-name-collision', message: 'names collide' }),
      ])
    } finally {
      injected.names = null
    }
    expect(render(entry('Flat')).diagnostics).toEqual([
      expect.objectContaining({
        code: 'invalid-type-mapping',
        message: expect.stringContaining('requires a PostgreSQL array'),
      }),
    ])
  })

  it('fails on a defect met checking its names', () => {
    injected.names = injected.defect
    try {
      expect(() => render(entry('Sum'))).toThrow(injected.defect)
    } finally {
      injected.names = null
    }
  })

  it("fails on a defect met resolving a parameter's type", () => {
    injected.rustTypes.set('integer', injected.defect)
    try {
      expect(() => render(entry('Sum'))).toThrow(injected.defect)
    } finally {
      injected.rustTypes.clear()
    }
  })

  it("fails on a defect met looking up the function that reads a parameter's bytes", () => {
    const receive = entry('Sum')[0]!.description!.types!.find(
      (type) => type.name === 'pg_catalog.int4',
    )!.receive!
    injected.builtins.add(receive)
    try {
      expect(() => render(entry('Sum'))).toThrow(injected.defect)
    } finally {
      injected.builtins.clear()
    }
  })
})

describe('the query and expression generators and their targets', () => {
  let root: string
  let queries: QueryAnalysisItem[]
  let expressions: QueryAnalysisItem[]
  const schemas = { Payload: { type: 'object' as const } }
  const config = parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Payload: {schema: {type: object}}
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  codegen:
    typescript:
      mappings:
        column:
          public.notes.payload: {jsonSchema: Payload}
      queries: {out: {queries: {types: gen/ts/types, runtime: gen/ts/runtime}}}
      expressions: {out: {expressions: {types: gen/ts/etypes, runtime: gen/ts/eruntime}}}
    go:
      queries: {out: {queries: {outDir: gen/go/queries, importPath: example.com/app/queries}}}
      expressions:
        out: {expressions: {outDir: gen/go/expressions, importPath: example.com/app/expressions}}
    rust:
      schema: {outDir: src/db, module: crate::db}
`)

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-codegen-defects-'))
    await writeRuntimeDependency(root)
    await mkdir(join(root, 'queries'))
    await mkdir(join(root, 'expressions'))
    await writeFile(
      join(root, 'schema.sql'),
      'CREATE TABLE notes (id integer, body text, payload jsonb, amount numeric);\n',
    )
    await writeFile(
      join(root, 'queries/notes.sql'),
      [
        '-- name: NoteBody :one\nSELECT body FROM notes WHERE id = @id;',
        '-- name: NotePayload :many\nSELECT payload FROM notes WHERE id = @id;',
      ].join('\n\n') + '\n',
    )
    await writeFile(
      join(root, 'expressions/values.sql'),
      '-- name: Sum\nSELECT @a::integer + @b::integer AS value;\n',
    )
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
`,
    )
    const built = await buildProject({ baseDirectory: root })
    const analyses = Object.values(built.state.queryAnalysis.analyses)
    queries = analyses.filter((item) => item.query.path.startsWith('queries/'))
    expressions = analyses.filter((item) => item.query.path.startsWith('expressions/'))
  }, 120_000)
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  // Runs the generation with a failure injected and cleared after.
  const injecting =
    <T>(inject: () => void, generate: () => T) =>
    (): T => {
      inject()
      try {
        return generate()
      } finally {
        injected.pgTypes.clear()
        injected.functions.clear()
        injected.rustTypes.clear()
        injected.goNames = null
        injected.names = null
        injected.jsonSchemas = false
      }
    }
  const pgType = (error: Error) => () => injected.pgTypes.set('integer', error)
  const fn = (name: string, error: Error) => () => injected.functions.set(name, error)
  const errors = (result: { diagnostics: readonly { code: string; severity: string }[] }) =>
    codes(result)

  describe('TypeScript', () => {
    const target = (overrides = config) =>
      createTypescriptCodegenTarget(overrides, schemas, {
        baseDirectory: root,
        key: 'typescript',
        catalog,
      })!
    const renderQueries = () => {
      const generator = target()
      return generator.renderQueries(queries, generator.routeQuery('queries/notes.sql')!)
    }
    const renderExpressions = () => {
      const generator = target()
      return generator.renderExpressions!(
        expressions,
        generator.routeExpression!('expressions/values.sql')!,
      )
    }
    const renderExpression = () =>
      renderTypescriptExpressionArtifacts(expressions[0]!, config, {
        catalog,
        typesModuleSpecifier: './types.js',
        queryableModuleSpecifier: './queryable.js',
        numericModuleSpecifier: './numeric.js',
        checkRustModuleSpecifier: './evaluator/checks.js',
      })
    const shared = parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Payload: {schema: {type: object}}
sql:
  paths: [queries/*.sql]
  codegen:
    typescript:
      mappings:
        column:
          public.notes.payload: {jsonSchema: Payload}
      jsonSchemas: {types: gen/ts/jsonschemas}
      queries: {out: {queries: {types: gen/ts/types, runtime: gen/ts/runtime}}}
`)

    it('generates the entries', () => {
      expect(errors(renderQueries())).toEqual([])
      expect(errors(renderExpressions())).toEqual([])
      expect(errors(target(shared).renderSupport!())).toEqual([])
    })

    it('reports a type mapping it cannot satisfy and a JSON Schema its validators do not take', () => {
      expect(
        errors(injecting(pgType(new InvalidTypeMappingError('unmapped')), renderQueries)()),
      ).toContain('invalid-type-mapping')
      expect(
        errors(injecting(pgType(new InvalidTypeMappingError('unmapped')), renderExpressions)()),
      ).toEqual(['invalid-type-mapping'])
      expect(
        errors(
          injecting(
            fn(
              'typescriptJsonSchemaLineageValidatorDeclaration',
              new UnsupportedJsonSchemaError('pattern'),
            ),
            renderQueries,
          )(),
        ),
      ).toEqual(['json-schema-validator'])
      expect(
        errors(
          injecting(
            fn('renderTypescriptJsonSchemaArtifacts', new UnsupportedJsonSchemaError('pattern')),
            () => target(shared).renderSupport!(),
          )(),
        ),
      ).toEqual(['invalid-type-mapping'])
    })

    it("fails on a defect met resolving a query's or an expression's parameter type", () => {
      expect(injecting(pgType(injected.defect), renderQueries)).toThrow(injected.defect)
      expect(
        injecting(pgType(injected.defect), () =>
          renderTypescriptQueryArtifacts(queries, config, schemas, { catalog }),
        ),
      ).toThrow(injected.defect)
      expect(injecting(pgType(injected.defect), renderExpressions)).toThrow(injected.defect)
    })

    it('fails on a defect met building a JSON Schema validator or reading the JSON Schemas', () => {
      expect(
        injecting(fn('typescriptJsonSchemaLineageValidatorDeclaration', injected.defect), () =>
          renderTypescriptQueryArtifacts(queries, config, schemas, {
            catalog,
            emitRuntime: true,
          }),
        ),
      ).toThrow(injected.defect)
      expect(
        injecting(() => {
          injected.jsonSchemas = true
        }, renderQueries),
      ).toThrow(injected.defect)
      expect(
        injecting(fn('renderTypescriptJsonSchemaArtifacts', injected.defect), () =>
          target(shared).renderSupport!(),
        ),
      ).toThrow(injected.defect)
    })

    it("fails on a defect met encoding an expression's input", () => {
      expect(renderExpression().diagnostics).toEqual([])
      expect(injecting(fn('encodeExpression', injected.defect), renderExpression)).toThrow(
        injected.defect,
      )
    })
  })

  describe('Go', () => {
    const target = (overrides = config) =>
      createGoCodegenTarget(overrides, schemas, { baseDirectory: root, key: 'go', catalog })!
    const renderQueries = () => {
      const generator = target()
      return generator.renderQueries(queries, generator.routeQuery('queries/notes.sql')!)
    }
    const renderExpressions = (overrides = config) => {
      const generator = target(overrides)
      return generator.renderExpressions!(
        expressions,
        generator.routeExpression!('expressions/values.sql')!,
      )
    }
    const renderPackage = () =>
      renderGoQueryArtifacts(
        queries,
        config,
        schemas,
        catalog,
        'queries',
        createGoTypeContext('example.com/app/schema', config, catalog),
      )
    const renderExpressionPackage = () =>
      renderGoExpressionPackage(expressions, config, catalog, {
        packageName: 'expressions',
        importPath: 'example.com/app/expressions',
        valueImportPath: 'example.com/app/expressions/pgsid',
        evaluator: { directory: '/evaluator', importPath: 'example.com/app/evaluator' },
        context: undefined,
      } as Parameters<typeof renderGoExpressionPackage>[3])
    const collision = (kind: string, error: Error) => () => {
      injected.goNames = { kind, error }
    }

    it('generates the entries', () => {
      expect(errors(renderQueries())).toEqual([])
      expect(errors(renderPackage())).toEqual([])
      expect(errors(renderExpressions())).toEqual([])
      expect(errors(target().renderSupport!())).toEqual([])
    })

    it('names query and expression packages after their directories, or after package', () => {
      // The package clauses of the files in the entry's own directory.
      const packages = (result: { artifacts: readonly { path: string; content: string }[] }) => [
        ...new Set(
          result.artifacts
            .filter((artifact) => /[/\\](?:notes|values)$/u.test(dirname(artifact.path)))
            .map((artifact) => /^package (\w+)$/mu.exec(artifact.content)?.[1]),
        ),
      ]
      const named = { ...config, sql: { ...config.sql, codegen: { ...config.sql.codegen } } }
      named.sql.codegen.go = { ...config.sql.codegen!.go!, package: 'db' }
      expect(packages(renderQueries())).toEqual(['notes'])
      expect(packages(renderExpressions())).toEqual(['values'])
      const generator = target(named)
      expect(
        packages(generator.renderQueries(queries, generator.routeQuery('queries/notes.sql')!)),
      ).toEqual(['db'])
      expect(packages(renderExpressions(named))).toEqual(['db'])
    })

    it('reports generated names that collide and a type mapping it cannot satisfy', () => {
      const names = new GeneratedGoNameCollisionError('names collide')
      expect(errors(injecting(collision('query', names), renderQueries)())).toEqual([
        'generated-name-collision',
      ])
      expect(errors(injecting(collision('query', names), renderPackage)())).toEqual([
        'generated-name-collision',
      ])
      expect(errors(injecting(collision('expression', names), renderExpressions)())).toEqual([
        'generated-name-collision',
      ])
      const unmapped = new InvalidTypeMappingError('unmapped')
      expect(errors(injecting(pgType(unmapped), renderQueries)())).toContain('invalid-type-mapping')
      expect(errors(injecting(pgType(unmapped), renderExpressions)())).toEqual([
        'invalid-type-mapping',
      ])
      expect(errors(injecting(fn('normalizeGoImports', unmapped), renderPackage)())).toEqual([
        'invalid-type-mapping',
      ])
    })

    it('reports an expression output in no module it can find', () => {
      const result = renderExpressions(
        parseConfigString(`migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  codegen:
    go:
      expressions: {out: {expressions: gen/go/expressions}}
`),
      )
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'go-import-path',
          queryId: 'gen/go/expressions',
          message: expect.stringContaining('No go.mod encloses this Go output'),
        }),
      ])
    })

    it('fails on a defect met checking its names', () => {
      expect(injecting(collision('query', injected.defect), renderQueries)).toThrow(injected.defect)
      expect(injecting(collision('query', injected.defect), renderPackage)).toThrow(injected.defect)
      expect(injecting(collision('expression', injected.defect), renderExpressions)).toThrow(
        injected.defect,
      )
      expect(injecting(collision('expression', injected.defect), renderExpressionPackage)).toThrow(
        injected.defect,
      )
    })

    it("fails on a defect met resolving a query's or an expression's parameter type", () => {
      expect(injecting(pgType(injected.defect), renderQueries)).toThrow(injected.defect)
      expect(injecting(pgType(injected.defect), renderPackage)).toThrow(injected.defect)
      expect(injecting(pgType(injected.defect), renderExpressions)).toThrow(injected.defect)
    })

    it('fails on a defect met printing a file, its support or its shared evaluator', () => {
      expect(injecting(fn('normalizeGoImports', injected.defect), renderPackage)).toThrow(
        injected.defect,
      )
      expect(
        injecting(fn('renderGoExecutorInterface', injected.defect), () =>
          target().renderSupport!(),
        ),
      ).toThrow(injected.defect)
      expect(
        injecting(fn('renderGoEvaluators', injected.defect), () => target().renderShared!([])),
      ).toThrow(injected.defect)
    })
  })

  describe('Rust', () => {
    const render = () => renderRustQueryModule(queries, catalog, config, ['crate', 'db'])

    it('generates the entries', () => {
      expect(render().diagnostics).toEqual([])
    })

    it('reports generated names that collide and a type it has no mapping for', () => {
      expect(
        errors(
          injecting(() => {
            injected.names = new GeneratedRustNameCollisionError('names collide')
          }, render)(),
        ),
      ).toEqual(['generated-name-collision'])
      expect(
        errors(
          injecting(
            () => injected.rustTypes.set('integer', new UnsupportedRustTypeError('no mapping')),
            render,
          )(),
        ),
      ).toContain('invalid-type-mapping')
    })

    it('fails on a defect met checking its names, resolving a type or printing the module', () => {
      expect(
        injecting(() => {
          injected.names = injected.defect
        }, render),
      ).toThrow(injected.defect)
      expect(injecting(() => injected.rustTypes.set('integer', injected.defect), render)).toThrow(
        injected.defect,
      )
      expect(injecting(fn('printRustFile', injected.defect), render)).toThrow(injected.defect)
    })
  })
})
