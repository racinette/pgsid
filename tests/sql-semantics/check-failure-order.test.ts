import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { goElements } from '../support/go-arrays.js'

// The order a row's failures come in. The server reads every value of a row, a domain's value
// through the domain's input, which refuses NULL where the domain is NOT NULL and then checks the
// value, before the row meets its relation: then each column's NOT NULL constraint, in column
// order, then every check is planned before any check's verdict. A failure the targets cannot
// decide ahead of one they can leaves the row undecided, and a query is sent.
const schema = `CREATE DOMAIN dpos AS integer CONSTRAINT dpos_positive CHECK (VALUE > 0);
CREATE DOMAIN dnn AS integer NOT NULL CONSTRAINT dnn_small CHECK (VALUE < 100);
CREATE FUNCTION boom(x integer) RETURNS integer IMMUTABLE LANGUAGE plpgsql AS $$ BEGIN RETURN 1 / x; END $$;
CREATE TABLE r1 (t text, d dpos, CONSTRAINT t_short CHECK (length(t) < 3));
CREATE TABLE r2 (d dpos, t text, CONSTRAINT t_short2 CHECK (length(t) < 3));
CREATE TABLE r3 (n integer, s text, CONSTRAINT a_pos CHECK (n > 0), CONSTRAINT b_short CHECK (length(s) < 3));
CREATE TABLE pl (n integer, CONSTRAINT a_pos CHECK (n > 0), CONSTRAINT z_boom CHECK (n > boom(0)));
CREATE TABLE nn (id integer GENERATED ALWAYS AS IDENTITY, a integer NOT NULL, b integer NOT NULL DEFAULT 5,
  k integer, CONSTRAINT k_pos CHECK (k > 0));
CREATE TABLE dn (x dnn, k integer, CONSTRAINT k_pos CHECK (k > 0));
CREATE TABLE pn (k integer, v integer, CONSTRAINT v_pos CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE pn1 PARTITION OF pn (v NOT NULL) FOR VALUES IN (1);
CREATE TABLE pn2 PARTITION OF pn FOR VALUES IN (2);
CREATE DOMAIN dshort AS text CONSTRAINT dshort_short CHECK (length(VALUE) < 3);
CREATE TABLE tg (tags dshort[] CONSTRAINT tg_some CHECK (cardinality(tags) > 0));
`
const queries = `-- name: InsertR1 :exec
INSERT INTO r1 (t, d) VALUES (@t, @d);

-- name: InsertPl :exec
INSERT INTO pl (n) VALUES (@n);

-- name: InsertNn :exec
INSERT INTO nn (a, k) VALUES (@a, @k);

-- name: InsertNnNull :exec
INSERT INTO nn (a, k) VALUES (NULL, @k);

-- name: UpdateNn :exec
UPDATE nn SET k = @k WHERE a = @key;

-- name: InsertDn :exec
INSERT INTO dn (x, k) VALUES (@x, @k);

-- name: InsertPn :exec
INSERT INTO pn (k, v) VALUES (@k, @v);

-- name: InsertNnReturning :one
INSERT INTO nn (a, k) VALUES (@a, @k) RETURNING a, k;

-- name: UpdateNnReturning :many
UPDATE nn SET k = @k WHERE a = @key RETURNING a, k;

-- name: UpdateNnRows :execrows
UPDATE nn SET k = @k WHERE a = @key;

-- name: InsertR1Returning :many
INSERT INTO r1 (t, d) VALUES (@t, @d) RETURNING t;

-- name: InsertPlReturning :one
INSERT INTO pl (n) VALUES (@n) RETURNING n;
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-failure-order-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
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
      schema: { outDir: generated/schema, zod: true }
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
    rust:
      schema: { outDir: rust/src/db }
      queries:
        out:
          queries: rust/src/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-failure-order')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-failure-order')
  const built = await buildProject({ baseDirectory: root, settings: { clientEncoding: 'UTF8' } })
  expect(built.state.diagnostics).toEqual([])
  db = new PGlite()
  await db.exec(schema)
}, 600_000)
afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

// What the server answers a write: 'accepted', or its error's message.
const server = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { message: string }) => error.message,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

// The parameter the server names in the context of an error it raises reading one.
const serverParameter = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { where?: string }) => /parameter (\$\d+)/u.exec(error.where ?? '')?.[1] ?? 'none',
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const nulByte = 'invalid byte sequence for encoding "UTF8": 0x00'
const nullA = 'null value in column "a" of relation "nn" violates not-null constraint'
const nullV = 'null value in column "v" of relation "pn1" violates not-null constraint'
const nullDomain = 'domain dnn does not allow null values'
const elementViolation = 'value for domain dshort violates check constraint "dshort_short"'

it('the server reads every value, then refuses NULL, then plans every check, then checks', async () => {
  // A value is read in its column's place, a domain's checked as it is read.
  expect(await server('INSERT INTO r1 VALUES ($1, $2)', ['a\0b', -1])).toBe(nulByte)
  // The parameter whose reading fails: t, the queries' first.
  expect(await serverParameter('INSERT INTO r1 VALUES ($1, $2)', ['a\0b', -1])).toBe('$1')
  expect(await server('INSERT INTO r2 VALUES ($1, $2)', [-1, 'a\0b'])).toBe(
    'value for domain dpos violates check constraint "dpos_positive"',
  )
  // A table's check fails only once every value is read.
  expect(await server('INSERT INTO r3 VALUES ($1, $2)', [0, 'é'])).toBe(
    'new row for relation "r3" violates check constraint "a_pos"',
  )
  expect(await server('INSERT INTO r3 VALUES ($1, $2)', [0, 'a\0b'])).toBe(nulByte)
  // Planning z_boom computes boom(0) before the verdict of a_pos.
  expect(await server('INSERT INTO pl VALUES ($1)', [0])).toBe('division by zero')
  // NOT NULL constraints, in column order, before any check.
  expect(await server('INSERT INTO nn (a, k) VALUES ($1, $2)', [null, 0])).toBe(nullA)
  expect(await server('INSERT INTO nn (a, b, k) VALUES ($1, $2, $3)', [null, null, 0])).toBe(nullA)
  expect(await server('INSERT INTO nn (k) VALUES ($1)', [0])).toBe(nullA)
  expect(await server('INSERT INTO nn (a, k) VALUES ($1, $2)', [1, 0])).toBe(
    'new row for relation "nn" violates check constraint "k_pos"',
  )
  // A domain's NOT NULL refuses the value as the server reads it.
  expect(await server('INSERT INTO dn VALUES ($1, $2)', [null, 0])).toBe(nullDomain)
  expect(await server('INSERT INTO dn VALUES ($1, $2)', [200, 0])).toBe(
    'value for domain dnn violates check constraint "dnn_small"',
  )
  // A domain's check on an element is met reading the value, before the table's checks.
  expect(await server('INSERT INTO tg VALUES ($1)', ['{long}'])).toBe(elementViolation)
  // The partition a row lands in holds its own NOT NULL constraints.
  expect(await server('INSERT INTO pn VALUES ($1, $2)', [1, null])).toBe(nullV)
  expect(await server('INSERT INTO pn VALUES ($1, $2)', [2, null])).toBe('accepted')
  // A write returning rows meets them alike.
  expect(await server('INSERT INTO nn (a, k) VALUES ($1, $2) RETURNING a, k', [1, 0])).toBe(
    'new row for relation "nn" violates check constraint "k_pos"',
  )
  expect(await server('INSERT INTO nn (a, k) VALUES ($1, $2) RETURNING a, k', [null, 5])).toBe(
    nullA,
  )
  expect(await server('INSERT INTO r1 (t, d) VALUES ($1, $2) RETURNING t', ['a\0b', -1])).toBe(
    nulByte,
  )
  expect(await server('INSERT INTO pl (n) VALUES ($1) RETURNING n', [0])).toBe('division by zero')
  await db.exec('BEGIN')
  try {
    await db.query('INSERT INTO nn (a, k) VALUES (1, 5)')
    expect(
      await db
        .query('UPDATE nn SET k = $1 WHERE a = $2 RETURNING a, k', [0, 1])
        .catch((error: { message: string }) => error.message),
    ).toBe('new row for relation "nn" violates check constraint "k_pos"')
  } finally {
    await db.exec('ROLLBACK')
  }
})

type Validation = {
  ok: boolean
  error?: { kind: string; constraint?: string; read?: string; column?: string; error?: unknown }
}

it('reports TypeScript failures in the server order, and refines zod alike', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    (schema: unknown) => {
      safeParse(value: unknown): {
        success: boolean
        error?: { issues: { message: string; path: unknown[] }[] }
      }
    }
  >
  const undecided = { ok: true, value: undefined }
  expect(checks['validatePublicR1Checks']!({ t: 'a\0b', d: -1 })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', read: 't', error: { code: '22021', message: nulByte } },
  })
  expect(checks['validatePublicR2Checks']!({ d: -1, t: 'a\0b' })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.dpos', constraint: 'dpos_positive', domain: 'dpos' },
  })
  // Text beyond ASCII under a server encoding not known to be UTF8 leaves that reading undecided,
  // which is skipped so a_pos is still reported.
  expect(checks['validatePublicR3Checks']!({ n: 0, s: 'é' })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'a_pos' },
  })
  expect(checks['validatePublicR3Checks']!({ n: 0, s: 'e' })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'a_pos' },
  })
  expect(checks['validatePublicR3Checks']!({ n: 0, s: 'a\0b' })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', constraint: 'b_short', read: 's', error: { message: nulByte } },
  })
  // A check whose planning is undecided here is skipped so the definite verdict a_pos is reported.
  expect(checks['validatePublicPlChecks']!({ n: 0 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'a_pos' },
  })
  expect(checks['validatePublicNnChecks']!({ a: null, k: 0 })).toEqual({
    ok: false,
    error: {
      kind: 'evaluation',
      owner: 'public.nn',
      constraint: 'nn_a_not_null',
      error: { kind: 'sql', code: '23502', message: nullA },
      column: 'a',
    },
  })
  expect(checks['validatePublicNnChecks']!({ a: null, b: null, k: 0 })).toMatchObject({
    error: { column: 'a', error: { message: nullA } },
  })
  // An omitted NOT NULL column is undecided and skipped so k_pos is still reported.
  expect(checks['validatePublicNnChecks']!({ k: 0 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'k_pos', relation: 'nn' },
  })
  expect(checks['validatePublicNnChecks']!({ a: 1, k: 0 })).toMatchObject({
    ok: false,
    error: { kind: 'violation', constraint: 'k_pos', relation: 'nn' },
  })
  expect(checks['validatePublicDnChecks']!({ x: null, k: 0 })).toMatchObject({
    ok: false,
    error: {
      kind: 'evaluation',
      owner: 'public.dnn',
      error: { code: '23502', message: nullDomain },
    },
  })
  expect(checks['validatePublicPnChecks']!({ k: 1, v: null })).toMatchObject({
    ok: false,
    error: { kind: 'evaluation', owner: 'public.pn1', error: { message: nullV }, column: 'v' },
  })
  expect(checks['validatePublicPnChecks']!({ k: 2, v: null })).toEqual(undecided)
  const refined = zod['withNnChecks']!(
    z.object({ a: z.number().nullable(), k: z.number() }),
  ).safeParse({ a: null, k: 0 })
  // Every constraint that rejects the row reports an issue, the NOT NULL constraint's at its column.
  expect(refined.error?.issues.map(({ message, path }) => [message, path])).toEqual([
    [nullA, ['a']],
    ['new row for relation "nn" violates check constraint "k_pos"', []],
  ])
  expect(zod['withPlChecks']!(z.object({ n: z.number() })).safeParse({ n: 0 }).success).toBe(false)
  // A domain's check false for an element is that check's violation, as for any domain value.
  expect(checks['validatePublicTgChecks']!({ tags: arrayOf(['long']) })).toEqual({
    ok: false,
    error: {
      kind: 'violation',
      owner: 'public.dshort',
      constraint: 'dshort_short',
      domain: 'dshort',
    },
  })
  const element = zod['withTgChecks']!(z.object({ tags: z.unknown() })).safeParse({
    tags: arrayOf(['long']),
  }) as { error?: { issues: { message: string; path: unknown[]; params?: unknown }[] } }
  expect(element.error?.issues.map(({ message, path, params }) => [message, path, params])).toEqual(
    [[elementViolation, [], { code: '23514', constraint: 'dshort_short' }]],
  )
})

it('rejects a TypeScript statement unsent where the server refuses NULL first', async () => {
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  type Query = (
    db: unknown,
    params: object,
  ) => Promise<{
    ok: boolean
    error?: { code?: string; message?: string; owner?: string }
    parameter?: string
  }>
  const query = async (file: string, name: string): Promise<Query> =>
    ((await import(join(root, `generated/runtime/rows/${file}.ts`))) as Record<string, Query>)[
      name
    ]!
  const run = async (file: string, name: string, params: object) => {
    let calls = 0
    await db.exec('BEGIN')
    try {
      const result = await (
        await query(file, name)
      )(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        params,
      )
      // A parameter whose reading fails is named; no other failure names one.
      return [
        result.ok ? 'accepted' : result.error!.message,
        calls,
        ...('parameter' in result ? [result.parameter] : []),
      ]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  expect(await run('InsertR1', 'insertR1', { t: 'a\0b', d: -1 })).toEqual([nulByte, 0, 't'])
  // Planning of z_boom is undecided and skipped, so the definite a_pos violation rejects unsent.
  const aPos = 'new row for relation "pl" violates check constraint "a_pos"'
  expect(await run('InsertPl', 'insertPl', { n: 0 })).toEqual([aPos, 0])
  expect(await run('InsertNn', 'insertNn', { a: null, k: 0 })).toEqual([nullA, 0])
  expect(await run('InsertNn', 'insertNn', { a: 1, k: 0 })).toEqual([
    'new row for relation "nn" violates check constraint "k_pos"',
    0,
  ])
  expect(await run('InsertNnNull', 'insertNnNull', { k: 5 })).toEqual([nullA, 0])
  // The columns an UPDATE keeps hold no NULL, as their NOT NULL constraints are validated.
  expect(await run('UpdateNn', 'updateNn', { k: 0, key: 1 })).toEqual([
    'new row for relation "nn" violates check constraint "k_pos"',
    0,
  ])
  expect(await run('InsertDn', 'insertDn', { x: null, k: 0 })).toEqual([nullDomain, 0])
  expect(await run('InsertPn', 'insertPn', { k: 1, v: null })).toEqual([nullV, 0])
  expect(await run('InsertPn', 'insertPn', { k: 2, v: null })).toEqual(['accepted', 1])
  // Writes returning rows check them alike.
  const kPos = 'new row for relation "nn" violates check constraint "k_pos"'
  expect(await run('InsertNnReturning', 'insertNnReturning', { a: 1, k: 0 })).toEqual([kPos, 0])
  expect(await run('InsertNnReturning', 'insertNnReturning', { a: null, k: 5 })).toEqual([nullA, 0])
  expect(await run('InsertNnReturning', 'insertNnReturning', { a: 1, k: 5 })).toEqual([
    'accepted',
    1,
  ])
  expect(await run('UpdateNnReturning', 'updateNnReturning', { k: 0, key: 1 })).toEqual([kPos, 0])
  expect(await run('InsertR1Returning', 'insertR1Returning', { t: 'a\0b', d: -1 })).toEqual([
    nulByte,
    0,
    't',
  ])
  expect(await run('InsertPlReturning', 'insertPlReturning', { n: 0 })).toEqual([aPos, 0])
})

const goValidators = `package public

