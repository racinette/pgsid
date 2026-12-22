import { afterAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  promisify(execFile)(command, args, {
    cwd,
    env: { ...process.env, ...env },
    timeout: 240_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })

const config = `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    typescript:
      schema: { outDir: generated/ts }
    go:
      schema: { outDir: generated/go }
    rust:
      schema: { outDir: rust/src/db }
`

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const project = async (schema: string, pgsid = config): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-name-collisions-'))
  roots.push(root)
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'pgsid.yaml'), pgsid)
  await writeFile(join(root, 'package.json'), '{ "type": "module" }\n')
  await writeGoModule(root, 'example.com/names')
  await writeRustCrate(join(root, 'rust'), 'pgsid-name-collisions')
  await writeFile(join(root, 'rust/src/main.rs'), 'mod db;\n\nfn main() {}\n')
  return root
}

// The files under a directory, relative to it.
const files = async (directory: string): Promise<string[]> =>
  existsSync(directory)
    ? (await readdir(directory, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : []

// The modules and packages generated code brings in, and the types the CHECK runtime declares where
// the generated code refers to it through them, are named through the module that holds them, so
// a table may take any of their names.
it.each([
  {
    targets: 'TypeScript and Rust',
    names: [
      // TypeScript's CHECK runtime types, its helpers' types and the global types its checks use.
      'check_evaluation',
      'check_failure',
      'check_validation_result',
      'check_input_error',
      'table_types',
      'infer_select',
      'extract',
      'record',
      // The Rust values module's types, which a schema module names by their path.
      'check_value',
      'check_error',
    ],
    config: config.replace(/ {4}go:\n.*\n/u, ''),
  },
  {
    targets: 'Go',
    // The value package's types, which a schema package names as pgsid.X.
    names: ['numeric', 'null', 'pgsid', 'check_failure', 'check_validation_failure', 'sql_error'],
    config:
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: generated/go }\n',
  },
  {
    targets: 'TypeScript, Go and Rust',
    // The type parameters, fields and methods the generated code and its runtime declare, which
    // are no names a type takes in a module's scope.
    names: [
      't',
      'k',
      'p',
      'r',
      's',
      'value',
      'owner',
      'constraint',
      'relation',
      'set',
      'text',
      'valid',
      'certain',
      'input',
    ],
    config,
  },
])(
  'compiles $targets tables named as the helpers and runtime types generated code imports',
  async ({ names, config }) => {
    const schema = [
      'CREATE DOMAIN check_domain AS integer CHECK (VALUE > 0);',
      ...names.map(
        (name) =>
          `CREATE TABLE "${name}" (id integer PRIMARY KEY, n integer CHECK (n > 0), d check_domain, b bytea);`,
      ),
    ].join('\n')
    const root = await project(schema, config)
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    const typescript = (await files(join(root, 'generated/ts'))).filter((path) =>
      /\.ts$/u.test(path),
    )
    expect(strictestDiagnostics(typescript)).toEqual([])
    if (existsSync(join(root, 'generated/go')))
      await run('go', ['vet', './...'], root, {
        GOFLAGS: '-mod=mod',
        GOPROXY: 'off',
        GOTOOLCHAIN: 'local',
      })
    if (existsSync(join(root, 'rust/src/db')))
      await run('cargo', ['build', '--offline', '--quiet'], join(root, 'rust'), {
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
      })
    expect([
      typescript.length > 0,
      existsSync(join(root, 'generated/go')),
      existsSync(join(root, 'rust/src/db')),
    ]).toEqual(['typescript:', 'go:', 'rust:'].map((target) => config.includes(target)))
  },
  600_000,
)

// Generated code names the globals and prelude items it uses through `globalThis` and the crate
// root, and declares its own helpers by names no object's type takes, so an object may take any of
// their names. A domain's Rust newtype is a constructor as well, beside the prelude's variants.
it('compiles TypeScript and Rust objects named as the globals and prelude items generated code uses', async () => {
  const tables = [
    // TypeScript's globals.
    'error',
    'record',
    'extract',
    'exclude',
    'readonly',
    'readonly_array',
    'non_nullable',
    'promise',
    'date',
    'map',
    'set',
    'array',
    'object',
    'symbol',
    // The helpers a TypeScript module declares for itself.
    'pgsid_json_value',
    'pgsid_numeric_result',
    'pgsid_numeric_error',
    // Rust's prelude types and traits.
    'result',
    'option',
    'string',
    'vec',
    'box',
    'sync',
    'default',
  ]
  const domains = [
    ['some', 'integer CHECK (VALUE > 0)'],
    ['none', "text CHECK (VALUE <> '')"],
    ['ok', 'bytea'],
    ['err', 'jsonb'],
    ['uint8_array', 'bytea'],
    ['pgsid_json', 'jsonb'],
    ['pgsid_numeric', 'numeric CHECK (VALUE > 0)'],
  ]
  const enums = ['send', 'from']
  const schema = [
    ...domains.map(([name, type]) => `CREATE DOMAIN "${name}" AS ${type};`),
    ...enums.map((name) => `CREATE TYPE "${name}" AS ENUM ('a', 'b');`),
    ...tables.map(
      (name) => `CREATE TABLE "${name}" (id integer PRIMARY KEY, n integer CHECK (n > 0));`,
    ),
    `CREATE TABLE everything (
  id integer PRIMARY KEY,
  n integer CHECK (n > 0),
  b bytea,
  j jsonb,
  num numeric CHECK (num > 0),
  t text,
  texts text[],
  ${[...domains.map(([name]) => name), ...enums].map((name) => `"${name}_value" "${name}"`).join(',\n  ')}
);`,
  ].join('\n')
  const root = await project(schema, config.replace(/ {4}go:\n.*\n/u, ''))
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const typescript = (await files(join(root, 'generated/ts'))).filter((path) => /\.ts$/u.test(path))
  expect(typescript.length).toBeGreaterThan(0)
  expect(strictestDiagnostics(typescript)).toEqual([])
  expect(existsSync(join(root, 'rust/src/db'))).toBe(true)
  await run('cargo', ['build', '--offline', '--quiet'], join(root, 'rust'), {
    CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
  })
}, 600_000)

// Two names made from different objects that come out the same are a conflict the generator
// reports, naming both, and the build writes nothing.
it.each([
  {
    target: 'TypeScript',
    schema: `CREATE TABLE foo (id integer PRIMARY KEY, n integer CHECK (n > 0));
CREATE TABLE public_foo_check_input (id integer PRIMARY KEY);`,
    message:
      'table public.public_foo_check_input and table public.foo both generate the TypeScript name PublicFooCheckInput in the index of schema "public"',
  },
  {
    target: 'TypeScript',
    schema: 'CREATE TABLE a_b (id integer PRIMARY KEY, n integer);',
    queries: '-- name: GlobalThis :exec\nINSERT INTO a_b (id, n) VALUES (@id, @n);\n',
    message:
      'Query name "GlobalThis" generates the function globalThis, which the module names the globals through',
  },
  {
    // The queries of an output share one module of the checks of what they write.
    target: 'TypeScript',
    schema: `CREATE TABLE a_b (id integer PRIMARY KEY, n integer CHECK (n > 0));
CREATE SCHEMA public_a;
CREATE TABLE public_a.b (id integer PRIMARY KEY, n integer CHECK (n > 0));`,
    queries:
      '-- name: AddAB :exec\nINSERT INTO a_b (id, n) VALUES (@id, @n);\n\n-- name: AddB :exec\nINSERT INTO public_a.b (id, n) VALUES (@id, @n);\n',
    message:
      'table public.a_b and table public_a.b both generate the TypeScript name evaluatePublicABChecks in generated/runtime/pgsid/checks.ts, the checks module of the queries',
  },
  {
    target: 'Go',
    schema: `CREATE TABLE foo (id integer PRIMARY KEY, n integer CHECK (n > 0));
CREATE TABLE public_foo_check_input (id integer PRIMARY KEY);`,
    message:
      'table public.public_foo_check_input and table public.foo both declare PublicFooCheckInput in the Go package public',
  },
  {
    target: 'Go',
    schema: `CREATE TABLE a_b (id integer PRIMARY KEY, n integer CHECK (n > 0));
CREATE SCHEMA public_a;
CREATE TABLE public_a.b (id integer PRIMARY KEY, n integer CHECK (n > 0));`,
    queries: true,
    message: 'CHECK input names "table public.a_b" and "table public_a.b" both generate PublicAB',
  },
  {
    target: 'Rust',
    schema: `CREATE TABLE foo (id integer PRIMARY KEY, n integer CHECK (n > 0));
CREATE TABLE foo_check_input (id integer PRIMARY KEY);`,
    message:
      'table public.foo and table public.foo_check_input both generate the Rust type FooCheckInput in the module of schema public',
  },
])('reports $target names that collide: $message', async ({ target, schema, queries, message }) => {
  const output =
    target === 'TypeScript'
      ? queries
        ? 'typescript:\n      queries: { out: { queries: { types: generated/types, runtime: generated/runtime } } }'
        : 'typescript:\n      schema: { outDir: generated/ts }'
      : target === 'Go'
        ? queries
          ? 'go:\n      queries: { out: { queries: generated/go } }'
          : 'go:\n      schema: { outDir: generated/go }'
        : 'rust:\n      schema: { outDir: rust/src/db }'
  const root = await project(
    schema,
    `migrations: [{ tool: sql, paths: [schema.sql] }]
${queries ? 'sql:\n  paths: [queries/*.sql]\n' : 'sql:\n'}  codegen:
    ${output}
`,
  )
  if (queries) {
    await mkdir(join(root, 'queries'))
    await writeFile(
      join(root, 'queries/rows.sql'),
      typeof queries === 'string'
        ? queries
        : '-- name: AddAB :exec\nINSERT INTO a_b (id, n) VALUES (@id, @n);\n',
    )
  }
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([
    expect.objectContaining({
      diagnostic: expect.objectContaining({
        code: 'generated-name-collision',
        severity: 'error',
        message,
      }),
    }),
  ])
  expect([
    ...(await files(join(root, 'generated'))),
    ...(await files(join(root, 'rust/src/db'))),
  ]).toEqual([])
})
