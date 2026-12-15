import { join, posix, relative, sep } from 'node:path'
import {
  checkEvaluatorRuntime,
  checkEvaluatorTextAssets,
  readCheckEvaluatorTexts,
} from '../shared/check-evaluator-assets.js'
import { withGeneratedHeader } from '../generated-header.js'
import type { CheckRustParts } from '../shared/check-rust-source.js'
import {
  goEvaluatorReferences,
  translateGoEvaluatorChecks,
  type CheckRustParses,
  type GoEvaluatorDeclaration,
  type GoEvaluatorTranslation,
} from '../shared/check-rust-transpile.js'
import { fileNotices } from '../shared/source-notices.js'
import { combineCheckRustParts } from '../typescript/sql/check-rust-parts.js'
import { printGoFile } from './ast.js'

// Where one evaluator is written: its directory, and the import path its packages sit beneath.
export interface GoEvaluatorLocation {
  directory: string
  importPath: string
}

// A pgsid value package, which everything in its output imports; and the directory of the module
// the output belongs to, where a go.mod tells it.
export interface GoValuePackage {
  directory: string
  importPath: string
  module: string | undefined
}

/**
 * Where the packages using a value package find their evaluator: beneath a value package, which
 * every package with checks or expressions imports already. Outputs with value packages of their
 * own share the evaluator beneath one of them where the packages of one can import the other's:
 * where one go.mod encloses both, their import paths follow their directories from it, and no
 * internal directory hides the evaluator. Anywhere else each output has its own.
 */
export function goEvaluatorLocation(
  directory: string,
  packages: readonly GoValuePackage[],
): GoEvaluatorLocation {
  const own = packages.find((item) => item.directory === directory)
  if (!own) throw new Error(`Go output has no value package in ${directory}`)
  const root = modulePath(own)
  const together = packages.filter(
    (item) =>
      item.directory === directory ||
      (root !== undefined && item.module === own.module && modulePath(item) === root),
  )
  const serves = (item: GoValuePackage) =>
    new Set(together.filter((user) => importable(item, user)).map((user) => user.directory)).size
  const chosen = together
    .filter((item) => importable(item, own))
    .sort(
      (left, right) => serves(right) - serves(left) || (left.directory < right.directory ? -1 : 1),
    )[0]!
  return {
    directory: join(chosen.directory, 'checkrust'),
    importPath: `${chosen.importPath}/checkrust`,
  }
}

// The path of the module an output belongs to, where its import path follows its directory there.
const modulePath = (item: GoValuePackage): string | undefined => {
  if (item.module === undefined) return undefined
  const tail = relative(item.module, item.directory).split(sep).join('/')
  return item.importPath.endsWith(`/${tail}`)
    ? item.importPath.slice(0, -tail.length - 1)
    : undefined
}

// Whether the packages of the user's output may import one beneath the value package: a package in
// an internal directory is visible beneath that directory's parent only.
const importable = (item: GoValuePackage, user: GoValuePackage): boolean => {
  const segments = item.importPath.split('/')
  const output = posix.dirname(user.importPath).split('/')
  return segments.every(
    (segment, index) =>
      segment !== 'internal' ||
      segments.slice(0, index).every((parent, at) => output[at] === parent),
  )
}

// One package's checks, and the Go files written beside them that call the evaluator too.
export interface GoEvaluatorUse {
  kind: 'evaluator'
  location: GoEvaluatorLocation
  // `parses`: where the checks' Rust may already be parsed.
  checks: { path: string; parts: CheckRustParts; parses?: CheckRustParses }
  sources: readonly string[]
}

// Each package's file, and whether it holds code derived from PostgreSQL: the language runtime is
// the translator's own.
const evaluatorFiles: Readonly<Record<string, { path: string; postgresql: boolean }>> = {
  langruntime: { path: 'langruntime/runtime.go', postgresql: false },
  checkruntime: { path: 'checkruntime/runtime.go', postgresql: true },
  regexengine: { path: 'regexengine/regex.go', postgresql: true },
  pg_catalog: { path: 'pg_catalog/operations.go', postgresql: true },
}

// The evaluator's Go translation as the package ships it, beside what checks of any target are
// translated with.
type EvaluatorIndex = Pick<GoEvaluatorTranslation, 'modules' | 'goFacts' | 'notices'> & {
  evaluator: Omit<GoEvaluatorDeclaration, 'source'>[]
}

