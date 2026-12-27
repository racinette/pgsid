import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { GoValuePackageError, resolveGoPgType } from '../../src/codegen/go/type-mapping.js'
import { builtinExternalTypes } from '../../src/codegen/shared/external-types.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRuntimeDependency, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

// Every type reaches every path that names a generated type: a table's column, an array of it and
// a domain over it, each read by a CHECK, written by INSERT and UPDATE, returned by RETURNING and
// SELECT, given to and returned by a query of its own and by expressions, with every array of
// several dimension counts and every JSON column bound to a JSON Schema. Each target builds what it
// generates with and without the outputs its types may come from.

// The built-in types whose Go value the pgsid value package declares: those the Go type mapping
// cannot name without that package's import path.
const goValuePackageTypes = async (): Promise<string[]> => {
  const db = await PGlite.create()
  try {
    const { rows } = await db.query<{ name: string }>(
      `SELECT format_type(oid, NULL) AS name FROM pg_type
       WHERE typnamespace = 'pg_catalog'::regnamespace AND typtype IN ('b', 'r', 'm')
         AND typisdefined AND typname <> ALL ($1) AND NOT (typelem <> 0 AND typsubscript = 'array_subscript_handler'::regproc)
       ORDER BY 1`,
      // No text is a value of these, and most have no type of arrays.
      [builtinExternalTypes.map(({ name }) => name)],
    )
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
    )
    return rows
      .map((row) => row.name)
      .filter((name) => {
        try {
          resolveGoPgType(name, config)
          return false
        } catch (error) {
          if (error instanceof GoValuePackageError) return true
          throw error
        }
      })
  } finally {
    await db.close()
  }
}

// Types the catalog declares, whose Go type a schema package would declare: an enum, a composite
// and a range with its multirange.
const declared = `CREATE TYPE mood AS ENUM ('a', 'b');
CREATE TYPE pair AS (l integer, r date);
CREATE TYPE floatrange AS RANGE (subtype = float8);
`
const declaredTypes = ['mood', 'pair', 'floatrange', 'floatmultirange']

interface Project {
  schema: string
  queries: string
  // One file per type, so that an expression a target refuses leaves the others.
  expressions: Map<string, string>
  arrays: string[]
  jsons: string[]
}

const project = (types: readonly string[]): Project => {
  const columns: string[] = []
  let schema = declared
  types.forEach((type, index) => {
    schema += `CREATE DOMAIN d${index} AS ${type} CHECK (VALUE::text <> '');\n`
    columns.push(
      `c${index} ${type} CHECK (c${index}::text <> '')`,
      `a${index} ${type}[] CHECK (a${index}::text <> '')`,
      `e${index} d${index}`,
    )
  })
  const names = types.flatMap((_, index) => [`c${index}`, `a${index}`, `e${index}`])
  const values = `(@id, ${names.map((name) => `@${name}`).join(', ')})`
  // Table m has the same columns as t, its arrays and JSON columns mapped; a query a mapping fails
  // leaves t's.
  let queries = ''
  for (const table of ['t', 'm']) {
    schema += `CREATE TABLE ${table} (id integer PRIMARY KEY, ${columns.join(', ')});\n`
    queries += `-- name: Insert_${table} :exec
INSERT INTO ${table} (id, ${names.join(', ')}) VALUES ${values};

-- name: InsertReturning_${table} :one
INSERT INTO ${table} (id, ${names.join(', ')}) VALUES ${values} RETURNING *;

-- name: Update_${table} :exec
UPDATE ${table} SET ${names.map((name) => `${name} = @${name}`).join(', ')} WHERE id = @id;

-- name: Select_${table} :many
SELECT * FROM ${table};

`
  }
  const expressions = new Map<string, string>()
  types.forEach((type, index) => {
    queries += `
-- name: Echo${index} :one
-- dimensions: @w [1, 2]
-- dimensions: w [1, 2]
SELECT @v::${type} AS v, @w::${type}[] AS w, @x::d${index} AS x;
`
    expressions.set(
      `e${index}.sql`,
      `-- name: Expr${index}
SELECT @v::${type};

-- name: ExprArray${index}
-- dimensions: @v [1, 2]
SELECT @v::${type}[];

-- name: ExprDomain${index}
SELECT @v::d${index};
`,
    )
  })
  return {
    schema,
    queries,
    expressions,
    arrays: types.map((_, index) => `public.m.a${index}`),
    jsons: types.flatMap((type, index) =>
      type === 'json' || type === 'jsonb' ? [`public.m.c${index}`] : [],
    ),
  }
}

