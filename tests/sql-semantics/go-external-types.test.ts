import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  externalColumnTypes,
  externalColumns,
  externalDatabase,
  externalFixture,
  externalTexts,
  reportedExternalTypes,
  unreadableFixture,
} from '../support/external-cases.js'
import { goArrays } from '../support/go-arrays.js'
import { writeGoModule } from '../support/go-module.js'

// The types pgsid knows nothing of, those of extensions among them: what a query reads of one is sent back as it
// was, alone and in every container, and no program makes one.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const database = externalDatabase('go')

const schema = `${externalFixture}${unreadableFixture}`
const pascal = (name: string): string => `${name[0]!.toUpperCase()}${name.slice(1)}`
const queries = `${externalColumns
  .map(
    (column) => `-- name: Get${pascal(column)} :one
${column === 'grid' ? '-- dimensions: v 2\n' : ''}SELECT ${column} AS v FROM app.items WHERE id = @id;
-- name: Put${pascal(column)} :one
${column === 'grid' ? '-- dimensions: @v 2\n-- dimensions: v 2\n' : ''}INSERT INTO app.items (id, ${column}) VALUES (@id, @v) RETURNING ${column} AS v;
`,
  )
  .join('')}-- name: CastC :one
SELECT @v::text::citext AS v;
-- name: CastP :one
SELECT @v::text::ext.ltree AS v;
-- name: CastPs :one
SELECT @v::text[]::ext.ltree[] AS v;
-- name: CastNote :one
SELECT ROW(1, @c::text::citext, @p::text::ext.ltree)::app.tagged AS v;
-- name: CastSeg :one
SELECT @v::text::seg AS v;
-- name: PutSeg :one
INSERT INTO app.segs (id, s) VALUES (@id, @v) RETURNING s AS v;
-- name: PutWant :one
INSERT INTO app.wants (w, c) VALUES (@w, @c) RETURNING w AS v;
-- name: Trees :many
SELECT adbin AS v FROM pg_attrdef;
-- name: PutTree :one
SELECT @v::pg_node_tree AS v;
`

const literal = (text: string): string => `\`${text}\``
const composites: ReadonlySet<string> = new Set(['note'])

const goTest = `package held

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"example.com/external/generated/db/app"
	"example.com/external/generated/db/ext"
	"example.com/external/generated/db/public"
	pgsidpgx "example.com/external/generated/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pgsid "github.com/racinette/pgsid/go"
)

${goArrays}
func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

func answered[T any](t *testing.T) func(T, error) T {
	return func(value T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}

func expect[T comparable](t *testing.T, got, want T) {
	t.Helper()
	if got != want {
		t.Errorf("%v, not %v", got, want)
	}
}

func refused(t *testing.T, err error, code string) string {
	t.Helper()
	var here *pgsid.SQLError
	if errors.As(err, &here) && here.SQLState() == code {
		return here.Message()
	}
	var server *pgconn.PgError
	if !errors.As(err, &server) || server.Code != code {
		t.Fatalf("%v, not the error %s", err, code)
	}
	return server.Message
}

func fails(t *testing.T, err error, words string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), words) {
		t.Errorf("%v, not %q", err, words)
	}
}

func panics(t *testing.T, words string, body func()) {
	t.Helper()
	defer func() {
		t.Helper()
		held, ok := recover().(error)
		if !ok || !strings.Contains(held.Error(), words) {
			t.Errorf("%v, not a panic of %q", held, words)
		}
	}()
	body()
}

func connect(t *testing.T) (*pgx.Conn, *Queries) {
	t.Helper()
	conn := answered[*pgx.Conn](t)(pgx.Connect(context.Background(), os.Getenv("PGSID_EXTERNAL")))
	t.Cleanup(func() { conn.Close(context.Background()) })
	if err := pgsidpgx.RegisterTypes(context.Background(), conn); err != nil {
		t.Fatal(err)
	}
	return conn, New(answered[*pgsid.Connection](t)(pgsid.Connect(context.Background(), conn, pgsid.Settings{})))
}

func TestRoundTrips(t *testing.T) {
	ctx := context.Background()
	conn, queries := connect(t)
	stored := func(column string, id int32) (text *string) {
		t.Helper()
		if err := conn.QueryRow(ctx, "SELECT "+column+"::text FROM app.items WHERE id = $1", id).Scan(&text); err != nil {
			t.Fatal(err)
		}
		return text
	}
	same := func(left, right *string) bool {
		return left == nil && right == nil || left != nil && right != nil && *left == *right
	}
	id := int32(0)
${externalColumns
  .map(
    (column) => `	for _, text := range []*string{${[
      ...externalTexts[column].map((text) => `ptr(${literal(text)})`),
      'nil',
    ].join(', ')}} {
		kept, again := id+1, id+2
		id += 2
		if _, err := conn.Exec(ctx, "INSERT INTO app.items (id, ${column}) VALUES ($1, $2::text::${externalColumnTypes[column]})", kept, text); err != nil {
			t.Fatal(err)
		}
		read := answered[Get${pascal(column)}Row](t)(queries.Get${pascal(column)}(ctx, Get${pascal(column)}Params{Id: some(kept)})).V
		back := answered[Put${pascal(column)}Row](t)(queries.Put${pascal(column)}(ctx, Put${pascal(column)}Params{Id: again, V: read})).V
		if !same(stored("${column}", kept), stored("${column}", again)) {
			t.Errorf("${column}: %v was sent back otherwise", *stored("${column}", kept))
		}
		expect(t, read.Valid, text != nil)
		expect(t, back.Valid, text != nil)
		if read.Valid && !${composites.has(column) ? 'app.TaggedIsIdentical(read.V, back.V)' : 'read.V.IsIdentical(back.V)'} {
			t.Errorf("${column}: %v is not identical to itself", read.V)
		}
	}
