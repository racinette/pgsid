import { afterAll, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { buildProject } from '../support/declared-settings.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const schema = `CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL CHECK (email LIKE '%@%'),
  age integer CHECK (age >= 18)
);
`

// The quickstart's queries, with as many more statements writing the table as asked.
const queries = (writers: number) =>
  [
    '-- name: CreateUser :one\nINSERT INTO users (email, age) VALUES (@email, @age)\nRETURNING id, email, age;',
    '-- name: GetUser :one\nSELECT id, email, age FROM users WHERE id = @id;',
    '-- name: SetAge :exec\nUPDATE users SET age = @age WHERE id = @id;',
    ...Array.from(
      { length: writers },
      (_, index) =>
        `-- name: SetAge${index + 1} :exec\nUPDATE users SET age = @age WHERE id = @id;`,
    ),
  ].join('\n\n') + '\n'

// A project of the quickstart's TypeScript output: its schema, query and runtime directories.
const project = async (writers: number, statements = queries(writers)): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-shared-checks-'))
  roots.push(root)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/users.sql'), statements)
  await writeFile(join(root, 'package.json'), '{ "type": "module" }\n')
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    typescript:
      schema: { outDir: gen/schema }
      queries:
        out:
          queries: { types: gen/types, runtime: gen/queries }
`,
  )
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  return root
}

const files = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()

const size = async (directory: string): Promise<number> =>
  (await Promise.all((await files(directory)).map(async (path) => (await stat(path)).size))).reduce(
    (total, item) => total + item,
    0,
  )

