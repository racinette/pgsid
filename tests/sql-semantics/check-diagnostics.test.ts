import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'
import { transpileCheckRust } from '../../src/codegen/shared/check-rust-transpile.js'
import { writeGoModule } from '../support/go-module.js'

const conditions = [
  ['2200F', 'zero-length character string'],
  ['21000', 'cardinality violation'],
  ['22004', 'null value not allowed'],
  ['22003', 'numeric value out of range'],
  ['22007', 'invalid date/time format'],
  ['22008', 'date/time field value out of range'],
  ['22009', 'time zone displacement out of range'],
  ['2200C', 'invalid use of escape character'],
  ['22012', 'division by zero'],
  ['22013', 'invalid preceding or following size'],
  ['22011', 'substring error'],
  ['2201B', 'invalid regular expression'],
  ['2201E', 'invalid argument for logarithm'],
  ['2201F', 'invalid argument for power function'],
  ['2201G', 'invalid argument for width_bucket function'],
  ['22023', 'invalid parameter value'],
  ['22025', 'invalid escape sequence'],
  ['22P02', 'invalid text representation'],
  ['42704', 'undefined object'],
  ['42601', 'syntax error'],
  ['22026', 'string data length mismatch'],
  ['22001', 'string data right truncation'],
  ['2202E', 'array subscript error'],
  ['22033', 'invalid SQL/JSON subscript'],
  ['22031', 'invalid argument for SQL/JSON datetime function'],
  ['22036', 'non-numeric SQL/JSON item'],
  ['22038', 'singleton SQL/JSON item required'],
  ['22039', 'SQL/JSON array not found'],
  ['2203A', 'SQL/JSON member not found'],
  ['2203B', 'SQL/JSON number not found'],
  ['2203C', 'SQL/JSON object not found'],
  ['0A000', 'feature not supported'],
  ['54000', 'program limit exceeded'],
  ['XX000', 'internal error'],
  ['ZZZZZ', 'SQL evaluation failed'],
] as const

describe('CHECK SQL error diagnostics', () => {
  it('uses PostgreSQL SQLSTATEs for numeric, SQL pattern, encoding and Unicode escape errors', async () => {
    const pg = await PGlite.create()
    try {
      for (const [expression, state] of [
        [
          "int4multirange(VARIADIC ARRAY[ARRAY['[1,2)'::int4range],ARRAY['[2,3)'::int4range]])",
          '21000',
        ],
        ['int4multirange(VARIADIC ARRAY[NULL::int4range])', '22004'],
        ['ln(0::numeric)', '2201E'],
        ['sqrt(-1::numeric)', '2201F'],
        ['width_bucket(1::numeric, 0::numeric, 2::numeric, 0)', '2201G'],
        [String.raw`pg_catalog.similar_to_escape('\"a\"b\"')`, '2200C'],
        ["pg_catalog.to_ascii('value', -1)", '42704'],
        [String.raw`pg_catalog.unistr('\u123')`, '42601'],
      ] as const) {
        await expect(pg.query(`SELECT ${expression}`)).rejects.toMatchObject({ code: state })
        expect(conditions.some(([code]) => code === state)).toBe(true)
      }
    } finally {
      await pg.close()
    }
  })

  it('preserves condition descriptions and unknown-state fallback in Rust and both targets', async () => {
    const values = await readFile('crates/check-evaluator/src/values.rs', 'utf8')
    const start = values.indexOf('#[derive(Clone, PartialEq, Eq)]\npub struct SqlError {')
    const end = values.indexOf('#[derive(Clone, PartialEq, Eq)]\npub enum BoolValue {')
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const source = values.slice(start, end)
    const generated = transpileCheckRust(source)
    const context = createContext({ exports: {} })
    runInContext(
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
      context,
    )
    const runtime = context['exports'] as {
      makeSqlError: (state: number) => unknown
      sqlErrorMessage: (error: unknown) => { message: string }
    }
    for (const [state, message] of conditions)
      expect(
        runtime.sqlErrorMessage(runtime.makeSqlError(parseInt(state, 36))).message,
        state,
      ).toBe(message)
    // An error that carries the server's message, as one raised while parsing does, gives it.
    const carried = { state: parseInt('42501', 36), message: 'permission denied for function f' }
    expect(runtime.sqlErrorMessage(carried).message).toBe(carried.message)
    const root = await mkdtemp(join(tmpdir(), 'pgsid-check-diagnostics-'))
    try {
      await writeFile(join(root, 'runtime.go'), generated.go)
      await writeGoModule(root, 'diagnostics')
      await writeFile(
        join(root, 'diagnostics_test.go'),
        `package generated
import "testing"
func TestConditions(t *testing.T) {
${conditions.map(([state, message]) => `if value := SqlErrorMessage(MakeSqlError(${parseInt(state, 36)})); value.Message != ${JSON.stringify(message)} { t.Fatalf("${state}: %s", value.Message) }`).join('\n')}
if value := SqlErrorMessage(SqlError{State: ${carried.state}, Message: ${JSON.stringify(carried.message)}}); value.Message != ${JSON.stringify(carried.message)} { t.Fatalf("carried: %s", value.Message) }
}
`,
      )
      await writeFile(
        join(root, 'diagnostics.rs'),
        source +
          `\n#[test] fn conditions() {\n${conditions.map(([state, message]) => `assert_eq!(sql_error_message(make_sql_error(${parseInt(state, 36)})).message, ${JSON.stringify(message)});`).join('\n')}\nassert_eq!(sql_error_message(SqlError { state: ${carried.state}, message: ${JSON.stringify(carried.message)}.to_owned() }).message, ${JSON.stringify(carried.message)});\n}\n`,
      )
      const run = promisify(execFile)
      await run('go', ['test', './...'], {
        cwd: root,
        env: process.env,
      })
      await run('rustc', ['--test', join(root, 'diagnostics.rs'), '-o', join(root, 'diagnostics')])
      await run(join(root, 'diagnostics'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120000)
})
