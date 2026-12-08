import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'
import { parseSql } from '../../src/ast.js'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import { evaluateBound, evaluatorError } from '../../src/query/expression-evaluation.js'

// make_const reads a decimal constant as an int4 or an int8 where pg_strtoint64 takes its text,
// and otherwise as numeric_in reads it, which fails past numeric's range.
const constants = [
  '1e2000000',
  '1e-2000000',
  '1e131071',
  '1e131072',
  '9.9999e131071',
  '1e-16383',
  '1e-16384',
  '0e2000000',
  '0.0e-20000',
  '1.50',
  '.5e3',
  '1_000.5',
  '00000000000000000001',
  '2147483648',
  '-2147483648',
  '9223372036854775807',
  '9223372036854775808',
  '-9223372036854775808',
  '-9223372036854775809',
  '1_000_000_000_000',
  '0x7FFFFFFFFFFFFFFF',
  '0x8000000000000000',
  '-0x8000000000000000',
  '0xFFFFFFFFFFFFFFFFFFFF',
  '0o7777777777777777',
  '0b1111111111111111111111111111111111111111',
]

// The bound type of a constant as pg_typeof names it; an integer literal binds to no type.
const typeNames: Readonly<Record<string, string>> = {
  'pg_catalog.int8': 'bigint',
  'pg_catalog."numeric"': 'numeric',
}

it('reads a decimal constant as make_const does', async () => {
  const pg = await PGlite.create()
  try {
    const values = []
    const expected: { code?: string; type?: string }[] = []
    for (const sql of constants) {
      let probe = `(${sql}) IS NULL`
      try {
        const { rows } = await pg.query<{ text: string; type: string }>(
          `SELECT (${sql})::text AS text, pg_typeof(${sql})::text AS type`,
        )
        expected.push({ type: rows[0]!.type })
        probe = `(${sql})::text = '${rows[0]!.text}'`
      } catch (cause) {
        expected.push({ code: (cause as { code: string }).code })
      }
      const root = (await parseSql(`SELECT ${sql}`)).stmts![0]!.stmt as {
        SelectStmt: { targetList: { ResTarget: { val: unknown } }[] }
      }
      const bound = bindCatalogValue(root.SelectStmt.targetList[0]!.ResTarget.val)
      if (expected.at(-1)!.type !== undefined)
        expect([sql, bound.type === null ? 'integer' : typeNames[bound.type]]).toEqual([
          sql,
          expected.at(-1)!.type,
        ])
      const check = (await parseSql(`SELECT ${probe}`)).stmts![0]!.stmt as typeof root
      const value = bindCatalogValue(check.SelectStmt.targetList[0]!.ResTarget.val)
      values.push({ expression: value.expression, type: 'pg_catalog.bool' })
    }
    expect(expected.filter((item) => item.code !== undefined).map((item) => item.code)).toEqual([
      '22003',
      '22003',
      '22003',
      '22003',
      '22003',
    ])
    const results = evaluateBound(values)!
    constants.forEach((sql, index) => {
      const result = results[index]
      const want = expected[index]!
      if (want.code !== undefined)
        expect([sql, result?.kind, evaluatorError(result?.value)?.code]).toEqual([
          sql,
          'Error',
          want.code,
        ])
      else expect([sql, result?.kind, result?.value]).toEqual([sql, 'Value', true])
    })
  } finally {
    await pg.close()
  }
}, 300_000)

// A decimal constant past numeric's range fails while the server parses the CHECK, before any
// row is read, in Rust and both targets.
it('fails a CHECK over a decimal constant past numeric range in Rust and both targets', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-decimal-constants-'))
  try {
    await pg.exec('CREATE TABLE decimal_constants(width int4)')
    const forms = [
      'width < 1e2000000',
      'width IS NULL OR width > 1e-2000000',
      'width < 1e131072',
      'width < 9.9999e131071',
      'width::numeric < 0xFFFFFFFFFFFFFFFFFFFF',
      'width > -9223372036854775809',
    ]
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'decimal_constants')!
    const lower = (name: string, sql: string, planned: boolean) =>
      lowerTableCheck(
        table,
        {
          name,
          type: 'check',
          definition: `CHECK (${sql})`,
          ...(planned ? {} : { enforced: false }),
        },
        catalog.enums,
        catalog.domains,
        'source',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )!.expression
    const rows = [3, null]
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    const cases: { name: string; expression: ReturnType<typeof lower> }[] = []
    for (const [index, sql] of forms.entries()) {
      const answers: Outcome[] = []
      for (const width of rows)
        try {
          const { rows: found } = await pg.query<{ outcome: boolean | null }>(
            `SELECT (${sql}) AS outcome FROM (VALUES ($1::int4)) AS decimal_constants(width)`,
            [width],
          )
          const outcome = found[0]!.outcome
          answers.push({ kind: outcome === null ? 'Null' : outcome ? 'True' : 'False' })
        } catch (cause) {
          answers.push({
            kind: 'Error',
            value: { state: parseInt((cause as { code: string }).code, 36) },
          })
        }
      for (const planned of [true, false]) {
        const name = `decimal_${index}_${planned ? 'planned' : 'bound'}`
        cases.push({ name, expression: lower(name, sql, planned) })
        rows.forEach((width, at) =>
          fixtures.push({
            name,
            row: { width: width === null ? { kind: 'Null' } : { kind: 'Value', value: width } },
            expected: answers[at]!,
          }),
        )
      }
    }
    expect(fixtures.filter((item) => item.expected.kind === 'Error').length).toBe(12)
    const group = prepareCheckRustGroup(
      cases.map(({ name, expression }) => ({
        expression,
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        cases[index]!.name + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    await runCheckParity(
      directory,
      'decimalconstants',
      group,
      cases.map(({ name }) => name),
      fixtures,
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)
