import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

// The server converts each bound parameter through its type's input, first to last, before the
// statement runs: of two failing domain parameters the first parameter's error comes first,
// whichever column it is written to, and a failing domain parameter comes before any table CHECK,
// of its own row or an earlier one.
const schema = `CREATE DOMAIN da AS integer CONSTRAINT da_pos CHECK (VALUE > 0);
CREATE DOMAIN db AS integer CONSTRAINT db_pos CHECK (VALUE > 0);
CREATE TABLE pairs (
  a da,
  b db,
  c integer,
  CONSTRAINT t_b CHECK (b < 100),
  CONSTRAINT t_c CHECK (c > 0)
);
`
const queries = `-- name: InsertReversed :exec
INSERT INTO pairs (b, a) VALUES (@b, @a);

-- name: InsertChecked :exec
INSERT INTO pairs (b, c, a) VALUES (@b, @c, @a);

-- name: InsertRows :exec
INSERT INTO pairs (a, b) VALUES (@a1, @b1), (@a2, @b2);

-- name: UpdateReversed :exec
UPDATE pairs SET b = @b, a = @a;
`

// Each query as the server is sent it, with its parameters in order, and the inputs tried.
const cases: {
  query: string
  sql: string
  params: Record<string, number>
  constraint: string
}[] = [
  {
    query: 'InsertReversed',
    sql: 'INSERT INTO pairs (b, a) VALUES ($1, $2)',
    params: { b: 0, a: 0 },
    constraint: 'db_pos',
  },
  {
    query: 'InsertChecked',
    sql: 'INSERT INTO pairs (b, c, a) VALUES ($1, $2, $3)',
    params: { b: 200, c: 0, a: 0 },
    constraint: 'da_pos',
  },
  {
    query: 'InsertChecked',
    sql: 'INSERT INTO pairs (b, c, a) VALUES ($1, $2, $3)',
    params: { b: 0, c: 0, a: 0 },
    constraint: 'db_pos',
  },
  {
    query: 'InsertRows',
    sql: 'INSERT INTO pairs (a, b) VALUES ($1, $2), ($3, $4)',
    params: { a1: 1, b1: 200, a2: 0, b2: 1 },
    constraint: 'da_pos',
  },
  {
    query: 'InsertRows',
    sql: 'INSERT INTO pairs (a, b) VALUES ($1, $2), ($3, $4)',
    params: { a1: 1, b1: 0, a2: 0, b2: 1 },
    constraint: 'db_pos',
  },
  {
    query: 'UpdateReversed',
    sql: 'UPDATE pairs SET b = $1, a = $2',
    params: { b: 0, a: 0 },
    constraint: 'db_pos',
  },
]

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-parameter-order-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/pairs.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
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
  await writeGoModule(root, 'example.com/pgsid-check-parameter-order')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
  // A row for the update to change.
  await db.exec('INSERT INTO pairs VALUES (1, 1, 1)')
}, 300_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// The constraint the server names rejecting the statement.
const server = async (sql: string, params: readonly number[]): Promise<string | undefined> => {
  await db.exec('BEGIN')
  try {
    await db.query(sql, [...params])
    return undefined
  } catch (error) {
    return (error as { constraint?: string }).constraint
  } finally {
    await db.exec('ROLLBACK')
  }
}

describe('domain parameter checks', () => {
  it("follow the server's order", async () => {
    for (const { sql, params, constraint } of cases)
      expect(await server(sql, Object.values(params)), sql).toBe(constraint)
  })

  // A value of a domain has passed its checks, so no query is given one that fails them: its constructor
  // refuses it, and the checks of the table are what is left to order.
  it('refuse a value in the constructor of its domain in TypeScript', async () => {
    const constructors = (await import(join(root, 'generated/schema/public/index.ts'))) as Record<
      string,
      (value: number) => {
        ok: boolean
        value?: number
        error?: { code?: string; constraint?: string }
      }
    >
    for (const { params, constraint } of cases) {
      const refused = Object.entries(params)
        .filter(([name]) => name !== 'c')
        .map(([name, value]) => constructors[name.startsWith('a') ? 'da' : 'db']!(value))
        .filter((made) => !made.ok)
      expect(refused[0]?.error).toMatchObject({ code: '23514', constraint })
    }
  })

  it("report the table's checks in the server's order in TypeScript", async () => {
    let calls = 0
    const queryable = {
      queryText: () => {
        calls++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    const { insertChecked } = (await import(
      join(root, 'generated/runtime/pairs/InsertChecked.ts')
    )) as {
      insertChecked: (
        db: unknown,
        params: Record<string, number>,
      ) => Promise<{ ok: boolean; error?: { code?: string; constraint?: string } }>
    }
    for (const [params, constraint] of [
      [{ b: 200, c: 0, a: 1 }, 't_b'],
      [{ b: 1, c: 0, a: 1 }, 't_c'],
    ] as const) {
      expect(
        await server('INSERT INTO pairs (b, c, a) VALUES ($1, $2, $3)', Object.values(params)),
      ).toBe(constraint)
      expect((await insertChecked(queryable, params)).error).toMatchObject({
        code: '23514',
        constraint,
      })
    }
    expect(calls).toBe(0)
  })

  it('report the error the server reports first in Go', async () => {
    const call = ({ query, params }: (typeof cases)[number]) =>
      `queries.${query}(ctx, ${query}Params{${Object.entries(params)
        .map(([name, value]) => {
          const field = name[0]!.toUpperCase() + name.slice(1)
          const domain = name.startsWith('a') ? 'Da' : name.startsWith('b') ? 'Db' : null
          return `${field}: pgsid.NullFromPtr(ptr(${domain ? `public.${domain}` : 'int32'}(${value})))`
        })
        .join(', ')}})`
    const test = `package pairs

import (
	"context"
	"errors"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-check-parameter-order/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-check-parameter-order/generated/go/schema/public"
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

func ptr[T any](value T) *T { return &value }

func TestParameterOrder(t *testing.T) {
	db := &recordingDB{}
	queries := New(db)
	ctx := context.Background()
	var violation *pgsid.CheckViolation
${cases
  .map(
    (item, index) =>
      `	if err := ${call(item)}; !errors.As(err, &violation) || violation.Constraint() != ${JSON.stringify(item.constraint)} {
		t.Fatalf("case ${index}: %v", err)
	}`,
  )
  .join('\n')}
	if db.calls != 0 {
		t.Fatalf("a rejected write was sent: %d", db.calls)
	}
}
`
    await writeFile(join(root, 'generated/go/queries/pairs/order_test.go'), test)
    await promisify(execFile)(
      process.env.PGSID_GO_BINARY ?? 'go',
      ['test', '-count=1', './generated/go/queries/pairs/'],
      { cwd: root },
    ).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }, 600_000)
})
