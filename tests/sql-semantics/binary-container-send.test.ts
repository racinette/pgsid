import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { parseSync } from 'libpg-query'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { valueBinding } from '../../src/query/expression-evaluation.js'
import type { BinaryTypes } from '../../src/sql-semantics/expressions.js'
import type { EvalBoolExpression } from '../../src/sql-semantics/check-expressions.js'
import {
  prepareCheckRustValueGroup,
  type prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import {
  checkRustEntryName,
  checkRustValueEntryName,
  checkRustValueEntryNames,
} from '../../src/codegen/shared/check-rust-names.js'
import {
  runCheckParity,
  rustSettingArguments,
  type Outcome,
} from '../../tools/check-rust/parity.js'

// Arrays and records written by array_send and record_send when the caller names the types their
// bytes carry, compared byte for byte with the server's. Each header names the element or field
// types by OID; those OIDs are read from the server's catalog here, as a generator reads them.
const schema = `CREATE TYPE pair AS (left_side integer, right_side text);
CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
CREATE TYPE mood AS ENUM ('calm', 'loud');`
const values = [
  'ARRAY[1, 2]',
  'ARRAY[1, NULL]::integer[]',
  'ARRAY[[1, 2], [3, 4]]',
  "'[0:1]={5,6}'::integer[]",
  "'{}'::integer[]",
  "ARRAY['a', 'bc']",
  'ARRAY[1::positive]',
  "ARRAY['loud'::mood]",
  "ROW(1, 'a')::pair",
  "ROW(NULL, 'a')::pair",
  "ARRAY[ROW(1, 'a')::pair, NULL]",
  'ROW(1, NULL)::pair',
]

const context = {
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  extraFloatDigits: 1,
  byteaOutput: 'hex',
  timeZone: 'UTC',
} as const

const probe = `
fn value_probe_bytea(actual: ByteaValue, expected: ByteaValue) -> BoolValue {
    if let ByteaValue::Value(bytes) = actual {
        if let ByteaValue::Value(wanted) = expected {
            return BoolValue::Value(bytes == wanted);
        }
        return BoolValue::Value(false);
    }
    if let ByteaValue::Error(error) = actual {
        return BoolValue::Error(error);
    }
    if let ByteaValue::Null = actual {
        return BoolValue::Null;
    }
    bool_unresolved(1)
}
`

it('writes array and record bytes the server writes, element and field types included', async () => {
  const pg = await PGlite.create()
  await pg.exec(schema)
  const catalog = await buildNullabilityCatalog(await snapshotCatalog(pg))
  const typeRow = async (oid: number) =>
    (
      await pg.query<{
        typtype: string
        typelem: number
        typbasetype: number
        typrelid: number
        typcategory: string
      }>(
        'SELECT typtype, typelem::int, typbasetype::int, typrelid::int, typcategory FROM pg_type WHERE oid = $1',
        [oid],
      )
    ).rows[0]!
  const named = async (oid: number): Promise<BinaryTypes> => {
    let row = await typeRow(oid)
    while (row.typtype === 'd') row = await typeRow(row.typbasetype)
    if (row.typcategory === 'A') return { oid, element: await named(row.typelem) }
    if (row.typtype === 'c') {
      const fields = await pg.query<{ type: number }>(
        'SELECT atttypid::int AS type FROM pg_attribute WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped ORDER BY attnum',
        [row.typrelid],
      )
      return { oid, fields: await Promise.all(fields.rows.map((field) => named(field.type))) }
    }
    return { oid }
  }
  const { bind } = valueBinding()
  const entries: Parameters<typeof prepareCheckRustValueGroup>[0][number][] = []
  const expected: string[] = []
  for (const [index, sql] of values.entries()) {
    const typed = await pg.query<{ oid: number; category: string }>(
      `SELECT pg_typeof(${sql})::oid::int AS oid, (SELECT typcategory FROM pg_type WHERE oid = pg_typeof(${sql})) AS category`,
    )
    const { oid, category } = typed.rows[0]!
    const send = category === 'A' ? 'array_send' : 'record_send'
    expected.push(
      (await pg.query<{ hex: string }>(`SELECT encode(${send}(${sql}), 'hex') AS hex`)).rows[0]!
        .hex,
    )
    const root = (
      parseSync(`SELECT ${send}(${sql})`) as {
        stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
      }
    ).stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val
    const bound = bind(root, catalog)
    expect([sql, bound.type]).toEqual([sql, 'pg_catalog.bytea'])
    const scalar = bound.expression as Extract<EvalBoolExpression, { kind: 'eval-scalar' }>
    expect([sql, scalar.kind, scalar.expression.kind]).toEqual([sql, 'eval-scalar', 'call'])
    const call = scalar.expression as Extract<typeof scalar.expression, { kind: 'call' }>
    entries.push({
      expression: {
        kind: 'eval-scalar',
        expression: { ...call, call: { ...call.call, binaryTypes: await named(oid) } },
      } as never,
      type: 'pg_catalog.bytea',
      ...checkRustValueEntryNames('sent', String(index)),
    })
  }
  await pg.close()

  const prepared = prepareCheckRustValueGroup(entries)
  expect(prepared.values.filter((value) => value.kind === 'unsupported')).toEqual([])
  const entry = (constraint: string) =>
    checkRustEntryName({ schema: 'public', kind: 'table', owner: 'sent', constraint })
  // A generated entry's call under the context's settings.
  const sent = (index: number): string => {
    const value = prepared.values[index]!
    const settings = value.kind === 'supported' ? value.settings : []
    return `${checkRustValueEntryName('sent', String(index))}(${rustSettingArguments(settings, context)})`
  }
  const checks = values.map(
    (_, index) =>
      `pub fn ${entry(`bytes_${index}`)}() -> CheckOutcome {\n    let actual = ${sent(index)};\n    let expected = make_bytea_value(${JSON.stringify(expected[index])});\n    let result = value_probe_bytea(actual, expected);\n    check_from_bool(result)\n}`,
  )
  const names = values.map((_, index) => `bytes_${index}`)
  const fixtures: { name: string; row: Record<string, never>; expected: Outcome }[] = names.map(
    (name) => ({ name, row: {}, expected: { kind: 'True' } }),
  )
  const source = prepared.source!
  const evaluators = source.modules.find((module) => module.name === 'checks')!
  // The probe helper is test scaffolding beside the generated entries, outside their dialect.
  const added = checks.join('\n') + '\n'
  evaluators.files.push({ path: 'test/sent.rs', source: probe + added })
  const group: ReturnType<typeof prepareCheckRustGroup> = {
    source,
    evaluatorSource: evaluators.files[0]!.source + added,
    requiresRegex: source.modules.some((module) => module.name === 'regex_engine'),
    checks: names.map((name) => ({ kind: 'supported', entryName: entry(name), inputs: [] })),
  }
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-sent-'))
  try {
    await runCheckParity(directory, 'sentparity', group, names, fixtures)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 900_000)
