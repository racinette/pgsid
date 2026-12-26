import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { goDeclared, rustDeclaration, settingsOf } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

// Validators as a project gets them: of a domain and a table whose checks read no setting, of ones
// whose checks read some, and of a table whose columns mix both.

const run = promisify(execFile)
const schema = `CREATE DOMAIN "Positive" AS integer CHECK (VALUE > 0);
CREATE DOMAIN "Late" AS text CHECK (VALUE > 'B');
CREATE TABLE rooms (room "Positive", beds integer CONSTRAINT some_beds CHECK (beds > 0));
CREATE TABLE guests (guest "Late", town text CONSTRAINT late_town CHECK (town > 'B'));
CREATE TABLE stays (room "Positive", guest "Late", nights integer CONSTRAINT some_nights CHECK (nights > 0));
`
const known = { defaultCollation: 'C', serverEncoding: 'UTF8' } as const

// What the server says of each value given, and whether a setting decides it.
const given: { sql: string; settings: boolean }[] = [
  { sql: 'SELECT 0::"Positive"', settings: false },
  { sql: 'SELECT \'A\'::"Late"', settings: true },
  { sql: 'INSERT INTO rooms VALUES (0, 1)', settings: false },
  { sql: 'INSERT INTO rooms VALUES (1, 0)', settings: false },
  { sql: "INSERT INTO guests VALUES ('A', 'C')", settings: true },
  { sql: "INSERT INTO guests VALUES ('C', 'A')", settings: true },
  { sql: "INSERT INTO stays VALUES (0, 'C', 1)", settings: false },
  { sql: "INSERT INTO stays VALUES (1, 'A', 1)", settings: true },
  { sql: "INSERT INTO stays VALUES (1, 'C', 0)", settings: false },
  { sql: "INSERT INTO stays VALUES (1, 'C', 1)", settings: false },
]

// How many checks each evaluator gives: a table's own, with those of its columns' domains.
const withDomains = [1, 1, 2, 2, 3]

let root: string
type Verdict = { message: string; constraint: string | undefined } | null
let server: Verdict[]
const expected = <Said>(said: (verdict: Verdict) => Said): { unknown: Said[]; known: Said[] } => ({
  unknown: server.map((verdict, index) => said(given[index]!.settings ? null : verdict)),
  known: server.map(said),
})
const messageOf = (verdict: Verdict): string => verdict?.message ?? 'accepted'

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-validator-settings-'))
  await writeGoModule(root, 'example.com/validators')
  await writeRustCrate(root, 'pgsid-validator-settings')
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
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
      schema: { outDir: src/db }
