import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { listedArraysOf } from '../support/typescript-arrays.js'
import { domainMade } from '../support/typescript-domains.js'
import { goArrays } from '../support/go-arrays.js'
import { compositesOf, type CompositeMaker } from '../support/typescript-composites.js'

const run = promisify(execFile)

// A domain value inside an array or a record meets its domain's constraints as the server reads
// it. The server plans the domain's CHECKs on its first read of a value of the domain, before the
// base type's input and the NOT NULL constraint, so a CHECK whose planning fails is what it
// raises, whatever the value: here the outer domain's, over a base domain whose own CHECK the
// value fails. A table CHECK that builds such an array or record plans the domain's CHECKs with
// its own, before any CHECK of the table is evaluated; one that reads it from text plans them
// only once it reads an element. The messages, for a domain value inside an array, a record, a
// range or a multirange and for a domain column, name domains whose name or schema needs quoting,
// one a keyword, in each target as the server prints them.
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
CREATE TYPE picked AS (x "select", y integer);
CREATE TYPE odd_range AS RANGE (subtype = "Odd Dom");
CREATE TABLE odd_values (
  id integer,
  odd "Odd Dom",
  odds "Odd Dom"[],
  op "odd pair",
  picks "select"[],
  pick picked,
  span odd_range,
  spans odd_multirange,
  CONSTRAINT reads CHECK (
    id > 0 OR odd > 0 OR cardinality(odds) > 0 OR (op).y > 0 OR cardinality(picks) > 0
    OR (pick).y > 0 OR NOT isempty(span) OR NOT isempty(spans)
  )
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
    go: 'ValidatePublicPlannedArraysChecks(PublicPlannedArraysCheckInput{Arr: pgsid.KnownCheckValue(elements([]OuterD{-1}))})',
    rust: 'PlannedArraysCheckInput { arr: CheckValue::Value(PgArray::new(vec![Some(OuterD(BaseD(-1)))]).unwrap()) }.validate()',
  },
  {
    label: 'empty array',
    table: 'planned_arrays',
    text: { arr: '{}' },
    row: { arr: [] },
    go: 'ValidatePublicPlannedArraysChecks(PublicPlannedArraysCheckInput{Arr: pgsid.KnownCheckValue(elements([]OuterD{}))})',
    rust: 'PlannedArraysCheckInput { arr: CheckValue::Value(PgArray::new(vec![]).unwrap()) }.validate()',
  },
  {
    label: 'record',
    table: 'planned_records',
    text: { p: '(-1,1)' },
    row: { p: { x: -1, y: 1 } },
    go: 'ValidatePublicPlannedRecordsChecks(PublicPlannedRecordsCheckInput{P: pgsid.KnownCheckValue(MustNewPair(pgsid.Settings{}, pgsid.NullFromPtr(ptr(OuterD(-1))), pgsid.NullFromPtr(ptr(int32(1)))))})',
    rust: 'PlannedRecordsCheckInput { p: CheckValue::Value(Pair::new(&Settings::default(), Some(OuterD(BaseD(-1))), Some(1)).unwrap()) }.validate()',
  },
  {
    label: 'record with a NULL field',
    table: 'planned_records',
    text: { p: '(,1)' },
    row: { p: { x: null, y: 1 } },
    go: 'refused(NewPair(pgsid.Settings{}, pgsid.Null[OuterD]{}, pgsid.NullFromPtr(ptr(int32(1)))))',
    rust: 'refused(Pair::new(&Settings::default(), None, Some(1)))',
  },
  // A slice of values holds no NULL element.
  {
    label: 'NULL in an array of a NOT NULL domain',
    table: 'planned_strict',
    text: { arr: '{NULL}' },
    row: { arr: [null] },
    rust: 'refused(PgArray::<StrictD, 1>::new(vec![None]))',
  },
  {
    label: 'array of a NOT NULL domain',
    table: 'planned_strict',
    text: { arr: '{1}' },
    row: { arr: [1] },
    go: 'ValidatePublicPlannedStrictChecks(PublicPlannedStrictCheckInput{Arr: pgsid.KnownCheckValue(elements([]StrictD{1}))})',
    rust: 'PlannedStrictCheckInput { arr: CheckValue::Value(PgArray::new(vec![Some(StrictD(1))]).unwrap()) }.validate()',
  },
  {
    label: 'array read from text',
    table: 'planned_text',
    text: { t: '{-1}', r: null },
    row: { t: '{-1}', r: null },
    go: 'ValidatePublicPlannedTextChecks(PublicPlannedTextCheckInput{T: pgsid.KnownCheckValue("{-1}"), R: pgsid.NullCheckValue[string]()})',
    rust: 'PlannedTextCheckInput { t: CheckValue::Value("{-1}".to_owned()), r: CheckValue::Null }.validate()',
  },
  {
    label: 'record read from text',
    table: 'planned_text',
    text: { t: null, r: '(-1,1)' },
    row: { t: null, r: '(-1,1)' },
    go: 'ValidatePublicPlannedTextChecks(PublicPlannedTextCheckInput{T: pgsid.NullCheckValue[string](), R: pgsid.KnownCheckValue("(-1,1)")})',
    rust: 'PlannedTextCheckInput { t: CheckValue::Null, r: CheckValue::Value("(-1,1)".to_owned()) }.validate()',
  },
  {
    label: 'array built by a later CHECK',
    table: 'built_array',
    text: { n: '-1' },
    row: { n: -1 },
    go: 'ValidatePublicBuiltArrayChecks(PublicBuiltArrayCheckInput{N: pgsid.KnownCheckValue(int32(-1))})',
    rust: 'BuiltArrayCheckInput { n: CheckValue::Value(-1) }.validate()',
  },
  {
    label: 'record built by a later CHECK',
    table: 'built_record',
    text: { n: '-1' },
    row: { n: -1 },
    go: 'ValidatePublicBuiltRecordChecks(PublicBuiltRecordCheckInput{N: pgsid.KnownCheckValue(int32(-1))})',
    rust: 'BuiltRecordCheckInput { n: CheckValue::Value(-1) }.validate()',
  },
  {
    label: 'array read by a later CHECK',
    table: 'read_array',
    text: { n: '-1', t: '{1}' },
    row: { n: -1, t: '{1}' },
    go: 'ValidatePublicReadArrayChecks(PublicReadArrayCheckInput{N: pgsid.KnownCheckValue(int32(-1)), T: pgsid.KnownCheckValue("{1}")})',
    rust: 'ReadArrayCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("{1}".to_owned()) }.validate()',
  },
  {
    label: 'record read by a later CHECK',
    table: 'read_record',
    text: { n: '-1', t: '(1,1)' },
    row: { n: -1, t: '(1,1)' },
    go: 'ValidatePublicReadRecordChecks(PublicReadRecordCheckInput{N: pgsid.KnownCheckValue(int32(-1)), T: pgsid.KnownCheckValue("(1,1)")})',
    rust: 'ReadRecordCheckInput { n: CheckValue::Value(-1), t: CheckValue::Value("(1,1)".to_owned()) }.validate()',
  },
  // A row of odd_values gives its domain column, which the server checks first: one left out would
  // leave every later reading to the server.
  {
    label: 'domain column',
    table: 'odd_values',
    text: { id: '1', odd: '0' },
    row: { id: 1, odd: 0 },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(0))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(0)), ..Default::default() }.validate()',
  },
  {
    label: 'domain array',
    table: 'odd_values',
    text: { id: '1', odd: '1', odds: '{0}' },
    row: { id: 1, odd: 1, odds: [0] },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(1)), Odds: pgsid.KnownCheckValue(elements([]OddDom{0}))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(1)), odds: CheckValue::Value(PgArray::new(vec![Some(OddDom(0))]).unwrap()), ..Default::default() }.validate()',
  },
  {
    label: 'domain field',
    table: 'odd_values',
    text: { id: '1', odd: '1', op: '(0,1)' },
    row: { id: 1, odd: 1, op: { x: 0, y: 1 } },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(1)), Op: pgsid.KnownCheckValue(MustNewOddPair(pgsid.NullFromPtr(ptr(OddDom(0))), pgsid.NullFromPtr(ptr(int32(1)))))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(1)), op: CheckValue::Value(OddPair::new(Some(OddDom(0)), Some(1)).unwrap()), ..Default::default() }.validate()',
  },
  {
    label: 'NULL in an array of a NOT NULL keyword domain',
    table: 'odd_values',
    text: { id: '1', odd: '1', picks: '{NULL}' },
    row: { id: 1, odd: 1, picks: [null] },
    rust: 'refused(PgArray::<Select, 1>::new(vec![None]))',
  },
  {
    label: 'NULL in a record field of a NOT NULL keyword domain',
    table: 'odd_values',
    text: { id: '1', odd: '1', pick: '(,1)' },
    row: { id: 1, odd: 1, pick: { x: null, y: 1 } },
    go: 'refused(NewPicked(pgsid.Null[SelectValue]{}, pgsid.NullFromPtr(ptr(int32(1)))))',
    rust: 'refused(Picked::new(None, Some(1)))',
  },
  {
    label: 'domain range bound',
    table: 'odd_values',
    text: { id: '1', odd: '1', span: '[0,3)' },
    row: {
      id: 1,
      odd: 1,
      span: {
        empty: false,
        lower: { value: 0, inclusive: true },
        upper: { value: 3, inclusive: false },
      },
    },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(1)), Span: pgsid.KnownCheckValue(MustNewOddRange(pgsid.Inclusive(OddDom(0)), pgsid.Exclusive(OddDom(3))))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(1)), span: CheckValue::Value(OddRange::new(Bound::Included(OddDom(0)), Bound::Excluded(OddDom(3))).unwrap()), ..Default::default() }.validate()',
  },
  {
    label: 'domain multirange bound',
    table: 'odd_values',
    text: { id: '1', odd: '1', spans: '{[0,3)}' },
    row: {
      id: 1,
      odd: 1,
      spans: [
        {
          empty: false,
          lower: { value: 0, inclusive: true },
          upper: { value: 3, inclusive: false },
        },
      ],
    },
    go: 'ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(1)), Spans: pgsid.KnownCheckValue(NewOddMultirange([]OddRange{MustNewOddRange(pgsid.Inclusive(OddDom(0)), pgsid.Exclusive(OddDom(3)))}))})',
    rust: 'OddValuesCheckInput { id: CheckValue::Value(1), odd: CheckValue::Value(OddDom(1)), spans: CheckValue::Value(OddMultirange::new(vec![OddRange::new(Bound::Included(OddDom(0)), Bound::Excluded(OddDom(3))).unwrap()])), ..Default::default() }.validate()',
  },
  {
    label: 'domain column of a schema that needs quoting',
    table: 'coded',
    text: { id: '1', code: '0' },
    row: { id: 1, code: 0 },
    rust: 'CodedCheckInput { id: CheckValue::Value(1), code: CheckValue::Value(db::other_s::Code(0)) }.validate()',
  },
  {
    label: 'domain value of a domain itself',
    table: 'odd_values',
    text: { odd: '0' },
    row: { odd: 0 },
    rust: 'OddDom(0).validate_checks()',
  },
]

