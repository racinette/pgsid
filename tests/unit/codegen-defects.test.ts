import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { renderRustExpressionModule } from '../../src/codegen/rust/expression.js'
import { GeneratedRustNameCollisionError } from '../../src/codegen/rust/names.js'
import { UnsupportedRustTypeError } from '../../src/codegen/rust/type-mapping.js'
import { createRustCodegenTarget } from '../../src/codegen/rust/target.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { buildProject } from '../../src/project-runtime.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'

// The schema generators and the Rust expression generator report what the configuration or an
// entry asks for that generated code cannot have (a name two sources generate, array dimensions on
// a value that is no array, a type a target has no mapping for) as a diagnostic. Any other failure
// on the way is a defect, which fails the generation. A defect is injected where a type is
// resolved, for one column or type at a time.
const injected = vi.hoisted(() => ({
  defect: new Error('defect while resolving a column type'),
  columns: new Set<string>(),
  rustTypes: new Map<string, Error>(),
  jsonSchemas: false,
  names: null as Error | null,
  builtins: new Set<string>(),
}))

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
  parseConfigString(`schema: schema.sql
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
  parseConfigString(`schema: schema.sql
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
    parseConfigString(`schema: schema.sql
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
        code: 'rust-codegen',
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
      parseConfigString(`schema: schema.sql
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
  const config = parseConfigString(`schema: schema.sql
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
      `schema: schema.sql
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
