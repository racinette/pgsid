import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../../src/codegen/shared/check-rust-source.js'
import { checkValueOptions, sourceNotices } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseRust } from '../check-transpiler/typescript/rust-wasm.js'
import { vectorElementTypes } from '../check-transpiler/typescript/transpile.js'
import { fingerprint } from './generation-codec.js'
import {
  loadBlob,
  type RecordedCall,
  type RecordedSource,
  type Store,
  type SuiteRecord,
} from './generation-record.js'

// Whether a change to the maintained runtime can change a suite's result through the source
// graphs its recorded calls carried, judged on the runtime's items as the CHECK transpiler
// parses them.
//
// The transpiler's dialect has constants, structs, enums and functions only: no imports, impls,
// traits, macros or attributes beyond derives. Every module of a source graph glob-imports the
// modules it depends on and the parser rejects a name declared twice, so a name binds to the one
// item of that name, or to a local, a field or a standard item when no item has it. A suite's
// checks reach the items their names bind to, and those items the items theirs bind to. The
// suite keeps its result when:
// - every reached item parses as it did, module included;
// - no item was added under a name the checks or reached items mention, compared as the targets
//   spell names, without case or underscores; a mentioned name that was a local, a field or a
//   standard item could now bind to it;
// - no type was added or removed under a lowercase name, which could stand for a primitive that
//   the parsed form of a lowered expression leaves out;
// - the facts translation derives from the whole runtime are as they were for the names
//   mentioned: the value contract, and which types vectors hold;
// - the notices the translation copies from each file are as they were.
// Each carried runtime variant is also compiled whole by the suites, which no reach narrows; a
// variant whose items changed outside every reach needs one suite carrying it to run.

type Item = { kind: string; name: string; module?: string; sourceFile?: string }

type Parsed = { key: string; files: Map<string, Item[]>; texts: Map<string, string> }
type Runtime = { failure: string } | Parsed

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

const memoized = <K extends object, V>(compute: (key: K) => V): ((key: K) => V) => {
  const known = new WeakMap<K, { value: V }>()
  return (key) => {
    let entry = known.get(key)
    if (!entry) known.set(key, (entry = { value: compute(key) }))
    return entry.value
  }
}

const itemHash = memoized((item: Item): string => {
  const { sourceFile: _file, ...parsed } = item
  return sha256(JSON.stringify(parsed))
})

// Every name a parsed form holds: identifiers are values of the form, and keys are kept too so
// that a name the form ever holds as a key is not missed.
const collectMentions = (form: unknown, names: Set<string>): void => {
  if (typeof form === 'string') names.add(form)
  else if (Array.isArray(form)) for (const element of form) collectMentions(element, names)
  else if (form && typeof form === 'object')
    for (const [key, element] of Object.entries(form)) {
      names.add(key)
      collectMentions(element, names)
    }
}
const itemMentions = memoized((item: Item): Set<string> => {
  const names = new Set<string>()
  collectMentions(item, names)
  return names
})

type ContractItem = Parameters<typeof checkValueOptions>[0][number]
// The value contract is read from what items declare, so an item stands for it without these. A key
// the contract comes to read stops being one of them.
const implementation: readonly Exclude<'body' | 'value', keyof ContractItem>[] = ['body', 'value']
const declaration = memoized((item: Item): Item => {
  const declared: Item & { [key in (typeof implementation)[number]]?: unknown } = { ...item }
  for (const key of implementation) delete declared[key]
  return declared
})
const declarationHash = memoized((item: Item): string => itemHash(declaration(item)))
const itemVectors = memoized((item: Item): Set<string> => vectorElementTypes([item]))
const vectorsOf = (items: Iterable<Item>): Set<string> => {
  const elements = new Set<string>()
  for (const item of items) for (const name of itemVectors(item)) elements.add(name)
  return elements
}

const sameHashes = (left: Item[], right: Item[], hash: (item: Item) => string): boolean =>
  left.length === right.length && left.every((item, index) => hash(item) === hash(right[index]!))

// What the judgement reads of the files a graph carries that are not maintained: the generated
// checks, and runtime files a suite brings or changes. Their text is part of the recorded
// fingerprint.
type Pieces = {
  empty: boolean
  mentions: ReadonlySet<string>
  declarations: Item[]
  // The element types of the vectors the pieces outside the checks name.
  vectors: ReadonlySet<string>
}

const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u
const spelling = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

