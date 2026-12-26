import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import {
  domainOutputCases,
  domainOutputFixture,
  type DomainOutputCase,
} from '../support/domain-output-cases.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The type of each result column in the three languages, held against the server's own typing of its expression,
// and the values read, which a parameter of the same type takes.

const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_domain_outputs_${process.pid}`
const url = (name?: string): string => {
  const parsed = new URL(serverUrl!)
  if (name) parsed.pathname = `/${name}`
  return parsed.href
}
const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version']).status === 0
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version']).status === 0

const cases = Object.entries(domainOutputCases) as [string, DomainOutputCase][]
const givenType = ({ type, described }: DomainOutputCase): string => described ?? type
const domains = [
  ...new Set(cases.map(([, item]) => givenType(item)).filter((type) => /^app\.[^[]*$/u.test(type))),
].filter((type) => type !== 'app.pair')
const pascal = (name: string): string =>
  name.replace(/(?:^|[^a-zA-Z0-9]+)([a-zA-Z0-9])/gu, (_, letter: string) => letter.toUpperCase())
const snake = (name: string): string =>
  name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)
const own = (type: string): string =>
  pascal(type.replace(/^app\./u, '').replaceAll('"', '')).replace(/_$/u, '')
const take = (type: string): string => `Take${own(type)}`
const upper = (name: string): string => name[0]!.toUpperCase() + name.slice(1)

const queries = [
  ...cases.map(([name, { sql }]) => `-- name: ${upper(name)} :one\n${sql};\n`),
  ...domains.map((type) => `-- name: ${take(type)} :one\nSELECT (@v::${type})::text AS v;\n`),
].join('')

// The name each language gives a type of the cases, for a value that is there.
const others: Readonly<Record<string, readonly [typescript: string, go: string, rust: string]>> = {
  text: ['string', 'string', '::std::string::String'],
  integer: ['_PgsidPg.Int4', 'int32', 'i32'],
}

describe.skipIf(!serverUrl)('the types of result columns', () => {
  let root: string
  const answers = new Map<string, string | null>()
  const connect = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
    const client = new Client({ connectionString: url(name) })
    await client.connect()
    try {
      return await work(client)
    } finally {
      await client.end()
    }
  }
  const run = (command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) =>
    promisify(execFile)(command, args, {
      cwd,
      env: { ...process.env, PGSID_OUTPUTS_URL: url(database), ...env },
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`${command} failed:\n${error.stdout ?? ''}\n${error.stderr ?? ''}`)
    })

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-domain-outputs-'))
    await connect((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await connect((client) => client.query(domainOutputFixture), database)
    await writeRustCrate(root, 'pgsid-domain-outputs')
    await writeGoModule(root, 'example.com/outputs')
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), domainOutputFixture)
    await writeFile(join(root, 'queries/held.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/ts/schema }
      queries: { out: { queries: { types: generated/ts/types, runtime: generated/ts/runtime } } }
    go:
      schema: { outDir: generated/db }
      queries: { out: { queries: generated/queries } }
    rust:
      schema: { outDir: src/db }
      queries: { out: { queries: src/queries } }
`,
    )
    const built = await buildProject({ baseDirectory: root })
    expect(
      built.state.diagnostics
        .map(({ diagnostic }) => diagnostic)
        .filter(({ code }) => code !== 'unchecked-domain'),
    ).toEqual([])
  }, 300_000)
  afterAll(async () => {
    await connect((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  const goSource = async (): Promise<string> => {
    const directory = join(root, 'generated/queries/held')
    const files = (await readdir(directory)).filter((file) => file.endsWith('.go'))
    return (await Promise.all(files.map((file) => readFile(join(directory, file), 'utf8')))).join(
      '',
    )
  }
  // The generated type of a query's column, without what makes it nullable.
  const generated = {
    typescript: async (name: string) => {
      const source = await readFile(join(root, `generated/ts/types/held/${upper(name)}.ts`), 'utf8')
      return /Row = \{\s*"?v"?: (.*?);?\s*\}/su.exec(source)?.[1]?.replace(/ \| null$/u, '')
    },
    go: async (name: string) => {
      const type = new RegExp(`type ${upper(name)}Row struct \\{\\s*V\\s+(\\S+)`, 'u').exec(
        await goSource(),
      )?.[1]
      return /^pgsid\.Null\[(.*)\]$/u.exec(type ?? '')?.[1] ?? type
    },
    rust: async (name: string) => {
      const source = await readFile(join(root, `src/queries/held.rs`), 'utf8')
      const type = new RegExp(`struct ${upper(name)}Row \\{\\s*pub v: (.*?),?\\n`, 'u').exec(
        source,
      )?.[1]
      return /^::core::option::Option<(.*)>$/u.exec(type ?? '')?.[1] ?? type
    },
  }

  it('are the ones the server gives their expressions', async () => {
    const found: Record<string, string> = {}
    await connect(async (client) => {
      for (const [name, { sql, parameter }] of cases) {
        const statement = sql.replace('@v', '$1')
        const values = parameter ? ['p@b'] : []
        await client.query('BEGIN')
        const { rows } = await client.query<{ type: string; text: string | null }>(
          `WITH q AS (${statement}) SELECT pg_typeof(v)::text AS type, v::text AS text FROM q`,
          values,
        )
        await client.query('ROLLBACK')
        found[name] = rows[0]!.type
        answers.set(name, rows[0]!.text)
      }
    }, database)
    expect(found).toEqual(Object.fromEntries(cases.map(([name, { type }]) => [name, type])))
  })

  it('are the ones generated', async () => {
    const found: Record<string, unknown> = {}
    const expected: Record<string, unknown> = {}
    for (const [name, item] of cases) {
      const type = givenType(item)
      const key = own(type)
      found[name] = [
        await generated.typescript(name),
        await generated.go(name),
        await generated.rust(name),
      ]
      expected[name] = domains.includes(type)
        ? [
            expect.stringMatching(new RegExp(`^null$|\\.${key}$`, 'u')),
            `app.${key}`,
            expect.stringMatching(new RegExp(`\\bapp::${key}$`, 'u')),
          ]
        : (others[type] ?? [expect.anything(), expect.anything(), expect.anything()])
    }
    expect(found).toEqual(expected)
  })

  it('are read and taken back in TypeScript', async () => {
    type Query = (
      ...args: unknown[]
    ) => Promise<{ ok: boolean; value: { v: unknown }; error: Error }>
    const load = async (name: string): Promise<Query> => {
      const loaded = (await import(join(root, `generated/ts/runtime/held/${name}.ts`))) as Record<
        string,
        Query
      >
      return loaded[name[0]!.toLowerCase() + name.slice(1)]!
    }
    await connect(async (client) => {
      const session = await connected(fromPg(client as never))
      const read = async (name: string, ...args: unknown[]): Promise<unknown> => {
        const result = await (await load(name))(session, ...args)
        if (!result.ok) throw result.error
        return result.value.v
      }
      await client.query('BEGIN')
      const email = await read('Column')
      for (const [name, item] of cases) {
        const value = await read(upper(name), ...(item.parameter ? [{ v: email }] : []))
        const type = givenType(item)
        if (item.parameter) expect([name, value]).toEqual([name, email])
        else if (domains.includes(type) && answers.get(name) !== null)
          expect([name, await read(take(type), { v: value })]).toEqual([name, answers.get(name)])
        else expect([name, value === null]).toEqual([name, answers.get(name) === null])
      }
      await client.query('ROLLBACK')
    }, database)
    const taken = cases.filter(([, item]) => domains.includes(givenType(item)))
    const imported = (name: string) =>
      `import { ${name[0]!.toLowerCase() + name.slice(1)} } from './generated/ts/runtime/held/${name}.js'`
    await writeFile(
      join(root, 'usage.ts'),
      `import type { Connection } from '@pgsid/runtime'
${[...new Set(['column', ...taken.map(([name]) => name)].map(upper)), ...domains.map(take)].map(imported).join('\n')}
export const taken = async (session: Connection): Promise<void> => {
  const email = await column(session)
  if (!email.ok || !email.value) return
${taken
  .map(([name, item]) => {
    const taking = take(givenType(item))
    return `  const ${name}_ = await ${name}(session${item.parameter ? ', { v: email.value.v }' : ''})
  if (${name}_.ok && ${name}_.value && ${name}_.value.v !== null) await ${taking[0]!.toLowerCase() + taking.slice(1)}(session, { v: ${name}_.value.v })`
  })
  .join('\n')}
}
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 300_000)

  it.skipIf(!goAvailable)(
    'are read and taken back in Go',
    async () => {
      const source = await goSource()
      const nullable = (struct: string) =>
        new RegExp(`type ${struct} struct \\{\\s*V\\s+pgsid\\.Null\\[`, 'u').test(source)
      const steps = cases.map(([name, item]) => {
        const type = givenType(item)
        const label = JSON.stringify(name)
        const given = nullable('ColumnRow') ? 'email.V' : 'some(email.V)'
        const args = item.parameter ? `, held.${upper(name)}Params{V: ${given}}` : ''
        const read = `row, err := q.${upper(name)}(ctx${args}); must(${label}, err)`
        const held = nullable(`${upper(name)}Row`)
        const answer = answers.get(name) ?? null
        if (answer === null) return `	{ ${read}; if row.V.Valid { panic(${label}) } }`
        if (item.parameter || !domains.includes(type)) return `	{ ${read}; _ = row }`
        const value = nullable(`${take(type)}Params`)
          ? held
            ? 'row.V'
            : 'some(row.V)'
          : held
            ? 'row.V.V'
            : 'row.V'
        return `	{ ${read}
	taken, err := q.${take(type)}(ctx, held.${take(type)}Params{V: ${value}}); must(${label}, err)
	same(${label}, taken.V, ${JSON.stringify(answer)}) }`
      })
      await mkdir(join(root, 'cmd'))
      await writeFile(
        join(root, 'cmd/main.go'),
        `package main

import (
	"context"
	"fmt"
	"os"

	"example.com/outputs/generated/queries/held"
	support "example.com/outputs/generated/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5"
	pgsid "github.com/racinette/pgsid/go"
)

func must(name string, err error) {
	if err != nil {
		panic(name + ": " + err.Error())
	}
}
func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func same(name string, got any, want string) {
	if got != want && got != some(want) {
		panic(fmt.Sprintf("%s: %#v, not %s", name, got, want))
	}
}

func main() {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_OUTPUTS_URL"))
	must("connect", err)
	must("types", support.RegisterTypes(ctx, conn))
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	must("connect", err)
	_, err = conn.Exec(ctx, "BEGIN")
	must("begin", err)
	q := held.New(connection)
	email, err := q.Column(ctx)
	must("column", err)
${steps.join('\n')}
	fmt.Print("held")
}
`,
      )
      const { stdout } = await run(goBinary, ['run', './cmd'], root, {
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
      })
      expect(stdout).toBe('held')
    },
    600_000,
  )

  it.skipIf(!cargoAvailable)(
    'are read and taken back in Rust',
    async () => {
      const source = await readFile(join(root, 'src/queries/held.rs'), 'utf8')
      const nullable = (struct: string) =>
        new RegExp(`struct ${struct} \\{\\s*pub v: ::core::option::Option<`, 'u').test(source)
      const steps = cases.map(([name, item]) => {
        const type = givenType(item)
        const label = JSON.stringify(name)
        const given = nullable('ColumnRow') ? 'email.v.clone()' : 'Some(email.v.clone())'
        const args = item.parameter ? `, &q::${upper(name)}Params { v: ${given} }` : ''
        const read = `let row = q::${snake(name)}(&client${args}).await.expect(${label}).unwrap()`
        const held = nullable(`${upper(name)}Row`)
        const answer = answers.get(name) ?? null
        if (answer === null) return `    ${read};\n    assert!(row.v.is_none(), ${label});`
        if (item.parameter || !domains.includes(type)) return `    ${read};\n    let _ = row.v;`
        const taking = take(type)
        const value = nullable(`${taking}Params`)
          ? held
            ? 'row.v'
            : 'Some(row.v)'
          : held
            ? 'row.v.unwrap()'
            : 'row.v'
        const text = nullable(`${taking}Row`) ? 'taken.v.unwrap()' : 'taken.v'
        return `    ${read};
    let taken = q::${snake(taking).slice(1)}(&client, &q::${taking}Params { v: ${value} }).await.expect(${label}).unwrap();
    assert_eq!(${text}, ${JSON.stringify(answer)}, ${label});`
      })
      await writeFile(
        join(root, 'src/main.rs'),
        `#[allow(dead_code)]
mod db;
mod queries {
    pub mod held;
}
use pgsid::{Client, Settings};
use queries::held as q;

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_OUTPUTS_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(connection);
    client.batch_execute("BEGIN").await.unwrap();
    let client = Client::connect(client, Settings::default()).await.unwrap();
    let email = q::column(&client).await.unwrap().unwrap();
${steps.join('\n')}
    print!("held");
}
`,
      )
      const { stdout } = await run(cargo, ['run', '--offline', '--quiet'], root, {
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
      })
      expect(stdout).toBe('held')
    },
    900_000,
  )
})
