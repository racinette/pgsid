import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

const run = promisify(execFile)

// A value of a domain whose chain applies a type modifier, inside an array, a record or a range,
// is read through the domain's input: the base type's input under the bottom domain's modifier,
// then the domain's NOT NULL and CHECK constraints. Each target reads such a part as the server
// does, so a row holding one is decided, by the part or by another CHECK.
const schema = `CREATE DOMAIN code AS varchar(3) CONSTRAINT code_ok CHECK (VALUE <> 'bad');
CREATE DOMAIN strict_code AS code NOT NULL;
CREATE DOMAIN amount AS numeric(4,1) CONSTRAINT amount_ok CHECK (VALUE <> 5);
CREATE TYPE amount_range AS RANGE (subtype = amount);
CREATE TYPE holder AS (c code, cs strict_code[]);
CREATE TABLE coded (
  id integer,
  codes code[],
  stricts strict_code[],
  grid code[],
  h holder,
  hs holder[],
  span amount_range,
  CONSTRAINT a_id CHECK (id > 0),
  CONSTRAINT b_codes CHECK (cardinality(codes) > 0)
);
CREATE TABLE coded_column (id integer, c code, CONSTRAINT a_id CHECK (id > 0));
`
const queries = `-- name: InsertCoded :exec
INSERT INTO coded (id, codes, stricts) VALUES (@id, @codes, @stricts);
`

type Case = {
  label: string
  table?: 'coded_column'
  // The row as the server reads it from text, and as TypeScript gives it.
  text: Record<string, string | null>
  row: Record<string, unknown>
  // The row as Go and Rust give it, where their types hold it.
  go?: string
  rust?: string
}

const goCode = (codes: readonly string[]) =>
  `[]Code{${codes.map((code) => JSON.stringify(code)).join(', ')}}`
const rustCode = (code: string | null) =>
  code === null ? 'None' : `Some(Code(${JSON.stringify(code)}.to_owned()))`
const rustStrict = (code: string | null) =>
  code === null ? 'None' : `Some(StrictCode(Code(${JSON.stringify(code)}.to_owned())))`
const typeName = (table: string) =>
  table.replace(/(?:^|_)([a-z])/gu, (_, letter: string) => letter.toUpperCase())

