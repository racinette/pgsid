import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSync } from 'libpg-query'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { createEvaluatorEngine } from '../../src/query/constant-engine.js'
import { planBound } from '../../src/query/expression-evaluation.js'
import { evaluatedExpression } from '../../src/query/planned-expression.js'
import { runCheckParity, type Outcome, type Row } from '../../tools/check-rust/parity.js'

const expressionOf = (sql: string): unknown =>
  (
    parseSync(`SELECT ${sql}`) as {
      stmts: [{ stmt: { SelectStmt: { targetList: [{ ResTarget: { val: unknown } }] } } }]
    }
  ).stmts[0].stmt.SelectStmt.targetList[0].ResTarget.val

const context: CheckExecutionContext = {
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  extraFloatDigits: 1,
  byteaOutput: 'hex',
  timeZone: 'UTC',
  rowOrder: 'sorted',
}

// Expressions exercising all six PostgreSQL 18.6 subquery planner rules:
// 1. Constant sort keys (get_eclass_for_sort_expr / pathkey_is_redundant)
// 2. Values pinned by WHERE (distribute_qual_to_rels / process_equivalence)
// 3. Postponed outputs (make_sort_input_target)
// 4. Order of WHERE conditions (order_qual_clauses + Result One-Time Filter)
// 5. Pulling up a one-row VALUES (pull_up_simple_values / is_simple_values)
// 6. Subqueries whose planning fails (simplify_EXISTS_query / subquery_planner / SS_process_sublinks)
const closedCases: readonly string[] = [
  // 1. Constant sort keys
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY CASE WHEN true THEN 1 ELSE x END LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY 1 + 2 LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x ORDER BY x, x)',

  // 2. Values pinned by WHERE
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE x = 1 ORDER BY x LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE x = 1::bigint ORDER BY x LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE NOT (x <> 1) ORDER BY x LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x = 10 ORDER BY 10 / x LIMIT 1)',
  '(SELECT 10 / x FROM (VALUES (1, 1), (0, 0)) v(x, y) WHERE x = y AND y = 1 ORDER BY x LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE x = 1 OR x = 0 ORDER BY x LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE x >= 0 ORDER BY x DESC LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE x = x ORDER BY x DESC LIMIT 1)',
  "ARRAY(SELECT t FROM unnest(ARRAY['a', 'b']) t WHERE t = 'a' COLLATE \"C\" ORDER BY t COLLATE \"C\" LIMIT 1)",
  'ARRAY(SELECT DISTINCT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x = 10)',
  'EXISTS (SELECT 10 / x FROM generate_series(1, 0, -1) x WHERE 10 / x = 10 UNION SELECT 2)',

  // 3. Postponed outputs (make_sort_input_target: cost > 10 * cpu_operator_cost)
  '(SELECT 10 / x + (x + 1) + (x + 2) + (x + 3) + (x + 4) + (x + 5) + (x + 6) FROM generate_series(1, 0, -1) x ORDER BY x DESC LIMIT 1)',
  '(SELECT 10 / x FROM generate_series(1, 0, -1) x ORDER BY x DESC LIMIT 1)',
  'ARRAY(SELECT 10 / x + (x + 1) + (x + 2) + (x + 3) + (x + 4) + (x + 5) + (x + 6) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  '37 <> ALL (SELECT 10 / x + (x + 1) + (x + 2) + (x + 3) + (x + 4) + (x + 5) + (x + 6) FROM generate_series(1, 0, -1) x ORDER BY x DESC)',
  '(SELECT 10 / x + (x + 1) + (x + 2) + (x + 3) + (x + 4) + (x + 5) + (x + 6) AS v FROM generate_series(1, 0, -1) x ORDER BY v DESC LIMIT 1)',

  // 4. Order of WHERE conditions (order_qual_clauses + Result One-Time Filter)
  'ARRAY(SELECT x FROM generate_series(0, 1) x WHERE 10 / x > 0 AND x > 0)',
  'ARRAY(SELECT x FROM unnest(ARRAY[NULL, 1]) x WHERE 10 / coalesce(x, 0) > 0 AND x IS NOT NULL)',
  'ARRAY(SELECT x FROM unnest(ARRAY[NULL, 1]) x WHERE 10 / coalesce(x, 0) > 0 AND x = x)',
  'ARRAY(SELECT x FROM generate_series(0, 1) x WHERE 10 / x > 0 AND x + 1 > 1)',
  'ARRAY(SELECT x FROM generate_series(0, 1) x WHERE x + 1 > 1 AND 10 / x > 0)',
  'ARRAY(SELECT x FROM generate_series(1, 5, 0) x WHERE false)',
  '(SELECT count(*) FROM generate_series(1, 5, 0) x WHERE 1 = 2)',

  // 5. Pulling up a one-row VALUES (pull_up_simple_values)
  '(SELECT 1 FROM (VALUES (1 / 0)) v(x))',
  'EXISTS (SELECT x FROM (VALUES (1 / 0)) v(x))',
  '(SELECT count(*) FROM (VALUES (1 / 0)) v(x))',
  '(SELECT x FROM (VALUES (1 / 0)) v(x) WHERE false)',
  '(SELECT 1 FROM (VALUES (1), (1 / 0)) v(x))',
  'EXISTS (SELECT 1 FROM (VALUES (1), (1 / 0)) v(x))',
  '(SELECT 10 / x FROM (VALUES (1)) v(x) WHERE x = 2)',
  '(SELECT 10 / x FROM (VALUES (0)) v(x) WHERE x = 2)',
  '(SELECT count(x) FROM (VALUES (1 / 0)) v(x))',

  // 6. Subqueries whose planning fails (simplify_EXISTS_query + subquery_planner + SS_process_sublinks)
  'EXISTS (SELECT 1 / 0 LIMIT 1 + 1)',
  'EXISTS (SELECT 1 / 0 LIMIT NULL::int)',
  'EXISTS (SELECT 1 / 0 LIMIT 1 - 1)',
  'EXISTS (SELECT 1 / 0 OFFSET 0)',
  'EXISTS (SELECT 1 LIMIT 1 / 0)',
  'CASE WHEN true THEN 1 ELSE (SELECT 1 / 0) END',
  'false AND EXISTS (SELECT 1 WHERE 1 / 0 = 1)',
  "(SELECT 'x'::int) + (1 / 0)",
  "(SELECT 1 / 0 FROM generate_series(1, 'x'::int) x)",
]

