import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fromPg } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { connected } from '../support/connected.js'
import { goDeclared, rustDeclaration, settingsOf } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

// One generated project's checks of text columns by the collation the catalog gives each operand,
// and the collations it exports: under the settings of a database whose default is C, and under
// those of one whose default no target implements. Each check is compared with what a server of
// that default says of the row, where it is decided, and is otherwise to wait on the default.

const run = promisify(execFile)
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

const checks: Record<string, string> = {
  as_c: `c < 'B'`,
  as_posix: `p < 'B'`,
  as_default: `d < 'B'`,
  as_name: `n < 'B'`,
  as_domain: `dc < 'B'`,
  over_domain: `dd < 'B'`,
  as_element: `a[1] < 'B'`,
  as_field: `(f).c < 'B'`,
  written: `d COLLATE "POSIX" < 'B'`,
  yields: `c < d`,
  // A field and a column of one collation agree, whichever it is.
  same_other: `(f).e = e`,
  same_posix: `(f).p <= p`,
}
const conflict = 'c < p'
const types = `CREATE DOMAIN code AS text COLLATE "C";
CREATE TYPE fields AS (c text COLLATE "C", p text COLLATE "POSIX", e text COLLATE "en_US.utf8");
`
const columns = `c text COLLATE "C", p text COLLATE "POSIX", d text, e varchar(9) COLLATE "en_US.utf8",
  n name, dc code, dd code COLLATE "default", a text[] COLLATE "C", f fields`
// A domain's CHECK reads a value of its base type, under that type's collation.
const schema = `${types}CREATE DOMAIN early AS text COLLATE "C" CONSTRAINT early_text CHECK (VALUE < 'B');
CREATE TABLE labels (${columns},
  ${Object.entries(checks)
    .map(([name, check]) => `CONSTRAINT ${name} CHECK (${check})`)
    .join(',\n  ')}
);
CREATE TABLE clashes (c text COLLATE "C", p text COLLATE "POSIX", CONSTRAINT clash CHECK (${conflict}));
`
const texts = ['a', 'A', 'C']

const waits = 'waits defaultCollation'
type Said = { rows: Record<string, string>[]; collations: Record<string, (string | boolean)[]> }

// The same of each text by the server: the value of each check, or the error it raises.
async function served(query: (sql: string) => Promise<unknown[]>): Promise<Said['rows']> {
  await query(`${types}CREATE DOMAIN early AS text COLLATE "C" CHECK (VALUE < 'B')`)
  await query(`CREATE TABLE plain (${columns})`)
  const rows: Said['rows'] = []
  for (const text of texts) {
    await query('DELETE FROM plain')
    const t = `'${text}'`
    await query(
      `INSERT INTO plain VALUES (${t}, ${t}, ${t}, ${t}, ${t}, ${t}, ${t}, ARRAY[${t}], ROW(${t}, ${t}, ${t}))`,
    )
    const said = async (sql: string): Promise<string> =>
      query(sql).then(
        ([row]) => String((row as { said: unknown }).said),
        (error: { code: string }) => error.code,
      )
    const row: Record<string, string> = {}
    for (const [name, check] of Object.entries(checks))
      row[name] = await said(`SELECT (${check}) AS said FROM plain`)
    row['clash'] = await said(`SELECT (${conflict}) AS said FROM plain`)
    row['early_text'] = await said(`SELECT '${text}'::early IS NOT NULL AS said`)
    if (row['early_text'] === '23514') row['early_text'] = 'false'
    rows.push(row)
  }
  return rows
}

const unknown = { serverEncoding: 'UTF8', clientEncoding: 'UTF8' } as const
const known = { ...unknown, defaultCollation: 'C', defaultCtype: 'C.UTF-8' } as const

