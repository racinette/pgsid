import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRust } from '../../../tools/check-transpiler/typescript/rust-wasm.js'
import {
  checkEvaluatorTextAssets,
  readCheckEvaluatorTexts,
} from '../shared/check-evaluator-assets.js'
import { withGeneratedHeader } from '../generated-header.js'
import { checkRustAsset } from '../shared/check-rust-assets.js'
import type { CheckRustSource } from '../shared/check-rust-source.js'
import { fileNotices, postgresqlModules, sourceNotice } from '../shared/source-notices.js'
import { printItem, rustItemNames, type RustItem } from './ast.js'

// The CHECK evaluator's Rust source, carried by generated Rust as modules of its own, pruned to
// the items the generated code reaches. The evaluator's modules hold only top-level functions,
// constants, structs and enums, each module seeing the modules it depends on whole, so an item is
// kept when a kept item of its module, or of a module depending on it, names it.

export interface RustSourceItem {
  name: string | null
  text: string
  names: ReadonlySet<string>
  // The notice of the source the item comes from, which a file holding the item begins with.
  notice?: string
}

export interface RustSourceModule {
  name: string
  dependencies: readonly string[]
  items: readonly RustSourceItem[]
}

// A top-level item as the Rust parser outlines it: where it ends in its file, what it declares,
// the names its paths and macros reach, and the bare identifier patterns that name a constant
// where one of that name is declared and bind otherwise.
type OutlinedItem = {
  kind: string
  name: string | null
  end: number
  references: string[]
  paths: string[][]
  patterns: string[]
}

/**
 * The top-level items of each Rust source, parsed: each item's text runs from the end of the item
 * before it, so that it holds the comments before it, and text after a file's last item stays with
 * the module as an item without a name.
 */
export function outlineRustSources(
  sources: readonly string[],
): (OutlinedItem & { text: string })[][] {
  const { files } = JSON.parse(
    parseRust(
      JSON.stringify({ schemaVersion: 1, outline: sources }),
      checkRustAsset('check-rust-parser.wasm'),
    ),
  ) as { files: OutlinedItem[][] }
  return files.map((items, index) => {
    const source = sources[index]!
    let start = 0
    const outlined = items.map((item) => {
      const text = source.slice(start, item.end).trim()
      start = item.end
      return { ...item, text }
    })
    const rest = source.slice(start).trim()
    return rest
      ? [
          ...outlined,
          {
            kind: 'other',
            name: null,
            end: source.length,
            references: [],
            paths: [],
            patterns: [],
            text: rest,
          },
        ]
      : outlined
  })
}

/** Generated items as the pruner reads them, each printed and with the names its tree reaches. */
export function rustSourceItems(items: readonly RustItem[]): RustSourceItem[] {
  return items.map((item) => ({
    name: item.kind === 'use' || item.kind === 'impl' ? null : item.name,
    text: printItem(item),
    names: rustItemNames(item),
  }))
}

// The maintained modules as the package ships them, outlined when it is built, with the
// hand-written files generated code carries beside them: the checks module's input adapters, and
// the support an expression file appends after its functions.
type IndexedItem = { name: string | null; names: string[]; notice?: number }
type EvaluatorIndex = {
  notices: string[]
  modules: { name: string; dependencies: readonly string[]; items: IndexedItem[] }[]
  checkInputs: IndexedItem[]
  // The evaluator items the expression support names, by their path from the evaluator's root.
  expressionSupport: { roots: string[] }
}

const declarations = (items: readonly OutlinedItem[]): Map<string, string> =>
  new Map(items.flatMap((item) => (item.name ? [[item.name, item.kind] as const] : [])))

// What an item names among the declarations it sees, or among all it reaches where those are not
// all known; a bare pattern names a constant or a unit struct only.
const named = (
  item: OutlinedItem,
  seen: readonly Map<string, string>[],
  open = false,
): string[] => [
  ...new Set([
    ...item.references.filter((name) => open || seen.some((names) => names.has(name))),
    ...item.patterns.filter((name) =>
      seen.some((names) => ['const', 'static', 'struct'].includes(names.get(name) ?? '')),
    ),
  ]),
]

