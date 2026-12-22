import { PGlite } from '@electric-sql/pglite'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'

const run = promisify(execFile)
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

// A DEFAULT partition alone at its level has no partition constraint in PostgreSQL
// (pg_get_partition_constraintdef returns NULL), yet tuple routing still routes every row through
// its parent to it (after evaluating any expression partition key).
const schema = `CREATE TABLE list_root (k integer, v integer, CONSTRAINT v_pos CHECK (v > 0)) PARTITION BY LIST (k);
CREATE TABLE list_def PARTITION OF list_root (v NOT NULL, CONSTRAINT v_small CHECK (v < 100)) DEFAULT;

CREATE TABLE range_root (k integer, v integer) PARTITION BY RANGE (k);
CREATE TABLE range_def PARTITION OF range_root (CONSTRAINT v_pos CHECK (v > 0)) DEFAULT;

CREATE TABLE expr_root (k integer, v integer) PARTITION BY LIST ((1 / k));
CREATE TABLE expr_def PARTITION OF expr_root (CONSTRAINT v_pos CHECK (v > 0)) DEFAULT;

CREATE TABLE nested_root (k integer, m integer, v integer) PARTITION BY LIST (k);
CREATE TABLE nested_def PARTITION OF nested_root DEFAULT PARTITION BY RANGE (m);
CREATE TABLE nested_leaf PARTITION OF nested_def (CONSTRAINT v_pos CHECK (v > 0)) FOR VALUES FROM (0) TO (10);
`

const queries = `-- name: InsertListRoot :exec
INSERT INTO list_root (k, v) VALUES (@k, @v);

-- name: InsertRangeRoot :exec
INSERT INTO range_root (k, v) VALUES (@k, @v);

-- name: InsertExprRoot :exec
INSERT INTO expr_root (k, v) VALUES (@k, @v);

-- name: InsertNestedRoot :exec
INSERT INTO nested_root (k, m, v) VALUES (@k, @m, @v);
`