`,
  )
  .join('')}}

func ptr[T any](value T) *T { return &value }

func TestValues(t *testing.T) {
	ctx := context.Background()
	_, queries := connect(t)
	of := func(text string) public.Citext {
		return answered[CastCRow](t)(queries.CastC(ctx, CastCParams{V: some(text)})).V.V
	}
	upper, same, lower := of("Ab"), of("Ab"), of("aB")
	expect(t, upper.Text(), "Ab")
	expect(t, upper.String(), "Ab")
	expect(t, string(answered[[]byte](t)(json.Marshal(map[string]any{"upper": upper}))), \`{"upper":"Ab"}\`)
	expect(t, upper.IsIdentical(same), true)
	// The server's own equality of the type holds of the two.
	expect(t, upper.IsIdentical(lower), false)
	fails(t, json.Unmarshal([]byte(\`"Ab"\`), &same), "the server alone reads the text of a value of public.citext")
	expect(t, same.Text(), "Ab")
	var none public.Citext
	expect(t, none.IsIdentical(of("")), false)
	_, err := json.Marshal(none)
	fails(t, err, "the zero value of public.citext is no value of it")
	_, err = queries.PutC(ctx, PutCParams{Id: 900, V: some(none)})
	fails(t, err, "the zero value of public.citext is no value of it")
	_, err = pgsid.NewArray1([]pgsid.Null[public.Citext]{some(none)})
	fails(t, err, "the zero value of public.citext is no value of it")
}

func TestCasts(t *testing.T) {
	ctx := context.Background()
	_, queries := connect(t)
	expect(t, answered[CastPRow](t)(queries.CastP(ctx, CastPParams{V: some("a.b")})).V.V.Text(), "a.b")
	_, err := queries.CastP(ctx, CastPParams{V: some("a..b")})
	refused(t, err, "42601")
	texts := pgsid.MustNewTextArray1(elementSettings(), []pgsid.Null[string]{some("a.b"), {}})
	expect(t, answered[CastPsRow](t)(queries.CastPs(ctx, CastPsParams{V: some(texts)})).V.V.String(), "{a.b,NULL}")
	note := answered[CastNoteRow](t)(queries.CastNote(ctx, CastNoteParams{C: some("Ab"), P: some("a.b")})).V
	expect(t, note.N().V, 1)
	expect(t, note.C().V.Text()+" "+note.P().V.Text(), "Ab a.b")
	// A type with no binary form is read and sent as any other.
	seg := answered[CastSegRow](t)(queries.CastSeg(ctx, CastSegParams{V: some("1 .. 2")})).V
	expect(t, seg.V.Text(), "1 .. 2")
	expect(t, answered[PutSegRow](t)(queries.PutSeg(ctx, PutSegParams{Id: 1, V: seg})).V.V.IsIdentical(seg.V), true)
}

func TestMade(t *testing.T) {
	ctx := context.Background()
	_, queries := connect(t)
	c := func(text string) public.Citext {
		return answered[CastCRow](t)(queries.CastC(ctx, CastCParams{V: some(text)})).V.V
	}
	p := answered[CastPRow](t)(queries.CastP(ctx, CastPParams{V: some("a.b")})).V.V
	list := pgsid.MustNewArray1([]pgsid.Null[public.Citext]{some(c(\`a,"b"\`)), {}, some(c("NULL"))})
	expect(t, answered[PutCsRow](t)(queries.PutCs(ctx, PutCsParams{Id: 950, V: some(list)})).V.V.String(), \`{"a,\\"b\\"",NULL,"NULL"}\`)
	note := app.MustNewTagged(app.TaggedFields{N: some(int32(7)), C: some(c("x y")), P: some(p)})
	expect(t, app.TaggedString(answered[PutNoteRow](t)(queries.PutNote(ctx, PutNoteParams{Id: 951, V: some(note)})).V.V), \`(7,"x y",a.b)\`)
	span := public.NewAppSpan(pgsid.Inclusive(c("a")), pgsid.Inclusive(c("C")))
	expect(t, answered[PutSpanRow](t)(queries.PutSpan(ctx, PutSpanParams{Id: 952, V: some(span)})).V.V.String(), "[a,C]")
	// A domain that can refuse nothing takes a value the server made.
	route := answered[app.Route](t)(app.NewRoute(p))
	expect(t, answered[PutRouteRow](t)(queries.PutRoute(ctx, PutRouteParams{Id: 953, V: some(route)})).V.V.Base().Text(), "a.b")
	expect(t, route.IsIdentical(route), true)
	routes := app.NewRoutes(pgsid.MustNewArray1([]pgsid.Null[ext.Ltree]{some(p)}))
	expect(t, answered[PutRoutesRow](t)(queries.PutRoutes(ctx, PutRoutesParams{Id: 954, V: some(routes)})).V.V.String(), "{a.b}")
	wanted := answered[app.Wanted](t)(app.NewWanted(c("w")))
	expect(t, answered[PutWantRow](t)(queries.PutWant(ctx, PutWantParams{W: wanted, C: c("z")})).V.Base().Text(), "w")
	// The text of a container of such a type is read by the server alone.
	panics(t, "The text of an element of the type citext is not read here.", func() {
		_, _ = pgsid.ParseArray1[public.Citext](elementSettings(), "{a}")
	})
	panics(t, "Values of the type public.citext are not compared here.", func() { _, _ = list.Equal(list) })
	panics(t, "Values of the type public.citext are not compared here.", func() { _, _ = list.Compare(list) })
}

func TestLeft(t *testing.T) {
	ctx := context.Background()
	conn, queries := connect(t)
	// The table's check reads the column, which nothing here evaluates.
	x := answered[CastCRow](t)(queries.CastC(ctx, CastCParams{V: some("X")})).V
	_, err := queries.PutC(ctx, PutCParams{Id: 960, V: x})
	refused(t, err, "23514")
	// The check of the row's other column is evaluated all the same.
	_, err = queries.PutC(ctx, PutCParams{Id: 1000})
	fails(t, err, \`new row for relation "items" violates check constraint "low"\`)
	if _, err := conn.Exec(ctx, "CREATE TEMP TABLE filled (a int4 DEFAULT 1 + 1)"); err != nil {
		t.Fatal(err)
	}
	trees := answered[[]TreesRow](t)(queries.Trees(ctx))
	if !strings.HasPrefix(trees[0].V.V.Text(), "{") {
		t.Errorf("%s is no tree", trees[0].V.V)
	}
	_, err = queries.PutTree(ctx, PutTreeParams{V: trees[0].V})
	expect(t, refused(t, err, "0A000"), "cannot accept a value of type pg_node_tree")
}
`

