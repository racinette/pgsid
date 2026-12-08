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

// transformExpr reads a string literal where the node it is an operand of is built, once all its
// operands are analysed, a cast's operand where the cast is analysed, and the default result of a
// CASE before its other results, so the first literal that fails is the server's error whatever
// order the bound tree holds the literals in. Each form is computed as planned, where the
// planner's parse step reads the literals, and as bound, where the evaluator reads them first.
it('reads the literals of an expression in the order the parser reads them', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-literal-parse-order-'))
  try {
    await pg.exec(`
      CREATE TABLE literal_order(width int4, source text);
      INSERT INTO literal_order VALUES (3, '1')`)
    const forms = [
      "int4pl('1x', '99999999999'::int4) IS NULL",
      "'1x' + '99999999999'::int4 IS NULL",
      "coalesce('1x', '99999999999'::int4) IS NULL",
      "ARRAY['1x', '99999999999'::int4] IS NULL",
      "CASE WHEN width > 0 THEN '1x' ELSE '99999999999'::int4 END IS NULL",
      "CASE WHEN width > 0 THEN 1 WHEN width < 0 THEN '1x' ELSE '99999999999' END IS NULL",
      "('1x', width) = (3, '99999999999')",
      "(width, '1x') = ('99999999999', 3)",
      "width IN (width + '1x', '99999999999'::int4)",
      "width IN ('99999999999'::int4, '1x')",
      "width > 0 AND int4pl('1x', '99999999999'::int4) > 0",
      "width BETWEEN '1x' AND '99999999999'::int4",
      "'99999999999'::int4 IS NULL OR '1x'::int4 IS NULL",
      "B'12' IS NULL OR '99999999999'::int4 IS NULL",
      "'99999999999'::int4 IS NULL OR B'12' IS NULL",
      // Read before anything is computed, in a branch the run does not take as well.
      "width > 0 OR '2020-13-01'::date IS NULL",
      "CASE WHEN width > 0 THEN 1 ELSE '2020-13-01'::date - '2020-01-01' END IS NULL",
      // Read without failing, then computed.
      "int4pl('5', '7'::int4) = 12",
      "coalesce('1', '2'::int4) = 1",
      "CASE WHEN width > 0 THEN '4' ELSE '5'::int4 END = 4",
      "width IN (width + '1', '5'::int4)",
      "('1', width) = (1, '3')",
    ]
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'literal_order')!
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
    const expected: Outcome[] = []
    const states = new Set<string>()
    for (const sql of forms) {
      try {
        const { rows } = await pg.query<{ outcome: boolean | null }>(
          `SELECT (${sql}) AS outcome FROM literal_order`,
        )
        const outcome = rows[0]!.outcome
        expected.push({ kind: outcome === null ? 'Null' : outcome ? 'True' : 'False' })
      } catch (cause) {
        const { code } = cause as { code: string }
        states.add(code)
        expected.push({ kind: 'Error', value: { state: parseInt(code, 36) } })
      }
    }
    expect([...states].sort()).toEqual(['22003', '22008', '22P02'])
    const cases = forms.flatMap((sql, index) =>
      [true, false].map((planned) => ({
        sql,
        name: `order_${index}_${planned ? 'planned' : 'bound'}`,
        expression: lower(`order_${index}`, sql, planned),
        expected: expected[index]!,
      })),
    )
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
    const row: Row = {
      width: { kind: 'Value', value: 3 },
      source: { kind: 'Value', value: '1' },
    }
    await runCheckParity(
      directory,
      'literalorder',
      group,
      cases.map(({ name }) => name),
      cases.map(({ name, expected }) => ({ name, row, expected })),
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

// A node whose literals the binder does not order leaves an expression undecided where the parser
// reads another literal beside it.
it('leaves an expression undecided where the order of its literals is not told', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec('CREATE TABLE literal_unordered(width int4)')
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'literal_unordered')!
    const lower = (sql: string) =>
      lowerTableCheck(
        table,
        { name: 'unordered', type: 'check', definition: `CHECK (${sql})`, enforced: false },
        catalog.enums,
        catalog.domains,
        'source',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )!.expression
    const sql = "('{1,x}'::int4[])[1] IS NULL OR '99999999999'::int4 IS NULL"
    await expect(pg.query(`PREPARE unordered AS SELECT (${sql})`)).rejects.toMatchObject({
      code: '22P02',
    })
    expect(lower(sql)).toEqual({ kind: 'uncertain' })
    // One literal has no order to tell.
    expect(lower("('{1,x}'::int4[])[1] IS NULL").kind).not.toBe('uncertain')
  } finally {
    await pg.close()
  }
}, 300_000)

// A closed value is computed after the literals the parser reads, in its order.
it('evaluates a closed value after its literals, in the order the parser reads them', async () => {
  const pg = await PGlite.create()
  try {
    const forms = [
      "int4pl('1x', '99999999999'::int4)",
      "coalesce('1x', '99999999999'::int4)",
      "CASE WHEN true THEN '1x' ELSE '99999999999'::int4 END",
      "'1x' + '99999999999'::int4",
      "CASE WHEN true THEN 1 ELSE '2020-13-01'::date - '2020-01-01' END",
      "coalesce('1x', (SELECT '99999999999'::int4))",
      "coalesce('1x', (SELECT x FROM unnest(ARRAY['99999999999'::int4]) x))",
      "length(XMLCONCAT('<a/>', '<b/>')::text) + '1x'",
      "concat_ws(',', VARIADIC ARRAY['1x', '99999999999'::int4])",
      "int4pl('5', '7'::int4)",
    ]
    const values = []
    const expected: { kind: string; code?: string; value?: unknown }[] = []
    for (const sql of forms) {
      try {
        const { rows } = await pg.query<{ value: number }>(`SELECT (${sql}) AS value`)
        expected.push({ kind: 'Value', value: rows[0]!.value })
      } catch (cause) {
        expected.push({ kind: 'Error', code: (cause as { code: string }).code })
      }
      const parsed = await parseSql(`SELECT ${sql}`)
      const root = (
        parsed.stmts![0]!.stmt as { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } }
      ).SelectStmt.targetList[0]!.ResTarget.val
      const bound = bindCatalogValue(root)
      values.push({ expression: bound.expression, type: bound.type! })
    }
    expect(expected.map((item) => item.code ?? item.value)).toEqual([
      '22003',
      '22003',
      '22003',
      '22003',
      '22008',
      '22003',
      '22003',
      '22P02',
      '22003',
      12,
    ])
    const results = evaluateBound(values)!
    forms.forEach((sql, index) => {
      const result = results[index]
      const want = expected[index]!
      if (want.kind === 'Error')
        expect([sql, result?.kind, evaluatorError(result?.value)?.code]).toEqual([
          sql,
          'Error',
          want.code,
        ])
      else expect([sql, result?.kind, Number(result?.value)]).toEqual([sql, 'Value', want.value])
    })
  } finally {
    await pg.close()
  }
}, 300_000)