// The module each of a module's imports names, resolved from the module.
const imports = (path: string, source: string): Map<string, string> => {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  return new Map(
    file.statements.flatMap((statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause?.namedBindings &&
      ts.isNamespaceImport(statement.importClause.namedBindings)
        ? [
            [
              statement.importClause.namedBindings.name.text,
              // A package is named as it is imported, a file by its path.
              statement.moduleSpecifier.text.startsWith('.')
                ? resolve(dirname(path), statement.moduleSpecifier.text.replace(/\.js$/u, '.ts'))
                : statement.moduleSpecifier.text,
            ] as const,
          ]
        : [],
    ),
  )
}

// The names a module re-exports from another, with that module resolved from it.
const reexports = (path: string, source: string): Map<string, string> => {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  return new Map(
    file.statements.flatMap((statement) =>
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.map(
            (element) =>
              [
                element.name.text,
                resolve(
                  dirname(path),
                  (statement.moduleSpecifier as ts.StringLiteral).text.replace(/\.js$/u, '.ts'),
                ),
              ] as const,
          )
        : [],
    ),
  )
}

// The names a module declares at its top level, and those it exports.
const declarations = (source: string) => {
  const file = ts.createSourceFile('m.ts', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const named = file.statements.flatMap((statement) =>
    (ts.isFunctionDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isClassDeclaration(statement)) &&
    statement.name
      ? [
          {
            name: statement.name.text,
            exported: (ts.getModifiers(statement) ?? []).some(
              (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
            ),
          },
        ]
      : [],
  )
  return {
    declared: named.map((item) => item.name),
    exported: named.filter((item) => item.exported).map((item) => item.name),
  }
}

// The queries writing a table share one module holding its checks, and every query the runtime
// package's codecs and parameter readers: each imports the same modules, declares and exports
// nothing of them, and the output grows by a query's own code per query.
it("shares one module of a table's checks between the queries that write it", async () => {
  const root = await project(0)
  const queriesDirectory = join(root, 'gen/queries')
  const checks = join(queriesDirectory, 'pgsid/checks.ts')
  const writers = ['CreateUser', 'SetAge'].map((name) => join(queriesDirectory, `users/${name}.ts`))
  const reader = join(queriesDirectory, 'users/GetUser.ts')
  for (const path of [...writers, reader]) {
    const source = await readFile(path, 'utf8')
    expect(imports(path, source).get('_pgsidChecks')).toBe(path === reader ? undefined : checks)
    expect(imports(path, source).get('_pgsidCodecs')).toBe('@pgsid/runtime/internal/codecs')
    // No query names the module of every helper, which loads the numeric module's evaluator.
    expect([...imports(path, source).values()]).not.toContain('@pgsid/runtime/internal/runtime')
    // The module declares only its own query's function, which it exports.
    const { declared, exported } = declarations(source)
    expect(declared).toEqual(exported)
    expect(exported.filter((name) => !/^(?:createUser|setAge|getUser)/u.test(name))).toEqual([])
  }
  // The queries output shares the schema output's evaluations rather than writing its own, and
  // holds no copy of the helpers or the evaluator.
  expect((await files(queriesDirectory)).filter((path) => path.includes('/pgsid/')).sort()).toEqual(
    [checks],
  )
  expect(imports(checks, await readFile(checks, 'utf8')).get('_checkRust')).toBe(
    join(root, 'gen/schema/pgsid/evaluations.ts'),
  )
  // The module declares the table's checks and the CHECK result types once, exporting what the
  // queries call and the types; the public validators the queries do not call are left out.
  const sharedChecks = declarations(await readFile(checks, 'utf8'))
  expect(sharedChecks.declared).toContain('evaluatePublicUsersChecksFilled')
  expect(sharedChecks.exported).toEqual(
    expect.arrayContaining([
      'CheckFailure',
      'CheckEvaluations',
      'CheckValidationResult',
      'checkFirstFailure',
      'evaluatePublicUsersChecksFilled',
    ]),
  )
  expect(new Set(sharedChecks.declared).size).toBe(sharedChecks.declared.length)
  expect(sharedChecks.declared).not.toContain('validatePublicUsersChecks')
  // The schema output keeps its own public validators, with the CHECK result types its support
  // directory declares.
  const schemaChecksPath = join(root, 'gen/schema/public/checks.ts')
  const schemaChecksSource = await readFile(schemaChecksPath, 'utf8')
  expect(declarations(schemaChecksSource).exported).toEqual(
    expect.arrayContaining([
      'evaluatePublicUsersConstraints',
      'evaluatePublicUsersChecks',
      'validatePublicUsersChecks',
    ]),
  )
  expect(reexports(schemaChecksPath, schemaChecksSource).get('CheckValidationResult')).toBe(
    join(root, 'gen/schema/pgsid/check-runtime.ts'),
  )
  // A result passes between the queries' checks and the schema's, in both directions.
  await writeFile(
    join(root, 'results.ts'),
    `import type * as queries from './gen/queries/pgsid/checks.js'
import type * as schema from './gen/schema/public/checks.js'
declare const query: queries.CheckValidationResult
declare const evaluated: queries.CheckEvaluations
declare const validated: schema.CheckValidationResult
declare const failure: schema.CheckFailure
export const results: [schema.CheckValidationResult, schema.CheckEvaluations, queries.CheckValidationResult, queries.CheckFailure] = [query, evaluated, validated, failure]
`,
  )
  expect(
    strictestDiagnostics([
      ...(await files(join(root, 'gen'))).filter((path) => /\.ts$/u.test(path)),
      join(root, 'results.ts'),
    ]),
  ).toEqual([])

  // Each query reads its parameters through the shared checks, refusing a row they reject unsent.
  const { createUser } = (await import(writers[0]!)) as {
    createUser(db: unknown, params: object): Promise<{ ok: boolean; error?: { message: string } }>
  }
  const { setAge } = (await import(writers[1]!)) as {
    setAge(db: unknown, params: object): Promise<{ ok: boolean; error?: { message: string } }>
  }
  let sent = 0
  const db = {
    queryText: () => {
      sent++
      return Promise.resolve({ rows: [], fields: [] })
    },
  }
  expect(await createUser(db, { email: 'ada', age: 36 })).toMatchObject({
    ok: false,
    error: {
      message: 'new row for relation "users" violates check constraint "users_email_check"',
    },
  })
  expect(await setAge(db, { id: 1n, age: 12 })).toMatchObject({
    ok: false,
    error: { message: 'new row for relation "users" violates check constraint "users_age_check"' },
  })
  expect(sent).toBe(0)

  // Three more queries writing the table leave the shared module as it was and add their own
  // code alone, which is smaller than the checks.
  const more = await project(3)
  expect(await readFile(join(more, 'gen/queries/pgsid', basename(checks)), 'utf8')).toBe(
    await readFile(checks, 'utf8'),
  )
  const added = (await size(join(more, 'gen/queries'))) - (await size(queriesDirectory))
  const writer = (await stat(writers[1]!)).size
  expect(added).toBeLessThanOrEqual(3 * writer + 3 * 64)
  expect(writer).toBeLessThan((await stat(checks)).size)
}, 300_000)

// A query may take the name of a shared helper, which its module names through the helpers'
// namespace: its own function is declared beside it and the helper is still the one called.
it('generates queries named as the shared helpers', async () => {
  const root = await project(
    0,
    [
      '-- name: DecodeText :one\nSELECT email FROM users WHERE id = @id;',
      '-- name: EncodeBigint :exec\nUPDATE users SET age = @age WHERE id = @id;',
      '-- name: CheckFirstFailure :exec\nINSERT INTO users (email, age) VALUES (@email, @age);',
    ].join('\n\n') + '\n',
  )
  const queriesDirectory = join(root, 'gen/queries/users')
  expect(
    strictestDiagnostics((await files(join(root, 'gen'))).filter((path) => /\.ts$/u.test(path))),
  ).toEqual([])
  const { decodeText } = (await import(join(queriesDirectory, 'DecodeText.ts'))) as {
    decodeText(db: unknown, params: object): Promise<unknown>
  }
  const { encodeBigint } = (await import(join(queriesDirectory, 'EncodeBigint.ts'))) as {
    encodeBigint(db: unknown, params: object): Promise<unknown>
  }
  const { checkFirstFailure } = (await import(join(queriesDirectory, 'CheckFirstFailure.ts'))) as {
    checkFirstFailure(db: unknown, params: object): Promise<unknown>
  }
  const sent: unknown[] = []
  const db = {
    queryText: (_sql: string, values: readonly unknown[]) => {
      sent.push(values)
      return Promise.resolve({ rows: [['ada@example.com']], rowCount: 1 })
    },
  }
  expect(await decodeText(db, { id: 7n })).toEqual({
    ok: true,
    value: { email: 'ada@example.com' },
  })
  expect(await encodeBigint(db, { id: 7n, age: 12 })).toMatchObject({
    ok: false,
    error: { message: 'new row for relation "users" violates check constraint "users_age_check"' },
  })
  expect(await checkFirstFailure(db, { email: 'ada', age: 36 })).toMatchObject({
    ok: false,
    error: {
      message: 'new row for relation "users" violates check constraint "users_email_check"',
    },
  })
  expect(sent).toEqual([['7']])
}, 300_000)

// Every schema's checks call one evaluator in the schema output's support directory, which a
// schema named pgsid shares with its own modules; JSON Schema types may not take it.
it("shares one evaluator between the schemas' checks", async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-shared-evaluator-'))
  roots.push(root)
  await writeFile(
    join(root, 'schema.sql'),
    `CREATE SCHEMA pgsid;
CREATE SCHEMA billing;
CREATE TABLE pgsid.items (id integer PRIMARY KEY, n integer CHECK (n > 0), price numeric CHECK (price > 0));
CREATE TYPE public.pair AS (a integer, b text);
CREATE DOMAIN public.positive AS integer CHECK (VALUE > 0);
CREATE TABLE billing.invoices (id integer PRIMARY KEY, amount integer CHECK (amount > 0), payload jsonb, pair public.pair CHECK ((pair).a > 0), counts public.positive[] CHECK (cardinality(counts) < 4));
CREATE TABLE public.users (id integer PRIMARY KEY, email text CHECK (email LIKE '%@%'), pair public.pair CHECK ((pair).a > 0), counts public.positive[] CHECK (cardinality(counts) < 4));
`,
  )
  await writeFile(join(root, 'package.json'), '{ "type": "module" }\n')
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  const config = (json: string) => `migrations: [{ tool: sql, paths: [schema.sql] }]
types:
  jsonSchemas:
    Payload: {schema: {type: object}}
sql:
  codegen:
    typescript:
      schema: { outDir: gen/schema, zod: true }
      mappings:
        column:
          billing.invoices.payload: { jsonSchema: Payload }
${json}`
  await writeFile(join(root, 'pgsid.yaml'), config(''))
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const generated = (await files(join(root, 'gen/schema'))).map((path) =>
    path.slice(join(root, 'gen/schema').length + 1),
  )
  expect(generated.filter((path) => path.includes('evaluations.ts'))).toEqual([
    'pgsid/evaluations.ts',
  ])
  expect(generated.filter((path) => path.includes('evaluator/'))).toEqual([])
  expect(generated.filter((path) => path.includes('checks-rust'))).toEqual([])
  // Each schema's checks re-export the CHECK result types the support directory declares once,
  // so every schema's CheckFailure is one type.
  for (const schema of ['pgsid', 'billing', 'public']) {
    const path = join(root, 'gen/schema', schema, 'checks.ts')
    const source = await readFile(path, 'utf8')
    expect(imports(path, source).get('_checkRust')).toBe(
      join(root, 'gen/schema/pgsid/evaluations.ts'),
    )
    expect(
      declarations(source).declared.filter((name) =>
        ['CheckFailure', 'CheckEvaluation', 'CheckEvaluations', 'CheckValidationResult'].includes(
          name,
        ),
      ),
    ).toEqual([])
    for (const name of ['CheckFailure', 'CheckEvaluations', 'CheckValidationResult'])
      expect(reexports(path, source).get(name)).toBe(
        join(root, 'gen/schema/pgsid/check-runtime.ts'),
      )
    // The helpers its checks call are the support directory's, readers included, which are named
    // by what they read; a reader reaching a domain's checks, which the schema declares itself,
    // stays its own: the domain's own, and the array reader holding it.
    const helpers = declarations(source).declared.filter((name) => /^check/u.test(name))
    expect(helpers.map((name) => name.replace(/H[0-9a-z]{6}$/u, '')).sort()).toEqual(
      schema === 'pgsid' ? [] : ['checkRustArray', 'checkRustDomain'],
    )
    expect(imports(path, source).get('_pgsidCheck')).toBe(
      join(root, 'gen/schema/pgsid/check-runtime.ts'),
    )
  }
  const sharedHelpers = declarations(
    await readFile(join(root, 'gen/schema/pgsid/check-runtime.ts'), 'utf8'),
  ).declared
  expect(new Set(sharedHelpers).size).toBe(sharedHelpers.length)
  expect(sharedHelpers.filter((name) => name.startsWith('checkRustCompositeH'))).toHaveLength(1)
  expect(sharedHelpers).toEqual(expect.arrayContaining(['checkFirstFailure', 'checkRustRead']))
  expect(
    strictestDiagnostics((await files(join(root, 'gen'))).filter((path) => /\.ts$/u.test(path))),
  ).toEqual([])

  // Without a schema of that name, the support directory is the schema output's alone.
  await writeFile(
    join(root, 'schema.sql'),
    (await readFile(join(root, 'schema.sql'), 'utf8')).replace(/^.*pgsid.*\n/gmu, ''),
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    config('      jsonSchemas: { types: gen/schema/pgsid }\n'),
  )
  const refused = await buildProject({ baseDirectory: root })
  expect(refused.state.diagnostics).toEqual([
    expect.objectContaining({
      diagnostic: expect.objectContaining({
        code: 'generated-name-collision',
        message: expect.stringContaining("The schema output's support directory"),
      }),
    }),
  ])
}, 300_000)