export function rustEvaluatorAssets(source: CheckRustSource): Record<string, Buffer> {
  const files = source.modules.flatMap((module) =>
    module.files.map((file) => ({ module: module.name, source: file.source })),
  )
  const [checkInputs, expressionSupport] = ['check-inputs.rs', 'expression-support.rs'].map(
    (name) => readFileSync(new URL(`./assets/${name}`, import.meta.url), 'utf8'),
  ) as [string, string]
  const outlined = outlineRustSources([
    ...files.map((file) => file.source),
    checkInputs,
    expressionSupport,
  ])
  // A source's notices leave its first item for the head of the file the item is written to, so
  // that each item kept from the source brings them, and PostgreSQL's comes once.
  const notices: string[] = []
  const noticed = files.map((file, index) => {
    const items = outlined[index]!
    const { notice, end } = sourceNotice(file.source)
    if (notice && !notices.includes(notice)) notices.push(notice)
    const position = notice ? notices.indexOf(notice) : undefined
    return items.map((item, place) => ({
      ...item,
      ...(place === 0 && end ? { text: file.source.slice(end, item.end).trim() } : {}),
      ...(position === undefined ? {} : { notice: position }),
    }))
  })
  const modules = source.modules.map((module) => ({
    ...module,
    items: files.flatMap((file, index) => (file.module === module.name ? noticed[index]! : [])),
  }))
  const declared = new Map(modules.map((module) => [module.name, declarations(module.items)]))
  const inputs = outlined[files.length]!
  const support = outlined[files.length + 1]!
  return checkEvaluatorTextAssets(
    'rust',
    {
      notices,
      modules: modules.map(({ name, dependencies, items }) => {
        const seen = [name, ...dependencies].map((module) => declared.get(module)!)
        return {
          name,
          dependencies,
          items: items.map((item) => ({
            name: item.name,
            names: named(item, seen),
            ...(item.notice === undefined ? {} : { notice: item.notice }),
          })),
        }
      }),
      // The checks module holds generated items beside these.
      checkInputs: inputs.map((item) => ({
        name: item.name,
        names: named(
          item,
          [declarations(inputs), declared.get('checkruntime')!, declared.get('pg_catalog')!],
          true,
        ),
      })),
      expressionSupport: {
        roots: [
          ...new Set(
            support.flatMap((item) =>
              item.paths.flatMap((path) =>
                path[0] === 'evaluator' && path.length >= 3 ? [`${path[1]}::${path[2]}`] : [],
              ),
            ),
          ),
        ],
      },
    } satisfies EvaluatorIndex,
    [
      ...modules.flatMap((module) => module.items.map((item) => item.text)),
      ...inputs.map((item) => item.text),
      expressionSupport,
    ],
  )
}

type Shipped = {
  modules: RustSourceModule[]
  checkInputs: RustSourceItem[]
  expressionSupport: { text: string; roots: readonly string[] }
}
let shipped: Shipped | undefined
function shippedEvaluator(): Shipped {
  if (!shipped) {
    const { index, text } = readCheckEvaluatorTexts<EvaluatorIndex>('rust')
    let position = 0
    const items = (list: readonly IndexedItem[]): RustSourceItem[] =>
      list.map((item) => {
        const own = position++
        return {
          name: item.name,
          names: new Set(item.names),
          ...(item.notice === undefined ? {} : { notice: index.notices[item.notice]! }),
          get text() {
            return text(own)
          },
        }
      })
    const modules = index.modules.map((module) => ({ ...module, items: items(module.items) }))
    const checkInputs = items(index.checkInputs)
    shipped = {
      modules,
      checkInputs,
      expressionSupport: { text: text(position), roots: index.expressionSupport.roots },
    }
  }
  return shipped
}

