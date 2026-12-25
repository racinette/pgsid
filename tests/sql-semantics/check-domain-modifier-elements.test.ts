import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject, rustDeclaration, settingsOf } from '../support/declared-settings.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import { servePglite } from '../support/pglite-server.js'
import { writeRustCrate } from '../support/rust-crate.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'
import { arrayOf, arraysOf, listedArraysOf } from '../support/typescript-arrays.js'
import { domainMade } from '../support/typescript-domains.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import { goArrays } from '../support/go-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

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
CREATE DOMAIN short AS varchar(3);
CREATE TABLE written (
  id integer CONSTRAINT z_id CHECK (id > 0),
  vs varchar(3)[] CONSTRAINT w_vs CHECK (cardinality(vs) > 0),
  ns numeric(4,1)[] CONSTRAINT w_ns CHECK (ns[1] <> 5),
  codes code[] CONSTRAINT w_codes CHECK (cardinality(codes) > 0),
  s short
);
`
const queries = `-- name: InsertCoded :exec
INSERT INTO coded (id, codes, stricts) VALUES (@id, @codes, @stricts);

-- name: InsertWritten :exec
INSERT INTO written (id, vs, ns, codes, s) VALUES (@id, @vs, @ns, @codes, @s);
`

type Case = {
  label: string
  table?: 'coded_column'
  // The row as the server reads it from text, and as TypeScript gives it.
  text: Record<string, string | null>
  row: Record<string, unknown>
  // The row as Go and Rust give it, where their types hold it.
  go?: string
  // What Go's constructor makes no composite of.
  goRefused?: string
  rust?: string
  // The elements of an array Rust does not make, as the domain refuses one of them.
  refused?: string
}

const goCode = (codes: readonly string[]) =>
  `elements([]Code{${codes.map((code) => JSON.stringify(code)).join(', ')}})`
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
    go: `Id: pgsid.KnownCheckValue(int32(1)), Codes: pgsid.KnownCheckValue(${goCode(['abcd'])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(words(vec![${rustCode('abcd')}]))`,
  },
  {
    label: 'element cut to the modifier, then failing the domain CHECK',
    text: { id: '1', codes: '{"bad  "}' },
    row: { id: 1, codes: ['bad  '] },
    go: `Id: pgsid.KnownCheckValue(int32(1)), Codes: pgsid.KnownCheckValue(${goCode(['bad  '])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(words(vec![${rustCode('bad  ')}]))`,
  },
  {
    label: 'element failing the domain CHECK',
    text: { id: '1', codes: '{ok,bad}' },
    row: { id: 1, codes: ['ok', 'bad'] },
    go: `Id: pgsid.KnownCheckValue(int32(1)), Codes: pgsid.KnownCheckValue(${goCode(['ok', 'bad'])})`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(words(vec![${rustCode('ok')}, ${rustCode('bad')}]))`,
  },
  // A slice of values holds no NULL element.
  {
    label: 'NULL element of a NOT NULL domain',
    text: { id: '1', stricts: '{ok,NULL}' },
    row: { id: 1, stricts: ['ok', null] },
    refused: `${rustStrict('ok')}, ${rustStrict(null)}`,
  },
  {
    label: 'element too long for the domain beneath',
    text: { id: '1', stricts: '{abcd}' },
    row: { id: 1, stricts: ['abcd'] },
    go: `Id: pgsid.KnownCheckValue(int32(1)), Stricts: pgsid.KnownCheckValue(elements([]StrictCode{"abcd"}))`,
    rust: `id: CheckValue::Value(1), stricts: CheckValue::Value(words(vec![${rustStrict('abcd')}]))`,
  },
  {
    label: 'valid arrays',
    text: { id: '1', codes: '{ok,"ab "}', stricts: '{ok}', grid: '{{ok},{no}}' },
    row: { id: 1, codes: ['ok', 'ab '], stricts: ['ok'], grid: [['ok'], ['no']] },
    go: `Id: pgsid.KnownCheckValue(int32(1)), Codes: pgsid.KnownCheckValue(${goCode(['ok', 'ab '])}), Stricts: pgsid.KnownCheckValue(elements([]StrictCode{"ok"})), Grid: pgsid.KnownCheckValue(pgsid.MustNewArray2WithSettings(elementSettings(), [][]pgsid.Null[Code]{elements([]Code{"ok"}).List(), elements([]Code{"no"}).List()}))`,
    rust: `id: CheckValue::Value(1), codes: CheckValue::Value(words(vec![${rustCode('ok')}, ${rustCode('ab ')}])), stricts: CheckValue::Value(words(vec![${rustStrict('ok')}])), grid: CheckValue::Value(words(vec![vec![${rustCode('ok')}], vec![${rustCode('no')}]]))`,
  },
  {
    label: 'valid elements and another CHECK false',
    text: { id: '-1', codes: '{ok}', stricts: '{ok}' },
    row: { id: -1, codes: ['ok'], stricts: ['ok'] },
    go: `Id: pgsid.KnownCheckValue(int32(-1)), Codes: pgsid.KnownCheckValue(${goCode(['ok'])}), Stricts: pgsid.KnownCheckValue(elements([]StrictCode{"ok"}))`,
    rust: `id: CheckValue::Value(-1), codes: CheckValue::Value(words(vec![${rustCode('ok')}])), stricts: CheckValue::Value(words(vec![${rustStrict('ok')}]))`,
  },
  {
    label: 'element too long in a two-dimensional array',
    text: { id: '1', grid: '{{ok},{abcd}}' },
    row: { id: 1, grid: [['ok'], ['abcd']] },
    go: `Id: pgsid.KnownCheckValue(int32(1)), Grid: pgsid.KnownCheckValue(pgsid.MustNewArray2WithSettings(elementSettings(), [][]pgsid.Null[Code]{elements([]Code{"ok"}).List(), elements([]Code{"abcd"}).List()}))`,
    rust: `id: CheckValue::Value(1), grid: CheckValue::Value(words(vec![vec![${rustCode('ok')}], vec![${rustCode('abcd')}]]))`,
  },
  {
    label: 'record field too long',
    text: { id: '1', h: '(abcd,{})' },
    row: { id: 1, h: { c: 'abcd', cs: [] } },
    goRefused: `NewHolder(elementSettings(), pgsid.NullFromPtr(ptr(Code("abcd"))), array([]StrictCode{}))`,
    rust: `id: CheckValue::Value(1), h: CheckValue::Value(Holder::new(declared_settings(), ${rustCode('abcd')}, Some(words(vec![]))).unwrap())`,
  },
  {
    label: 'element of a record field failing the domain CHECK',
    text: { id: '1', h: '(ok,{bad})' },
    row: { id: 1, h: { c: 'ok', cs: ['bad'] } },
    go: `Id: pgsid.KnownCheckValue(int32(1)), H: pgsid.KnownCheckValue(MustNewHolder(elementSettings(), pgsid.NullFromPtr(ptr(Code("ok"))), array([]StrictCode{"bad"})))`,
    rust: `id: CheckValue::Value(1), h: CheckValue::Value(Holder::new(declared_settings(), ${rustCode('ok')}, Some(words(vec![${rustStrict('bad')}]))).unwrap())`,
  },
  {
    label: 'NULL element inside an array of records',
    text: { id: '1', hs: '{"(ok,\\"{NULL}\\")"}' },
    row: { id: 1, hs: [{ c: 'ok', cs: [null] }] },
    refused: rustStrict(null),
  },
  {
    label: 'valid array of records and another CHECK false',
    text: { id: '-1', hs: '{"(ok,{ok})"}' },
    row: { id: -1, hs: [{ c: 'ok', cs: ['ok'] }] },
    go: `Id: pgsid.KnownCheckValue(int32(-1)), Hs: pgsid.KnownCheckValue(elements([]Holder{MustNewHolder(elementSettings(), pgsid.NullFromPtr(ptr(Code("ok"))), array([]StrictCode{"ok"}))}))`,
    rust: `id: CheckValue::Value(-1), hs: CheckValue::Value(PgArray::new(vec![Some(Holder::new(declared_settings(), ${rustCode('ok')}, Some(words(vec![${rustStrict('ok')}]))).unwrap())]).unwrap())`,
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
    go: `Id: pgsid.KnownCheckValue(int32(1)), Span: pgsid.KnownCheckValue(MustNewAmountRange(pgsid.Inclusive(num("4.96")), pgsid.Exclusive(num("6"))))`,
    rust: `id: CheckValue::Value(1), span: CheckValue::Value(AmountRange::new(Bound::Included(Amount(Numeric::parse("4.96").unwrap())), Bound::Excluded(Amount(Numeric::parse("6").unwrap()))).unwrap())`,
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
    go: `Id: pgsid.KnownCheckValue(int32(1)), Span: pgsid.KnownCheckValue(MustNewAmountRange(pgsid.Inclusive(num("1000")), pgsid.Exclusive(num("2000"))))`,
    rust: `id: CheckValue::Value(1), span: CheckValue::Value(AmountRange::new(Bound::Included(Amount(Numeric::parse("1000").unwrap())), Bound::Excluded(Amount(Numeric::parse("2000").unwrap()))).unwrap())`,
  },
  {
    label: 'column too long',
    table: 'coded_column',
    text: { id: '-1', c: 'abcd' },
    row: { id: -1, c: 'abcd' },
    go: `Id: pgsid.KnownCheckValue(int32(-1)), C: pgsid.KnownCheckValue(Code("abcd"))`,
    rust: `id: CheckValue::Value(-1), c: CheckValue::Value(Code("abcd".to_owned()))`,
  },
  {
    label: 'valid column and another CHECK false',
    table: 'coded_column',
    text: { id: '-1', c: 'ok  ' },
    row: { id: -1, c: 'ok  ' },
    go: `Id: pgsid.KnownCheckValue(int32(-1)), C: pgsid.KnownCheckValue(Code("ok  "))`,
    rust: `id: CheckValue::Value(-1), c: CheckValue::Value(Code("ok  ".to_owned()))`,
  },
]

// Rust's query parameter readers, each of a parameter alone, as the server reads it before any
// CHECK.
const readings: {
  label: string
  table?: string
  text: Record<string, string>
  parameter: string
  rust?: string
  refused?: string
}[] = [
  {
    label: 'parameter element too long',
    text: { codes: '{abcd}' },
    parameter: 'codes',
    rust: `CheckValue::Value(&words::<_, 1>(vec![${rustCode('abcd')}]))`,
  },
  {
    label: 'parameter element failing the domain CHECK',
    text: { codes: '{bad}' },
    parameter: 'codes',
    rust: `CheckValue::Value(&words::<_, 1>(vec![${rustCode('bad')}]))`,
  },
  {
    label: 'parameter NULL element of a NOT NULL domain',
    text: { stricts: '{NULL}' },
    parameter: 'stricts',
    refused: rustStrict(null),
  },
  {
    label: 'parameter element too long for the domain beneath',
    text: { stricts: '{abcd}' },
    parameter: 'stricts',
    rust: `CheckValue::Value(&words::<_, 1>(vec![${rustStrict('abcd')}]))`,
  },
  {
    label: 'valid parameter',
    text: { codes: '{ok}' },
    parameter: 'codes',
    rust: `CheckValue::Value(&words::<_, 1>(vec![${rustCode('ok')}]))`,
  },
  {
    label: 'parameter of a modifier domain too long',
    table: 'written',
    text: { s: 'abcd' },
    parameter: 's',
    rust: 'CheckValue::Value(&Short("abcd".to_owned()))',
  },
  {
    label: 'parameter of a modifier domain cut to the modifier',
    table: 'written',
    text: { s: 'ok  ' },
    parameter: 's',
    rust: 'CheckValue::Value(&Short("ok  ".to_owned()))',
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
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
${grid}      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
    go:
${grid}      schema: { outDir: generated/go/schema }
      queries:
        out:
          queries: generated/go/queries
    rust:
${grid}      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
  )
  await writeGoModule(root, 'example.com/pgsid-domain-modifier-elements')
  await writeRustCrate(root, 'pgsid-domain-modifier-elements')
  const built = await buildProject({ baseDirectory: root, settings: { serverEncoding: 'UTF8' } })
  expect(built.state.diagnostics).toEqual([])
  checks = (await import(join(root, 'generated/schema/public/checks.ts'))) as typeof checks
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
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
const holders = compositesOf({ 'public.holder': ['c', 'cs'] })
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
        arraysOf(
          Object.fromEntries(
            Object.entries(numerics(item.row) as object).map(([name, value]: [string, unknown]) => [
              name,
              name === 'grid' ? value : listedArraysOf(value, [], holders),
            ]),
          ),
          { grid: 2 },
        ),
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

  it('are refused by their constructor or the query before sending, in TypeScript', async () => {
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
    const types = (await import(join(root, 'generated/schema/public/types.ts'))) as object
    const settings = settingsOf({ serverEncoding: 'UTF8' })
    // The refusal of the first of the values, or the values as their domain holds them.
    const constructed = (name: string, values: readonly string[]) => {
      const held: string[] = []
      for (const value of values) {
        const made = domainMade(types, name, value, settings)
        if (!made.ok) return made
        held.push(made.value as string)
      }
      return { ok: true as const, value: held }
    }
    const long = await server({ id: '1', codes: '{abcd}' })
    expect(constructed('code', ['abcd'])).toMatchObject({ ok: false, error: long! })
    for (const [params, text] of [
      [
        { id: -1, codes: arrayOf(['ok']), stricts: arrayOf(['ok']) },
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
    // The same writes as the Go query's: the parameters are read before any written column's own
    // modifier, which applies in column order before the CHECKs.
    const { insertWritten } = (await import(
      join(root, 'generated/runtime/coded/InsertWritten.ts')
    )) as {
      insertWritten(
        db: unknown,
        params: Record<string, unknown>,
      ): Promise<{ ok: boolean; error?: { code?: string; message?: string } }>
    }
    const written = (
      params: { id: number; vs?: string[]; ns?: string[]; codes?: string[]; s?: string },
      ok = false,
    ) => ({ params, ok })
    for (const { params, ok } of [
      written({ id: 1, vs: ['abcd'] }),
      written({ id: 1, vs: ['ab  '] }, true),
      written({ id: 1, ns: ['1000'] }),
      written({ id: 1, ns: ['4.96'] }),
      written({ id: 1, codes: ['abcd'] }),
      written({ id: 1, codes: ['bad'] }),
      written({ id: 1, ns: ['1000'], codes: ['abcd'] }),
      written({ id: 1, vs: ['abcd'], ns: ['1000'] }),
      written({ id: -1, vs: ['ok'], ns: ['1.25'], codes: ['ok'] }),
      written({ id: 1, vs: ['ok'], ns: ['1.25'], codes: ['ok'] }, true),
      written({ id: 1, s: 'abcd' }),
      written({ id: -1, s: 'ok  ' }),
      written({ id: 1, s: 'ok  ' }, true),
    ]) {
      const label = JSON.stringify(params)
      const array = (items?: string[]) =>
        items ? `{${items.map((item) => `"${item}"`).join(',')}}` : null
      const expected = await server(
        {
          id: String(params.id),
          vs: array(params.vs),
          ns: array(params.ns),
          codes: array(params.codes),
          s: params.s ?? null,
        },
        'written',
      )
      // A parameter of a domain, or an array of one, takes what the domain's constructor made.
      const codes = constructed('code', params.codes ?? [])
      const short = constructed('short', params.s === undefined ? [] : [params.s])
      const refused = [codes, short].find((made) => !made.ok)
      if (refused) {
        expect(refused, label).toMatchObject({ ok: false, error: expected! })
        continue
      }
      sent = 0
      const result = await insertWritten(
        queryable,
        arraysOf({
          id: params.id,
          vs: params.vs ?? null,
          ns: params.ns?.map((text) => numeric(text)) ?? null,
          codes: params.codes ? must(codes as never) : null,
          s: params.s === undefined ? null : (must(short as never) as string[])[0],
        }),
      )
      if (ok) {
        expect(expected, label).toBeNull()
        expect(sent, label).toBe(1)
        continue
      }
      expect(sent, label).toBe(0)
      expect(result.ok, label).toBe(false)
      expect(result.error?.code, label).toBe(expected!.code)
      expect(result.error?.message, label).toBe(expected!.message)
    }
  })

  it('fail as the server does in Go, with its message', async () => {
    const lines = cases
      .filter((item) => item.go ?? item.goRefused)
      .map(
        (item) =>
          `\tshow(${JSON.stringify(item.label)}, ${JSON.stringify(`public.${item.table ?? 'coded'}`)}, ${item.goRefused ? `refused(${item.goRefused})` : `ValidatePublic${typeName(item.table ?? 'coded')}Checks(Public${typeName(item.table ?? 'coded')}CheckInput{${item.go}})`})`,
      )
    await writeFile(
      join(root, 'generated/go/schema/public/modifiers_test.go'),
      `package public

import (
	"errors"
	"fmt"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
)

func ptr[T any](value T) *T { return &value }

${goArrays}
func num(text string) Amount {
	value, err := pgsid.ParseNumeric(text)
	if err != nil {
		panic(err)
	}
	return value
}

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

// A composite that is not made, as a value of its fields is refused.
func refused[T any](_ T, err error) error { return err }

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
      cases.filter((item) => item.go ?? item.goRefused),
    )
  }, 300_000)

  // A Go query writing varchar(3)[], numeric(4,1)[] and code[] columns gives the server's answer:
  // the parameters are read first, a domain's under its chain's modifier, then each written column
  // through its own modifier, then the table's CHECKs. It sends the statement only where the server
  // stores the row.
  it('send or refuse a Go query writing such columns as the server answers', async () => {
    const queryCases: [string, string][] = [
      [
        'written varchar(3)[] element too long',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Vs: array([]string{"abcd"})',
      ],
      [
        'written varchar(3)[] element cut to the modifier',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Vs: array([]string{"ab  "})',
      ],
      [
        'written numeric(4,1)[] element beyond the modifier',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Ns: array([]pgsid.Numeric{num("1000")})',
      ],
      [
        "written numeric(4,1)[] element rounded onto the CHECK's value",
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Ns: array([]pgsid.Numeric{num("4.96")})',
      ],
      [
        'written domain element too long',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Codes: array([]public.Code{"abcd"})',
      ],
      [
        'written domain element failing its CHECK',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Codes: array([]public.Code{"bad"})',
      ],
      [
        "a later parameter's input before an earlier column's modifier",
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Ns: array([]pgsid.Numeric{num("1000")}), Codes: array([]public.Code{"abcd"})',
      ],
      [
        "an earlier column's modifier before a later one's",
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Vs: array([]string{"abcd"}), Ns: array([]pgsid.Numeric{num("1000")})',
      ],
      [
        'valid arrays and a later CHECK false',
        'Id: pgsid.NullFromPtr(ptr(int32(-1))), Vs: array([]string{"ok"}), Ns: array([]pgsid.Numeric{num("1.25")}), Codes: array([]public.Code{"ok"})',
      ],
      [
        'valid row',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), Vs: array([]string{"ok"}), Ns: array([]pgsid.Numeric{num("1.25")}), Codes: array([]public.Code{"ok"})',
      ],
      [
        'written modifier-domain column too long',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), S: pgsid.NullFromPtr(ptr(public.Short("abcd")))',
      ],
      [
        'valid modifier-domain column and a later CHECK false',
        'Id: pgsid.NullFromPtr(ptr(int32(-1))), S: pgsid.NullFromPtr(ptr(public.Short("ok  ")))',
      ],
      [
        'valid modifier-domain column',
        'Id: pgsid.NullFromPtr(ptr(int32(1))), S: pgsid.NullFromPtr(ptr(public.Short("ok  ")))',
      ],
    ]
    const served = await PGlite.create()
    await served.exec(schema)
    const listener = await servePglite(served)
    try {
      await writeFile(
        join(root, 'generated/go/queries/coded/written_test.go'),
        `package coded

import (
	"context"
	"errors"
	"os"
	"testing"

	pgsid "github.com/racinette/pgsid/go"
	pgsidpgx "example.com/pgsid-domain-modifier-elements/generated/go/queries/pgsid/pgx"
	public "example.com/pgsid-domain-modifier-elements/generated/go/schema/public"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var _ = public.Code("")

type counting struct {
	pgsidpgx.DBTX
	sent int
}

func (c *counting) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent++
	return c.DBTX.Exec(ctx, sql, args...)
}

func ptr[T any](value T) *T { return &value }

${goArrays}
func num(text string) pgsid.Numeric {
	value, err := pgsid.ParseNumeric(text)
	if err != nil {
		panic(err)
	}
	return value
}

// The server's error, or the generated query's, as its SQLSTATE, message and constraint.
func describe(err error) string {
	var server *pgconn.PgError
	var violation *pgsid.CheckViolation
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "stored"
	case errors.As(err, &server):
		return server.Code + " " + server.Message + " [" + server.ConstraintName + "]"
	case errors.As(err, &violation):
		return violation.SQLState() + " " + violation.Error() + " [" + violation.Constraint() + "]"
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message() + " []"
	}
	return "unsent " + err.Error()
}

func TestWritten(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("PGSID_GO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if err := pgsidpgx.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name   string
		params InsertWrittenParams
	}{
${queryCases.map(([name, params]) => `\t\t{${JSON.stringify(name)}, InsertWrittenParams{${params}}},`).join('\n')}
	} {
		_, err := conn.Exec(ctx, InsertWrittenSQL, c.params.Id, c.params.Vs, c.params.Ns, c.params.Codes, c.params.S)
		server := describe(err)
		db := &counting{DBTX: conn}
		got := describe(New(db).InsertWritten(ctx, c.params))
		if got != server {
			t.Errorf("%s: the generated query gives %q, the server %q", c.name, got, server)
		}
		if (got == "stored") != (db.sent == 1) || db.sent > 1 {
			t.Errorf("%s: sent %d", c.name, db.sent)
		}
		t.Logf("%s: %s", c.name, got)
	}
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
          'TestWritten',
          '-v',
          './generated/go/queries/coded/',
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            GOTOOLCHAIN: 'local',
            PGSID_GO_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${listener.port}/postgres?sslmode=disable`,
          },
        },
      ).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(`${error.stdout}${error.stderr}`)
      })
      for (const [name] of queryCases) expect(result.stdout).toContain(`${name}: `)
      expect(result.stdout).toContain('valid row: stored')
    } finally {
      await listener.close()
      await served.close()
    }
  }, 300_000)

  const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
  it.skipIf(spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status !== 0)(
    'fail as the server does in Rust, with its message, in validators and parameter readers',
    async () => {
      const query = await readFile(join(root, 'src/queries/coded.rs'), 'utf8')
      const reader = (parameter: string) => {
        const match = new RegExp(`parameters::(read_\\d+)\\([^,"]*, "${parameter}"`, 'u').exec(
          query,
        )
        if (!match) throw new Error(`InsertCoded reads ${parameter} through no reader`)
        return match[1]!
      }
      const lines = [
        ...[...cases, ...readings]
          .filter((item) => item.refused)
          .map((item) => `    refused(${JSON.stringify(item.label)}, vec![${item.refused}]);`),
        ...cases
          .filter((item) => item.rust)
          .map(
            (item) =>
              `    show(${JSON.stringify(item.label)}, ${typeName(item.table ?? 'coded')}CheckInput { ${item.rust}, ..Default::default() }.validate());`,
          ),
        ...readings
          .filter((item) => item.rust)
          .map(
            (item) =>
              `    show_reading(${JSON.stringify(item.label)}, db::pgsid::parameters::${reader(item.parameter)}(declared_settings(), ${JSON.stringify(item.parameter)}, ${item.rust}));`,
          ),
      ]
      await writeFile(
        join(root, 'src/main.rs'),
        `mod db;

use db::pgsid::*;
use db::pgsid::array::{Depth, Nesting};
use db::public::*;
${rustDeclaration({ serverEncoding: 'UTF8' })}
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

fn words<T: TextElement, const D: usize>(list: <Depth<D> as Nesting>::List<T>) -> PgArray<T, D>
where
    Depth<D>: Nesting,
{
    PgArray::<T, D>::varchar(&declared_settings(), list).unwrap()
}
fn refused(label: &str, list: Vec<Option<StrictCode>>) {
    let error = PgArray::<StrictCode, 1>::varchar(&declared_settings(), list).unwrap_err();
    println!("case {label}: {} {}", error.code(), error.message());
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
        ...cases.filter((item) => item.rust ?? item.refused),
        ...readings.map((item) => ({ ...item, text: { id: '1', ...item.text } })),
      ])
    },
    1_000_000,
  )
})