describe('subquery planner rules', () => {
  let pg: PGlite

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(
      "SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'; SET TimeZone = 'UTC'",
    )
  })

  afterAll(async () => {
    await pg?.close()
  })

  it('matches PostgreSQL 18.6 across Rust, Go, and TypeScript for closed subquery planner cases', async () => {
    const engine = createEvaluatorEngine(context)
    const serverAnswers: (
      { kind: 'value'; text: string | null } | { kind: 'error'; state: string }
    )[] = []
    for (const sql of closedCases) {
      try {
        const result = await pg.query<{ value: string | null }>(`SELECT (${sql})::text AS value`)
        serverAnswers.push({ kind: 'value', text: result.rows[0]!.value })
      } catch (error) {
        serverAnswers.push({ kind: 'error', state: (error as { code: string }).code })
      }
    }

    const boundText = closedCases.map((sql) => {
      const root = expressionOf(`(${sql})::text`)
      return {
        expression: bindCatalogValue(root).expression,
        withFacts: bindCatalogValue(root, [], {}, { parseFacts: true }).expression,
      }
    })
    const plannedText = planBound(engine, boundText, [], 'target', true)

    const checks: {
      expression: ReturnType<typeof evaluatedExpression>
      identity: { schema: string; kind: 'table'; owner: string; constraint: string }
    }[] = []
    const names: string[] = []
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []

    closedCases.forEach((sql, index) => {
      const answer = serverAnswers[index]!
      const { planned } = plannedText[index]!
      expect(planned.kind, sql).not.toBe('undecided')
      if (planned.kind === 'raises') {
        expect(answer, sql).toEqual({ kind: 'error', state: planned.error.code })
        return
      }
      const name = `case_${index}`
      const plannedBool = evaluatedExpression(planned, 'pg_catalog.text')
      const textExpr =
        plannedBool.kind === 'eval-scalar'
          ? plannedBool.expression
          : ({ kind: 'check', type: 'pg_catalog.bool', expression: plannedBool } as const)
      const boolExpr =
        answer.kind === 'value'
          ? answer.text === null
            ? ({
                kind: 'eval-scalar',
                expression: {
                  kind: 'null-test',
                  type: 'pg_catalog.bool',
                  negated: false,
                  operand: textExpr,
                },
              } as const)
            : ({
                kind: 'eval-scalar',
                expression: {
                  kind: 'call',
                  call: {
                    kind: 'operator',
                    signature: 'operator:["pg_catalog","="](pg_catalog.text,pg_catalog.text)',
                    type: 'pg_catalog.bool',
                    collation: 'C',
                  },
                  operands: [
                    textExpr,
                    {
                      kind: 'certain',
                      expression: { kind: 'text', type: 'pg_catalog.text', value: answer.text },
                    },
                  ],
                },
              } as const)
          : ({
              kind: 'eval-scalar',
              expression: {
                kind: 'null-test',
                type: 'pg_catalog.bool',
                negated: false,
                operand: textExpr,
              },
            } as const)
      checks.push({
        expression: boolExpr,
        identity: { schema: 'public', kind: 'table', owner: 'subquery_planner', constraint: name },
      })
      names.push(name)
      fixtures.push({
        name,
        row: {},
        expected:
          answer.kind === 'value'
            ? { kind: 'True' }
            : { kind: 'Error', value: { state: Number.parseInt(answer.state, 36) } },
      })
    })

    const prepared = prepareCheckRustGroup(checks, context)
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-subquery-planner-'))
    try {
      await runCheckParity(directory, 'subqueryplanner', prepared, names, fixtures)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 300_000)

  it('plans runtime-column subqueries with One-Time Filter and planning-time failures matching PostgreSQL 18.6', async () => {
    const engine = createEvaluatorEngine(context)
    const columns = [
      { name: 'col', typeName: 'pg_catalog.int4', collationByCodePoint: false, isRowType: false },
    ]

    await pg.exec(
      'CREATE TEMP TABLE runtime_col_probe (col int4); INSERT INTO runtime_col_probe VALUES (-1)',
    )
    // Failing subquery inside a live runtime branch fails at planning time even when col = -1.
    for (const sql of [
      'CASE WHEN col > 0 THEN (SELECT 1 / 0) ELSE 0 END = 0',
      'col > 0 AND EXISTS (SELECT 1 WHERE 1 / 0 = 1)',
    ]) {
      const root = expressionOf(sql)
      const planned = planBound(
        engine,
        [
          {
            expression: bindCatalogValue(root, columns).expression,
            withFacts: bindCatalogValue(root, columns, {}, { parseFacts: true }).expression,
          },
        ],
        [],
        'qual',
        true,
      )[0]!.planned
      expect(planned.kind, sql).toBe('raises')
      if (planned.kind === 'raises') expect(planned.error.code, sql).toBe('22012')
      await expect(pg.query(`SELECT (${sql}) FROM runtime_col_probe`)).rejects.toMatchObject({
        code: '22012',
      })
    }

    // Pseudoconstant WHERE referencing an outer column becomes a One-Time Filter evaluated
    // before generate_series(1, 5, 0), avoiding step-size-zero error when col = -1.
    const oneTimeSql =
      'ARRAY(SELECT x FROM generate_series(1, 5, 0) x WHERE col > 0) = ARRAY[]::int[]'
    expect(
      (await pg.query<{ v: boolean }>(`SELECT (${oneTimeSql}) AS v FROM runtime_col_probe`))
        .rows[0]!.v,
    ).toBe(true)
    const root = expressionOf(oneTimeSql)
    const planned = planBound(
      engine,
      [
        {
          expression: bindCatalogValue(root, columns).expression,
          withFacts: bindCatalogValue(root, columns, {}, { parseFacts: true }).expression,
        },
      ],
      [],
      'qual',
      true,
    )[0]!.planned
    expect(planned.kind).toBe('run')
    if (planned.kind === 'run') {
      const identity = {
        schema: 'public',
        kind: 'table' as const,
        owner: 'subquery_onetime',
        constraint: 'skip_bad_series',
      }
      const prepared = prepareCheckRustGroup(
        [{ expression: planned.expression, identity }],
        context,
      )
      const directory = await mkdtemp(join(tmpdir(), 'pgsid-subquery-onetime-'))
      try {
        await runCheckParity(
          directory,
          'subqueryonetime',
          prepared,
          [identity.constraint],
          [
            {
              name: identity.constraint,
              row: { col: { kind: 'Value', value: -1 } },
              expected: { kind: 'True' },
            },
            {
              name: identity.constraint,
              row: { col: { kind: 'Value', value: 1 } },
              expected: { kind: 'Error', value: { state: Number.parseInt('22023', 36) } },
            },
          ],
        )
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  }, 300_000)
})
