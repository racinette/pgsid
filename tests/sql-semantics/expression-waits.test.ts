import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import {
  goContext,
  pgliteSettings,
  rustContext,
  typescriptContext,
  type ServerSettings,
} from '../support/expression-contexts.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { evaluating } from './check-evaluations.js'

const run = promisify(execFile)

// A number's XPath text follows the session's extra_float_digits, which the project does not
// declare. The table's CHECKs and the expressions compute the same text: from constants, or for
// each row or argument. A CASE over the constant text is one the planner folds, so the value turns
// on what the planner computes. A CHECK leaves the row to the server and names the setting. An
// expression function takes it from its context, answers as a session of that setting does, and
// does not compile for a context without it.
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
const digits = [1, -12]
// What a session of each number of digits answers for each expression: a value, or an SQLSTATE.
let answers: string[][]
let settings: ServerSettings
const contextOf = (extraFloatDigits: number): Partial<ServerSettings> => ({
  ...settings,
  extraFloatDigits,
})
const digitless = (): Partial<ServerSettings> => {
  const { extraFloatDigits: _, ...others } = settings
  return others
}

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string

beforeAll(async () => {
  const db = new PGlite()
  try {
    settings = await pgliteSettings(db)
    answers = []
    for (const count of digits) {
      await db.exec(`SET extra_float_digits = ${count}`)
      const session: string[] = []
      for (const statement of expressions.split(/^-- name: .*$/mu).slice(1))
        session.push(
          await db
            .query<{ value: unknown }>(
              statement.replace('@n', '$1'),
              statement.includes('@n') ? [3] : [],
            )
            .then(
              (result) => String(result.rows[0]!.value),
              (error: { code: string }) => error.code,
            ),
        )
      answers.push(session)
    }
  } finally {
    await db.close()
  }
  expect(answers[0]).not.toEqual(answers[1])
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
    validatePublicThirdsChecks(row: object): { ok: boolean }
  }
  expect(
    checks
      .evaluatePublicThirdsChecks({ n: 3 })
      .map(({ constraint, result }) => shown(constraint, result.error!)),
  ).toEqual(expected)
  expect(checks.validatePublicThirdsChecks({ n: 3 })).toMatchObject({ ok: true })
  type Run = (...args: object[]) => { ok: boolean; value?: unknown; error?: { code: string } }
  const functions = await Promise.all(
    ['PlannedThird', 'RowThird', 'PlannedChoice'].map(async (name) => {
      const module = (await import(
        join(root, `generated/expressions/runtime/thirds/${name}.ts`)
      )) as Record<string, Run>
      return module[name[0]!.toLowerCase() + name.slice(1)]!
    }),
  )
  for (const [index, count] of digits.entries()) {
    const context = await typescriptContext(contextOf(count))
    expect(
      functions
        .map((call) => call(context, { n: 3 }))
        .map((result) => (result.ok ? String(result.value) : result.error!.code)),
    ).toEqual(answers[index])
  }
  await writeFile(
    join(root, 'usage.ts'),
    `import { plannedThird } from './generated/expressions/runtime/thirds/PlannedThird.js'
import type { PlannedThirdContext } from './generated/expressions/types/thirds/PlannedThird.js'
declare const complete: PlannedThirdContext
declare const digitless: Omit<PlannedThirdContext, 'extraFloatDigits'>
void plannedThird(complete)
// @ts-expect-error the context does not tell the digits
void plannedThird(digitless)
`,
  )
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 120_000)

