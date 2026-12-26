import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arraysOf } from '../support/typescript-arrays.js'
import { goArrays, goComposites, goReceived } from '../support/go-arrays.js'

// The server reads every parameter, in order, before the statement runs: exec_bind_message
// converts its text from the client's encoding (pg_client_to_server, refusing a NUL byte or bytes
// that are no UTF-8), then its type's input reads it, a domain's input checking the value. A
// table's checks run after every parameter is read. An array or a composite parameter's text is
// converted part by part, as array_recv and record_recv read each element and field through its
// own receive function, in order.
const schema = `CREATE DOMAIN tag AS text CONSTRAINT tag_short CHECK (length(VALUE) < 10);
CREATE DOMAIN small AS int2 CONSTRAINT small_pos CHECK (VALUE > 0);
CREATE DOMAIN span AS interval CONSTRAINT span_pos CHECK (VALUE > '0');
CREATE TYPE keyspan AS RANGE (subtype = bytea);
CREATE TYPE keyed AS (keys keyspan, n integer);
CREATE TYPE labelled AS (label varchar(5), n integer);
CREATE TYPE bundle AS (items labelled[], note text, data jsonb);
CREATE TABLE notes (
  a tag,
  b text CONSTRAINT b_not_x CHECK (b <> 'x'),
  c text,
  d small,
  e int2 CONSTRAINT e_pos CHECK (e > 0),
  s keyed CONSTRAINT s_counted CHECK ((s).n > 0)
);
CREATE TABLE boxes (
  a tag,
  words text[],
  l labelled,
  b bundle[],
  tags tag[],
  i interval CONSTRAINT i_pos CHECK (i > '0'),
  sp span
);
CREATE TABLE tagged (tags tag[] CONSTRAINT tags_some CHECK (cardinality(tags) > 0));
`
const queries = `-- name: InsertAB :exec
INSERT INTO notes (a, b) VALUES (@a, @b);

-- name: InsertBA :exec
INSERT INTO notes (b, a) VALUES (@b, @a);

-- name: InsertCA :exec
INSERT INTO notes (c, a) VALUES (@c, @a);

-- name: InsertED :exec
INSERT INTO notes (e, d) VALUES (@e, @d);

-- name: InsertSA :exec
INSERT INTO notes (s, a) VALUES (@s, @a);

-- name: InsertPositional :exec
INSERT INTO notes (c, a) VALUES ($1, $2);

-- name: InsertWords :exec
INSERT INTO boxes (words, a) VALUES (@words, @a);

-- name: InsertLabelled :exec
INSERT INTO boxes (l, a) VALUES (@l, @a);

-- name: InsertBundles :exec
INSERT INTO boxes (b, a) VALUES (@b, @a);

-- name: InsertTags :exec
INSERT INTO boxes (tags, a) VALUES (@tags, @a);

-- name: InsertInterval :exec
INSERT INTO boxes (i) VALUES (@i);

-- name: InsertSpan :exec
INSERT INTO boxes (sp) VALUES (@sp);

-- name: InsertTagged :exec
INSERT INTO tagged (tags) VALUES (@tags);
`
const statements: Record<string, string> = {
  insertAB: 'INSERT INTO notes (a, b) VALUES ($1, $2)',
  insertBA: 'INSERT INTO notes (b, a) VALUES ($1, $2)',
  insertCA: 'INSERT INTO notes (c, a) VALUES ($1, $2)',
  insertED: 'INSERT INTO notes (e, d) VALUES ($1, $2)',
  insertPositional: 'INSERT INTO notes (c, a) VALUES ($1, $2)',
  insertTagged: 'INSERT INTO tagged (tags) VALUES ($1)',
}

