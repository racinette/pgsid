import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../../src/project-runtime.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

const run = promisify(execFile)
const range = (count: number) => Array.from({ length: count }, (_, index) => index)

// Argument k is NULL while k < n, so n is the position of the first one that is not, and is k
// computed as one that could fail; the one at `failing` computes d / d first, which fails where
// d = 0 and it is reached.
const failing = 150
const coalesce = (count: number) =>
  `COALESCE(${range(count)
    .map((k) =>
      k === failing
        ? `CASE WHEN ${k} < n THEN NULLIF(d / d, 1) ELSE ${k} END`
        : `CASE WHEN ${k} < n THEN NULL ELSE n * 0 + ${k} END`,
    )
    .join(', ')}) % 2 = 0`
// Every WHEN and THEN of the CASE, and each field of the rows, computes something that can fail.
const flatCase = (count: number) =>
  `CASE ${range(count)
    .map((k) => `WHEN n + ${k} = 0 THEN n * ${k}`)
    .join(' ')} ELSE n - 1 END >= 0`
const rowCompare = (count: number) =>
  `ROW(${range(count)
    .map((k) => `n + ${k}`)
    .join(', ')}) < ROW(${range(count)
    .map((k) => `d * ${k}`)
    .join(', ')})`

const outputs = {
  typescript: 'generated/schema/pgsid/evaluator/checks.ts',
  go: 'generated/go/schema/public/internal/evaluator/checks.go',
  rust: 'rust/src/db/pgsid/evaluator/checks.rs',
} as const

async function project(check: string, name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `pgsid-check-long-choices-${name}-`))
  await mkdir(join(root, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await writeFile(
    join(root, 'schema.sql'),
    `CREATE TABLE wide (n integer, d integer, CONSTRAINT choice CHECK (${check}));\n`,
  )
  await writeFile(
    join(root, 'queries/rows.sql'),
    '-- name: InsertWide :exec\nINSERT INTO wide (n, d) VALUES (@n, @d);\n',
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
  await writeGoModule(root, `example.com/pgsid-check-long-choices-${name}`)
  await writeRustCrate(join(root, 'rust'), `pgsid-check-long-choices-${name}`)
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  return root
}

// Each target's evaluator source, without the indentation that nesting adds to each line.
async function sizes(root: string): Promise<Record<keyof typeof outputs, number>> {
  const measured = await Promise.all(
    Object.entries(outputs).map(async ([target, path]) => {
      const text = await readFile(join(root, path), 'utf8')
      return [target, text.replace(/^[ \t]+/gmu, '').length] as const
    }),
  )
  return Object.fromEntries(measured) as Record<keyof typeof outputs, number>
}

const roots: string[] = []
let coalesceRoot: string
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
})

beforeAll(async () => {
  coalesceRoot = await project(coalesce(300), 'coalesce')
  roots.push(coalesceRoot)
}, 900_000)

it.each([
  ['COALESCE', 'coalesce', coalesce, 100, 300],
  ['a CASE of many WHENs', 'case', flatCase, 30, 90],
  ['a row comparison', 'row', rowCompare, 100, 300],
] as const)(
  'generates %s in a size linear in its parts',
  async (_, name, check, few, many) => {
    const small = await project(check(few), `${name}-few`)
    roots.push(small)
    const large = check === coalesce ? coalesceRoot : await project(check(many), `${name}-many`)
    if (large !== coalesceRoot) roots.push(large)
    const [fewSizes, manySizes] = [await sizes(small), await sizes(large)]
    for (const target of Object.keys(outputs) as (keyof typeof outputs)[])
      expect(manySizes[target], target).toBeLessThan((many / few) * 1.1 * fewSizes[target])
  },
  900_000,
)

// Rows as [n, d]: the first argument that is not NULL at the start, in the middle and at the end;
// none; the failing argument after the first that is not NULL, and so not computed, at it, and
// before it.
const rows = [
  [0, 1],
  [151, 1],
  [299, 1],
  [300, 1],
  [10, 0],
  [150, 0],
  [200, 0],
] as const

