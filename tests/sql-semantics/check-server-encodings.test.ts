import { PGlite } from '@electric-sql/pglite'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildProject, rustDeclaration } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import type { CheckResult } from '../support/check-server-results.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { evaluating } from './check-evaluations.js'
import { arrayOf } from '../support/typescript-arrays.js'
import { goSettings, type ServerSettings } from '../support/expression-settings.js'
import { compositeOf } from '../support/typescript-composites.js'

const run = promisify(execFile)
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const validatorSchema = `CREATE TABLE enc_notes (
  t text CONSTRAINT t_check CHECK (length(t) > 0),
  n name CONSTRAINT n_check CHECK (length(n) > 0),
  ts text[] CONSTRAINT ts_check CHECK (cardinality(ts) > 0)
);
`

const querySchema = `CREATE TYPE tag_box AS (tag varchar(2));
CREATE TABLE items (
  id int PRIMARY KEY,
  note text,
  box tag_box,
  n int CONSTRAINT n_positive CHECK (n > 0)
);
`

const nul = '\x00'
const euroMessage =
  'character with byte sequence 0xe2 0x82 0xac in encoding "UTF8" has no equivalent in encoding "LATIN1"'
const amacronMessage =
  'character with byte sequence 0xc4 0x80 in encoding "UTF8" has no equivalent in encoding "LATIN1"'
const nulMessage = 'invalid byte sequence for encoding "UTF8": 0x00'

type Evaluation = {
  constraint: string
  result: CheckResult
}

