import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import {
  goContext,
  rustContext,
  typescriptContext,
  type ServerSettings,
} from '../support/expression-contexts.js'

// An expression function answers by the settings of the context each call gives it, so one process
// asks it as two sessions are answered. It takes a context where its evaluation reads settings,
// typed by those alone, and none where it reads none.
const expressions = `-- name: Day
SELECT date_trunc('day', @at::timestamptz) AS value;

-- name: Next
SELECT @n::int4 + 1 AS value;
`
const run = promisify(execFile)
const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

const instant = '2024-03-10 20:30:00+00'
const zones = ['UTC', 'Asia/Tokyo', 'America/New_York']
const settingsIn = (timeZone: string) =>
  ({
    serverEncoding: 'UTF8',
    clientEncoding: 'UTF8',
    maxIdentifierBytes: 63,
    timeZoneAbbreviations: 'Default',
    timeZone,
    dateStyle: { format: 'ISO', order: 'MDY' },
  }) satisfies Partial<ServerSettings>
const { timeZone: _, ...zoneless } = settingsIn('UTC')

let root: string
let at: bigint
// The day's start in each zone, as the server answers it, in microseconds since 1970.
let answers: bigint[]

beforeAll(async () => {
  const db = new PGlite()
  try {
    const micros = async (sql: string): Promise<bigint> =>
      BigInt(
        (
          await db.query<{ value: string }>(
            `SELECT (extract(epoch FROM ${sql}) * 1000000)::bigint::text AS value`,
          )
        ).rows[0]!.value,
      )
    at = await micros(`'${instant}'::timestamptz`)
    answers = []
    for (const zone of zones) {
      await db.exec(`SET TIME ZONE '${zone}'`)
      answers.push(await micros(`date_trunc('day', '${instant}'::timestamptz)`))
    }
  } finally {
    await db.close()
  }
  expect(new Set(answers).size).toBe(zones.length)
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-contexts-'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), 'CREATE TABLE unused (n integer);\n')
  await writeFile(join(root, 'expressions/days.sql'), expressions)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    # The declared zone is no part of an expression's answer.
    checks: { timeZone: Europe/Paris }
    typescript:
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
  await writeGoModule(root, 'example.com/expression-contexts')
  await writeRustCrate(root, 'pgsid-expression-contexts')
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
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

it('answers in TypeScript by the time zone of each context', async () => {
  const { day } = (await import(join(root, 'generated/expressions/runtime/days/Day.ts'))) as {
    day(context: object, params: object): unknown
  }
  const { next } = (await import(join(root, 'generated/expressions/runtime/days/Next.ts'))) as {
    next(params: object): unknown
  }
  for (const [index, zone] of zones.entries())
    expect(
      day(await typescriptContext(settingsIn(zone)), { at: { epochMicroseconds: at } }),
      zone,
    ).toEqual({ ok: true, value: { epochMicroseconds: answers[index] } })
  expect(next).toHaveLength(1)
  expect(next({ n: 1 })).toEqual({ ok: true, value: 2 })

  const types = await readFile(join(root, 'generated/expressions/types/days/Day.ts'), 'utf8')
  expect(/type DayContext = .*;/u.exec(types)![0].match(/"\w+"/gu)).toEqual([
    '"serverEncoding"',
    '"maxIdentifierBytes"',
    '"timeZoneAbbreviations"',
    '"timeZone"',
    '"dateStyle"',
  ])
  await writeFile(
    join(root, 'usage.ts'),
    `import { day } from './generated/expressions/runtime/days/Day.js'
import type { DayContext } from './generated/expressions/types/days/Day.js'
import { next } from './generated/expressions/runtime/days/Next.js'
import { pg } from '@pgsid/runtime'
declare const complete: DayContext
declare const zoneless: Omit<DayContext, 'timeZone'>
void day(complete, { at: null })
// @ts-expect-error the context has no time zone
void day(zoneless, { at: null })
const n = pg.int4.must(1).value
void next({ n })
// @ts-expect-error an expression that reads no setting takes no context
void next(complete, { n })
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 120_000)

it('answers in Go by the time zone of each context', async () => {
  const test = join(root, 'generated/go/expressions/days/contexts_test.go')
  const go = (body: string, declarations: string) => `package days

import (
	"testing"
	"time"

	pgsid "github.com/racinette/pgsid/go"
)

func micros(value pgsid.Timestamptz) int64 {
	at, _ := value.Time()
	return at.UnixMicro()
}

${declarations}
func TestContexts(t *testing.T) {
	at := time.UnixMicro(${at})
	params := DayParams{At: pgsid.Null[pgsid.Timestamptz]{V: pgsid.TimestamptzOf(at), Valid: true}}
${body}
}
`
  const goRun = () =>
    run(
      process.env['PGSID_GO_BINARY'] ?? 'go',
      ['test', '-count=1', './generated/go/expressions/days/'],
      { cwd: root },
    ).then(
      () => 'passed',
      (error: { stdout: string; stderr: string }) => error.stdout + error.stderr,
    )
  await writeFile(
    test,
    go(
      `${zones
        .map(
          (
            zone,
            index,
          ) => `	if day, err := Day(context${index}(), params); err != nil || micros(day.V) != ${answers[index]} {
		t.Errorf("${zone}: %v %v", day, err)
	}`,
        )
        .join('\n')}
	one := int32(1)
	if next, err := Next(NextParams{N: pgsid.NullFromPtr(&one)}); err != nil || next.V != 2 {
		t.Errorf("Next: %v %v", next, err)
	}`,
      zones.map((zone, index) => goContext(`context${index}`, settingsIn(zone))).join('\n'),
    ),
  )
  expect(await goRun()).toBe('passed')
  await writeFile(test, go('	_, _ = Day(zoneless(), params)', goContext('zoneless', zoneless)))
  expect(await goRun()).toContain('zonelessSettings does not implement DayContext')
}, 600_000)

it.skipIf(!cargoAvailable)(
  'answers in Rust by the time zone of each context',
  async () => {
    const main = (body: string) => `mod db;
mod expressions {
    pub mod days;
}

use expressions::days::*;

fn micros(value: Option<pgsid::Timestamptz>) -> Option<i64> {
    match value {
        Some(pgsid::Timestamptz::Finite(at)) => Some(at.timestamp_micros()),
        _ => None,
    }
}

fn main() {
    let at = chrono::DateTime::from_timestamp_micros(${at}).unwrap();
    let params = DayParams { at: Some(pgsid::Timestamptz::Finite(at)) };
${body}
}
`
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
    await writeFile(
      join(root, 'src/main.rs'),
      main(
        `${zones
          .map(
            (zone) =>
              `    println!("{:?}", day(&${rustContext(settingsIn(zone))}, &params).map(micros));`,
          )
          .join('\n')}
    println!("{:?}", next(&NextParams { n: Some(1) }));`,
      ),
    )
    expect((await cargoRun('run')).trim().split('\n')).toEqual([
      ...answers.map((answer) => `Ok(Some(${answer}))`),
      'Ok(Some(2))',
    ])
    await writeFile(
      join(root, 'src/main.rs'),
      main(`    let _ = day(&${rustContext(zoneless)}, &params);`),
    )
    expect(await cargoRun('check')).toContain('HasTimeZone')
  },
  1_000_000,
)
