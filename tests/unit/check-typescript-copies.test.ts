import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkEvaluatorRuntime } from '../../src/codegen/shared/check-evaluator-assets.js'
import {
  Block,
  bool,
  entryFunction,
  int,
  invoke,
} from '../../src/codegen/shared/check-rust-block.js'
import { checkValueOptions } from '../../src/codegen/shared/check-rust-transpile.js'
import {
  renderTypescriptEvaluations,
  typescriptEvaluator,
} from '../../src/codegen/typescript/evaluator.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeDirectory } from '../support/typescript-runtime.js'

// A check that reads a sort plan twice copies it, a plan no function of the runtime copies
// itself. A generated check copies every value it reads again after handing it over, so the copy
// helper of any record the runtime exports may be the one a project's checks reach.
const body = new Block((prefix) => prefix)
const ascending = body.bind('ascending', invoke('make_bool_value', bool(false)))
const plan = body.bind(
  'plan',
  invoke('prepare_array_sort', 'input_value', ascending, ascending, bool(true)),
)
const zero = body.bind('zero', invoke('make_int4_value', int(0)))
const stepped = body.bind('stepped', invoke('array_sort_step', plan, zero))
const sorted = body.bind('sorted', invoke('finish_array_sort', stepped))
const unsorted = body.bind('unsorted', invoke('finish_array_sort', plan))
const first = body.bind('first', invoke('array_is_null', sorted))
const second = body.bind('second', invoke('array_is_null', unsorted))
const both = body.bind('both', invoke('array_bitmap_union', first, second))
const check = entryFunction(
  'evaluate_check_copies',
  [{ name: 'input_value', type: 'ArrayValue' }],
  'CheckOutcome',
  body.statements(),
  invoke('check_from_bool', both),
)

it("keeps the copy helper a project's check reaches in the runtime package", async () => {
  const evaluations = renderTypescriptEvaluations(
    [{ evaluatorItems: [check], sharedDeclarations: [], callables: [], requiresRegex: false }],
    [
      {
        source: `import * as _checkRust from './evaluations.js'
export const check = (value: _checkRust.ArrayValue) => _checkRust.evaluateCheckCopies(value)
`,
        specifier: './evaluations.js',
      },
    ],
  )
  expect(evaluations).toContain('checkruntime_values.copyArraySortPayload(plan)')
  expect(
    readFileSync(join(typescriptRuntimeDirectory, 'src/evaluator/checkruntime/values.ts'), 'utf8'),
  ).toContain('export function copyArraySortPayload(')
  const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-copies-'))
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    const path = join(root, 'evaluations.ts')
    await writeFile(path, evaluations)
    expect(strictestDiagnostics([path])).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)

// The runtime a project's checks call holds the copy and comparison helpers of every
// record a check may name, which any of them may reach: every public and crate record that is
// copied rather than shared, and every one that is compared.
it('holds the copy and comparison helpers of every record a check may name', () => {
  const items = checkEvaluatorRuntime().items as Parameters<typeof checkValueOptions>[0]
  const shared = new Set(checkValueOptions(items).immutableValueTypes)
  const declared = new Set(
    typescriptEvaluator().flatMap((file) =>
      file.statements.flatMap((statement) =>
        statement.kind === 'declaration' ? [statement.name] : [],
      ),
    ),
  )
  const records = items.filter(
    (item) =>
      (item.kind === 'struct' || item.kind === 'enum') &&
      (item.visibility === 'public' || item.visibility === 'crate') &&
      item.derives?.includes('Clone'),
  )
  expect(records.length).toBeGreaterThan(100)
  const helpers = records.flatMap((item) => [
    ...(shared.has(item.name) ? [] : [`copy${item.name}`]),
    ...(item.derives?.includes('PartialEq') ? [`equal${item.name}`] : []),
  ])
  expect(helpers).toContain('copyArraySortPayload')
  expect(helpers.filter((name) => !declared.has(name))).toEqual([])
})