it('routes through a sole DEFAULT partition at its level in TypeScript, Go and Rust matching live PGlite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-default-only-partition-'))
  const db = await PGlite.create()
  try {
    await db.exec(schema)
    const server = async (sql: string, params: unknown[]) => {
      await db.exec('BEGIN')
      try {
        return await db.query(sql, params).then(
          () => 'ok',
          (error: { code: string; message: string }) => `${error.code}:${error.message}`,
        )
      } finally {
        await db.exec('ROLLBACK')
      }
    }

    const pgExpected = {
      list_ok: await server('INSERT INTO list_root (k, v) VALUES ($1, $2)', [42, 10]),
      list_null_key_violates_leaf: await server('INSERT INTO list_root (k, v) VALUES ($1, $2)', [
        null,
        200,
      ]),
      list_null_v: await server('INSERT INTO list_root (k, v) VALUES ($1, $2)', [1, null]),
      list_parent_check: await server('INSERT INTO list_root (k, v) VALUES ($1, $2)', [1, -1]),
      range_null_key_violates: await server('INSERT INTO range_root (k, v) VALUES ($1, $2)', [
        null,
        -1,
      ]),
      range_ok: await server('INSERT INTO range_root (k, v) VALUES ($1, $2)', [5, 1]),
      expr_key_fails: await server('INSERT INTO expr_root (k, v) VALUES ($1, $2)', [0, -1]),
      expr_check_fails: await server('INSERT INTO expr_root (k, v) VALUES ($1, $2)', [1, -1]),
      nested_leaf_check: await server(
        'INSERT INTO nested_root (k, m, v) VALUES ($1, $2, $3)',
        [99, 5, -1],
      ),
      nested_no_subpartition: await server(
        'INSERT INTO nested_root (k, m, v) VALUES ($1, $2, $3)',
        [99, 20, 5],
      ),
    }

    expect(pgExpected).toEqual({
      list_ok: 'ok',
      list_null_key_violates_leaf:
        '23514:new row for relation "list_def" violates check constraint "v_small"',
      list_null_v:
        '23502:null value in column "v" of relation "list_def" violates not-null constraint',
      list_parent_check: '23514:new row for relation "list_def" violates check constraint "v_pos"',
      range_null_key_violates:
        '23514:new row for relation "range_def" violates check constraint "v_pos"',
      range_ok: 'ok',
      expr_key_fails: '22012:division by zero',
      expr_check_fails: '23514:new row for relation "expr_def" violates check constraint "v_pos"',
      nested_leaf_check:
        '23514:new row for relation "nested_leaf" violates check constraint "v_pos"',
      nested_no_subpartition: '23514:no partition of relation "nested_def" found for row',
    })

    await mkdir(join(root, 'queries'), { recursive: true })
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries', 'ops.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema:
        outDir: generated/ts/schema
      queries:
        out:
          queries:
            types: generated/ts/types
            runtime: generated/ts/runtime
    go:
      schema:
        outDir: generated/go/schema
      queries:
        out:
          queries: generated/go/queries
    rust:
      schema:
        outDir: rust/src/db
`,
    )
    await writeGoModule(root, 'example.com/default-only-partition')
    await writeRustCrate(join(root, 'rust'), 'default-only-partition')
    const built = await buildProject({
      baseDirectory: root,
      settings: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
    })
    expect(built.state.diagnostics).toEqual([])

    // 1. TypeScript queries (all failures rejected unsent with exact PostgreSQL messages!).
    const loadQuery = async (file: string, fn: string) =>
      (
        (await import(join(root, `generated/ts/runtime/ops/${file}.ts`))) as Record<
          string,
          (
            db: unknown,
            params: Record<string, unknown>,
          ) => Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
        >
      )[fn]!

    const probeTs = async (file: string, fn: string, params: Record<string, unknown>) => {
      let sent = 0
      const mockDb = {
        async queryText() {
          sent++
          return { rows: [], rowCount: 1 }
        },
      }
      const res = await (await loadQuery(file, fn))(mockDb, params)
      return {
        sent,
        outcome: res.ok ? 'ok' : `${res.error?.code}:${res.error?.message}`,
      }
    }

    const tsQueries = {
      list_ok: await probeTs('InsertListRoot', 'insertListRoot', { k: 42, v: 10 }),
      list_null_key_violates_leaf: await probeTs('InsertListRoot', 'insertListRoot', {
        k: null,
        v: 200,
      }),
      list_null_v: await probeTs('InsertListRoot', 'insertListRoot', { k: 1, v: null }),
      list_parent_check: await probeTs('InsertListRoot', 'insertListRoot', { k: 1, v: -1 }),
      range_null_key_violates: await probeTs('InsertRangeRoot', 'insertRangeRoot', {
        k: null,
        v: -1,
      }),
      range_ok: await probeTs('InsertRangeRoot', 'insertRangeRoot', { k: 5, v: 1 }),
      expr_key_fails: await probeTs('InsertExprRoot', 'insertExprRoot', { k: 0, v: -1 }),
      expr_check_fails: await probeTs('InsertExprRoot', 'insertExprRoot', { k: 1, v: -1 }),
      nested_leaf_check: await probeTs('InsertNestedRoot', 'insertNestedRoot', {
        k: 99,
        m: 5,
        v: -1,
      }),
      nested_no_subpartition: await probeTs('InsertNestedRoot', 'insertNestedRoot', {
        k: 99,
        m: 20,
        v: 5,
      }),
    }
    for (const [name, expected] of Object.entries(pgExpected)) {
      const actual = tsQueries[name as keyof typeof tsQueries]
      expect(actual.outcome, `TS ${name}`).toBe(expected)
      expect(actual.sent, `TS ${name} sent`).toBe(expected === 'ok' ? 1 : 0)
    }

    // 2. Go queries (all failures rejected unsent with exact PostgreSQL messages!).
    const goOut = join(root, 'go-out.json')
    await writeFile(
      join(root, 'generated/go/queries/ops/default_part_test.go'),
      `package ops
import (
  "context"
  "encoding/json"
  "errors"
  "os"
  "testing"
  "github.com/jackc/pgx/v5"
  "github.com/jackc/pgx/v5/pgconn"
  pgsid "github.com/racinette/pgsid/go"
)
type fakeExec struct { sent int }
func (f *fakeExec) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
  f.sent++
  return pgconn.CommandTag{}, nil
}
func (f *fakeExec) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) { return nil, nil }
func (f *fakeExec) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row { return nil }

