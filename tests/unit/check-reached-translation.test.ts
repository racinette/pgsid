import { expect, it } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { parseSync } from 'libpg-query'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import { checkRustValueEntryNames } from '../../src/codegen/shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../../src/codegen/shared/check-rust-source.js'
import { shippedGoEvaluator } from '../../src/codegen/go/evaluator.js'
import {
  type CheckRustParses,
  translateCheckRustTypescriptChecks,
  translateGoEvaluatorChecks,
} from '../../src/codegen/shared/check-rust-transpile.js'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'

// An evaluator module translated against the runtime's declarations reads only the ones it
// reaches; the rest change nothing about its output, and translating it again reads nothing a
// previous translation left behind.
const expressions = [
  '1 + 2',
  "'a' || 'b' || 'c'",
  "CASE WHEN 1 > 2 THEN NULL ELSE 'val' END",
  "ARRAY[1, NULL, 3] = '{1,3}'",
  `('{"a":1}'::jsonb)['a']`,
  "'2020-01-01'::date < '2020-06-01'::date",
  "regexp_replace('abc', 'b', 'x')",
  '2::numeric / 3',
]

const evaluators = () =>
  prepareCheckRustValueGroup(
    expressions.map((sql, index) => {
      const node = (
        parseSync(`SELECT ${sql}`) as {
          stmts: { stmt: { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } } }[]
        }
      ).stmts[0]!.stmt.SelectStmt.targetList[0]!.ResTarget.val
      const bound = bindCatalogValue(node)
      expect(bound.expression.kind, sql).not.toBe('uncertain')
      return {
        expression: bound.expression as never,
        type: bound.type!,
        ...checkRustValueEntryNames('reached', String(index)),
      }
    }),
  ).source!

it('translates an evaluator module identically against reached and all declarations', () => {
  const runtime = JSON.parse(
    gunzipSync(checkRustAsset('check-evaluation/runtime.json.gz')).toString('utf8'),
  ) as Parameters<typeof translateCheckRustTypescriptChecks>[1]
  const source = evaluators()
  const all = translateCheckRustTypescriptChecks(source, runtime, undefined, false)
  const reached = translateCheckRustTypescriptChecks(source, runtime)
  expect(reached).toBe(all)
  expect(translateCheckRustTypescriptChecks(source, runtime)).toBe(reached)
}, 120_000)

it('translates a Go checks package identically against reached and all declarations', () => {
  const evaluator = shippedGoEvaluator()
  const translate = (reachedOnly: boolean) =>
    translateGoEvaluatorChecks(evaluators(), evaluator, 'example.com/e', 'checkrust', reachedOnly)
  const reached = translate(true)
  expect(reached.references.length).toBeGreaterThan(0)
  expect(reached).toEqual(translate(false))
}, 120_000)

// Translations given the same parses parse a checks module once, whichever target translates it,
// and translate it as they do parsing it themselves.
it('parses a checks module once for the translations sharing its parses', () => {
  const runtime = JSON.parse(
    gunzipSync(checkRustAsset('check-evaluation/runtime.json.gz')).toString('utf8'),
  ) as Parameters<typeof translateCheckRustTypescriptChecks>[1]
  const evaluator = shippedGoEvaluator()
  const source = evaluators()
  const parses: CheckRustParses = new Map()
  const typescript = translateCheckRustTypescriptChecks(source, runtime, undefined, true, parses)
  expect(parses.size).toBe(1)
  const parsed = [...parses.values()]
  const go = translateGoEvaluatorChecks(
    source,
    evaluator,
    'example.com/e',
    'checkrust',
    true,
    parses,
  )
  expect([...parses.values()]).toEqual(parsed)
  expect(typescript).toBe(translateCheckRustTypescriptChecks(source, runtime))
  expect(go).toEqual(translateGoEvaluatorChecks(source, evaluator, 'example.com/e', 'checkrust'))
}, 120_000)