it('handles SQL_ASCII and LATIN1 in TypeScript and Go validators', async () => {
  const pg = await PGlite.create()
  const root = await mkdtemp(join(tmpdir(), 'pgsid-server-encodings-'))
  try {
    await pg.exec(validatorSchema)
    const catalog = await snapshotCatalog(pg)
    const tables = catalog.tables.filter((table) => table.name === 'enc_notes')

    const contexts: Record<string, CheckExecutionContext> = {
      sql_ascii: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'SQL_ASCII' },
      latin1: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: 'LATIN1' },
      sql_ascii_no_client: { defaultCollation: 'C', serverEncoding: 'SQL_ASCII' },
      latin1_no_client: { defaultCollation: 'C', serverEncoding: 'LATIN1' },
    }

    const inputs = {
      ascii: 'hello',
      empty: '',
      nul: `a${nul}b`,
      latin1_ok: 'é',
      latin1_nul: `é${nul}`,
      euro: '€',
      amacron: 'Ā',
      euro_nul: `€${nul}`,
      nul_euro: `${nul}€`,
    } as const

    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')

    for (const [label, context] of Object.entries(contexts)) {
      const ts = renderTypescriptSchemaCheckArtifacts(tables, [], [], {
        executionContext: context,
      })
      const dir = join(root, 'ts', label)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'checks.ts'), ts.checks)
      for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
        const path = join(dir, 'checks-rust', artifact.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, artifact.content)
      }

      const go = renderGoSchemaArtifactsUnder(context)(
        { ...catalog, tables },
        parseConfigString(
          `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: ${label} }\n`,
        ),
        {},
        join(root, 'go', label),
        `serverenc/${label}`,
      )
      expect(go.diagnostics).toEqual([])
      for (const artifact of go.artifacts) {
        await mkdir(dirname(artifact.path), { recursive: true })
        await writeFile(artifact.path, artifact.content)
      }
    }

    await run('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--rootDir',
      join(root, 'ts'),
      '--outDir',
      join(root, 'js'),
      ...Object.keys(contexts).map((label) => join(root, 'ts', label, 'checks.ts')),
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })

    const normalize = (result: CheckResult) =>
      result.ok
        ? { ok: true, value: result.value }
        : result.error.kind === 'sql'
          ? { ok: false, kind: 'sql', code: result.error.code, message: result.error.message }
          : result.error.kind === 'database'
            ? { ok: false, kind: 'database', waits: result.error.waits }
            : { ok: false, kind: 'unsupported' }

    const expectedFor = (
      label: string,
      name: keyof typeof inputs,
      constraint: string,
    ): Record<string, unknown> => {
      if (name === 'ascii') return { ok: true, value: true }
      if (name === 'empty') return { ok: true, value: constraint === 'ts_check' ? true : false }
      if (label === 'sql_ascii_no_client' || label === 'latin1_no_client') {
        return { ok: false, kind: 'database', waits: ['clientEncoding'] }
      }
      if (label === 'sql_ascii') {
        if (name === 'nul' || name === 'latin1_nul' || name === 'euro_nul' || name === 'nul_euro')
          return { ok: false, kind: 'sql', code: '22021', message: nulMessage }
        return { ok: false, kind: 'unsupported' }
      }
      // latin1 with clientEncoding: UTF8
      if (name === 'nul' || name === 'latin1_nul' || name === 'nul_euro')
        return { ok: false, kind: 'sql', code: '22021', message: nulMessage }
      if (name === 'euro' || name === 'euro_nul')
        return { ok: false, kind: 'sql', code: '22P05', message: euroMessage }
      if (name === 'amacron')
        return { ok: false, kind: 'sql', code: '22P05', message: amacronMessage }
      return { ok: false, kind: 'unsupported' }
    }

    const expectedAll: Record<string, unknown> = {}
    const tsResults: Record<string, unknown> = {}
    for (const label of Object.keys(contexts)) {
      const generated = evaluating(
        await import(pathToFileURL(join(root, 'js', label, 'checks.js')).href),
      )
      for (const [name, value] of Object.entries(inputs)) {
        const results = generated.evaluatePublicEncNotesChecks({
          t: value,
          n: value,
          ts: arrayOf(['ok', value]),
        }) as Evaluation[]
        for (const check of results) {
          const key = `${label} ${name} ${check.constraint}`
          tsResults[key] = normalize(check.result)
          expectedAll[key] = expectedFor(label, name as keyof typeof inputs, check.constraint)
        }
      }
    }
    expect(tsResults).toEqual(expectedAll)

    // Run Go validators against the exact same matrix.
    await writeGoModule(join(root, 'go'), 'serverenc')
    const out = join(root, 'go-results')
    await mkdir(out, { recursive: true })
    for (const label of Object.keys(contexts)) {
      await writeFile(
        join(root, 'go', label, 'public', 'check_results_test.go'),
        goCheckResultHelpers('public'),
      )
      await writeFile(
        join(root, 'go', label, 'public', 'encodings_test.go'),
        `package public
import ("encoding/json";"errors";"os";"path/filepath";"testing";pgsid "github.com/racinette/pgsid/go")

${goSettings('elementSettings', contexts[label] as Partial<ServerSettings>)}func TestEncodings(t *testing.T) {
  inputs := map[string]string{
    "ascii": "hello",
    "empty": "",
    "nul": "a\\x00b",
    "latin1_ok": "\\u00e9",
    "latin1_nul": "\\u00e9\\x00",
    "euro": "\\u20ac",
    "amacron": "\\u0100",
    "euro_nul": "\\u20ac\\x00",
    "nul_euro": "\\x00\\u20ac",
  }
  results := map[string]map[string]any{}
  for name, value := range inputs {
    v := value
    input := PublicEncNotesCheckInput{T: pgsid.KnownCheckValue(v), N: pgsid.KnownCheckValue(v)}
    // An array holds no text the server refuses, whose message its constructor gives.
    list, err := pgsid.NewArray1WithSettings(elementSettings(), []pgsid.Null[string]{{V: "ok", Valid: true}, {V: v, Valid: true}})
    var refused *pgsid.SQLError
    if errors.As(err, &refused) {
      results["${label} "+name+" ts_check"] = map[string]any{"ok": false, "kind": "sql", "code": refused.SQLState(), "message": refused.Message()}
    } else if err != nil { t.Fatal(name, err) } else { input.Ts = pgsid.KnownCheckValue(list) }
    checks, err := EvaluatePublicEncNotesChecks(input)
    if err != nil { t.Fatal(name, err) }
    for _, check := range checks {
      if check.Constraint() == "ts_check" && refused != nil { continue }
      var res map[string]any
      switch resultKind(check) {
      case "value":
        res = map[string]any{"ok": true, "value": resultTrue(check)}
      case "sql":
        res = map[string]any{"ok": false, "kind": "sql", "code": resultCode(check), "message": resultReason(check)}
      case "database":
        _, failure := check.Result()
        waits := failure.(interface{ Waits() []string }).Waits()
        if waits == nil { waits = []string{} }
        res = map[string]any{"ok": false, "kind": "database", "waits": waits}
      case "unsupported":
        res = map[string]any{"ok": false, "kind": "unsupported"}
      default:
        t.Fatalf("unexpected kind %q for %s %s", resultKind(check), name, check.Constraint())
      }
      results["${label} "+name+" "+check.Constraint()] = res
    }
  }
  encoded, _ := json.Marshal(results)
  if err := os.WriteFile(filepath.Join(os.Getenv("ENC_OUT"), "${label}.json"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
      )
    }
    await run('go', ['test', '-count=1', '-p', '2', '-mod=readonly', './...'], {
      cwd: join(root, 'go'),
      env: { ...process.env, GOTOOLCHAIN: 'local', ENC_OUT: out },
    }).catch((e: { stdout: string; stderr: string }) => {
      throw Error(e.stdout + e.stderr)
    })

    const goResults: Record<string, unknown> = {}
    for (const label of Object.keys(contexts)) {
      Object.assign(goResults, JSON.parse(await readFile(join(out, `${label}.json`), 'utf8')))
    }
    // A Go string is UTF8, so an array of text is made or refused without the client's encoding.
    const madeAs = (key: string): unknown => {
      const [label, name, constraint] = key.split(' ') as [string, keyof typeof inputs, string]
      const declared = expectedFor(label.replace('_no_client', ''), name, constraint)
      return constraint === 'ts_check' && (declared as { kind?: string }).kind === 'sql'
        ? declared
        : expectedAll[key]
    }
    expect(goResults).toEqual(
      Object.fromEntries(Object.keys(expectedAll).map((key) => [key, madeAs(key)])),
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

it('handles SQL_ASCII and LATIN1 unread query parameters in TypeScript and Go', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-server-encodings-query-'))
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')

    for (const encoding of ['SQL_ASCII', 'LATIN1'] as const) {
      const proj = join(root, encoding)
      await mkdir(join(proj, 'queries'), { recursive: true })
      await writeFile(join(proj, 'schema.sql'), querySchema)
      await writeFile(
        join(proj, 'queries', 'items.sql'),
        '-- name: InsertItem :exec\nINSERT INTO items (id, note, box, n) VALUES (@id, @note, @box, @n);\n',
      )
      await writeFile(
        join(proj, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries:
            types: ts/types
            runtime: ts/runtime
    go:
      schema:
        outDir: go/schema
      queries:
        out:
          queries: go/queries
`,
      )
      await writeGoModule(proj, `encquery/${encoding.toLowerCase()}`)
      const built = await buildProject({
        baseDirectory: proj,
        settings: { defaultCollation: 'C', clientEncoding: 'UTF8', serverEncoding: encoding },
      })
      expect(built.state.diagnostics).toEqual([])
    }

    const { insertItem: insertAscii } = (await import(
      join(root, 'SQL_ASCII/ts/runtime/items/InsertItem.ts')
    )) as {
      insertItem: (db: unknown, params: Record<string, unknown>) => Promise<Record<string, unknown>>
    }
    const { insertItem: insertLatin1 } = (await import(
      join(root, 'LATIN1/ts/runtime/items/InsertItem.ts')
    )) as {
      insertItem: (db: unknown, params: Record<string, unknown>) => Promise<Record<string, unknown>>
    }

    const probe = async (fn: typeof insertAscii, note: string, tag: string, n: number) => {
      let sent = false
      const executor = {
        async queryText() {
          sent = true
          return { rows: [], rowCount: 1 }
        },
      }
      const result = (await fn(executor, {
        id: 1,
        note,
        box: compositeOf('public.tag_box', ['tag'], { tag }),
        n,
      })) as {
        ok: boolean
        error?: { code?: string; message?: string }
      }
      return result.ok
        ? { sent, code: null, message: null }
        : { sent, code: result.error?.code ?? null, message: result.error?.message ?? null }
    }

    const tsQueryOut = {
      latin1_ok_then_check: await probe(insertLatin1, 'é', 'é', 0),
      latin1_euro: await probe(insertLatin1, '€', 'ok', 0),
      latin1_euro_nul: await probe(insertLatin1, `€${nul}`, 'ok', 0),
      latin1_nul_euro: await probe(insertLatin1, `${nul}€`, 'ok', 0),
      latin1_ok_nul: await probe(insertLatin1, `é${nul}`, 'ok', 0),
      sql_ascii_non_ascii_then_check: await probe(insertAscii, '€', 'é', 0),
      sql_ascii_varchar_byte_overflow: await probe(insertAscii, 'ok', '€', 0),
      sql_ascii_euro_nul: await probe(insertAscii, `€${nul}`, 'ok', 0),
    }

    const expectedQuery = {
      latin1_ok_then_check: {
        sent: false,
        code: '23514',
        message: 'new row for relation "items" violates check constraint "n_positive"',
      },
      latin1_euro: { sent: false, code: '22P05', message: euroMessage },
      latin1_euro_nul: { sent: false, code: '22P05', message: euroMessage },
      latin1_nul_euro: { sent: false, code: '22021', message: nulMessage },
      latin1_ok_nul: { sent: false, code: '22021', message: nulMessage },
      sql_ascii_non_ascii_then_check: {
        sent: false,
        code: '23514',
        message: 'new row for relation "items" violates check constraint "n_positive"',
      },
      // Under SQL_ASCII a character is a byte, so the euro's three bytes are past varchar(2).
      sql_ascii_varchar_byte_overflow: {
        sent: false,
        code: '22001',
        message: 'value too long for type character varying(2)',
      },
      sql_ascii_euro_nul: { sent: false, code: '22021', message: nulMessage },
    }
    expect(tsQueryOut).toEqual(expectedQuery)

    // Run Go queries with a fake pgx executor that records whether Exec was called.
    for (const encoding of ['SQL_ASCII', 'LATIN1'] as const) {
      const proj = join(root, encoding)
      await writeFile(
        join(proj, 'go', 'queries', 'items', 'enc_query_test.go'),
        `package items
import (
  "context"
  "encoding/json"
  "errors"
  "os"
  "testing"
  "github.com/jackc/pgx/v5"
  "github.com/jackc/pgx/v5/pgconn"
  pgsid "github.com/racinette/pgsid/go"
  schema "encquery/${encoding.toLowerCase()}/go/schema/public"
)
type fakeExec struct { sent bool }
func (f *fakeExec) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
  f.sent = true
  return pgconn.CommandTag{}, nil
}
func (f *fakeExec) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) { return nil, nil }
func (f *fakeExec) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row { return nil }

func probe(note, tag string, n int32) map[string]any {
  exec := &fakeExec{}
  // A composite holds no text the encoding refuses, whose message its constructor gives.
  box, err := schema.NewTagBox(pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncoding${encoding.replace('_', '')}, Valid: true}}, pgsid.NullFromPtr(&tag))
  if err == nil {
    err = New(exec).InsertItem(context.Background(), InsertItemParams{Id: 1, Note: pgsid.NullFromPtr(&note), Box: pgsid.NullFromPtr(&box), N: pgsid.NullFromPtr(&n)})
  }
  if err == nil { return map[string]any{"sent": exec.sent, "code": nil, "message": nil} }
  var code, msg string
  var sqlErr *pgsid.SQLError
  var checkErr *pgsid.CheckViolation
  if errors.As(err, &checkErr) {
    code, msg = checkErr.SQLState(), checkErr.Error()
  } else if errors.As(err, &sqlErr) {
    code, msg = sqlErr.SQLState(), sqlErr.Message()
  } else {
    msg = err.Error()
  }
  return map[string]any{"sent": exec.sent, "code": code, "message": msg}
}

func TestEncQuery(t *testing.T) {
  out := map[string]any{}
  if "${encoding}" == "LATIN1" {
    out["latin1_ok_then_check"] = probe("\\u00e9", "\\u00e9", 0)
    out["latin1_euro"] = probe("\\u20ac", "ok", 0)
    out["latin1_euro_nul"] = probe("\\u20ac\\x00", "ok", 0)
    out["latin1_nul_euro"] = probe("\\x00\\u20ac", "ok", 0)
    out["latin1_ok_nul"] = probe("\\u00e9\\x00", "ok", 0)
  } else {
    out["sql_ascii_non_ascii_then_check"] = probe("\\u20ac", "\\u00e9", 0)
    out["sql_ascii_varchar_byte_overflow"] = probe("ok", "\\u20ac", 0)
    out["sql_ascii_euro_nul"] = probe("\\u20ac\\x00", "ok", 0)
  }
  encoded, _ := json.Marshal(out)
  if err := os.WriteFile(os.Getenv("ENC_QUERY_OUT"), encoded, 0o644); err != nil { t.Fatal(err) }
}
`,
      )
      const outPath = join(root, `${encoding}.json`)
      await run('go', ['test', '-count=1', '-mod=readonly', './go/queries/items/'], {
        cwd: proj,
        env: { ...process.env, GOTOOLCHAIN: 'local', ENC_QUERY_OUT: outPath },
      }).catch((e: { stdout: string; stderr: string }) => {
        throw Error(e.stdout + e.stderr)
      })
    }
    const goQueryOut = {
      ...JSON.parse(await readFile(join(root, 'LATIN1.json'), 'utf8')),
      ...JSON.parse(await readFile(join(root, 'SQL_ASCII.json'), 'utf8')),
    }
    expect(goQueryOut).toEqual(expectedQuery)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

