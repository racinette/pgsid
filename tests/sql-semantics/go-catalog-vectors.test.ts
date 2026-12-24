import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'

// oidvector and int2vector have no pgx codec. Go holds them as pgsid.OIDVector and
// pgsid.Int2vector, which pgx sends and reads as their text by the runtime package's codec.
const schema = `CREATE TABLE vectors (
  id integer PRIMARY KEY,
  oids oidvector CONSTRAINT few_oids CHECK (array_length(oids, 1) < 3),
  shorts int2vector CONSTRAINT positive_first CHECK (shorts[0] > 0),
  required int2vector NOT NULL CONSTRAINT short_required CHECK (array_length(required, 1) < 4)
);
`
const queries = `-- name: InsertVectors :exec
INSERT INTO vectors (id, oids, shorts, required) VALUES (@id, @oids, @shorts, @required);
-- name: GetVectors :one
SELECT oids, shorts, required FROM vectors WHERE id = @id;
`
// Each row as text for the server, NULL as null, and as Go values for the generated validator.
const rows: { oids: string | null; shorts: string | null; required: string }[] = [
  { oids: '1 2', shorts: '3', required: '1' },
  { oids: '1 2 3', shorts: '3', required: '1' },
  { oids: '7', shorts: '0', required: '1 2' },
  { oids: null, shorts: null, required: '' },
  { oids: '', shorts: '', required: '1 2 3 4' },
  { oids: '4294967295', shorts: '-1 5', required: '32767 -32768' },
]
const goVector = (kind: 'OIDVector' | 'Int2vector', text: string): string =>
  kind === 'Int2vector'
    ? `pgsid.MustParseInt2vector(${JSON.stringify(text)})`
    : `pgsid.MustParseOIDVector(pgsid.Settings{}, ${JSON.stringify(text)})`
const goNullable = (kind: 'OIDVector' | 'Int2vector', text: string | null): string =>
  text === null
    ? `pgsid.Null[pgsid.${kind}]{}`
    : `pgsid.Null[pgsid.${kind}]{V: ${goVector(kind, text)}, Valid: true}`

const goTest = `package vectors

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	public "example.com/vectors/generated/schema/public"
	"github.com/jackc/pgx/v5"
)

func ptr[T any](value T) *T { return &value }

// The constraint a row fails, "ok", or why its checks are undecided.
func verdict(failure pgsid.CheckValidationFailure) string {
	if failure == nil {
		return "ok"
	}
	var violation *pgsid.CheckViolation
	if errors.As(failure, &violation) {
		return violation.Constraint()
	}
	return failure.Error()
}

func TestVectors(t *testing.T) {
	rows := []public.Vectors{
${rows
  .map(
    (row, index) =>
      `		{Id: ${index + 1}, Oids: ${goNullable('OIDVector', row.oids)}, Shorts: ${goNullable('Int2vector', row.shorts)}, Required: ${goVector('Int2vector', row.required)}},`,
  )
  .join('\n')}
	}
	verdicts := []string{}
	for _, row := range rows {
		verdicts = append(verdicts, verdict(public.ValidatePublicVectorsRow(row)))
	}
	document, err := json.Marshal(verdicts)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_VECTOR_VERDICTS"), document, 0o600); err != nil {
		t.Fatal(err)
	}

	// The rows the checks pass round-trip through pgx: written as text, read back as text.
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	queries := New(conn)
	for index, row := range rows {
		if verdicts[index] != "ok" {
			continue
		}
		params := InsertVectorsParams{Id: row.Id, Oids: row.Oids, Shorts: row.Shorts, Required: row.Required}
		if err := queries.InsertVectors(ctx, params); err != nil {
			t.Fatalf("row %d: %v", index, err)
		}
		read, err := queries.GetVectors(ctx, GetVectorsParams{Id: pgsid.NullFromPtr(&row.Id)})
		if err != nil {
			t.Fatalf("row %d: %v", index, err)
		}
		if read.Oids.Valid != row.Oids.Valid || !read.Oids.V.Equal(row.Oids.V) || read.Shorts.Valid != row.Shorts.Valid || !read.Shorts.V.Equal(row.Shorts.V) || !read.Required.Equal(row.Required) {
			t.Errorf("row %d read back %+v, wrote %+v", index, read, row)
		}
	}
	// A row the checks reject is not sent: the query returns the violation.
	failing := InsertVectorsParams{Id: 100, Oids: pgsid.NullFromPtr(ptr(pgsid.MustParseOIDVector(pgsid.Settings{}, "1 2 3"))), Required: pgsid.Int2vector{}}
	var violation *pgsid.CheckViolation
	if err := queries.InsertVectors(ctx, failing); !errors.As(err, &violation) || violation.Constraint() != "few_oids" {
		t.Fatalf("failing row gave %v", err)
	}
	t.Log("round-tripped")
}
`

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-go-vectors-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/vectors.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    go:
      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
`,
  )
  await writeGoModule(root, 'example.com/vectors')
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

it('validates oidvector and int2vector rows as the server does, and round-trips them through pgx', async () => {
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  const checks = await readFile(join(root, 'generated/schema/public/checks.go'), 'utf8')
  expect(checks).not.toMatch(/CheckValue\[checkruntime\./u)
  expect(/^type PublicVectorsCheckInput struct \{\n([^}]*)\}/mu.exec(checks)![1]).toContain(
    'Oids     pgsid.CheckValue[pgsid.OIDVector]',
  )

  // What the server says of each row.
  const server_: string[] = []
  for (const [index, row] of rows.entries())
    server_.push(
      await db
        .query(
          'INSERT INTO vectors (id, oids, shorts, required) VALUES ($1, $2::oidvector, $3::int2vector, $4::int2vector)',
          [1000 + index, row.oids, row.shorts, row.required],
        )
        .then(
          () => 'ok',
          (error: Error & { code?: string; constraint?: string }) => {
            expect(error.code).toBe('23514')
            return error.constraint!
          },
        ),
    )
  expect(server_).toEqual([
    'ok',
    'few_oids',
    'positive_first',
    'ok',
    'short_required',
    'positive_first',
  ])

  await writeFile(join(root, 'generated/queries/vectors/vectors_test.go'), goTest)
  const env = {
    ...process.env,
    GOTOOLCHAIN: 'local',
    GOFLAGS: '-mod=mod',
    GOPROXY: 'off',
    PGSID_VECTOR_VERDICTS: join(root, 'verdicts.json'),
    PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
  }
  const go = process.env['PGSID_GO_BINARY'] ?? 'go'
  await promisify(execFile)(go, ['vet', './...'], { cwd: root, env, timeout: 240_000 }).catch(
    (error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    },
  )
  const result = await promisify(execFile)(
    go,
    ['test', '-count=1', '-v', './generated/queries/vectors/'],
    { cwd: root, env, timeout: 240_000 },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
  expect(result.stdout).toContain('round-tripped')
  expect(JSON.parse(await readFile(env.PGSID_VECTOR_VERDICTS, 'utf8'))).toEqual(server_)
}, 300_000)
