import { describe, expect, it } from 'vitest'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
// @ts-expect-error -- this in-repository .mjs module intentionally has no declaration file
import { createParser } from '../../tools/check-transpiler/dialects/addons.mjs'
// @ts-expect-error -- this in-repository .mjs module intentionally has no declaration file
import { sqlErrorCodeIssues } from '../../tools/check-transpiler/dialects/sql-error-codes.mjs'

type Issue = { code: string; message: string; path: string; line?: number; column?: number }

const parse = (
  createParser as (wasm: Buffer) => (graph: unknown) => { document?: unknown; error?: string }
)(checkRustAsset('check-rust-parser.wasm'))

const runtimeHeader = `
#[derive(Clone, PartialEq, Eq)]
pub struct SqlError {
    pub state: u32,
    pub message: String,
}

pub fn make_sql_error(state: u32) -> SqlError {
    SqlError { state: state, message: String::new() }
}
`

const checkOp = (opSource: string): Issue[] => {
  const parsed = parse({
    schemaVersion: 1,
    locations: true,
    modules: [
      {
        name: 'checkruntime',
        dependencies: [],
        files: [{ path: 'crates/check-evaluator/src/values.rs', source: runtimeHeader }],
      },
      {
        name: 'pg_catalog',
        dependencies: ['checkruntime'],
        files: [
          { path: 'crates/check-evaluator/src/operations/pg_catalog/sample.rs', source: opSource },
        ],
      },
    ],
  })
  if (parsed.error !== undefined) throw new Error(`parse failed: ${parsed.error}`)
  return (sqlErrorCodeIssues as (document: unknown) => Issue[])(parsed.document)
}

describe('sql error codes espalier rule', () => {
  it('accepts SQL errors raised with fixed, named, non-zero u32 constants', () => {
    const issues = checkOp(`
const SAMPLE_INVALID: u32 = 3484946;

pub fn raise_named() -> SqlError {
    make_sql_error(SAMPLE_INVALID)
}

pub fn raise_struct() -> SqlError {
    SqlError { state: SAMPLE_INVALID, message: String::new() }
}
`)
    expect(issues).toEqual([])
  })

  it('rejects unnamed literals, zero constants, variables, fields, and parameter-forwarding helpers outside values.rs', () => {
    expect(
      checkOp(`
pub fn raise_zero() -> SqlError {
    make_sql_error(0)
}
`),
    ).toMatchObject([
      {
        code: 'non_fixed_sql_error_code',
        path: 'check-evaluator/src/operations/pg_catalog/sample.rs',
      },
    ])

    expect(
      checkOp(`
pub fn raise_literal() -> SqlError {
    make_sql_error(3452619)
}
`),
    ).toMatchObject([{ code: 'non_fixed_sql_error_code' }])

    expect(
      checkOp(`
const ZERO_CODE: u32 = 0;

pub fn raise_zero_const() -> SqlError {
    make_sql_error(ZERO_CODE)
}
`),
    ).toMatchObject([{ code: 'non_fixed_sql_error_code' }])

    expect(
      checkOp(`
struct Parsed { error: u32 }

pub fn raise_field(parsed: Parsed) -> SqlError {
    make_sql_error(parsed.error)
}
`),
    ).toMatchObject([{ code: 'non_fixed_sql_error_code' }])

    expect(
      checkOp(`
const SAMPLE_INVALID: u32 = 3484946;

fn wrap_code(code: u32) -> SqlError {
    make_sql_error(code)
}

pub fn call_wrapper() -> SqlError {
    wrap_code(SAMPLE_INVALID)
}
`),
    ).toMatchObject([{ code: 'non_fixed_sql_error_code' }])

    expect(
      checkOp(`
pub fn struct_from_param(code: u32) -> SqlError {
    SqlError { state: code, message: String::new() }
}
`),
    ).toMatchObject([{ code: 'non_fixed_sql_error_code' }])
  })
})
