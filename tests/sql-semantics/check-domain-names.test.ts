import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject, settingsOf } from '../support/declared-settings.js'
import { domainMade } from '../support/typescript-domains.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { goSettings } from '../support/expression-settings.js'
import { goElements } from '../support/go-arrays.js'

// A domain violation names the domain as format_type_be prints it: unqualified where the session's
// search path shows the domain (TypeIsVisible), qualified where the path leaves it out, or where a
// schema the path searches first holds a type of the same name, pg_catalog first of all where the
// path does not place it. The generated messages take the project's search path for the session's.
const schema = `CREATE SCHEMA app;
CREATE DOMAIN public.code AS text CONSTRAINT code_short CHECK (length(VALUE) < 4);
CREATE DOMAIN app.code AS text CONSTRAINT app_code_short CHECK (length(VALUE) < 3);
CREATE DOMAIN app.level AS integer CONSTRAINT level_positive CHECK (VALUE > 0);
CREATE DOMAIN public.int4 AS integer CONSTRAINT int4_positive CHECK (VALUE > 0);
CREATE TABLE public.items (
  a public.code,
  c app.level,
  d public.int4,
  codes public.code[] CONSTRAINT few CHECK (cardinality(codes) < 5)
);
`
const queries = `-- name: InsertItem :exec
INSERT INTO public.items (c, d) VALUES (@c, @d);
`
const paths: readonly (readonly string[])[] = [['public'], ['app', 'public'], ['public', 'app']]

// What the server says of each value, under a search path.
const statements: Record<string, string> = {
  publicCode: "SELECT 'long'::public.code",
  appCode: "SELECT 'long'::app.code",
  level: 'SELECT 0::app.level',
  int4: 'SELECT 0::public.int4',
  // An array's elements are read through the element domain's input.
  element: "SELECT ARRAY['long']::public.code[]",
}

// Each schema's package validates its own domains.
const goValidators = (
  schema: 'public' | 'app',
  quoteAllIdentifiers: boolean,
): string => `package ${schema}

import (
	"encoding/json"
	"errors"
	"os"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
${goSettings('madeSettings', { serverEncoding: 'UTF8', quoteAllIdentifiers })}
// NULL as the input field given takes it.
func null[T any](pgsid.CheckValue[T]) pgsid.CheckValue[T] { return pgsid.NullCheckValue[T]() }

func TestMessages(t *testing.T) {
	failures := map[string]interface{ Error() string }{}
	made := map[string]error{}
	// The checks of values a server sent, which reading does not evaluate.
	${
    schema === 'public'
      ? `long := pgsidtest.SentText[Code]("long")
	failures["publicCode"] = ValidatePublicCodeDomainChecks(PublicCodeCheckInput{Value: pgsid.KnownCheckValue(long)})
	failures["int4"] = ValidatePublicInt4DomainChecks(PublicInt4CheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentInteger[Int4](0))})
	_, made["publicCode"] = NewCode(madeSettings(), "long")
	_, made["int4"] = NewInt4(0)
	// A value is refused as it is made, before an array holds it: one within an array is not checked again.
	items := PublicItemsCheckInput{Codes: pgsid.KnownCheckValue(elements([]Code{long}))}
	items.A, items.C, items.D = null(items.A), null(items.C), null(items.D)
	if failure := ValidatePublicItemsChecks(items); failure != nil {
		t.Fatal(failure)
	}`
      : `failures["appCode"] = ValidateAppCodeDomainChecks(AppCodeCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentText[Code]("long"))})
	failures["level"] = ValidateAppLevelDomainChecks(AppLevelCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentInteger[Level](0))})
	_, made["appCode"] = NewCode(madeSettings(), "long")
	_, made["level"] = NewLevel(0)`
  }
	messages := map[string]string{}
	for name, failure := range failures {
		if failure == nil {
			t.Fatalf("%s passed", name)
		}
		messages[name] = failure.Error()
	}
	for name, err := range made {
		var refused *pgsid.SQLError
		if !errors.As(err, &refused) || refused.SQLState() != "23514" {
			t.Fatalf("%s made: %v", name, err)
		}
		messages["made "+name] = refused.Message()
	}
	document, err := json.Marshal(messages)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_MESSAGES_${schema.toUpperCase()}"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

const goQueries = `package items