`,
  )
  expect((await buildProject({ baseDirectory: root })).state.diagnostics).toEqual([])
  const db = await PGlite.create()
  try {
    await db.exec(schema)
    // The database compares by the collation the settings name.
    expect((await db.query("SELECT 'a' > 'B' AS above")).rows).toEqual([{ above: true }])
    server = []
    for (const { sql } of given)
      server.push(
        await db.query(sql).then(
          () => null,
          ({ message, constraint }: Error & { constraint?: string }) => ({ message, constraint }),
        ),
      )
  } finally {
    await db.close()
  }
}, 300_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it('take the settings only where a check reads one, in TypeScript', async () => {
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { Settings } from '@pgsid/runtime/settings'
import * as checks from './generated/schema/public/checks.js'
import type { Late, Positive } from './generated/schema/public/domains.js'
const n = (value: number) => pg.must(pg.int4(value)).value
const room = (value: number) => n(value) as Positive
const guest = (value: string) => value as Late
export const validated = (settings: Settings) =>
  [
    checks.validatePublicPositiveDomainChecks({ value: room(0) }),
    checks.validatePublicLateDomainChecks(settings, { value: guest('A') }),
    checks.validatePublicRoomsChecks({ room: room(0), beds: n(1) }),
    checks.validatePublicRoomsRow({ room: room(1), beds: n(0) }),
    checks.validatePublicGuestsChecks(settings, { guest: guest('A'), town: 'C' }),
    checks.validatePublicGuestsRow(settings, { guest: guest('C'), town: 'A' }),
    checks.validatePublicStaysChecks(settings, { room: room(0), guest: guest('C'), nights: n(1) }),
    checks.validatePublicStaysChecks(settings, { room: room(1), guest: guest('A'), nights: n(1) }),
    checks.validatePublicStaysRow(settings, { room: room(1), guest: guest('C'), nights: n(0) }),
    checks.validatePublicStaysRow(settings, { room: room(1), guest: guest('C'), nights: n(1) }),
  ].map((result) => (result.ok ? 'accepted' : 'constraint' in result.error ? result.error.constraint : result.error.kind))
const count = (checks: { ok: true; value: readonly unknown[] } | { ok: false }) =>
  checks.ok ? checks.value.length : null
export const evaluated = (settings: Settings) => [
  count(checks.evaluatePublicPositiveDomainChecks({ value: room(1) })),
  count(checks.evaluatePublicLateDomainChecks(settings, { value: guest('C') })),
  count(checks.evaluatePublicRoomsChecks({ room: room(1), beds: n(1) })),
  count(checks.evaluatePublicGuestsChecks(settings, { guest: guest('C'), town: 'C' })),
  count(checks.evaluatePublicStaysChecks(settings, { room: room(1), guest: guest('C'), nights: n(1) })),
]
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  const usage = (await import(join(root, 'usage.ts'))) as {
    validated: (settings: object) => string[]
    evaluated: (settings: object) => (number | null)[]
  }
  expect({
    unknown: usage.validated({}),
    known: usage.validated(settingsOf(known)),
    evaluated: usage.evaluated({}),
  }).toEqual({
    ...expected((verdict) => verdict?.constraint ?? 'accepted'),
    evaluated: withDomains,
  })
}, 120_000)

it('take the settings only where a check reads one, in Go', async () => {
  await writeFile(
    join(root, 'main.go'),
    `package main

import (
	"encoding/json"
	"os"

	"example.com/pgsidtest"
	db "example.com/validators/generated/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
)

func validated(settings pgsid.Settings) []string {
	number, text := pgsid.KnownCheckValue[int32], pgsid.KnownCheckValue[string]
	// Values past their constructors, which refuse some of them.
	room := func(number int64) pgsid.CheckValue[db.Positive] { return pgsid.KnownCheckValue(pgsidtest.SentInteger[db.Positive](number)) }
	guest := func(text string) pgsid.CheckValue[db.Late] { return pgsid.KnownCheckValue(pgsidtest.SentText[db.Late](text)) }
	said := []string{}
	for _, failure := range []pgsid.CheckValidationFailure{
		db.ValidatePublicPositiveDomainChecks(db.PublicPositiveCheckInput{Value: room(0)}),
		db.ValidatePublicLateDomainChecks(settings, db.PublicLateCheckInput{Value: guest("A")}),
		db.ValidatePublicRoomsChecks(db.PublicRoomsCheckInput{Room: room(0), Beds: number(1)}),
		db.ValidatePublicRoomsRow(db.Rooms{Room: pgsid.Null[db.Positive]{V: db.MustNewPositive(1), Valid: true}, Beds: pgsid.Null[int32]{Valid: true}}),
		db.ValidatePublicGuestsChecks(settings, db.PublicGuestsCheckInput{Guest: guest("A"), Town: text("C")}),
		db.ValidatePublicGuestsRow(settings, db.Guests{Guest: pgsid.Null[db.Late]{V: pgsidtest.SentText[db.Late]("C"), Valid: true}, Town: pgsid.Null[string]{V: "A", Valid: true}}),
		db.ValidatePublicStaysChecks(settings, db.PublicStaysCheckInput{Room: room(0), Guest: guest("C"), Nights: number(1)}),
		db.ValidatePublicStaysChecks(settings, db.PublicStaysCheckInput{Room: room(1), Guest: guest("A"), Nights: number(1)}),
		db.ValidatePublicStaysChecks(settings, db.PublicStaysCheckInput{Room: room(1), Guest: guest("C"), Nights: number(0)}),
		db.ValidatePublicStaysChecks(settings, db.PublicStaysCheckInput{Room: room(1), Guest: guest("C"), Nights: number(1)}),
	} {
		if failure == nil {
			said = append(said, "accepted")
		} else {
			said = append(said, failure.Error())
		}
	}
	return said
}

