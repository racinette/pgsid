import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseSync } from 'libpg-query'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Outcome } from '../../tools/check-rust/parity.js'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { evaluateBound, planBound } from '../../src/query/expression-evaluation.js'
import { evaluatedExpression } from '../../src/query/planned-expression.js'

// A row compared through an operator with a subquery is a ROWCOMPARE sublink: the one row the
// subquery yields is compared field by field, NULL where it yields none, and a second row fails
// with 21000. A subquery that reads no column of the row runs as an initplan when the comparison
// first reads one of its values, after the field computed before it: every row is read then,
// and the comparison computed over the first row's values, NULLs where there is none. One that
// reads a column compares each row as it reads it, before it reads the next. Each form is
// computed for each row as planned and, where the planner leaves the comparison as written, as
// bound.
const forms = [
  '(width, 1) = (SELECT 1, 1)',
  '(width, 1) = (SELECT 1, 2)',
  '(width, 1) < (SELECT 1, 2)',
  '(width, 1) >= (SELECT 2, 0)',
  '(width, 1) <> (SELECT 1, 1)',
  'ROW(width) = (SELECT 1)',
  '(width, 1) = (SELECT 1, 1 WHERE false)',
  '(width, 1) = (SELECT x, 1 FROM generate_series(1, 2) x)',
  '(width, 1) = (SELECT x, 1 FROM generate_series(1, 2) x ORDER BY x DESC LIMIT 1)',
  // An initplan: every row read before the comparison, which then reads NULLs where there is
  // none, after the field computed before it.
  '(width, 10 / (width - 1)) = (SELECT 1, 2 UNION ALL SELECT 3, 4)',
  '(width, 10 / (width - 1)) = (SELECT 1, 2 WHERE false)',
  '(width * 2147483647, 1) = (SELECT 10 / (x - 1), 2 FROM generate_series(1, 1) x)',
  '(width, 1) < (SELECT 10 / (x - 1), 2 FROM generate_series(0, 1) x)',
  // A subplan: each row compared as it is read.
  '(width, 10 / (width - 1)) = (SELECT width, 2 UNION ALL SELECT 3, 4)',
  '(width, 10 / (width - 1)) = (SELECT width, 2 WHERE false)',
  '(width * 2147483647, 1) = (SELECT 10 / (x - width), 2 FROM generate_series(2, 2) x)',
  '(width, 1) = (SELECT width, 1 UNION ALL SELECT width, 2)',
  '(width, 1) = (SELECT x + width, 1 FROM generate_series(0, 1) x WHERE x > width)',
]
// The planner folds a comparison with a NULL constant and puts it after those over a column, so
// the first value read, and whether the initplan runs at all, differ from the comparison as
// written.
// A subquery whose references to the row vanish in its own constant folding is an initplan, as
// build_subplan decides from what is left: no row read, the comparison is still computed. One
// whose references stay compares each row as it reads it, and none here.
const plannedOnly = [
  '(NULL::int4, 10 / (width - 1)) = (SELECT 1, 2 UNION ALL SELECT 3, 4)',
  '(NULL::int4, NULL::int4) = (SELECT 1, 2 UNION ALL SELECT 3, 4)',
  '(width, 10 / (width - 1)) = (SELECT 1, 2 WHERE false AND width > 0)',
  '(width, 10 / (width - 1)) = (SELECT 1, 2 WHERE width > 0 AND 1 > 2)',
  '(width, 10 / (width - 1)) = (SELECT CASE WHEN true THEN 1 ELSE width END, 2 WHERE false)',
  '(width, 10 / (width - 1)) = (SELECT 1, 2 WHERE width > 0 AND width < 0)',
]
const widths = [0, 1, 2, 3]

