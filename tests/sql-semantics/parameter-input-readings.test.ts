import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { must } from '../../packages/runtime/src/pg/must.js'
import type { Result } from '../../packages/runtime/src/queryable.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { buildTypescriptRuntime, typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { publicSystemConstructors, publicValueConstructors } from './public-value-constructors.js'

buildTypescriptRuntime()
const temporal = await publicValueConstructors()
const lsn = (await publicSystemConstructors()).pg_lsn('0/16')
const { uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as {
  uuid(text: string): Result<object, unknown>
}
const constructors = (await import(typescriptRuntimeModule('pg/index'))) as Record<
  string,
  (value: unknown) => { ok: true } | { ok: false; error: { code: string; message: string } }
>

const { enumParser, enumType } = constructors as unknown as {
  enumParser(type: unknown): (typeof constructors)[string]
  enumType(name: string, labels: readonly string[]): unknown
}
const makers: typeof constructors = {
  ...constructors,
  mood: enumParser(enumType('public.mood', ['ok', 'sad'])),
}

// The server reads every parameter through its type's input before the statement runs, a parameter
// no check reads included, and converts its text from the client's encoding first. Where the
// generated code ports the type's reading of what its driver sends, a value the server refuses
// fails the statement unsent with the server's error; where it does not, or where the session's
// encodings decide the text, a later check rejects nothing: the statement is sent.
const schema = `CREATE TYPE mood AS ENUM ('ok', 'sad');
CREATE DOMAIN tag AS text CONSTRAINT tag_short CHECK (length(VALUE) < 10);
CREATE TABLE r (
  i2 smallint, i4 integer, i8 bigint, o oid, f4 real, u uuid, m mood, ts timestamp, l pg_lsn, t text,
  a tag
);
`
const columns = ['i2', 'i4', 'i8', 'o', 'f4', 'u', 'm', 'ts', 'l', 't'] as const
type Column = (typeof columns)[number]
const pascal = (name: string): string => name[0]!.toUpperCase() + name.slice(1)
const queries = columns
  .map(
    (column) =>
      `-- name: Insert${pascal(column)} :exec\nINSERT INTO r (${column}, a) VALUES (@${column}, @a);\n`,
  )
  .join('\n')

const long = 'far too long text'
const tagShort = '23514 value for domain tag violates check constraint "tag_short" [tag_short]'

// Each call: the column given, its value as the generated query takes it and as the server is sent
// it, the constructor that refuses it as the server does, the domain parameter after it, what the
// server answers, what the generated query reports locally (where it skips an earlier parameter it
// leaves undecided or unread), and whether the generated query sends it.
type Case = {
  column: Column
  value: unknown
  sent?: unknown
  made?: string
  a?: string
  server: string
  local?: string
  // What the generated query throws of a value that is not of its parameter's type.
  throws?: string
  sends: boolean
}
// A value of a type a JavaScript number or bigint holds more of than the type is made by the type's
// object, which refuses what the server's input refuses, with the server's error. A value forced
// past it is sent unread: a later check fails first, and else the server refuses it.
const outOfRange = (
  column: Column,
  made: string,
  value: unknown,
  server: string,
  sent?: unknown,
): Case[] => [
  {
    column,
    value,
    ...(sent === undefined ? {} : { sent }),
    made,
    server,
    local: tagShort,
    sends: false,
  },
  { column, value, ...(sent === undefined ? {} : { sent }), a: 'ok', server, sends: true },
]
const both: Case[] = [
  // An integer outside its type's range, which the type's input refuses.
  ...outOfRange(
    'i4',
    'int4',
    3000000000,
    '22003 value "3000000000" is out of range for type integer []',
  ),
  { column: 'i4', value: -5, server: tagShort, sends: false },
  ...outOfRange('i2', 'int2', 70000, '22003 value "70000" is out of range for type smallint []'),
  ...outOfRange(
    'i8',
    'int8',
    9223372036854775808n,
    '22003 value "9223372036854775808" is out of range for type bigint []',
    '9223372036854775808',
  ),
  {
    column: 'i8',
    value: -9223372036854775808n,
    sent: '-9223372036854775808',
    server: tagShort,
    sends: false,
  },
  // An identifier past 2^32 - 1, and one the platform's strtoul decides.
  ...outOfRange('o', 'oid', 5000000000, '22003 value "5000000000" is out of range for type oid []'),
  { column: 'o', value: -3000000000, server: tagShort, sends: false },
  { column: 'o', value: -3000000000, a: 'ok', server: 'stored', sends: true },
  { column: 'o', value: -1, server: tagShort, sends: false },
  // A float4 that rounds to infinity or to zero, and one that does not.
  ...outOfRange('f4', 'float4', 1e300, '22003 "1e+300" is out of range for type real []'),
  ...outOfRange('f4', 'float4', 1e-50, '22003 "1e-50" is out of range for type real []'),
  { column: 'f4', value: 1e-45, server: tagShort, sends: false },
  { column: 'f4', value: 0.1, server: tagShort, sends: false },
  // A uuid is made by its constructor, which refuses what the server's input refuses, so the
  // server reads every uuid sent, as the text a uuid made from braces, upper case and groups of four
  // is sent as.
  {
    column: 'u',
    value: must(uuid('{A0EEBC99-9C0B4EF8-BB6D6BB9-BD380A11}')),
    sent: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    server: tagShort,
    sends: false,
  },
  {
    column: 'u',
    value: must(uuid('a0eebc999c0b4ef8bb6d6bb9bd380a11')),
    sent: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    a: 'ok',
    server: 'stored',
    sends: true,
  },
  // A label's text is refused by the enum's reader, and one forced past the type is not sent.
  {
    column: 'm',
    value: 'nope',
    made: 'mood',
    a: 'ok',
    server: '22P02 invalid input value for enum mood: "nope" []',
    throws: 'Parameter m holds a malformed public.mood value',
    sends: false,
  },
  { column: 'm', value: 'sad', server: tagShort, sends: false },
  // A timestamp, given a value and NULL.
  {
    column: 'ts',
    value: temporal.timestamp(0n),
    sent: '1970-01-01 00:00:00',
    server: tagShort,
    sends: false,
  },
  { column: 'ts', value: null, server: tagShort, sends: false },
  // A WAL location, given a value and NULL.
  { column: 'l', value: lsn, sent: '0/16', server: tagShort, sends: false },
  { column: 'l', value: lsn, sent: '0/16', a: 'ok', server: 'stored', sends: true },
  { column: 'l', value: null, server: tagShort, sends: false },
]
// Under declared UTF8 client and server encodings, text beyond ASCII converts.
const declaredCases: Case[] = [
  ...both,
  { column: 't', value: 'é', server: tagShort, sends: false },
  { column: 't', value: 'ok', a: 'éééééééééé', server: tagShort, sends: false },
]
// Under a declared UTF8 client encoding alone, undecided non-ASCII text on t is skipped when a fails,
// while non-ASCII text on a itself leaves a's check undecided and sends the statement.
const clientCases: Case[] = [
  { column: 't', value: 'é', server: tagShort, sends: false },
  { column: 't', value: 'é', a: 'ok', server: 'stored', sends: true },
  { column: 't', value: 'ok', a: 'éééééééééé', server: tagShort, sends: true },
  { column: 't', value: 'ok', server: tagShort, sends: false },
]
// With no encoding declared, undecided non-ASCII text on t is skipped when a fails, and sent otherwise.
const undeclaredCases: Case[] = [
  { column: 't', value: 'é', server: tagShort, sends: false },
  { column: 't', value: 'é', a: 'ok', server: 'stored', sends: true },
  { column: 't', value: 'ok', server: tagShort, sends: false },
]

// Each value through the generated query and through pgx alone, which shows what the server does
// with it; the generated query sends it where the case says so, and then gives the server's answer.
const goTest = (cases: string) => `package rows

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-parameter-input-readings/generated/go/queries/pgsid/pgx"
	pgsiddb "example.com/pgsid-parameter-input-readings/generated/go/queries/pgsid/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type counting struct {
	pgsidpgx.DBTX
	sent int
}

func (c *counting) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent++
	return c.DBTX.Exec(ctx, sql, args...)
}

func describe(err error) string {
	var server *pgconn.PgError
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]"
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]"
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " []"
	}
	// pgx words the refusal of a value by how it is given it.
	text := err.Error()
	return "unsent " + text[max(0, strings.LastIndex(text, "pgsid: ")):]
}

func tag(value string) *string { item := string(value); return &item }
func pointer[T any](value T) *T { return &value }

var _ = time.Time{}
var _ pgsiddb.Mood

func TestParameterInputReading(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	long := "${long}"
	for _, c := range []struct {
		name      string
		sql       string
		args      []any
		generated func(q *Queries) error
		sends     bool
		local     string
	}{
${cases}
	} {
		_, err := conn.Exec(ctx, c.sql, c.args...)
		server := describe(err)
		want := server
		if c.local != "" {
			want = c.local
		}
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)))
		if got != want {
			t.Errorf("%s: the generated query gives %q, want %q (server %q)", c.name, got, want, server)
		}
		if c.sends != (db.sent == 1) || db.sent > 1 {
			t.Errorf("%s: sent %d", c.name, db.sent)
		}
		t.Logf("%s: %s", c.name, got)
	}
}
`
const goCase = (
  name: string,
  column: Column,
  value: string,
  sends: boolean,
  a = 'tag(long)',
  local = '',
): string => {
  const query = `Insert${pascal(column)}`
  return `		{${JSON.stringify(name)}, "INSERT INTO r (${column}, a) VALUES ($1, $2)", []any{${value}, ${a}},
			func(q *Queries) error { return q.${query}(ctx, ${query}Params{${pascal(column)}: pgsid.NullFromPtr(${value}), A: pgsid.NullFromPtr(${a})}) }, ${sends}, ${JSON.stringify(local)}},`
}
// pgx sends a Go integer, float and uuid in binary, which their receive functions read whole; an
// enum's label and text as text; a time as microseconds, which the server checks against its range;
// a WAL location as text.
// The zero value of an enum is no label: it is left undecided, and pgx refuses to send it.
const goDeclaredCases = [
  goCase('an integer', 'i4', 'pointer(int32(-5))', false),
  goCase('an identifier', 'o', 'pointer(pgsid.NewOID(4000000000))', false),
  goCase('a float4', 'f4', 'pointer(float32(0.1))', false),
  goCase('no label', 'm', 'pointer(pgsiddb.Mood{})', false, 'tag(long)', tagShort),
  goCase('no label, passing second', 'm', 'pointer(pgsiddb.Mood{})', true, 'tag("ok")'),
  goCase('a captured label', 'm', 'pointer(pgsiddb.MoodSad)', false),
  goCase('a time', 'ts', 'pointer(pgsid.MustNewTimestamp(1970, 1, 1, 0, 0, 0, 0))', false),
  goCase('no time', 'ts', '(*pgsid.Timestamp)(nil)', false),
  goCase('an LSN', 'l', 'pointer(pgsid.LSNFromUint64(22))', false),
  goCase('an LSN, passing second', 'l', 'pointer(pgsid.LSNFromUint64(22))', true, 'tag("ok")'),
  goCase('no LSN', 'l', '(*pgsid.LSN)(nil)', false),
  goCase('text beyond ASCII', 't', 'pointer("é")', false),
  goCase('a domain beyond ASCII', 't', 'pointer("ok")', false, 'tag("éééééééééé")'),
].join('\n')
const goClientCases = [
  goCase('text beyond ASCII', 't', 'pointer("é")', false),
  goCase('text beyond ASCII, passing second', 't', 'pointer("é")', true, 'tag("ok")'),
  goCase('a domain beyond ASCII', 't', 'pointer("ok")', true, 'tag("éééééééééé")'),
  goCase('ASCII text', 't', 'pointer("ok")', false),
].join('\n')
const goUndeclaredCases = [
  goCase('text beyond ASCII', 't', 'pointer("é")', false),
  goCase('text beyond ASCII, passing second', 't', 'pointer("é")', true, 'tag("ok")'),
  goCase('ASCII text', 't', 'pointer("ok")', false),
].join('\n')

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>
const roots: string[] = []

beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const run = async (settings: CheckExecutionContext, cases: readonly Case[], goCases: string) => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-parameter-input-readings-'))
  roots.push(root)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
    # Without a schema a domain's value is its base type's, which the query checks.
    go:
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-parameter-input-readings')
  const built = await buildProject({ baseDirectory: root, settings })
  expect(built.state.diagnostics).toEqual([])
  const runtime: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const column of new Set(cases.map((item) => item.column)))
    Object.assign(
      runtime,
      await import(join(root, `generated/runtime/rows/Insert${pascal(column)}.ts`)),
    )
  const helpers = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: unknown): { queryText(...args: unknown[]): Promise<unknown> }
  }
  const queryable = helpers.fromPglite(db)
  let sent = 0
  const counting = {
    queryText: (...args: unknown[]) => {
      sent++
      return queryable.queryText(...args)
    },
  }
  const describe = (error: { code?: string; message: string; constraint?: string }): string =>
    `${error.code} ${error.message} [${error.constraint ?? ''}]`
  for (const {
    column,
    value,
    sent: sentValue,
    made,
    a = long,
    server: expected,
    local,
    throws,
    sends,
  } of cases) {
    const answer = await db
      .query(`INSERT INTO r (${column}, a) VALUES ($1, $2)`, [
        sentValue === undefined ? value : sentValue,
        a,
      ])
      .then(
        () => 'stored',
        (error: { code: string; message: string; constraint?: string }) => describe(error),
      )
    const label = `${column} ${String(value)}`
    expect(answer, label).toBe(expected)
    if (made !== undefined) {
      const refused = makers[made]!(value)
      expect(
        [label, refused.ok ? 'made' : `${refused.error.code} ${refused.error.message} []`],
        'its constructor',
      ).toEqual([label, expected])
    }
    sent = 0
    if (throws !== undefined) {
      await expect(
        runtime[`insert${pascal(column)}`]!(counting, { [column]: value, a }),
        label,
      ).rejects.toThrow(new TypeError(throws))
      expect([label, sent]).toEqual([label, 0])
      continue
    }
    const result = (await runtime[`insert${pascal(column)}`]!(counting, { [column]: value, a })) as
      { ok: true } | { ok: false; error: { code?: string; message: string; constraint?: string } }
    expect(
      [label, result.ok ? 'stored' : describe(result.error), sent],
      'the generated query',
    ).toEqual([label, local ?? expected, sends ? 1 : 0])
  }
  await db.exec('DELETE FROM r')
  await writeFile(join(root, 'generated/go/queries/rows/parameter_input_test.go'), goTest(goCases))
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/rows/'],
    {
      cwd: root,
      env: {
        ...process.env,
        GOTOOLCHAIN: 'local',
        PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 240_000,
    },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
  expect(result.stdout).toContain('ok')
}

it('reads a parameter no check reads through its type, under declared UTF8 encodings, in TypeScript and Go', async () => {
  await run({ clientEncoding: 'UTF8', serverEncoding: 'UTF8' }, declaredCases, goDeclaredCases)
}, 300_000)

it('sends a statement whose text beyond ASCII the server encoding decides, in TypeScript and Go', async () => {
  await run({ clientEncoding: 'UTF8' }, clientCases, goClientCases)
}, 300_000)

it('sends a statement whose text beyond ASCII the client encoding decides, in TypeScript and Go', async () => {
  await run({}, undeclaredCases, goUndeclaredCases)
}, 300_000)
