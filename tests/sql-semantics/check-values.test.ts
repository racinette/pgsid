import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { parseSync } from 'libpg-query'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import {
  prepareCheckRustValueGroup,
  type prepareCheckRustGroup,
} from '../../src/codegen/shared/check-rust-source.js'
import {
  checkRustEntryName,
  checkRustValueEntryName,
  checkRustValueEntryNames,
} from '../../src/codegen/shared/check-rust-names.js'
import { checkRustValueType } from '../../src/codegen/shared/check-rust-evaluator.js'
import { runCheckParity, type Outcome } from '../../tools/check-rust/parity.js'

// Closed expressions evaluated for their values. Each is checked twice in every target: its
// text rendering against the one PostgreSQL produces, and its typed value's state (a value,
// NULL or an error) against PostgreSQL's.
const expressions = [
  '1 + 2',
  '2147483647 + 1',
  '7 % 3',
  '-5 / 2',
  'abs(-3)',
  "int8 '9223372036854775807' + 1",
  '2::numeric / 3',
  'sqrt(2::numeric)',
  'round(2.5)',
  'power(2::numeric, 10)',
  'factorial(20)',
  '1.5::float8 * 2',
  '0.1::float8 + 0.2',
  "'ab' || 'cd'",
  "length('héllo')",
  "substr('abcdef', 2, 3)",
  "replace('aXbX', 'X', '-')",
  "repeat('ab', 3)",
  "lpad('7', 3, '0')",
  "position('c' in 'abc')",
  "md5('abc')",
  '1 > 2 OR true',
  'NOT (1 = 1)',
  'NULL::int + 1',
  'NULL::text IS NULL',
  'coalesce(NULL, 2, 3)',
  'nullif(1, 1)',
  'greatest(1, 5, 3)',
  "CASE WHEN 1 > 2 THEN 'a' ELSE 'b' END",
  '1 / 0',
  "'abc'::int",
  'true::int',
  "'t'::bool",
  'ARRAY[1,2] || 3',
  'array_length(ARRAY[1,2,3], 1)',
  "(ARRAY['a','b'])[2]",
  `'{"a":1}'::jsonb -> 'a'`,
  "jsonb_build_object('k', 1)",
  "'[1,2]'::json ->> 1",
  "date '2024-01-31' + 1",
  "interval '1 day' * 2",
  "'1 day'::interval + '2 hours'::interval",
  "'\\x0102'::bytea",
  // Subqueries over rows the text writes out. None reaches an error PostgreSQL's planner would
  // raise before running them, since the evaluator follows the rows as written.
  'EXISTS (SELECT 1)',
  'EXISTS (SELECT 1 WHERE false)',
  'EXISTS (SELECT 1 / 0)',
  'EXISTS (VALUES (1), (2))',
  'EXISTS (SELECT 1 FROM (VALUES (1)) v(x) WHERE x = 2)',
  '(SELECT 1)',
  "(SELECT 'a')",
  '(SELECT NULL)',
  '(SELECT 1 WHERE false)',
  '(VALUES (1), (2))',
  "(SELECT x || 'b' FROM (VALUES ('a')) v(x))",
  '(SELECT x FROM (VALUES (1), (2)) v(x) WHERE x > 1)',
  '(SELECT x FROM (VALUES (1), (2)) v(x) WHERE x / (x - 1) > 0)',
  '(SELECT column2 FROM (VALUES (1, 2)) v)',
  "(SELECT v.x FROM (VALUES ('a', 1)) AS v(x, y) WHERE v.y = 1)",
  '(SELECT * FROM (VALUES (5)) v)',
  '(VALUES (1), (2.5))',
  'ARRAY(SELECT x * 2 FROM (VALUES (1), (2), (3)) v(x) WHERE x <> 2)',
  'ARRAY(SELECT 1 WHERE false)',
  "ARRAY(VALUES ('a'), (NULL))",
  '2 IN (SELECT x FROM (VALUES (1), (2)) v(x))',
  '3 IN (VALUES (1), (NULL))',
  '3 NOT IN (VALUES (1), (2))',
  "'b' IN (VALUES ('a'), ('b'))",
  '3 > ALL (VALUES (1), (2))',
  '1 > ALL (VALUES (1), (NULL))',
  '3 > ALL (VALUES (1), (NULL))',
  '1 = ANY (SELECT 1 WHERE false)',
  '1 = ALL (SELECT 1 WHERE false)',
  '1 = ANY (SELECT 1 / 0)',
  '1 < ANY (SELECT x FROM (VALUES (0), (2)) v(x) WHERE 4 / x > 0)',
  // Subqueries over the rows a set-returning call yields, fetched as the executor fetches them.
  'EXISTS (SELECT generate_series(1, 10000000000))',
  '5 IN (SELECT generate_series(1, 8))',
  '9 IN (SELECT x FROM generate_series(1, 8) x)',
  'ARRAY(SELECT x * 2 FROM generate_series(1, 3) AS g(x))',
  'ARRAY(SELECT generate_series(5, 1, -2))',
  '(SELECT generate_series(1, 2))',
  '(SELECT generate_series(1, 0))',
  '(SELECT x FROM generate_series(1, 3) x WHERE x > 2)',
  'ARRAY(SELECT generate_series(2147483646, 2147483647))',
  'ARRAY(SELECT generate_series(9223372036854775806, 9223372036854775807))',
  '(SELECT 1 FROM generate_series(1, 2, 0))',
  'EXISTS (SELECT generate_series(1, 0) WHERE 1 / 0 = 1)',
  'ARRAY(SELECT unnest(ARRAY[[1, 2], [3, NULL]]))',
  'ARRAY(SELECT u FROM unnest(ARRAY[3, 1, 2]) u WHERE u > 1)',
  'EXISTS (SELECT unnest(ARRAY[]::int[]))',
  'EXISTS (SELECT unnest(NULL::int[]))',
  '2 = ALL (SELECT generate_series(2, 2))',
  // Aggregates over such rows, advanced through their catalog rows' transition functions.
  '(SELECT count(*) FROM generate_series(1, 3))',
  '(SELECT count(*) FROM generate_series(1, 0))',
  '(SELECT sum(x) FROM (VALUES (1), (2), (NULL)) v(x))',
  '(SELECT sum(x) FROM generate_series(1, 0) x)',
  '(SELECT sum(x) FROM generate_series(2147483646, 2147483647) x)',
  '(SELECT max(x) FROM unnest(ARRAY[3, NULL, 9, 2]) x)',
  '(SELECT min(x) FROM unnest(ARRAY[NULL, NULL]::int[]) x)',
  '(SELECT avg(x) FROM generate_series(1, 4) x)',
  '(SELECT bool_and(x > 0) FROM generate_series(1, 3) x)',
  '(SELECT bool_or(x > 2) FROM generate_series(1, 2) x)',
  '(SELECT max(x) + min(x) FROM generate_series(4, 9) x WHERE x % 2 = 0)',
  'EXISTS (SELECT count(*) FROM generate_series(1, 0))',
  '(SELECT sum(10 / x) FROM generate_series(-1, 1) x)',
  '(SELECT max(x::float8) FROM generate_series(1, 3) x)',
  // LIMIT and OFFSET over rows in a fixed order, which stop the scan at the count.
  'ARRAY(SELECT generate_series(1, 10000000000) LIMIT 3)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x OFFSET 2)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x LIMIT 2 OFFSET 1)',
  '(SELECT x FROM generate_series(1, 5) x LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 5) x LIMIT 0)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x LIMIT NULL)',
  'ARRAY(SELECT 1 LIMIT -1)',
  'ARRAY(SELECT 1 OFFSET -1)',
  'EXISTS (SELECT 1 / 0 LIMIT 1)',
  'EXISTS (SELECT x FROM generate_series(1, 3) x OFFSET 5)',
  '2 IN (SELECT x FROM generate_series(1, 5) x LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 3) x WHERE 6 / (x - 2) > 0 LIMIT 1)',
  'ARRAY(SELECT 10 / (x - 1) FROM generate_series(1, 3) x OFFSET 1)',
  'ARRAY(VALUES (1), (2), (3) LIMIT 2)',
  // UNION ALL, whose arms are appended in order.
  'ARRAY(SELECT 1 UNION ALL SELECT 2 UNION ALL VALUES (3), (4))',
  'ARRAY(SELECT 1 UNION ALL SELECT 2.5)',
  "ARRAY(SELECT 'a' UNION ALL SELECT 'b')",
  'ARRAY(SELECT x FROM generate_series(1, 3) x WHERE x > 1 UNION ALL SELECT 9)',
  '(SELECT 1 UNION ALL SELECT 2)',
  '(SELECT 1 WHERE false UNION ALL SELECT 2)',
  '5 IN (SELECT 1 UNION ALL SELECT generate_series(4, 6))',
  'EXISTS (SELECT 1 WHERE false UNION ALL SELECT 1 WHERE false)',
  'ARRAY(SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 LIMIT 2 OFFSET 1)',
  'ARRAY(SELECT true UNION ALL VALUES (false), (NULL))',
  '2 = ANY (SELECT 1 / 0 UNION ALL SELECT 2)',
  'EXISTS (SELECT 1 WHERE false UNION ALL SELECT 10 / x FROM generate_series(0, 1) x)',
  // ORDER BY: every row is read, then sorted by each key in turn.
  'ARRAY(SELECT x FROM generate_series(1, 5) x ORDER BY x DESC)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1, 2]) x ORDER BY x)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x NULLS FIRST)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x DESC)',
  'ARRAY(SELECT x FROM unnest(ARRAY[3, NULL, 1]) x ORDER BY x DESC NULLS LAST)',
  'ARRAY(SELECT x FROM generate_series(1, 6) x ORDER BY x % 3, x DESC)',
  'ARRAY(SELECT x * 10 AS y FROM generate_series(1, 3) x ORDER BY y DESC)',
  'ARRAY(SELECT x * 10 AS x FROM generate_series(1, 3) x ORDER BY -x)',
  'ARRAY(SELECT 2 UNION ALL SELECT 1 UNION ALL SELECT 3 ORDER BY 1 DESC)',
  'ARRAY(VALUES (2), (1), (3) ORDER BY column1)',
  'ARRAY(SELECT x % 2 FROM generate_series(1, 4) x ORDER BY 1)',
  'ARRAY(SELECT x FROM unnest(ARRAY[1.0, 0.5, 1.00]) x ORDER BY x)',
  "ARRAY(SELECT x FROM unnest(ARRAY['b', 'a', 'B']) x ORDER BY x COLLATE \"C\")",
  '(SELECT x FROM generate_series(1, 5) x ORDER BY x DESC LIMIT 1)',
  'ARRAY(SELECT x FROM generate_series(1, 9) x ORDER BY x DESC LIMIT 2 OFFSET 3)',
  'ARRAY(SELECT 10 / x FROM generate_series(-1, 1) x ORDER BY 1)',
  '(SELECT 10 / x FROM generate_series(-1, 1) x ORDER BY x DESC LIMIT 1)',
  'EXISTS (SELECT 10 / x FROM generate_series(0, 2) x ORDER BY 1)',
  'EXISTS (SELECT 10 / x FROM generate_series(0, 2) x ORDER BY 1 OFFSET 1)',
  '3 = ANY (SELECT x FROM generate_series(1, 5) x ORDER BY x DESC)',
  'ARRAY(SELECT generate_series(1, x) FROM generate_series(1, 3) x ORDER BY 1 DESC)',
]
// Case mapping follows the database's character classification, which no declared setting
// here names, so these stay unresolved.
const contextual = ["upper('x')", "lower('Ä')"]