import (
	pgsid "github.com/racinette/pgsid/go"
	"context"
	"testing"

	"example.com/pgsidtest"
	pgsidpgx "example.com/pgsid-check-domain-names/generated/go/queries/pgsid/pgx"
	app "example.com/pgsid-check-domain-names/generated/go/schema/app"
	public "example.com/pgsid-check-domain-names/generated/go/schema/public"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func TestPrevalidation(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	level, int4 := pgsidtest.SentInteger[app.Level](0), pgsidtest.SentInteger[public.Int4](0)
	for _, params := range []InsertItemParams{{C: pgsid.NullFromPtr(&level)}, {D: pgsid.NullFromPtr(&int4)}} {
		if err := queries.InsertItem(context.Background(), params); err != nil {
			t.Fatal(err)
		}
	}
	// A value past its constructor is the server's to refuse.
	if db.calls != 2 {
		t.Fatalf("writes sent: %d", db.calls)
	}
}
`

type Result = {
  ok: boolean
  error?: {
    kind: string
    constraint?: string
    domain?: string
    message?: string
    error?: { message: string }
  }
}

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-domain-names-'))
  db = new PGlite()
  await db.exec(schema)
}, 120_000)

afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it.each(paths.map((path) => [path.join(', '), path] as const))(
  "names a domain as the server does under the search path %s, in TypeScript's and Go's validators and queries",
  async (_, path) => {
    const project = join(root, path.join('-'))
    await mkdir(join(project, 'queries'), { recursive: true })
    await symlink(join(process.cwd(), 'node_modules'), join(project, 'node_modules'))
    await writeFile(join(project, 'schema.sql'), schema)
    await writeFile(join(project, 'queries/items.sql'), queries)
    await writeFile(
      join(project, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  searchPath: [${path.join(', ')}]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
    )
    await writeGoModule(project, 'example.com/pgsid-check-domain-names')
    const built = await buildProject({ baseDirectory: project })
    expect(built.state.diagnostics).toEqual([])

    await db.query(`SELECT set_config('search_path', $1, false)`, [path.join(', ')])
    const server: Record<string, string> = {}
    for (const [name, sql] of Object.entries(statements))
      server[name] = await db.query(sql).then(
        () => {
          throw new Error(`${sql} passed`)
        },
        (error: Error & { code: string }) => {
          expect(error.code, sql).toBe('23514')
          return error.message
        },
      )
    // Each domain printed as the path shows it.
    const printed = (domain: string): string =>
      /value for domain (\S+) violates/u.exec(server[domain]!)![1]!
    expect(
      Object.fromEntries(Object.keys(statements).map((name) => [name, printed(name)])),
    ).toEqual(
      {
        public: {
          publicCode: 'code',
          appCode: 'app.code',
          level: 'app.level',
          int4: 'public.int4',
          element: 'code',
        },
        'app, public': {
          publicCode: 'public.code',
          appCode: 'code',
          level: 'level',
          int4: 'public.int4',
          element: 'public.code',
        },
        'public, app': {
          publicCode: 'code',
          appCode: 'app.code',
          level: 'level',
          int4: 'public.int4',
          element: 'code',
        },
      }[path.join(', ')],
    )

    // TypeScript's validators name the domain as data, its queries in the message.
    const publicChecks = {
      ...(await import(join(project, 'generated/schema/public/checks.ts'))),
      ...(await import(join(project, 'generated/schema/app/checks.ts'))),
    } as Record<string, (row: object) => Result>
    expect(Object.keys(publicChecks)).toContain('validatePublicCodeDomainChecks')
    const typescript: Record<string, string> = {}
    for (const [name, validate, row] of [
      ['publicCode', 'validatePublicCodeDomainChecks', { value: 'long' }],
      ['appCode', 'validateAppCodeDomainChecks', { value: 'long' }],
      ['level', 'validateAppLevelDomainChecks', { value: 0 }],
      ['int4', 'validatePublicInt4DomainChecks', { value: 0 }],
    ] as const) {
      const { error } = publicChecks[validate]!(row)
      typescript[name] =
        `value for domain ${error?.domain} violates check constraint "${error?.constraint}"`
    }
    // The domain columns the server checks first are NULL, leaving the array's reading to decide.
    const element = publicChecks['validatePublicItemsChecks']!({
      a: null,
      c: null,
      d: null,
      codes: arrayOf(['long']),
    }).error
    // An element's domain fails the table's check that reads the array: the validator names the
    // domain as data, as the server names it in its error.
    expect(element?.kind).toBe('violation')
    typescript['element'] =
      `value for domain ${element?.domain} violates check constraint "${element?.constraint}"`
    expect(typescript).toEqual(server)
    const { insertItem } = (await import(
      join(project, 'generated/runtime/items/InsertItem.ts')
    )) as {
      insertItem: (db: unknown, params: Record<string, unknown>) => Promise<Result>
    }
    let calls = 0
    const queryable = {
      queryText: () => {
        calls++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    // The query's parameters are values of their domains, whose constructors refuse what fails them. One forced
    // past its constructor is the server's to refuse.
    const settings = settingsOf({ serverEncoding: 'UTF8' })
    const constructed: Record<string, string | undefined> = {}
    for (const [name, schema, value] of [
      ['publicCode', 'public', 'long'],
      ['appCode', 'app', 'long'],
      ['level', 'app', 0],
      ['int4', 'public', 0],
    ] as const) {
      const types = (await import(join(project, `generated/schema/${schema}/types.ts`))) as object
      const made = domainMade(types, name.endsWith('Code') ? 'code' : name, value, settings)
      constructed[name] = made.ok ? undefined : made.error.message
    }
    expect({ ...constructed, element: server['element'] }).toEqual(server)
    for (const params of [
      { c: 0, d: null },
      { c: null, d: 0 },
    ])
      expect(await insertItem(queryable, params)).toMatchObject({ ok: true })
    expect(calls).toBe(2)

    for (const schema of ['public', 'app'] as const)
      await writeFile(
        join(project, `generated/go/schema/${schema}/messages_test.go`),
        goValidators(schema, false),
      )
    await writeFile(join(project, 'generated/go/queries/items/prevalidation_test.go'), goQueries)
    const env = {
      ...process.env,
      GOTOOLCHAIN: 'local',
      PGSID_MESSAGES_PUBLIC: join(project, 'public.json'),
      PGSID_MESSAGES_APP: join(project, 'app.json'),
    }
    await promisify(execFile)(
      process.env.PGSID_GO_BINARY ?? 'go',
      [
        'test',
        '-count=1',
        '-mod=readonly',
        './generated/go/schema/public/',
        './generated/go/schema/app/',
        './generated/go/queries/items/',
      ],
      { cwd: project, env, timeout: 240_000 },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    expect({
      ...JSON.parse(await readFile(env.PGSID_MESSAGES_PUBLIC, 'utf8')),
      ...JSON.parse(await readFile(env.PGSID_MESSAGES_APP, 'utf8')),
    }).toEqual({
      publicCode: server['publicCode'],
      appCode: server['appCode'],
      level: server['level'],
      int4: server['int4'],
      'made publicCode': server['element'],
      'made appCode': server['appCode'],
      'made level': server['level'],
      'made int4': server['int4'],
    })
  },
  300_000,
)

it('quotes every domain name part in messages when quoteAllIdentifiers is true, across TypeScript, Go and Rust', async () => {
  const quotedSchema = `${schema}
CREATE DOMAIN public.required_code AS text NOT NULL CONSTRAINT req_short CHECK (length(VALUE) < 4);
CREATE TABLE public.bags (req public.required_code, items app.level[]);
`
  const quotedQueries = `${queries}
-- name: InsertBag :exec
INSERT INTO public.bags (req, items) VALUES (@req, @items);
`
  const project = join(root, 'quote-all-identifiers')
  await mkdir(join(project, 'queries'), { recursive: true })
  await symlink(join(process.cwd(), 'node_modules'), join(project, 'node_modules'))
  await writeFile(join(project, 'schema.sql'), quotedSchema)
  await writeFile(join(project, 'queries/items.sql'), quotedQueries)
  await writeFile(
    join(project, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  searchPath: [public]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(project, 'example.com/pgsid-check-domain-names')
  await writeRustCrate(join(project, 'rust'), 'pgsid-quote-all-identifiers')
  const built = await buildProject({
    baseDirectory: project,
    settings: { quoteAllIdentifiers: true, clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  })
  expect(built.state.diagnostics).toEqual([])

  const session = new PGlite()
  try {
    await session.exec(quotedSchema)
    await session.exec("SET search_path = 'public'; SET quote_all_identifiers = on;")
    const server: Record<string, string> = {}
    const checks: Record<string, { sql: string; code: string }> = {
      publicCode: { sql: "SELECT 'long'::public.code", code: '23514' },
      appCode: { sql: "SELECT 'long'::app.code", code: '23514' },
      level: { sql: 'SELECT 0::app.level', code: '23514' },
      int4: { sql: 'SELECT 0::public.int4', code: '23514' },
      element: { sql: "SELECT ARRAY['long']::public.code[]", code: '23514' },
      reqNull: { sql: 'SELECT NULL::public.required_code', code: '23502' },
      bagElement: { sql: 'SELECT ARRAY[0]::app.level[]', code: '23514' },
    }
    for (const [name, { sql, code }] of Object.entries(checks))
      server[name] = await session.query(sql).then(
        () => {
          throw new Error(`${sql} passed`)
        },
        (error: Error & { code: string }) => {
          expect(error.code, sql).toBe(code)
          return error.message
        },
      )
    expect(server['publicCode']).toBe(
      'value for domain "code" violates check constraint "code_short"',
    )
    expect(server['appCode']).toBe(
      'value for domain "app"."code" violates check constraint "app_code_short"',
    )
    expect(server['reqNull']).toBe('domain "required_code" does not allow null values')
    expect(server['bagElement']).toBe(
      'value for domain "app"."level" violates check constraint "level_positive"',
    )

    const tsChecks = {
      ...(await import(join(project, 'generated/schema/public/checks.ts'))),
      ...(await import(join(project, 'generated/schema/app/checks.ts'))),
    } as Record<string, (row: object) => Result>
    const tsMessages: Record<string, string> = {}
    for (const [name, validate, row] of [
      ['publicCode', 'validatePublicCodeDomainChecks', { value: 'long' }],
      ['appCode', 'validateAppCodeDomainChecks', { value: 'long' }],
      ['level', 'validateAppLevelDomainChecks', { value: 0 }],
      ['int4', 'validatePublicInt4DomainChecks', { value: 0 }],
    ] as const) {
      const { error } = tsChecks[validate]!(row)
      tsMessages[name] =
        `value for domain ${error?.domain} violates check constraint "${error?.constraint}"`
    }
    const element = tsChecks['validatePublicItemsChecks']!({
      a: null,
      c: null,
      d: null,
      codes: arrayOf(['long']),
    }).error
    expect(element?.kind).toBe('violation')
    tsMessages['element'] =
      `value for domain ${element?.domain} violates check constraint "${element?.constraint}"`
    tsMessages['reqNull'] =
      tsChecks['validatePublicRequiredCodeDomainChecks']!({ value: null }).error?.error?.message ??
      ''
    expect(tsMessages).toEqual({
      publicCode: server['publicCode'],
      appCode: server['appCode'],
      level: server['level'],
      int4: server['int4'],
      element: server['element'],
      reqNull: server['reqNull'],
    })

    const { insertItem } = (await import(
      join(project, 'generated/runtime/items/InsertItem.ts')
    )) as {
      insertItem: (db: unknown, params: Record<string, unknown>) => Promise<Result>
    }
    const { insertBag } = (await import(join(project, 'generated/runtime/items/InsertBag.ts'))) as {
      insertBag: (db: unknown, params: Record<string, unknown>) => Promise<Result>
    }
    let calls = 0
    const queryable = {
      queryText: () => {
        calls++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    expect([
      calls,
      {
        reqNull: (await insertBag(queryable, { req: null, items: null })).error?.message,
      },
    ]).toEqual([0, { reqNull: server['reqNull'] }])
    // A present value is one its domain's constructor made, which names the domain as the settings it takes say.
    const settings = settingsOf({ serverEncoding: 'UTF8', quoteAllIdentifiers: true })
    const constructed: Record<string, string | undefined> = {}
    for (const [name, schema, value] of [
      ['publicCode', 'public', 'long'],
      ['appCode', 'app', 'long'],
      ['level', 'app', 0],
      ['int4', 'public', 0],
    ] as const) {
      const types = (await import(join(project, `generated/schema/${schema}/types.ts`))) as object
      const made = domainMade(types, name.endsWith('Code') ? 'code' : name, value, settings)
      constructed[name] = made.ok ? undefined : made.error.message
    }
    expect(constructed).toEqual({
      publicCode: server['publicCode'],
      appCode: server['appCode'],
      // A constructor of a domain whose checks read no setting takes none, and writes the names unquoted.
      level: server['level']!.replace('"app"."level"', 'app.level'),
      int4: server['int4']!.replace('"public"."int4"', 'public.int4'),
    })
    // One forced past its constructor is the server's to refuse, in an array too.
    expect(await insertItem(queryable, { c: 0, d: 0 })).toMatchObject({ ok: true })
    expect(await insertBag(queryable, { req: 'ok', items: arrayOf([0]) })).toMatchObject({
      ok: true,
    })
    expect(calls).toBe(2)

    for (const schemaName of ['public', 'app'] as const)
      await writeFile(
        join(project, `generated/go/schema/${schemaName}/messages_test.go`),
        goValidators(schemaName, true),
      )
    await writeFile(join(project, 'generated/go/queries/items/prevalidation_test.go'), goQueries)
    const env = {
      ...process.env,
      GOTOOLCHAIN: 'local',
      PGSID_MESSAGES_PUBLIC: join(project, 'public.json'),
      PGSID_MESSAGES_APP: join(project, 'app.json'),
    }
    await promisify(execFile)(
      process.env.PGSID_GO_BINARY ?? 'go',
      [
        'test',
        '-count=1',
        '-mod=readonly',
        './generated/go/schema/public/',
        './generated/go/schema/app/',
        './generated/go/queries/items/',
      ],
      { cwd: project, env, timeout: 240_000 },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    expect({
      ...JSON.parse(await readFile(env.PGSID_MESSAGES_PUBLIC, 'utf8')),
      ...JSON.parse(await readFile(env.PGSID_MESSAGES_APP, 'utf8')),
    }).toEqual({
      publicCode: server['publicCode'],
      appCode: server['appCode'],
      level: server['level'],
      int4: server['int4'],
      'made publicCode': server['element'],
      'made appCode': server['appCode'],
      // A constructor of a domain whose checks read no setting takes none, and writes the names unquoted.
      'made level': server['level']!.replace('"app"."level"', 'app.level'),
      'made int4': server['int4']!.replace('"public"."int4"', 'public.int4'),
    })

    const rustDir = join(project, 'rust')
    await writeFile(
      join(rustDir, 'src/main.rs'),
      `mod db;
use db::app;
use db::pgsid::*;
use db::public;
use tokio_postgres::types::{FromSqlOwned, Type};

fn decoded<T: FromSqlOwned>(ty: &Type, raw: &[u8]) -> T {
    T::from_sql(ty, raw).unwrap()
}

fn main() {
    let settings = &::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), quote_all_identifiers: Some(::pgsid::QuoteAllIdentifiers::new(true)), ..Default::default() };
    // The checks of values a server sent, which decoding does not evaluate.
    let public_code = decoded::<public::Code>(&Type::TEXT, b"long").validate_checks().unwrap_err();
    let app_code = decoded::<app::Code>(&Type::TEXT, b"long").validate_checks().unwrap_err();
    let level = decoded::<app::Level>(&Type::INT4, &[0; 4]).validate_checks().unwrap_err();
    let int4 = decoded::<public::Int4>(&Type::INT4, &[0; 4]).validate_checks().unwrap_err();
    println!("madePublicCode\\t{}", public::Code::new(settings, "long".into()).unwrap_err().message());
    println!("madeAppCode\\t{}", app::Code::new(settings, "long".into()).unwrap_err().message());
    println!("madeLevel\\t{}", app::Level::new(0).unwrap_err().message());
    println!("madeInt4\\t{}", public::Int4::new(0).unwrap_err().message());
    let req_null = public::BagsCheckInput {
        req: CheckValue::Null,
        ..Default::default()
    }
    .validate()
    .unwrap_err();
    println!("publicCode\\t{public_code}");
    println!("appCode\\t{app_code}");
    println!("level\\t{level}");
    println!("int4\\t{int4}");
    println!("reqNull\\t{req_null}");
}
`,
    )
    const targetDir = join(sharedTempDirectory, 'pgsid-cargo-target')
    const rustRun = spawnSync('cargo', ['run', '--offline', '--quiet'], {
      cwd: rustDir,
      encoding: 'utf8',
      env: { ...process.env, CARGO_TARGET_DIR: targetDir },
      timeout: 240_000,
    })
    expect(rustRun.status, rustRun.stderr).toBe(0)
    const rustMessages = Object.fromEntries(
      rustRun.stdout
        .trim()
        .split('\n')
        .map((line) => line.split('\t') as [string, string]),
    )
    expect(rustMessages).toEqual({
      publicCode: server['publicCode'],
      appCode: server['appCode'],
      level: server['level'],
      int4: server['int4'],
      // A value is refused as it is made, before an array holds it.
      madePublicCode: server['element'],
      madeAppCode: server['appCode'],
      // A constructor of a domain whose checks read no setting takes none, and writes the names unquoted.
      madeLevel: server['level']!.replace('"app"."level"', 'app.level'),
      madeInt4: server['int4']!.replace('"public"."int4"', 'public.int4'),
      reqNull: server['reqNull'],
    })
  } finally {
    await session.close()
  }
}, 300_000)
