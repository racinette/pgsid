import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import {
  goSettings,
  pgliteSettings,
  rustSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { evaluating } from './check-evaluations.js'

const run = promisify(execFile)

// A number's XPath text follows the session's extra_float_digits, which the project does not
// declare. The table's CHECKs and the expressions compute the same text: from constants, or for
// each row or argument. A CASE over the constant text is one the planner folds, so the value turns
// on what the planner computes. A CHECK leaves the row to the server and names the setting. An
// expression function answers as a session of the setting it is given does, and given none throws
// or panics naming it.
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
  waits: ['extraFloatDigits'],
  message: 'XPath numeric XML output needs extraFloatDigits matching the PostgreSQL session.',
}
const undecided = (name: string): string =>
  `${name} database ${JSON.stringify(thirdDigits.waits)} ${thirdDigits.message}`
// What each expression's function throws or panics with, given every setting but the digits. The
// integer the CASE gives keeps the evaluator's reason in its binary form, which Rust reads, and not
// in its text, so there the function names the absent setting it reads.
const unanswered = (choice: string): string[] =>
  Object.entries({
    PlannedThird: thirdDigits.message,
    RowThird: thirdDigits.message,
    PlannedChoice: choice,
  }).map(([name, reason]) => `pgsid: ${name} is unanswered: ${reason} (waits on extraFloatDigits)`)
const asText = unanswered('The value depends on the database or the session.')
const expected = [undecided('planned_third'), undecided('row_third')]
const digits = [1, -12]
// What a session of each number of digits answers for each expression: a value, or an SQLSTATE.
let answers: string[][]
let settings: ServerSettings
const settingsOf = (extraFloatDigits: number): Partial<ServerSettings> => ({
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
    const known = await typescriptSettings(settingsOf(count))
    expect(
      functions
        .map((call) => call(known, { n: 3 }))
        .map((result) => (result.ok ? String(result.value) : result.error!.code)),
    ).toEqual(answers[index])
  }
  const lacking = await typescriptSettings(digitless())
  for (const [index, call] of functions.entries())
    expect(() => call(lacking, { n: 3 })).toThrow(
      expect.objectContaining({ message: asText[index], settings: ['extraFloatDigits'] }),
    )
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

${digits.map((count, index) => goSettings(`settings${index}`, settingsOf(count))).join('\n')}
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

func answers(settings pgsid.Settings) []string {
	three := int32(3)
	planned, plannedErr := PlannedThird(settings, PlannedThirdParams{})
	row, rowErr := RowThird(settings, RowThirdParams{N: pgsid.NullFromPtr(&three)})
	choice, choiceErr := PlannedChoice(settings, PlannedChoiceParams{})
	return []string{shown(planned, plannedErr), shown(row, rowErr), shown(choice, choiceErr)}
}

${goSettings('digitless', digitless())}
func panicked(call func()) (message string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			message = fmt.Sprint(recovered)
		}
	}()
	call()
	return "answered"
}

func TestWaits(t *testing.T) {
${digits
  .map(
    (
      _,
      index,
    ) => `	if got, want := answers(settings${index}()), []string{${answers[index]!.map((answer) => JSON.stringify(answer)).join(', ')}}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got %q, want %q", got, want)
	}`,
  )
  .join('\n')}
	three := int32(3)
	for index, call := range []func(pgsid.Settings){
		func(settings pgsid.Settings) { _, _ = PlannedThird(settings, PlannedThirdParams{}) },
		func(settings pgsid.Settings) {
			_, _ = RowThird(settings, RowThirdParams{N: pgsid.NullFromPtr(&three)})
		},
		func(settings pgsid.Settings) { _, _ = PlannedChoice(settings, PlannedChoiceParams{}) },
	} {
		want := []string{${asText.map((message) => JSON.stringify(message)).join(', ')}}[index]
		if got := panicked(func() { call(digitless()) }); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
	// The same values in CHECKs are left to the server.
	if err := public.ValidatePublicThirdsChecks(public.PublicThirdsCheckInput{N: pgsid.KnownCheckValue(int32(3))}); err != nil {
		t.Fatalf("the CHECKs refuse the row: %v", err)
	}
}
`,
  )
  expect(await goRun()).toBe('passed')
}, 600_000)

it.skipIf(!cargoAvailable)(
  'names in Rust the settings a value waits on, as the CHECKs computing it do',
  async () => {
    const cargoRun = () =>
      run(cargo, ['run', '--offline', '--quiet'], {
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
            (count) => `    let settings = ${rustSettings(settingsOf(count))};
    println!("{}", shown(e::planned_third(&settings).map(Option::unwrap).map_err(Into::into)));
    println!("{}", shown(e::row_third(&settings, &e::RowThirdParams { n: Some(3) }).map(Option::unwrap).map_err(Into::into)));
    println!("{}", shown(e::planned_choice(&settings).map_err(Into::into)));`,
          )
          .join('\n'),
      ),
    )
    expect((await cargoRun()).trim().split('\n')).toEqual(answers.flat())
    await writeFile(
      join(root, 'src/main.rs'),
      main(`    let _ = shown::<String>(Ok(String::new()));
    let settings = ${rustSettings(digitless())};
    let calls: [&dyn Fn(); 3] = [
        &|| drop(e::planned_third(&settings)),
        &|| drop(e::row_third(&settings, &e::RowThirdParams { n: Some(3) })),
        &|| drop(e::planned_choice(&settings)),
    ];
    std::panic::set_hook(Box::new(|_| ()));
    for call in calls {
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| call())).unwrap_err();
        println!("{}", panic.downcast::<String>().unwrap());
    }`),
    )
    expect((await cargoRun()).trim().split('\n')).toEqual(unanswered(thirdDigits.message))
  },
  1_000_000,
)
