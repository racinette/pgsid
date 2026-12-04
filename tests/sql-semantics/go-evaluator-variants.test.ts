import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import {
  assembleCheckRust,
  assembleWrittenCheckRust,
  type CheckRustSource,
} from '../../src/codegen/shared/check-rust-source.js'
import {
  goEvaluator,
  translateGoEvaluatorChecks,
} from '../../src/codegen/shared/check-rust-transpile.js'

const maintained = JSON.parse(
  checkRustAsset('check-rust-sources.json').toString('utf8'),
) as CheckRustSource
// A callable of the sources whose path matches; a check calling it needs those sources.
const callableOf = (path: RegExp): string => {
  for (const file of maintained.modules.flatMap((module) => module.files)) {
    const callable = path.test(file.path) && /\bfn (sql__[a-z0-9_]+)\s*\(/u.exec(file.source)?.[1]
    if (callable) return callable
  }
  throw new Error(`No callable in ${path}`)
}
const regex = callableOf(/\/regex(?:_|\.rs$)/u)
const unicode = callableOf(/\/text_unicode\.rs$/u)
const timezone = callableOf(/\/timezone(?:_|\.rs$)/u)
const jsonpath = callableOf(/\/jsonpath_execute\.rs$/u)

it('prunes the same evaluator whichever sources its translation included', async () => {
  const translate = (callables: string[]) =>
    goEvaluator(assembleCheckRust({ items: [], callables }))
  const whole = translate([regex, unicode, timezone, jsonpath])
  const positions = new Map(whole.evaluator.map((item, index) => [item.names.join(), index]))
  const sizes = new Set([whole.evaluator.length])
  for (const callables of [[], [regex, unicode], [timezone], [jsonpath]]) {
    // A translation takes seconds without a pause, in which the runner would count the test lost.
    await setImmediate()
    const part = translate(callables)
    sizes.add(part.evaluator.length)
    const declared = new Set(part.evaluator.flatMap((item) => item.names))
    const described = (from: typeof whole, item: (typeof whole.evaluator)[number]) =>
      JSON.stringify([item, item.file && from.notices[item.file]])
    // Each is the same declaration with the same notice, whose names the part declares too, in the
    // same order: what any root reaches is then the same in both.
    const order = part.evaluator.map((item) => positions.get(item.names.join())!)
    expect(
      part.evaluator.filter(
        (item, index) =>
          described(part, item) !== described(whole, whole.evaluator[order[index]!]!) ||
          !item.references.every((name) => declared.has(name)),
      ),
    ).toEqual([])
    expect(order).toEqual([...order].sort((left, right) => left - right))
  }
  expect(sizes.size).toBe(5)
  // Checks translate to the same file and the same names against either.
  const checks = assembleWrittenCheckRust({
    source:
      'pub fn evaluate_check_set(input_value: Int4Value) -> CheckOutcome { check_from_bool(int4_is_null(input_value)) }',
    callsTimezone: false,
    callables: [],
  })
  const translated = [whole, translate([])].map((evaluator) =>
    translateGoEvaluatorChecks(checks, evaluator, 'example.com/evaluator', 'checkrust'),
  )
  expect(translated[0]!.references).toContain('Int4IsNull')
  expect(translated[0]).toEqual(translated[1])
}, 300_000)