const nul = String.fromCharCode(0)
const long = 'far too long text'
// Each call, its parameters in order, and what the server answers sent them.
const cases: {
  query: string
  params: readonly (string | number | readonly string[])[]
  server: string
}[] = [
  {
    query: 'insertAB',
    params: ['x' + nul, 'ok'],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @a',
  },
  {
    query: 'insertAB',
    params: [long, nul],
    server: '23514 value for domain tag violates check constraint "tag_short" [tag_short]',
  },
  {
    query: 'insertBA',
    params: [nul, long],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @b',
  },
  {
    query: 'insertCA',
    params: ['é' + nul, long],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @c',
  },
  {
    query: 'insertBA',
    params: ['x', nul],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @a',
  },
  {
    query: 'insertED',
    params: [40000, 0],
    server: '22003 value "40000" is out of range for type smallint [] @e',
  },
  {
    query: 'insertED',
    params: [1, 40000],
    server: '22003 value "40000" is out of range for type smallint [] @d',
  },
  {
    query: 'insertED',
    params: [0, 1],
    server: '23514 new row for relation "notes" violates check constraint "e_pos" [e_pos]',
  },
  {
    query: 'insertPositional',
    params: [nul, long],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @$1',
  },
  // A domain's check on an element, met reading the parameter through the table's input, is the
  // check's failure, naming no parameter; the element's bytes are the parameter's reading.
  {
    query: 'insertTagged',
    params: [[long]],
    server: '23514 value for domain tag violates check constraint "tag_short" [tag_short]',
  },
  {
    query: 'insertTagged',
    params: [['ok', 'x' + nul]],
    server: '22021 invalid byte sequence for encoding "UTF8": 0x00 [] @tags',
  },
  { query: 'insertAB', params: ['ok', 'ok'], server: 'stored' },
]

const named: Record<string, readonly string[]> = {
  insertAB: ['a', 'b'],
  insertBA: ['b', 'a'],
  insertCA: ['c', 'a'],
  insertED: ['e', 'd'],
  insertTagged: ['tags'],
}