it('compares a row with the one row a subquery yields, in every target', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-row-subquery-'))
  try {
    await pg.exec('CREATE TABLE row_subquery(width int4)')
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'row_subquery')!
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
    const all = [...forms, ...plannedOnly]
    const expected = new Map<string, Outcome>()
    const states = new Set<string>()
    for (const [index, sql] of all.entries())
      for (const width of widths) {
        await pg.exec(`TRUNCATE row_subquery; INSERT INTO row_subquery VALUES (${width})`)
        try {
          const { rows } = await pg.query<{ outcome: boolean | null }>(
            `SELECT (${sql}) AS outcome FROM row_subquery`,
          )
          const outcome = rows[0]!.outcome
          expected.set(`${index}_${width}`, {
            kind: outcome === null ? 'Null' : outcome ? 'True' : 'False',
          })
        } catch (cause) {
          const { code } = cause as { code: string }
          states.add(code)
          expected.set(`${index}_${width}`, { kind: 'Error', value: { state: parseInt(code, 36) } })
        }
      }
    expect([...states].sort()).toEqual(['21000', '22003', '22012'])
    const cases = all.flatMap((sql, index) =>
      (plannedOnly.includes(sql) ? [true] : [true, false]).map((planned) => ({
        index,
        name: `rowcompare_${index}_${planned ? 'planned' : 'bound'}`,
        expression: lower(`rowcompare_${index}`, sql, planned),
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
    await runCheckParity(
      directory,
      'rowsubquery',
      group,
      cases.map(({ name }) => name),
      cases.flatMap(({ name, index }) =>
        widths.map((width) => ({
          name,
          row: { width: { kind: 'Value' as const, value: width } },
          expected: expected.get(`${index}_${width}`)!,
        })),
      ),
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 600_000)

// Over constants the subquery reads no column, so it is an initplan, folded by the evaluator as
// the server plans it.
it('folds a closed row compared with a subquery as the server computes it', async () => {
  const pg = await PGlite.create()
  try {
    const closed = [
      '(1, 2) = (SELECT 1, 2)',
      '(1, 2.5) < (SELECT 1, 3)',
      '(1, 2) <> (SELECT x, 2 FROM generate_series(1, 1) x)',
      '(1, 2) = (SELECT 1, 2 WHERE false)',
      '(1, 2) = (SELECT x, 2 FROM generate_series(1, 2) x)',
      '(1, 2) = (SELECT 10 / x, 2 FROM generate_series(1, 0, -1) x)',
      '(1, 2) = (SELECT 1, 2 UNION ALL SELECT 10 / 0, 4)',
    ]
    const expressionOf = (sql: string): unknown =>
      (
        parseSync(`SELECT ${sql}`) as {
          stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
        }
      ).stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val
    const engine = createEvaluatorEngine({ rowOrder: 'sorted' })
    for (const sql of closed) {
      let want: { kind: string; value?: unknown; code?: string }
      try {
        const { rows } = await pg.query<{ value: boolean | null }>(`SELECT (${sql}) AS value`)
        want = rows[0]!.value === null ? { kind: 'Null' } : { kind: 'Value', value: rows[0]!.value }
      } catch (cause) {
        want = { kind: 'Error', code: (cause as { code: string }).code }
      }
      const root = expressionOf(sql)
      const bound = bindCatalogValue(root)
      expect([sql, bound.expression.kind]).not.toEqual([sql, 'uncertain'])
      const [{ planned }] = planBound(
        engine,
        [
          {
            expression: bound.expression,
            withFacts: bindCatalogValue(root, [], {}, { parseFacts: true }).expression,
          },
        ],
        [],
      ) as [ReturnType<typeof planBound>[number]]
      const [result] = evaluateBound(
        [{ expression: evaluatedExpression(planned, bound.type!), type: bound.type! }],
        { rowOrder: 'sorted' },
      )!
      expect([sql, result?.kind === 'Error' ? 'Error' : result?.kind]).toEqual([sql, want.kind])
      if (want.kind === 'Error')
        expect([sql, (result?.value as { state: number }).state]).toEqual([
          sql,
          parseInt(want.code!, 36),
        ])
      if (want.kind === 'Value') expect([sql, result?.value]).toEqual([sql, want.value])
    }
  } finally {
    await pg.close()
  }
}, 300_000)
