import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'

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

// lib.rs names, in one list per module, the items only generated checks call, and in another those
// only the suites' probes call; each name keeps an item the crate never calls in use. Each list
// holds exactly such items: every one is unused without the lists, as the compiler reports when
// the crate is built without them, and every one is named where the list says, a generated check
// item by the generator's sources and a probed step by the suites' and not the generator's. The
// other way, an item the generator names that no list keeps and the crate does not call is unused,
// which the build without a warning reports.
it('keeps in use only what generated checks or probes call, each in its list', async () => {
  const lists = keepLists(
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
    reachedByTheCrate: [...lists.generated, ...lists.probed].filter((name) => !unused.has(name)),
    generatedNotNamedByTheGenerator: lists.generated.filter((name) => !generator.names(name)),
    probedNotNamedByAProbe: lists.probed.filter((name) => !probes.names(name)),
    probedButNamedByTheGenerator: lists.probed.filter((name) => generator.names(name)),
  }).toEqual({
    reachedByTheCrate: [],
    generatedNotNamedByTheGenerator: [],
    probedNotNamedByAProbe: [],
    probedButNamedByTheGenerator: [],
  })
}, 1_800_000)

interface CargoRecord {
  reason: string
  message?: {
    code: { code: string } | null
    spans: { file_name: string; byte_start: number; byte_end: number; is_primary: boolean }[]
  }
}

// The names in each module's two lists, which hold only `let _ = item;` and
// `let _: Option<Type> = None;`.
const keepLists = (source: string): { generated: string[]; probed: string[] } => {
  const names = (list: string): string[] =>
    source
      .split(`fn ${list}() {`)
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
            if (!item) throw new Error(`${list} holds a statement it should not: ${statement}`)
            return item[1]!
          }),
      )
  return { generated: names('generated_check_entry_points'), probed: names('probed_steps') }
}

// The Rust names the string literals of a tree's TypeScript files hold: a literal's identifiers,
// and the names a template matches that substitutes a number into a word, as an item named by its
// width is.
const literalNames = (directory: string): { names: (name: string) => boolean } => {
  const words = new Set<string>()
  const templates: RegExp[] = []
  const identifiers = (text: string): void => {
    for (const word of text.split(/[^A-Za-z0-9_]+/u)) if (word) words.add(word)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) identifiers(node.text)
    else if (ts.isTemplateExpression(node)) {
      identifiers(node.head.text)
      node.templateSpans.forEach((span, index) => {
        identifiers(span.literal.text)
        const before = (index === 0 ? node.head : node.templateSpans[index - 1]!.literal).text
        const prefix = /\w+$/u.exec(before)?.[0]
        const suffix = /^\w*/u.exec(span.literal.text)![0]
        if (prefix) templates.push(new RegExp(`^${prefix}\\d+${suffix}$`, 'u'))
      })
    }
    ts.forEachChild(node, visit)
  }
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'assets') walk(child)
      } else if (entry.name.endsWith('.ts'))
        visit(ts.createSourceFile(child, readFileSync(child, 'utf8'), ts.ScriptTarget.Latest))
    }
  }
  walk(directory)
  return { names: (name) => words.has(name) || templates.some((template) => template.test(name)) }
}