const config = (
  input: Project,
  target: string,
  codegen: string,
): string => `migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Doc:
      schema: { type: object, properties: { n: { type: integer } } }
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    ${target}:
      mappings:
        column:
${input.arrays.map((column) => `          ${column}: { dimensions: [1, 2] }\n`).join('')}${
  target === 'rust'
    ? ''
    : input.jsons.map((column) => `          ${column}: { jsonSchema: Doc }\n`).join('')
}${codegen}`

// An expression of a regclass parameter alone, whose text the server reads as a relation's name through
// its catalog, is refused, and in TypeScript one of a domain over it. The project is left without its file.
const withoutRegclass = async (directory: string, refused: readonly string[]): Promise<void> => {
  const checked = await buildProject({ baseDirectory: directory, write: false })
  const index = types.indexOf('regclass')
  expect(
    checked.state.diagnostics.flatMap((item) =>
      item.source === 'codegen' && item.diagnostic.code === 'expression-unsupported'
        ? [item.queryId]
        : [],
    ),
  ).toEqual(refused.map((name) => `expressions/e${index}.sql#${name}${index}`))
  await rm(join(directory, `expressions/e${index}.sql`))
}

const writeProject = async (directory: string, input: Project, yaml: string): Promise<void> => {
  await mkdir(join(directory, 'queries'), { recursive: true })
  await mkdir(join(directory, 'expressions'), { recursive: true })
  await writeFile(join(directory, 'schema.sql'), input.schema)
  await writeFile(join(directory, 'queries/q.sql'), input.queries)
  for (const [name, text] of input.expressions)
    await writeFile(join(directory, 'expressions', name), text)
  await writeFile(join(directory, 'pgsid.yaml'), yaml)
}

const run = (command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) =>
  promisify(execFile)(command, [...args], {
    cwd,
    env: { ...process.env, ...env },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${command} failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })

let root: string
let types: string[]

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-generated-type-paths-'))
  types = [...(await goValuePackageTypes()), ...declaredTypes]
}, 120_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it('finds the Go value package types in the type mapping', () => {
  expect(types).toEqual(expect.arrayContaining(['date', 'jsonb', 'numeric', 'int4range']))
})

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

describe.each([{ schema: true }, { schema: false }])(
  'Go with schema output $schema',
  ({ schema }) => {
    it('generates code that builds', async () => {
      const directory = join(root, `go-${schema}`)
      const input = project(types)
      await writeProject(
        directory,
        input,
        config(
          input,
          'go',
          `${schema ? '      schema: { outDir: go/schema }\n' : ''}      queries:
        out:
          queries: go/queries
      expressions:
        out:
          expressions: go/expressions
`,
        ),
      )
      await writeGoModule(directory, 'example.com/pgsid-generated-type-paths')
      await withoutRegclass(directory, ['Expr'])
      const built = await buildProject({ baseDirectory: directory })
      expect(built.state.diagnostics).toEqual([])
      await run(goBinary, ['vet', '-mod=readonly', './...'], directory, {
        GOTOOLCHAIN: 'local',
        GOPROXY: 'off',
      })
    }, 900_000)
  },
)