const isType = (item: Item): boolean => item.kind === 'struct' || item.kind === 'enum'
const lowercase = (name: string): boolean => name[0] !== name[0]!.toUpperCase()

const attempt = <T>(run: () => T): T | { error: string } => {
  try {
    return run()
  } catch (error) {
    return { error: (error as Error).message }
  }
}

export type RuntimeJudge = {
  // Parses the current runtime; returns how long that took and whether a stored parse was used.
  prepare(): { milliseconds: number; stored: boolean; items: number }
  // Why the suite's result may differ on the current runtime, or undefined.
  change(record: SuiteRecord): string | undefined
  // The runtime variants the call carried, each with whether its items changed at all.
  variants(record: SuiteRecord, call: RecordedCall): { key: string; changed: boolean }[]
}

// `current` is the text of the maintained source graph of the tree being judged. Parses are kept
// in the store by the parser and the text they were made from.
export function runtimeJudge(store: Store, current: string): RuntimeJudge {
  const parser = checkRustAsset('check-rust-parser.wasm')
  const parserKey = createHash('sha256').update(parser).digest('hex')
  const runtimes = new Map<string, Runtime>()
  let stored = false

  const runtimeOf = (text: string): Runtime => {
    const key = sha256(parserKey + sha256(text))
    let runtime = runtimes.get(key)
    if (runtime) return runtime
    const path = `items/${key}.json.gz`
    const kept = store.read(path)
    let document: string
    if (kept !== undefined) {
      document = gunzipSync(kept).toString('utf8')
      stored = true
    } else {
      try {
        document = JSON.stringify({ items: JSON.parse(parseRust(text, parser)).items as unknown })
      } catch (error) {
        document = JSON.stringify({ failure: (error as Error).message })
      }
      store.write(path, gzipSync(document))
    }
    const parsed = JSON.parse(document) as { items: Item[] } | { failure: string }
    if ('failure' in parsed) runtime = parsed
    else {
      const files = new Map<string, Item[]>()
      for (const item of parsed.items) {
        const items = files.get(item.sourceFile!)
        if (items) items.push(item)
        else files.set(item.sourceFile!, [item])
      }
      const source = JSON.parse(text) as CheckRustSource
      const texts = new Map(
        source.modules.flatMap((module) =>
          module.files.map((file) => [file.path, file.source] as const),
        ),
      )
      runtime = { key, files, texts }
    }
    runtimes.set(key, runtime)
    return runtime
  }

  let currentRuntime: Runtime | undefined
  const runtimeNow = (): Runtime => (currentRuntime ??= runtimeOf(current))

  const recordedRuntimes = new Map<string, Runtime>()
  const recordedRuntime = (record: SuiteRecord): Runtime => {
    const key = record.runtimeSources!
    let runtime = recordedRuntimes.get(key)
    if (!runtime) recordedRuntimes.set(key, (runtime = runtimeOf(loadBlob(store, key))))
    return runtime
  }

  // How a maintained file of a recorded runtime differs from the current one, for all that
  // selection reads of a file: its items, what they declare, the vectors they name and its notice.
  type FileDifference = {
    items: boolean
    declarations: boolean
    vectors: boolean
    notice: boolean
  }
  const same: FileDifference = { items: false, declarations: false, vectors: false, notice: false }
  const differences = new WeakMap<Parsed, Map<string, FileDifference>>()
  const difference = (then: Parsed, now: Parsed, path: string): FileDifference => {
    if (then === now) return same
    let known = differences.get(then)
    if (!known) differences.set(then, (known = new Map()))
    let found = known.get(path)
    if (!found) {
      const before = then.files.get(path) ?? []
      const after = now.files.get(path) ?? []
      const held = vectorsOf(after)
      found = {
        items: !sameHashes(before, after, itemHash),
        declarations: !sameHashes(before, after, declarationHash),
        vectors: [...vectorsOf(before)].some((name) => !held.has(name)),
        notice:
          sourceNotices(then.texts.get(path) ?? '') !== sourceNotices(now.texts.get(path) ?? ''),
      }
      known.set(path, found)
    }
    return found
  }

  const names = new Map<string, string>()
  // Each name once, so that the sets of many pieces share it.
  const kept = (name: string): string => {
    const known = names.get(name)
    if (known === undefined) names.set(name, name)
    return known ?? name
  }
  const knownPieces = new Map<string, Pieces | { error: string }>()
  const piecesOf = memoized((graph: RecordedSource): Pieces | { error: string } => {
    const carried = graph
      .map((module) => ({
        name: module.name,
        files: module.files.filter((file) => typeof file !== 'string'),
      }))
      .filter((module) => module.files.length)
    const key = JSON.stringify(carried)
    let pieces = knownPieces.get(key)
    if (!pieces) {
      const items = carried.length
        ? attempt(() => {
            const modules = carried.map((module) => ({
              name: module.name,
              dependencies: [],
              files: module.files.map((file) => ({
                path: file.path,
                source: loadBlob(store, file.blob),
              })),
            }))
            const source = JSON.stringify({ schemaVersion: 1, modules, validate: false })
            return JSON.parse(parseRust(source, parser)).items as Item[]
          })
        : []
      if ('error' in items) pieces = items
      else {
        const mentions = new Set<string>()
        for (const item of items) collectMentions(item, mentions)
        pieces = {
          empty: !items.length,
          mentions: new Set([...mentions].map(kept)),
          declarations: items.map(declaration),
          vectors: vectorsOf(items.filter((item) => item.module !== 'checks')),
        }
      }
      knownPieces.set(key, pieces)
    }
    return pieces
  })

  const maintainedPaths = memoized((graph: RecordedSource): string[] =>
    graph.flatMap((module) =>
      module.files.filter((file): file is string => typeof file === 'string'),
    ),
  )

  const maintainedItems = (runtime: Parsed, paths: Iterable<string>) =>
    [...paths].flatMap((path) => runtime.files.get(path) ?? [])

  // What translation derives from the whole runtime is compared for the names mentioned; a compound
  // type such as a vector of vectors is kept whole.
  const restrict = (found: Iterable<string>, mentioned: Set<string>) =>
    [...found].filter((name) => mentioned.has(name) || !identifier.test(name)).sort()

  const contract = (
    graph: RecordedSource,
    runtime: Parsed,
    pieces: Pieces,
    mentioned: Set<string>,
  ): string => {
    const items = graph.flatMap((module) =>
      module.files.flatMap((file) =>
        typeof file === 'string'
          ? (runtime.files.get(file) ?? []).map(declaration)
          : pieces.declarations.filter(
              (item) => item.module === module.name && item.sourceFile === file.path,
            ),
      ),
    )
    const options = (selected: Item[]) =>
      attempt(() => {
        const found = checkValueOptions(selected as ContractItem[])
        return {
          immutable: restrict(found.immutableValueTypes, mentioned),
          readonly: restrict(found.readonlyValueTypes, mentioned),
        }
      })
    return JSON.stringify([
      options(items.filter((item) => item.module !== 'checks')),
      options(items),
    ])
  }

  const notices = (graph: RecordedSource, runtime: Parsed): string => {
    const source: CheckRustSource = {
      schemaVersion: 1,
      modules: graph.map((module) => ({
        name: module.name,
        dependencies: module.dependencies,
        files: module.files.map((file) =>
          typeof file === 'string'
            ? { path: file, source: runtime.texts.get(file) ?? '' }
            : { path: file.path, source: loadBlob(store, file.blob) },
        ),
      })),
    }
    return JSON.stringify(graph.map((module) => sourceNotices(source, module.name)))
  }

  const judge = memoized((record: SuiteRecord): string | undefined => {
    const recordedHashes = new Map<string, string>()
    for (const runtime of new Set(record.calls.map((call) => call.runtime)))
      for (const [path, hash] of Object.entries(runtime)) recordedHashes.set(path, hash)
    if (!recordedHashes.size) return undefined
    if (!record.runtimeSources) return 'the recorded runtime sources are missing'
    const now = runtimeNow()
    if ('failure' in now) return `the runtime is outside the CHECK transpiler: ${now.failure}`
    const then = recordedRuntime(record)
    if ('failure' in then)
      return `the recorded runtime is outside the CHECK transpiler: ${then.failure}`
    // The carried files are those of the recorded runtime, and everything below compares it with
    // the current one.
    if (then === now) return undefined

    const graphs = new Set(record.calls.flatMap((call) => call.sources))
    const carried = new Set<string>()
    for (const graph of graphs) for (const path of maintainedPaths(graph)) carried.add(path)
    const loose = [...recordedHashes.keys()].filter((path) => !carried.has(path))
    // A maintained file carried outside any source graph may be used as text.
    for (const path of loose) {
      const text = now.texts.get(path)
      if (text === undefined || fingerprint(text) !== recordedHashes.get(path))
        return `runtime file ${path} changed`
      carried.add(path)
    }
    // All that follows is read from the carried files' items and notices.
    const differs = (path: string) => {
      const { items, notice } = difference(then, now, path)
      return items || notice
    }
    if (![...carried].some(differs)) return undefined

    const pieces = new Map<RecordedSource, Pieces>()
    const roots = maintainedItems(then, loose)
    const mentioned = new Set<string>()
    for (const graph of graphs) {
      const local = piecesOf(graph)
      if ('error' in local) return `the carried generated sources do not parse: ${local.error}`
      pieces.set(graph, local)
      for (const name of local.mentions) mentioned.add(name)
      // Without checks of its own a graph's runtime reaches the suite whole.
      if (local.empty) roots.push(...maintainedItems(then, maintainedPaths(graph)))
    }

    const byName = (items: Item[]) => new Map(items.map((item) => [item.name, item]))
    const before = byName(maintainedItems(then, carried))
    const after = byName(maintainedItems(now, carried))
    for (const item of roots) for (const name of itemMentions(item)) mentioned.add(name)
    const reached = new Set<Item>()
    // A set's iteration takes up the names added to it meanwhile.
    for (const name of mentioned) {
      const item = before.get(name)
      if (!item || reached.has(item)) continue
      reached.add(item)
      for (const inner of itemMentions(item)) mentioned.add(inner)
    }

    for (const item of reached) {
      const changed = after.get(item.name)
      if (!changed) return `${item.name} was removed`
      if (itemHash(changed) !== itemHash(item)) return `${item.name} changed`
    }
    const added = [...after].filter(([name]) => !before.has(name))
    const spelled = new Set(added.length ? [...mentioned].map(spelling) : [])
    for (const [name, item] of added) {
      if (spelled.has(spelling(name))) return `${name} was added`
      if (isType(item) && lowercase(name)) return `type ${name} was added`
    }
    for (const [name, item] of before)
      if (!after.has(name) && isType(item) && lowercase(name)) return `type ${name} was removed`
    for (const graph of graphs) {
      const local = pieces.get(graph)!
      const paths = maintainedPaths(graph)
      const changes = paths.map((path) => difference(then, now, path))
      if (
        changes.some((change) => change.declarations) &&
        contract(graph, then, local, mentioned) !== contract(graph, now, local, mentioned)
      )
        return 'the value contract of the runtime changed'
      // A type that comes to be held in vectors gains a copy helper that no reached code calls;
      // one that no longer is loses the helper that checks copying its vectors need.
      if (changes.some((change) => change.vectors)) {
        const held = (runtime: Parsed) =>
          new Set([
            ...vectorsOf(
              maintainedItems(runtime, paths).filter((item) => item.module !== 'checks'),
            ),
            ...local.vectors,
          ])
        const current = held(now)
        const lost = restrict(held(then), mentioned).find((name) => !current.has(name))
        if (lost !== undefined) return `the runtime no longer holds ${lost} in vectors`
      }
      if (changes.some((change) => change.notice) && notices(graph, then) !== notices(graph, now))
        return 'a runtime file notice changed'
    }
    return undefined
  })

  // A graph's maintained files by module: the runtime variant it carries.
  const variantOf = memoized((graph: RecordedSource): string =>
    JSON.stringify(
      graph.map((module) => [
        module.name,
        module.dependencies,
        module.files.filter((file) => typeof file === 'string'),
      ]),
    ),
  )
  const variantKeys = new Map<string, string>()
  const variantKey = (entry: string, variant: string): string => {
    const name = `${entry} ${variant}`
    let key = variantKeys.get(name)
    if (key === undefined) variantKeys.set(name, (key = sha256(name)))
    return key
  }

  return {
    prepare() {
      const started = performance.now()
      const runtime = runtimeNow()
      return {
        milliseconds: performance.now() - started,
        stored,
        items: 'failure' in runtime ? 0 : [...runtime.files.values()].flat().length,
      }
    },
    change: judge,
    variants(record, call) {
      if (!record.runtimeSources) return []
      const now = runtimeNow()
      const then = recordedRuntime(record)
      const changed = (graph: RecordedSource): boolean => {
        if ('failure' in now || 'failure' in then) return 'failure' in now !== 'failure' in then
        return maintainedPaths(graph).some((path) => difference(then, now, path).items)
      }
      return call.sources
        .filter((graph) => maintainedPaths(graph).length)
        .map((graph) => ({
          key: variantKey(call.entry, variantOf(graph)),
          changed: changed(graph),
        }))
    },
  }
}