const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  const client = new Client({ connectionString: url.href })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

describe.skipIf(!serverUrl || !goAvailable)('types pgsid knows nothing of in Go', () => {
  let root: string
  let reported: readonly { code: string; severity: string; message: string }[]
  const run = (directory: string, ...args: string[]) =>
    promisify(execFile)(goBinary, args, {
      cwd: directory,
      env: {
        ...process.env,
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
        PGSID_EXTERNAL: Object.assign(new URL(serverUrl!), { pathname: `/${database}` }).href,
      },
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      ({ stdout, stderr }) => ({ output: stdout + stderr, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        output: (error.stdout ?? '') + (error.stderr ?? ''),
        failed: true,
      }),
    )
  const project = async (name: string, options: string) => {
    const directory = join(root, name)
    await mkdir(join(directory, 'queries'), { recursive: true })
    await writeGoModule(directory, 'example.com/external')
    await writeFile(join(directory, 'schema.sql'), schema)
    await writeFile(join(directory, 'queries/held.sql'), queries)
    await writeFile(
      join(directory, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
${options}      queries:
        out:
          queries: generated/queries
`,
    )
    const built = await buildProject({ baseDirectory: directory })
    return { directory, built }
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-external-'))
    await over((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await over((client) => client.query(schema), database)
    const { directory, built } = await project('whole', '      schema: { outDir: generated/db }\n')
    reported = built.state.diagnostics.map(({ diagnostic }) => diagnostic as never)
    await writeFile(join(directory, 'generated/queries/held/external_test.go'), goTest)
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('reports each type once, with the cast that makes a value of it', () => {
    const types = reported.filter(({ code }) => code === 'external-type')
    expect(types.map(({ message }) => /^Type (\S+)/u.exec(message)![1])).toEqual([
      ...reportedExternalTypes,
      'public.isbn13',
      'public.seg',
      'pg_node_tree',
    ])
    expect(new Set(types.map(({ severity }) => severity))).toEqual(new Set(['info']))
    expect(reported.filter(({ severity }) => severity === 'error')).toEqual([])
    expect(
      reported
        .filter(({ code }) => code === 'unchecked-domain')
        .map(({ message }) => /^Domain (\S+) has no constructor/u.exec(message)![1]),
    ).toEqual(['app.coded', 'app.email'])
  })

  it('reads, sends and holds the values of each type', async () => {
    const directory = join(root, 'whole')
    const result = await run(directory, 'test', '-count=1', './generated/...')
    if (result.failed) throw new Error(`Go tests failed:\n${result.output}`)
    expect(await run(directory, 'vet', './generated/...')).toEqual({ output: '', failed: false })
  }, 1_000_000)

  it('declares no reader of what holds a type nothing is known of', async () => {
    const source = await readFile(join(root, 'whole/generated/db/app/schema.go'), 'utf8')
    for (const name of ['ParseTagged', 'ParseSpan', 'ParseSpans', 'NewEmail', 'NewCoded'])
      expect([name, source.includes(`func ${name}(`)]).toEqual([name, false])
    expect(source).toContain('func NewTagged(')
  })

  it('declares the types beside the queries where there is no schema output', async () => {
    const { directory, built } = await project('alone', '')
    expect(
      built.state.diagnostics.filter(
        ({ diagnostic }) => 'severity' in diagnostic && diagnostic.severity === 'error',
      ),
    ).toEqual([])
    expect(await run(directory, 'vet', './generated/...')).toEqual({ output: '', failed: false })
    expect(
      Object.values(built.state.artifacts).find(({ path }) => path.endsWith('catalog.go'))!.content,
    ).toContain('type Citext struct')
  }, 600_000)

  it('gives way to the type the configuration maps one to', async () => {
    const { directory, built } = await project(
      'mapped',
      `      schema: { outDir: generated/db }
      mappings:
        pgType: { public.citext: string, app.code: string }
`,
    )
    expect(
      built.state.diagnostics
        .map(({ diagnostic }) => diagnostic)
        .filter(({ code }) => code === 'external-type')
        .map(({ message }) => /^Type (\S+)/u.exec(message)![1]),
    ).toEqual([
      'ext.ltree',
      'public.cube',
      'public.hstore',
      'public.isbn13',
      'public.seg',
      'pg_node_tree',
    ])
    expect(
      built.state.diagnostics.filter(
        ({ diagnostic }) => 'severity' in diagnostic && diagnostic.severity === 'error',
      ),
    ).toEqual([])
    await writeFile(
      join(directory, 'generated/queries/held/mapped_test.go'),
      `package held

import (
	"context"
	"os"
	"testing"

	pgsidpgx "example.com/external/generated/queries/pgsid/pgx"
	"github.com/jackc/pgx/v5"
	pgsid "github.com/racinette/pgsid/go"
)

func TestMapped(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_EXTERNAL"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	row, err := New(connection).PutC(ctx, PutCParams{Id: 970, V: pgsid.Null[string]{V: "Ab", Valid: true}})
	if err != nil || row.V.V != "Ab" {
		t.Fatalf("%v, %v", row, err)
	}
	codes := pgsid.MustNewArray1WithSettings(connection.Settings(), []pgsid.Null[string]{{V: "a:b", Valid: true}, {V: "c", Valid: true}})
	listed, err := New(connection).PutDs(ctx, PutDsParams{Id: 971, V: pgsid.Null[pgsid.Array1[string]]{V: codes, Valid: true}})
	if err != nil || listed.V.V.At(1).V != "a:b" || listed.V.V.At(2).V != "c" {
		t.Fatalf("%v, %v", listed, err)
	}
}
`,
    )
    const result = await run(directory, 'test', '-count=1', './generated/...')
    if (result.failed) throw new Error(`Go tests failed:\n${result.output}`)
  }, 600_000)

  it('lets the compiler refuse a text, another type and an operator', async () => {
    const directory = join(root, 'whole')
    const program = (body: string) => `package main

import (
	"example.com/external/generated/db/app"
	"example.com/external/generated/db/ext"
	"example.com/external/generated/db/public"
	"example.com/external/generated/queries/held"
	pgsid "github.com/racinette/pgsid/go"
)

var c public.Citext
var p ext.Ltree
var _ app.Route
var _ held.PutCParams

func main() {
	${body}
}

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
`
    const mistakes = [
      ['_ = held.PutCParams{V: some("Ab")}', 'cannot use some("Ab")'],
      ['_ = held.PutCParams{V: some(p)}', 'cannot use some(p)'],
      ['_ = c == c', 'struct containing'],
      ['_ = map[public.Citext]int{}', 'invalid map key type public.Citext'],
      ['_ = c.IsIdentical(p)', 'cannot use p'],
      ['_, _ = app.NewRoute(c)', 'cannot use c'],
      ['_ = app.NewEmail', 'undefined: app.NewEmail'],
      ['_ = public.Citext("Ab")', 'cannot convert "Ab"'],
      ['_ = ext.Ltree(c)', 'cannot convert c'],
      ['_ = c.Equal(c)', 'c.Equal undefined'],
    ] as const
    const programs = [
      ...mistakes.map(([body], index) => [`mistake${index}`, body] as const),
      ['right', '_ = held.PutCParams{V: some(c)}\n\t_ = c.IsIdentical(c)'] as const,
    ]
    for (const [name, body] of programs) {
      await mkdir(join(directory, 'programs', name), { recursive: true })
      await writeFile(join(directory, 'programs', name, 'main.go'), program(body))
    }
    expect(await run(directory, 'vet', './programs/right')).toEqual({ output: '', failed: false })
    for (const [index, [body, words]] of mistakes.entries()) {
      const { output, failed } = await run(directory, 'vet', `./programs/mistake${index}`)
      expect([body, failed, output.includes(words) ? words : output]).toEqual([body, true, words])
    }
  }, 600_000)
})
