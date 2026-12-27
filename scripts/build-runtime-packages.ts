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
import { goRuntimeModule } from '../src/codegen/go/runtime-source.js'
import ts from 'typescript'
import { goBuiltinRangeDeclarations } from '../src/codegen/go/range-types.js'
import { goArrayCounts, goArrayDeclarations, goArrayUnionDeclarations } from './go-array-types.js'
import { typescriptPackageEvaluator } from '../src/codegen/typescript/evaluator.js'
import {
  typescriptRuntimeHelpersAsset,
  type TypescriptRuntimeHelperFacts,
} from '../src/codegen/typescript/runtime-helpers.js'

// The runtime packages' generated sources, written from the evaluator assets: the evaluator of the
// Go module and of the TypeScript package. The Rust crate has none, since it depends on the
// evaluator's crates themselves.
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

// What the arrays of each number of dimensions are made and read with.
export function goRuntimeArrays(): string {
  return printGoFile({
    package: 'pgsid',
    imports: [{ path: 'github.com/jackc/pgx/v5/pgtype' }],
    declarations: goArrayDeclarations(),
  })
}

// PostgreSQL's own range types, as a project's are declared in its package.
export function goRuntimeRanges(): string {
  return printGoFile({
    package: 'pgsid',
    imports: [],
    declarations: goBuiltinRangeDeclarations(),
  })
}

// The interface of each set of two or more dimension counts, which the arrays of those counts
// implement: a method on an array's type is declared in the type's own package, so the module
// declares every set a project can name.
export function goRuntimeArrayUnions(): string {
  const sets = Array.from({ length: 1 << goArrayCounts.length }, (_, bits) =>
    goArrayCounts.filter((_count, index) => bits & (1 << index)),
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

// The whole evaluator, each file by its path in the package's evaluator directory.
export function typescriptRuntimeEvaluator(): Files {
  return Object.fromEntries(typescriptPackageEvaluator().map((file) => [file.path, file.content]))
}

// The modules the package's helpers module exports, each by its path in the package's sources.
const helperModules = (): string[] => {
  const directory = join(repository, 'packages/runtime/src')
  const entry = ts.createSourceFile(
    'runtime.ts',
    readFileSync(join(directory, 'runtime.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
  )
  return entry.statements.map((statement) => {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.exportClause ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      throw new Error('The helpers module of the TypeScript package holds more than its exports')
    return join(directory, statement.moduleSpecifier.text.replace(/\.js$/u, '.ts'))
  })
}

// What the generator reads of the TypeScript package's helpers, from their sources: generated
// modules name a helper through the namespace of its module, and ask of an encoder whether it may
// refuse a value.
export function typescriptRuntimeHelperFacts(): TypescriptRuntimeHelperFacts {
  const modules = new Map<string, string>()
  const refusing = new Set<string>()
  for (const path of helperModules()) {
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
    for (const statement of file.statements) {
      if (
        !(
          ts.isFunctionDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isClassDeclaration(statement)
        ) ||
        !statement.name ||
        !ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      )
        continue
      const module = basename(path, '.ts')
      if ((modules.get(statement.name.text) ?? module) !== module)
        throw new Error(
          `Two helper modules of the TypeScript package export ${statement.name.text}`,
        )
      modules.set(statement.name.text, module)
      const result = ts.isFunctionDeclaration(statement) ? statement.type : undefined
      if (result && ts.isUnionTypeNode(result) && result.types.some(ts.isTypeLiteralNode))
        refusing.add(statement.name.text)
    }
  }
  return {
    modules: Object.fromEntries([...modules].sort(([left], [right]) => (left < right ? -1 : 1))),
    refusing: [...refusing].sort(),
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
    {
      directory: join(repository, 'packages/runtime/src/evaluator'),
      files: typescriptRuntimeEvaluator(),
    },
  ]
}

// The query a connection asks its server's settings with, which the crate holds and the other
// packages hold copies of.
const connectionQuery = (): string =>
  readFileSync(join(repository, 'crates/pgsid/src/connection.sql'), 'utf8')

// Each generated file that lies among files written by hand.
const single = (): { path: string; content: string }[] => [
  { path: join(repository, 'go', 'array_types.go'), content: goRuntimeArrays() },
  { path: join(repository, 'go', 'array_unions.go'), content: goRuntimeArrayUnions() },
  { path: join(repository, 'go', 'range_types.go'), content: goRuntimeRanges() },
  {
    path: join(repository, 'go', 'connection_query.go'),
    content: `// Code generated by scripts/build-runtime-packages.ts. DO NOT EDIT.\n\npackage pgsid\n\n// The query whose one row has the server's settings and then its version, each as text, or NULL\n// where the server does not report it.\nconst connectionQuery = \`${connectionQuery()}\`\n`,
  },
  {
    path: join(repository, 'packages/runtime/src/connection-query.ts'),
    content: `// @generated by scripts/build-runtime-packages.ts\nexport const connectionSettingsQuery = \`${connectionQuery().replaceAll('\\', '\\\\')}\`\n`,
  },
  {
    path: join(repository, 'src/codegen/go/assets', typescriptRuntimeHelpersAsset),
    content: `${JSON.stringify(typescriptRuntimeHelperFacts(), null, 2)}\n`,
  },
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
