import { createHash } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Encoded } from './generation-codec.js'
import type { CarriedSource } from './generation-fingerprint.js'
import { moduleFiles } from './suite-graph.js'

// What one run of a suite saw: the state of every input that can change its result, and the
// generation calls it made, so a later tree can be compared with it without running the suite.
export const replayDirectory = 'artifacts/check-gate/replay'

// The state of a path when it was read: a file by its content, a directory by its entries, a
// tree (everything below a path a child process was given) by every file in it.
export type Observation = string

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

export const recordVersion = 2

export type SuiteRecord = {
  version: typeof recordVersion
  suite: string
  // Whether the run passed with every test of the suite selected.
  passed: boolean
  // The modules every run of the suite loads: the suite, the setup files and the configuration.
  roots: string[]
  // The content hashes of the tree's modules when the run started, by tree id.
  tree: string
  // Modules of the tree the run loaded, statically imported or not.
  loaded: string[]
  // Paths read outside recorded calls, with what was read.
  reads: Record<string, Observation>
  // Paths read inside recorded calls, with the entry modules whose calls read them.
  insideReads: Record<string, { observation: Observation; modules: string[] }>
  calls: RecordedCall[]
  // The maintained runtime sources the calls carried, stored by hash.
  runtimeSources?: string
  toolchain: Record<string, string>
}

export type PendingRecord = Omit<SuiteRecord, 'passed'> & { complete: boolean; problem?: string }

// Inputs of every run that no import or read in the run names: the package set and the settings
// Vitest's transform and the type checker apply.
export const globalInputs = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
]

export const recordName = (suite: string): string => suite.replaceAll('/', '__') + '.json'

// Paths of the tree a suite's result can depend on. Packages are fixed by the lockfile, and the
// replay records are this mechanism's own output.
export function repoPath(root: string, path: string): string | undefined {
  const relativePath = relative(root, path)
  if (!relativePath || relativePath.startsWith('..') || relativePath.startsWith(sep))
    return undefined
  const parts = relativePath.split(sep)
  if (parts[0] === 'node_modules' || parts[0] === '.git' || parts.includes('node_modules'))
    return undefined
  if (parts[0] === 'artifacts' && parts[1] === 'check-gate') return undefined
  return parts.join('/')
}

type Fs = Pick<typeof nodeFs, 'readFileSync' | 'readdirSync' | 'statSync' | 'lstatSync'>

const hash = (data: string | Uint8Array): string => createHash('sha1').update(data).digest('hex')

const treeSkipped = new Set(['node_modules', '.git', 'target'])

export function observe(path: string, fs: Fs = nodeFs, tree = false): Observation {
  let stat: nodeFs.Stats
  try {
    stat = fs.statSync(path)
  } catch {
    return 'missing'
  }
  if (stat.isFile()) return 'f:' + hash(fs.readFileSync(path))
  if (!stat.isDirectory()) return 'other'
  if (!tree) return 'd:' + hash(JSON.stringify(fs.readdirSync(path).map(String).sort()))
  const digest = createHash('sha1')
  const walk = (directory: string, prefix: string) => {
    for (const name of fs.readdirSync(directory).map(String).sort()) {
      if (treeSkipped.has(name)) continue
      const full = join(directory, name)
      const entry = fs.lstatSync(full)
      if (entry.isDirectory()) walk(full, prefix + name + '/')
      else if (entry.isFile()) digest.update(prefix + name).update(hash(fs.readFileSync(full)))
      else digest.update(prefix + name + ':other')
    }
  }
  walk(path, '')
  return 't:' + digest.digest('hex')
}

// Observations are keyed by kind and path, so a directory listed and the tree below it are kept apart.
export const readKey = (kind: 'path' | 'tree', path: string): string =>
  kind === 'tree' ? `tree:${path}` : path

export function observeKey(root: string, key: string, fs: Fs = nodeFs): Observation {
  return key.startsWith('tree:')
    ? observe(join(root, key.slice('tree:'.length)), fs, true)
    : observe(join(root, key), fs)
}

// The content hash of every module of the tree.
export function treeHashes(root: string, fs: Fs = nodeFs): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const path of moduleFiles(root)) hashes[path] = hash(fs.readFileSync(join(root, path)))
  return hashes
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
