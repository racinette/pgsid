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

const hashes = new WeakMap<Item, string>()
const itemHash = (item: Item): string => {
  let hash = hashes.get(item)
  if (hash === undefined) {
    const { sourceFile: _file, ...parsed } = item
    hashes.set(item, (hash = sha256(JSON.stringify(parsed))))
  }
  return hash
}

// Every name an item's parsed form holds: identifiers are values of the form, and keys are kept
// too so that a name the form ever holds as a key is not missed.
const mentions = new WeakMap<Item, Set<string>>()
const itemMentions = (item: Item): Set<string> => {
  let found = mentions.get(item)
  if (!found) {
    const names = new Set<string>()
    const walk = (value: unknown): void => {
      if (typeof value === 'string') names.add(value)
      else if (Array.isArray(value)) for (const element of value) walk(element)
      else if (value && typeof value === 'object')
        for (const [key, element] of Object.entries(value)) {
          names.add(key)
          walk(element)
        }
    }
    walk(item)
    mentions.set(item, (found = names))
  }
  return found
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

  const recordedTexts = new Map<string, string>()
  const recordedRuntime = (record: SuiteRecord): Runtime => {
    const key = record.runtimeSources!
    let text = recordedTexts.get(key)
    if (text === undefined) recordedTexts.set(key, (text = loadBlob(store, key)))
    return runtimeOf(text)
  }

  // The items of the files a graph carries that are not maintained: the generated checks, and
  // runtime files a suite brings or changes. Their text is part of the recorded fingerprint.
  const pieceItems = new Map<string, Item[] | { error: string }>()
  const piecesOf = (graph: RecordedSource): Item[] | { error: string } => {
    const modules = graph
      .map((module) => ({
        name: module.name,
        dependencies: [],
        files: module.files.flatMap((file) =>
          typeof file === 'string' ? [] : [{ path: file.path, source: loadBlob(store, file.blob) }],
        ),
      }))
      .filter((module) => module.files.length)
    if (!modules.length) return []
    const key = sha256(JSON.stringify(modules))
    let items = pieceItems.get(key)
    if (!items) {
      items = attempt(
        () =>
          JSON.parse(
            parseRust(JSON.stringify({ schemaVersion: 1, modules, validate: false }), parser),
          ).items as Item[],
      )
      pieceItems.set(key, items)
    }
    return items
  }

  const maintainedItems = (runtime: Parsed, paths: Iterable<string>) =>
    [...paths].flatMap((path) => runtime.files.get(path) ?? [])

  const graphItems = (graph: RecordedSource, runtime: Parsed, pieces: Item[]) =>
    graph.flatMap((module) =>
      module.files.flatMap((file) =>
        typeof file === 'string'
          ? (runtime.files.get(file) ?? [])
          : pieces.filter((item) => item.module === module.name && item.sourceFile === file.path),
      ),
    )

  // What translation derives from the whole runtime, for the names mentioned; a compound type
  // such as a vector of vectors is kept whole.
  const facts = (items: Item[], mentioned: Set<string>) => {
    const restrict = (names: Iterable<string>) =>
      [...names].filter((name) => mentioned.has(name) || !identifier.test(name)).sort()
    const contract = (selected: Item[]) =>
      attempt(() => {
        const options = checkValueOptions(selected as Parameters<typeof checkValueOptions>[0])
        return {
          immutable: restrict(options.immutableValueTypes),
          readonly: restrict(options.readonlyValueTypes),
        }
      })
    const runtimeItems = items.filter((item) => item.module !== 'checks')
    return {
      contract: JSON.stringify([contract(runtimeItems), contract(items)]),
      vectors: restrict(vectorElementTypes(runtimeItems)),
    }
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

  const judged = new WeakMap<SuiteRecord, string | undefined>()
  const judge = (record: SuiteRecord): string | undefined => {
    const recordedHashes = new Map<string, string>()
    for (const call of record.calls)
      for (const [path, hash] of Object.entries(call.runtime)) recordedHashes.set(path, hash)
    if (!recordedHashes.size) return undefined
    const loose = new Set(recordedHashes.keys())
    if (!record.runtimeSources) return 'the recorded runtime sources are missing'
    const now = runtimeOf(current)
    if ('failure' in now) return `the runtime is outside the CHECK transpiler: ${now.failure}`
    const then = recordedRuntime(record)
    if ('failure' in then)
      return `the recorded runtime is outside the CHECK transpiler: ${then.failure}`

    const graphs = new Map<string, RecordedSource>()
    for (const call of record.calls)
      for (const graph of call.sources) graphs.set(JSON.stringify(graph), graph)
    const carried = new Set<string>()
    const roots: Item[] = []
    const pieces = new Map<RecordedSource, Item[]>()
    for (const graph of graphs.values()) {
      const items = piecesOf(graph)
      if ('error' in items) return `the carried generated sources do not parse: ${items.error}`
      pieces.set(graph, items)
      roots.push(...items)
      const paths = graph.flatMap((module) =>
        module.files.filter((file): file is string => typeof file === 'string'),
      )
      for (const path of paths) {
        carried.add(path)
        loose.delete(path)
      }
      // Without checks of its own a graph's runtime reaches the suite whole.
      if (!items.length) roots.push(...maintainedItems(then, paths))
    }
    // A maintained file carried outside any source graph may be used as text.
    for (const path of loose) {
      const text = now.texts.get(path)
      if (text === undefined || fingerprint(text) !== recordedHashes.get(path))
        return `runtime file ${path} changed`
      carried.add(path)
      roots.push(...maintainedItems(then, [path]))
    }

    const byName = (items: Item[]) => new Map(items.map((item) => [item.name, item]))
    const before = byName(maintainedItems(then, carried))
    const after = byName(maintainedItems(now, carried))
    const reached = new Set<Item>()
    const pending = [...roots]
    while (pending.length)
      for (const name of itemMentions(pending.pop()!)) {
        const item = before.get(name)
        if (item && !reached.has(item)) {
          reached.add(item)
          pending.push(item)
        }
      }
    const mentioned = new Set<string>()
    for (const item of [...roots, ...reached])
      for (const name of itemMentions(item)) mentioned.add(name)

    for (const item of reached) {
      const changed = after.get(item.name)
      if (!changed) return `${item.name} was removed`
      if (itemHash(changed) !== itemHash(item)) return `${item.name} changed`
    }
    const spelled = new Set([...mentioned].map(spelling))
    for (const [name, item] of after)
      if (!before.has(name)) {
        if (spelled.has(spelling(name))) return `${name} was added`
        if (isType(item) && lowercase(name)) return `type ${name} was added`
      }
    for (const [name, item] of before)
      if (!after.has(name) && isType(item) && lowercase(name)) return `type ${name} was removed`
    for (const graph of graphs.values()) {
      const local = pieces.get(graph)!
      const derived = facts(graphItems(graph, then, local), mentioned)
      const current = facts(graphItems(graph, now, local), mentioned)
      if (derived.contract !== current.contract) return 'the value contract of the runtime changed'
      // A type that comes to be held in vectors gains a copy helper that no reached code calls;
      // one that no longer is loses the helper that checks copying its vectors need.
      const lost = derived.vectors.find((name) => !current.vectors.includes(name))
      if (lost !== undefined) return `the runtime no longer holds ${lost} in vectors`
      if (notices(graph, then) !== notices(graph, now)) return 'a runtime file notice changed'
    }
    return undefined
  }

  const digest = (runtime: Runtime, graph: RecordedSource): string =>
    'failure' in runtime
      ? 'failure'
      : sha256(
          JSON.stringify(
            graph.map((module) => [
              module.name,
              module.dependencies,
              module.files.flatMap((file) =>
                typeof file === 'string'
                  ? [file, (runtime.files.get(file) ?? []).map(itemHash)]
                  : [],
              ),
            ]),
          ),
        )

  return {
    prepare() {
      const started = performance.now()
      const runtime = runtimeOf(current)
      return {
        milliseconds: performance.now() - started,
        stored,
        items: 'failure' in runtime ? 0 : [...runtime.files.values()].flat().length,
      }
    },
    change(record) {
      if (!judged.has(record)) judged.set(record, judge(record))
      return judged.get(record)
    },
    variants(record, call) {
      if (!record.runtimeSources) return []
      return call.sources
        .filter((graph) =>
          graph.some((module) => module.files.some((file) => typeof file === 'string')),
        )
        .map((graph) => ({
          key: sha256(
            JSON.stringify([
              call.entry,
              graph.map((module) => [
                module.name,
                module.dependencies,
                module.files.filter((file) => typeof file === 'string'),
              ]),
            ]),
          ),
          changed: digest(recordedRuntime(record), graph) !== digest(runtimeOf(current), graph),
        }))
    },
  }
}
