import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'

const run = promisify(execFile)

// A domain value inside an array or a record meets its domain's constraints as the server reads
// it. The server plans the domain's CHECKs on its first read of a value of the domain, before the
// base type's input and the NOT NULL constraint, so a CHECK whose planning fails is what it
// raises, whatever the value: here the outer domain's, over a base domain whose own CHECK the
// value fails. A table CHECK that builds such an array or record plans the domain's CHECKs with
// its own, before any CHECK of the table is evaluated; one that reads it from text plans them
// only once it reads an element. The messages name domains whose name or schema needs quoting,
// one a keyword.
const schema = `CREATE DOMAIN base_d AS integer CONSTRAINT a_positive CHECK (VALUE > 0);
CREATE DOMAIN outer_d AS base_d CONSTRAINT b_planned CHECK (VALUE <> 1 / 0);
CREATE DOMAIN strict_d AS integer NOT NULL CONSTRAINT b_planned CHECK (VALUE <> 1 / 0);
CREATE TYPE pair AS (x outer_d, y integer);
CREATE TABLE planned_arrays (arr outer_d[], CONSTRAINT reads CHECK (cardinality(arr) >= 0));
CREATE TABLE planned_records (p pair, CONSTRAINT reads CHECK ((p).y > -100));
CREATE TABLE planned_strict (arr strict_d[], CONSTRAINT reads CHECK (cardinality(arr) >= 0));
CREATE TABLE planned_text (
  t text,
  r text,
  CONSTRAINT arr_text CHECK (cardinality(t::outer_d[]) >= 0),
  CONSTRAINT rec_text CHECK ((r::pair).y > -100)
);
CREATE TABLE built_array (
  n integer,
  CONSTRAINT a_first CHECK (n > 0),
  CONSTRAINT b_second CHECK (cardinality(ARRAY[n]::outer_d[]) > 0)
);
CREATE TABLE built_record (
  n integer,
  CONSTRAINT a_first CHECK (n > 0),
  CONSTRAINT b_second CHECK ((ROW(n, 1)::pair).y > 0)
);
CREATE TABLE read_array (
  n integer,
  t text,
  CONSTRAINT a_first CHECK (n > 0),
  CONSTRAINT b_second CHECK (cardinality(t::outer_d[]) >= 0)
);
CREATE TABLE read_record (
  n integer,
  t text,
  CONSTRAINT a_first CHECK (n > 0),
  CONSTRAINT b_second CHECK ((t::pair).y > 0)
);
CREATE DOMAIN "Odd Dom" AS integer CONSTRAINT "Odd ""C""" CHECK (VALUE > 0);
CREATE DOMAIN "select" AS integer NOT NULL;
CREATE TYPE "odd pair" AS (x "Odd Dom", y integer);
CREATE TABLE odd_values (
  id integer,
  odd "Odd Dom",
  odds "Odd Dom"[],
  op "odd pair",
  picks "select"[],
  CONSTRAINT reads CHECK (id > 0 OR odd > 0 OR cardinality(odds) > 0 OR (op).y > 0 OR cardinality(picks) > 0)
);
CREATE SCHEMA "Other S";
CREATE DOMAIN "Other S".code AS integer CONSTRAINT code_positive CHECK (VALUE > 0);
CREATE TABLE coded (id integer, code "Other S".code, CONSTRAINT reads CHECK (id > 0 OR code > 0));
`
const queries = `-- name: InsertCoded :exec
INSERT INTO coded (id, code) VALUES (@id, @code);
`

type Case = {
  label: string
  table: string
  // The row as the server reads it from text, and as TypeScript gives it.
  text: Record<string, string | null>
  row: Record<string, unknown>
  // The row as Go and Rust give it, where their types hold it.
  go?: string
  rust?: string
}

