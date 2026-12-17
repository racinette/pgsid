import { join } from 'node:path'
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

/**
 * Where the packages of an output find their evaluator: an internal directory beneath the output's
 * root, which Go lets only that output's packages import, so the evaluator is no part of the
 * generated API. Outputs at different roots each have their own.
 */
export function goEvaluatorLocation(root: string, importPath: string): GoEvaluatorLocation {
  return {
    directory: join(root, 'internal', 'checkrust'),
    importPath: `${importPath.replace(/\/$/u, '')}/internal/checkrust`,
  }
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
