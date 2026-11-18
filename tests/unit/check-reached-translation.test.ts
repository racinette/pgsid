import { expect, it } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { parseSync } from 'libpg-query'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import { checkRustValueEntryName } from '../../src/codegen/shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../../src/codegen/shared/check-rust-source.js'
import { translateCheckRustTypescriptChecks } from '../../src/codegen/shared/check-rust-transpile.js'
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

it('translates an evaluator module identically against reached and all declarations', () => {
  const runtime = JSON.parse(
    gunzipSync(checkRustAsset('check-evaluation/runtime.json.gz')).toString('utf8'),
  ) as Parameters<typeof translateCheckRustTypescriptChecks>[1]
  const group = prepareCheckRustValueGroup(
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
        entryName: checkRustValueEntryName('reached', String(index)),
      }
    }),
  )
  const source = group.source!
  const all = translateCheckRustTypescriptChecks(source, runtime, undefined, false)
  const reached = translateCheckRustTypescriptChecks(source, runtime)
  expect(reached).toBe(all)
  expect(translateCheckRustTypescriptChecks(source, runtime)).toBe(reached)
}, 120_000)
