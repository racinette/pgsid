import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { printGoFile } from '../src/codegen/go/ast.js'
import { pruneGoEvaluator, shippedGoEvaluator } from '../src/codegen/go/evaluator.js'
import { goArrayUnionDeclarations } from '../src/codegen/go/nulls.js'
import { goRuntimeModule } from '../src/codegen/go/runtime-source.js'
import {
  typescriptRuntimeEntry,
  typescriptRuntimeIdentity,
} from '../src/codegen/typescript/binding.js'
import { renderTypescriptEvaluator } from '../src/codegen/typescript/evaluator.js'
import { typescriptNumericArtifacts } from '../src/codegen/typescript/numeric-module.js'
import { renderTypescriptQueryHelpers } from '../src/codegen/typescript/query.js'
import {
  renderTypescriptRuntimeHelpers,
  typescriptRuntimeHelperNames,
} from '../src/codegen/typescript/runtime-helpers.js'

// The runtime packages' generated sources, written from the evaluator assets and the generator's
// own fixed sources: the Go module's evaluator packages, and every source of the TypeScript
// package. The Rust crate has none, since it depends on the evaluator's crates themselves.
const repository = fileURLToPath(new URL('../', import.meta.url))

// The one version number, which the generator's manifest holds and every package's repeats.
export const packageVersion = (): string =>
  (JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')) as { version: string })
    .version

type Files = Record<string, string>

// The whole evaluator, as a project with a use for every declaration would be given it.
export function goRuntimeEvaluator(): Files {
  const evaluator = shippedGoEvaluator()
  return Object.fromEntries(
    pruneGoEvaluator(
      evaluator,
      evaluator.evaluator.flatMap((declaration) => declaration.names),
      goRuntimeModule,
    ).map((file) => [file.path, file.content]),
  )
}

// The interface of each set of two or more dimension counts, which the arrays of those counts
// implement: a method on an array's type is declared in the type's own package, so the module
// declares every set a project can name.
export function goRuntimeArrayUnions(): string {
  const counts = [1, 2, 3, 4, 5, 6]
  const sets = Array.from({ length: 1 << counts.length }, (_, bits) =>
    counts.filter((_count, index) => bits & (1 << index)),
  )
    .filter((set) => set.length > 1)
    .map((set) => `Array${set.join('Or')}`)
    .sort()
  return printGoFile({
    package: 'pgsid',
    imports: [],
    declarations: sets.flatMap(goArrayUnionDeclarations),
  })
}

const evaluatorModules = [
  'checkruntime/runtime',
  'pg_catalog/operations',
  'regexengine/regex',
  'langruntime/runtime',
]

// The support directory of a project that uses every helper, with the whole evaluator in place of
// one pruned to its checks: the helpers, the query support beside them and the numeric module. A
// project's helpers reach the evaluator through its checks module; with no project there is none,
// so these import the evaluator's runtime module, which declares what they name. With them, the
// package's entry, its settings type and its version.
export function typescriptRuntimeSources(): Files {
  const helpers = renderTypescriptRuntimeHelpers(typescriptRuntimeHelperNames(), {
    evaluator: './evaluator/checkruntime/runtime.js',
  })
  const [numeric] = typescriptNumericArtifacts(false)
  const evaluator = renderTypescriptEvaluator(
    [],
    [
      {
        source: evaluatorModules
          .map((path) => `export * from "./evaluator/${path}.js";`)
          .join('\n'),
        prefix: './evaluator/',
      },
    ],
  )
  return {
    'index.ts': typescriptRuntimeEntry(),
    ...typescriptRuntimeIdentity(packageVersion()),
    'runtime.ts': helpers,
    'queryable.ts': renderTypescriptQueryHelpers(),
    [numeric!.path]: numeric!.content,
    ...Object.fromEntries(evaluator.map((file) => [`evaluator/${file.path}`, file.content])),
  }
}

const notices = [
  'LICENSE',
  'LICENSE-MIT',
  'LICENSE-APACHE',
  'LICENSE-POSTGRESQL',
  'crates/check-evaluator/THIRD-PARTY-NOTICES',
]

// Each generated directory, which holds nothing else, with its files.
const outputs = (): { directory: string; files: Files }[] => {
  const go = goRuntimeEvaluator()
  return [
    ...[...new Set(Object.keys(go).map((path) => dirname(path)))].map((name) => ({
      directory: join(repository, 'go', name),
      files: Object.fromEntries(
        Object.entries(go).flatMap(([path, content]) =>
          dirname(path) === name ? [[relative(name, path), content]] : [],
        ),
      ),
    })),
    { directory: join(repository, 'packages/runtime/src'), files: typescriptRuntimeSources() },
  ]
}

// Each generated file that lies among files written by hand.
const single = (): { path: string; content: string }[] => [
  { path: join(repository, 'go', 'array_unions.go'), content: goRuntimeArrayUnions() },
]

const filesUnder = (directory: string): string[] =>
  existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
        .sort()
    : []

// The generated directories that do not hold what the assets give now, from the repository's root.
export function staleRuntimePackages(): string[] {
  return [
    ...outputs().flatMap(({ directory, files }) => {
      const written = filesUnder(directory)
      return written.join('\n') !== Object.keys(files).sort().join('\n') ||
        written.some((path) => readFileSync(join(directory, path), 'utf8') !== files[path])
        ? [relative(repository, directory)]
        : []
    }),
    ...single().flatMap(({ path, content }) =>
      existsSync(path) && readFileSync(path, 'utf8') === content
        ? []
        : [relative(repository, path)],
    ),
  ]
}

export function writeRuntimePackages(): void {
  for (const { directory, files } of outputs()) {
    rmSync(directory, { recursive: true, force: true })
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(directory, path)), { recursive: true })
      writeFileSync(join(directory, path), content)
    }
  }
  for (const { path, content } of single()) writeFileSync(path, content)
  for (const notice of notices)
    cpSync(join(repository, notice), join(repository, 'packages/runtime', basename(notice)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleRuntimePackages()
    if (stale.length) {
      console.error(`${stale.join(', ')}: stale; run pnpm runtime-packages:build`)
      process.exit(1)
    }
  } else writeRuntimePackages()
}
