import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { expectRefusedAsServer, publicValueConstructors } from './public-value-constructors.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { goElements } from '../support/go-arrays.js'

const schema = `CREATE DOMAIN dpos AS integer CONSTRAINT dpos_pos CHECK (VALUE > 0);
CREATE DOMAIN nn_int AS integer NOT NULL;
CREATE DOMAIN nn_def AS integer NOT NULL DEFAULT 5;

CREATE TABLE unread_scalars (
  s text,
  j json,
  v varchar(2),
  c circle,
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);

CREATE TABLE unread_order (
  s text,
  d dpos,
  t text,
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);

CREATE TABLE unread_container (
  xs dpos[],
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);

CREATE TABLE unread_nn_dom (
  x nn_int,
  y nn_def,
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);

CREATE TABLE unread_part (
  k integer,
  note text,
  v integer,
  CONSTRAINT v_pos CHECK (v > 0)
) PARTITION BY LIST (k);
CREATE TABLE unread_part_1 PARTITION OF unread_part FOR VALUES IN (1);

CREATE TABLE rich_defaults (
  a bigint NOT NULL DEFAULT (0::bigint),
  b text[] NOT NULL DEFAULT ARRAY[]::text[],
  c integer NOT NULL DEFAULT COALESCE(NULL, 1),
  d integer NOT NULL DEFAULT (CASE WHEN true THEN 1 ELSE 2 END),
  e boolean NOT NULL DEFAULT (1 IS NOT NULL),
  f name NOT NULL DEFAULT CURRENT_USER,
  g integer NOT NULL DEFAULT (-1)::integer,
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);

CREATE TABLE maybe_null_default (
  a integer NOT NULL DEFAULT (CASE WHEN true THEN 1 END),
  k integer,
  CONSTRAINT k_pos CHECK (k > 0)
);
`

const queries = `-- name: InsertNnDom :exec
INSERT INTO unread_nn_dom (x, k) VALUES (@x, @k);

-- name: InsertNnDomOmitted :exec
INSERT INTO unread_nn_dom (k) VALUES (@k);

-- name: UpdateNnDom :exec
UPDATE unread_nn_dom SET k = @k;

-- name: InsertRichDefaults :exec
INSERT INTO rich_defaults (k) VALUES (@k);
`

