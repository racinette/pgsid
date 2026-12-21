import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { goRuntimeModule } from '../../src/codegen/go/runtime-source.js'
import { goRuntimeDirectory, writeGoModule } from '../support/go-module.js'
import { renderGoEvaluators, shippedGoEvaluator } from '../../src/codegen/go/evaluator.js'
import {
  Block,
  bool,
  entryFunction,
  int,
  invoke,
} from '../../src/codegen/shared/check-rust-block.js'
import { assembleWrittenCheckRust } from '../../src/codegen/shared/check-rust-source.js'
import {
  checkValueOptions,
  translateGoEvaluatorChecks,
} from '../../src/codegen/shared/check-rust-transpile.js'

const run = promisify(execFile)
const goModule = 'example.com/copies'

// Writes the files into a module of their own and builds and vets it, as a project's `go build`
// would; nothing is fetched.
async function buildGo(files: (root: string) => { path: string; content: string }[]) {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-go-copies-'))
  try {
    await writeGoModule(root, goModule)
    const written = files(root)
    for (const file of written) {
      await mkdir(dirname(file.path), { recursive: true })
      await writeFile(file.path, file.content)
    }
    const env = { ...process.env, GOFLAGS: '-mod=mod', GOPROXY: 'off' }
    for (const command of ['build', 'vet'])
      await run('go', [command, './...'], { cwd: root, env }).catch(
        (error: { stdout: string; stderr: string }) => {
          throw new Error(error.stdout + error.stderr, { cause: error })
        },
      )
    return written
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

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

it("calls the copy helper a project's check reaches in the runtime module's evaluator", async () => {
  const written = await buildGo((root) =>
    renderGoEvaluators([
      {
        kind: 'evaluator',
        checks: {
          path: join(root, 'evaluator', 'checks.go'),
          parts: {
            evaluatorItems: [check],
            sharedDeclarations: [],
            callables: [],
            requiresRegex: false,
          },
        },
        sources: [],
      },
    ]),
  )
  const content = (path: string) => written.find((file) => file.path.endsWith(path))?.content
  expect(content('/evaluator/checks.go')).toContain('checkruntime.CopyArraySortPayload(plan)')
  expect(await readFile(join(goRuntimeDirectory, 'checkruntime/runtime.go'), 'utf8')).toContain(
    'func CopyArraySortPayload(',
  )
}, 300_000)

// A check function borrowing an immutable record, which has no copy helper, shares it as it shares
// one it owns.
it('builds a check borrowing an immutable record', async () => {
  const source = assembleWrittenCheckRust({
    source: `pub fn evaluate_check()->CheckOutcome {check_unknown()}
pub fn borrowed_box_probe(value:&BoxPayload)->BoolValue {BoolValue::Unknown}`,
    callsTimezone: false,
    callables: [],
  })
  const evaluator = shippedGoEvaluator()
  const translated = translateGoEvaluatorChecks(source, evaluator, goRuntimeModule, 'evaluator')
  expect(translated.checks).not.toContain('CopyBoxPayload')
  await buildGo((root) => [
    { path: join(root, 'evaluator', 'checks.go'), content: translated.checks },
  ])
}, 300_000)

// The evaluator a project's checks are pruned from holds the copy helper of every record a check
// may name that is copied rather than shared: every public and crate one, which any check may reach.
it('holds the copy helper of every record a check may name', () => {
  const evaluator = shippedGoEvaluator()
  const items = evaluator.items as Parameters<typeof checkValueOptions>[0]
  const shared = new Set(checkValueOptions(items).immutableValueTypes)
  const declared = new Set(evaluator.evaluator.flatMap((declaration) => declaration.names))
  const records = items.filter(
    (item) =>
      (item.kind === 'struct' || item.kind === 'enum') &&
      (item.visibility === 'public' || item.visibility === 'crate') &&
      item.derives?.includes('Clone'),
  )
  expect(records.length).toBeGreaterThan(100)
  const helpers = records.flatMap((item) => (shared.has(item.name) ? [] : [`Copy${item.name}`]))
  expect(helpers).toContain('CopyArraySortPayload')
  expect(helpers.filter((name) => !declared.has(name))).toEqual([])
})
