import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  evaluatorItems,
  literalNames,
  markingFaults,
  type EvaluatorItem,
} from '../support/generator-names.js'
import { writeRustCrate } from '../support/rust-crate.js'

const run = promisify(execFile)
const repository = fileURLToPath(new URL('../../', import.meta.url))

// The evaluator crate's own Rust tests build and pass, the integration tests beside its sources
// included, which no generated target compiles. cargo fails on a test that does not build or pass.
it('builds and passes the evaluator crate tests', async () => {
  await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    ['test', '--quiet', '--locked', '--manifest-path', 'crates/check-evaluator/Cargo.toml'],
    { cwd: repository, maxBuffer: 64 * 1024 * 1024 },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    throw new Error(`cargo test failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
  })
}, 1_800_000)

// The crate, and the regex engine it builds on, compile without a warning: every allowance is
// stated where the crate mounts its modules.
it('builds the evaluator crate without a warning', async () => {
  const { stdout } = await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    [
      'check',
      '--locked',
      '--message-format',
      'json',
      '--manifest-path',
      'crates/check-evaluator/Cargo.toml',
    ],
    { cwd: repository, maxBuffer: 256 * 1024 * 1024 },
  )
  const warnings = stdout
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as { reason: string; message?: { level: string; rendered: string } },
    )
    .flatMap((record) =>
      record.reason === 'compiler-message' && record.message!.level === 'warning'
        ? [record.message!.rendered]
        : [],
    )
  expect(warnings).toEqual([])
}, 1_800_000)

// lib.rs names, in one list per module, the items only the suites' probes call; each name keeps an
// item the crate never calls in use. Each list holds exactly such items: every one is unused
// without the lists, as the compiler reports when the crate is built without them, and every one
// is named by the suites and not by the generator.
it('keeps in use only what probes call', async () => {
  const probed = keepList(
    readFileSync(join(repository, 'crates/check-evaluator/src/lib.rs'), 'utf8'),
  )
  const generator = literalNames(join(repository, 'src'))
  const probes = literalNames(join(repository, 'tests'))
  const { stdout } = await run(
    process.env['PGSID_CARGO_BINARY'] ?? 'cargo',
    [
      'check',
      '--locked',
      '--features',
      'without-keep-lists',
      '--message-format',
      'json',
      '--manifest-path',
      'crates/check-evaluator/Cargo.toml',
    ],
    { cwd: repository, maxBuffer: 256 * 1024 * 1024 },
  )
  const unused = new Set(
    stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CargoRecord)
      .flatMap((record) =>
        record.reason === 'compiler-message' && record.message!.code?.code === 'dead_code'
          ? record.message!.spans.filter((span) => span.is_primary)
          : [],
      )
      .map((span) =>
        readFileSync(join(repository, 'crates/check-evaluator', span.file_name))
          .subarray(span.byte_start, span.byte_end)
          .toString('utf8'),
      ),
  )

  expect({
    reachedByTheCrate: probed.filter((name) => !unused.has(name)),
    probedNotNamedByAProbe: probed.filter((name) => !probes.names(name)),
    probedButNamedByTheGenerator: probed.filter((name) => generator.names(name)),
  }).toEqual({
    reachedByTheCrate: [],
    probedNotNamedByAProbe: [],
    probedButNamedByTheGenerator: [],
  })
}, 1_800_000)

// The names a template that substitutes any word matches among the items whose marking is in
// question, and no literal holds. Each was read against the words the generator substitutes at
// the template: none is a name it builds. The templates are those of an unresolved value
// (`<value prefix>_unresolved`), of an output context (`<value prefix>_output_context`), of two
// local variables of a generated expression (`<variable>_empty`, `<variable>_cell`), and of the
// numbered variable of a TypeScript query that holds a document's refusal (`invalid<number>`).
const reviewedTemplateNames = {
  built: [],
  coincidental: [
    'array_comparison_unresolved',
    'bit_payload_empty',
    'composite_prepare_scalar_cell',
    'invalid_byte_sequence',
    'quote_ident_output_context',
  ],
}
const noFault = {
  markedButNotNamedByGeneratedCode: [],
  namedByGeneratedCodeButCrateVisible: [],
  matchedByATemplateAloneAndNotReviewed: [],
  reviewedButNotMatchedByATemplateAlone: [],
}

// An item generated checks call is reachable from another crate, since generated code lives in
// one: it is `pub`, or marked `#[doc(hidden)] pub` where it is no callable, and the compiler
// reports no such item as unused. So the marked items are exactly the crate-visible ones generated
// code names: one marked that no generator emits is dead, and one it names left `pub(crate)` is
// out of a generated check's reach. A crate that depends on the runtime crate then names through
// it every item generated code names, marked or `pub`, which fails where a function's parameters
// or result hold a type that crate cannot hold.
it('marks for generated code exactly the items generated code names', async () => {
  const items = evaluatorItems(join(repository, 'crates/check-evaluator/src'))
  const { emitted: generated, faults } = markingFaults(
    items,
    literalNames(join(repository, 'src'), { built: true }),
    reviewedTemplateNames,
  )
  expect(faults).toEqual(noFault)
  expect(generated.some((item) => item.visibility === 'hidden')).toBe(true)

  const directory = await mkdtemp(join(sharedTempDirectory, 'pgsid-evaluator-reach-'))
  try {
    await writeRustCrate(directory, 'pgsid-evaluator-reach')
    const module = (file: string): string =>
      file.includes(`${sep}operations${sep}pg_catalog${sep}`) ? 'pg_catalog' : 'checkruntime'
    await writeFile(
      join(directory, 'src/lib.rs'),
      `pub fn reach() {\n${generated
        .map(({ name, kind, file }) => {
          const path = `::pgsid::evaluator::${module(file)}::${name}`
          return kind === 'fn' ? `    let _ = ${path};\n` : `    let _: Option<${path}> = None;\n`
        })
        .join('')}}\n`,
    )
    await run(process.env['PGSID_CARGO_BINARY'] ?? 'cargo', ['check', '--offline', '--quiet'], {
      cwd: directory,
      env: { ...process.env, CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target') },
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`cargo check failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 1_800_000)

// The guard itself, on items planted among a few of the crate's: it reports a marked item no
// generator names, a marked item only a word's template matches, an unmarked item a generator
// names, and a review that names what no template matches.
it('reports a marking that is wrong either way', () => {
  const item = (name: string, visibility: EvaluatorItem['visibility']): EvaluatorItem => ({
    name,
    kind: 'fn',
    visibility,
    file: 'planted.rs',
    signature: [],
  })
  const literals = new Set(['named_by_a_literal', 'named_and_left_out', 'named_and_public'])
  const generator = {
    certain: (name: string) => literals.has(name),
    names: (name: string) => literals.has(name) || /^\w+_by_a_template$/u.test(name),
  }
  const sound = [
    item('named_by_a_literal', 'hidden'),
    item('named_and_public', 'public'),
    item('built_by_a_template', 'hidden'),
    item('matched_by_a_template', 'crate'),
    item('named_by_nothing', 'crate'),
    item('private_and_unnamed', 'private'),
  ]
  const reviewed = { built: ['built_by_a_template'], coincidental: ['matched_by_a_template'] }
  expect(markingFaults(sound, generator, reviewed).faults).toEqual(noFault)
  expect(
    markingFaults(sound, generator, reviewed)
      .emitted.map((found) => found.name)
      .sort(),
  ).toEqual(['built_by_a_template', 'named_and_public', 'named_by_a_literal'])

  expect(
    markingFaults([...sound, item('marked_for_no_one', 'hidden')], generator, reviewed).faults,
  ).toEqual({ ...noFault, markedButNotNamedByGeneratedCode: ['marked_for_no_one'] })
  expect(
    markingFaults([...sound, item('named_and_left_out', 'crate')], generator, reviewed).faults,
  ).toEqual({ ...noFault, namedByGeneratedCodeButCrateVisible: ['named_and_left_out'] })
  // A marked item a word's template matches is not taken on the match: it is reported until it
  // is read, and reported as marked for no one where the reading says the match is coincidental.
  expect(
    markingFaults([...sound, item('loose_by_a_template', 'hidden')], generator, reviewed).faults,
  ).toEqual({
    ...noFault,
    markedButNotNamedByGeneratedCode: ['loose_by_a_template'],
    matchedByATemplateAloneAndNotReviewed: ['loose_by_a_template'],
  })
  expect(
    markingFaults([...sound, item('loose_by_a_template', 'hidden')], generator, {
      ...reviewed,
      coincidental: [...reviewed.coincidental, 'loose_by_a_template'],
    }).faults,
  ).toEqual({ ...noFault, markedButNotNamedByGeneratedCode: ['loose_by_a_template'] })
  // The reading that says a template builds a name puts the item among those to mark.
  expect(
    markingFaults(
      sound.map((found) =>
        found.name === 'built_by_a_template' ? item(found.name, 'crate') : found,
      ),
      generator,
      reviewed,
    ).faults,
  ).toEqual({ ...noFault, namedByGeneratedCodeButCrateVisible: ['built_by_a_template'] })
  expect(
    markingFaults(sound, generator, { ...reviewed, built: [...reviewed.built, 'gone_since'] })
      .faults,
  ).toEqual({ ...noFault, reviewedButNotMatchedByATemplateAlone: ['gone_since'] })
})

interface CargoRecord {
  reason: string
  message?: {
    code: { code: string } | null
    spans: { file_name: string; byte_start: number; byte_end: number; is_primary: boolean }[]
  }
}

// The names in each module's list, which holds only `let _ = item;` and
// `let _: Option<Type> = None;`.
const keepList = (source: string): string[] =>
  source
    .split('fn probed_steps() {')
    .slice(1)
    .flatMap((rest) =>
      rest
        .slice(0, rest.indexOf('\n    }'))
        .split(';')
        .map((statement) => statement.trim())
        .filter(Boolean)
        .map((statement) => {
          const item =
            /^let _ = (\w+)$/u.exec(statement) ?? /^let _: Option<(\w+)> = None$/u.exec(statement)
          if (!item) throw new Error(`probed_steps holds a statement it should not: ${statement}`)
          return item[1]!
        }),
    )