const cases: Case[] = [
  {
    label: 'array',
    table: 'planned_arrays',
    text: { arr: '{-1}' },
    row: { arr: [-1] },
    go: 'ValidatePublicPlannedArraysChecks(PublicPlannedArraysCheckInput{Arr: KnownCheckValue([]OuterD{-1})})',
    rust: 'PlannedArraysCheckInput { arr: CheckValue::Value(vec![Some(OuterD(BaseD(-1)))]) }.validate()',
  },
  {
    label: 'empty array',
    table: 'planned_arrays',
    text: { arr: '{}' },
    row: { arr: [] },
    go: 'ValidatePublicPlannedArraysChecks(PublicPlannedArraysCheckInput{Arr: KnownCheckValue([]OuterD{})})',
    rust: 'PlannedArraysCheckInput { arr: CheckValue::Value(vec![]) }.validate()',
  },
  {
    label: 'record',
    table: 'planned_records',
    text: { p: '(-1,1)' },
    row: { p: { x: -1, y: 1 } },
    go: 'ValidatePublicPlannedRecordsChecks(PublicPlannedRecordsCheckInput{P: KnownCheckValue(&Pair{X: ptr(OuterD(-1)), Y: ptr(int32(1))})})',
    rust: 'PlannedRecordsCheckInput { p: CheckValue::Value(Pair { x: Some(OuterD(BaseD(-1))), y: Some(1) }) }.validate()',
  },
  {
    label: 'record with a NULL field',
    table: 'planned_records',
    text: { p: '(,1)' },
    row: { p: { x: null, y: 1 } },
    go: 'ValidatePublicPlannedRecordsChecks(PublicPlannedRecordsCheckInput{P: KnownCheckValue(&Pair{Y: ptr(int32(1))})})',
    rust: 'PlannedRecordsCheckInput { p: CheckValue::Value(Pair { x: None, y: Some(1) }) }.validate()',
  },
  // A slice of values holds no NULL element.
  {
    label: 'NULL in an array of a NOT NULL domain',
    table: 'planned_strict',
    text: { arr: '{NULL}' },
    row: { arr: [null] },
    rust: 'PlannedStrictCheckInput { arr: CheckValue::Value(vec![None]) }.validate()',
  },
  {
    label: 'array of a NOT NULL domain',
    table: 'planned_strict',
    text: { arr: '{1}' },
    row: { arr: [1] },
    go: 'ValidatePublicPlannedStrictChecks(PublicPlannedStrictCheckInput{Arr: KnownCheckValue([]StrictD{1})})',
    rust: 'PlannedStrictCheckInput { arr: CheckValue::Value(vec![Some(StrictD(1))]) }.validate()',
  },
  {
    label: 'array read from text',
    table: 'planned_text',
    text: { t: '{-1}', r: null },
    row: { t: '{-1}', r: null },
    go: 'ValidatePublicPlannedTextChecks(PublicPlannedTextCheckInput{T: KnownCheckValue(ptr("{-1}")), R: NullCheckValue[*string]()})',
    rust: 'PlannedTextCheckInput { t: CheckValue::Value("{-1}".to_owned()), r: CheckValue::Null }.validate()',
  },
  {
    label: 'record read from text',
    table: 'planned_text',
    text: { t: null, r: '(-1,1)' },
    row: { t: null, r: '(-1,1)' },
    go: 'ValidatePublicPlannedTextChecks(PublicPlannedTextCheckInput{T: NullCheckValue[*string](), R: KnownCheckValue(ptr("(-1,1)"))})',
    rust: 'PlannedTextCheckInput { t: CheckValue::Null, r: CheckValue::Value("(-1,1)".to_owned()) }.validate()',
  },
  {
    label: 'array built by a later CHECK',
    table: 'built_array',
    text: { n: '-1' },
    row: { n: -1 },
    go: 'ValidatePublicBuiltArrayChecks(PublicBuiltArrayCheckInput{N: KnownCheckValue(ptr(int32(-1)))})',
    rust: 'BuiltArrayCheckInput { n: CheckValue::Value(-1) }.validate()',
  },
  {
    label: 'record built by a later CHECK',
    table: 'built_record',
    text: { n: '-1' },
    row: { n: -1 },
    go: 'ValidatePublicBuiltRecordChecks(PublicBuiltRecordCheckInput{N: KnownCheckValue(ptr(int32(-1)))})',
    rust: 'BuiltRecordCheckInput { n: CheckValue::Value(-1) }.validate()',
  },
  {
    label: 'array read by a later CHECK',
    table: 'read_array',
    text: { n: '-1', t: '{1}' },
    row: { n: -1, t: '{1}' },
    go: 'ValidatePublicReadArrayChecks(PublicReadArrayCheckInput{N: KnownCheckValue(ptr(int32(-1))), T: KnownCheckValue(ptr("{1}"))})',
    rust: 'ReadArrayCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("{1}".to_owned()) }.validate()',
  },
  {
    label: 'record read by a later CHECK',
    table: 'read_record',
    text: { n: '-1', t: '(1,1)' },
    row: { n: -1, t: '(1,1)' },
    go: 'ValidatePublicReadRecordChecks(PublicReadRecordCheckInput{N: KnownCheckValue(ptr(int32(-1))), T: KnownCheckValue(ptr("(1,1)"))})',
    rust: 'ReadRecordCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("(1,1)".to_owned()) }.validate()',
  },
  {
    label: 'domain column',
    table: 'odd_values',
    text: { id: '1', odd: '0' },
    row: { id: 1, odd: 0 },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: KnownCheckValue(ptr(int32(1))), Odd: KnownCheckValue(ptr(OddDom(0)))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(0)), ..Default::default() }.validate()',
  },
  {
    label: 'domain array',
    table: 'odd_values',
    text: { id: '1', odds: '{0}' },
    row: { id: 1, odds: [0] },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: KnownCheckValue(ptr(int32(1))), Odds: KnownCheckValue([]OddDom{0})})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odds: CheckValue::Value(vec![Some(OddDom(0))]), ..Default::default() }.validate()',
  },
  {
    label: 'domain field',
    table: 'odd_values',
    text: { id: '1', op: '(0,1)' },
    row: { id: 1, op: { x: 0, y: 1 } },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: KnownCheckValue(ptr(int32(1))), Op: KnownCheckValue(&OddPair{X: ptr(OddDom(0)), Y: ptr(int32(1))})})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), op: CheckValue::Value(OddPair { x: Some(OddDom(0)), y: Some(1) }), ..Default::default() }.validate()',
  },
  {
    label: 'NULL in an array of a NOT NULL keyword domain',
    table: 'odd_values',
    text: { id: '1', picks: '{NULL}' },
    row: { id: 1, picks: [null] },
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), picks: CheckValue::Value(vec![None]), ..Default::default() }.validate()',
  },
]