func describe(sent int, err error) map[string]any {
  if err == nil { return map[string]any{"sent": sent, "outcome": "ok"} }
  var checkErr *pgsid.CheckViolation
  var nnErr *pgsid.NotNullViolation
  var partErr *pgsid.CheckPartitionFailure
  var sqlErr *pgsid.SQLError
  switch {
  case errors.As(err, &checkErr):
    return map[string]any{"sent": sent, "outcome": checkErr.SQLState() + ":" + checkErr.Error()}
  case errors.As(err, &nnErr):
    return map[string]any{"sent": sent, "outcome": nnErr.SQLState() + ":" + nnErr.Error()}
  case errors.As(err, &partErr):
    return map[string]any{"sent": sent, "outcome": partErr.SQLState() + ":" + partErr.Error()}
  case errors.As(err, &sqlErr):
    return map[string]any{"sent": sent, "outcome": sqlErr.SQLState() + ":" + sqlErr.Message()}
  default:
    return map[string]any{"sent": sent, "outcome": err.Error()}
  }
}

func i32(v int32) *int32 { return &v }

func TestDefaultOnlyPartition(t *testing.T) {
  run := func(fn func(*Queries) error) map[string]any {
    exec := &fakeExec{}
    return describe(exec.sent, fn(New(exec)))
  }
  out := map[string]any{
    "list_ok": run(func(q *Queries) error { return q.InsertListRoot(context.Background(), InsertListRootParams{K: pgsid.NullFromPtr(i32(42)), V: pgsid.NullFromPtr(i32(10))}) }),
    "list_null_key_violates_leaf": run(func(q *Queries) error { return q.InsertListRoot(context.Background(), InsertListRootParams{K: pgsid.Null[int32]{}, V: pgsid.NullFromPtr(i32(200))}) }),
    "list_null_v": run(func(q *Queries) error { return q.InsertListRoot(context.Background(), InsertListRootParams{K: pgsid.NullFromPtr(i32(1)), V: pgsid.Null[int32]{}}) }),
    "list_parent_check": run(func(q *Queries) error { return q.InsertListRoot(context.Background(), InsertListRootParams{K: pgsid.NullFromPtr(i32(1)), V: pgsid.NullFromPtr(i32(-1))}) }),
    "range_null_key_violates": run(func(q *Queries) error { return q.InsertRangeRoot(context.Background(), InsertRangeRootParams{K: pgsid.Null[int32]{}, V: pgsid.NullFromPtr(i32(-1))}) }),
    "range_ok": run(func(q *Queries) error { return q.InsertRangeRoot(context.Background(), InsertRangeRootParams{K: pgsid.NullFromPtr(i32(5)), V: pgsid.NullFromPtr(i32(1))}) }),
    "expr_key_fails": run(func(q *Queries) error { return q.InsertExprRoot(context.Background(), InsertExprRootParams{K: pgsid.NullFromPtr(i32(0)), V: pgsid.NullFromPtr(i32(-1))}) }),
    "expr_check_fails": run(func(q *Queries) error { return q.InsertExprRoot(context.Background(), InsertExprRootParams{K: pgsid.NullFromPtr(i32(1)), V: pgsid.NullFromPtr(i32(-1))}) }),
    "nested_leaf_check": run(func(q *Queries) error { return q.InsertNestedRoot(context.Background(), InsertNestedRootParams{K: pgsid.NullFromPtr(i32(99)), M: pgsid.NullFromPtr(i32(5)), V: pgsid.NullFromPtr(i32(-1))}) }),
    "nested_no_subpartition": run(func(q *Queries) error { return q.InsertNestedRoot(context.Background(), InsertNestedRootParams{K: pgsid.NullFromPtr(i32(99)), M: pgsid.NullFromPtr(i32(20)), V: pgsid.NullFromPtr(i32(5))}) }),
  }
  encoded, _ := json.Marshal(out)
  if err := os.WriteFile(os.Getenv("DEF_OUT"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
    )
    await run('go', ['test', '-count=1', '-mod=readonly', './generated/go/queries/ops/'], {
      cwd: root,
      env: { ...process.env, GOTOOLCHAIN: 'local', DEF_OUT: goOut },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    const goQueries = JSON.parse(await readFile(goOut, 'utf8')) as Record<
      string,
      { sent: number; outcome: string }
    >
    for (const [name, expected] of Object.entries(pgExpected)) {
      const actual = goQueries[name]!
      expect(actual.outcome, `Go ${name}`).toBe(expected)
      expect(actual.sent, `Go ${name} sent`).toBe(expected === 'ok' ? 1 : 0)
    }

    // 3. Rust validators.
    if (cargoAvailable) {
      await writeFile(
        join(root, 'rust/src/main.rs'),
        `mod db;
use db::pgsid::*;
use db::public::*;

fn fmt(res: Result<(), CheckError>) -> String {
    match res {
        Ok(()) => "ok".to_owned(),
        Err(ref err) => {
            let code = match err {
                CheckError::Violation { .. }
                | CheckError::DomainViolation { .. }
                | CheckError::Partition { .. } => "23514",
                CheckError::NotNull { error, .. }
                | CheckError::Evaluation { error, .. }
                | CheckError::PartitionKey { error, .. } => error.code(),
            };
            format!("{code}:{err}")
        }
    }
}

fn main() {
    println!("list_ok {}", fmt(ListRootCheckInput { v: CheckValue::Value(10), ..Default::default() }.validate()));
    println!("list_null_key_violates_leaf {}", fmt(ListRootCheckInput { v: CheckValue::Value(200), ..Default::default() }.validate()));
    println!("list_null_v {}", fmt(ListRootCheckInput { v: CheckValue::Null, ..Default::default() }.validate()));
    println!("list_parent_check {}", fmt(ListRootCheckInput { v: CheckValue::Value(-1), ..Default::default() }.validate()));
    println!("range_null_key_violates {}", fmt(RangeRootCheckInput { v: CheckValue::Value(-1), ..Default::default() }.validate()));
    println!("range_ok {}", fmt(RangeRootCheckInput { v: CheckValue::Value(1), ..Default::default() }.validate()));
    println!("expr_key_fails {}", fmt(ExprRootCheckInput { k: CheckValue::Value(0), v: CheckValue::Value(-1) }.validate()));
    println!("expr_check_fails {}", fmt(ExprRootCheckInput { k: CheckValue::Value(1), v: CheckValue::Value(-1) }.validate()));
    println!("nested_leaf_check {}", fmt(NestedRootCheckInput { m: CheckValue::Value(5), v: CheckValue::Value(-1), ..Default::default() }.validate()));
    println!("nested_no_subpartition {}", fmt(NestedRootCheckInput { m: CheckValue::Value(20), v: CheckValue::Value(5), ..Default::default() }.validate()));
}
`,
      )
      const rustOut = await run(cargo, ['run', '--offline', '--quiet'], {
        cwd: join(root, 'rust'),
        env: {
          ...process.env,
          CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
      })
      const rustActual: Record<string, string> = {}
      for (const line of rustOut.stdout.trim().split('\n')) {
        const space = line.indexOf(' ')
        rustActual[line.slice(0, space)] = line.slice(space + 1)
      }
      expect(rustActual).toEqual(pgExpected)
    }
  } finally {
    await db.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)