import (
	"errors"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
func TestFailureOrder(t *testing.T) {
	var sql *pgsid.SQLError
	if failure := ValidatePublicR1Checks(PublicR1CheckInput{T: pgsid.KnownCheckValue("a\\x00b"), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Dpos](-1))}); !errors.As(failure, &sql) || sql.SQLState() != "22021" {
		t.Errorf("a reading before a domain's check: %v", failure)
	}
	if violation, ok := ValidatePublicR2Checks(PublicR2CheckInput{D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Dpos](-1)), T: pgsid.KnownCheckValue("a\\x00b")}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "dpos_positive" {
		t.Errorf("a domain's check before a reading: %v", violation)
	}
	if violation, ok := ValidatePublicR3Checks(PublicR3CheckInput{N: pgsid.KnownCheckValue(int32(0)), S: pgsid.KnownCheckValue("é")}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "a_pos" {
		t.Errorf("a check with an undecided reading: %v", violation)
	}
	if failure := ValidatePublicR3Checks(PublicR3CheckInput{N: pgsid.KnownCheckValue(int32(0)), S: pgsid.KnownCheckValue("a\\x00b")}); !errors.As(failure, &sql) || sql.SQLState() != "22021" {
		t.Errorf("a false check before a reading that fails: %v", failure)
	}
	if violation, ok := ValidatePublicPlChecks(PublicPlCheckInput{N: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "a_pos" {
		t.Errorf("a verdict after an undecided planning: %v", violation)
	}
	null, ok := ValidatePublicNnChecks(PublicNnCheckInput{A: pgsid.NullCheckValue[int32](), B: pgsid.NullCheckValue[int32](), K: pgsid.KnownCheckValue(int32(0))}).(*pgsid.NotNullViolation)
	if !ok || null.Error() != ${JSON.stringify(nullA)} || null.Column() != "a" || null.Owner() != "public.nn" || null.SQLState() != "23502" {
		t.Errorf("a NULL in a NOT NULL column: %v", null)
	}
	if violation, ok := ValidatePublicNnChecks(PublicNnCheckInput{K: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "k_pos" {
		t.Errorf("a column left to a NULL default: %v", violation)
	}
	if violation, ok := ValidatePublicNnChecks(PublicNnCheckInput{A: pgsid.KnownCheckValue(int32(1)), K: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "k_pos" {
		t.Errorf("a check after NOT NULL constraints that pass: %v", violation)
	}
	if domain, ok := ValidatePublicDnChecks(PublicDnCheckInput{X: pgsid.NullCheckValue[Dnn](), K: pgsid.KnownCheckValue(int32(0))}).(*pgsid.NotNullViolation); !ok || domain.Error() != ${JSON.stringify(nullDomain)} || domain.Owner() != "public.dnn" {
		t.Errorf("a NULL a domain refuses: %v", domain)
	}
	// An element is refused as it is made, and not asked again within the array.
	if _, err := NewDshort(elementSettings(), "long"); !errors.As(err, &sql) || sql.SQLState() != "23514" || sql.Message() != ${JSON.stringify(elementViolation)} {
		t.Errorf("a domain's check false for an element: %v", err)
	}
	if failure := ValidatePublicTgChecks(PublicTgCheckInput{Tags: pgsid.KnownCheckValue(elements([]Dshort{pgsidtest.SentText[Dshort]("long")}))}); failure != nil {
		t.Errorf("an element checked again: %v", failure)
	}
	if partition, ok := ValidatePublicPnChecks(PublicPnCheckInput{K: pgsid.KnownCheckValue(int32(1)), V: pgsid.NullCheckValue[int32]()}).(*pgsid.NotNullViolation); !ok || partition.Error() != ${JSON.stringify(nullV)} {
		t.Errorf("a NULL the partition refuses: %v", partition)
	}
	if failure := ValidatePublicPnChecks(PublicPnCheckInput{K: pgsid.KnownCheckValue(int32(2)), V: pgsid.NullCheckValue[int32]()}); failure != nil {
		t.Errorf("a NULL the partition holds: %v", failure)
	}
}
`

const goQueries = `package rows

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"example.com/pgsidtest"
	public "example.com/pgsid-check-failure-order/generated/go/schema/public"
	pgsidpgx "example.com/pgsid-check-failure-order/generated/go/queries/pgsid/pgx"
	pgsid "github.com/racinette/pgsid/go"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

type sentRow struct{}

func (sentRow) Scan(...any) error { return nil }

func (db *recordingDB) QueryRow(context.Context, string, ...any) pgx.Row {
	db.calls++
	return sentRow{}
}

var errSent = errors.New("sent")

func (db *recordingDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	db.calls++
	return nil, errSent
}

func pointer[T any](value T) *T { return &value }

func TestRows(t *testing.T) {
	// A parameter whose reading fails is named; no other failure names one.
	expect := func(name string, err error, db *recordingDB, message string, calls int) {
		t.Helper()
		got := ""
		if err != nil { got = err.Error() }
		var reading *pgsid.ParameterReadingError
		if errors.As(err, &reading) { got += " @" + reading.Parameter() }
		if got != message || db.calls != calls {
			t.Errorf("%s: %q, sent %d", name, got, db.calls)
		}
	}
	db := &recordingDB{}
	expect("a reading first", New(db).InsertR1(context.Background(), InsertR1Params{T: pgsid.NullFromPtr(pointer("a\\x00b")), D: pgsid.NullFromPtr(pointer(pgsidtest.SentInteger[public.Dpos](-1)))}), db, ${JSON.stringify(`${nulByte} (SQLSTATE 22021) @t`)}, 0)
	aPos := "new row for relation \\"pl\\" violates check constraint \\"a_pos\\""
	db = &recordingDB{}
	expect("an undecided planning", New(db).InsertPl(context.Background(), InsertPlParams{N: pgsid.NullFromPtr(pointer(int32(0)))}), db, aPos, 0)
	db = &recordingDB{}
	expect("a check after NOT NULL", New(db).InsertNn(context.Background(), InsertNnParams{A: 1, K: pgsid.NullFromPtr(pointer(int32(0)))}), db, "new row for relation \\"nn\\" violates check constraint \\"k_pos\\"", 0)
	db = &recordingDB{}
	expect("a NULL written", New(db).InsertNnNull(context.Background(), InsertNnNullParams{K: pgsid.NullFromPtr(pointer(int32(5)))}), db, ${JSON.stringify(nullA)}, 0)
	db = &recordingDB{}
	expect("an UPDATE keeping NOT NULL columns", New(db).UpdateNn(context.Background(), UpdateNnParams{K: pgsid.NullFromPtr(pointer(int32(0))), Key: pgsid.NullFromPtr(pointer(int32(1)))}), db, "new row for relation \\"nn\\" violates check constraint \\"k_pos\\"", 0)
	db = &recordingDB{}
	expect("a NULL the partition refuses", New(db).InsertPn(context.Background(), InsertPnParams{K: pgsid.NullFromPtr(pointer(int32(1)))}), db, ${JSON.stringify(nullV)}, 0)
	db = &recordingDB{}
	expect("a NULL the partition holds", New(db).InsertPn(context.Background(), InsertPnParams{K: pgsid.NullFromPtr(pointer(int32(2)))}), db, "", 1)
	kPos := "new row for relation \\"nn\\" violates check constraint \\"k_pos\\""
	db = &recordingDB{}
	_, err := New(db).InsertNnReturning(context.Background(), InsertNnReturningParams{A: 1, K: pgsid.NullFromPtr(pointer(int32(0)))})
	expect("a check of a row returned", err, db, kPos, 0)
	db = &recordingDB{}
	_, err = New(db).InsertNnReturning(context.Background(), InsertNnReturningParams{A: 1, K: pgsid.NullFromPtr(pointer(int32(5)))})
	expect("a row returned that passes", err, db, "", 1)
	db = &recordingDB{}
	_, err = New(db).UpdateNnReturning(context.Background(), UpdateNnReturningParams{K: pgsid.NullFromPtr(pointer(int32(0))), Key: pgsid.NullFromPtr(pointer(int32(1)))})
	expect("an UPDATE returning rows", err, db, kPos, 0)
	db = &recordingDB{}
	_, err = New(db).UpdateNnReturning(context.Background(), UpdateNnReturningParams{K: pgsid.NullFromPtr(pointer(int32(5))), Key: pgsid.NullFromPtr(pointer(int32(1)))})
	expect("an UPDATE returning rows that pass", err, db, "sent", 1)
	db = &recordingDB{}
	_, err = New(db).UpdateNnRows(context.Background(), UpdateNnRowsParams{K: pgsid.NullFromPtr(pointer(int32(0))), Key: pgsid.NullFromPtr(pointer(int32(1)))})
	expect("an UPDATE counting rows", err, db, kPos, 0)
	db = &recordingDB{}
	_, err = New(db).InsertR1Returning(context.Background(), InsertR1ReturningParams{T: pgsid.NullFromPtr(pointer("a\\x00b")), D: pgsid.NullFromPtr(pointer(pgsidtest.SentInteger[public.Dpos](-1)))})
	expect("a reading first, returning rows", err, db, ${JSON.stringify(`${nulByte} (SQLSTATE 22021) @t`)}, 0)
	db = &recordingDB{}
	_, err = New(db).InsertPlReturning(context.Background(), InsertPlReturningParams{N: pgsid.NullFromPtr(pointer(int32(0)))})
	expect("an undecided planning, returning a row", err, db, aPos, 0)
}
`

it('reports Go failures in the server order, and sends what it cannot decide', async () => {
  await writeFile(join(root, 'generated/go/schema/public/failure_order_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/failure_order_test.go'), goQueries)
  await promisify(execFile)(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/schema/public/', './generated/go/queries/rows/'],
    { cwd: root, env: { ...process.env, GOTOOLCHAIN: 'local' } },
  ).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'reports Rust failures in the server order',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;
${rustDecoded}
fn main() {
    let read = R1CheckInput { t: CheckValue::Value("a\\0b".to_owned()), d: CheckValue::Value(sent_integer::<Dpos>(-1)) }.validate();
    assert!(
        matches!(&read, Err(CheckError::Evaluation { error, .. }) if error.code() == "22021"),
        "a reading before a domain's check: {read:?}"
    );
    let domain = R2CheckInput { d: CheckValue::Value(sent_integer::<Dpos>(-1)), t: CheckValue::Value("a\\0b".to_owned()) }.validate();
    assert!(
        matches!(domain, Err(CheckError::DomainViolation { constraint: "dpos_positive", .. })),
        "a domain's check before a reading: {domain:?}"
    );
    let undecided = R3CheckInput { n: CheckValue::Value(0), s: CheckValue::Value("é".to_owned()) }.validate();
    assert!(matches!(undecided, Err(CheckError::Violation { constraint: "a_pos", .. })), "a check with an undecided reading: {undecided:?}");
    let refused = R3CheckInput { n: CheckValue::Value(0), s: CheckValue::Value("a\\0b".to_owned()) }.validate();
    assert!(
        matches!(&refused, Err(CheckError::Evaluation { constraint: "b_short", error, .. }) if error.code() == "22021" && error.message() == ${JSON.stringify(nulByte)}),
        "a false check before a reading that fails: {refused:?}"
    );
    let planned = PlCheckInput { n: CheckValue::Value(0) }.validate();
    assert!(matches!(planned, Err(CheckError::Violation { constraint: "a_pos", .. })), "a verdict after an undecided planning: {planned:?}");
    let null = NnCheckInput { a: CheckValue::Null, b: CheckValue::Null, k: CheckValue::Value(0), ..Default::default() }.validate();
    assert!(
        matches!(&null, Err(CheckError::NotNull { owner: "public.nn", column: Some("a"), error }) if error.message() == ${JSON.stringify(nullA)}),
        "a NULL in a NOT NULL column: {null:?}"
    );
    assert_eq!(null.unwrap_err().to_string(), ${JSON.stringify(nullA)});
    let omitted = NnCheckInput { k: CheckValue::Value(0), ..Default::default() }.validate();
    assert!(matches!(omitted, Err(CheckError::Violation { constraint: "k_pos", .. })), "a column left to a NULL default: {omitted:?}");
    let checked = NnCheckInput { a: CheckValue::Value(1), k: CheckValue::Value(0), ..Default::default() }.validate();
    assert!(
        matches!(checked, Err(CheckError::Violation { constraint: "k_pos", .. })),
        "a check after NOT NULL constraints that pass: {checked:?}"
    );
    let refused = DnCheckInput { x: CheckValue::Null, k: CheckValue::Value(0) }.validate();
    assert!(
        matches!(&refused, Err(CheckError::NotNull { owner: "public.dnn", column: None, error }) if error.message() == ${JSON.stringify(nullDomain)}),
        "a NULL a domain refuses: {refused:?}"
    );
    let partition = PnCheckInput { k: CheckValue::Value(1), v: CheckValue::Null }.validate();
    assert!(
        matches!(&partition, Err(CheckError::NotNull { owner: "public.pn1", error, .. }) if error.message() == ${JSON.stringify(nullV)}),
        "a NULL the partition refuses: {partition:?}"
    );
    let held = PnCheckInput { k: CheckValue::Value(2), v: CheckValue::Null }.validate();
    assert!(held.is_ok(), "a NULL the partition holds: {held:?}");
    let made = Dpos::new(-1).unwrap_err();
    assert_eq!((made.code(), made.message()), ("23514", "value for domain dpos violates check constraint \\"dpos_positive\\""));
    println!("ok");
}
`,
    )
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout.trim()).toBe('ok')
  },
  1_000_000,
)

// Each Rust query in a transaction of its own against the server: whether it sent its statement,
// and the server's message, which a statement left unsent gives as the server would.
const rustQueries = `mod db;
mod queries {
    pub mod rows;
}

use db::pgsid::{CheckError, QueryError};
use db::public::Dnn;
use queries::rows::*;
${rustDecoded}
fn outcome<T>(result: Result<T, QueryError>) -> (bool, String) {
    match result {
        Ok(_) => (true, "accepted".to_owned()),
        Err(QueryError::Database(error)) => (true, error.as_db_error().map_or_else(|| error.to_string(), |db| db.message().to_owned())),
        Err(QueryError::Parameter { error, .. }) => (false, error.message().to_owned()),
        Err(QueryError::Check(CheckError::Evaluation { error, .. } | CheckError::NotNull { error, .. } | CheckError::PartitionKey { error, .. })) => {
            (false, error.message().to_owned())
        }
        Err(QueryError::Check(other)) => (false, other.to_string()),
        Err(QueryError::NoMember { .. }) => (true, "no member".to_owned()),
        Err(error @ QueryError::Column { .. }) => (true, error.to_string()),
    }
}

macro_rules! case {
    ($client:ident, $name:literal, $db:ident => $call:expr) => {{
        let $db = $client.transaction().await.unwrap();
        let (sent, message) = outcome($call.await);
        $db.rollback().await.unwrap();
        println!("{}\\t{}\\t{}", $name, if sent { "sent" } else { "unsent" }, message);
    }};
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let mut client = db::pgsid::Client::connect(client, pgsid::Settings::default()).await.unwrap();
    client.batch_execute("INSERT INTO nn (a, k) VALUES (1, 5)").await.unwrap();
    case!(client, "InsertR1", db => insert_r1(&db, &InsertR1Params { t: Some("a\\0b".to_owned()), d: Some(sent_integer(-1)) }));
    case!(client, "InsertPl", db => insert_pl(&db, &InsertPlParams { n: Some(0) }));
    case!(client, "InsertNn", db => insert_nn(&db, &InsertNnParams { a: 1, k: Some(0) }));
    case!(client, "InsertNnNull", db => insert_nn_null(&db, &InsertNnNullParams { k: Some(5) }));
    case!(client, "UpdateNn", db => update_nn(&db, &UpdateNnParams { k: Some(0), key: Some(1) }));
    case!(client, "InsertDn", db => insert_dn(&db, &InsertDnParams { x: Dnn::new(5).unwrap(), k: Some(0) }));
    // A value the domain refuses is refused as it is made, and by the server where one is sent.
    println!("Dnn::new\\tunsent\\t{}", Dnn::new(200).unwrap_err().message());
    case!(client, "InsertDn 200", db => insert_dn(&db, &InsertDnParams { x: sent_integer(200), k: Some(5) }));
    case!(client, "InsertPn 1", db => insert_pn(&db, &InsertPnParams { k: Some(1), v: None }));
    case!(client, "InsertPn 2", db => insert_pn(&db, &InsertPnParams { k: Some(2), v: None }));
    case!(client, "InsertNnReturning 0", db => insert_nn_returning(&db, &InsertNnReturningParams { a: 1, k: Some(0) }));
    case!(client, "InsertNnReturning 5", db => insert_nn_returning(&db, &InsertNnReturningParams { a: 1, k: Some(5) }));
    case!(client, "UpdateNnReturning 0", db => update_nn_returning(&db, &UpdateNnReturningParams { k: Some(0), key: Some(1) }));
    case!(client, "UpdateNnReturning 5", db => update_nn_returning(&db, &UpdateNnReturningParams { k: Some(5), key: Some(1) }));
    case!(client, "UpdateNnRows 0", db => update_nn_rows(&db, &UpdateNnRowsParams { k: Some(0), key: Some(1) }));
    case!(client, "UpdateNnRows 5", db => update_nn_rows(&db, &UpdateNnRowsParams { k: Some(5), key: Some(1) }));
    case!(client, "InsertR1Returning", db => insert_r1_returning(&db, &InsertR1ReturningParams { t: Some("a\\0b".to_owned()), d: Some(sent_integer(-1)) }));
    case!(client, "InsertPlReturning", db => insert_pl_returning(&db, &InsertPlReturningParams { n: Some(0) }));
    client.batch_execute("DELETE FROM nn").await.unwrap();
}
`

it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'rejects a Rust statement unsent where the server refuses it, for every command, and sends what it cannot decide',
  async () => {
    await writeFile(join(root, 'rust/src/main.rs'), rustQueries)
    const served = await servePglite(db)
    try {
      const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
        cwd: join(root, 'rust'),
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${served.port}/postgres?sslmode=disable`,
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
      const kPos = 'new row for relation "nn" violates check constraint "k_pos"'
      const aPos = 'new row for relation "pl" violates check constraint "a_pos"'
      expect(result.stdout.trim().split('\n')).toEqual(
        [
          ['InsertR1', 'unsent', nulByte],
          // Planning of z_boom is undecided and skipped, so the definite a_pos violation rejects unsent.
          ['InsertPl', 'unsent', aPos],
          ['InsertNn', 'unsent', kPos],
          ['InsertNnNull', 'unsent', nullA],
          // The columns an UPDATE keeps hold no NULL, as their NOT NULL constraints are validated.
          ['UpdateNn', 'unsent', kPos],
          ['InsertDn', 'unsent', 'new row for relation "dn" violates check constraint "k_pos"'],
          ['Dnn::new', 'unsent', 'value for domain dnn violates check constraint "dnn_small"'],
          ['InsertDn 200', 'sent', 'value for domain dnn violates check constraint "dnn_small"'],
          ['InsertPn 1', 'unsent', nullV],
          ['InsertPn 2', 'sent', 'accepted'],
          ['InsertNnReturning 0', 'unsent', kPos],
          ['InsertNnReturning 5', 'sent', 'accepted'],
          ['UpdateNnReturning 0', 'unsent', kPos],
          ['UpdateNnReturning 5', 'sent', 'accepted'],
          ['UpdateNnRows 0', 'unsent', kPos],
          ['UpdateNnRows 5', 'sent', 'accepted'],
          ['InsertR1Returning', 'unsent', nulByte],
          ['InsertPlReturning', 'unsent', aPos],
        ].map((line) => line.join('\t')),
      )
    } finally {
      await served.close()
    }
  },
  1_000_000,
)
