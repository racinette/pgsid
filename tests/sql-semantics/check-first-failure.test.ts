import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { z } from 'zod/v4'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The server checks a row's checks in order and stops at the first that fails: a domain column's
// as it reads the value, then the table's by name, each row of a statement in turn. Where a check
// only the database decides comes first, validators skip the undecided check and still report any
// later definite failure (and queries reject unsent when a later row or check definitely fails).
// A row whose partition its key leaves undecided may land in any partition the key allows: its
// outcome is decided only where every such partition gives the same. Text beyond ASCII converts to
// a server encoding not known to be UTF8 as that encoding decides, which a check reading it names.
// The server reads every value given before the table's checks run, so a value whose reading
// fails rejects the row even past a check only the database decides.
const schema = `CREATE DOMAIN dyn AS text CONSTRAINT dyn_not_user CHECK (VALUE <> current_user);
CREATE TABLE w (t text, n integer,
  CONSTRAINT a_not_user CHECK (t <> current_user), CONSTRAINT b_positive CHECK (n > 0));
CREATE TABLE dw (d dyn, n integer CONSTRAINT dw_positive CHECK (n > 0));
CREATE TABLE p (k integer, v integer, CONSTRAINT parent_positive CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE p1 PARTITION OF p (CONSTRAINT a_not_seven CHECK (v <> -7)) FOR VALUES IN (1);
CREATE TABLE p2 PARTITION OF p FOR VALUES IN (2);
CREATE TABLE pd PARTITION OF p DEFAULT;
CREATE TABLE x (s text CONSTRAINT s_short CHECK (length(s) < 3));
CREATE TABLE r (t text, u text,
  CONSTRAINT a_not_user CHECK (t <> current_user), CONSTRAINT b_short CHECK (length(u) < 3));
CREATE TABLE users (
  email text NOT NULL CONSTRAINT a_email_at CHECK (email LIKE '%@%'),
  age integer CONSTRAINT b_age_adult CHECK (age >= 18)
);
`
const queries = `-- name: InsertW :exec
INSERT INTO w (t, n) VALUES (@t, @n);

-- name: InsertTwoW :exec
INSERT INTO w (t, n) VALUES (@t1, @n1), (@t2, @n2);

-- name: InsertTwoX :exec
INSERT INTO x (s) VALUES (@s1), (@s2);
`

let root: string
let db: PGlite

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-first-failure-'))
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
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-first-failure')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-first-failure')
  const built = await buildProject({ baseDirectory: root, settings: { clientEncoding: 'UTF8' } })
  // The check left to the server is reported for each of the targets whose domains have constructors.
  const left = expect.objectContaining({
    code: 'unchecked-domain',
    severity: 'info',
    message:
      'Domain public.dyn has no constructor, since its check "dyn_not_user" is left to the server: only the database or the session decides it. A query can make its value by a cast, such as $1::text::public.dyn',
  })
  expect(built.state.diagnostics.map(({ diagnostic }) => diagnostic)).toEqual([left, left, left])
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

it('the server fails a row at its first failing check, wherever its partition puts it', async () => {
  expect(await server('INSERT INTO w VALUES ($1, $2)', ['postgres', 0])).toBe(
    'new row for relation "w" violates check constraint "a_not_user"',
  )
  expect(await server('INSERT INTO dw VALUES ($1, $2)', ['postgres', 0])).toBe(
    'value for domain dyn violates check constraint "dyn_not_user"',
  )
  expect(await server('INSERT INTO w VALUES ($1, $2), ($3, $4)', ['postgres', 1, 'x', 0])).toBe(
    'new row for relation "w" violates check constraint "a_not_user"',
  )
  // A row with -7 fails a check of one partition's own where it lands there, another elsewhere.
  expect(await server('INSERT INTO p VALUES (1, -7)', [])).toBe(
    'new row for relation "p1" violates check constraint "a_not_seven"',
  )
  expect(await server('INSERT INTO p VALUES (2, -7)', [])).toBe(
    'new row for relation "p2" violates check constraint "parent_positive"',
  )
  expect(await server('INSERT INTO p VALUES (1, -1)', [])).toBe(
    'new row for relation "p1" violates check constraint "parent_positive"',
  )
  expect(await server('INSERT INTO p VALUES (3, -1)', [])).toBe(
    'new row for relation "pd" violates check constraint "parent_positive"',
  )
  expect(await server('INSERT INTO x VALUES ($1)', ['éééé'])).toBe(
    'new row for relation "x" violates check constraint "s_short"',
  )
  expect(await server('INSERT INTO r VALUES ($1, $2)', ['postgres', 'a\0b'])).toBe(
    'invalid byte sequence for encoding "UTF8": 0x00',
  )
})

type Validation = {
  ok: boolean
  error?: { kind: string; constraint?: string; relation?: string | null; owner?: string }
}

