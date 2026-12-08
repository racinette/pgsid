import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'

// A Go query writing a column of a type whose CHECK input reads the value pgx sends as the server
// reads it checks the row before sending: a time, a time with time zone, a point, a line segment,
// a box, each also under a type modifier or a domain. Each value goes through the generated query
// and through pgx alone; the generated query gives the server's answer, sending the statement only
// where the server stores the row.
const schema = `CREATE DOMAIN spot AS point CONSTRAINT spot_not_left CHECK (point_send(VALUE) <> '\\xbff00000000000000000000000000000');
CREATE TABLE shapes (
  tm time CONSTRAINT tm_late CHECK (tm > '01:00'),
  tr time(0) CONSTRAINT tr_late CHECK (tr >= '01:00'),
  tz timetz CONSTRAINT tz_late CHECK (tz > '01:00+00'),
  p point CONSTRAINT p_not_left CHECK (point_send(p) <> '\\xbff00000000000000000000000000000'),
  ls lseg CONSTRAINT ls_not_this CHECK (lseg_send(ls) <> '\\xbff0000000000000000000000000000040000000000000004000000000000000'),
  b box CONSTRAINT b_not_this CHECK (box_send(b) <> '\\x40000000000000004000000000000000bff0000000000000bff0000000000000'),
  sp spot
);
`
const queries = `-- name: InsertTm :exec
INSERT INTO shapes (tm) VALUES (@tm);

-- name: InsertTr :exec
INSERT INTO shapes (tr) VALUES (@tr);

-- name: InsertTz :exec
INSERT INTO shapes (tz) VALUES (@tz);

-- name: InsertP :exec
INSERT INTO shapes (p) VALUES (@p);

-- name: InsertLs :exec
INSERT INTO shapes (ls) VALUES (@ls);

-- name: InsertB :exec
INSERT INTO shapes (b) VALUES (@b);

-- name: InsertSp :exec
INSERT INTO shapes (sp) VALUES (@sp);
`

