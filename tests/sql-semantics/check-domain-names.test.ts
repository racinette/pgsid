import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'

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
const goValidators = (schema: 'public' | 'app'): string => `package ${schema}

import (
	"encoding/json"
	"errors"
	"os"
	"testing"

	pgsid "example.com/pgsid-check-domain-names/generated/go/pgsid"
)

// NULL as the input field given takes it.
func null[T any](CheckOptional[T]) CheckOptional[T] { return NullCheckValue[T]() }

func TestMessages(t *testing.T) {
	failures := map[string]interface{ Error() string }{}
	${
    schema === 'public'
      ? `long := Code("long")
	none := Int4(0)
	failures["publicCode"] = ValidatePublicCodeDomainChecks(PublicCodeCheckInput{Value: KnownCheckValue(&long)})
	failures["int4"] = ValidatePublicInt4DomainChecks(PublicInt4CheckInput{Value: KnownCheckValue(&none)})
	// The domain columns the server checks first are NULL, leaving the array's reading to decide.
	items := PublicItemsCheckInput{Codes: KnownCheckValue([]Code{"long"})}
	items.A, items.C, items.D = null(items.A), null(items.C), null(items.D)
	failures["element"] = ValidatePublicItemsChecks(items)`
      : `long := Code("long")
	zero := Level(0)
	failures["appCode"] = ValidateAppCodeDomainChecks(AppCodeCheckInput{Value: KnownCheckValue(&long)})
	failures["level"] = ValidateAppLevelDomainChecks(AppLevelCheckInput{Value: KnownCheckValue(&zero)})`
  }
	messages := map[string]string{}
	for name, failure := range failures {
		if failure == nil {
			t.Fatalf("%s passed", name)
		}
		messages[name] = failure.Error()
		// An element's domain fails the table's check that reads the array, with the server's error.
		var refused *pgsid.SQLError
		if errors.As(failure.(error), &refused) {
			messages[name] = refused.Message()
		}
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
	"context"
	"encoding/json"
	"os"
	"testing"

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
	zero := app.Level(0)
	none := public.Int4(0)
	messages := map[string]string{}
	for name, params := range map[string]InsertItemParams{
		"level":      {C: &zero},
		"int4":       {D: &none},
	} {
		err := queries.InsertItem(context.Background(), params)
		if err == nil {
			t.Fatalf("%s passed", name)
		}
		messages[name] = err.Error()
	}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
	document, err := json.Marshal(messages)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_PREVALIDATION"), document, 0o600); err != nil {
		t.Fatal(err)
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
      `schema: schema.sql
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
      driver: pgx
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
      codes: ['long'],
    }).error
    // An element's domain fails the table's check that reads the array, with the server's error.
    typescript['element'] = element?.error?.message ?? JSON.stringify(element)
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
    const prevalidated: Record<string, string | undefined> = {}
    // The query's parameters, each failing its domain.
    for (const [name, params] of [
      ['level', { c: 0, d: null }],
      ['int4', { c: null, d: 0 }],
    ] as const)
      prevalidated[name] = (await insertItem(queryable, params)).error?.message
    expect([calls, prevalidated]).toEqual([0, { level: server['level'], int4: server['int4'] }])

    for (const schema of ['public', 'app'] as const)
      await writeFile(
        join(project, `generated/go/schema/${schema}/messages_test.go`),
        goValidators(schema),
      )
    await writeFile(join(project, 'generated/go/queries/items/prevalidation_test.go'), goQueries)
    const env = {
      ...process.env,
      GOTOOLCHAIN: 'local',
      PGSID_MESSAGES_PUBLIC: join(project, 'public.json'),
      PGSID_MESSAGES_APP: join(project, 'app.json'),
      PGSID_PREVALIDATION: join(project, 'prevalidation.json'),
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
    }).toEqual(server)
    expect(JSON.parse(await readFile(env.PGSID_PREVALIDATION, 'utf8'))).toEqual({
      level: server['level'],
      int4: server['int4'],
    })
  },
  300_000,
)
