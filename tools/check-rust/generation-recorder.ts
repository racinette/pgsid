import { AsyncLocalStorage } from 'node:async_hooks'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, vi } from 'vitest'
import { encode, UnrecordableValue } from './generation-codec.js'
import { entryKey, generationEntries } from './generation-entries.js'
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

// Records, while a suite runs, every input that can change its result: the generation calls it
// makes with their arguments and a fingerprint of what each returned, every path of the tree it
// reads outside those calls, and the modules it loads. Whether the run passed is added when the
// run ends.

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
  problems: string[]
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

const pathOf = (value: unknown, cwd = root): string | undefined => {
  if (typeof value === 'string') return resolve(cwd, value)
  if (value instanceof URL) return value.protocol === 'file:' ? fileURLToPath(value) : undefined
  if (Buffer.isBuffer(value)) return resolve(cwd, value.toString('utf8'))
  return undefined
}

function noteRead(state: RecorderState, value: unknown, kind: 'path' | 'tree' = 'path'): void {
  if (state.quiet) return
  const absolute = pathOf(value)
  const path = absolute && repoPath(root, absolute)
  if (!path) return
  const key = readKey(kind, path)
  const observation = quiet(state, () => observe(absolute, fs, kind === 'tree'))
  const context = state.context.getStore()
  if (context) {
    context.reads.set(key, observation)
    return
  }
  if (state.written.has(path)) return
  const previous = state.reads.get(key)
  if (previous === undefined) state.reads.set(key, observation)
  else if (previous !== observation) state.reads.set(key, 'unstable')
}

function noteWrite(state: RecorderState, value: unknown): void {
  const absolute = pathOf(value)
  const path = absolute && repoPath(root, absolute)
  if (path && !state.context.getStore()) state.written.add(path)
}

type Roles = { read?: number[]; write?: number[]; open?: true }

const fsRoles: Record<string, Roles> = {
  readFile: { read: [0] },
  readdir: { read: [0] },
  exists: { read: [0] },
  stat: { read: [0] },
  lstat: { read: [0] },
  access: { read: [0] },
  opendir: { read: [0] },
  readlink: { read: [0] },
  realpath: { read: [0] },
  createReadStream: { read: [0] },
  open: { open: true },
  writeFile: { write: [0] },
  appendFile: { write: [0] },
  mkdir: { write: [0] },
  rm: { write: [0] },
  rmdir: { write: [0] },
  unlink: { write: [0] },
  truncate: { write: [0] },
  createWriteStream: { write: [0] },
  copyFile: { read: [0], write: [1] },
  cp: { read: [0], write: [1] },
  rename: { write: [0, 1] },
  symlink: { read: [0], write: [1] },
  link: { read: [0], write: [1] },
}

const writesFlags = (flags: unknown): boolean =>
  typeof flags === 'string' ? /[wa+]/u.test(flags) : typeof flags === 'number' && (flags & 3) !== 0