let root: string
let db: PGlite
type Validation = {
  ok: boolean
  error?: {
    kind: string
    owner?: string
    constraint?: string
    error?: { kind: string; code: string; message: string }
  }
}
let checks: Record<string, (row: object) => Validation>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-domain-containers-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/coded.sql'), queries)
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    checks: { serverEncoding: UTF8 }
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
    go:
      schema: { outDir: generated/go/schema }
    rust:
      schema: { outDir: src/db }
`,
  )
  await writeGoModule(root, 'example.com/pgsid-domain-containers')
  await writeRustCrate(root, 'pgsid-domain-containers')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof checks
  db = new PGlite()
  await db.exec(schema)
  // No schema is visible, so the server qualifies every type it names, as the generated messages
  // do whatever the session's search_path.
  await db.exec("SET search_path TO ''")
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

// What the server answers for inserting the row: nothing, or the SQLSTATE and the message.
const server = async (
  table: string,
  row: Record<string, string | null>,
): Promise<{ code: string; message: string } | null> => {
  const columns = Object.keys(row)
  await db.exec('BEGIN')
  try {
    await db.query(
      `INSERT INTO public.${table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
      Object.values(row),
    )
    return null
  } catch (error) {
    const { code, message } = error as { code: string; message: string }
    return { code, message }
  } finally {
    await db.exec('ROLLBACK')
  }
}
const validator = (table: string) =>
  checks[
    `validatePublic${table.replace(/(?:^|_)([a-z])/gu, (_, letter: string) => letter.toUpperCase())}Checks`
  ]!

