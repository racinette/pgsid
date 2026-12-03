import { createHash } from 'node:crypto'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import * as nodeModule from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import workerThreads from 'node:worker_threads'

// What a process reads of the repository's tree, watched through the file system functions, the
// functions that start processes and threads, and the module loader. A suite's run watches
// itself; every process and thread it starts is started with this module preloaded, and appends
// what it reads to a file of the run's trace directory, which the run collects. Node loads the
// module itself in those processes, compiled to JavaScript, so it imports nothing but Node's own
// modules there.

// The state of a path when it was read: a file by its content, a directory by its entries, a
// tree (everything below a path a child process was given) by every file in it.
export type Observation = string

type Fs = Pick<typeof fs, 'readFileSync' | 'readdirSync' | 'statSync' | 'lstatSync'>

// Paths of the tree a suite's result can depend on. Packages are fixed by the lockfile, and the
// replay records are the selection's own output.
export function repoPath(root: string, path: string): string | undefined {
  const relativePath = relative(root, path)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) return undefined
  const parts = relativePath.split(sep)
  if (parts[0] === '.git' || parts.includes('node_modules')) return undefined
  if (parts[0] === 'artifacts' && parts[1] === 'check-gate') return undefined
  return parts.join('/')
}

const hash = (data: string | Uint8Array): string => createHash('sha1').update(data).digest('hex')

const treeSkipped = new Set(['node_modules', '.git', 'target'])

export function observe(path: string, files: Fs = fs, tree = false): Observation {
  let stat: fs.Stats
  try {
    stat = files.statSync(path)
  } catch {
    return 'missing'
  }
  if (stat.isFile()) return 'f:' + hash(files.readFileSync(path))
  if (!stat.isDirectory()) return 'other'
  if (!tree) return 'd:' + hash(JSON.stringify(files.readdirSync(path).map(String).sort()))
  const digest = createHash('sha1')
  const walk = (directory: string, prefix: string) => {
    for (const name of files.readdirSync(directory).map(String).sort()) {
      if (treeSkipped.has(name)) continue
      const full = join(directory, name)
      const entry = files.lstatSync(full)
      if (entry.isDirectory()) walk(full, prefix + name + '/')
      else if (entry.isFile()) digest.update(prefix + name).update(hash(files.readFileSync(full)))
      else digest.update(prefix + name + ':other')
    }
  }
  walk(path, '')
  return 't:' + digest.digest('hex')
}

// Observations are keyed by kind and path, so a directory listed and the tree below it are kept apart.
export const readKey = (kind: 'path' | 'tree', path: string): string =>
  kind === 'tree' ? `tree:${path}` : path

export const pathOf = (value: unknown, cwd: string): string | undefined => {
  if (typeof value === 'string') return resolve(cwd, value)
  if (value instanceof URL) return value.protocol === 'file:' ? fileURLToPath(value) : undefined
  if (Buffer.isBuffer(value)) return resolve(cwd, value.toString('utf8'))
  return undefined
}

// How a file system function treats its arguments: the positions of the paths it reads and
// writes. A listing reads the tree below its path when asked to recurse; a pattern names no path.
type Roles = { read?: number[]; write?: number[]; open?: true; listing?: true; pattern?: true }