// What a target prints for a case: "ok", "violation <constraint>" for a table's CHECK that is false,
// or the SQLSTATE and message of the error it reports. The server's answer matches it when it
// accepts the row too, when it raises a check violation naming that constraint, or when it raises
// that error with that message.
const matches = (shown: string, answer: { code: string; message: string } | null): boolean => {
  if (shown === 'ok') return answer === null
  if (answer === null) return false
  const violation = /^violation (.*)$/u.exec(shown)
  if (violation) return answer.code === '23514' && answer.message.includes(`"${violation[1]}"`)
  return shown === `${answer.code} ${answer.message}`
}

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
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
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
  const built = await buildProject({ baseDirectory: root, settings: { serverEncoding: 'UTF8' } })
  expect(built.state.diagnostics).toEqual([])
  checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof checks
  db = new PGlite()
  await db.exec(schema)
  // The session's search path is the project's, under which the generated messages name types.
  await db.exec('SET search_path TO public')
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
// Each case a target printed as "case <label>: <shown>" matches the server's answer for its row.
const expectShown = async (
  stdout: string,
  printed: readonly Pick<Case, 'label' | 'table' | 'text'>[],
): Promise<void> => {
  const shown = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const match = /^case (.*?): (.*)$/u.exec(line)
    if (match) shown.set(match[1]!, match[2]!)
  }
  for (const item of printed) {
    const answer = await server(item.table, item.text)
    const line = shown.get(item.label)
    expect(
      line !== undefined && matches(line, answer),
      `${item.label}: ${line} where the server answers ${JSON.stringify(answer)}`,
    ).toBe(true)
  }
}
const composites: Readonly<Record<string, CompositeMaker>> = {
  planned_records: compositesOf({ 'public.pair': ['x', 'y'] }),
  odd_values: (fields, convert) =>
    compositesOf({
      [Reflect.get(fields, 'x') === null ? 'public.picked' : 'public."odd pair"']: ['x', 'y'],
    })(fields, convert),
}
const validator = (table: string) =>
  checks[
    `validatePublic${table.replace(/(?:^|_)([a-z])/gu, (_, letter: string) => letter.toUpperCase())}Checks`
  ]!

