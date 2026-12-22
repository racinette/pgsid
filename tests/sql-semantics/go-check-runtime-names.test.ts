import { afterAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'

// The CHECK runtime lives in the value package and in an internal package beneath each query
// output, so a schema package declares only its own objects' names, and a table may take any of
// the names the runtime declared in it before.
const names = [
  'check_evaluation',
  'check_optional',
  'check_value',
  'known_check_value',
  'null_check_value',
  'check_input_error',
  'check_reading',
  'check_parameter',
  'read_check_parameter',
  'check_unsent',
  'eval_value',
  'sql_text',
  'sql_integer',
  'sql_boolean',
  'sql_float',
  'parameter_error',
  'parameter_reading_error',
]
const schema = names
  .map(
    (name) =>
      `CREATE TABLE ${name} (id integer PRIMARY KEY, n integer CHECK (n > 0), t text CHECK (t <> ''));`,
  )
  .join('\n')
const queries = `-- name: AddEvaluation :exec
INSERT INTO check_evaluation (id, n, t) VALUES (@id, @n, @t);
`
const goTest = `package public

import (
	"encoding/json"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func TestNamedAsTheRuntime(t *testing.T) {
	var _ CheckEvaluation
	var _ EvalValue
	results := map[string]string{}
	failure := ValidatePublicCheckEvaluationChecks(PublicCheckEvaluationCheckInput{
		Id: pgsid.KnownCheckValue(int32(1)),
		N:  pgsid.KnownCheckValue(int32(0)),
	})
	results["violation"] = failure.Error()
	if ValidatePublicSqlTextChecks(PublicSqlTextCheckInput{N: pgsid.NullCheckValue[int32]()}) == nil {
		results["null"] = "passes"
	}
	n, text := int32(1), ""
	results["row"] = ValidatePublicCheckValueRow(CheckValue{Id: 1, N: pgsid.NullFromPtr(&n), T: pgsid.NullFromPtr(&text)}).Error()
	evaluations, err := EvaluatePublicKnownCheckValueChecks(PublicKnownCheckValueCheckInput{N: pgsid.KnownCheckValue(int32(2))})
	if err != nil {
		t.Fatal(err)
	}
	value, _ := evaluations[0].Result()
	results["evaluation"] = evaluations[0].Constraint()
	if value.Valid && value.V {
		results["evaluation"] += " true"
	}
	document, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("PGSID_RUNTIME_NAMES"), document, 0o600); err != nil {
		t.Fatal(err)
	}
}
`

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('generates and runs Go for tables named as the former runtime names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-runtime-names-'))
  roots.push(root)
  await mkdir(join(root, 'queries'), { recursive: true })
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/evaluations.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    go:
      schema: { outDir: generated/schema }
      queries: { out: { queries: generated/queries } }
`,
  )
  await writeGoModule(root, 'example.com/runtime-names')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  await writeFile(join(root, 'generated/schema/public/runtime_names_test.go'), goTest)
  const env = {
    ...process.env,
    GOFLAGS: '-mod=mod',
    GOPROXY: 'off',
    GOTOOLCHAIN: 'local',
    PGSID_RUNTIME_NAMES: join(root, 'results.json'),
  }
  const go = process.env['PGSID_GO_BINARY'] ?? 'go'
  for (const args of [
    ['vet', './...'],
    ['test', '-count=1', './generated/schema/public/'],
  ])
    await promisify(execFile)(go, args, { cwd: root, env, timeout: 240_000 }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr, { cause: error })
      },
    )
  expect(JSON.parse(await readFile(env.PGSID_RUNTIME_NAMES, 'utf8'))).toEqual({
    violation:
      'new row for relation "check_evaluation" violates check constraint "check_evaluation_n_check"',
    null: 'passes',
    row: 'new row for relation "check_value" violates check constraint "check_value_t_check"',
    evaluation: 'known_check_value_n_check true',
  })
}, 300_000)
