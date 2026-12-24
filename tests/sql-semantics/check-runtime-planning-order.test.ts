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
import { arrayOf } from '../support/typescript-arrays.js'
import { goSettings } from '../support/expression-settings.js'

const run = promisify(execFile)
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

// Checks whose planning-time constants are computed only at run time (here, a closed collation
// comparison inside a division that PostgreSQL folds at planning time, left undecided without a
// declared defaultCollation). The server plans every check in name order (tables) or before reading
// VALUE (domains) ahead of any check's verdict.
const schema = `CREATE DOMAIN d_plan AS text NOT NULL
  CONSTRAINT a_len CHECK (length(VALUE) > 0)
  CONSTRAINT z_plan CHECK (CASE WHEN length(VALUE) > 0 THEN true ELSE 1 / ('a' < 'B')::int = 1 END);

CREATE TABLE t_db (
  n integer,
  t text,
  CONSTRAINT a_pos CHECK (n > 0),
  CONSTRAINT z_plan CHECK (length(t) > 0 AND CASE WHEN n > 0 THEN true ELSE 1 / ('a' < 'B')::int = 1 END)
);

CREATE TABLE t_order (
  n integer,
  CONSTRAINT a_pos CHECK (n > 0),
  CONSTRAINT b_plan CHECK (CASE WHEN n > 0 THEN true ELSE 1 / ('a' < 'B')::int = 1 END),
  CONSTRAINT c_fail CHECK (n > 1 / 0)
);

CREATE TABLE t_arr (
  items d_plan[],
  CONSTRAINT arr_nonempty CHECK (cardinality(items) > 0)
);

CREATE TABLE p_root (k integer, n integer) PARTITION BY LIST (k);
CREATE TABLE p_one PARTITION OF p_root (
  CONSTRAINT a_pos CHECK (n > 0),
  CONSTRAINT z_plan CHECK (CASE WHEN n > 0 THEN true ELSE 1 / ('a' < 'B')::int = 1 END)
) FOR VALUES IN (1);
`

const queries = `-- name: InsertTDb :exec
INSERT INTO t_db (n, t) VALUES (@n, @t);

-- name: InsertTOrder :exec
INSERT INTO t_order (n) VALUES (@n);

-- name: InsertTArr :exec
INSERT INTO t_arr (items) VALUES (@items);

-- name: InsertPRoot :exec
INSERT INTO p_root (k, n) VALUES (@k, @n);
`