it('skips undecided checks in TypeScript to report definite failures, and refines zod alike', async () => {
  const checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as Record<
    string,
    (row: object) => Validation
  >
  const zod = (await import(join(root, 'generated/schema/public/zod.ts'))) as Record<
    string,
    (schema: unknown) => { safeParse(value: unknown): { success: boolean } }
  >
  // A check only the database decides ahead of a false one, in the table and in a domain column,
  // is skipped so the later definite failure is reported.
  expect(checks['validatePublicWChecks']!({ t: 'postgres', n: 0 })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.w', constraint: 'b_positive', relation: 'w' },
  })
  expect(checks['validatePublicWChecks']!({ n: 0 })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.w', constraint: 'b_positive', relation: 'w' },
  })
  expect(checks['validatePublicDwChecks']!({ d: 'postgres', n: 0 })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.dw', constraint: 'dw_positive', relation: 'dw' },
  })
  const shape = z.object({ t: z.string(), n: z.number() })
  expect(zod['withWChecks']!(shape).safeParse({ t: 'postgres', n: 0 }).success).toBe(false)
  // An omitted NOT NULL column whose check sorts earlier does not hide a later check violation.
  expect(checks['validatePublicUsersChecks']!({ age: 12 })).toEqual({
    ok: false,
    error: {
      kind: 'violation',
      owner: 'public.users',
      constraint: 'b_age_adult',
      relation: 'users',
    },
  })
  // A partition's own check first where the row may land there, the shared one first elsewhere.
  expect(checks['validatePublicPChecks']!({ v: -7 })).toEqual({ ok: true, value: undefined })
  expect(checks['validatePublicPChecks']!({ v: -1 })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.p', constraint: 'parent_positive', relation: null },
  })
  expect(checks['validatePublicPChecks']!({ v: 1 })).toEqual({ ok: true, value: undefined })
  // Text beyond ASCII under a server encoding not known to be UTF8.
  expect(checks['validatePublicXChecks']!({ s: 'éééé' })).toEqual({ ok: true, value: undefined })
  const evaluated = (
    checks['evaluatePublicXChecks'] as unknown as (row: object) => {
      ok: true
      value: { result: { ok: false; error: { kind: string; waits: string[]; message: string } } }[]
    }
  )({ s: 'é' })
  expect(evaluated.value[0]!.result.error).toEqual({
    kind: 'database',
    waits: ['serverEncoding'],
    message:
      'How the server converts the text given for s depends on the server encoding, which is not known to be UTF8.',
  })
  expect(checks['validatePublicXChecks']!({ s: 'abcd' })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.x', constraint: 's_short', relation: 'x' },
  })
  // A value whose reading fails, past a check only the database decides.
  expect(checks['validatePublicRChecks']!({ t: 'postgres', u: 'a\0b' })).toMatchObject({
    ok: false,
    error: {
      kind: 'evaluation',
      constraint: 'b_short',
      read: 'u',
      error: {
        kind: 'sql',
        code: '22021',
        message: 'invalid byte sequence for encoding "UTF8": 0x00',
      },
    },
  })
  expect(checks['validatePublicRChecks']!({ t: 'postgres', u: 'abcd' })).toEqual({
    ok: false,
    error: { kind: 'violation', owner: 'public.r', constraint: 'b_short', relation: 'r' },
  })
  const refused = zod['withRChecks']!(z.object({ t: z.string(), u: z.string() })).safeParse({
    t: 'postgres',
    u: 'a\0b',
  }) as { success: boolean; error?: { issues: { message: string }[] } }
  expect(refused.error?.issues.map((issue) => issue.message)).toEqual([
    'invalid byte sequence for encoding "UTF8": 0x00',
  ])
})