let root: string
let undeclaredRoot: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-unread-inputs-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/rows.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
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
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-unread-inputs')
  await writeRustCrate(join(root, 'rust'), 'pgsid-unread-inputs')
  const built = await buildProject({
    baseDirectory: root,
    settings: { clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
  })
  expect(built.state.diagnostics).toEqual([])

  undeclaredRoot = await mkdtemp(join(tmpdir(), 'pgsid-unread-undeclared-'))
  await symlink(join(process.cwd(), 'node_modules'), join(undeclaredRoot, 'node_modules'))
  await writeFile(
    join(undeclaredRoot, 'schema.sql'),
    `CREATE TABLE unread_scalars (s text, k integer, CONSTRAINT k_pos CHECK (k > 0));\n`,
  )
  await writeFile(
    join(undeclaredRoot, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    typescript:
      schema: { outDir: generated/schema }
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(undeclaredRoot, 'example.com/pgsid-unread-undeclared')
  await writeRustCrate(join(undeclaredRoot, 'rust'), 'pgsid-unread-undeclared')
  const undeclaredBuilt = await buildProject({
    baseDirectory: undeclaredRoot,
    settings: { clientEncoding: 'UTF8' },
  })
  expect(undeclaredBuilt.state.diagnostics).toEqual([])

  db = new PGlite()
  await db.exec(schema)
}, 600_000)

afterAll(async () => {
  await db?.close()
  await rm(root, { recursive: true, force: true })
  await rm(undeclaredRoot, { recursive: true, force: true })
})

const server = async (sql: string, params: readonly unknown[]): Promise<string> => {
  await db.exec('BEGIN')
  try {
    return await db.query(sql, [...params]).then(
      () => 'accepted',
      (error: { code?: string; message: string }) => `${error.code ?? ''}:${error.message}`,
    )
  } finally {
    await db.exec('ROLLBACK')
  }
}

const nulByte = '22021:invalid byte sequence for encoding "UTF8": 0x00'
const badJson = '22P02:invalid input syntax for type json'
// The server's functions make such a circle, and its input refuses it.
const badCircle = '22P02:invalid input syntax for type circle: "<(0,0),-1>"'
const tooLongCode = '22001'
const domainPos = '23514:value for domain dpos violates check constraint "dpos_pos"'
const domainNull = '23502:domain nn_int does not allow null values'
const kPos = (rel: string) =>
  `23514:new row for relation "${rel}" violates check constraint "k_pos"`
const vPos = '23514:new row for relation "unread_part_1" violates check constraint "v_pos"'
const noPart = '23514:no partition of relation "unread_part" found for row'

it('matches PostgreSQL 18.6 live behavior on unread columns and defaults', async () => {
  expect(await server('INSERT INTO unread_scalars (s, k) VALUES ($1, $2)', ['a\0b', -1])).toBe(
    nulByte,
  )
  expect(await server('INSERT INTO unread_scalars (j, k) VALUES ($1, $2)', ['{bad', -1])).toBe(
    badJson,
  )
  expect(await server('INSERT INTO unread_scalars (v, k) VALUES ($1, $2)', ['abc', -1])).toMatch(
    new RegExp(`^${tooLongCode}:`),
  )
  expect(
    await server('INSERT INTO unread_scalars (c, k) VALUES ($1, $2)', ['<(0,0),-1>', -1]),
  ).toBe(badCircle)
  expect(
    await server('INSERT INTO unread_scalars (s, j, v, c, k) VALUES ($1, $2, $3, $4, $5)', [
      'ok',
      '{"a":1}',
      'ab',
      '<(1,2),3>',
      -1,
    ]),
  ).toBe(kPos('unread_scalars'))
  expect(
    await server('INSERT INTO unread_order (s, d, k) VALUES ($1, $2, $3)', ['a\0b', -1, -1]),
  ).toBe(nulByte)
  expect(
    await server('INSERT INTO unread_order (s, d, t, k) VALUES ($1, $2, $3, $4)', [
      'ok',
      -1,
      'a\0b',
      -1,
    ]),
  ).toBe(domainPos)
  expect(
    await server('INSERT INTO unread_order (s, d, t, k) VALUES ($1, $2, $3, $4)', [
      'ok',
      5,
      'a\0b',
      -1,
    ]),
  ).toBe(nulByte)
  expect(await server('INSERT INTO unread_container (xs, k) VALUES ($1, $2)', ['{1,-1}', -1])).toBe(
    domainPos,
  )
  expect(
    await server('INSERT INTO unread_nn_dom (x, y, k) VALUES ($1, $2, $3)', [null, 1, -1]),
  ).toBe(domainNull)
  expect(await server('INSERT INTO unread_nn_dom (k) VALUES ($1)', [-1])).toBe(domainNull)
  expect(await server('INSERT INTO unread_nn_dom (x, k) VALUES ($1, $2)', [1, -1])).toBe(
    kPos('unread_nn_dom'),
  )
  expect(
    await server('INSERT INTO unread_part (k, note, v) VALUES ($1, $2, $3)', [99, 'a\0b', 1]),
  ).toBe(nulByte)
  expect(
    await server('INSERT INTO unread_part (k, note, v) VALUES ($1, $2, $3)', [1, 'a\0b', -1]),
  ).toBe(nulByte)
  expect(
    await server('INSERT INTO unread_part (k, note, v) VALUES ($1, $2, $3)', [99, 'ok', 1]),
  ).toBe(noPart)
  expect(await server('INSERT INTO rich_defaults (k) VALUES ($1)', [-1])).toBe(
    kPos('rich_defaults'),
  )
  expect(await server('INSERT INTO maybe_null_default (k) VALUES ($1)', [-1])).toBe(
    kPos('maybe_null_default'),
  )
})

type Validation = {
  ok: boolean
  error?: {
    kind: string
    constraint?: string
    relation?: string | null
    domain?: string
    read?: string
    column?: string
    message?: string
    error?: { code: string; message: string }
  }
}

it('reads unread columns and rich defaults in TypeScript validators and queries', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const { circle, jsonText } = await publicValueConstructors()
  const fmt = (res: Validation): string => {
    if (res.ok) return 'undecided'
    const e = res.error!
    if (e.kind === 'evaluation') return `${e.error!.code}:${e.error!.message}`
    if (e.kind === 'violation' && e.domain)
      return `23514:value for domain ${e.domain} violates check constraint "${e.constraint}"`
    if (e.kind === 'violation')
      return `23514:new row for relation "${e.relation}" violates check constraint "${e.constraint}"`
    if (e.kind === 'partition') return `23514:${e.message}`
    return `${e.kind}:${e.message}`
  }

  expect(fmt(checks['validatePublicUnreadScalarsChecks']!({ s: 'a\0b', k: -1 }))).toBe(nulByte)
  // A text the server refuses makes no json value.
  await expectRefusedAsServer(db, 'json', jsonText, ['{bad'])
  expect(fmt(checks['validatePublicUnreadScalarsChecks']!({ v: 'abc', k: -1 }))).toMatch(
    new RegExp(`^${tooLongCode}:`),
  )
  expect(
    fmt(checks['validatePublicUnreadScalarsChecks']!({ c: circle('<(0,0),-1>'), k: -1 })),
  ).toBe(badCircle)
  expect(
    fmt(
      checks['validatePublicUnreadScalarsChecks']!({
        s: 'ok',
        j: jsonText('{"a":1}'),
        v: 'ab',
        c: circle('<(1,2),3>'),
        k: -1,
      }),
    ),
  ).toBe(kPos('unread_scalars'))
  expect(fmt(checks['validatePublicUnreadScalarsChecks']!({ k: -1 }))).toBe(kPos('unread_scalars'))
  expect(
    fmt(checks['validatePublicUnreadScalarsChecks']!({ s: null, j: null, v: null, k: -1 })),
  ).toBe(kPos('unread_scalars'))

  // Valid unread columns must not add extra entries to evaluate*Checks.
  const evaluated = (
    checks['evaluatePublicUnreadScalarsChecks'] as unknown as (row: object) => {
      ok: boolean
      value: { constraint: string }[]
    }
  )({ s: 'ok', j: jsonText('{"a":1}'), v: 'ab', k: 5 })
  expect(evaluated.ok).toBe(true)
  expect(evaluated.value.map((item) => item.constraint)).toEqual(['k_pos'])

  expect(fmt(checks['validatePublicUnreadOrderChecks']!({ s: 'a\0b', d: -1, k: -1 }))).toBe(nulByte)
  expect(
    fmt(checks['validatePublicUnreadOrderChecks']!({ s: 'ok', d: -1, t: 'a\0b', k: -1 })),
  ).toBe(domainPos)
  expect(fmt(checks['validatePublicUnreadOrderChecks']!({ s: 'ok', d: 5, t: 'a\0b', k: -1 }))).toBe(
    nulByte,
  )

  expect(fmt(checks['validatePublicUnreadContainerChecks']!({ xs: arrayOf([1, -1]), k: -1 }))).toBe(
    domainPos,
  )
  expect(fmt(checks['validatePublicUnreadContainerChecks']!({ xs: arrayOf([1, 2]), k: -1 }))).toBe(
    kPos('unread_container'),
  )

  expect(fmt(checks['validatePublicUnreadNnDomChecks']!({ x: null, y: 1, k: -1 }))).toBe(domainNull)
  expect(fmt(checks['validatePublicUnreadNnDomChecks']!({ y: 1, k: -1 }))).toBe(
    kPos('unread_nn_dom'),
  )
  expect(fmt(checks['validatePublicUnreadNnDomChecks']!({ x: 1, k: -1 }))).toBe(
    kPos('unread_nn_dom'),
  )

  expect(fmt(checks['validatePublicUnreadPartChecks']!({ k: 99, note: 'a\0b', v: 1 }))).toBe(
    nulByte,
  )
  expect(fmt(checks['validatePublicUnreadPartChecks']!({ k: 1, note: 'a\0b', v: -1 }))).toBe(
    nulByte,
  )
  expect(fmt(checks['validatePublicUnreadPartChecks']!({ k: 99, note: 'ok', v: 1 }))).toBe(noPart)
  expect(fmt(checks['validatePublicUnreadPartChecks']!({ k: 1, note: 'ok', v: -1 }))).toBe(vPos)

  expect(fmt(checks['validatePublicRichDefaultsChecks']!({ k: -1 }))).toBe(kPos('rich_defaults'))
  expect(fmt(checks['validatePublicMaybeNullDefaultChecks']!({ k: -1 }))).toBe(
    kPos('maybe_null_default'),
  )

  // Undeclared serverEncoding leaves non-ASCII unread text undecided and skipped, so k_pos is still reported.
  const undeclaredChecks = (await import(
    join(undeclaredRoot, 'generated/schema/public/checks.ts')
  )) as Record<string, (row: object) => Validation>
  expect(fmt(undeclaredChecks['validatePublicUnreadScalarsChecks']!({ s: 'é', k: -1 }))).toBe(
    kPos('unread_scalars'),
  )
  expect(fmt(undeclaredChecks['validatePublicUnreadScalarsChecks']!({ s: 'ok', k: -1 }))).toBe(
    kPos('unread_scalars'),
  )

  // Query prevalidation with NOT NULL-only domain and rich defaults.
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  const runQuery = async (file: string, fn: string, params: object) => {
    let calls = 0
    await db.exec('BEGIN')
    try {
      const mod = (await import(join(root, `generated/runtime/rows/${file}.ts`))) as Record<
        string,
        (
          db: unknown,
          params: object,
        ) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
      >
      const res = await mod[fn]!(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        params,
      )
      return [res.ok ? 'accepted' : `${res.error?.code ?? ''}:${res.error?.message}`, calls]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  expect(await runQuery('InsertNnDom', 'insertNnDom', { x: 1, k: -1 })).toEqual([
    kPos('unread_nn_dom'),
    0,
  ])
  expect(await runQuery('InsertNnDomOmitted', 'insertNnDomOmitted', { k: -1 })).toEqual([
    domainNull,
    0,
  ])
  expect(await runQuery('UpdateNnDom', 'updateNnDom', { k: -1 })).toEqual([
    kPos('unread_nn_dom'),
    0,
  ])
  expect(await runQuery('InsertRichDefaults', 'insertRichDefaults', { k: -1 })).toEqual([
    kPos('rich_defaults'),
    0,
  ])
})

it('reads unread columns and rich defaults in Go validators and queries', async () => {
  await writeFile(
    join(root, 'generated/go/schema/public/unread_test.go'),
    `package public

import (
	"errors"
	"strings"
	"testing"

	"example.com/pgsidtest"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

${goElements}
func fmtFailure(f pgsid.CheckValidationFailure) string {
	if f == nil { return "undecided" }
	var sql *pgsid.SQLError
	if errors.As(f, &sql) { return sql.SQLState() + ":" + sql.Message() }
	if nn, ok := f.(*pgsid.NotNullViolation); ok { return nn.SQLState() + ":" + nn.Error() }
	if _, ok := f.(*pgsid.CheckViolation); ok { return "23514:" + f.Error() }
	if _, ok := f.(*pgsid.CheckPartitionFailure); ok { return "23514:" + f.Error() }
	return f.Error()
}

func TestUnreadValidatorInputs(t *testing.T) {
	check := func(name, got, want string) {
		t.Helper()
		if got != want { t.Errorf("%s: got %q, want %q", name, got, want) }
	}
	okJSON, err := pgsid.ParseJSON[any](pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}, "{\\"a\\":1}")
	if err != nil { t.Fatal(err) }
	var held pgsid.Circle
	if err := held.ScanCircle(pgtype.Circle{R: -1, Valid: true}); err != nil { t.Fatal(err) }
	check("nul", fmtFailure(ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		S: pgsid.KnownCheckValue("a\\x00b"), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(nulByte)})
	if got := fmtFailure(ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		V: pgsid.KnownCheckValue("abc"), K: pgsid.KnownCheckValue(int32(-1)),
	})); !strings.HasPrefix(got, "${tooLongCode}:") {
		t.Errorf("tooLong: got %q", got)
	}
	check("badCircle", fmtFailure(ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		C: pgsid.KnownCheckValue(held), K: pgsid.KnownCheckValue(int32(-1)),
	})), "22P03:invalid radius in external \\"circle\\" value")
	check("validUnread", fmtFailure(ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		S: pgsid.KnownCheckValue("ok"), J: pgsid.KnownCheckValue(okJSON), V: pgsid.KnownCheckValue("ab"), C: pgsid.KnownCheckValue(pgsid.MustNewCircle(pgsid.NewPoint(1, 2), 3)), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_scalars'))})
	check("omittedUnread", fmtFailure(ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_scalars'))})
	evals, err := EvaluatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		S: pgsid.KnownCheckValue("ok"), J: pgsid.KnownCheckValue(okJSON), V: pgsid.KnownCheckValue("ab"), C: pgsid.KnownCheckValue(pgsid.MustNewCircle(pgsid.NewPoint(1, 2), 3)), K: pgsid.KnownCheckValue(int32(5)),
	})
	if err != nil || len(evals) != 1 || evals[0].Constraint() != "k_pos" {
		t.Errorf("valid unread evals: %v %v", evals, err)
	}
	check("order1", fmtFailure(ValidatePublicUnreadOrderChecks(PublicUnreadOrderCheckInput{
		S: pgsid.KnownCheckValue("a\\x00b"), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Dpos](-1)), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(nulByte)})
	check("order2", fmtFailure(ValidatePublicUnreadOrderChecks(PublicUnreadOrderCheckInput{
		S: pgsid.KnownCheckValue("ok"), D: pgsid.KnownCheckValue(pgsidtest.SentInteger[Dpos](-1)), T: pgsid.KnownCheckValue("a\\x00b"), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(domainPos)})
	check("order3", fmtFailure(ValidatePublicUnreadOrderChecks(PublicUnreadOrderCheckInput{
		S: pgsid.KnownCheckValue("ok"), D: pgsid.KnownCheckValue(MustNewDpos(5)), T: pgsid.KnownCheckValue("a\\x00b"), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(nulByte)})
	// An element is refused as it is made, and not asked again within the array.
	var made *pgsid.SQLError
	if _, err := NewDpos(-1); !errors.As(err, &made) || made.SQLState()+":"+made.Message() != ${JSON.stringify(domainPos)} {
		t.Errorf("-1 as a dpos: %v", err)
	}
	check("containerSent", fmtFailure(ValidatePublicUnreadContainerChecks(PublicUnreadContainerCheckInput{
		Xs: pgsid.KnownCheckValue(elements([]Dpos{MustNewDpos(1), pgsidtest.SentInteger[Dpos](-1)})), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_container'))})
	check("containerOk", fmtFailure(ValidatePublicUnreadContainerChecks(PublicUnreadContainerCheckInput{
		Xs: pgsid.KnownCheckValue(elements([]Dpos{MustNewDpos(1), MustNewDpos(2)})), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_container'))})
	check("nnDomNull", fmtFailure(ValidatePublicUnreadNnDomChecks(PublicUnreadNnDomCheckInput{
		X: pgsid.NullCheckValue[NnInt](), Y: pgsid.KnownCheckValue(NewNnDef(1)), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(domainNull)})
	check("nnDomOmitted", fmtFailure(ValidatePublicUnreadNnDomChecks(PublicUnreadNnDomCheckInput{
		Y: pgsid.KnownCheckValue(NewNnDef(1)), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_nn_dom'))})
	check("nnDomFilled", fmtFailure(ValidatePublicUnreadNnDomChecks(PublicUnreadNnDomCheckInput{
		X: pgsid.KnownCheckValue(NewNnInt(1)), K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('unread_nn_dom'))})
	check("partNulBeforeReject", fmtFailure(ValidatePublicUnreadPartChecks(PublicUnreadPartCheckInput{
		K: pgsid.KnownCheckValue(int32(99)), Note: pgsid.KnownCheckValue("a\\x00b"), V: pgsid.KnownCheckValue(int32(1)),
	})), ${JSON.stringify(nulByte)})
	check("partNulBeforeCheck", fmtFailure(ValidatePublicUnreadPartChecks(PublicUnreadPartCheckInput{
		K: pgsid.KnownCheckValue(int32(1)), Note: pgsid.KnownCheckValue("a\\x00b"), V: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(nulByte)})
	check("partReject", fmtFailure(ValidatePublicUnreadPartChecks(PublicUnreadPartCheckInput{
		K: pgsid.KnownCheckValue(int32(99)), Note: pgsid.KnownCheckValue("ok"), V: pgsid.KnownCheckValue(int32(1)),
	})), ${JSON.stringify(noPart)})
	check("richDefaults", fmtFailure(ValidatePublicRichDefaultsChecks(PublicRichDefaultsCheckInput{
		K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('rich_defaults'))})
	check("maybeNullDefault", fmtFailure(ValidatePublicMaybeNullDefaultChecks(PublicMaybeNullDefaultCheckInput{
		K: pgsid.KnownCheckValue(int32(-1)),
	})), ${JSON.stringify(kPos('maybe_null_default'))})
}
`,
  )
  await writeFile(
    join(undeclaredRoot, 'generated/go/schema/public/unread_test.go'),
    `package public

import (
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestUndeclaredUnread(t *testing.T) {
	if v, ok := ValidatePublicUnreadScalarsChecks(PublicUnreadScalarsCheckInput{
		S: pgsid.KnownCheckValue("é"), K: pgsid.KnownCheckValue(int32(-1)),
	}).(*pgsid.CheckViolation); !ok || v.Constraint() != "k_pos" {
		t.Errorf("non-ASCII under undeclared serverEncoding: got %v, want k_pos", v)
	}
}
`,
  )
  const goBin = process.env.PGSID_GO_BINARY ?? 'go'
  for (const dir of [root, undeclaredRoot]) {
    await promisify(execFile)(goBin, ['test', '-count=1', './generated/go/schema/public/'], {
      cwd: dir,
      env: { ...process.env, GOTOOLCHAIN: 'local' },
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
  }
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'reads unread columns and rich defaults in Rust validators',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

${rustDecoded}
fn fmt(res: Result<(), CheckError>) -> String {
    match res {
        Ok(()) => "undecided".to_owned(),
        Err(CheckError::Evaluation { error, .. }) => format!("{}:{}", error.code(), error.message()),
        Err(CheckError::NotNull { error, .. }) => format!("{}:{}", error.code(), error.message()),
        Err(CheckError::DomainViolation { domain, constraint, .. }) => format!("23514:value for domain {domain} violates check constraint \\"{constraint}\\""),
        Err(CheckError::Violation { relation: Some(rel), constraint, .. }) => format!("23514:new row for relation \\"{rel}\\" violates check constraint \\"{constraint}\\""),
        Err(CheckError::Violation { relation: None, constraint, .. }) => format!("23514:new row violates check constraint \\"{constraint}\\""),
        Err(CheckError::Partition { message, .. }) => format!("23514:{message}"),
        Err(CheckError::PartitionKey { error, .. }) => format!("{}:{}", error.code(), error.message()),
    }
}

fn main() {
    let ok_json = Json::parse(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, "{\\"a\\":1}").unwrap();
    assert_eq!(fmt(UnreadScalarsCheckInput { s: CheckValue::Value("a\\0b".to_owned()), k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(nulByte)});
    assert!(fmt(UnreadScalarsCheckInput { v: CheckValue::Value("abc".to_owned()), k: CheckValue::Value(-1), ..Default::default() }.validate()).starts_with("${tooLongCode}:"));
    assert!(fmt(UnreadScalarsCheckInput { c: CheckValue::Value(::pgsid::unwrap::circle(::pgsid::evaluator::checkruntime::CirclePayload { x: 0, y: 0, radius: -4616189618054758400, wire_known: true })), k: CheckValue::Value(-1), ..Default::default() }.validate()).starts_with("22P03:"));
    assert_eq!(fmt(UnreadScalarsCheckInput { s: CheckValue::Value("ok".to_owned()), j: CheckValue::Value(ok_json.clone()), v: CheckValue::Value("ab".to_owned()), c: CheckValue::Value(::pgsid::Circle::new(::pgsid::Point::new(1.0, 2.0), 3.0).unwrap()), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(kPos('unread_scalars'))});
    assert_eq!(fmt(UnreadScalarsCheckInput { k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(kPos('unread_scalars'))});
    let evals = UnreadScalarsCheckInput { s: CheckValue::Value("ok".to_owned()), j: CheckValue::Value(ok_json), v: CheckValue::Value("ab".to_owned()), c: CheckValue::Value(::pgsid::Circle::new(::pgsid::Point::new(1.0, 2.0), 3.0).unwrap()), k: CheckValue::Value(5) }.evaluate();
    assert_eq!(evals.len(), 1);
    assert_eq!(evals[0].constraint, "k_pos");
    assert_eq!(fmt(UnreadOrderCheckInput { s: CheckValue::Value("a\\0b".to_owned()), d: CheckValue::Value(sent_integer(-1)), k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(nulByte)});
    assert_eq!(fmt(UnreadOrderCheckInput { s: CheckValue::Value("ok".to_owned()), d: CheckValue::Value(sent_integer(-1)), t: CheckValue::Value("a\\0b".to_owned()), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(domainPos)});
    assert_eq!(fmt(UnreadOrderCheckInput { s: CheckValue::Value("ok".to_owned()), d: CheckValue::Value(Dpos::new(5).unwrap()), t: CheckValue::Value("a\\0b".to_owned()), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(nulByte)});
    assert_eq!(fmt(UnreadContainerCheckInput { xs: CheckValue::Value(PgArray::new(vec![Some(Dpos::new(1).unwrap()), Some(sent_integer(-1))]).unwrap()), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(kPos('unread_container'))});
    // An array of a value the domain refuses is not made, since the value is not.
    let made = Dpos::new(-1).unwrap_err();
    assert_eq!(format!("{}:{}", made.code(), made.message()), ${JSON.stringify(domainPos)});
    assert_eq!(fmt(UnreadContainerCheckInput { xs: CheckValue::Value(PgArray::new(vec![Some(Dpos::new(1).unwrap()), Some(Dpos::new(2).unwrap())]).unwrap()), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(kPos('unread_container'))});
    assert_eq!(fmt(UnreadNnDomCheckInput { x: CheckValue::Null, y: CheckValue::Value(NnDef::new(1)), k: CheckValue::Value(-1) }.validate()), ${JSON.stringify(domainNull)});
    assert_eq!(fmt(UnreadNnDomCheckInput { y: CheckValue::Value(NnDef::new(1)), k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(kPos('unread_nn_dom'))});
    assert_eq!(fmt(UnreadNnDomCheckInput { x: CheckValue::Value(NnInt::new(1)), k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(kPos('unread_nn_dom'))});
    assert_eq!(fmt(UnreadPartCheckInput { k: CheckValue::Value(99), note: CheckValue::Value("a\\0b".to_owned()), v: CheckValue::Value(1) }.validate()), ${JSON.stringify(nulByte)});
    assert_eq!(fmt(UnreadPartCheckInput { k: CheckValue::Value(1), note: CheckValue::Value("a\\0b".to_owned()), v: CheckValue::Value(-1) }.validate()), ${JSON.stringify(nulByte)});
    assert_eq!(fmt(UnreadPartCheckInput { k: CheckValue::Value(99), note: CheckValue::Value("ok".to_owned()), v: CheckValue::Value(1) }.validate()), ${JSON.stringify(noPart)});
    assert_eq!(fmt(RichDefaultsCheckInput { k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(kPos('rich_defaults'))});
    assert_eq!(fmt(MaybeNullDefaultCheckInput { k: CheckValue::Value(-1), ..Default::default() }.validate()), ${JSON.stringify(kPos('maybe_null_default'))});
    println!("ok");
}
`,
    )
    await writeFile(
      join(undeclaredRoot, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    let res = UnreadScalarsCheckInput { s: CheckValue::Value("é".to_owned()), k: CheckValue::Value(-1) }.validate();
    assert!(matches!(res, Err(CheckError::Violation { constraint: "k_pos", .. })), "non-ASCII under undeclared serverEncoding: {res:?}");
    println!("ok");
}
`,
    )
    for (const dir of [root, undeclaredRoot]) {
      const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
        cwd: join(dir, 'rust'),
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
      expect(result.stdout.trim()).toBe('ok')
    }
  },
  1_000_000,
)