it('evaluates runtime planning-time constants at the planning position in TypeScript, Go and Rust', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-planning-order-'))
  const db = await PGlite.create()
  try {
    await db.exec(schema)
    // Verify live PostgreSQL fails z_plan at planning time (22012) ahead of a_pos (23514),
    // and fails reading t (22021) ahead of planning z_plan.
    const pgError = async (sql: string, params: unknown[]) =>
      db.query(sql, params).then(
        () => 'ok',
        (error: { code: string; message: string }) => `${error.code}:${error.message}`,
      )
    expect(await pgError('INSERT INTO t_db (n, t) VALUES ($1, $2)', [-1, 'ok'])).toBe(
      '22012:division by zero',
    )
    expect(await pgError('INSERT INTO t_db (n, t) VALUES ($1, $2)', [-1, 'a\x00b'])).toBe(
      '22021:invalid byte sequence for encoding "UTF8": 0x00',
    )
    expect(await pgError('INSERT INTO p_root (k, n) VALUES ($1, $2)', [1, -1])).toBe(
      '22012:division by zero',
    )
    expect(await pgError('INSERT INTO t_arr (items) VALUES ($1)', ['{NULL}'])).toBe(
      '22012:division by zero',
    )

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
    await writeGoModule(root, 'example.com/runtime-planning-order')
    await writeRustCrate(join(root, 'rust'), 'runtime-planning-order')
    const built = await buildProject({ baseDirectory: root, settings: { clientEncoding: 'UTF8' } })
    expect(built.state.diagnostics).toEqual([])

    // 1. TypeScript validators and queries.
    const tsChecks = (await import(join(root, 'generated/ts/schema/public/checks.ts'))) as Record<
      string,
      (...args: unknown[]) => unknown
    >
    const evalNames = (res: {
      ok: boolean
      value: {
        constraint: string
        result: { ok: boolean; error?: { kind: string; code?: string; message?: string } }
      }[]
    }) => {
      expect(res.ok).toBe(true)
      return res.value.map((e) =>
        e.result.ok
          ? `${e.constraint}:ok`
          : e.result.error!.kind === 'sql'
            ? `${e.constraint}:sql:${e.result.error!.code}`
            : `${e.constraint}:${e.result.error!.kind}`,
      )
    }

    // Table t_db: z_plan's undecided planning precedes a_pos in evaluations, and is skipped in validate.
    const tDbValid = tsChecks.evaluatePublicTDbChecks!({ n: -1, t: 'ok' }) as never
    expect(evalNames(tDbValid)).toEqual(['z_plan:database', 'a_pos:ok'])
    expect(tsChecks.validatePublicTDbChecks!({ n: -1, t: 'ok' })).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'a_pos' },
    })

    // Table t_db with bad input t: reading t (22021) precedes planning z_plan.
    const tDbBadText = tsChecks.evaluatePublicTDbChecks!({ n: -1, t: 'a\x00b' }) as never
    expect(evalNames(tDbBadText)).toEqual(['z_plan:sql:22021', 'a_pos:ok'])
    expect(tsChecks.validatePublicTDbChecks!({ n: -1, t: 'a\x00b' })).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', error: { code: '22021' } },
    })

    // Table t_db with omitted t: z_plan fails/defers at planning without blaming omitted t.
    const tDbOmitted = tsChecks.evaluatePublicTDbChecks!({ n: -1 }) as {
      ok: true
      value: {
        constraint: string
        result: { ok: false; error: { kind: string; message: string } }
      }[]
    }
    expect(tDbOmitted.value[0]!.constraint).toBe('z_plan')
    expect(tDbOmitted.value[0]!.result.error.kind).toBe('database')
    expect(tDbOmitted.value[0]!.result.error.message).not.toContain('omitted')

    // Table t_order: b_plan ('b_plan' < 'c_fail') precedes static failing c_fail (22012) in
    // evaluations, and is skipped in validate so c_fail (22012) is reported.
    const tOrder = tsChecks.evaluatePublicTOrderChecks!({ n: -1 }) as never
    expect(evalNames(tOrder)).toEqual(['b_plan:database', 'c_fail:sql:22012', 'a_pos:ok'])
    expect(tsChecks.validatePublicTOrderChecks!({ n: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'evaluation', constraint: 'c_fail', error: { code: '22012' } },
    })

    // Domain d_plan: z_plan precedes reading VALUE ('a\0b'), NOT NULL (null), and a_len ('') in
    // evaluations, and is skipped in validate so each definite failure is reported.
    for (const [val, expected] of [
      [null, { ok: false, error: { kind: 'evaluation', error: { code: '23502' } } }],
      ['a\x00b', { ok: false, error: { kind: 'evaluation', error: { code: '22021' } } }],
      ['', { ok: false, error: { kind: 'violation', constraint: 'a_len' } }],
    ] as const) {
      const dom = tsChecks.evaluatePublicDPlanDomainChecks!({ value: val }) as never
      expect(evalNames(dom)[0]).toBe('z_plan:database')
      expect(tsChecks.validatePublicDPlanDomainChecks!({ value: val })).toMatchObject(expected)
    }

    // Array of domain d_plan: z_plan precedes NOT NULL on [null] and reading on ['a\0b'].
    expect(tsChecks.validatePublicTArrChecks!({ items: arrayOf([null]) })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(tsChecks.validatePublicTArrChecks!({ items: arrayOf(['a\x00b']) })).toEqual({
      ok: true,
      value: undefined,
    })

    // Partitioned table p_root -> p_one: z_plan precedes a_pos in evaluations, skipped in validate.
    const pOne = tsChecks.evaluatePublicPRootChecks!({ k: 1, n: -1 }) as never
    expect(evalNames(pOne)).toEqual(['z_plan:database', 'a_pos:ok'])
    expect(tsChecks.validatePublicPRootChecks!({ k: 1, n: -1 })).toMatchObject({
      ok: false,
      error: { kind: 'violation', constraint: 'a_pos' },
    })

    // TS Query: InsertTDb with (-1, 'ok') skips undecided z_plan and rejects unsent with a_pos;
    // with (1, 'ok') there is no definite failure so it is sent.
    const { insertTDb } = (await import(join(root, 'generated/ts/runtime/ops/InsertTDb.ts'))) as {
      insertTDb: (
        db: unknown,
        params: Record<string, unknown>,
      ) => Promise<{ ok: boolean; error?: { code?: string; constraint?: string } }>
    }
    let sent = 0
    const mockDb = {
      async queryText() {
        sent++
        return { rows: [], rowCount: 1 }
      },
    }
    const q1 = await insertTDb(mockDb, { n: -1, t: 'ok' })
    expect(q1.ok).toBe(false)
    expect(q1.error?.constraint).toBe('a_pos')
    expect(sent).toBe(0)
    const qOk = await insertTDb(mockDb, { n: 1, t: 'ok' })
    expect(qOk.ok).toBe(true)
    expect(sent).toBe(1)
    const q2 = await insertTDb(mockDb, { n: -1, t: 'a\x00b' })
    expect(q2.ok).toBe(false)
    expect(q2.error?.code).toBe('22021')
    expect(sent).toBe(1)

    // 2. Go validators and queries.
    const goOut = join(root, 'go-out.json')
    await writeFile(
      join(root, 'generated/go/schema/public/runtime_plan_test.go'),
      `package public
import (
  "encoding/json"
  "errors"
  "os"
  "testing"
  "github.com/jackc/pgx/v5/pgtype"
  pgsid "github.com/racinette/pgsid/go"
)

${goSettings('elementSettings', { serverEncoding: 'UTF8' })}func describe(evals []pgsid.CheckEvaluation) []string {
  out := make([]string, 0, len(evals))
  for _, e := range evals {
    _, failure := e.Result()
    switch f := failure.(type) {
    case nil:
      out = append(out, e.Constraint()+":ok")
    case *pgsid.SQLError:
      out = append(out, e.Constraint()+":sql:"+f.SQLState())
    case *pgsid.UndecidedDatabase:
      out = append(out, e.Constraint()+":database")
    default:
      out = append(out, e.Constraint()+":unsupported")
    }
  }
  return out
}
// Whether a value is made, rather than left unanswered.
func made(run func()) (ok bool) {
  defer func() {
    if _, unanswered := recover().(pgsid.UnansweredError); unanswered { ok = false }
  }()
  run()
  return true
}
func TestRuntimePlan(t *testing.T) {
  neg := int32(-1)
  one := int32(1)
  ok := "ok"
  nul := "a\\x00b"
  empty := ""
  dNul := DPlan(nul)
  dEmpty := DPlan(empty)
  res := map[string]any{}

  e1, err := EvaluatePublicTDbChecks(PublicTDbCheckInput{N: pgsid.KnownCheckValue(neg), T: pgsid.KnownCheckValue(ok)})
  if err != nil { t.Fatal(err) }
  res["t_db_ok"] = describe(e1)
  res["t_db_ok_valid"] = ValidatePublicTDbChecks(PublicTDbCheckInput{N: pgsid.KnownCheckValue(neg), T: pgsid.KnownCheckValue(ok)}) == nil

  e2, err := EvaluatePublicTDbChecks(PublicTDbCheckInput{N: pgsid.KnownCheckValue(neg), T: pgsid.KnownCheckValue(nul)})
  if err != nil { t.Fatal(err) }
  res["t_db_nul"] = describe(e2)
  v2 := ValidatePublicTDbChecks(PublicTDbCheckInput{N: pgsid.KnownCheckValue(neg), T: pgsid.KnownCheckValue(nul)})
  res["t_db_nul_code"] = v2.(*pgsid.CheckEvaluationFailure).Unwrap().(*pgsid.SQLError).SQLState()

  e3, err := EvaluatePublicTOrderChecks(PublicTOrderCheckInput{N: pgsid.KnownCheckValue(neg)})
  if err != nil { t.Fatal(err) }
  res["t_order"] = describe(e3)
  res["t_order_valid"] = ValidatePublicTOrderChecks(PublicTOrderCheckInput{N: pgsid.KnownCheckValue(neg)}) == nil

  edNull, err := EvaluatePublicDPlanDomainChecks(PublicDPlanCheckInput{Value: pgsid.NullCheckValue[DPlan]()})
  if err != nil { t.Fatal(err) }
  res["d_null_first"] = describe(edNull)[0]
  res["d_null_valid"] = ValidatePublicDPlanDomainChecks(PublicDPlanCheckInput{Value: pgsid.NullCheckValue[DPlan]()}) == nil

  edNul, err := EvaluatePublicDPlanDomainChecks(PublicDPlanCheckInput{Value: pgsid.KnownCheckValue(dNul)})
  if err != nil { t.Fatal(err) }
  res["d_nul_first"] = describe(edNul)[0]
  res["d_empty_valid"] = ValidatePublicDPlanDomainChecks(PublicDPlanCheckInput{Value: pgsid.KnownCheckValue(dEmpty)}) == nil

  // An array holds no text the server refuses. One with a NULL the server decides on is not made
  // here, and one it sent is read.
  _, err = pgsid.NewArray1WithSettings(elementSettings(), []pgsid.Null[DPlan]{{V: dNul, Valid: true}})
  var refused *pgsid.SQLError
  if errors.As(err, &refused) { res["arr_nul_code"] = refused.SQLState() }
  res["arr_null_made"] = made(func() { pgsid.MustNewArray1WithSettings(elementSettings(), []pgsid.Null[DPlan]{{}}) })
  types := pgtype.NewMap()
  pgsid.RegisterCarriedSettings(types, elementSettings())
  var items pgsid.Array1[DPlan]
  if err := types.Scan(pgtype.TextArrayOID, pgtype.TextFormatCode, []byte("{NULL}"), &items); err != nil { t.Fatal(err) }
  res["arr_null_valid"] = ValidatePublicTArrChecks(PublicTArrCheckInput{Items: pgsid.KnownCheckValue(items)}) == nil

  ep, err := EvaluatePublicPRootChecks(PublicPRootCheckInput{K: pgsid.KnownCheckValue(one), N: pgsid.KnownCheckValue(neg)})
  if err != nil { t.Fatal(err) }
  res["p_one"] = describe(ep)
  res["p_one_valid"] = ValidatePublicPRootChecks(PublicPRootCheckInput{K: pgsid.KnownCheckValue(one), N: pgsid.KnownCheckValue(neg)}) == nil

  encoded, _ := json.Marshal(res)
  if err := os.WriteFile(os.Getenv("PLAN_OUT"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
    )
    await run('go', ['test', '-count=1', '-mod=readonly', './generated/go/schema/public/'], {
      cwd: root,
      env: { ...process.env, GOTOOLCHAIN: 'local', PLAN_OUT: goOut },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })
    expect(JSON.parse(await readFile(goOut, 'utf8'))).toEqual({
      t_db_ok: ['z_plan:database', 'a_pos:ok'],
      t_db_ok_valid: false,
      t_db_nul: ['z_plan:sql:22021', 'a_pos:ok'],
      t_db_nul_code: '22021',
      t_order: ['b_plan:database', 'c_fail:sql:22012', 'a_pos:ok'],
      t_order_valid: false,
      d_null_first: 'z_plan:database',
      d_null_valid: false,
      d_nul_first: 'z_plan:database',
      d_empty_valid: false,
      arr_nul_code: '22021',
      arr_null_made: false,
      arr_null_valid: true,
      p_one: ['z_plan:database', 'a_pos:ok'],
      p_one_valid: false,
    })

    // 3. Rust validators.
    if (cargoAvailable) {
      await writeFile(
        join(root, 'rust/src/main.rs'),
        `mod db;
use db::pgsid::*;
use db::public::*;

fn desc(evals: &[CheckEvaluation]) -> String {
    evals
        .iter()
        .map(|e| match &e.result {
            Ok(_) => format!("{}:ok", e.constraint),
            Err(CheckFailure::Sql(err)) => format!("{}:sql:{}", e.constraint, err.code()),
            Err(CheckFailure::Rejected(rejection)) => format!("{}:sql:{}", e.constraint, rejection.sql_error().code()),
            Err(CheckFailure::Database { .. }) => format!("{}:database", e.constraint),
            Err(CheckFailure::Unsupported { .. }) => format!("{}:unsupported", e.constraint),
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn main() {
    let t_db_ok = TDbCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("ok".to_owned()) };
    println!("t_db_ok {}", desc(&t_db_ok.evaluate()));
    println!("t_db_ok_valid {}", t_db_ok.validate().is_ok());

    let t_db_nul = TDbCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("a\\0b".to_owned()) };
    println!("t_db_nul {}", desc(&t_db_nul.evaluate()));
    println!("t_db_nul_err {}", match t_db_nul.validate() {
        Err(CheckError::Evaluation { error, .. }) => error.code().to_owned(),
        other => format!("{other:?}"),
    });

    let t_order = TOrderCheckInput { n: CheckValue::Value(-1) };
    println!("t_order {}", desc(&t_order.evaluate()));
    println!("t_order_valid {}", t_order.validate().is_ok());

    let d_null = DPlan::check_value(CheckValue::Null);
    println!("d_null_first {}", desc(&d_null).split(',').next().unwrap());
    let d_nul_val = DPlan("a\\0b".to_owned());
    println!("d_nul_first {}", desc(&d_nul_val.evaluate_checks()).split(',').next().unwrap());
    println!("d_nul_valid {}", d_nul_val.validate_checks().is_ok());

    // An array with a NULL the server decides on is not made here, and one it sent is read.
    let settings = ::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() };
    let made = std::panic::catch_unwind(|| PgArray::<DPlan, 1>::text(&settings, vec![None]).is_ok());
    println!("arr_null_made {}", made.is_ok());
    let sent: Vec<u8> = [1, 1, 25, 1, 1, -1].into_iter().flat_map(i32::to_be_bytes).collect();
    let items = postgres_types::FromSql::from_sql(&postgres_types::Type::TEXT_ARRAY, &sent).unwrap();
    let t_arr = TArrCheckInput { items: CheckValue::Value(items) };
    println!("arr_null_valid {}", t_arr.validate().is_ok());

    let p_one = PRootCheckInput { k: CheckValue::Value(1), n: CheckValue::Value(-1) };
    println!("p_one {}", desc(&p_one.evaluate()));
    println!("p_one_valid {}", p_one.validate().is_ok());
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
      expect(rustOut.stdout.trim().split('\n')).toEqual([
        't_db_ok z_plan:database,a_pos:ok',
        't_db_ok_valid false',
        't_db_nul z_plan:sql:22021,a_pos:ok',
        't_db_nul_err 22021',
        't_order b_plan:database,c_fail:sql:22012,a_pos:ok',
        't_order_valid false',
        'd_null_first z_plan:database',
        'd_nul_first z_plan:database',
        'd_nul_valid false',
        'arr_null_made false',
        'arr_null_valid true',
        'p_one z_plan:database,a_pos:ok',
        'p_one_valid false',
      ])
    }
  } finally {
    await db.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

it.skipIf(!cargoAvailable)(
  'computes target-only planning constants (computedByTarget) at planning position when passing or failing in Rust',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-runtime-planning-huge-'))
    try {
      const hugeSchema = `CREATE TABLE t_huge_pass (
  n integer,
  CONSTRAINT a_pos CHECK (n > 0),
  CONSTRAINT z_pass CHECK (n > 0 AND bpchar('a'::bpchar, 536870916, true) IS NOT NULL)
);
CREATE TABLE t_huge_fail (
  n integer,
  CONSTRAINT a_pos CHECK (n > 0),
  CONSTRAINT z_fail CHECK (CASE WHEN n > 0 THEN true ELSE 1 / (bpchar('a'::bpchar, 536870916, true) IS NULL)::int = 1 END)
);
`
      await writeFile(join(root, 'schema.sql'), hugeSchema)
      await writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    rust:
      schema:
        outDir: rust/src/db
`,
      )
      await writeRustCrate(join(root, 'rust'), 'runtime-planning-huge')
      const built = await buildProject({
        baseDirectory: root,
        settings: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
      })
      expect(built.state.diagnostics).toEqual([])
      await writeFile(
        join(root, 'rust/src/main.rs'),
        `mod db;
use db::pgsid::*;
use db::public::*;

fn main() {
    let pass_neg = THugePassCheckInput { n: CheckValue::Value(-1) };
    println!("pass_neg {:?}", pass_neg.validate().err().map(|e| format!("{e}")));

    let fail_neg = THugeFailCheckInput { n: CheckValue::Value(-1) };
    println!("fail_neg {:?}", match fail_neg.validate() {
        Err(CheckError::Evaluation { constraint, error, .. }) => format!("{constraint}:{}", error.code()),
        other => format!("{other:?}"),
    });

    let fail_pos = THugeFailCheckInput { n: CheckValue::Value(5) };
    println!("fail_pos {:?}", match fail_pos.validate() {
        Err(CheckError::Evaluation { constraint, error, .. }) => format!("{constraint}:{}", error.code()),
        other => format!("{other:?}"),
    });
}
`,
      )
      const out = await run(cargo, ['run', '--offline', '--quiet'], {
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
      expect(out.stdout.trim().split('\n')).toEqual([
        'pass_neg Some("new row for relation \\"t_huge_pass\\" violates check constraint \\"a_pos\\"")',
        'fail_neg "z_fail:22012"',
        'fail_pos "z_fail:22012"',
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  600_000,
)
