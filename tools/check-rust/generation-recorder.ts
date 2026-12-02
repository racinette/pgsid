import { AsyncLocalStorage } from 'node:async_hooks'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, vi } from 'vitest'
import { encode, UnrecordableValue } from './generation-codec.js'
import { entryKey, generationEntries, generationEntryKeys } from './generation-entries.js'
import { callFingerprint, maintainedRuntime } from './generation-fingerprint.js'
import {
  fileStore,
  globalInputs,
  observe,
  readKey,
  recordName,
  recordVersion,
  repoPath,
  runtimeCrates,
  storeBlob,
  storeEncoded,
  storeSources,
  storeText,
  storeTree,
  treeHashes,
  type Observation,
  type PendingRecord,
  type RecordedCall,
} from './generation-record.js'
import {
  tracedEnvironment,
  watchFiles,
  watchLaunches,
  type FileAccess,
  type Launch,
  type TraceLine,
} from './process-reads.js'
import { isModulePath } from './tree-modules.js'

// Records, while a suite runs, every input that can change its result: the generation calls it
// makes with their arguments and a fingerprint of what each returned, every path of the tree it
// or a process it starts reads outside those calls, and the modules it loads. Whether the run
// passed is added when the run ends.

type CallContext = { module: string; reads: Map<string, Observation> }

type RecorderState = {
  suite: string
  context: AsyncLocalStorage<CallContext>
  // Depth of the recorder's own work, whose reads are no input of the suite.
  quiet: number
  reads: Map<string, Observation>
  written: Set<string>
  insideReads: Map<string, { observation: Observation; modules: Set<string> }>
  calls: RecordedCall[]
  seen: Set<string>
  // Maintained runtime files the calls carried.
  carried: Set<string>
  processModules: Set<string>
  // Where the processes and threads the run starts append what they read, once one is started.
  traces?: string
  problems: Set<string>
  // Whether code of the run used the SQL parser's synchronous functions before its module was
  // loaded: they then fail, and a cache can keep the failure for every later call.
  unloadedParse: boolean
}

const stateKey = Symbol.for('pgsid.generationRecorder')
const shared = globalThis as unknown as { [stateKey]?: { state?: RecorderState } }
const root = process.cwd()
const store = fileStore(root)

const worker = (
  globalThis as { __vitest_worker__?: { filepath?: string; config?: Record<string, unknown> } }
).__vitest_worker__
const suitePath = worker?.filepath ? repoPath(root, worker.filepath) : undefined

const quiet = <T>(state: RecorderState, run: () => T): T => {
  state.quiet++
  try {
    return run()
  } finally {
    state.quiet--
  }
}

function noteRead(state: RecorderState, absolute: string, kind: 'path' | 'tree' = 'path'): void {
  if (state.quiet) return
  const path = repoPath(root, absolute)
  if (!path) return
  const key = readKey(kind, path)
  const observation = quiet(state, () => observe(absolute, fs, kind === 'tree'))
  const context = state.context.getStore()
  if (context) {
    context.reads.set(key, observation)
    return
  }
  if (state.written.has(path)) return
  noteObservation(state, key, observation)
}

function noteObservation(state: RecorderState, key: string, observation: Observation): void {
  const previous = state.reads.get(key)
  if (previous === undefined) state.reads.set(key, observation)
  else if (previous !== observation) state.reads.set(key, 'unstable')
}

// A process reads the paths of the tree it is given, and a module given to it loads what it
// imports; a process a package starts reads what the package hands it, which nothing records.
function noteLaunch(state: RecorderState, launch: Launch, observed: boolean): void {
  if (launch.package)
    state.problems.add(
      'a package started a process or thread, whose reads its arguments do not name',
    )
  for (const absolute of launch.paths) {
    const path = repoPath(root, absolute)
    if (path === undefined) continue
    if (isModulePath(path)) state.processModules.add(path)
    if (!observed) noteRead(state, absolute, 'tree')
  }
  // Below the tree's root, a working directory is given as a path is.
  if (!observed) noteRead(state, launch.cwd, 'tree')
}

// Existence checks the module runner makes while resolving an import: the modules it finds are
// in the import graph, which stands for them.
const probes = new Set(['exists', 'stat', 'lstat', 'access', 'realpath'])
const recorderFile = fileURLToPath(import.meta.url)
const resolvingModule = (): boolean => {
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  const caller = frames.find(
    (frame) =>
      !frame.includes(recorderFile) &&
      !frame.includes('/process-reads.ts') &&
      !frame.includes('(node:'),
  )
  return caller !== undefined && caller.includes('/node_modules/') && caller.includes('/vite-node')
}

