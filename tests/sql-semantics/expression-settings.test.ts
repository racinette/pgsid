import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { publicValueConstructors } from './public-value-constructors.js'
import {
  goSettings,
  rustSettings,
  typescriptSettings,
  type ServerSettings,
} from '../support/expression-settings.js'

// An expression function answers by the settings each call gives it, so one process asks it as two
// sessions are answered. It takes them where its evaluation reads any, and not where it reads none.
// One that is absent is not known: a call whose answer turns on it throws or panics naming it, and
// any other answers. The project is compiled as generated, a table's validators and a query beside
// the expressions.
const schema = `CREATE TABLE stays (
  at timestamptz CONSTRAINT arrival CHECK (date_trunc('day', at) > '2020-01-01 00:00+00'::timestamptz),
  nights integer
);
CREATE TABLE rooms (beds integer CHECK (beds > 0));
`
const expressions = `-- name: Day
SELECT date_trunc('day', @at::timestamptz) AS value;

-- name: Next
SELECT @n::int4 + 1 AS value;

-- name: Later
SELECT @written::text::timestamptz > '2000-01-01 00:00+00'::timestamptz AS value;

-- name: Wave
SELECT sin(@x::float8) AS value;

-- name: Cents
SELECT scale(@n::int4::money::numeric) AS value;
`
const queries = `-- name: Stays :many
SELECT at, nights FROM stays WHERE at > @since;
-- name: AddStay :exec
INSERT INTO stays (at, nights) VALUES (@at, @nights);
-- name: AddRoom :exec
INSERT INTO rooms (beds) VALUES (@beds);
`
const unanswered = (name: string, ...absent: string[]): string =>
  `pgsid: ${name} is unanswered: The value depends on the database or the session. (waits on ${absent.join(', ')})`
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