function patch(
  target: Record<string, unknown>,
  name: string,
  wrap: (original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown,
): void {
  const original = target[name]
  if (typeof original !== 'function') return
  const wrapped = wrap(original as (...args: unknown[]) => unknown)
  // Properties such as `realpathSync.native` stay reachable through the wrapper.
  Object.assign(wrapped, original)
  const custom = (original as unknown as Record<symbol, unknown>)[promisify.custom]
  if (typeof custom === 'function')
    Object.defineProperty(wrapped, promisify.custom, {
      value: wrap(custom as (...args: unknown[]) => unknown),
    })
  target[name] = wrapped
}

// Existence checks the module runner makes while resolving an import: the modules it finds are
// in the import graph, which stands for them.
const probes = new Set(['exists', 'stat', 'lstat', 'access', 'realpath'])
const recorderFile = fileURLToPath(import.meta.url)
const resolvingModule = (): boolean => {
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  const caller = frames.find((frame) => !frame.includes(recorderFile) && !frame.includes('(node:'))
  return caller !== undefined && caller.includes('/node_modules/') && caller.includes('/vite-node')
}

function installHooks(current: () => RecorderState | undefined): void {
  const roleOf = (name: string): Roles | undefined => fsRoles[name.replace(/Sync$/u, '')]
  const observeArgs = (name: string, args: unknown[]) => {
    const state = current()
    const roles = roleOf(name)
    if (!state || !roles || state.quiet) return
    if (probes.has(name.replace(/Sync$/u, '')) && resolvingModule()) return
    if (roles.open) {
      if (writesFlags(args[1])) noteWrite(state, args[0])
      else noteRead(state, args[0])
      return
    }
    for (const index of roles.read ?? []) noteRead(state, args[index])
    for (const index of roles.write ?? []) noteWrite(state, args[index])
  }
  const fsTargets = [
    fs as unknown as Record<string, unknown>,
    fs.promises as unknown as Record<string, unknown>,
  ]
  for (const target of fsTargets)
    for (const name of Object.keys(target))
      if (roleOf(name))
        patch(
          target,
          name,
          (original) =>
            function (this: unknown, ...args: unknown[]) {
              observeArgs(name, args)
              return original.apply(this, args)
            },
        )
  // A child process reads whatever it is given, so every argument naming a path of the tree, and
  // a working directory inside it, stands for everything below that path.
  const observeCommand = (args: unknown[]) => {
    const state = current()
    if (!state || state.quiet) return
    const [command, list, options] = args
    const values = Array.isArray(list) ? list : []
    const settings = (Array.isArray(list) ? options : list) as { cwd?: unknown } | undefined
    const cwd = pathOf(settings?.cwd) ?? root
    const tokens = [command, ...values].flatMap((value) =>
      typeof value === 'string' ? value.split(/\s+/u) : [],
    )
    for (const token of tokens) {
      if (!token || token.startsWith('-')) continue
      const absolute = isAbsolute(token) ? token : resolve(cwd, token)
      if (repoPath(root, absolute) && quiet(state, () => fs.existsSync(absolute)))
        noteRead(state, absolute, 'tree')
    }
    if (cwd !== root && repoPath(root, cwd)) noteRead(state, cwd, 'tree')
  }
  for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork'])
    patch(
      childProcess as unknown as Record<string, unknown>,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          observeCommand(args)
          return original.apply(this, args)
        },
    )
  syncBuiltinESMExports()
}

// The maintained runtime sources as the recorded calls read them, read once per run.
let maintained: ReturnType<typeof maintainedRuntime> | undefined
const maintainedSources = (): ReturnType<typeof maintainedRuntime> =>
  (maintained ??= maintainedRuntime())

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
      if (/\.(?:ts|mts|cts|js|mjs|cjs|json)$/u.test(path) && !path.startsWith('artifacts/'))
        loaded.add(path)
      else noteRead(state, id)
    }
  }
  return [...loaded].sort()
}

if (suitePath?.startsWith('tests/sql-semantics/')) {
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
    problems: [],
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
        state.problems.push(`modules changed during the run: ${changed.join(', ')}`)
      const pattern = (worker?.config as { testNamePattern?: unknown } | undefined)?.testNamePattern
      if (pattern) state.problems.push('the run selected tests by name')
      // The manifests of the crates the carried runtime comes from stand as read.
      for (const crate of runtimeCrates(root, state.carried, fs))
        for (const name of ['Cargo.toml', 'Cargo.lock'])
          state.reads.set(`${crate}/${name}`, observe(join(root, crate, name)))
      const record: PendingRecord = {
        version: recordVersion,
        suite: state.suite,
        complete: state.problems.length === 0,
        ...(state.problems.length ? { problem: state.problems.join('; ') } : {}),
        roots: [
          state.suite,
          ...((worker?.config as { setupFiles?: string[] } | undefined)?.setupFiles ?? []).flatMap(
            (path) => repoPath(root, path) ?? [],
          ),
        ],
        tree: storeTree(store, startTree),
        loaded,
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
        ...(state.carried.size
          ? { runtimeSources: storeText(store, maintainedSources().text) }
          : {}),
        toolchain: toolchain(),
      }
      store.write(pending, JSON.stringify(record, null, 1) + '\n')
    })
  })
}