describe.each([
  { schema: true, runtime: true },
  { schema: true, runtime: false },
  { schema: false, runtime: true },
  { schema: false, runtime: false },
])('TypeScript with schema output $schema and query runtime $runtime', ({ schema, runtime }) => {
  it('generates code that type-checks', async () => {
    const directory = join(root, `typescript-${schema}-${runtime}`)
    const input = project(types)
    await writeProject(
      directory,
      input,
      config(
        input,
        'typescript',
        `${schema ? '      schema: { outDir: ts/schema }\n' : ''}      queries:
        out:
          queries: ${runtime ? '{ types: ts/types/queries, runtime: ts/runtime/queries }' : 'ts/types/queries'}
      expressions:
        out:
          expressions: { types: ts/types/expressions, runtime: ts/runtime/expressions }
`,
      ),
    )
    await writeFile(join(directory, 'package.json'), '{ "type": "module" }\n')
    await symlink(resolve('node_modules'), join(directory, 'node_modules'))
    await withoutRegclass(directory, ['Expr', 'ExprDomain'])
    const built = await buildProject({ baseDirectory: directory })
    // Each query that exchanges money is noted.
    expect(
      built.state.diagnostics.filter(({ diagnostic }) => diagnostic.code !== 'money-locale'),
    ).toEqual([])
    const files = (await readdir(join(directory, 'ts'), { recursive: true }))
      .filter((file) => file.endsWith('.ts'))
      .map((file) => join(directory, 'ts', file))
    expect(files.length).toBeGreaterThan(0)
    expect(strictestDiagnostics(files)).toEqual([])
  }, 900_000)
})

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

describe('Rust', () => {
  const codegen = (
    schema: boolean,
  ) => `${schema ? '      schema: { outDir: src/db, module: crate::db }\n' : ''}      queries:
        out:
          queries: src/queries
      expressions:
        out:
          expressions: src/expressions
`

  it('reports queries and expressions without a schema output in diagnostics', async () => {
    const directory = join(root, 'rust-unrooted')
    const input = project(types)
    await writeProject(directory, input, config(input, 'rust', codegen(false)))
    await writeRuntimeDependency(directory)
    const built = await buildProject({ baseDirectory: directory })
    const messages = new Set(built.state.diagnostics.map((item) => item.diagnostic.message))
    expect([...messages].sort()).toEqual([
      'Rust expressions name the generated schema tree, so they need sql.codegen.rust.schema',
      'Rust queries name the generated schema tree, so they need sql.codegen.rust.schema',
    ])
  }, 300_000)

  it.skipIf(!cargoAvailable)(
    'generates code that builds',
    async () => {
      const directory = join(root, 'rust')
      // Rust reads no aclitem and sends none within another value, which the server has no binary form
      // of.
      const input = project(types.filter((type) => type !== 'aclitem'))
      await writeRustCrate(directory, 'pgsid-generated-type-paths')
      await writeProject(directory, input, config(input, 'rust', codegen(true)))
      // An expression the evaluator cannot read or write a type for is refused in its own file,
      // which a build with any error does not write; without those files, everything is generated.
      const checked = await buildProject({ baseDirectory: directory, write: false })
      const refused = (item: (typeof checked.state.diagnostics)[number]): boolean =>
        item.source === 'codegen' &&
        item.diagnostic.code === 'expression-unsupported' &&
        item.queryId.startsWith('expressions/')
      expect(checked.state.diagnostics.filter((item) => !refused(item))).toEqual([])
      for (const item of checked.state.diagnostics)
        if (item.source === 'codegen' && refused(item))
          await rm(join(directory, item.queryId.slice(0, item.queryId.indexOf('#'))), {
            force: true,
          })
      const built = await buildProject({ baseDirectory: directory })
      expect(built.state.diagnostics).toEqual([])
      const modules = (await readdir(join(directory, 'src/expressions')))
        .filter((file) => file.endsWith('.rs'))
        .map((file) => `pub mod ${file.slice(0, -3)};`)
      expect(modules.length).toBeGreaterThan(0)
      await writeFile(
        join(directory, 'src/lib.rs'),
        `pub mod db;\npub mod queries {\n    pub mod q;\n}\npub mod expressions {\n${modules.join('\n')}\n}\n`,
      )
      await run(cargo, ['build', '--offline', '--quiet'], directory, {
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        CARGO_NET_OFFLINE: 'true',
      })
    },
    900_000,
  )
})