export function rustEvaluatorModules(): readonly RustSourceModule[] {
  return shippedEvaluator().modules
}

/** The items of the checks module's input adapters, written by hand. */
export function rustCheckInputItems(): readonly RustSourceItem[] {
  return shippedEvaluator().checkInputs
}

/**
 * The support an expression file appends after its functions, written by hand, with the
 * evaluator items it names as `module::name`.
 */
export function rustExpressionSupport(): { text: string; roots: readonly string[] } {
  return shippedEvaluator().expressionSupport
}

/**
 * The evaluator's modules holding what `roots`, given as `module::name`, reach, with `extra`
 * modules, such as the checks, alongside the maintained ones. Modules left empty are left out. A
 * module begins with PostgreSQL's notice where it derives from PostgreSQL, and with the notices of
 * the sources its items come from.
 */
export function pruneRustEvaluator(
  roots: readonly string[],
  extra: readonly RustSourceModule[] = [],
): { name: string; source: string }[] {
  const modules = [...rustEvaluatorModules(), ...extra]
  const byName = new Map(modules.map((module) => [module.name, module]))
  const declared = new Map<string, Map<string, number[]>>()
  for (const module of modules) {
    const names = new Map<string, number[]>()
    module.items.forEach((item, index) => {
      if (item.name) names.set(item.name, [...(names.get(item.name) ?? []), index])
    })
    declared.set(module.name, names)
  }
  const kept = new Map(modules.map((module) => [module.name, new Set<number>()]))
  const queue: [string, number][] = []
  const mark = (module: string, name: string) => {
    for (const index of declared.get(module)?.get(name) ?? [])
      if (!kept.get(module)!.has(index)) {
        kept.get(module)!.add(index)
        queue.push([module, index])
      }
  }
  for (const root of roots) {
    const [module, name] = root.split('::') as [string, string]
    if (!declared.get(module)?.has(name)) throw new Error(`The CHECK evaluator has no ${root}`)
    mark(module, name)
  }
  while (queue.length) {
    const [module, index] = queue.shift()!
    const source = byName.get(module)!
    for (const name of source.items[index]!.names) {
      mark(module, name)
      for (const dependency of source.dependencies) mark(dependency, name)
    }
  }
  return modules.flatMap((module) => {
    const items = module.items.filter((_, index) => kept.get(module.name)!.has(index))
    if (!items.length) return []
    const uses = module.dependencies
      .filter((dependency) =>
        byName.get(dependency)!.items.some((_, index) => kept.get(dependency)!.has(index)),
      )
      .map((dependency) => `${printItem({ kind: 'use', path: `super::${dependency}::*` })}\n`)
      .join('')
    const written = [...new Set([...module.items.filter((item) => !item.name), ...items])]
    const notices = fileNotices(
      postgresqlModules.has(module.name),
      written.flatMap((item) => item.notice ?? []),
    )
    return [
      {
        name: module.name,
        source: `${notices.map((notice) => `${notice}\n\n`).join('')}${uses}${written.map((item) => item.text).join('\n\n')}\n`,
      },
    ]
  })
}

/** The evaluator module tree under `directory`, with a root declaring each module kept. */
export function rustEvaluatorArtifacts(
  directory: string,
  roots: readonly string[],
  extra: readonly RustSourceModule[] = [],
): { path: string; content: string }[] {
  const modules = pruneRustEvaluator(roots, extra)
  return [
    {
      path: join(directory, 'mod.rs'),
      content: `//! The CHECK evaluator, pruned to what the generated code calls.\n\n${modules
        .map((module) => `${printItem({ kind: 'mod', name: module.name, visibility: 'pub' })}\n`)
        .join('')}`,
    },
    ...modules.map((module) => ({
      path: join(directory, `${module.name}.rs`),
      content: module.source,
    })),
  ].map((file) => ({ ...file, content: withGeneratedHeader('rust', file.content) }))
}