it.skipIf(!cargoAvailable)(
  'handles SQL_ASCII and LATIN1 in Rust validators',
  async () => {
    const roots: string[] = []
    try {
      const evaluateRust = async (
        encoding: 'SQL_ASCII' | 'LATIN1',
      ): Promise<Record<string, string>> => {
        const root = await mkdtemp(join(tmpdir(), `pgsid-rust-enc-${encoding}-`))
        roots.push(root)
        await writeRustCrate(root, `pgsid-rust-enc-${encoding.toLowerCase().replace('_', '-')}`)
        await writeFile(join(root, 'schema.sql'), validatorSchema)
        await writeFile(
          join(root, 'pgsid.yaml'),
          `migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    rust:\n      schema: { outDir: src/db }\n`,
        )
        const built = await buildProject({
          baseDirectory: root,
          settings: { defaultCollation: 'C', serverEncoding: encoding },
        })
        expect(built.state.diagnostics).toEqual([])
        await writeFile(
          join(root, 'src', 'main.rs'),
          `mod db;
use db::pgsid::*;
use db::public::*;
${rustDeclaration({ defaultCollation: 'C', serverEncoding: encoding })}
fn main() {
    let cases = [
        ("ascii", "hello"),
        ("empty", ""),
        ("nul", "a\\u{0}b"),
        ("latin1_ok", "\\u{e9}"),
        ("latin1_nul", "\\u{e9}\\u{0}"),
        ("euro", "\\u{20ac}"),
        ("amacron", "\\u{100}"),
        ("euro_nul", "\\u{20ac}\\u{0}"),
        ("nul_euro", "\\u{0}\\u{20ac}"),
    ];
    for (name, value) in cases {
        // An array holds no text the server refuses, whose message its constructor gives.
        let list = PgArray::text(declared_settings(), vec![Some("ok".to_owned()), Some(value.to_owned())]);
        if let Err(error) = &list {
            println!("{name} ts_check sql:{}:{}", error.code(), error.message());
        }
        let refused = list.is_err();
        let row = EncNotes {
            t: Some(value.to_owned()),
            n: Some(value.to_owned()),
            ts: list.ok(),
        };
        let mut evaluations = EncNotesCheckInput::from(&row).evaluate();
        evaluations.sort_by(|left, right| left.constraint.cmp(right.constraint));
        for eval in evaluations {
            if refused && eval.constraint == "ts_check" {
                continue;
            }
            let rendered = match &eval.result {
                Ok(value) => format!("ok:{value:?}"),
                Err(CheckFailure::Sql(error)) => format!("sql:{}:{}", error.code(), error.message()),
                Err(CheckFailure::Rejected(rejection)) => {
                    let error = rejection.sql_error();
                    format!("sql:{}:{}", error.code(), error.message())
                }
                Err(CheckFailure::Database { .. }) => "database".to_owned(),
                Err(CheckFailure::Unsupported { .. }) => "unsupported".to_owned(),
            };
            println!("{name} {} {rendered}", eval.constraint);
        }
    }
}
`,
        )
        const result = await run(cargo, ['run', '--offline', '--quiet'], {
          cwd: root,
          env: {
            ...process.env,
            CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
          },
          timeout: 900_000,
          maxBuffer: 64 * 1024 * 1024,
        }).catch((error: { stdout?: string; stderr?: string }) => {
          throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
        })
        const out: Record<string, string> = {}
        for (const line of result.stdout.trim().split('\n')) {
          const [name, constraint, ...rest] = line.split(' ')
          out[`${name} ${constraint}`] = rest.join(' ')
        }
        return out
      }

      const [sqlAscii, latin1] = await Promise.all([
        evaluateRust('SQL_ASCII'),
        evaluateRust('LATIN1'),
      ])

      for (const constraint of ['n_check', 't_check', 'ts_check']) {
        expect(sqlAscii[`ascii ${constraint}`]).toBe('ok:Some(true)')
        expect(sqlAscii[`empty ${constraint}`]).toBe(
          constraint === 'ts_check' ? 'ok:Some(true)' : 'ok:Some(false)',
        )
        expect(sqlAscii[`nul ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
        expect(sqlAscii[`latin1_ok ${constraint}`]).toBe('unsupported')
        expect(sqlAscii[`latin1_nul ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
        expect(sqlAscii[`euro ${constraint}`]).toBe('unsupported')
        expect(sqlAscii[`amacron ${constraint}`]).toBe('unsupported')
        expect(sqlAscii[`euro_nul ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
        expect(sqlAscii[`nul_euro ${constraint}`]).toBe(`sql:22021:${nulMessage}`)

        expect(latin1[`ascii ${constraint}`]).toBe('ok:Some(true)')
        expect(latin1[`empty ${constraint}`]).toBe(
          constraint === 'ts_check' ? 'ok:Some(true)' : 'ok:Some(false)',
        )
        expect(latin1[`nul ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
        expect(latin1[`latin1_ok ${constraint}`]).toBe('unsupported')
        expect(latin1[`latin1_nul ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
        expect(latin1[`euro ${constraint}`]).toBe(`sql:22P05:${euroMessage}`)
        expect(latin1[`amacron ${constraint}`]).toBe(`sql:22P05:${amacronMessage}`)
        expect(latin1[`euro_nul ${constraint}`]).toBe(`sql:22P05:${euroMessage}`)
        expect(latin1[`nul_euro ${constraint}`]).toBe(`sql:22021:${nulMessage}`)
      }
    } finally {
      for (const root of roots) await rm(root, { recursive: true, force: true })
    }
  },
  1_000_000,
)
