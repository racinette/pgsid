import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comparableStates } from '../../src/catalog/diff.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { go, printGoFile, type GoExpression } from '../../src/codegen/go/ast.js'
import { createGoTypeContext, resolveGoPgType } from '../../src/codegen/go/type-mapping.js'
import { printRustType } from '../../src/codegen/rust/ast.js'
import { resolveRustType } from '../../src/codegen/rust/type-mapping.js'
import { builtinExternalTypes } from '../../src/codegen/shared/external-types.js'
import { resolveTypescriptPgType } from '../../src/codegen/typescript/type-mapping.js'
import { printNode } from '../../src/codegen/typescript/ast.js'
import { parseConfigString } from '../../src/config/loader.js'
import { shippedExtensions } from '../../src/postgres/shipped-extensions.js'
import { buildProject, ProjectSchemaError } from '../../src/project-runtime.js'

const config = parseConfigString('migrations: [{ tool: sql, paths: [schema.sql] }]\n')
const goContext = createGoTypeContext('example.com/app/schema', config)
const goText = (type: GoExpression): string =>
  /^type Held (.*)$/mu.exec(
    printGoFile({ package: 'held', imports: [], declarations: [go.type('Held', type)] }),
  )![1]!
const migration = `CREATE SCHEMA ext;
CREATE EXTENSION citext;
CREATE EXTENSION seg SCHEMA ext;
CREATE EXTENSION cube SCHEMA pg_catalog;
`

describe('the base types pgsid knows nothing of', () => {
  let pg: PGlite
  let catalog: CatalogSnapshot
  const types = (type: string) => ({
    typescript: printNode(resolveTypescriptPgType(type, config, catalog).type),
    go: goText(resolveGoPgType(type, config, catalog, undefined, goContext).type),
    rust: printRustType(resolveRustType(type, catalog, { depth: 0 })),
  })

  beforeAll(async () => {
    pg = await PGlite.create({ extensions: await shippedExtensions([Buffer.from(migration)]) })
    await pg.exec(migration)
    catalog = await snapshotCatalog(pg)
  }, 120_000)
  afterAll(async () => {
    await pg?.close()
  })

  it('reads those of the extensions, wherever they are', () => {
    expect(catalog.externalTypes!.map(({ oid: _, ...type }) => type)).toEqual([
      { schema: 'ext', name: 'seg', binaryOutput: false, delimiter: ',' },
      { schema: 'pg_catalog', name: 'cube', binaryOutput: true, delimiter: ',' },
      { schema: 'public', name: 'citext', binaryOutput: true, delimiter: ',' },
    ])
    expect(comparableStates(catalog).get('ext.seg')).toMatchObject({ binaryOutput: false })
  })

  it('gives every base type of the server a type of its own', async () => {
    const { rows } = await pg.query<{ name: string; send: boolean }>(
      `SELECT t.typname AS name, t.typsend <> 0 AS send FROM pg_type t
       WHERE t.typtype = 'b' AND t.typnamespace = 'pg_catalog'::regnamespace AND t.oid < 16384
         AND NOT EXISTS (SELECT 1 FROM pg_type item WHERE item.typarray = t.oid)
       ORDER BY t.typname COLLATE "C"`,
    )
    expect(rows.length).toBeGreaterThan(60)
    const texts = ['bpchar', 'name', 'text', 'varchar']
    for (const { name } of rows) {
      const { typescript, go, rust } = types(name)
      for (const type of [typescript, go, rust]) expect([name, type]).not.toEqual([name, 'any'])
      expect([name, typescript]).not.toEqual([name, 'unknown'])
      expect([name, typescript === 'string', go === 'string', rust.endsWith('String')]).toEqual([
        name,
        ...Array.from({ length: 3 }, () => texts.includes(name)),
      ])
    }
    for (const { name, binaryOutput } of builtinExternalTypes)
      expect(rows).toContainEqual({ name, send: binaryOutput })
  })

  it('names each by its schema and its name', () => {
    expect(['public.citext', 'ext.seg', 'cube', 'pg_node_tree'].map(types)).toMatchInlineSnapshot(`
      [
        {
          "go": "public.Citext",
          "rust": "public::Citext",
          "typescript": "_PgsidPg.External<"public.citext">",
        },
        {
          "go": "ext.Seg",
          "rust": "ext::Seg",
          "typescript": "_PgsidPg.External<"ext.seg">",
        },
        {
          "go": "pg_catalog.Cube",
          "rust": "pg_catalog::Cube",
          "typescript": "_PgsidPg.External<"cube">",
        },
        {
          "go": "pgsid.PgNodeTree",
          "rust": "::pgsid::PgNodeTree",
          "typescript": "_PgsidPg.External<"pg_node_tree">",
        },
      ]
    `)
  })

  it('gives an array of one its container', () => {
    expect(types('public.citext[]')).toMatchInlineSnapshot(`
      {
        "go": "pgsid.Array1[public.Citext]",
        "rust": "::pgsid::PgArray<public::Citext, 1>",
        "typescript": "_PgsidPg.PgArray<_PgsidPg.External<"public.citext">, 1>",
      }
    `)
  })
})

describe('the extensions of a project', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-extensions-'))
  })
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })
  const loaded = async (sql: string) => Object.keys(await shippedExtensions([Buffer.from(sql)]))

  it('loads those the migrations name', async () => {
    expect(await loaded('CREATE TABLE citext (id int);')).toEqual([])
    expect(await loaded('CREATE EXTENSION "uuid-ossp"; create extension CITEXT;')).toEqual([
      'citext',
      'uuid_ossp',
    ])
    expect(await loaded('CREATE EXTENSION earthdistance CASCADE;')).toEqual([
      'earthdistance',
      'cube',
    ])
  })

  it('tells that the analysis has not got one', async () => {
    await mkdir(join(root, 'migrations'))
    await writeFile(join(root, 'migrations/001.sql'), 'CREATE EXTENSION vector;\n')
    await writeFile(
      join(root, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql: { typecheck: { plpgsql: false } }\n',
    )
    const failure = await buildProject({ baseDirectory: root }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ProjectSchemaError)
    expect((failure as Error).message).toBe(
      'Could not apply migration "migrations/001.sql": extension "vector" is not available in the database pgsid analyzes a project with, which is PGlite with the extensions it is shipped with. Declare it by a stub in the configuration, stubs: { extensions: { vector: stubs/vector.sql } }, a file that pgsid stub vector --from <url> writes from a database that has it',
    )
  }, 120_000)
})
