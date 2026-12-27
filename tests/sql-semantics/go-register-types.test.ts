import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { goArrays } from '../support/go-arrays.js'

// pgx registers a type only from types it has registered already: an array after its element, a
// domain after its base type, a range after its subtype, a multirange after its range, and a
// composite after its fields' types. The generated RegisterTypes loads the schema's types in that
// order, whatever their names: here the multirange and the composite sort before the range they
// need. Every type then goes to the server and back through pgx.
const schema = `CREATE DOMAIN amount AS numeric(4,1) CONSTRAINT amount_ok CHECK (VALUE <> 5);
CREATE TYPE amount_range AS RANGE (subtype = amount);
CREATE TYPE abox AS (label text, span amount_range);
CREATE TABLE ledgers (
  id integer PRIMARY KEY,
  span amount_range,
  spans amount_multirange,
  item abox,
  items abox[]
);
CREATE TABLE ledgers_of_trees (id integer, tree pg_node_tree);
CREATE TABLE trees_after (id integer, ledger ledgers);
`
const queries = `-- name: InsertLedger :exec
INSERT INTO ledgers (id, span, spans, item, items) VALUES (@id, @span, @spans, @item, @items);

-- name: GetLedger :one
SELECT id, span, spans, item, items FROM ledgers WHERE id = @id;
`

const goTest = `package ledgers

import (
	"context"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-register-types/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-register-types/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
)

${goArrays}
func num(text string) public.Amount {
	return public.MustNewAmount(pgsid.MustParseNumeric(text))
}

func TestRegisterTypes(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"amount", "amount_range", "amount_multirange", "abox", "_abox", "_amount_range"} {
		if _, ok := conn.TypeMap().TypeForName("public." + name); !ok {
			t.Errorf("%s is not registered", name)
		}
	}
	// The rows of relations are types too, those of a column whose type pgx does not know among them.
	for _, name := range []string{"ledgers", "_ledgers", "trees_after", "ledgers_of_trees", "_ledgers_of_trees"} {
		if _, ok := conn.TypeMap().TypeForName("public." + name); !ok {
			t.Errorf("%s is not registered", name)
		}
	}
	span := public.MustNewAmountRange(pgsid.Inclusive(num("1.5")), pgsid.Exclusive(num("3.5")))
	later := public.MustNewAmountRange(pgsid.Inclusive(num("6.5")), pgsid.Unbounded[public.Amount]())
	abox := func(label string, span *public.AmountRange) public.Abox {
		return public.MustNewAbox(pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, public.AboxFields{Label: pgsid.NullFromPtr(&label), Span: pgsid.NullFromPtr(span)})
	}
	one := abox("one", &span)
	params := InsertLedgerParams{
		Id:    1,
		Span:  pgsid.NullFromPtr(&span),
		Spans: pgsid.NullFromPtr(ptr(public.NewAmountMultirange([]public.AmountRange{span, later}))),
		Item:  pgsid.NullFromPtr(&one),
		Items: array([]public.Abox{abox("two", &later), abox("three", nil)}),
	}
	if err := New(conn).InsertLedger(ctx, params); err != nil {
		t.Fatal(err)
	}
	row, err := New(conn).GetLedger(ctx, GetLedgerParams{Id: pgsid.NullFromPtr(ptr(int32(1)))})
	if err != nil {
		t.Fatal(err)
	}
	if !row.Span.V.Equal(span) || !row.Spans.V.Equal(params.Spans.V) || row.Item.V.Label().V != "one" ||
		!row.Item.V.Span().V.IsIdentical(span) || row.Items.V.String() != params.Items.V.String() {
		t.Errorf("read back %+v from %+v", row, params)
	}
	t.Log("round-tripped")
}

func ptr[T any](value T) *T { return &value }
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-register-types-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/ledgers.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-register-types')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('registers a range over a domain, its multirange and a composite holding it, and round-trips them in Go', async () => {
  const built = await buildProject({ baseDirectory: root })
  // A table has a column of a type pgsid knows nothing of.
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic.code)).toEqual([
    'external-type',
  ])
  // The order is pgx's, not the names': the composite and the multirange sort before the range.
  expect(
    await readFile(join(root, 'generated/go/queries/pgsid/pgx/register.go'), 'utf8'),
  ).toContain('func registerTypesInOrder(')
  await writeFile(join(root, 'generated/go/queries/ledgers/register_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/ledgers/'],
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
  expect(result.stdout).toContain('round-tripped')
}, 300_000)
