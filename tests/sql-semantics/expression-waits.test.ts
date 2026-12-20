import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { evaluating } from './check-evaluations.js'

const run = promisify(execFile)

// A number's XPath text follows the session's extra_float_digits, which the project does not
// declare. The table's CHECKs and the expressions compute the same text: from constants, or for
// each row or argument. A CASE over the constant text is one the planner folds, so the value turns
// on what the planner computes. Every target names the same settings and gives the same reason for
// each, as the CHECKs do.
const schema = `CREATE TABLE thirds (
  n integer,
  CONSTRAINT planned_third CHECK (n IS NULL OR (xpath('1 div 3', '<r/>'::xml))[1]::text = '0.333'),
  CONSTRAINT row_third CHECK ((xpath('1 div ' || n, '<r/>'::xml))[1]::text = '0.333')
);
`
const expressions = `-- name: PlannedThird
SELECT (xpath('1 div 3', '<r/>'::xml))[1]::text AS value;

-- name: RowThird
SELECT (xpath('1 div ' || @n::integer, '<r/>'::xml))[1]::text AS value;

-- name: PlannedChoice
SELECT CASE WHEN (xpath('1 div 3', '<r/>'::xml))[1]::text = '0.333' THEN 1 ELSE 1 / 0 END AS value;
`
const thirdDigits = {
  waits: ['sql.codegen.checks.extraFloatDigits'],
  message:
    'XPath numeric XML output needs sql.codegen.checks.extraFloatDigits matching the PostgreSQL session.',
}
const undecided = (name: string): string =>
  `${name} database ${JSON.stringify(thirdDigits.waits)} ${thirdDigits.message}`
const expected = [undecided('planned_third'), undecided('row_third')]
const expressionsExpected = [...expected, undecided('planned_choice')]

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-waits-'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'expressions/thirds.sql'), expressions)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    # The server encoding the XPath evaluation needs, so the digits are what it waits on.
    checks: { serverEncoding: UTF8 }
    typescript:
      schema: { outDir: generated/schema }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
    go:
      schema: { outDir: generated/go/schema }
      expressions:
        out:
          expressions: generated/go/expressions
    rust:
      schema: { outDir: src/db }
      expressions:
        out:
          expressions: src/expressions
`,
  )
  await writeGoModule(root, 'example.com/expression-waits')
  await writeRustCrate(root, 'pgsid-expression-waits')
  const built = await buildProject({ baseDirectory: root })
  expect(
    built.state.diagnostics.filter(
      (item) => 'severity' in item.diagnostic && item.diagnostic.severity === 'error',
    ),
  ).toEqual([])
}, 300_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

type Failure = { kind: string; message: string; waits?: readonly string[] }
const shown = (name: string, error: Failure): string =>
  error.kind === 'database'
    ? `${name} database ${JSON.stringify(error.waits)} ${error.message}`
    : `${name} ${error.kind} ${error.message}`

it('names in TypeScript the settings a value waits on, as the CHECKs computing it do', async () => {
  const checks = evaluating(await import(join(root, 'generated/schema/public/checks.ts'))) as {
    evaluatePublicThirdsChecks(
      row: object,
    ): readonly { constraint: string; result: { ok: boolean; error?: Failure } }[]
  }
  expect(
    checks
      .evaluatePublicThirdsChecks({ n: 3 })
      .map(({ constraint, result }) => shown(constraint, result.error!)),
  ).toEqual(expected)
  type Run = (params?: object) => { ok: boolean; error?: Failure }
  const { plannedThird } = (await import(
    join(root, 'generated/expressions/runtime/thirds/PlannedThird.ts')
  )) as { plannedThird: Run }
  const { rowThird } = (await import(
    join(root, 'generated/expressions/runtime/thirds/RowThird.ts')
  )) as { rowThird: Run }
  const { plannedChoice } = (await import(
    join(root, 'generated/expressions/runtime/thirds/PlannedChoice.ts')
  )) as { plannedChoice: Run }
  expect([
    shown('planned_third', plannedThird().error!),
    shown('row_third', rowThird({ n: 3 }).error!),
    shown('planned_choice', plannedChoice().error!),
  ]).toEqual(expressionsExpected)
}, 120_000)

it('names in Go the settings a value waits on, as the CHECKs computing it do', async () => {
  await writeFile(
    join(root, 'generated/go/expressions/thirds/waits_test.go'),
    `package thirds

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	pgsid "example.com/expression-waits/generated/go/schema/pgsid"
)

func shown(name string, err error) string {
	var database *pgsid.UndecidedDatabase
	if !errors.As(err, &database) {
		return fmt.Sprintf("%s %v", name, err)
	}
	waits, _ := json.Marshal(database.Waits())
	return fmt.Sprintf("%s database %s %s", name, waits, database.Reason())
}

func TestWaits(t *testing.T) {
	three := int32(3)
	_, planned := PlannedThird(PlannedThirdParams{})
	_, row := RowThird(RowThirdParams{N: &three})
	_, choice := PlannedChoice(PlannedChoiceParams{})
	got := []string{shown("planned_third", planned), shown("row_third", row), shown("planned_choice", choice)}
	want := []string{${expressionsExpected.map((line) => JSON.stringify(line)).join(', ')}}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}
`,
  )
  await run(
    process.env.PGSID_GO_BINARY ?? 'go',
    ['test', '-count=1', './generated/go/expressions/thirds/'],
    {
      cwd: root,
    },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`${error.stdout}${error.stderr}`)
  })
}, 600_000)

it.skipIf(!cargoAvailable)(
  'names in Rust the settings a value waits on, as the CHECKs computing it do',
  async () => {
    await writeFile(
      join(root, 'src/main.rs'),
      `mod db;
mod expressions {
    pub mod thirds;
}

use db::pgsid::ExpressionError;
use expressions::thirds as e;

fn shown<V: std::fmt::Debug, E: Into<ExpressionError>>(name: &str, result: Result<V, E>) -> String {
    match result.map_err(Into::into) {
        Err(ExpressionError::Database { reason, waits }) => format!("{name} database {waits:?} {reason}"),
        other => format!("{name} {other:?}"),
    }
}

fn main() {
    println!("{}", shown("planned_third", e::planned_third()));
    println!("{}", shown("row_third", e::row_third(&e::RowThirdParams { n: Some(3) })));
    println!("{}", shown("planned_choice", e::planned_choice()));
}
`,
    )
    const result = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout.trim().split('\n')).toEqual(expressionsExpected)
  },
  1_000_000,
)