it('rejects a TypeScript statement unsent when a later row definitely fails past an undecided check', async () => {
  const { fromPglite } = (await import(typescriptRuntimeModule('queryable'))) as {
    fromPglite(db: PGlite): {
      queryText(sql: string, values: readonly (string | null)[]): Promise<unknown>
    }
  }
  const text = fromPglite(db)
  type Query = (
    db: unknown,
    params: object,
  ) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
  const { insertTwoW } = (await import(join(root, 'generated/runtime/rows/InsertTwoW.ts'))) as {
    insertTwoW: Query
  }
  const { insertTwoX } = (await import(join(root, 'generated/runtime/rows/InsertTwoX.ts'))) as {
    insertTwoX: Query
  }
  const run = async (params: object, query: Query = insertTwoW) => {
    let calls = 0
    await db.exec('BEGIN')
    try {
      const result = await query(
        {
          queryText: (sql: string, values: readonly (string | null)[]) => {
            calls++
            return text.queryText(sql, values)
          },
        },
        params,
      )
      return [result.ok ? 'accepted' : result.error!.message, calls]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  expect(await run({ t1: 'postgres', n1: 1, t2: 'x', n2: 0 })).toEqual([
    'new row for relation "w" violates check constraint "b_positive"',
    0,
  ])
  // When no row definitely fails, an undecided check is sent to the server.
  expect(await run({ t1: 'postgres', n1: 1, t2: 'x', n2: 1 })).toEqual([
    'new row for relation "w" violates check constraint "a_not_user"',
    1,
  ])
  // Rows whose checks are decided are rejected unsent, in order.
  expect(await run({ s1: 'ab', s2: 'abcd' }, insertTwoX)).toEqual([
    'new row for relation "x" violates check constraint "s_short"',
    0,
  ])
  expect(await run({ s1: 'ab', s2: 'ab' }, insertTwoX)).toEqual(['accepted', 1])
})

const goValidators = `package public

import (
	"errors"
	"testing"

	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func TestFirstFailure(t *testing.T) {
	if violation, ok := ValidatePublicWChecks(PublicWCheckInput{T: pgsid.KnownCheckValue("postgres"), N: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "b_positive" {
		t.Errorf("a false check after an undecided one: %v", violation)
	}
	if violation, ok := ValidatePublicDwChecks(PublicDwCheckInput{D: pgsid.KnownCheckValue(pgsidtest.SentText[Dyn]("postgres")), N: pgsid.KnownCheckValue(int32(0))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "dw_positive" {
		t.Errorf("a table check after an undecided domain check: %v", violation)
	}
	if violation, ok := ValidatePublicUsersChecks(PublicUsersCheckInput{Age: pgsid.KnownCheckValue(int32(12))}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "b_age_adult" {
		t.Errorf("a false check after an omitted NOT NULL column: %v", violation)
	}
	if failure := ValidatePublicPChecks(PublicPCheckInput{V: pgsid.KnownCheckValue(int32(-7))}); failure != nil {
		t.Errorf("partitions failing different checks: %v", failure)
	}
	shared, ok := ValidatePublicPChecks(PublicPCheckInput{V: pgsid.KnownCheckValue(int32(-1))}).(*pgsid.CheckViolation)
	if !ok || shared.Named() || shared.Constraint() != "parent_positive" || shared.Owner() != "public.p" {
		t.Errorf("partitions failing the shared check: %v", shared)
	}
	if failure := ValidatePublicXChecks(PublicXCheckInput{S: pgsid.KnownCheckValue("éééé")}); failure != nil {
		t.Errorf("text the server encoding decides: %v", failure)
	}
	checks, err := EvaluatePublicXChecks(PublicXCheckInput{S: pgsid.KnownCheckValue("é")})
	if err != nil || len(checks) != 1 {
		t.Fatalf("evaluating text the server encoding decides: %v %v", checks, err)
	}
	_, failure := checks[0].Result()
	undecided, ok := failure.(*pgsid.UndecidedDatabase)
	if !ok || undecided.Reason() != "How the server converts the text given for s depends on the server encoding, which is not known to be UTF8." || len(undecided.Waits()) != 1 || undecided.Waits()[0] != "serverEncoding" {
		t.Errorf("text the server encoding decides: %v", failure)
	}
	if violation, ok := ValidatePublicXChecks(PublicXCheckInput{S: pgsid.KnownCheckValue("abcd")}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "s_short" {
		t.Errorf("ASCII text: %v", violation)
	}
	refused := ValidatePublicRChecks(PublicRCheckInput{T: pgsid.KnownCheckValue("postgres"), U: pgsid.KnownCheckValue("a\\x00b")})
	evaluation, ok := refused.(*pgsid.CheckEvaluationFailure)
	var sql *pgsid.SQLError
	if !ok || evaluation.Constraint() != "b_short" || !errors.As(refused, &sql) || sql.SQLState() != "22021" || sql.Message() != "invalid byte sequence for encoding \\"UTF8\\": 0x00" {
		t.Errorf("a reading that fails past an undecided check: %v", refused)
	}
	if violation, ok := ValidatePublicRChecks(PublicRCheckInput{T: pgsid.KnownCheckValue("postgres"), U: pgsid.KnownCheckValue("abcd")}).(*pgsid.CheckViolation); !ok || violation.Constraint() != "b_short" {
		t.Errorf("a false check past an undecided one: %v", violation)
	}
}
`

const goQueries = `package rows

import (
	pgsid "github.com/racinette/pgsid/go"
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	pgsidpgx "example.com/pgsid-check-first-failure/generated/go/queries/pgsid/pgx"
)

type recordingDB struct {
	pgsidpgx.DBTX
	calls int
}

func (db *recordingDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	db.calls++
	return pgconn.NewCommandTag("INSERT 0 1"), nil
}

func pointer[T any](value T) *T { return &value }

func TestRows(t *testing.T) {
	db := &recordingDB{}
	if err := New(db).InsertTwoW(context.Background(), InsertTwoWParams{T1: pgsid.NullFromPtr(pointer("postgres")), N1: pgsid.NullFromPtr(pointer(int32(1))), T2: pgsid.NullFromPtr(pointer("x")), N2: pgsid.NullFromPtr(pointer(int32(0)))}); err == nil || err.Error() != "new row for relation \\"w\\" violates check constraint \\"b_positive\\"" || db.calls != 0 {
		t.Errorf("a later row's false check after an undecided one: %v, sent %d", err, db.calls)
	}
	db = &recordingDB{}
	if err := New(db).InsertTwoW(context.Background(), InsertTwoWParams{T1: pgsid.NullFromPtr(pointer("postgres")), N1: pgsid.NullFromPtr(pointer(int32(1))), T2: pgsid.NullFromPtr(pointer("x")), N2: pgsid.NullFromPtr(pointer(int32(1)))}); err != nil || db.calls != 1 {
		t.Errorf("only undecided check: %v, sent %d", err, db.calls)
	}
	db = &recordingDB{}
	err := New(db).InsertTwoX(context.Background(), InsertTwoXParams{S1: pgsid.NullFromPtr(pointer("ab")), S2: pgsid.NullFromPtr(pointer("abcd"))})
	if err == nil || err.Error() != "new row for relation \\"x\\" violates check constraint \\"s_short\\"" || db.calls != 0 {
		t.Errorf("decided rows: %v, sent %d", err, db.calls)
	}
}
`

it('skips undecided checks in Go to report definite failures, in validators and queries', async () => {
  await writeFile(join(root, 'generated/go/schema/public/first_failure_test.go'), goValidators)
  await writeFile(join(root, 'generated/go/queries/rows/first_failure_test.go'), goQueries)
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
  'skips undecided checks in Rust to report definite failures',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;
${rustDecoded}
fn main() {
    // A check reading only the session's state reads no column here; skipping it reports b_positive.
    let undecided = WCheckInput { n: CheckValue::Value(0), ..Default::default() }.validate();
    assert!(matches!(undecided, Err(CheckError::Violation { constraint: "b_positive", .. })), "a false check after an undecided one: {undecided:?}");
    let domain = DwCheckInput { d: CheckValue::Value(sent_text::<Dyn>("postgres")), n: CheckValue::Value(0) }.validate();
    assert!(matches!(domain, Err(CheckError::Violation { constraint: "dw_positive", .. })), "a table check after an undecided domain check: {domain:?}");
    let users = UsersCheckInput { age: CheckValue::Value(12), ..Default::default() }.validate();
    assert!(matches!(users, Err(CheckError::Violation { constraint: "b_age_adult", .. })), "a false check after an omitted NOT NULL column: {users:?}");
    let differing = PCheckInput { v: CheckValue::Value(-7), ..Default::default() }.validate();
    assert!(differing.is_ok(), "partitions failing different checks: {differing:?}");
    let shared = PCheckInput { v: CheckValue::Value(-1), ..Default::default() }.validate();
    assert!(
        matches!(shared, Err(CheckError::Violation { relation: None, owner: "public.p", constraint: "parent_positive" })),
        "partitions failing the shared check: {shared:?}"
    );
    let text = XCheckInput { s: CheckValue::Value("éééé".to_owned()) }.validate();
    assert!(text.is_ok(), "text the server encoding decides: {text:?}");
    let evaluated = XCheckInput { s: CheckValue::Value("é".to_owned()) }.evaluate();
    assert_eq!(
        evaluated[0].result,
        Err(CheckFailure::Database {
            waits: vec!["serverEncoding".to_owned()],
            reason: "How the server converts the text given for s depends on the server encoding, which is not known to be UTF8.".to_owned(),
        })
    );
    let ascii = XCheckInput { s: CheckValue::Value("abcd".to_owned()) }.validate();
    assert!(matches!(ascii, Err(CheckError::Violation { constraint: "s_short", .. })), "ASCII text: {ascii:?}");
    // A value whose reading fails, past a check only the database decides.
    let refused = RCheckInput { u: CheckValue::Value("a\\0b".to_owned()), ..Default::default() }.validate();
    assert!(
        matches!(&refused, Err(CheckError::Evaluation { constraint: "b_short", error, .. }) if error.code() == "22021" && error.message() == "invalid byte sequence for encoding \\"UTF8\\": 0x00"),
        "a reading that fails past an undecided check: {refused:?}"
    );
    let past = RCheckInput { u: CheckValue::Value("abcd".to_owned()), ..Default::default() }.validate();
    assert!(matches!(past, Err(CheckError::Violation { constraint: "b_short", .. })), "a false check past an undecided one: {past:?}");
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