describe('domain values inside arrays and records', () => {
  it('fail as the server does in TypeScript, with its message', async () => {
    for (const item of cases) {
      const expected = await server(item.table, item.text)
      const validation = validator(item.table)(item.row)
      if (expected === null) {
        expect(validation, item.label).toEqual({ ok: true, value: undefined })
        continue
      }
      // A violation names the constraint the server's message names, and carries no message.
      if (validation.error?.kind === 'violation') {
        expect(expected.code, item.label).toBe('23514')
        expect(expected.message, item.label).toContain(`"${validation.error.constraint}"`)
        continue
      }
      expect(validation.error?.error, item.label).toEqual({ kind: 'sql', ...expected })
    }
    expect(
      (await server('planned_records', { p: '(-1,1)' }))?.message,
      'the CHECK whose planning fails',
    ).toBe('division by zero')
    expect((await server('odd_values', { odds: '{0}' }))?.message).toBe(
      'value for domain public."Odd Dom" violates check constraint "Odd "C""',
    )
    expect((await server('odd_values', { picks: '{NULL}' }))?.message).toBe(
      'domain public."select" does not allow null values',
    )
  })

  it("reject a domain parameter before sending, with the server's message", async () => {
    const { insertCoded } = (await import(
      join(root, 'generated/runtime/coded/InsertCoded.ts')
    )) as {
      insertCoded(
        db: unknown,
        params: Record<string, unknown>,
      ): Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
    }
    let sent = 0
    const queryable = {
      queryText: () => {
        sent++
        return Promise.resolve({ rows: [], fields: [] })
      },
    }
    const expected = await server('coded', { id: '1', code: '0' })
    expect(expected?.message).toBe(
      'value for domain "Other S".code violates check constraint "code_positive"',
    )
    expect(await insertCoded(queryable, { id: 1, code: 0 })).toMatchObject({
      ok: false,
      error: { code: expected!.code, message: expected!.message },
    })
    expect(sent).toBe(0)
  })

  it('fail as the server does in Go, with its message for a domain column', async () => {
    const lines = cases
      .filter((item) => item.go)
      .map((item) => `\tshow(${JSON.stringify(item.label)}, ${item.go})`)
    await writeFile(
      join(root, 'generated/go/schema/public/containers_test.go'),
      `package public

import (
	"errors"
	"fmt"
	"testing"

	pgsid "example.com/pgsid-domain-containers/generated/go/pgsid"
)

func ptr[T any](value T) *T { return &value }

// Each case's SQLSTATE.
func show(label string, failure pgsid.CheckValidationFailure) {
	var state interface{ SQLState() string }
	switch {
	case failure == nil:
		fmt.Printf("case %s: ok\\n", label)
	case errors.As(failure, &state):
		fmt.Printf("case %s: %s\\n", label, state.SQLState())
	default:
		panic(failure)
	}
}

func TestContainers(t *testing.T) {
${lines.join('\n')}
	odd := ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: KnownCheckValue(ptr(int32(1))), Odd: KnownCheckValue(ptr(OddDom(0)))})
	fmt.Printf("message %s\\n", odd.Error())
}
`,
    )
    const result = await run(
      'go',
      [
        'test',
        '-p',
        '1',
        '-count=1',
        '-run',
        'TestContainers',
        '-v',
        './generated/go/schema/public/',
      ],
      {
        cwd: root,
      },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`${error.stdout}${error.stderr}`)
    })
    const shown = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('case ') || line.startsWith('message '))
    const expected: string[] = []
    for (const item of cases.filter((item) => item.go)) {
      const answer = await server(item.table, item.text)
      expected.push(`case ${item.label}: ${answer === null ? 'ok' : answer.code}`)
    }
    const odd = await server('odd_values', { id: '1', odd: '0' })
    expect(shown).toEqual([...expected, `message ${odd!.message}`])
  }, 300_000)

  const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
  it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
    'fail as the server does in Rust',
    async () => {
      const lines = cases
        .filter((item) => item.rust)
        .map((item) => `    show(${JSON.stringify(item.label)}, ${item.rust});`)
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;

use db::pgsid::*;
use db::public::*;

fn show(label: &str, result: Result<(), CheckError>) {
    match result {
        Ok(()) => println!("case {label}: ok"),
        Err(error) => println!("case {label}: {}", error.sqlstate()),
    }
}

fn main() {
${lines.join('\n')}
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
      const expected: string[] = []
      for (const item of cases.filter((item) => item.rust)) {
        const answer = await server(item.table, item.text)
        expected.push(`case ${item.label}: ${answer === null ? 'ok' : answer.code}`)
      }
      expect(result.stdout.trim().split('\n')).toEqual(expected)
    },
    1_000_000,
  )
})