const cases: Case[] = [
  {
    label: 'element too long',
    text: { id: '1', codes: '{abcd}' },
    row: { id: 1, codes: ['abcd'] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Codes: KnownCheckValue(${goCode(['abcd'])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(vec![${rustCode('abcd')}])`,
  },
  {
    label: 'element cut to the modifier, then failing the domain CHECK',
    text: { id: '1', codes: '{"bad  "}' },
    row: { id: 1, codes: ['bad  '] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Codes: KnownCheckValue(${goCode(['bad  '])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(vec![${rustCode('bad  ')}])`,
  },
  {
    label: 'element failing the domain CHECK',
    text: { id: '1', codes: '{ok,bad}' },
    row: { id: 1, codes: ['ok', 'bad'] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Codes: KnownCheckValue(${goCode(['ok', 'bad'])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(vec![${rustCode('ok')}, ${rustCode('bad')}])`,
  },
  // A slice of values holds no NULL element.
  {
    label: 'NULL element of a NOT NULL domain',
    text: { id: '1', stricts: '{ok,NULL}' },
    row: { id: 1, stricts: ['ok', null] },
    rust: `id: CheckValue::Value(1), stricts: CheckValue::Value(vec![${rustStrict('ok')}, ${rustStrict(null)}])`,
  },
  {
    label: 'element too long for the domain beneath',
    text: { id: '1', stricts: '{abcd}' },
    row: { id: 1, stricts: ['abcd'] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Stricts: KnownCheckValue([]StrictCode{"abcd"})`,
    rust: `id: CheckValue::Value(1), stricts: CheckValue::Value(vec![${rustStrict('abcd')}])`,
  },
  {
    label: 'valid arrays',
    text: { id: '1', codes: '{ok,"ab "}', stricts: '{ok}', grid: '{{ok},{no}}' },
    row: { id: 1, codes: ['ok', 'ab '], stricts: ['ok'], grid: [['ok'], ['no']] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Codes: KnownCheckValue(${goCode(['ok', 'ab '])}), Stricts: KnownCheckValue([]StrictCode{"ok"}), Grid: KnownCheckValue([][]Code{{"ok"}, {"no"}})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(vec![${rustCode('ok')}, ${rustCode('ab ')}]), stricts: CheckValue::Value(vec![${rustStrict('ok')}]), grid: CheckValue::Value(D2(vec![vec![${rustCode('ok')}], vec![${rustCode('no')}]]))`,
  },
  {
    label: 'valid elements and another CHECK false',
    text: { id: '-1', codes: '{ok}', stricts: '{ok}' },
    row: { id: -1, codes: ['ok'], stricts: ['ok'] },
    go: `Id: KnownCheckValue(ptr(int32(-1))), Codes: KnownCheckValue(${goCode(['ok'])}), Stricts: KnownCheckValue([]StrictCode{"ok"})`,
    rust: `id: CheckValue::Value(-1), codes: CheckValue::Value(vec![${rustCode('ok')}]), stricts: CheckValue::Value(vec![${rustStrict('ok')}])`,
  },
  {
    label: 'element too long in a two-dimensional array',
    text: { id: '1', grid: '{{ok},{abcd}}' },
    row: { id: 1, grid: [['ok'], ['abcd']] },
    go: `Id: KnownCheckValue(ptr(int32(1))), Grid: KnownCheckValue([][]Code{{"ok"}, {"abcd"}})`,
    rust: `id: CheckValue::Value(1), grid: CheckValue::Value(D2(vec![vec![${rustCode('ok')}], vec![${rustCode('abcd')}]]))`,
  },
  {
    label: 'record field too long',
    text: { id: '1', h: '(abcd,{})' },
    row: { id: 1, h: { c: 'abcd', cs: [] } },
    go: `Id: KnownCheckValue(ptr(int32(1))), H: KnownCheckValue(&Holder{C: ptr(Code("abcd")), Cs: []StrictCode{}})`,
    rust: `id: CheckValue::Value(1), h: CheckValue::Value(Holder { c: ${rustCode('abcd')}, cs: Some(vec![]) })`,
  },
  {
    label: 'element of a record field failing the domain CHECK',
    text: { id: '1', h: '(ok,{bad})' },
    row: { id: 1, h: { c: 'ok', cs: ['bad'] } },
    go: `Id: KnownCheckValue(ptr(int32(1))), H: KnownCheckValue(&Holder{C: ptr(Code("ok")), Cs: []StrictCode{"bad"}})`,
    rust: `id: CheckValue::Value(1), h: CheckValue::Value(Holder { c: ${rustCode('ok')}, cs: Some(vec![${rustStrict('bad')}]) })`,
  },
  {
    label: 'NULL element inside an array of records',
    text: { id: '1', hs: '{"(ok,\\"{NULL}\\")"}' },
    row: { id: 1, hs: [{ c: 'ok', cs: [null] }] },
    rust: `id: CheckValue::Value(1), hs: CheckValue::Value(vec![Some(Holder { c: ${rustCode('ok')}, cs: Some(vec![${rustStrict(null)}]) })])`,
  },
  {
    label: 'valid array of records and another CHECK false',
    text: { id: '-1', hs: '{"(ok,{ok})"}' },
    row: { id: -1, hs: [{ c: 'ok', cs: ['ok'] }] },
    go: `Id: KnownCheckValue(ptr(int32(-1))), Hs: KnownCheckValue([]Holder{{C: ptr(Code("ok")), Cs: []StrictCode{"ok"}}})`,
    rust: `id: CheckValue::Value(-1), hs: CheckValue::Value(vec![Some(Holder { c: ${rustCode('ok')}, cs: Some(vec![${rustStrict('ok')}]) })])`,
  },
  {
    label: 'range bound rounded by the modifier, then failing the domain CHECK',
    text: { id: '1', span: '[4.96,6)' },
    row: {
      id: 1,
      span: {
        empty: false,
        lower: { value: 'numeric:4.96', inclusive: true },
        upper: { value: 'numeric:6', inclusive: false },
      },
    },
    go: `Id: KnownCheckValue(ptr(int32(1))), Span: KnownCheckValue(ptr(pgsid.RangeOf(pgsid.Inclusive(num("4.96")), pgsid.Exclusive(num("6")))))`,
    rust: `id: CheckValue::Value(1), span: CheckValue::Value(Range::Bounds { lower: Bound::Included(Amount(Numeric::parse("4.96").unwrap())), upper: Bound::Excluded(Amount(Numeric::parse("6").unwrap())) })`,
  },
  {
    label: 'range bound beyond the modifier',
    text: { id: '1', span: '[1000,2000)' },
    row: {
      id: 1,
      span: {
        empty: false,
        lower: { value: 'numeric:1000', inclusive: true },
        upper: { value: 'numeric:2000', inclusive: false },
      },
    },
    go: `Id: KnownCheckValue(ptr(int32(1))), Span: KnownCheckValue(ptr(pgsid.RangeOf(pgsid.Inclusive(num("1000")), pgsid.Exclusive(num("2000")))))`,
    rust: `id: CheckValue::Value(1), span: CheckValue::Value(Range::Bounds { lower: Bound::Included(Amount(Numeric::parse("1000").unwrap())), upper: Bound::Excluded(Amount(Numeric::parse("2000").unwrap())) })`,
  },
  {
    label: 'column too long',
    table: 'coded_column',
    text: { id: '-1', c: 'abcd' },
    row: { id: -1, c: 'abcd' },
    go: `Id: KnownCheckValue(ptr(int32(-1))), C: KnownCheckValue(ptr(Code("abcd")))`,
    rust: `id: CheckValue::Value(-1), c: CheckValue::Value(Code("abcd".to_owned()))`,
  },
  {
    label: 'valid column and another CHECK false',
    table: 'coded_column',
    text: { id: '-1', c: 'ok  ' },
    row: { id: -1, c: 'ok  ' },
    go: `Id: KnownCheckValue(ptr(int32(-1))), C: KnownCheckValue(ptr(Code("ok  ")))`,
    rust: `id: CheckValue::Value(-1), c: CheckValue::Value(Code("ok  ".to_owned()))`,
  },
]

// Rust's query parameter readers, each of a parameter alone, as the server reads it before any
// CHECK.
const readings: { label: string; text: Record<string, string>; parameter: string; rust: string }[] =
  [
    {
      label: 'parameter element too long',
      text: { codes: '{abcd}' },
      parameter: 'codes',
      rust: `CheckValue::Value(&vec![${rustCode('abcd')}])`,
    },
    {
      label: 'parameter element failing the domain CHECK',
      text: { codes: '{bad}' },
      parameter: 'codes',
      rust: `CheckValue::Value(&vec![${rustCode('bad')}])`,
    },
    {
      label: 'parameter NULL element of a NOT NULL domain',
      text: { stricts: '{NULL}' },
      parameter: 'stricts',
      rust: `CheckValue::Value(&vec![${rustStrict(null)}])`,
    },
    {
      label: 'parameter element too long for the domain beneath',
      text: { stricts: '{abcd}' },
      parameter: 'stricts',
      rust: `CheckValue::Value(&vec![${rustStrict('abcd')}])`,
    },
    {
      label: 'valid parameter',
      text: { codes: '{ok}' },
      parameter: 'codes',
      rust: `CheckValue::Value(&vec![${rustCode('ok')}])`,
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
let numeric: (text: string) => unknown

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-domain-modifier-elements-'))
  await mkdir(join(root, 'queries'))
  await writeFile(join(root, 'schema.sql'), schema)
  await writeFile(join(root, 'queries/coded.sql'), queries)
  const grid = `      mappings:
        column:
          public.coded.grid: { dimensions: 2 }
`
  await writeFile(
    join(root, 'pgsid.yaml'),
    `schema: schema.sql
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    checks: { serverEncoding: UTF8 }
    typescript:
${grid}      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
    go:
${grid}      schema: { outDir: generated/go/schema }
    rust:
${grid}      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-domain-modifier-elements')
  await writeRustCrate(root, 'pgsid-domain-modifier-elements')
  const built = await buildProject({ baseDirectory: root })
  expect(built.state.diagnostics).toEqual([])
  checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof checks
  const generated = (await import(join(root, 'generated/schema/pgsid/numeric.ts'))) as {
    numeric(value: string): { ok: true; value: unknown } | { ok: false; error: Error }
  }
  numeric = (text) => {
    const parsed = generated.numeric(text)
    if (!parsed.ok) throw parsed.error
    return parsed.value
  }
  db = new PGlite()
  await db.exec(schema)
  await db.exec('SET search_path TO public')
}, 300_000)
afterAll(async () => {
  await db?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

// What the server answers for inserting the row: nothing, or the SQLSTATE and the message.
const server = async (
  row: Record<string, string | null>,
  table = 'coded',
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
  printed: readonly { label: string; table?: string; text: Record<string, string | null> }[],
): Promise<void> => {
  const shown = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const match = /^case (.*?): (.*)$/u.exec(line)
    if (match) shown.set(match[1]!, match[2]!)
  }
  for (const item of printed) {
    const answer = await server(item.text, item.table)
    const line = shown.get(item.label)
    expect(
      line !== undefined && matches(line, answer),
      `${item.label}: ${line} where the server answers ${JSON.stringify(answer)}`,
    ).toBe(true)
  }
}
// A TypeScript row with each 'numeric:' text as a value of the numeric module.
const numerics = (value: unknown): unknown =>
  typeof value === 'string' && value.startsWith('numeric:')
    ? numeric(value.slice('numeric:'.length))
    : Array.isArray(value)
      ? value.map(numerics)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, numerics(item)]))
        : value

describe('elements of a domain whose chain applies a type modifier', () => {
  it('fail as the server does in TypeScript, with its message', async () => {
    for (const item of cases) {
      const expected = await server(item.text, item.table)
      const validation = checks[`validatePublic${typeName(item.table ?? 'coded')}Checks`]!(
        numerics(item.row) as object,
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
    expect((await server({ codes: '{abcd}' }))?.message).toBe(
      'value too long for type character varying(3)',
    )
    expect((await server({ stricts: '{NULL}' }))?.message).toBe(
      'domain strict_code does not allow null values',
    )
    expect((await server({ id: '-1', codes: '{ok}' }))?.message).toContain('"a_id"')
  })

  it('reject a query whose parameter holds such an element before sending, in TypeScript', async () => {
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
    for (const [params, text] of [
      [
        { id: 1, codes: ['abcd'], stricts: null },
        { id: '1', codes: '{abcd}' },
      ],
      [
        { id: -1, codes: ['ok'], stricts: ['ok'] },
        { id: '-1', codes: '{ok}', stricts: '{ok}' },
      ],
    ] as const) {
      const expected = await server(text)
      const result = await insertCoded(queryable, params)
      expect(result.ok, JSON.stringify(params)).toBe(false)
      expect(result.error?.code, JSON.stringify(params)).toBe(expected!.code)
      expect(result.error?.message, JSON.stringify(params)).toBe(expected!.message)
    }
    expect(sent).toBe(0)
  })

  it('fail as the server does in Go, with its message', async () => {
    const lines = cases
      .filter((item) => item.go)
      .map(
        (item) =>
          `\tshow(${JSON.stringify(item.label)}, ${JSON.stringify(`public.${item.table ?? 'coded'}`)}, ValidatePublic${typeName(item.table ?? 'coded')}Checks(Public${typeName(item.table ?? 'coded')}CheckInput{${item.go}}))`,
      )
    await writeFile(
      join(root, 'generated/go/schema/public/modifiers_test.go'),
      `package public

import (
	"errors"
	"fmt"
	"testing"

	pgsid "example.com/pgsid-domain-modifier-elements/generated/go/schema/pgsid"
)

func ptr[T any](value T) *T { return &value }

func num(text string) Amount {
	value, err := pgsid.NumericOf(text)
	if err != nil {
		panic(err)
	}
	return value
}

// Each case's violation of its table's own CHECK, or its error's SQLSTATE and message.
func show(label, table string, failure pgsid.CheckValidationFailure) {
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

func TestModifiers(t *testing.T) {
${lines.join('\n')}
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
        'TestModifiers',
        '-v',
        './generated/go/schema/public/',
      ],
      { cwd: root },
    ).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`${error.stdout}${error.stderr}`)
    })
    await expectShown(
      result.stdout,
      cases.filter((item) => item.go),
    )
  }, 300_000)

  const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
  it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
    'fail as the server does in Rust, with its message, in validators and parameter readers',
    async () => {
      const query = await readFile(join(root, 'src/queries/coded.rs'), 'utf8')
      const reader = (parameter: string) => {
        const match = new RegExp(`parameters::(read_\\d+)\\("${parameter}"`, 'u').exec(query)
        if (!match) throw new Error(`InsertCoded reads ${parameter} through no reader`)
        return match[1]!
      }
      const lines = [
        ...cases
          .filter((item) => item.rust)
          .map(
            (item) =>
              `    show(${JSON.stringify(item.label)}, ${typeName(item.table ?? 'coded')}CheckInput { ${item.rust}, ..Default::default() }.validate());`,
          ),
        ...readings.map(
          (item) =>
            `    show_reading(${JSON.stringify(item.label)}, db::pgsid::parameters::${reader(item.parameter)}(${JSON.stringify(item.parameter)}, ${item.rust}));`,
        ),
      ]
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;

use db::pgsid::*;
use db::public::*;

// Each case's violation of a table's own CHECK, or its error's SQLSTATE and message: a domain
// violation's as it displays, and a domain's NOT NULL refusal's.
fn show(label: &str, result: Result<(), CheckError>) {
    match result {
        Ok(()) => println!("case {label}: ok"),
        Err(CheckError::Violation { owner, constraint, .. }) if owner.starts_with("public.coded") => println!("case {label}: violation {constraint}"),
        Err(error @ CheckError::DomainViolation { .. }) => println!("case {label}: {} {error}", error.sqlstate()),
        Err(CheckError::Evaluation { error, .. } | CheckError::NotNull { column: None, error, .. }) => {
            println!("case {label}: {} {}", error.code(), error.message())
        }
        Err(error) => panic!("{error}"),
    }
}

// A parameter reader's outcome: read and passing, or the error the server raises reading it.
fn show_reading(label: &str, result: Result<bool, QueryError>) {
    match result {
        Ok(true) => println!("case {label}: ok"),
        Ok(false) => println!("case {label}: undecided"),
        Err(QueryError::Check(error)) => show(label, Err(error)),
        Err(QueryError::Parameter { error, .. }) => println!("case {label}: {} {}", error.code(), error.message()),
        Err(error) => panic!("{error}"),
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
      await expectShown(result.stdout, [
        ...cases.filter((item) => item.rust),
        ...readings.map((item) => ({ ...item, text: { id: '1', ...item.text } })),
      ])
    },
    1_000_000,
  )
})