describe('domain values inside arrays and records', () => {
  it('fail as the server does in TypeScript, with its message', async () => {
    for (const item of cases) {
      const expected = await server(item.table, item.text)
      const validation = validator(item.table)(
        listedArraysOf(item.row, ['spans'], composites[item.table]) as object,
      )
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
      'value for domain "Odd Dom" violates check constraint "Odd "C""',
    )
    expect((await server('odd_values', { picks: '{NULL}' }))?.message).toBe(
      'domain "select" does not allow null values',
    )
  })

  it("refuse a value of a domain a parameter takes, with the server's message", async () => {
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
    const types = (await import(join(root, 'generated/schema/Other%20S/types.ts'))) as object
    expect(domainMade(types, 'code', 0, {})).toMatchObject({
      ok: false,
      error: { code: expected!.code, message: expected!.message },
    })
    // One forced past the constructor is the server's to refuse.
    expect(await insertCoded(queryable, { id: 1, code: 0 })).toMatchObject({ ok: true })
    expect(sent).toBe(1)
  })

  it('fail as the server does in Go, with its message', async () => {
    const lines = cases
      .filter((item) => item.go)
      .map(
        (item) =>
          `\tshow(${JSON.stringify(item.label)}, ${JSON.stringify(`public.${item.table}`)}, ${item.go})`,
      )
    await writeFile(
      join(root, 'generated/go/schema/public/containers_test.go'),
      `package public

import (
	"errors"
	"fmt"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func ptr[T any](value T) *T { return &value }

${goArrays}
// Each case's violation of its table's own CHECK, or its error's SQLSTATE and message.
func show(label, table string, failure error) {
	var violation *pgsid.CheckViolation
	var sql *pgsid.SQLError
	switch {
	case failure == nil:
		fmt.Printf("case %s: ok\\n", label)
	case errors.As(failure, &violation) && violation.Owner() == table:
		fmt.Printf("case %s: violation %s\\n", label, violation.Constraint())
	case errors.As(failure, &violation):
		fmt.Printf("case %s: %s %s\\n", label, violation.SQLState(), violation.Error())
	case errors.As(failure, &sql):
		fmt.Printf("case %s: %s %s\\n", label, sql.SQLState(), sql.Message())
	default:
		panic(failure)
	}
}

// A composite that is not made, whose field its domain refuses.
func refused[T any](_ T, err error) error { return err }

func TestContainers(t *testing.T) {
${lines.join('\n')}
	show("domain column", "public.odd_values", ValidatePublicOddValuesChecks(PublicOddValuesCheckInput{Id: pgsid.KnownCheckValue(int32(1)), Odd: pgsid.KnownCheckValue(OddDom(0))}))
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
    await expectShown(result.stdout, [
      ...cases.filter((item) => item.go),
      { label: 'domain column', table: 'odd_values', text: { id: '1', odd: '0' } },
    ])
  }, 300_000)

  const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
  it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
    'fail as the server does in Rust, with its message',
    async () => {
      const lines = cases
        .filter((item) => item.rust)
        .map(
          (item) =>
            `    show(${JSON.stringify(item.label)}, ${JSON.stringify(`public.${item.table}`)}, ${item.rust});`,
        )
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;

use db::pgsid::*;
use db::public::*;

// Each case's violation of its table's own CHECK, or its error's SQLSTATE and message: a domain
// violation's as it displays, and a domain's NOT NULL refusal's.
fn show(label: &str, table: &str, result: Result<(), CheckError>) {
    match result {
        Ok(()) => println!("case {label}: ok"),
        Err(CheckError::Violation { owner, constraint, .. }) if owner == table => println!("case {label}: violation {constraint}"),
        Err(error @ CheckError::DomainViolation { .. }) => println!("case {label}: {} {error}", error.sqlstate()),
        Err(CheckError::Evaluation { error, .. } | CheckError::NotNull { column: None, error, .. }) => {
            println!("case {label}: {} {}", error.code(), error.message())
        }
        Err(error) => panic!("{error}"),
    }
}

// An array or a composite that is not made, whose element or field its domain refuses.
fn refused<T>(made: Result<T, SqlError>) -> Result<(), CheckError> {
    made.map(|_| ()).map_err(|error| CheckError::Evaluation { owner: "", constraint: "", error })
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
      await expectShown(
        result.stdout,
        cases.filter((item) => item.rust),
      )
    },
    1_000_000,
  )
})