let expected: string[]
beforeAll(async () => {
  const pg = await PGlite.create()
  try {
    expected = []
    for (const [n, d] of rows) {
      const result = await pg
        .query<{ result: string | null }>(
          `SELECT (${coalesce(300)})::text AS result FROM (VALUES ($1::integer, $2::integer)) AS wide(n, d)`,
          [n, d],
        )
        .then(
          ({ rows }) => String(rows[0]!.result === null ? null : rows[0]!.result === 'true'),
          (error: Error) => `error: ${error.message}`,
        )
      expected.push(`${n} ${d}: ${result}`)
    }
  } finally {
    await pg.close()
  }
  expect(expected.filter((line) => line.includes('error'))).toEqual([
    '200 0: error: division by zero',
  ])
}, 600_000)

// The server's error and each target's are compared by the server's message.
const decided = (lines: string[]) =>
  lines.map((line) =>
    line.replace(/^(\d+ \d+: )error: .*division by zero.*$/u, '$1error: division by zero'),
  )

it('decides a COALESCE of 300 arguments as the server does in TypeScript', async () => {
  const { evaluatePublicWideChecks } = (await import(
    join(coalesceRoot, 'generated/schema/public/checks.ts')
  )) as {
    evaluatePublicWideChecks(row: { n: number; d: number }): {
      ok: true
      value: {
        result:
          | { ok: true; value: boolean | null }
          | { ok: false; error: { kind: string; message: string } }
      }[]
    }
  }
  const lines = rows.map(([n, d]) => {
    const { result } = evaluatePublicWideChecks({ n, d }).value[0]!
    return `${n} ${d}: ${result.ok ? result.value : `error: ${result.error.message}`}`
  })
  expect(decided(lines)).toEqual(expected)
})

it('decides a COALESCE of 300 arguments as the server does in Go', async () => {
  await mkdir(join(coalesceRoot, 'cmd/choices'), { recursive: true })
  await writeFile(
    join(coalesceRoot, 'cmd/choices/main.go'),
    `package main

import (
	"fmt"

	"example.com/pgsid-check-long-choices-coalesce/generated/go/schema/pgsid"
	"example.com/pgsid-check-long-choices-coalesce/generated/go/schema/public"
)

func main() {
	for _, row := range [][2]int32{${rows.map(([n, d]) => `{${n}, ${d}}`).join(', ')}} {
		n, d := row[0], row[1]
		evaluations, err := public.EvaluatePublicWideChecks(public.PublicWideCheckInput{N: pgsid.KnownCheckValue(n), D: pgsid.KnownCheckValue(d)})
		if err != nil {
			panic(err)
		}
		value, failure := evaluations[0].Result()
		result := "null"
		if failure != nil {
			result = "error: " + failure.Error()
		} else if value.Valid {
			result = fmt.Sprint(value.V)
		}
		fmt.Printf("%d %d: %s\\n", n, d, result)
	}
}
`,
  )
  const result = await run(process.env.PGSID_GO_BINARY ?? 'go', ['run', './cmd/choices'], {
    cwd: coalesceRoot,
    env: { ...process.env, GOTOOLCHAIN: 'local' },
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout: string; stderr: string }) => {
    throw new Error(error.stdout + error.stderr, { cause: error })
  })
  expect(decided(result.stdout.trim().split('\n'))).toEqual(expected)
}, 600_000)

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
  'decides a COALESCE of 300 arguments as the server does in Rust',
  async () => {
    await writeFile(
      join(coalesceRoot, 'rust/src/main.rs'),
      `mod db;

use db::pgsid::*;
use db::public::*;

fn main() {
    for (n, d) in [${rows.map(([n, d]) => `(${n}, ${d})`).join(', ')}] {
        let evaluation = WideCheckInput { n: CheckValue::Value(n), d: CheckValue::Value(d) }
            .evaluate()
            .remove(0);
        let result = match evaluation.result {
            Ok(Some(value)) => value.to_string(),
            Ok(None) => "null".to_owned(),
            Err(failure) => format!("error: {failure}"),
        };
        println!("{n} {d}: {result}");
    }
}
`,
    )
    const result = await run(cargo, ['run', '--offline', '--quiet'], {
      cwd: join(coalesceRoot, 'rust'),
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(decided(result.stdout.trim().split('\n'))).toEqual(expected)
  },
  1_000_000,
)