function installHooks(current: () => RecorderState | undefined): void {
  watchFiles((access: FileAccess, name: string) => {
    const state = current()
    if (!state || state.quiet) return
    if (access.kind === 'pattern') {
      if (access.cwd === root || repoPath(root, access.cwd))
        state.problems.add('the run listed the tree by a pattern')
      return
    }
    if (probes.has(name) && resolvingModule()) return
    if (access.kind === 'write') {
      const path = repoPath(root, access.path)
      if (path && !state.context.getStore()) state.written.add(path)
    } else noteRead(state, access.path, access.tree ? 'tree' : 'path')
  })
  watchLaunches(
    (launch) => {
      const state = current()
      if (state && !state.quiet) noteLaunch(state, launch, false)
    },
    (env) => {
      const state = current()!
      state.traces ??= quiet(state, () => fs.mkdtempSync(join(tmpdir(), 'pgsid-process-reads-')))
      return tracedEnvironment(env, [{ root, directory: state.traces }])
    },
    [recorderFile],
  )
}

// What the processes and threads the run started appended to their trace files.
function collectTraces(state: RecorderState): void {
  if (!state.traces) return
  for (const name of fs.readdirSync(state.traces))
    for (const text of fs.readFileSync(join(state.traces, name), 'utf8').split('\n')) {
      if (!text) continue
      let line: TraceLine
      try {
        line = JSON.parse(text) as TraceLine
      } catch {
        // A process killed while appending leaves its last line cut short.
        state.problems.add('a process left its trace cut short')
        continue
      }
      if ('read' in line) noteObservation(state, line.read, line.observation)
      else if ('launch' in line) noteLaunch(state, line.launch, true)
      else state.problems.add(`a process started by the run: ${line.unfollowed}`)
    }
  fs.rmSync(state.traces, { recursive: true, force: true })
}

// The maintained runtime sources as the recorded calls read them, read once per run.
let maintained: ReturnType<typeof maintainedRuntime> | undefined
const maintainedSources = (): ReturnType<typeof maintainedRuntime> =>
  (maintained ??= maintainedRuntime())

// The SQL parser's synchronous functions work only once its module has been loaded, which an
// asynchronous parse or an explicit load does once per process. A replay runs with it loaded.
let parserModule: Record<string, unknown> | undefined
let parserReady = false
const parserLoaded = (): boolean => {
  if (!parserReady && parserModule)
    try {
      ;(parserModule['parseSync'] as (query: string) => unknown)('SELECT 1')
      parserReady = true
    } catch {
      // Not loaded yet.
    }
  return parserReady
}

const failure = (error: unknown): string =>
  error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error)

function recordCall(
  state: RecorderState,
  module: string,
  name: string,
  shape: ((output: unknown) => unknown) | undefined,
  original: (...args: unknown[]) => unknown,
  self: unknown,
  args: unknown[],
): unknown {
  const entry = entryKey(module, name)
  let argsKey: string | undefined
  let opaque: string | undefined
  try {
    argsKey = quiet(state, () =>
      storeEncoded(store, encode(args, { blob: (key, text) => storeBlob(store, key, text) })),
    )
  } catch (error) {
    // Recording never changes what the call does: a value it cannot keep leaves the call opaque.
    opaque = `arguments: ${failure(error)}`
  }
  const context: CallContext = { module, reads: new Map() }
  const parserBefore = parserLoaded()
  const finish = (outcome: { value: unknown } | { thrown: unknown }) => {
    for (const [key, observation] of context.reads) {
      const known = state.insideReads.get(key)
      if (!known) state.insideReads.set(key, { observation, modules: new Set([module]) })
      else {
        known.modules.add(module)
        if (known.observation !== observation) known.observation = 'unstable'
      }
    }
    let call: RecordedCall
    // A call that used the parser before its module was loaded, or after an earlier such use
    // whose failure a cache may keep, ran in a state no replay has; one that loaded the module
    // changed what later code of the run sees.
    if (state.unloadedParse) opaque ??= 'the SQL parser was used before its module was loaded'
    else if (!parserBefore && parserLoaded()) opaque ??= 'the call loaded the SQL parser'
    try {
      if (opaque) throw new UnrecordableValue(opaque)
      const shaped = 'value' in outcome && shape ? { value: shape(outcome.value) } : outcome
      const result = quiet(state, () => callFingerprint(args, shaped, maintainedSources().files))
      const sources = quiet(state, () => storeSources(store, result.sources))
      call = { entry, args: argsKey, ...result, sources }
      for (const path of Object.keys(result.runtime)) state.carried.add(path)
    } catch (error) {
      call = { entry, opaque: failure(error), runtime: {}, sources: [] }
    }
    const key = JSON.stringify([call.entry, call.args, call.fingerprint, call.opaque])
    if (!state.seen.has(key)) {
      state.seen.add(key)
      state.calls.push(call)
    }
  }
  let result: unknown
  try {
    result = state.context.run(context, () => original.apply(self, args))
  } catch (error) {
    finish({ thrown: error })
    throw error
  }
  if (result instanceof Promise)
    return result.then(
      (value: unknown) => {
        finish({ value })
        return value
      },
      (error: unknown) => {
        finish({ thrown: error })
        throw error
      },
    )
  finish({ value: result })
  return result
}