let root: string
let at: bigint
// The day's start in each zone, as the server answers it, in microseconds since 1970.
let answers: bigint[]
let wave: number
let cents: number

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
    const [row] = (
      await db.query<{ wave: number; cents: number; locale: string }>(
        `SELECT sin(1e6::float8) AS wave, scale(1::int4::money::numeric) AS cents,
           current_setting('lc_monetary') AS locale`,
      )
    ).rows
    wave = row!.wave
    cents = row!.cents
    expect(row!.locale).toMatch(/^C(?:\.|$)/u)
  } finally {
    await db.close()
  }
  expect(new Set(answers).size).toBe(zones.length)
  root = await mkdtemp(join(tmpdir(), 'pgsid-expression-settings-'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  await mkdir(join(root, 'expressions'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'expressions/days.sql'), expressions)
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'queries/stays.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/*.sql]
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema, zod: true }
      queries:
        out:
          queries: { types: generated/queries/types, runtime: generated/queries/runtime }
      expressions:
        out:
          expressions: { types: generated/expressions/types, runtime: generated/expressions/runtime }
    go:
      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
      expressions:
        out:
          expressions: generated/go/expressions
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
      expressions:
        out:
          expressions: src/expressions
`,
  )
  await writeGoModule(root, 'example.com/expression-settings')
  await writeRustCrate(root, 'pgsid-expression-settings')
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

it('answers in TypeScript by the settings of each call', async () => {
  type Call = (...args: object[]) => unknown
  const load = async (name: string): Promise<Record<string, Call>> =>
    (await import(join(root, `generated/expressions/runtime/days/${name}.ts`))) as Record<
      string,
      Call
    >
  const day = (await load('Day'))['day']!
  const next = (await load('Next'))['next']!
  const { timestamptz } = await publicValueConstructors()
  const params = { at: timestamptz(at) }
  const known = await typescriptSettings(settingsIn(zones[0]!))
  for (const [index, zone] of zones.entries())
    expect(
      String(
        (
          day({ ...known, ...(await typescriptSettings({ timeZone: zone })) }, params) as {
            value: unknown
          }
        ).value,
      ),
      zone,
    ).toBe(String(timestamptz(answers[index]!)))
  expect(next).toHaveLength(1)
  expect(next({ n: 1 })).toEqual({ ok: true, value: 2 })

  const { timeZone: _, ...lacking } = known
  for (const settings of [lacking, { ...known, timeZone: undefined }])
    expect(() => day(settings, params)).toThrow(
      expect.objectContaining({ message: unanswered('Day', 'timeZone'), settings: ['timeZone'] }),
    )
  // The evaluator does not tell which of those it reads the answer turns on, so every absent one
  // is named.
  expect(() => day({}, params)).toThrow(
    expect.objectContaining({ settings: expect.arrayContaining(['timeZone']) }),
  )
  for (const settings of [lacking, {}]) {
    expect(day(settings, { at: null })).toEqual({ ok: true, value: null })
  }

  // A text that gives its own offset is the same instant in every zone.
  const later = (await load('Later'))['later']!
  expect(later(lacking, { written: instant })).toEqual({ ok: true, value: true })
  expect(() => later(lacking, { written: instant.slice(0, 19) })).toThrow(
    unanswered('Later', 'timeZone'),
  )

  // The C library alone tells the trigonometry, and the locale alone the digits of money.
  const sine = (await load('Wave'))['wave']!
  const scale = (await load('Cents'))['cents']!
  expect(
    sine(await typescriptSettings({ extraFloatDigits: 1, mathLibrary: 'musl' }), { x: 1e6 }),
  ).toEqual({
    ok: true,
    value: wave,
  })
  const digits = await typescriptSettings({ extraFloatDigits: 1 })
  expect(() => sine(digits, { x: 1e6 })).toThrow(unanswered('Wave', 'trigonometry'))
  expect(scale(await typescriptSettings({ moneyLocale: 'C' }), { n: 1 })).toEqual({
    ok: true,
    value: cents,
  })
  expect(() => scale({}, { n: 1 })).toThrow(unanswered('Cents', 'moneyFractionDigits'))

  const source = (path: string) => readFile(join(root, 'generated', path), 'utf8')
  expect(await source('expressions/runtime/days/Day.ts')).toContain(
    `/** Reads the settings serverEncoding, maxIdentifierBytes, timeZone. */
export function day(settings: pgsidSettings.Settings, params: DayParams)`,
  )
  expect(await source('expressions/runtime/days/Next.ts')).not.toMatch(/settings/iu)
  await writeFile(
    join(root, 'usage.ts'),
    `import { day } from './generated/expressions/runtime/days/Day.js'
import { next } from './generated/expressions/runtime/days/Next.js'
import { addStay } from './generated/queries/runtime/stays/AddStay.js'
import { addRoom } from './generated/queries/runtime/stays/AddRoom.js'
import { stays } from './generated/queries/runtime/stays/Stays.js'
import { validatePublicStaysChecks, validatePublicRoomsChecks } from './generated/schema/public/checks.js'
import { withRoomsChecks, withStaysChecks, roomsInsertSchema, staysInsertSchema } from './generated/schema/public/zod.js'
import { settings, type Settings } from '@pgsid/runtime'
import * as pg from '@pgsid/runtime/pg'
const zone = { timeZone: pg.must(settings.timeZone('UTC')) }
const copied: Settings = { ...zone, timeZone: undefined }
for (const given of [{}, zone, copied]) {
  void day(given, { at: null })
  void validatePublicStaysChecks(given, { at: null, nights: null })
  void withStaysChecks(given, staysInsertSchema)
}
// @ts-expect-error an expression that reads a setting takes the settings
void day({ at: null })
const n = pg.must(pg.int4(1)).value
void next({ n })
// @ts-expect-error an expression that reads no setting takes none
void next(zone, { n })
void validatePublicRoomsChecks({ beds: n })
// @ts-expect-error checks that read no setting take none
void validatePublicRoomsChecks(zone, { beds: n })
void withRoomsChecks(roomsInsertSchema)
export { addRoom, addStay, stays }
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
}, 120_000)