const goTest = `package shapes

import (
	"context"
	"errors"
	"os"
	"testing"

	pgsid "example.com/pgsid-query-column-inputs/generated/go/pgsid"
	pgsidpgx "example.com/pgsid-query-column-inputs/generated/go/queries/pgsid/pgx"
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
	var evaluation *pgsid.CheckEvaluationFailure
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]"
	case errors.As(err, &evaluation):
		return evaluation.SQLState() + " " + evaluation.Error() + " [" + evaluation.Constraint() + "]"
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]"
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " []"
	}
	return "unsent " + err.Error()
}

func clock(microseconds int64) *pgsid.Time {
	value, err := pgsid.TimeOf(microseconds)
	if err != nil {
		panic(err)
	}
	return &value
}

func zoned(microseconds int64, offset int32) *pgsid.Timetz {
	value, err := pgsid.TimetzOf(microseconds, offset)
	if err != nil {
		panic(err)
	}
	return &value
}

func TestColumnInputs(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	const hour = int64(3600000000)
	point := func(x, y float64) pgsid.Point { return pgsid.Point{X: x, Y: y} }
	pointer := func(value pgsid.Point) *pgsid.Point { return &value }
	for _, c := range []struct {
		name      string
		sql       string
		arg       any
		generated func(q *Queries) error
	}{
		{"an early time", "INSERT INTO shapes (tm) VALUES ($1)", clock(hour / 2),
			func(q *Queries) error { return q.InsertTm(ctx, InsertTmParams{Tm: clock(hour / 2)}) }},
		{"a late time", "INSERT INTO shapes (tm) VALUES ($1)", clock(2 * hour),
			func(q *Queries) error { return q.InsertTm(ctx, InsertTmParams{Tm: clock(2 * hour)}) }},
		{"a time its modifier rounds up", "INSERT INTO shapes (tr) VALUES ($1)", clock(hour - 400000),
			func(q *Queries) error { return q.InsertTr(ctx, InsertTrParams{Tr: clock(hour - 400000)}) }},
		{"a time its modifier rounds down", "INSERT INTO shapes (tr) VALUES ($1)", clock(hour - 600000),
			func(q *Queries) error { return q.InsertTr(ctx, InsertTrParams{Tr: clock(hour - 600000)}) }},
		{"an early zoned time", "INSERT INTO shapes (tz) VALUES ($1)", zoned(3*hour, 3*3600),
			func(q *Queries) error { return q.InsertTz(ctx, InsertTzParams{Tz: zoned(3*hour, 3*3600)}) }},
		{"a late zoned time", "INSERT INTO shapes (tz) VALUES ($1)", zoned(3*hour, -3600),
			func(q *Queries) error { return q.InsertTz(ctx, InsertTzParams{Tz: zoned(3*hour, -3600)}) }},
		{"a point left", "INSERT INTO shapes (p) VALUES ($1)", pointer(point(-1, 0)),
			func(q *Queries) error { return q.InsertP(ctx, InsertPParams{P: pointer(point(-1, 0))}) }},
		{"a point right", "INSERT INTO shapes (p) VALUES ($1)", pointer(point(1, 0)),
			func(q *Queries) error { return q.InsertP(ctx, InsertPParams{P: pointer(point(1, 0))}) }},
		{"the refused segment", "INSERT INTO shapes (ls) VALUES ($1)", pgsid.Lseg{Start: point(-1, 0), End: point(2, 2)},
			func(q *Queries) error { return q.InsertLs(ctx, InsertLsParams{Ls: &pgsid.Lseg{Start: point(-1, 0), End: point(2, 2)}}) }},
		{"its reverse", "INSERT INTO shapes (ls) VALUES ($1)", pgsid.Lseg{Start: point(2, 2), End: point(-1, 0)},
			func(q *Queries) error { return q.InsertLs(ctx, InsertLsParams{Ls: &pgsid.Lseg{Start: point(2, 2), End: point(-1, 0)}}) }},
		{"the refused box", "INSERT INTO shapes (b) VALUES ($1)", pgsid.Box{High: point(2, 2), Low: point(-1, -1)},
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: &pgsid.Box{High: point(2, 2), Low: point(-1, -1)}}) }},
		{"the refused box given its corners swapped", "INSERT INTO shapes (b) VALUES ($1)", pgsid.Box{High: point(-1, -1), Low: point(2, 2)},
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: &pgsid.Box{High: point(-1, -1), Low: point(2, 2)}}) }},
		{"the refused box given other corners", "INSERT INTO shapes (b) VALUES ($1)", pgsid.Box{High: point(-1, 2), Low: point(2, -1)},
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: &pgsid.Box{High: point(-1, 2), Low: point(2, -1)}}) }},
		{"another box", "INSERT INTO shapes (b) VALUES ($1)", pgsid.Box{High: point(3, 2), Low: point(-1, -1)},
			func(q *Queries) error { return q.InsertB(ctx, InsertBParams{B: &pgsid.Box{High: point(3, 2), Low: point(-1, -1)}}) }},
		{"a domain point left", "INSERT INTO shapes (sp) VALUES ($1)", pointer(point(-1, 0)),
			func(q *Queries) error { return q.InsertSp(ctx, InsertSpParams{Sp: pointer(point(-1, 0))}) }},
		{"a domain point right", "INSERT INTO shapes (sp) VALUES ($1)", pointer(point(1, 0)),
			func(q *Queries) error { return q.InsertSp(ctx, InsertSpParams{Sp: pointer(point(1, 0))}) }},
	} {
		_, err := conn.Exec(ctx, c.sql, c.arg)
		server := describe(err)
		db := &counting{DBTX: conn}
		got := describe(c.generated(New(db)))
		if got != server {
			t.Errorf("%s: the generated query gives %q, the server %q", c.name, got, server)
		}
		if (got == "stored") != (db.sent == 1) || db.sent > 1 {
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-query-column-inputs-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/shapes.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      driver: pgx
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-query-column-inputs')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('checks a Go query writing time, timetz, point, lseg and box columns before sending', async () => {
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'generated/go/queries/shapes/column_inputs_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-v', '-mod=readonly', './generated/go/queries/shapes/'],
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