export const goEvaluatorAssets = ({
  modules,
  goFacts,
  notices,
  evaluator,
}: GoEvaluatorTranslation): Record<string, Buffer> =>
  checkEvaluatorTextAssets(
    'go',
    {
      modules,
      goFacts,
      notices,
      evaluator: evaluator.map(({ source: _source, ...declaration }) => declaration),
    } satisfies EvaluatorIndex,
    evaluator.map((declaration) => declaration.source),
  )

let shipped: GoEvaluatorTranslation | undefined
export function shippedGoEvaluator(): GoEvaluatorTranslation {
  if (!shipped) {
    const { index, text } = readCheckEvaluatorTexts<EvaluatorIndex>('go')
    const { items, parserFacts } = checkEvaluatorRuntime()
    shipped = {
      ...index,
      items,
      parserFacts,
      evaluator: index.evaluator.map((declaration, position) => ({
        ...declaration,
        get source() {
          return text(position)
        },
      })),
    }
  }
  return shipped
}

/**
 * Each use's checks, and at each location one evaluator holding what the uses there reach. The
 * uses' order does not matter.
 */
export function renderGoEvaluators(
  uses: readonly GoEvaluatorUse[],
): { path: string; content: string }[] {
  if (!uses.length) return []
  const evaluator = shippedGoEvaluator()
  const located = new Map(uses.map((use) => [use.location.directory, use.location]))
  return [...located.values()].flatMap(({ directory, importPath }) => {
    const group = uses.filter((use) => use.location.directory === directory)
    const roots = new Set<string>()
    const checks = group.map((use) => {
      const translated = translateGoEvaluatorChecks(
        combineCheckRustParts([use.checks.parts]),
        evaluator,
        importPath,
        'checkrust',
        undefined,
        use.checks.parses,
      )
      for (const name of translated.references) roots.add(name)
      return { path: use.checks.path, content: withGeneratedHeader('go', translated.checks) }
    })
    const declared = new Map(
      evaluator.evaluator.flatMap((item) => item.names.map((name) => [name, item.package])),
    )
    for (const { package: owner, name } of goEvaluatorReferences(
      group.flatMap((use) => use.sources),
      importPath,
    )) {
      if (declared.get(name) !== owner)
        throw new Error(`Generated Go names ${owner}.${name}, which the evaluator does not declare`)
      roots.add(name)
    }
    return [
      ...checks,
      ...pruneGoEvaluator(evaluator, roots, importPath).map((file) => ({
        path: join(directory, file.path),
        content: file.content,
      })),
    ]
  })
}

/**
 * The evaluator's files holding only the declarations the roots reach through the names each
 * declaration uses, with PostgreSQL's notice where a package derives from it and the notices of the
 * sources those declarations come from.
 */
export function pruneGoEvaluator(
  translation: Pick<GoEvaluatorTranslation, 'evaluator' | 'notices'>,
  roots: Iterable<string>,
  importPath: string,
): { path: string; content: string }[] {
  const declarations = new Map(
    translation.evaluator.flatMap((item) => item.names.map((name) => [name, item] as const)),
  )
  const kept = new Set<GoEvaluatorTranslation['evaluator'][number]>()
  const queue = [...roots]
  while (queue.length) {
    const name = queue.pop()!
    const declaration = declarations.get(name)
    if (!declaration) throw new Error(`The evaluator does not declare ${name}`)
    if (kept.has(declaration)) continue
    kept.add(declaration)
    queue.push(...declaration.references)
  }
  return Object.entries(evaluatorFiles).flatMap(([name, { path, postgresql }]) => {
    const own = translation.evaluator.filter((item) => item.package === name && kept.has(item))
    if (!own.length) return []
    const used = new Set(
      own.flatMap((item) =>
        item.references.map((reference) => declarations.get(reference)!.package),
      ),
    )
    const notices = fileNotices(
      postgresql,
      own.flatMap((item) => (item.file && translation.notices[item.file]) || []),
    )
    const header = printGoFile({
      package: name,
      notices,
      imports: [
        ...own.flatMap((item) => item.imports.map((path) => ({ path }))),
        ...[...used]
          .filter((item) => item !== name)
          .map((item) => ({ alias: item, path: `${importPath}/${item}` })),
      ].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
      declarations: [],
    })
    return [
      {
        path,
        content: `${[header.trimEnd(), ...own.map((item) => item.source)].join('\n\n')}\n`,
      },
    ]
  })
}
