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

// A domain over a composite whose fields hold values a Go type allows that no server input reads:
// a polygon without points, which the server refuses reading it, and a range whose bound is no
// bytes, which pgx refuses to send.
const schema = `CREATE TYPE keyspan AS RANGE (subtype = bytea);
CREATE TYPE address AS (street text, number integer, area polygon, keys keyspan);
CREATE DOMAIN numbered AS address CHECK ((VALUE).number > 0);
CREATE TABLE people (id integer PRIMARY KEY, mail numbered);
`
const queries = `-- name: InsertPerson :exec
INSERT INTO people (id, mail) VALUES (@id, @mail);
-- name: InsertPositional :exec
INSERT INTO people (id, mail) VALUES ($1, $2);
`

// Each value through the generated query, which may send nothing, and through pgx alone, which
// shows what the server and pgx do with it: the domain's input reads the base type before the
// domain's check, so the malformed value is refused even where the check would fail. The generated
// query gives the server's error for a value the server refuses, and names the parameter for one
// pgx refuses to send.
const goTest = `package people

import (
	"context"
	"errors"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-domain-parameters/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-domain-parameters/generated/go/schema/public"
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

func numbered(number int32, area *pgsid.Polygon, keys *public.Keyspan) public.Numbered {
	settings := pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}
	return public.Numbered(public.MustNewAddress(settings, pgsid.Null[string]{}, pgsid.NullFromPtr(&number), pgsid.NullFromPtr(area), pgsid.NullFromPtr(keys)))
}

func TestDomainParameters(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	// Every connection reaches the one server session, which keeps the statements prepared before.
	if _, err := conn.Exec(ctx, "DEALLOCATE ALL"); err != nil {
		t.Fatal(err)
	}
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	unbounded := public.MustNewKeyspan(pgsid.Inclusive[[]byte](nil), pgsid.Unbounded[[]byte]())
	polygon := "22P03 invalid number of points in external \\"polygon\\" value"
	for _, c := range []struct {
		name   string
		number int32
		area   *pgsid.Polygon
		keys   *public.Keyspan
		server string
	}{
		{"empty polygon, failing check", 0, &pgsid.Polygon{}, nil, polygon},
		{"empty polygon", 1, &pgsid.Polygon{}, nil, polygon},
		{"bound of nothing, failing check", 0, nil, &unbounded, "unsent"},
		{"bound of nothing", 1, nil, &unbounded, "unsent"},
	} {
		number := c.number
		value := numbered(number, c.area, c.keys)
		_, err := conn.Exec(ctx, "INSERT INTO people (id, mail) VALUES ($1, $2)", int32(1), value)
		var pgErr *pgconn.PgError
		got := "stored"
		if errors.As(err, &pgErr) {
			got = pgErr.Code + " " + pgErr.Message
		} else if err != nil {
			got = "unsent"
		}
		if got != c.server {
			t.Errorf("%s: the server and pgx give %s (%v), not %s", c.name, got, err, c.server)
		}
		for parameter, send := range map[string]func(*Queries) error{
			"mail": func(q *Queries) error { return q.InsertPerson(ctx, InsertPersonParams{Id: 1, Mail: pgsid.NullFromPtr(&value)}) },
			"$2": func(q *Queries) error { return q.InsertPositional(ctx, InsertPositionalParams{Param1: 1, Param2: pgsid.NullFromPtr(&value)}) },
		} {
			db := &counting{DBTX: conn}
			err := send(New(db))
			var conversion *pgsid.ConversionError
			var refused *pgsid.ParameterError
			var server *pgsid.SQLError
			if c.server == "unsent" {
				if !errors.As(err, &conversion) || !errors.As(err, &refused) || refused.Parameter != parameter || err.Error() != "Parameter "+parameter+" holds a malformed value" || db.sent != 0 {
					t.Errorf("%s as %s: %T %v, sent %d", c.name, parameter, err, err, db.sent)
				}
			} else if !errors.As(err, &server) || server.SQLState()+" "+server.Message() != c.server || db.sent != 0 {
				t.Errorf("%s as %s: %T %v, sent %d", c.name, parameter, err, err, db.sent)
			}
			var input *pgsid.CheckInputError
			if errors.As(err, &input) {
				t.Errorf("%s as %s: names the check's input %s", c.name, parameter, input.Input)
			}
		}
	}
	// A value the base type reads meets the domain's check, as before.
	number := int32(0)
	db := &counting{DBTX: conn}
	err = New(db).InsertPerson(ctx, InsertPersonParams{Id: 1, Mail: pgsid.Null[public.Numbered]{V: numbered(number, nil, nil), Valid: true}})
	var violation *pgsid.CheckViolation
	if !errors.As(err, &violation) || violation.Constraint() != "numbered_check" || db.sent != 0 {
		t.Errorf("failing check: %T %v, sent %d", err, err, db.sent)
	}
	number = 1
	if err := New(db).InsertPerson(ctx, InsertPersonParams{Id: 1, Mail: pgsid.Null[public.Numbered]{V: numbered(number, nil, nil), Valid: true}}); err != nil || db.sent != 1 {
		t.Errorf("passing check: %v, sent %d", err, db.sent)
	}
}
`

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-domain-parameters-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/people.sql'), queries)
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
  await writeGoModule(root, 'example.com/pgsid-domain-parameters')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('fails a domain parameter its base type cannot read or pgx cannot send, before its checks', async () => {
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'generated/go/queries/people/domain_parameters_test.go'), goTest)
  const result = await promisify(execFile)(
    goBinary,
    ['test', '-count=1', '-mod=readonly', './generated/go/queries/people/'],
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