const fsRoles: Record<string, Roles> = {
  readFile: { read: [0] },
  readdir: { read: [0], listing: true },
  exists: { read: [0] },
  stat: { read: [0] },
  lstat: { read: [0] },
  access: { read: [0] },
  opendir: { read: [0], listing: true },
  readlink: { read: [0] },
  realpath: { read: [0] },
  createReadStream: { read: [0] },
  openAsBlob: { read: [0] },
  glob: { pattern: true },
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

// Captured before any watch replaces them, so that watching never watches itself.
const { readFileSync, renameSync, statSync, writeFileSync } = fs
export const { execFile: unwatchedExecFile } = childProcess

const writesFlags = (flags: unknown): boolean =>
  typeof flags === 'string' ? /[wa+]/u.test(flags) : typeof flags === 'number' && (flags & 3) !== 0

type Callable = (...args: unknown[]) => unknown

function patch(
  target: Record<string, unknown>,
  name: string,
  wrap: (original: Callable) => Callable,
): void {
  const original = target[name]
  if (typeof original !== 'function') return
  const wrapped = wrap(original as Callable)
  // Properties such as `realpathSync.native` stay reachable through the wrapper.
  Object.assign(wrapped, original)
  const custom = (original as unknown as Record<symbol, unknown>)[promisify.custom]
  if (typeof custom === 'function')
    Object.defineProperty(wrapped, promisify.custom, { value: wrap(custom as Callable) })
  target[name] = wrapped
}

// One use of the file system: a path read (a tree when listed recursively) or written, or a
// listing by pattern below a directory, which names no path a record could compare.
export type FileAccess =
  | { kind: 'read'; path: string; tree: boolean }
  | { kind: 'write'; path: string }
  | { kind: 'pattern'; cwd: string }

const recursive = (options: unknown): boolean =>
  typeof options === 'object' &&
  options !== null &&
  (options as { recursive?: unknown }).recursive === true

// Reports every use of the file system before it happens, with the function's name without its
// synchronous suffix.
export function watchFiles(note: (access: FileAccess, name: string) => void): void {
  const roleOf = (name: string): Roles | undefined => fsRoles[name.replace(/Sync$/u, '')]
  const observeArgs = (name: string, args: unknown[]) => {
    const base = name.replace(/Sync$/u, '')
    const roles = roleOf(name)!
    const cwd = process.cwd()
    if (roles.pattern) {
      const given = (args[1] as { cwd?: unknown } | undefined)?.cwd
      note({ kind: 'pattern', cwd: pathOf(given, cwd) ?? cwd }, base)
      return
    }
    if (roles.open) {
      const path = pathOf(args[0], cwd)
      if (path)
        note(
          writesFlags(args[1]) ? { kind: 'write', path } : { kind: 'read', path, tree: false },
          base,
        )
      return
    }
    for (const index of roles.read ?? []) {
      const path = pathOf(args[index], cwd)
      if (path) note({ kind: 'read', path, tree: !!roles.listing && recursive(args[1]) }, base)
    }
    for (const index of roles.write ?? []) {
      const path = pathOf(args[index], cwd)
      if (path) note({ kind: 'write', path }, base)
    }
  }
  for (const target of [
    fs as unknown as Record<string, unknown>,
    fs.promises as unknown as Record<string, unknown>,
  ])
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
  syncBuiltinESMExports()
}

// A process or thread started: the existing paths its arguments name and its working directory,
// by absolute path, and whether code of a package started it. A package hands the process its
// work by whatever means it likes, so what that process reads is not named by its arguments.
export type Launch = { paths: string[]; cwd: string; package: boolean }

const ownFile = fileURLToPath(import.meta.url)

// Whether, in a call's stack, the first caller outside this module, the skipped files and Node's
// own modules is code of a package.
export const startedByPackage = (stack: string, skipped: readonly string[]): boolean => {
  const frames = stack.split('\n').slice(1)
  const caller = frames.find(
    (frame) =>
      !frame.includes(ownFile) &&
      !skipped.some((file) => frame.includes(file)) &&
      !frame.includes('(node:') &&
      !frame.trim().startsWith('at node:'),
  )
  return caller !== undefined && caller.includes('/node_modules/')
}

// Whether a call's stack, or the process it runs in, serves a module load: a loader's hooks
// transform the text of the module being loaded, which the load itself reads, so a process or
// thread they start serves that load, and so does every one that process starts.
const loaderFrames = [
  'node:internal/modules/customization_hooks',
  'node:internal/modules/esm/hooks',
]
const loadVariable = 'PGSID_PROCESS_READS_LOAD'
export const servesLoad = (stack: string, env: Record<string, string | undefined>): boolean =>
  env[loadVariable] === '1' || loaderFrames.some((frame) => stack.includes(frame))

const callStack = (): string => {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = Infinity
  try {
    return new Error().stack ?? ''
  } finally {
    Error.stackTraceLimit = limit
  }
}

// The variable a started process finds its trace settings in: for each run watching it, the
// tree's root and the directory its reads are appended to. A run started inside a watched run
// adds its own, so both see what the processes it starts read.
export const traceVariable = 'PGSID_PROCESS_READS'
export type TraceSettings = { root: string; directory: string }

// Node loads a preload written in TypeScript by stripping its types, which also makes it report
// deprecations of packages it otherwise passes over, so a started process is given this module as
// JavaScript, compiled once per content.
let preloadUrl: string | undefined
const preload = (): string => {
  if (preloadUrl === undefined) {
    if (!ownFile.endsWith('.ts')) preloadUrl = pathToFileURL(ownFile).href
    else {
      const ts = createRequire(import.meta.url)('typescript') as typeof import('typescript')
      const output = ts.transpileModule(readFileSync(ownFile, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      const file = join(tmpdir(), `pgsid-process-reads-${hash(output)}.mjs`)
      if (!exists(file)) {
        writeFileSync(`${file}.${process.pid}`, output)
        renameSync(`${file}.${process.pid}`, file)
      }
      preloadUrl = pathToFileURL(file).href
    }
  }
  return `--import=${preloadUrl}`
}

const settingsIn = (env: Record<string, string | undefined>): TraceSettings[] =>
  env[traceVariable] ? (JSON.parse(env[traceVariable]) as TraceSettings[]) : []

// The environment a process is started with: the given one, with this module preloaded and the
// given runs' trace settings added.
export function tracedEnvironment(
  env: Record<string, string | undefined>,
  settings: readonly TraceSettings[],
): Record<string, string | undefined> {
  const all = settingsIn(env)
  for (const entry of settings)
    if (!all.some((known) => known.directory === entry.directory)) all.push(entry)
  const options = env['NODE_OPTIONS'] ?? ''
  return {
    ...env,
    NODE_OPTIONS: options.includes(preload())
      ? options
      : [options, preload()].filter(Boolean).join(' '),
    [traceVariable]: JSON.stringify(all),
  }
}

// The candidate paths of an argument: the argument, each word of it, and the value of an option
// given as `--name=value`.
export const candidatePaths = (value: string): string[] =>
  value.split(/\s+/u).flatMap((word) => {
    if (!word) return []
    const option = word.startsWith('-')
    const text = option ? word.slice(word.indexOf('=') + 1) : word
    if (option && !word.includes('=')) return []
    if (!text.startsWith('file:')) return [text]
    try {
      return [fileURLToPath(text)]
    } catch {
      return []
    }
  })

// Whether a candidate path names something; a word that cannot be a path names nothing.
const exists = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    return false
  }
}

const processFunctions = [
  'execFile',
  'execFileSync',
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'fork',
] as const

// Reports every process and thread started, before it starts, and starts it with this module
// preloaded and the environment `environment` makes of the one it would have had. `skipped`
// names files whose frames are passed over when telling who started a process.
export function watchLaunches(
  note: (launch: Launch) => void,
  environment: (env: Record<string, string | undefined>) => Record<string, string | undefined>,
  skipped: readonly string[] = [],
): void {
  // A launch, and the environment changes the process it starts inherits.
  const launchOf = (values: unknown[], cwd: string): [Launch, Record<string, string>] => {
    const stack = callStack()
    const load = servesLoad(stack, process.env)
    const paths: string[] = []
    for (const value of values)
      if (typeof value === 'string')
        for (const candidate of candidatePaths(value)) {
          const absolute = isAbsolute(candidate) ? candidate : resolve(cwd, candidate)
          if (exists(absolute)) paths.push(absolute)
        }
    return [
      { paths, cwd, package: !load && startedByPackage(stack, skipped) },
      load ? { [loadVariable]: '1' } : {},
    ]
  }
  for (const name of processFunctions)
    patch(
      childProcess as unknown as Record<string, unknown>,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          const shell = name === 'exec' || name === 'execSync'
          const listed = !shell && Array.isArray(args[1])
          let at = shell || !listed ? 1 : 2
          if (!shell && !listed && args[1] == null && args.length > 2) at = 2
          const given = args[at]
          const options =
            typeof given === 'object' && given !== null
              ? (given as { cwd?: unknown; env?: Record<string, string | undefined> })
              : undefined
          const cwd = pathOf(options?.cwd, process.cwd()) ?? process.cwd()
          const [launch, inherited] = launchOf(
            [args[0], ...(listed ? (args[1] as unknown[]) : [])],
            cwd,
          )
          note(launch)
          const env = { ...environment(options?.env ?? process.env), ...inherited }
          if (options) args[at] = { ...options, env }
          else if (typeof given === 'function') args.splice(at, 0, { env })
          else args[at] = { env }
          return original.apply(this, args)
        },
    )
  const Original = workerThreads.Worker
  class Worker extends Original {
    constructor(filename: string | URL, options: workerThreads.WorkerOptions = {}) {
      const cwd = process.cwd()
      const shared = options.env === workerThreads.SHARE_ENV
      const [launch, inherited] = launchOf(options.eval ? [] : [pathOf(filename, cwd)], cwd)
      // Code given as text, or an environment shared with this thread, leaves the worker's reads
      // unnamed.
      note(options.eval || shared ? { ...launch, package: true } : launch)
      super(filename, {
        ...options,
        execArgv: [...(options.execArgv ?? process.execArgv), preload()],
        ...(shared
          ? {}
          : {
              env: {
                ...environment(
                  (options.env as Record<string, string | undefined> | undefined) ?? process.env,
                ),
                ...inherited,
              },
            }),
      })
    }
  }
  ;(workerThreads as { Worker: unknown }).Worker = Worker
  syncBuiltinESMExports()
}