it('answers in Go by the settings of each call', async () => {
  const test = join(root, 'generated/go/expressions/days/settings_test.go')
  const go = (body: string, declarations: string) => `package days

import (
	"strings"
	"testing"
	"time"

	pgsid "github.com/racinette/pgsid/go"
)

func micros(value pgsid.Timestamptz) int64 {
	at, _ := value.Time()
	return at.UnixMicro()
}

func panicked(call func()) (message string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			message = recovered.(pgsid.UnansweredError).Error()
		}
	}()
	call()
	return "answered"
}

${declarations}
func TestSettings(t *testing.T) {
	at := time.UnixMicro(${at})
	params := DayParams{At: pgsid.Null[pgsid.Timestamptz]{V: pgsid.MustTimestamptzFromTime(at), Valid: true}}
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
          ) => `	if day, err := Day(settings${index}(), params); err != nil || micros(day.V) != ${answers[index]} {
		t.Errorf("${zone}: %v %v", day, err)
	}`,
        )
        .join('\n')}
	one := int32(1)
	if next, err := Next(NextParams{N: pgsid.NullFromPtr(&one)}); err != nil || next.V != 2 {
		t.Errorf("Next: %v %v", next, err)
	}
	copied := settings0()
	copied.TimeZone.V = pgsid.MustNewTimeZone("${zones[1]}")
	if day, err := Day(copied, params); err != nil || micros(day.V) != ${answers[1]} {
		t.Errorf("copied: %v %v", day, err)
	}
	lacking := settings0()
	lacking.TimeZone = pgsid.Null[pgsid.TimeZone]{}
	if got, want := panicked(func() { _, _ = Day(lacking, params) }), ${JSON.stringify(unanswered('Day', 'timeZone'))}; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	written, unzoned := "${instant}", "${instant.slice(0, 19)}"
	if later, err := Later(lacking, LaterParams{Written: pgsid.NullFromPtr(&written)}); err != nil || !later.V {
		t.Errorf("later: %v %v", later, err)
	}
	if got, want := panicked(func() { _, _ = Later(lacking, LaterParams{Written: pgsid.NullFromPtr(&unzoned)}) }), ${JSON.stringify(unanswered('Later', 'timeZone'))}; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := panicked(func() { _, _ = Day(pgsid.Settings{}, params) }); !strings.Contains(got, "timeZone") {
		t.Errorf("got %q", got)
	}
	for _, settings := range []pgsid.Settings{lacking, {}} {
		if day, err := Day(settings, DayParams{}); err != nil || day.Valid {
			t.Errorf("no instant: %v %v", day, err)
		}
	}`,
      zones.map((zone, index) => goSettings(`settings${index}`, settingsIn(zone))).join('\n'),
    ),
  )
  expect(await goRun()).toBe('passed')
  const files = await readdir(join(root, 'generated/go/expressions/days'))
  const sources = await Promise.all(
    files
      .filter((file) => file.endsWith('.go'))
      .map((file) => readFile(join(root, 'generated/go/expressions/days', file), 'utf8')),
  )
  expect(sources.join('\n')).toContain(
    '// Day reads the settings ServerEncoding, MaxIdentifierBytes, TimeZone.\nfunc Day(settings pgsid.Settings, params DayParams)',
  )
  await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['vet', './generated/...'], { cwd: root })
}, 600_000)

it.skipIf(!cargoAvailable)(
  'answers in Rust by the settings of each call',
  async () => {
    const main = (body: string) => `mod db;
mod expressions {
    pub mod days;
}
mod queries {
    pub mod stays;
}

use expressions::days::*;

fn micros(value: Option<pgsid::Timestamptz>) -> Option<i64> {
    value.map(|at| at.epoch_microseconds().to_i64().unwrap())
}

fn main() {
    let at = pgsid::Timestamptz::from_epoch_microseconds(${at}_i64).unwrap();
    let params = DayParams { at: Some(at) };
${body}
}
`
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
    await writeFile(
      join(root, 'src/main.rs'),
      main(
        `${zones
          .map(
            (zone) =>
              `    println!("{:?}", day(&${rustSettings(settingsIn(zone))}, &params).map(micros));`,
          )
          .join('\n')}
    println!("{:?}", next(&NextParams { n: Some(1) }));
    let known = ${rustSettings(settingsIn(zones[0]!))};
    let copied = pgsid::Settings { time_zone: Some(pgsid::TimeZone::new("${zones[1]}").unwrap()), ..known.clone() };
    println!("{:?}", day(&copied, &params).map(micros));
    std::panic::set_hook(Box::new(|_| ()));
    let zoneless = pgsid::Settings { time_zone: None, ..known.clone() };
    println!("{:?}", later(&zoneless, &LaterParams { written: Some("${instant}".to_owned()) }));
    let unzoned = LaterParams { written: Some("${instant.slice(0, 19)}".to_owned()) };
    let call = std::panic::AssertUnwindSafe(|| drop(later(&zoneless, &unzoned)));
    println!("{}", std::panic::catch_unwind(call).unwrap_err().downcast::<String>().unwrap());
    for lacking in [pgsid::Settings { time_zone: None, ..known }, pgsid::Settings::default()] {
        let call = std::panic::AssertUnwindSafe(|| drop(day(&lacking, &params)));
        let message = std::panic::catch_unwind(call).unwrap_err().downcast::<String>().unwrap();
        assert!(message.contains("timeZone"), "{message}");
        println!("{}", if lacking.server_encoding.is_some() { &message } else { "unanswered" });
        println!("{:?}", day(&lacking, &DayParams { at: None }).map(micros));
    }`,
      ),
    )
    expect((await cargoRun()).trim().split('\n')).toEqual([
      ...answers.map((answer) => `Ok(Some(${answer}))`),
      'Ok(Some(2))',
      `Ok(Some(${answers[1]}))`,
      'Ok(Some(true))',
      unanswered('Later', 'timeZone'),
      unanswered('Day', 'timeZone'),
      'Ok(None)',
      'unanswered',
      'Ok(None)',
    ])
    expect(await readFile(join(root, 'src/expressions/days.rs'), 'utf8')).toMatch(
      /\/\/\/ Reads the settings `server_encoding`, `max_identifier_bytes`, `time_zone`\.\npub fn day\(settings: &::pgsid::Settings, params: &DayParams\)/u,
    )
  },
  1_000_000,
)
