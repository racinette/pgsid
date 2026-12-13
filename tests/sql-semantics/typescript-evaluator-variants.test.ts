import { setImmediate } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { expect, it } from 'vitest'
import { withGeneratedHeader } from '../../src/codegen/generated-header.js'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import { Block, entryFunction, invoke } from '../../src/codegen/shared/check-rust-block.js'
import {
  assembleCheckRust,
  checkRustCallableNames,
  type CheckRustParts,
  type CheckRustSource,
} from '../../src/codegen/shared/check-rust-source.js'
import {
  checkTypescriptArtifacts,
  transpileCheckRustTypescriptFiles,
} from '../../src/codegen/shared/check-rust-transpile.js'
import {
  renderTypescriptEvaluator,
  typescriptEvaluator,
} from '../../src/codegen/typescript/evaluator.js'
import { describeCheckTypescript } from '../../tools/check-transpiler/typescript/prune.js'

const maintained = JSON.parse(
  checkRustAsset('check-rust-sources.json').toString('utf8'),
) as CheckRustSource
// A callable of the sources whose path matches; a check calling it needs those sources.
const callableOf = (path: RegExp): string => {
  const [callable] = checkRustCallableNames({
    ...maintained,
    modules: maintained.modules
      .filter((module) => module.name === 'pg_catalog')
      .map((module) => ({ ...module, files: module.files.filter((file) => path.test(file.path)) })),
  })
  if (!callable) throw new Error(`No callable in ${path}`)
  return callable
}
const regex = callableOf(/\/regex(?:_|\.rs$)/u)
const unicode = callableOf(/\/text_unicode\.rs$/u)
const timezone = callableOf(/\/timezone(?:_|\.rs$)/u)
const jsonpath = callableOf(/\/jsonpath_execute\.rs$/u)

const body = new Block((prefix) => prefix)
const set = body.bind('set', invoke('int4_is_null', 'input_value'))
const parts = (callables: string[]): CheckRustParts => ({
  evaluatorItems: [
    entryFunction(
      'evaluate_check_set',
      [{ name: 'input_value', type: 'Int4Value' }],
      'CheckOutcome',
      body.statements(),
      invoke('check_from_bool', set),
    ),
  ],
  sharedDeclarations: [],
  callables,
  requiresRegex: false,
})
const consumers = [
  {
    source: `import * as _checkRust from './checks-rust/checks.js'
import * as _operations from './checks-rust/pg_catalog/operations.js'
export const check = (value: _checkRust.Int4Value) => _checkRust.evaluateCheckSet(value)
export const read = (value: string) => _operations.scalarNumericFromText(_checkRust.makeTextValue(value))
`,
    prefix: './checks-rust/',
  },
]

it('writes the evaluator that translating and pruning the selected sources does', async () => {
  const whole = new Map(
    typescriptEvaluator().flatMap((file) =>
      file.statements.flatMap((statement, position) =>
        statement.kind === 'declaration'
          ? [[`${file.path} ${statement.name}`, { statement, position }] as const]
          : [],
      ),
    ),
  )
  const sizes = new Set<number>()
  const headers = new Set<string>()
  for (const callables of [
    [],
    [regex, unicode],
    [timezone],
    [jsonpath],
    [regex, unicode, timezone, jsonpath],
  ]) {
    // A translation takes seconds without a pause, in which the runner would count the test lost.
    await setImmediate()
    const selected = parts(callables)
    const files = transpileCheckRustTypescriptFiles(
      assembleCheckRust({ ...selected, items: selected.evaluatorItems }),
    )
    const described = describeCheckTypescript(checkTypescriptArtifacts(files)).filter(
      (file) => file.path !== 'checks.ts',
    )
    const declarations = described.flatMap((file) =>
      file.statements.flatMap((statement) =>
        statement.kind === 'declaration'
          ? [{ path: file.path, statement, whole: whole.get(`${file.path} ${statement.name}`) }]
          : [],
      ),
    )
    sizes.add(declarations.length)
    // Each is the same declaration reaching the same names, in the same order: what any consumer
    // reaches is then the same in both.
    expect(
      declarations.filter(
        (item, index) =>
          !isDeepStrictEqual({ ...item.statement }, { ...item.whole?.statement }) ||
          (declarations[index - 1]?.path === item.path &&
            declarations[index - 1]!.whole!.position >= item.whole!.position),
      ),
    ).toEqual([])
    const pruned = checkTypescriptArtifacts(files, consumers)
    // What pgsid writes opens with its header.
    expect(renderTypescriptEvaluator([selected], consumers)).toEqual(
      pruned.map((file) => ({ ...file, content: withGeneratedHeader('typescript', file.content) })),
    )
    expect(pruned.map((file) => file.path)).toContain('checks.ts')
    headers.add(described.find((file) => file.path === 'checkruntime/runtime.ts')!.header)
  }
  expect(sizes.size).toBe(5)
  // A file names the notices of the sources that were selected.
  expect(headers.size).toBe(2)
}, 600_000)