it('names in Go the settings a value waits on, as the CHECKs computing it do', async () => {
  const test = join(root, 'generated/go/expressions/thirds/waits_test.go')
  const goRun = () =>
    run(
      process.env.PGSID_GO_BINARY ?? 'go',
      ['test', '-count=1', './generated/go/expressions/thirds/'],
      { cwd: root },
    ).then(
      () => 'passed',
      (error: { stdout: string; stderr: string }) => error.stdout + error.stderr,
    )
  await writeFile(
    test,
    `package thirds

import (
	"errors"
	"fmt"
	"testing"

	"example.com/expression-waits/generated/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
)

${digits.map((count, index) => goContext(`context${index}`, contextOf(count))).join('\n')}
func shown[V any](value V, err error) string {
	var failure interface{ SQLState() string }
	if errors.As(err, &failure) {
		return failure.SQLState()
	}
	if text, ok := any(value).(pgsid.Null[string]); ok {
		return text.V
	}
	return fmt.Sprint(value)
}

func answers(ctx interface {
	PlannedThirdContext
	RowThirdContext
	PlannedChoiceContext
}) []string {
	three := int32(3)
	planned, plannedErr := PlannedThird(ctx, PlannedThirdParams{})
	row, rowErr := RowThird(ctx, RowThirdParams{N: pgsid.NullFromPtr(&three)})
	choice, choiceErr := PlannedChoice(ctx, PlannedChoiceParams{})
	return []string{shown(planned, plannedErr), shown(row, rowErr), shown(choice, choiceErr)}
}

func TestWaits(t *testing.T) {
${digits
  .map(
    (
      _,
      index,
    ) => `	if got, want := answers(context${index}()), []string{${answers[index]!.map((answer) => JSON.stringify(answer)).join(', ')}}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got %q, want %q", got, want)
	}`,
  )
  .join('\n')}
	// The same values in CHECKs are left to the server.
	if err := public.ValidatePublicThirdsChecks(public.PublicThirdsCheckInput{N: pgsid.KnownCheckValue(int32(3))}); err != nil {
		t.Fatalf("the CHECKs refuse the row: %v", err)
	}
}
`,
  )
  expect(await goRun()).toBe('passed')
  await writeFile(
    test,
    `package thirds

import (
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

${goContext('digitless', digitless())}
func TestWaits(t *testing.T) {
	_, _ = PlannedThird(digitless(), PlannedThirdParams{})
}
`,
  )
  expect(await goRun()).toContain('digitlessSettings does not implement PlannedThirdContext')
}, 600_000)

it.skipIf(!cargoAvailable)(
  'names in Rust the settings a value waits on, as the CHECKs computing it do',
  async () => {
    const cargoRun = (command: string) =>
      run(cargo, [command, '--offline', '--quiet'], {
        cwd: root,
        env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      }).then(
        ({ stdout }) => stdout,
        (error: { stdout: string; stderr: string }) => error.stdout + error.stderr,
      )
    const main = (body: string) => `mod db;
mod expressions {
    pub mod thirds;
}

use db::pgsid::ExpressionError;
use expressions::thirds as e;

fn shown<V: std::fmt::Display>(result: Result<V, ExpressionError>) -> String {
    match result {
        Ok(value) => value.to_string(),
        Err(ExpressionError::Sql(error)) => error.code().to_owned(),
        Err(error) => panic!("{error}"),
    }
}

fn main() {
${body}
    // The same values in CHECKs are left to the server.
    let row = db::public::ThirdsCheckInput { n: pgsid::CheckValue::Value(3) };
    assert!(row.evaluate().iter().all(|check| check.result.is_err()), "{:?}", row.evaluate());
    assert!(row.validate().is_ok());
}
`
    await writeFile(
      join(root, 'src/main.rs'),
      main(
        digits
          .map(
            (count) => `    let ctx = ${rustContext(contextOf(count))};
    println!("{}", shown(e::planned_third(&ctx).map(Option::unwrap).map_err(Into::into)));
    println!("{}", shown(e::row_third(&ctx, &e::RowThirdParams { n: Some(3) }).map(Option::unwrap).map_err(Into::into)));
    println!("{}", shown(e::planned_choice(&ctx).map_err(Into::into)));`,
          )
          .join('\n'),
      ),
    )
    expect((await cargoRun('run')).trim().split('\n')).toEqual(answers.flat())
    await writeFile(
      join(root, 'src/main.rs'),
      main(`    let _ = shown::<String>(Ok(String::new()));
    let _ = e::planned_third(&${rustContext(digitless())});`),
    )
    expect(await cargoRun('check')).toContain('HasExtraFloatDigits')
  },
  1_000_000,
)