const context = {
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  extraFloatDigits: 1,
  byteaOutput: 'hex',
  timeZone: 'UTC',
  rowOrder: 'sorted',
} as const

const expressionOf = (sql: string): unknown =>
  (
    parseSync(`SELECT ${sql}`) as {
      stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
    }
  ).stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val

const probe = `
fn value_probe_text(actual: TextValue, expected: TextValue) -> BoolValue {
    if let TextValue::Value(text) = actual {
        if let TextValue::Value(wanted) = expected {
            return BoolValue::Value(text == wanted);
        }
        return BoolValue::Value(false);
    }
    if let TextValue::Null = actual {
        return BoolValue::Null;
    }
    if let TextValue::Error(error) = actual {
        return BoolValue::Error(error);
    }
    if let TextValue::Unimplemented = actual {
        return bool_unresolved(2);
    }
    bool_unresolved(1)
}
`

const prefixOf = (type: string): string =>
  checkRustValueType(type)
    .slice(0, -'Value'.length)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()

it('evaluates closed expressions to the values and states PostgreSQL computes in every target', async () => {
  const pg = await PGlite.create()
  await pg.exec(
    "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, MDY'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'",
  )
  const all = [...expressions, ...contextual]
  const server: Outcome[] = []
  const texts: (string | null)[] = []
  for (const sql of all) {
    try {
      const row = (await pg.query<{ t: string | null }>(`SELECT (${sql})::text AS t`)).rows[0]!
      texts.push(row.t)
      server.push(row.t === null ? { kind: 'Null' } : { kind: 'True' })
    } catch (error) {
      texts.push(null)
      server.push({
        kind: 'Error',
        value: { state: parseInt((error as { code: string }).code, 36) },
      })
    }
  }
  await pg.close()

  const values: Parameters<typeof prepareCheckRustValueGroup>[0][number][] = []
  const typeOf: string[] = []
  all.forEach((sql, index) => {
    const typed = bindCatalogValue(expressionOf(sql))
    const text = bindCatalogValue(expressionOf(`(${sql})::text`))
    expect([sql, typed.expression.kind], sql).not.toEqual([sql, 'uncertain'])
    expect(text.type, sql).toBe('pg_catalog.text')
    typeOf.push(typed.type!)
    values.push(
      {
        expression: typed.expression as never,
        type: typed.type!,
        ...checkRustValueEntryNames('typed', String(index)),
      },
      {
        expression: text.expression as never,
        type: 'pg_catalog.text',
        ...checkRustValueEntryNames('text', String(index)),
      },
    )
  })
  const prepared = prepareCheckRustValueGroup(values, context)
  expect(prepared.values.filter((value) => value.kind === 'unsupported')).toEqual([])

  const entry = (constraint: string) =>
    checkRustEntryName({ schema: 'public', kind: 'table', owner: 'values', constraint })
  const checks: string[] = []
  const names: string[] = []
  const fixtures: { name: string; row: Record<string, never>; expected: Outcome }[] = []
  all.forEach((sql, index) => {
    const textName = entry(`text_${index}`)
    const stateName = entry(`state_${index}`)
    const literal = JSON.stringify(texts[index] ?? '')
    checks.push(
      `pub fn ${textName}() -> CheckOutcome {\n    let actual = ${checkRustValueEntryName('text', String(index))}();\n    let expected = make_text_value(${literal});\n    let result = value_probe_text(actual, expected);\n    check_from_bool(result)\n}`,
      `pub fn ${stateName}() -> CheckOutcome {\n    let value = ${checkRustValueEntryName('typed', String(index))}();\n    let result = ${prefixOf(typeOf[index]!)}_is_null(value);\n    check_from_bool(result)\n}`,
    )
    names.push(`text_${index}`, `state_${index}`)
    const expected = server[index]!
    const unresolved = contextual.includes(sql)
    fixtures.push(
      {
        name: `text_${index}`,
        row: {},
        expected: unresolved ? { kind: 'Unknown' } : expected,
      },
      {
        name: `state_${index}`,
        row: {},
        expected: unresolved
          ? { kind: 'Unknown' }
          : expected.kind === 'True'
            ? { kind: 'False' }
            : expected.kind === 'Null'
              ? { kind: 'True' }
              : expected,
      },
    )
  })
  const source = prepared.source!
  const evaluators = source.modules.find((module) => module.name === 'checks')!
  // The probe helper is test scaffolding beside the generated entries, outside their dialect.
  const entries = checks.join('\n') + '\n'
  evaluators.files.push({ path: 'test/values.rs', source: probe + entries })
  const group: ReturnType<typeof prepareCheckRustGroup> = {
    source,
    evaluatorSource: evaluators.files[0]!.source + entries,
    requiresRegex: source.modules.some((module) => module.name === 'regex_engine'),
    checks: names.map((name) => ({ kind: 'supported', entryName: entry(name), inputs: [] })),
  }
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-values-'))
  try {
    await runCheckParity(directory, 'valuesparity', group, names, fixtures)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 900_000)