// The lines a traced process appends to its file of a trace directory. A launch names only the
// paths of that directory's tree.
export type TraceLine =
  { read: string; observation: Observation } | { launch: Launch } | { unfollowed: string }

// A process this module is preloaded into appends every path of a watched tree it reads, with
// what it read, and every process it starts, to its own file of that tree's trace directory.
function traceProcess(settings: readonly TraceSettings[]): void {
  const files: Fs = {
    readFileSync: fs.readFileSync,
    readdirSync: fs.readdirSync,
    statSync: fs.statSync,
    lstatSync: fs.lstatSync,
  }
  const append = fs.appendFileSync
  const name = `${process.pid}-${workerThreads.threadId}.jsonl`
  const seen = new Set<string>()
  let depth = 0
  const write = (entry: TraceSettings, line: TraceLine) => {
    depth++
    try {
      append(join(entry.directory, name), JSON.stringify(line) + '\n')
    } finally {
      depth--
    }
  }
  const read = (path: string, tree: boolean) => {
    for (const entry of settings) {
      const inTree = repoPath(entry.root, path)
      if (inTree === undefined) continue
      const key = readKey(tree ? 'tree' : 'path', inTree)
      if (seen.has(entry.directory + '\0' + key)) continue
      seen.add(entry.directory + '\0' + key)
      depth++
      let observation: Observation
      try {
        observation = observe(path, files, tree)
      } finally {
        depth--
      }
      write(entry, { read: key, observation })
    }
  }
  watchFiles((access) => {
    if (depth) return
    if (access.kind === 'read') read(access.path, access.tree)
    else if (access.kind === 'pattern')
      for (const entry of settings)
        if (access.cwd === entry.root || repoPath(entry.root, access.cwd))
          write(entry, { unfollowed: 'a listing by pattern' })
  })
  // A process started from here reads the paths it is given; they are observed as it starts.
  watchLaunches(
    (launch) => {
      if (depth) return
      for (const path of launch.paths) read(path, true)
      read(launch.cwd, true)
      for (const entry of settings)
        write(entry, {
          launch: {
            ...launch,
            paths: launch.paths.filter((path) => repoPath(entry.root, path) !== undefined),
          },
        })
    },
    (env) => tracedEnvironment(env, settings),
  )
  // Modules Node loads itself bypass the file system functions.
  const registerHooks = (nodeModule as { registerHooks?: unknown }).registerHooks as
    | ((hooks: {
        load: (
          url: string,
          context: unknown,
          next: (url: string, context: unknown) => unknown,
        ) => unknown
      }) => void)
    | undefined
  if (!registerHooks)
    for (const entry of settings) write(entry, { unfollowed: 'module loads cannot be watched' })
  else
    registerHooks({
      load(url, context, next) {
        if (url.startsWith('file:')) read(fileURLToPath(url), false)
        return next(url, context)
      },
    })
}

const inherited = settingsIn(process.env)
if (inherited.length) traceProcess(inherited)