func count(checks []pgsid.CheckEvaluation, err error) int {
	if err != nil {
		panic(err)
	}
	return len(checks)
}

func main() {
	var none pgsid.Settings
	json.NewEncoder(os.Stdout).Encode(map[string]any{
		"unknown": validated(none),
		"known": validated(${goDeclared(known)}),
		"evaluated": []int{
			count(db.EvaluatePublicPositiveDomainChecks(db.PublicPositiveCheckInput{})),
			count(db.EvaluatePublicLateDomainChecks(none, db.PublicLateCheckInput{})),
			count(db.EvaluatePublicRoomsChecks(db.PublicRoomsCheckInput{})),
			count(db.EvaluatePublicGuestsChecks(none, db.PublicGuestsCheckInput{})),
			count(db.EvaluatePublicStaysChecks(none, db.PublicStaysCheckInput{})),
		},
	})
}
`,
  )
  const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.'], { cwd: root })
  expect(JSON.parse(stdout)).toEqual({ ...expected(messageOf), evaluated: withDomains })
}, 300_000)

it('take the settings only where a check reads one, in Rust', async () => {
  await writeFile(
    join(root, 'src/main.rs'),
    `mod db;
use db::public::{GuestsCheckInput, Late, Positive, RoomsCheckInput, StaysCheckInput};
use pgsid::{CheckValue::{self, Value}, Settings};
${rustDeclaration(known)}
${rustDecoded}
fn late(text: &str) -> CheckValue<Late> { Value(sent_text(text)) }

fn stay(room: i32, guest: &str, nights: i32) -> StaysCheckInput {
    StaysCheckInput { room: Value(sent_integer(room)), guest: late(guest), nights: Value(nights) }
}

fn validated(settings: &Settings) -> Vec<String> {
    [
        sent_integer::<Positive>(0).validate_checks(),
        sent_text::<Late>("A").validate_checks(settings),
        RoomsCheckInput { room: Value(sent_integer(0)), beds: Value(1) }.validate(),
        RoomsCheckInput { room: Value(Positive::new(1).unwrap()), beds: Value(0) }.validate(),
        GuestsCheckInput { guest: late("A"), town: Value("C".to_owned()) }.validate(settings),
        GuestsCheckInput { guest: late("C"), town: Value("A".to_owned()) }.validate(settings),
        stay(0, "C", 1).validate(settings),
        stay(1, "A", 1).validate(settings),
        stay(1, "C", 0).validate(settings),
        stay(1, "C", 1).validate(settings),
    ]
    .into_iter()
    .map(|result| result.map_or_else(|error| error.to_string(), |()| "accepted".to_owned()))
    .collect()
}

fn main() {
    let none = Settings::default();
    let positive = Positive::new(1).unwrap();
    assert_eq!(positive.evaluate_checks().len(), Positive::check_value(Value(&positive)).len());
    println!("{}", serde_json::json!({
        "unknown": validated(&none),
        "known": validated(declared_settings()),
        "evaluated": [
            positive.evaluate_checks().len(),
            sent_text::<Late>("C").evaluate_checks(&none).len(),
            RoomsCheckInput::default().evaluate().len(),
            GuestsCheckInput::default().evaluate(&none).len(),
            stay(1, "C", 1).evaluate(&none).len(),
        ],
    }));
}
`,
  )
  const { stdout } = await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    ['run', '--offline', '--quiet'],
    {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      maxBuffer: 1 << 24,
    },
  )
  expect(JSON.parse(stdout)).toEqual({ ...expected(messageOf), evaluated: withDomains })
}, 600_000)