function toolchain(): Record<string, string> {
  const version = (command: string, args: string[]) => {
    try {
      return childProcess.execFileSync(command, args, { encoding: 'utf8' }).trim()
    } catch {
      return 'unavailable'
    }
  }
  return {
    node: process.version,
    rustc: version('rustc', ['--version']),
    go: version('go', ['version']),
  }
}

function loadedModules(state: RecorderState): string[] {
  const loaded = new Set<string>()
  const cache = (worker as { moduleCache?: Map<string, unknown> } | undefined)?.moduleCache
  for (const id of cache?.keys() ?? []) {
    const path = id.startsWith('/') ? repoPath(root, id.split('?')[0]!) : undefined
    if (path && quiet(state, () => fs.existsSync(join(root, path)))) loaded.add(path)
  }
  // Modules loaded through `require` are read by Node's loader, past the file system hooks.
  for (const id of Object.keys(createRequire(import.meta.url).cache)) {
    const path = repoPath(root, id)
    if (path) {
      if (isModulePath(path)) loaded.add(path)
      else noteRead(state, id)
    }
  }
  return [...loaded].sort()
}

if (suitePath) {
  const state: RecorderState = {
    suite: suitePath,
    context: new AsyncLocalStorage(),
    quiet: 0,
    reads: new Map(),
    written: new Set(),
    insideReads: new Map(),
    calls: [],
    seen: new Set(),
    carried: new Set(),
    processModules: new Set(),
    problems: new Set(),
    unloadedParse: false,
  }
  const holder = (shared[stateKey] ??= {})
  if (!holder.state) {
    holder.state = state
    installHooks(() => holder.state)
  }
  holder.state = state
  const pending = `pending/${recordName(state.suite)}`
  const final = `records/${recordName(state.suite)}`
  const startTree = quiet(state, () => {
    store.remove(final)
    store.remove(pending)
    for (const path of globalInputs) state.reads.set(path, observe(join(root, path)))
    return treeHashes(root)
  })
  vi.doMock('libpg-query', async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>()
    parserModule = original
    const mocked: Record<string, unknown> = { ...original }
    for (const [name, fn] of Object.entries(original))
      if (name.endsWith('Sync') && typeof fn === 'function')
        mocked[name] = function (this: unknown, ...args: unknown[]) {
          if (holder.state && !parserLoaded()) holder.state.unloadedParse = true
          return (fn as (...a: unknown[]) => unknown).apply(this, args)
        }
    return mocked
  })
  for (const entry of generationEntries)
    vi.doMock(join(root, entry.module), async (importOriginal) => {
      const original = await importOriginal<Record<string, unknown>>()
      const mocked: Record<string, unknown> = { ...original }
      for (const name of entry.names) {
        const fn = original[name]
        if (typeof fn !== 'function') throw new Error(`${entry.module} has no function ${name}`)
        mocked[name] = function (this: unknown, ...args: unknown[]) {
          if (state.context.getStore() || state.quiet)
            return (fn as (...a: unknown[]) => unknown).apply(this, args)
          return recordCall(state, entry.module, name, entry.shape, fn as never, this, args)
        }
      }
      return mocked
    })
  afterAll(() => {
    const loaded = loadedModules(state)
    quiet(state, () => {
      const endTree = treeHashes(root)
      const changed = Object.keys({ ...startTree, ...endTree }).filter(
        (path) => startTree[path] !== endTree[path],
      )
      if (changed.length)
        state.problems.add(`modules changed during the run: ${changed.join(', ')}`)
      const pattern = (worker?.config as { testNamePattern?: unknown } | undefined)?.testNamePattern
      if (pattern) state.problems.add('the run selected tests by name')
      const tools = toolchain()
      collectTraces(state)
      // The manifests of the crates the carried runtime comes from stand as read.
      for (const crate of runtimeCrates(root, state.carried, fs))
        for (const name of ['Cargo.toml', 'Cargo.lock'])
          state.reads.set(`${crate}/${name}`, observe(join(root, crate, name)))
      const record: PendingRecord = {
        version: recordVersion,
        suite: state.suite,
        complete: state.problems.size === 0,
        ...(state.problems.size ? { problem: [...state.problems].join('; ') } : {}),
        roots: [
          state.suite,
          ...((worker?.config as { setupFiles?: string[] } | undefined)?.setupFiles ?? []).flatMap(
            (path) => repoPath(root, path) ?? [],
          ),
        ],
        tree: storeTree(store, startTree),
        loaded,
        processModules: [...state.processModules].sort(),
        reads: Object.fromEntries([...state.reads].sort()),
        insideReads: Object.fromEntries(
          [...state.insideReads]
            .sort()
            .map(([key, read]) => [
              key,
              { observation: read.observation, modules: [...read.modules].sort() },
            ]),
        ),
        calls: state.calls,
        entries: [...generationEntryKeys],
        ...(state.carried.size
          ? { runtimeSources: storeText(store, maintainedSources().text) }
          : {}),
        toolchain: tools,
      }
      store.write(pending, JSON.stringify(record, null, 1) + '\n')
    })
  })
}