// What a value has of a column's collation: its name, whether it is the default and deterministic,
// its order, and whether the value is as one given no collation.
const collationsUnder = (order: string): Said['collations'] => ({
  c: ['C', false, true, 'C', false],
  p: ['POSIX', false, true, 'C', false],
  d: ['default', true, true, order, true],
  e: ['en_US.utf8', false, true, 'en_US.UTF-8', false],
  n: ['C', false, true, 'C', false],
  dc: ['C', false, true, 'C', false],
  dd: ['default', true, true, order, true],
  a: ['C', false, true, 'C', false],
})

let root: string
let typescript: (settings: Settings) => Said
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-column-collations-'))
  await writeGoModule(root, 'example.com/labels')
  await writeRustCrate(root, 'pgsid-column-collations')
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;\n')
  await writeFile(
    join(root, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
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
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
  await writeFile(
    join(root, 'usage.ts'),
    `import * as pg from '@pgsid/runtime/pg'
import type { Settings } from '@pgsid/runtime/settings'
import {
  evaluatePublicClashesChecks,
  evaluatePublicEarlyDomainChecks,
  evaluatePublicLabelsChecks,
  fields,
  labels,
} from './generated/schema/public/index.js'
import type { Early, Labels } from './generated/schema/public/index.js'

export const said = (settings: Settings) => ({
  rows: ${JSON.stringify(texts)}.map((text) => {
    const row = {
      c: text, p: text, d: text, e: text, n: text, dc: text, dd: text, a: pg.must(pg.array(settings, pg.textType, [text])),
      f: pg.must(fields(settings, { c: text, p: text, e: text })),
    } as unknown as Labels['select']
    const said: Record<string, string> = {}
    for (const checks of [
      evaluatePublicLabelsChecks(settings, row),
      evaluatePublicClashesChecks(settings, { c: text, p: text }),
      evaluatePublicEarlyDomainChecks(settings, { value: text as Early }),
    ]) {
      if (!checks.ok) throw checks.error
      for (const { constraint, result } of checks.value)
        said[constraint] = result.ok
          ? String(result.value)
          : result.error.kind === 'sql'
            ? result.error.code
            : result.error.kind === 'database'
              ? 'waits ' + result.error.waits.join()
              : result.error.message
    }
    return said
  }),
  collations: Object.fromEntries(
    Object.entries(labels).map(([column, { collation }]) => {
      const value = pg.must(pg.text(settings, 'x', collation))
      const plain = pg.must(pg.text(settings, 'x'))
      const { name, isDefault, deterministic, order } = value.collation
      return [
        column,
        [name, isDefault, deterministic, order?.value ?? 'none',
          JSON.stringify(value.collation) === JSON.stringify(plain.collation)],
      ]
    }),
  ),
})
`,
  )
  expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  ;({ said: typescript } = (await import(join(root, 'usage.ts'))) as { said: typeof typescript })
}, 300_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

// What a target says under the settings of each database.
let ofC: Said
let ofOther: Said
beforeAll(async () => {
  const db = await PGlite.create()
  try {
    const rows = await served(async (sql) => (await db.exec(sql)).at(-1)!.rows)
    ofC = { rows, collations: collationsUnder('C') }
  } finally {
    await db.close()
  }
  const onDefault = ['as_default', 'over_domain', 'early_text']
  ofOther = {
    rows: ofC.rows.map((row) => ({
      ...row,
      ...Object.fromEntries(onDefault.map((name) => [name, waits])),
    })),
    collations: collationsUnder('none'),
  }
}, 60_000)

it('are what a server of the default C says', () => {
  expect(ofC.rows).toHaveLength(texts.length)
  // 'a' sorts after 'B' in C alone, whichever collation gives it.
  expect(ofC.rows[0]).toEqual({
    ...Object.fromEntries(Object.keys(checks).map((name) => [name, 'false'])),
    same_other: 'true',
    same_posix: 'true',
    clash: '42P22',
    early_text: 'false',
  })
})

it('decides in TypeScript what the settings and the columns tell', () => {
  expect(typescript(settingsOf(known))).toEqual(ofC)
  expect(typescript(settingsOf(unknown))).toEqual(ofOther)
})

it('decides in Go what the settings and the columns tell', async () => {
  const collations = Object.keys(collationsUnder('')).map(
    (column) =>
      `"${column}": collation(settings, db.Labels_${column[0]!.toUpperCase()}${column.slice(1)}Collation()),`,
  )
  await writeFile(
    join(root, 'main.go'),
    `package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"

	db "example.com/labels/generated/go/schema/public"
	"example.com/pgsidtest"
	pgsid "github.com/racinette/pgsid/go"
)

func collation(settings pgsid.Settings, given pgsid.Collation) []any {
	of := pgsid.MustNewTextWithCollation(settings, "x", given).Collation()
	order := "none"
	if own, ok := of.Order(); ok {
		order = own.String()
	}
	return []any{of.Name(), of.IsDefault(), of.Deterministic(), order, reflect.DeepEqual(of, pgsid.MustNewText(settings, "x").Collation())}
}

func said(settings pgsid.Settings) map[string]any {
	rows := []map[string]string{}
	for _, text := range ${`[]string{${texts.map((text) => JSON.stringify(text)).join(', ')}}`} {
		value, some := pgsid.KnownCheckValue[string], pgsid.Null[string]{V: text, Valid: true}
		row := map[string]string{}
		add := func(checks []pgsid.CheckEvaluation, err error) {
			if err != nil {
				panic(err)
			}
			for _, check := range checks {
				value, failure := check.Result()
				var refused *pgsid.SQLError
				var undecided *pgsid.UndecidedDatabase
				switch {
				case failure == nil:
					row[check.Constraint()] = fmt.Sprint(value.V)
				case errors.As(failure, &refused):
					row[check.Constraint()] = refused.SQLState()
				case errors.As(failure, &undecided):
					row[check.Constraint()] = "waits " + strings.Join(undecided.Waits(), ",")
				default:
					row[check.Constraint()] = failure.Error()
				}
			}
		}
		add(db.EvaluatePublicLabelsChecks(settings, db.PublicLabelsCheckInput{
			C: value(text), P: value(text), D: value(text), E: value(text), N: value(text),
			Dc: pgsid.KnownCheckValue(pgsidtest.SentText[db.Code](text)), Dd: pgsid.KnownCheckValue(pgsidtest.SentText[db.Code](text)),
			A: pgsid.KnownCheckValue(pgsid.MustNewArray1WithSettings(settings, []pgsid.Null[string]{some})),
			F: pgsid.KnownCheckValue(db.MustNewFields(settings, db.FieldsFields{C: some, P: some, E: some})),
		}))
		add(db.EvaluatePublicClashesChecks(settings, db.PublicClashesCheckInput{C: value(text), P: value(text)}))
		add(db.EvaluatePublicEarlyDomainChecks(settings, db.PublicEarlyCheckInput{Value: pgsid.KnownCheckValue(pgsidtest.SentText[db.Early](text))}))
		rows = append(rows, row)
	}
	return map[string]any{"rows": rows, "collations": map[string]any{
		${collations.join('\n\t\t')}
	}}
}

func main() {
	json.NewEncoder(os.Stdout).Encode([]any{said(${goDeclared(known)}), said(${goDeclared(unknown)})})
}
`,
  )
  const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.'], { cwd: root })
  expect(JSON.parse(stdout)).toEqual([ofC, ofOther])
}, 300_000)

it('decides in Rust what the settings and the columns tell', async () => {
  const collations = Object.keys(collationsUnder('')).map(
    (column) => `"${column}": collation(settings, &Labels::${column}_collation()),`,
  )
  await writeFile(
    join(root, 'src/main.rs'),
    `mod db;
mod bare {${rustDeclaration(unknown)}}
use db::public::{ClashesCheckInput, Code, Early, Fields, FieldsFields, Labels, LabelsCheckInput};
use pgsid::{CheckEvaluation, CheckFailure, CheckValue::Value, Collation, Settings, Text};
use serde_json::json;
${rustDeclaration(known)}
${rustDecoded}
fn collation(settings: &Settings, given: &Collation) -> serde_json::Value {
    let value = Text::with_collation(settings, "x", given).unwrap();
    let of = value.collation();
    let order = of.order.as_ref().map_or("none".to_owned(), |order| order.to_string());
    json!([of.name, of.is_default, of.deterministic, order, of == Text::new(settings, "x").unwrap().collation()])
}

fn result(check: &CheckEvaluation) -> String {
    match &check.result {
        Ok(value) => value.map_or("null".to_owned(), |value| value.to_string()),
        Err(CheckFailure::Sql(error)) => error.code().to_owned(),
        Err(CheckFailure::Database { waits, .. }) => format!("waits {}", waits.join(",")),
        Err(other) => format!("{other:?}"),
    }
}

fn said(settings: &Settings) -> serde_json::Value {
    let rows: Vec<_> = ${`[${texts.map((text) => JSON.stringify(text)).join(', ')}]`}
        .into_iter()
        .map(|text| {
            let value = || text.to_owned();
            let row = LabelsCheckInput {
                c: Value(value()), p: Value(value()), d: Value(value()), e: Value(value()), n: Value(value()),
                dc: Value(Code::new(value())), dd: Value(Code::new(value())), a: Value(::pgsid::PgArray::text(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, vec![Some(value())]).unwrap()),
                f: Value(Fields::new(&::pgsid::Settings { server_encoding: Some(::pgsid::ServerEncoding::Utf8), ..Default::default() }, FieldsFields { c: Some(value()), p: Some(value()), e: Some(value()) }).unwrap()),
            };
            row.evaluate(settings)
                .iter()
                .chain(&ClashesCheckInput { c: Value(value()), p: Value(value()) }.evaluate(settings))
                .chain(&sent_text::<Early>(text).evaluate_checks(settings))
                .map(|check| (check.constraint.to_owned(), json!(result(check))))
                .collect::<serde_json::Map<_, _>>()
        })
        .collect();
    json!({ "rows": rows, "collations": {
        ${collations.join('\n        ')}
    } })
}

fn main() {
    println!("{}", json!([said(declared_settings()), said(bare::declared_settings())]));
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
  expect(JSON.parse(stdout)).toEqual([ofC, ofOther])
}, 600_000)

describe.skipIf(serverUrl === undefined)('over a server whose default is en_US.utf8', () => {
  const database = `pgsid_enc_probe_labels_${randomBytes(4).toString('hex')}`
  const over = async <Value>(url: string, use: (client: pg.Client) => Promise<Value>) => {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    try {
      return await use(client)
    } finally {
      await client.end()
    }
  }
  beforeAll(() => over(serverUrl!, (client) => client.query(`CREATE DATABASE ${database}`)))
  afterAll(() => over(serverUrl!, (client) => client.query(`DROP DATABASE IF EXISTS ${database}`)))

  it('says of its columns what the server says, and leaves its default to it', async () => {
    const own = new URL(serverUrl!)
    own.pathname = `/${database}`
    await over(own.href, async (client) => {
      const said = typescript((await connected(fromPg(client))).settings)
      expect(said).toEqual(ofOther)
      const server = await served(async (sql) => (await client.query<object>(sql)).rows)
      // The server's default sorts 'a' before 'B', which C does not.
      expect(server[0]).toMatchObject({ as_c: 'false', as_default: 'true', early_text: 'true' })
      expect(
        said.rows.map((row, index) =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]) => [
              name,
              value === waits ? server[index]![name] : value,
            ]),
          ),
        ),
      ).toEqual(server)
    })
  }, 60_000)
})
