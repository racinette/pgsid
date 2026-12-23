import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'

const schema = `CREATE DOMAIN price AS numeric(12,2) CHECK (VALUE >= 0);
CREATE TABLE amounts (
  id integer PRIMARY KEY, exact numeric, scaled numeric(10,3), cost price, list numeric[],
  CONSTRAINT scaled_small CHECK (scaled < 1000)
);
`
const queries = `-- name: InsertAmount :exec
INSERT INTO amounts (id, exact, scaled, cost, list) VALUES (@id, @exact, @scaled, @cost, @list);
-- name: GetAmount :one
SELECT id, exact, scaled, cost, list FROM amounts WHERE id = @id;
`

// The generated Go numeric against the server through pgx: every result of its arithmetic, and
// every error, is compared with what the server computes for the same operands.
const goTest = `package amounts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"strings"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	public "example.com/pgsid-numeric/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

func elements[T any](values []T) []pgsid.Null[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = pgsid.Null[T]{V: value, Valid: true}
	}
	return out
}

func array[T any](values []T) pgsid.Null[[]pgsid.Null[T]] {
	if values == nil {
		return pgsid.Null[[]pgsid.Null[T]]{}
	}
	return pgsid.Null[[]pgsid.Null[T]]{V: elements(values), Valid: true}
}

func connect(t *testing.T, ctx context.Context) *pgx.Conn {
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	// Every connection reaches the one server session, which keeps the statements prepared before.
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	return conn
}
func numeric(t *testing.T, text string) pgsid.Numeric {
	t.Helper()
	value, err := pgsid.ParseNumeric(text)
	if err != nil {
		t.Fatal(text, err)
	}
	return value
}
func pointer[T any](value T) *T { return &value }

// What the server computes for an expression of two numerics: its text, or its error code. The
// simple protocol sends the values as their text, and a statement the server rejects leaves no
// prepared statement behind.
func server(t *testing.T, ctx context.Context, conn *pgx.Conn, sql string, args ...any) string {
	t.Helper()
	var text string
	if err := conn.QueryRow(ctx, "SELECT ("+sql+")::text", append([]any{pgx.QueryExecModeSimpleProtocol}, args...)...).Scan(&text); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) {
			return "error " + pgErr.Code
		}
		t.Fatal(sql, err)
	}
	return text
}
func local(value pgsid.Numeric, err error) string {
	var refused *pgsid.SQLError
	if errors.As(err, &refused) {
		return "error " + refused.SQLState()
	}
	if err != nil {
		return err.Error()
	}
	return value.String()
}

func TestArithmetic(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	pairs := [][2]string{
		{"1.50", "2.25"}, {"1", "3"}, {"-7.5", "2"}, {"NaN", "1"}, {"Infinity", "-Infinity"},
		{"Infinity", "2"}, {"1e10", "3.333"}, {"0.0001", "12345.6789"}, {"1", "0"}, {"0", "0"},
		{"123456789012345678901234567890.123456789", "987654321.987654321"}, {"-0.000", "5.0"},
	}
	for _, pair := range pairs {
		a, b := numeric(t, pair[0]), numeric(t, pair[1])
		for _, op := range []struct {
			sql   string
			local func() (pgsid.Numeric, error)
		}{
			{"$1::numeric + $2::numeric", func() (pgsid.Numeric, error) { return a.Add(b) }},
			{"$1::numeric - $2::numeric", func() (pgsid.Numeric, error) { return a.Sub(b) }},
			{"$1::numeric * $2::numeric", func() (pgsid.Numeric, error) { return a.Mul(b) }},
			{"$1::numeric / $2::numeric", func() (pgsid.Numeric, error) { return a.Div(b) }},
			{"$1::numeric % $2::numeric", func() (pgsid.Numeric, error) { return a.Mod(b) }},
			{"round($1::numeric, 2)", func() (pgsid.Numeric, error) { return a.Round(2) }},
			{"round($1::numeric, -1)", func() (pgsid.Numeric, error) { return a.Round(-1) }},
			{"trunc($1::numeric, 1)", func() (pgsid.Numeric, error) { return a.Trunc(1), nil }},
			{"-$1::numeric", func() (pgsid.Numeric, error) { return a.Neg(), nil }},
			{"abs($1::numeric)", func() (pgsid.Numeric, error) { return a.Abs(), nil }},
			{"sign($1::numeric)", func() (pgsid.Numeric, error) {
				sign, ok := a.Sign()
				if !ok {
					return pgsid.ParseNumeric("NaN")
				}
				return pgsid.NumericFromInt64(int64(sign)), nil
			}},
			{"trim_scale($1::numeric)", func() (pgsid.Numeric, error) { return pgsid.ParseNumeric(a.Key()) }},
			{"coalesce(scale($1::numeric), -1)", func() (pgsid.Numeric, error) {
				scale, ok := a.Scale()
				if !ok {
					scale = -1
				}
				return pgsid.NumericFromInt64(int64(scale)), nil
			}},
		} {
			args := []any{a, b}
			if !containsSecond(op.sql) {
				args = args[:1]
			}
			if got, want := local(op.local()), server(t, ctx, conn, op.sql, args...); got != want {
				t.Errorf("%s with %v: got %s, the server %s", op.sql, pair, got, want)
			}
		}
		var order int
		var equal bool
		if err := conn.QueryRow(ctx, "SELECT sign(numeric_cmp($1::numeric, $2::numeric)), $1::numeric = $2::numeric", a, b).Scan(&order, &equal); err != nil {
			t.Fatal(err)
		}
		if a.Compare(b) != order || a.Equal(b) != equal || (a.Key() == b.Key()) != equal {
			t.Errorf("order of %v: got %d %v, the server %d %v", pair, a.Compare(b), a.Equal(b), order, equal)
		}
	}
}
func containsSecond(sql string) bool {
	for i := 0; i+1 < len(sql); i++ {
		if sql[i] == '$' && sql[i+1] == '2' {
			return true
		}
	}
	return false
}

func TestInput(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	for _, text := range []string{"1.500", " 42 ", "-0", "1e3", ".5", "NaN", "inf", "-Infinity", "abc", "1.2.3", "", "1e1000000"} {
		var echoed string
		want := ""
		if err := conn.QueryRow(ctx, "SELECT $1::text::numeric::text", pgx.QueryExecModeSimpleProtocol, text).Scan(&echoed); err != nil {
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) {
				t.Fatal(err)
			}
			want = "error " + pgErr.Code
		} else {
			want = echoed
		}
		if got := local(pgsid.ParseNumeric(text)); got != want {
			t.Errorf("input %q: got %s, the server %s", text, got, want)
		}
	}
	if (pgsid.Numeric{}).String() != "0" {
		t.Error("the zero value is not 0")
	}
}

func TestQueries(t *testing.T) {
	ctx := context.Background()
	conn := connect(t, ctx)
	queries := New(conn)
	if _, err := conn.Exec(ctx, "DELETE FROM amounts"); err != nil {
		t.Fatal(err)
	}
	for index, text := range []string{"1.500", "NaN", "Infinity", "-Infinity", "123456789012345678901234567890.000000000000001", "0"} {
		value := numeric(t, text)
		id := int32(index + 1)
		params := InsertAmountParams{Id: id, Exact: pgsid.NullFromPtr(&value), Scaled: pgsid.NullFromPtr(pointer(numeric(t, "1.2"))), Cost: pgsid.NullFromPtr(pointer(numeric(t, "3"))), List: array([]pgsid.Numeric{value, numeric(t, "2.50")})}
		if err := queries.InsertAmount(ctx, params); err != nil {
			t.Fatal(text, err)
		}
		row, err := queries.GetAmount(ctx, GetAmountParams{Id: pgsid.NullFromPtr(&id)})
		if err != nil {
			t.Fatal(err)
		}
		if row.Exact.V.String() != server(t, ctx, conn, "SELECT exact FROM amounts WHERE id = $1", id) || row.Scaled.V.String() != "1.200" || row.Cost.V.String() != "3.00" || len(row.List.V) != 2 || row.List.V[1].V.String() != "2.50" {
			t.Errorf("%s read back as %v %v %v %v", text, row.Exact, row.Scaled, row.Cost, row.List)
		}
		var echoed string
		if err := conn.QueryRow(ctx, "SELECT $1::numeric::text", pgx.QueryExecModeSimpleProtocol, value).Scan(&echoed); err != nil || echoed != row.Exact.V.String() {
			t.Errorf("%s over the simple protocol: %s, %v", text, echoed, err)
		}
	}
	var null *pgsid.Numeric
	if err := conn.QueryRow(ctx, "SELECT NULL::numeric").Scan(&null); err != nil || null != nil {
		t.Fatalf("NULL read as %v, %v", null, err)
	}
	var plain pgsid.Numeric
	if err := conn.QueryRow(ctx, "SELECT NULL::numeric").Scan(&plain); err == nil {
		t.Fatal("NULL scanned into a numeric")
	}
	// The table's CHECKs see the values as the server would, after the column's and the domain's
	// scales are applied; the server's own outcome comes from the same insert sent as text.
	for _, c := range [][2]string{{"999.9994", "1"}, {"999.9995", "1"}, {"1", "-0.004"}, {"1", "-0.005"}, {"NaN", "1"}} {
		evaluations, err := public.EvaluatePublicAmountsChecks(public.PublicAmountsCheckInput{
			Id: pgsid.KnownCheckValue(int32(100)), Exact: pgsid.NullCheckValue[pgsid.Numeric](), Scaled: pgsid.KnownCheckValue(numeric(t, c[0])),
			Cost: pgsid.KnownCheckValue(numeric(t, c[1])), List: pgsid.NullCheckValue[[]pgsid.Null[pgsid.Numeric]](),
		})
		if err != nil {
			t.Fatal(err)
		}
		// The column's domain checks its own constraint, as the server does reading the value.
		domain, err := public.EvaluatePublicPriceDomainChecks(public.PublicPriceCheckInput{Value: pgsid.KnownCheckValue(numeric(t, c[1]))})
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, evaluation := range append(domain, evaluations...) {
			value, failure := evaluation.Result()
			var sqlError *pgsid.SQLError
			switch {
			case failure != nil && !errors.As(failure, &sqlError):
				got = "undecided " + evaluation.Constraint()
			case failure != nil:
				got = "error " + sqlError.SQLState()
			case value.Valid && !value.V:
				got = "error 23514"
			}
		}
		want := ""
		if _, err := conn.Exec(ctx, "INSERT INTO amounts (id, scaled, cost) VALUES (100, $1, $2)", pgx.QueryExecModeSimpleProtocol, c[0], c[1]); err != nil {
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) {
				t.Fatal(err)
			}
			want = "error " + pgErr.Code
		}
		if got != want {
			t.Errorf("scaled %s cost %s: %q, the server %q", c[0], c[1], got, want)
		}
		if _, err := conn.Exec(ctx, "DELETE FROM amounts WHERE id = 100", pgx.QueryExecModeSimpleProtocol); err != nil {
			t.Fatal(err)
		}
	}
}

// Sent and read back, each value is as it was; its binary form is the one the server sends. A
// connection the generated package prepared uses that form. One it did not, as a pool's, sends text
// and reads through pgx's own numeric, which drops the scale of a zero.
func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	texts := []string{"0", "0.00", "1.50", "-10000.5", "NaN", "Infinity", "-Infinity", "1e131071", "0." + strings.Repeat("0", 16382) + "1"}
	for _, name := range []string{"plain", "prepared"} {
		conn := connect(t, ctx)
		if name == "prepared" {
			New(conn)
		}
		for _, text := range texts {
			if name == "plain" && text == "0.00" {
				continue
			}
			value := numeric(t, text)
			var back pgsid.Numeric
			var sent []byte
			if err := conn.QueryRow(ctx, "SELECT $1::numeric, numeric_send($1::numeric)", value).Scan(&back, &sent); err != nil {
				t.Fatal(name, err)
			}
			if !back.IsIdentical(value) || back.String() != value.String() {
				t.Errorf("%s: %.40s came back as %.40s", name, value, back)
			}
			if name != "prepared" {
				continue
			}
			local, err := conn.TypeMap().Encode(pgtype.NumericOID, pgtype.BinaryFormatCode, value, nil)
			if err != nil || !bytes.Equal(local, sent) {
				t.Errorf("%.40s is sent as %x, by the server as %x, %v", value, local, sent, err)
			}
		}
		var list []*pgsid.Numeric
		value := numeric(t, "1.50")
		if err := conn.QueryRow(ctx, "SELECT $1::numeric[]", []*pgsid.Numeric{&value, nil}).Scan(&list); err != nil {
			t.Fatal(name, err)
		}
		if len(list) != 2 || list[0].String() != "1.50" || list[1] != nil {
			t.Errorf("%s: the array came back as %v", name, list)
		}
		for _, double := range []float64{0.1 + 0.2, 123456789012345678, 5e-324, math.MaxFloat64, math.NaN(), math.Inf(-1)} {
			var want pgsid.Numeric
			if err := conn.QueryRow(ctx, "SELECT $1::float8::numeric", double).Scan(&want); err != nil {
				t.Fatal(err)
			}
			if got := pgsid.NumericFromFloat8(double); !got.IsIdentical(want) {
				t.Errorf("%v made %s, on the server %s", double, got, want)
			}
		}
	}
}

func TestJSON(t *testing.T) {
	value := numeric(t, "1.500")
	data, err := json.Marshal(value)
	if err != nil || string(data) != "\\"1.500\\"" {
		t.Fatalf("marshalled as %s, %v", data, err)
	}
	var read pgsid.Numeric
	if err := json.Unmarshal([]byte("2.250"), &read); err != nil || read.String() != "2.250" {
		t.Fatalf("a number read as %v, %v", read, err)
	}
	if err := json.Unmarshal([]byte("\\"NaN\\""), &read); err != nil || !read.IsNaN() {
		t.Fatalf("a string read as %v, %v", read, err)
	}
	if err := json.Unmarshal([]byte("\\"abc\\""), &read); err == nil {
		t.Fatal("malformed text read")
	}
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-numeric-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/amounts.sql'), queries)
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
  const fixture = new URL('../fixtures/codegen/project/', import.meta.url)
  await writeGoModule(root, 'example.com/pgsid-numeric')
  await copyFile(new URL('go.sum', fixture), join(root, 'go.sum'))
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(!goAvailable)(
  'computes, sends and reads Go numerics as PostgreSQL does',
  async () => {
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    await writeFile(join(root, 'generated/go/queries/amounts/numeric_test.go'), goTest)
    const result = await promisify(execFile)(
      goBinary,
      ['test', '-count=1', '-mod=readonly', './generated/...'],
      {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
          PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
        },
        timeout: 240_000,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go tests failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')

    // The operator that would compare two values' memory does not compile.
    await mkdir(join(root, 'compared'))
    await writeFile(
      join(root, 'compared/main.go'),
      'package main\n\nimport pgsid "github.com/racinette/pgsid/go"\n\nfunc main() { println(pgsid.Numeric{} == pgsid.Numeric{}) }\n',
    )
    await expect(
      promisify(execFile)(goBinary, ['vet', '-mod=readonly', './compared'], {
        cwd: root,
        env: {
          ...process.env,
          GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
          GOTOOLCHAIN: 'local',
        },
      }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('cannot be compared') })
  },
  300_000,
)
