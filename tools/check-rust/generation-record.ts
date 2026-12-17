import { createHash } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { dirname, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Encoded } from './generation-codec.js'
import type { CarriedSource } from './generation-fingerprint.js'
import { observe, type Observation } from './process-reads.js'
import { moduleFiles } from './tree-modules.js'

export { observe, readKey, repoPath, type Observation } from './process-reads.js'

// What one run of a suite saw: the state of every input that can change its result, and the
// generation calls it made, so a later tree can be compared with it without running the suite.
export const replayDirectory = 'artifacts/check-gate/replay'

// A file of a source graph a call carried: a maintained file by its path, any other file by the
// hash its text is stored under.
export type RecordedFile = string | { path: string; blob: string }

export type RecordedSource = { name: string; dependencies: string[]; files: RecordedFile[] }[]

export type RecordedCall = {
  entry: string
  // The encoded arguments, stored by hash; absent when they could not be recorded.
  args?: string
  fingerprint?: string
  // Why the call could not be recorded; its code is then treated like the suite's own.
  opaque?: string
  // Runtime files the call carries as the maintained sources had them, by content hash. The
  // fingerprint stands for them by path, so a change to one is judged by what `sources` reach.
  runtime: Record<string, string>
  // Every source graph the call took or returned.
  sources: RecordedSource[]
}

export const recordVersion = 5

export type SuiteRecord = {
  version: typeof recordVersion
  suite: string
  // Whether the run passed with every test of the suite selected.
  passed: boolean
  // Why the run's inputs could not all be recorded, when they could not.
  problem?: string
  // The modules every run of the suite loads: the suite, the setup files and the configuration.
  roots: string[]
  // The content hashes of the tree's modules when the run started, by tree id.
  tree: string
  // Modules of the tree the run loaded, statically imported or not.
  loaded: string[]
  // Modules of the tree a process or thread the run started was given, which load what they import
  // outside the run's watch.
  processModules: string[]
  // Paths read outside recorded calls, with what was read.
  reads: Record<string, Observation>
  // Paths read inside recorded calls, with the entry modules whose calls read them.
  insideReads: Record<string, { observation: Observation; modules: string[] }>
  calls: RecordedCall[]
  // The entry points whose calls the run recorded, as module#name.
  entries: string[]
  // The maintained runtime sources the calls carried, stored by hash.
  runtimeSources?: string
  toolchain: Record<string, string>
}

export type PendingRecord = Omit<SuiteRecord, 'passed'> & { complete: boolean }

// Inputs of every run that no import or read in the run names: the package set and the settings
// Vitest's transform and the type checker apply.
export const globalInputs = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
]

export const recordName = (suite: string): string => suite.replaceAll('/', '__') + '.json'

type Fs = Pick<typeof nodeFs, 'readFileSync' | 'readdirSync' | 'statSync' | 'lstatSync'>

const hash = (data: string | Uint8Array): string => createHash('sha1').update(data).digest('hex')

export function observeKey(root: string, key: string, fs: Fs = nodeFs): Observation {
  return key.startsWith('tree:')
    ? observe(join(root, key.slice('tree:'.length)), fs, true)
    : observe(join(root, key), fs)
}

// Observes a path as `observe` does, for paths read many times in one process. A path read again is
// hashed again unless its identity, size and times are as they were: a write sets the change time to
// the clock's time. An observation is kept only for a path last changed a second or more before it
// was read, so a write that keeps the change time would have to set the clock back by that much.
export function pathObserver(
  fs: Fs = nodeFs,
  clock: () => number = Date.now,
): (path: string) => Observation {
  const observed = new Map<string, { signature: string; observation: Observation }>()
  const settled = 1_000_000_000n
  return (path) => {
    const now = BigInt(clock()) * 1_000_000n
    let stat: nodeFs.BigIntStats
    try {
      stat = fs.statSync(path, { bigint: true })
    } catch {
      return 'missing'
    }
    const signature = `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
    const known = observed.get(path)
    if (known?.signature === signature) return known.observation
    const observation = observe(path, fs)
    if (stat.ctimeNs + settled <= now && stat.mtimeNs + settled <= now)
      observed.set(path, { signature, observation })
    else observed.delete(path)
    return observation
  }
}

// The content hash of every module of the tree.
export function treeHashes(root: string, fs: Fs = nodeFs): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const path of moduleFiles(root)) hashes[path] = hash(fs.readFileSync(join(root, path)))
  return hashes
}

// Like `treeHashes`, reusing the hash of each module whose identity, size and times have not
// changed since a settled read (see `pathObserver`), for repeated checks in one process.
export function treeHasher(
  root: string,
  fs: Fs = nodeFs,
  clock: () => number = Date.now,
  files: (directory: string) => string[] = moduleFiles,
): () => Record<string, string> {
  const observed = new Map<string, { signature: string; digest: string }>()
  const settled = 1_000_000_000n
  return () => {
    const now = BigInt(clock()) * 1_000_000n
    const hashes: Record<string, string> = {}
    const present = new Set<string>()
    for (const path of files(root)) {
      present.add(path)
      const full = join(root, path)
      const stat = fs.statSync(full, { bigint: true })
      const signature = `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
      const known = observed.get(path)
      if (known?.signature === signature) {
        hashes[path] = known.digest
        continue
      }
      const digest = hash(fs.readFileSync(full))
      if (stat.ctimeNs + settled <= now && stat.mtimeNs + settled <= now)
        observed.set(path, { signature, digest })
      else observed.delete(path)
      hashes[path] = digest
    }
    for (const path of observed.keys()) if (!present.has(path)) observed.delete(path)
    return hashes
  }
}

