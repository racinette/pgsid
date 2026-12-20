import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { checkNestingLimit } from '../../src/sql-semantics/catalog-checks.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

const run = promisify(execFile)
const range = (count: number) => Array.from({ length: count }, (_, index) => index)

// CASE expressions nested `depth` deep: n's value where it is one of the `depth` values from
// `offset`, -1 otherwise. Its CHECK nests five expressions deeper than the CASEs.
const nestedCase = (depth: number, offset = 0) =>
  range(depth).reduce((inner, k) => `CASE WHEN n = ${k + offset} THEN ${k} ELSE ${inner} END`, '-1')
const copies = 10
const checks = [
  `CONSTRAINT at_limit CHECK (${nestedCase(checkNestingLimit - 5)} >= 0)`,
  `CONSTRAINT beyond_limit CHECK (${nestedCase(checkNestingLimit - 4)} >= -1)`,
  `CONSTRAINT flat_case CHECK (CASE ${range(90)
    .map((k) => `WHEN n = ${k} THEN ${k}`)
    .join(' ')} ELSE -1 END >= 0)`,
  `CONSTRAINT sum_chain CHECK (n${' + 1'.repeat(90)} > 0)`,
  `CONSTRAINT and_chain CHECK (${range(1000)
    .map((k) => `n <> ${k + 1000}`)
    .join(' AND ')})`,
  `CONSTRAINT or_chain CHECK (${range(300)
    .map((k) => `n - ${k} = 0`)
    .join(' OR ')})`,
  ...range(copies).map(
    (copy) => `CONSTRAINT case_copy_${copy} CHECK (${nestedCase(60, -copy)} >= -1)`,
  ),
]
const schema = `CREATE TABLE wide (n integer,\n  ${checks.join(',\n  ')}\n);\n`

const refusal = `unsupported: CHECK "beyond_limit" nests ${checkNestingLimit + 1} expressions deep, beyond the ${checkNestingLimit} the generator handles`
// Each row's results, ordered as text.
const expected = (
  [
    [5, { and_chain: true, at_limit: true, flat_case: true, or_chain: true, sum_chain: true }],
    [
      1000,
      { and_chain: false, at_limit: false, flat_case: false, or_chain: false, sum_chain: true },
    ],
    [
      -200,
      { and_chain: true, at_limit: false, flat_case: false, or_chain: false, sum_chain: false },
    ],
  ] as const
).map(([n, results]) =>
  [
    n,
    ...Object.entries({
      ...results,
      beyond_limit: refusal,
      ...Object.fromEntries(range(copies).map((copy) => [`case_copy_${copy}`, true])),
    })
      .map(([constraint, result]) => `${constraint}=${result}`)
      .sort(),
  ].join('; '),
)
const rows = expected.map((line) => Number(line.split(';')[0]))

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-check-long-expressions-'))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(
    join(root, 'queries/rows.sql'),
    '-- name: InsertWide :exec\nINSERT INTO wide (n) VALUES (@n);\n',
  )
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: rust/src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-check-long-expressions')
  await writeRustCrate(join(root, 'rust'), 'pgsid-check-long-expressions')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
}, 600_000)
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

it('evaluates long CHECKs in TypeScript, and refuses one nested beyond the limit', async () => {
  const { evaluatePublicWideChecks } = (await import(
    join(root, 'generated/schema/public/checks.ts')
  )) as {
    evaluatePublicWideChecks(row: { n: number }): {
      ok: true
      value: {
        constraint: string
        result:
          | { ok: true; value: boolean | null }
          | { ok: false; error: { kind: string; message: string } }
      }[]
    }
  }
  const lines = rows.map((n) =>
    [
      n,
      ...evaluatePublicWideChecks({ n })
        .value.map(
          ({ constraint, result }) =>
            `${constraint}=${result.ok ? result.value : `${result.error.kind}: ${result.error.message}`}`,
        )
        .sort(),
    ].join('; '),
  )
  expect(lines).toEqual(expected)
})

it('evaluates long CHECKs in Go, and refuses one nested beyond the limit', async () => {
  await mkdir(join(root, 'cmd/long'), { recursive: true })
  await writeFile(
    join(root, 'cmd/long/main.go'),
    `package main

import (
	"fmt"
	"sort"
	"strings"

	"example.com/pgsid-check-long-expressions/generated/go/schema/pgsid"
	"example.com/pgsid-check-long-expressions/generated/go/schema/public"
)

func main() {
	for _, n := range []int32{${rows.join(', ')}} {
		evaluations, err := public.EvaluatePublicWideChecks(public.PublicWideCheckInput{N: pgsid.KnownCheckValue(n)})
		if err != nil {
			panic(err)
		}
		results := []string{}
		for _, evaluation := range evaluations {
			value, failure := evaluation.Result()
			result := "null"
			if unsupported, ok := failure.(*pgsid.Unsupported); ok {
				result = "unsupported: " + unsupported.Reason()
			} else if failure != nil {
				result = failure.Error()
			} else if value.Valid {
				result = fmt.Sprint(value.V)
			}
			results = append(results, evaluation.Constraint()+"="+result)
		}
		sort.Strings(results)
		fmt.Printf("%d; %s\\n", n, strings.Join(results, "; "))
	}
}
`,
  )
  const result = await run(process.env.PGSID_GO_BINARY ?? 'go', ['run', './cmd/long'], {
    cwd: root,
    env: { ...process.env, GOTOOLCHAIN: 'local' },
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
  expect(result.stdout.trim().split('\n')).toEqual(expected)
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'evaluates long CHECKs in Rust, and refuses one nested beyond the limit',
  async () => {
    await writeFile(
      join(root, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    for n in [${rows.join(', ')}] {
        let mut results: Vec<String> = WideCheckInput { n: CheckValue::Value(n) }
            .evaluate()
            .into_iter()
            .map(|evaluation| {
                let result = match evaluation.result {
                    Ok(Some(value)) => value.to_string(),
                    Ok(None) => "null".to_owned(),
                    Err(CheckFailure::Unsupported { reason }) => format!("unsupported: {reason}"),
                    Err(failure) => failure.to_string(),
                };
                format!("{}={result}", evaluation.constraint)
            })
            .collect();
        results.sort();
        println!("{n}; {}", results.join("; "));
    }
}
`,
    )
    const result = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(root, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout.trim().split('\n')).toEqual(expected)
  },
  1_000_000,
)