// Each value through the generated query and through pgx alone, which shows what the server and
// pgx do with it; the generated query sends nothing where it fails, unless a part it cannot read
// leaves the parameters to the server.
const goTest = `package notes

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-parameter-reading/generated/go/queries/pgsid/pgx"
	pgsiddb "example.com/pgsid-parameter-reading/generated/go/queries/pgsid/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

${goArrays}
${goReceived}
${goComposites}

type counting struct {
	pgsidpgx.DBTX
	sent int
}

func (c *counting) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent++
	return c.DBTX.Exec(ctx, sql, args...)
}

var serverParameter = regexp.MustCompile(\`parameter \\$(\\d+)\`)

// The failure, with the parameter it names: the server names the one it fails reading in the
// error's context, by number, which names gives the query's name of; a constraint's violation as
// it reads a domain's value is the constraint's.
func describe(err error, names []string) string {
	var server *pgconn.PgError
	var evaluation *pgsid.CheckEvaluationFailure
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	var parameter *pgsid.ParameterError
	var reading *pgsid.ParameterReadingError
	named := ""
	if errors.As(err, &reading) {
		named = " @" + reading.Parameter()
	}
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		if match := serverParameter.FindStringSubmatch(server.Where); match != nil && !strings.HasPrefix(server.Code, "23") {
			number, _ := strconv.Atoi(match[1])
			named = " @" + names[number-1]
		}
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]" + named
	case errors.As(err, &evaluation):
		return evaluation.SQLState() + " " + evaluation.Error() + " [" + evaluation.Constraint() + "]" + named
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]" + named
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " []" + named
	case errors.As(err, &parameter):
		return "malformed " + parameter.Parameter
	}
	return "unsent"
}

func text(value string) *string { return &value }
func tag(value string) *string { item := string(value); return &item }
func small(value int16) *int16 { item := int16(value); return &item }
func int2(value int16) *int16 { return &value }

func TestParameterReading(t *testing.T) {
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
	// A range whose bound is no bytes, which pgx refuses to send.
	unbounded := pgsiddb.MustNewKeyspan(pgsid.Inclusive[[]byte](nil), pgsid.Unbounded[[]byte]())
	one := int32(1)
	keyed := pgsiddb.NewKeyed(pgsiddb.KeyedFields{Keys: pgsid.NullFromPtr(&unbounded), N: pgsid.NullFromPtr(&one)})
	// A constructor refuses a field's value before a query is given it, as the server does reading it.
	for value, want := range map[string]string{
		"\\xff": "22021 invalid byte sequence for encoding \\"UTF8\\": 0xff",
		"\\x00": "22021 invalid byte sequence for encoding \\"UTF8\\": 0x00",
		"too long": "22001 value too long for type character varying(5)",
	} {
		_, err := pgsiddb.NewLabelled(elementSettings(), pgsiddb.LabelledFields{Label: pgsid.NullFromPtr(&value), N: pgsid.NullFromPtr(&one)})
		var refused *pgsid.SQLError
		if !errors.As(err, &refused) || refused.SQLState()+" "+refused.Message() != want {
			t.Errorf("a label %q is refused with %v, not %s", value, err, want)
		}
	}
	labelled := func(label string) pgsiddb.Labelled {
		return composite[pgsiddb.Labelled](conn.TypeMap(), "labelled", "varchar", label, "int4", one)
	}
	bundle := func(items []pgsiddb.Labelled, note string) pgsiddb.Bundle {
		data, err := pgsid.ParseJSONB[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, "{}")
		if err != nil {
			t.Fatal(err)
		}
		return composite[pgsiddb.Bundle](conn.TypeMap(), "bundle", "_labelled", elements(items), "text", note, "jsonb", data)
	}
	negative := pgsid.IntervalOf(0, -1, 0)
	for _, c := range []struct {
		name      string
		sql       string
		names     []string
		args      []any
		generated func(q *Queries) error
		want      string
	}{
		{"domain NUL", "INSERT INTO notes (a, b) VALUES ($1, $2)", []string{"a", "b"}, []any{tag("x\\x00"), text("ok")},
			func(q *Queries) error { return q.InsertAB(ctx, InsertABParams{A: pgsid.NullFromPtr(tag("x\\x00")), B: pgsid.NullFromPtr(text("ok"))}) }, ""},
		{"domain first", "INSERT INTO notes (a, b) VALUES ($1, $2)", []string{"a", "b"}, []any{tag(long), text("\\x00")},
			func(q *Queries) error { return q.InsertAB(ctx, InsertABParams{A: pgsid.NullFromPtr(tag(long)), B: pgsid.NullFromPtr(text("\\x00"))}) }, ""},
		{"table input first", "INSERT INTO notes (b, a) VALUES ($1, $2)", []string{"b", "a"}, []any{text("\\xff"), tag(long)},
			func(q *Queries) error { return q.InsertBA(ctx, InsertBAParams{B: pgsid.NullFromPtr(text("\\xff")), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"unchecked first", "INSERT INTO notes (c, a) VALUES ($1, $2)", []string{"c", "a"}, []any{text("a\\xe9"), tag(long)},
			func(q *Queries) error { return q.InsertCA(ctx, InsertCAParams{C: pgsid.NullFromPtr(text("a\\xe9")), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"domain before the table", "INSERT INTO notes (b, a) VALUES ($1, $2)", []string{"b", "a"}, []any{text("x"), tag("\\x00")},
			func(q *Queries) error { return q.InsertBA(ctx, InsertBAParams{B: pgsid.NullFromPtr(text("x")), A: pgsid.NullFromPtr(tag("\\x00"))}) }, ""},
		{"positional", "INSERT INTO notes (c, a) VALUES ($1, $2)", []string{"$1", "$2"}, []any{text("\\x00"), tag(long)},
			func(q *Queries) error { return q.InsertPositional(ctx, InsertPositionalParams{Param1: pgsid.NullFromPtr(text("\\x00")), Param2: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"unsent", "INSERT INTO notes (s, a) VALUES ($1, $2)", []string{"s", "a"}, []any{&keyed, tag(long)},
			func(q *Queries) error { return q.InsertSA(ctx, InsertSAParams{S: pgsid.NullFromPtr(&keyed), A: pgsid.NullFromPtr(tag(long))}) }, "malformed s"},
		{"table check", "INSERT INTO notes (e, d) VALUES ($1, $2)", []string{"e", "d"}, []any{int2(0), small(1)},
			func(q *Queries) error { return q.InsertED(ctx, InsertEDParams{E: pgsid.NullFromPtr(int2(0)), D: pgsid.NullFromPtr(small(1))}) }, ""},
		{"stored", "INSERT INTO notes (a, b) VALUES ($1, $2)", []string{"a", "b"}, []any{tag("ok"), text("ok")},
			func(q *Queries) error { return q.InsertAB(ctx, InsertABParams{A: pgsid.NullFromPtr(tag("ok")), B: pgsid.NullFromPtr(text("ok"))}) }, ""},
		{"array element", "INSERT INTO boxes (words, a) VALUES ($1, $2)", []string{"words", "a"}, []any{[]string{"ok", "x\\x00"}, tag(long)},
			func(q *Queries) error { return q.InsertWords(ctx, InsertWordsParams{Words: received([]string{"ok", "x\\x00"}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"array element's bytes", "INSERT INTO boxes (words, a) VALUES ($1, $2)", []string{"words", "a"}, []any{[]string{"a\\xe9"}, tag(long)},
			func(q *Queries) error { return q.InsertWords(ctx, InsertWordsParams{Words: received([]string{"a\\xe9"}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"array read", "INSERT INTO boxes (words, a) VALUES ($1, $2)", []string{"words", "a"}, []any{[]string{"ok", "é"}, tag(long)},
			func(q *Queries) error { return q.InsertWords(ctx, InsertWordsParams{Words: array([]string{"ok", "é"}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"composite field", "INSERT INTO boxes (l, a) VALUES ($1, $2)", []string{"l", "a"}, []any{labelled("\\xff"), tag(long)},
			func(q *Queries) error { l := labelled("\\xff"); return q.InsertLabelled(ctx, InsertLabelledParams{L: pgsid.NullFromPtr(&l), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"nested field", "INSERT INTO boxes (b, a) VALUES ($1, $2)", []string{"b", "a"}, []any{[]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("ok")}, "a\\xe9")}, tag(long)},
			func(q *Queries) error { return q.InsertBundles(ctx, InsertBundlesParams{B: array([]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("ok")}, "a\\xe9")}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"nested element", "INSERT INTO boxes (b, a) VALUES ($1, $2)", []string{"b", "a"}, []any{[]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("ok"), labelled("\\x00")}, "ok")}, tag(long)},
			func(q *Queries) error { return q.InsertBundles(ctx, InsertBundlesParams{B: array([]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("ok"), labelled("\\x00")}, "ok")}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"earlier field refused", "INSERT INTO boxes (b, a) VALUES ($1, $2)", []string{"b", "a"}, []any{[]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("too long")}, "\\x00")}, tag("ok")},
			func(q *Queries) error { return q.InsertBundles(ctx, InsertBundlesParams{B: array([]pgsiddb.Bundle{bundle([]pgsiddb.Labelled{labelled("too long")}, "\\x00")}), A: pgsid.NullFromPtr(tag("ok"))}) }, ""},
		{"domain element", "INSERT INTO boxes (tags, a) VALUES ($1, $2)", []string{"tags", "a"}, []any{[]string{"x\\x00"}, tag(long)},
			func(q *Queries) error { return q.InsertTags(ctx, InsertTagsParams{Tags: received([]string{"x\\x00"}), A: pgsid.NullFromPtr(tag(long))}) }, ""},
		{"domain element violated through the table", "INSERT INTO tagged (tags) VALUES ($1)", []string{"tags"}, []any{[]string{string(long)}},
			func(q *Queries) error { return q.InsertTagged(ctx, InsertTaggedParams{Tags: array([]string{string(long)})}) }, ""},
		{"domain element's bytes through the table", "INSERT INTO tagged (tags) VALUES ($1)", []string{"tags"}, []any{[]string{"ok", "x\\x00"}},
			func(q *Queries) error { return q.InsertTagged(ctx, InsertTaggedParams{Tags: received([]string{"ok", "x\\x00"})}) }, ""},
		{"interval check", "INSERT INTO boxes (i) VALUES ($1)", []string{"i"}, []any{&negative},
			func(q *Queries) error { return q.InsertInterval(ctx, InsertIntervalParams{I: pgsid.NullFromPtr(&negative)}) }, ""},
		{"interval domain", "INSERT INTO boxes (sp) VALUES ($1)", []string{"sp"}, []any{&negative},
			func(q *Queries) error { return q.InsertSpan(ctx, InsertSpanParams{Sp: pgsid.NullFromPtr(&negative)}) }, ""},
	} {
		_, err := conn.Exec(ctx, c.sql, c.args...)
		server := describe(err, c.names)
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)), c.names)
		// A query that leaves the parameters to the server sends them and gives its answer.
		sends := c.want == "sent"
		want := server
		if c.want != "" && !sends {
			want = c.want
		}
		if (c.name == "unsent") != (server == "unsent") {
			t.Errorf("%s: pgx gives %s", c.name, server)
		}
		if got != want {
			t.Errorf("%s: the generated query gives %q, the server %q", c.name, got, want)
		}
		if (got == "stored" || sends) != (db.sent == 1) || db.sent > 1 {
			t.Errorf("%s: sent %d", c.name, db.sent)
		}
		t.Logf("%s: %s", c.name, got)
	}
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-parameter-reading-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/notes.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-parameter-reading')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('fails a parameter the server refuses reading it as that parameter, in parameter order, in TypeScript and Go', async () => {
  const built = await buildProject({
    baseDirectory: root,
    settings: { clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  })
  expect(built.state.diagnostics).toEqual([])
  const runtime: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const name of [
    'InsertAB',
    'InsertBA',
    'InsertCA',
    'InsertED',
    'InsertPositional',
    'InsertTagged',
  ])
    Object.assign(runtime, await import(join(root, `generated/runtime/notes/${name}.ts`)))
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
  const describe = (
    error: { code?: string; message: string; constraint?: string },
    parameter?: string,
  ): string =>
    `${error.code} ${error.message} [${error.constraint ?? ''}]` +
    (parameter === undefined ? '' : ` @${parameter}`)
  for (const { query, params, server: expected } of cases) {
    // An array is sent to the server as its text, elements quoted.
    const values = params.map((param) =>
      typeof param === 'object'
        ? `{${param.map((item) => `"${item.replace(/["\\]/gu, '\\$&')}"`).join(',')}}`
        : param,
    )
    const answer = await db.query(statements[query]!, values).then(
      () => 'stored',
      (error: { code: string; message: string; constraint?: string; where?: string }) => {
        // The server names the parameter it fails reading in the error's context; a constraint's
        // violation as it reads a domain's value is the constraint's.
        const number = /parameter \$(\d+)/u.exec(error.where ?? '')?.[1]
        return describe(
          error,
          number === undefined || error.code.startsWith('23')
            ? undefined
            : (named[query]?.[Number(number) - 1] ?? `$${number}`),
        )
      },
    )
    expect(answer, `${query} ${JSON.stringify(params)}`).toBe(expected)
    sent = 0
    const names = named[query]
    const result = (await runtime[query]!(
      counting,
      ...(names
        ? [arraysOf(Object.fromEntries(names.map((name, at) => [name, params[at]])))]
        : params),
    )) as
      | { ok: true }
      | {
          ok: false
          error: { code?: string; message: string; constraint?: string }
          parameter?: string
        }
    expect(
      [query, params, result.ok ? 'stored' : describe(result.error, result.parameter), sent],
      'the generated query',
    ).toEqual([query, params, expected, expected === 'stored' ? 1 : 0])
  }
  // A value no driver sends leaves nothing sent, however a later parameter fails.
  sent = 0
  const unsent = (await runtime['insertAB']!(counting, { a: long, b: '\uD800' })) as {
    ok: boolean
    error?: { kind: string; message: string }
  }
  expect([unsent.error?.kind, unsent.error?.message, sent]).toEqual([
    'conversion',
    'Parameter b holds a malformed text value',
    0,
  ])
  await writeFile(join(root, 'generated/go/queries/notes/parameter_reading_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/notes/'],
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
}, 300_000)