// Under this key a run's reporter hands its suites the id of the tree the run started with.
export const treeContextKey = 'pgsidGenerationTree'

declare module 'vitest' {
  export interface ProvidedContext {
    pgsidGenerationTree: string
  }
}

export const treeId = (hashes: Record<string, string>): string =>
  createHash('sha256').update(JSON.stringify(hashes)).digest('hex')

export type Store = {
  root: string
  read(path: string): Buffer | undefined
  write(path: string, data: string | Buffer): void
  remove(path: string): void
}

export const fileStore = (root: string, fs = nodeFs): Store => ({
  root,
  read(path) {
    try {
      return fs.readFileSync(join(root, replayDirectory, path))
    } catch {
      return undefined
    }
  },
  write(path, data) {
    const target = join(root, replayDirectory, path)
    fs.mkdirSync(join(target, '..'), { recursive: true })
    const partial = `${target}.${process.pid}`
    fs.writeFileSync(partial, data)
    fs.renameSync(partial, target)
  },
  remove(path) {
    fs.rmSync(join(root, replayDirectory, path), { force: true })
  },
})

// A store whose writes wait for `flush`, so that a run writes what it recorded once it ends.
export function deferredStore(store: Store): Store & { flush(): void } {
  const pending = new Map<string, string | Buffer>()
  return {
    root: store.root,
    read: (path) => {
      const data = pending.get(path)
      return data === undefined ? store.read(path) : Buffer.from(data)
    },
    write: (path, data) => void pending.set(path, data),
    remove: (path) => {
      pending.delete(path)
      store.remove(path)
    },
    flush: () => {
      for (const [path, data] of pending) store.write(path, data)
      pending.clear()
    },
  }
}

const storedBlobs = new Set<string>()

export const storeBlob = (store: Store, key: string, text: string): void => {
  const path = `blobs/${key}.gz`
  if (storedBlobs.has(store.root + path)) return
  if (store.read(path) === undefined) store.write(path, gzipSync(text))
  storedBlobs.add(store.root + path)
}

export const loadBlob = (store: Store, key: string): string => {
  const data = store.read(`blobs/${key}.gz`)
  if (data === undefined) throw new Error(`Missing replay blob ${key}`)
  return gunzipSync(data).toString('utf8')
}

export const storeText = (store: Store, text: string): string => {
  const key = createHash('sha256').update(text).digest('hex')
  storeBlob(store, key, text)
  return key
}

export const storeEncoded = (store: Store, encoded: Encoded): string =>
  storeText(store, JSON.stringify(encoded))

export const storeSources = (store: Store, sources: CarriedSource[]): RecordedSource[] =>
  sources.map((graph) =>
    graph.map((module) => ({
      ...module,
      files: module.files.map((file) =>
        typeof file === 'string' ? file : { path: file.path, blob: storeText(store, file.text) },
      ),
    })),
  )

// The directories of the crates that hold the given files: for each file, the nearest directory
// above it with a manifest.
export function runtimeCrates(root: string, paths: Iterable<string>, fs: Fs = nodeFs): Set<string> {
  const crates = new Set<string>()
  for (const path of paths)
    for (let directory = dirname(path); directory !== '.'; directory = dirname(directory))
      if (fs.statSync(join(root, directory, 'Cargo.toml'), { throwIfNoEntry: false })?.isFile()) {
        crates.add(directory)
        break
      }
  return crates
}

export const storeTree = (store: Store, hashes: Record<string, string>): string => {
  const id = treeId(hashes)
  if (store.read(`trees/${id}.json`) === undefined)
    store.write(`trees/${id}.json`, JSON.stringify(hashes))
  return id
}

export const loadTree = (store: Store, id: string): Record<string, string> | undefined => {
  const data = store.read(`trees/${id}.json`)
  return data === undefined
    ? undefined
    : (JSON.parse(data.toString('utf8')) as Record<string, string>)
}

// A record of another version holds what that version compared, so it stands for no record.
export const loadRecord = (store: Store, suite: string): SuiteRecord | undefined => {
  const data = store.read(`records/${recordName(suite)}`)
  if (data === undefined) return undefined
  const record = JSON.parse(data.toString('utf8')) as { version?: unknown }
  return record.version === recordVersion ? (record as SuiteRecord) : undefined
}
