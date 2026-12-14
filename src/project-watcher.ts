import { watch, type FSWatcher } from 'chokidar'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import {
  ProjectBuildCoordinator,
  type ProjectBuildCoordinatorOptions,
  type ProjectBuildRequest,
} from './project-coordinator.js'
import type { ProjectBuildState, ProjectBuildUpdate } from './project-build.js'

// What a watcher watches: directory trees, and single files outside them.
export interface WatchSet {
  trees: readonly WatchTree[]
  files: readonly string[]
}

export interface WatchTree {
  directory: string
  // The directory levels below `directory` watched: 0 watches its own entries only. Every level
  // where unset.
  depth?: number
}

export interface ProjectBuildWatcherOptions {
  watched: WatchSet
  // Paths inside a tree not to watch, nor descend into.
  ignored?: (path: string) => boolean
  // An acquisition may change what the watcher watches as it learns what the build reads.
  acquire: (watcher: ProjectBuildWatcher) => Promise<ProjectBuildRequest>
  debounceMs?: number
  coordinator?: ProjectBuildCoordinator
  coordinatorOptions?: ProjectBuildCoordinatorOptions
  // Whether a file event (`add`, `change`, `unlink`, `addDir` or `unlinkDir`) can change what a
  // build reads; every event does where this is unset.
  affects?: (event: string, path: string) => boolean | Promise<boolean>
  onUpdate?: (update: ProjectBuildUpdate) => void
  onError?: (error: unknown) => void
  allowInitialError?: boolean
}

export class ProjectBuildWatcher {
  // One chokidar watcher a tree, and one a directory of single files, by what it watches.
  readonly #watchers = new Map<string, FSWatcher>()
  readonly #ignored: ((path: string) => boolean) | undefined
  #watching: Promise<void> = Promise.resolve()
  readonly #affects: ProjectBuildWatcherOptions['affects']
  readonly #coordinator: ProjectBuildCoordinator
  readonly #acquire: ProjectBuildWatcherOptions['acquire']
  readonly #debounceMs: number
  readonly #onUpdate: ((update: ProjectBuildUpdate) => void) | undefined
  readonly #onError: ((error: unknown) => void) | undefined
  #started = false
  #closing = false
  #closed = false
  #dirty = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<void> | undefined
  #closePromise: Promise<void> | undefined
  #lastError: unknown
  #lastUpdate: ProjectBuildUpdate | undefined

  private constructor(options: ProjectBuildWatcherOptions) {
    this.#coordinator =
      options.coordinator ?? new ProjectBuildCoordinator(options.coordinatorOptions)
    this.#acquire = options.acquire
    this.#debounceMs = options.debounceMs ?? 25
    this.#onUpdate = options.onUpdate
    this.#onError = options.onError
    this.#affects = options.affects
    this.#ignored = options.ignored
  }

  #listen(watcher: FSWatcher): FSWatcher {
    watcher.on('all', (event, path) => {
      const affected = this.#affects ? this.#affects(event, path) : true
      if (affected === true) this.invalidate()
      else if (affected !== false)
        affected.then(
          (answer) => answer && this.invalidate(),
          (error: unknown) => this.#report(error),
        )
    })
    watcher.on('error', (error) => this.#report(error))
    return watcher
  }

  static async start(options: ProjectBuildWatcherOptions): Promise<ProjectBuildWatcher> {
    const project = new ProjectBuildWatcher(options)
    try {
      await project.watch(options.watched)
      project.#started = true
      project.#dirty = true
      await project.#flush()
      if (project.#lastError !== undefined && !options.allowInitialError) throw project.#lastError
      return project
    } catch (error) {
      await project.close()
      throw error
    }
  }

  get state(): ProjectBuildState {
    return this.#coordinator.state
  }

  get lastError(): unknown {
    return this.#lastError
  }

  get lastUpdate(): ProjectBuildUpdate | undefined {
    return this.#lastUpdate
  }

  // Watches what the set names and stops watching anything else, resolving once a change to it is
  // seen. A tree whose directory does not exist yet is watched from the nearest directory that
  // does, along the path to it. A single file is watched through its directory, since chokidar
  // reports ready before it watches a file that does not exist yet; one whose directory does not
  // exist is not watched, nor is one a tree watches.
  watch(set: WatchSet): Promise<void> {
    this.#watching = this.#watching.catch(() => undefined).then(() => this.#replace(set))
    return this.#watching
  }

  async #replace(set: WatchSet): Promise<void> {
    if (this.#closing || this.#closed) return
    const wanted = new Map<string, () => FSWatcher>()
    const trees = set.trees.filter(
      (tree, index) =>
        !set.trees.some(
          (other, otherIndex) =>
            otherIndex !== index &&
            covers(other, tree) &&
            (!covers(tree, other) || otherIndex < index),
        ),
    )
    for (const tree of trees)
      wanted.set(`tree\u0000${tree.directory}\u0000${tree.depth ?? ''}`, () =>
        this.#watchTree(tree),
      )
    const files = new Map<string, Set<string>>()
    for (const file of set.files) {
      const directory = dirname(file)
      if (trees.some((tree) => this.#treeWatches(tree, file)) || !existsSync(directory)) continue
      files.set(directory, (files.get(directory) ?? new Set()).add(file))
    }
    for (const [directory, names] of files)
      wanted.set(`files\u0000${directory}\u0000${[...names].sort().join('\u0000')}`, () =>
        // One watcher a directory, since one watcher of nested directories to depth 0 drops the
        // inner ones.
        this.#listen(
          watch(directory, {
            ignoreInitial: true,
            depth: 0,
            ignored: (path) => path !== directory && !names.has(path),
          }),
        ),
      )
    const stale = [...this.#watchers].filter(([key]) => !wanted.has(key))
    for (const [key] of stale) this.#watchers.delete(key)
    const added: FSWatcher[] = []
    for (const [key, create] of wanted) {
      if (this.#watchers.has(key)) continue
      const watcher = create()
      this.#watchers.set(key, watcher)
      added.push(watcher)
    }
    await Promise.all([
      ...stale.map(([, watcher]) => watcher.close()),
      ...added.map((watcher) => watcherReady(watcher).catch(() => undefined)),
    ])
  }

  #watchTree(tree: WatchTree): FSWatcher {
    let root = tree.directory
    while (!existsSync(root) && dirname(root) !== root) root = dirname(root)
    const levels = relative(root, tree.directory).split(sep).filter(Boolean).length
    const skipped = this.#skippedWithin(tree)
    return this.#listen(
      watch(root, {
        ignoreInitial: true,
        ...(tree.depth === undefined ? {} : { depth: tree.depth + levels }),
        ignored: (path) =>
          within(tree.directory, path)
            ? path !== tree.directory && skipped(path)
            : !within(path, tree.directory),
      }),
    )
  }

  #treeWatches(tree: WatchTree, file: string): boolean {
    if (!covers(tree, { directory: dirname(file), depth: 0 })) return false
    const skipped = this.#skippedWithin(tree)
    for (let path = file; path !== tree.directory; path = dirname(path))
      if (skipped(path)) return false
    return true
  }

  // A tree whose own directory is one not to watch was asked for by name, so nothing in it is
  // skipped.
  #skippedWithin(tree: WatchTree): (path: string) => boolean {
    const ignored = this.#ignored
    return ignored && !ignored(tree.directory) ? ignored : () => false
  }

  // Each directory and its entries, as chokidar reports them, of every watcher.
  watchedPaths(): Record<string, string[]> {
    const watched: Record<string, string[]> = {}
    for (const watcher of this.#watchers.values())
      for (const [directory, entries] of Object.entries(watcher.getWatched()))
        watched[directory] = [...new Set([...(watched[directory] ?? []), ...entries])].sort()
    return watched
  }

  invalidate(): void {
    if (this.#closing || this.#closed) return
    this.#dirty = true
    if (this.#started) this.#schedule()
  }

  async drain(): Promise<void> {
    while (this.#timer || this.#running || this.#dirty) {
      if (this.#timer) {
        clearTimeout(this.#timer)
        this.#timer = undefined
      }
      await this.#flush()
    }
    await this.#coordinator.drain()
  }

  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise
    this.#closing = true
    this.#closePromise = this.#finishClose()
    return this.#closePromise
  }

  async #finishClose(): Promise<void> {
    await this.#watching.catch(() => undefined)
    await Promise.all([...this.#watchers.values()].map((watcher) => watcher.close()))
    this.#watchers.clear()
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
    await this.#flush()
    await this.#coordinator.drain()
    this.#closed = true
  }

  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.#flush()
    }, this.#debounceMs)
  }

  #flush(): Promise<void> {
    if (this.#running) return this.#running
    this.#running = this.#run().finally(() => {
      this.#running = undefined
      if (this.#dirty && !this.#closing && !this.#closed) this.#schedule()
    })
    return this.#running
  }

  async #run(): Promise<void> {
    while (this.#dirty) {
      this.#dirty = false
      try {
        const request = await this.#acquire(this)
        const update = await this.#coordinator.submit(request)
        this.#lastError = undefined
        this.#lastUpdate = update
        this.#emit(update)
      } catch (error) {
        this.#report(error)
      }
    }
  }

  #emit(update: ProjectBuildUpdate): void {
    try {
      this.#onUpdate?.(update)
    } catch (error) {
      this.#report(error)
    }
  }

  #report(error: unknown): void {
    this.#lastError = error
    try {
      this.#onError?.(error)
    } catch (callbackError) {
      this.#lastError = callbackError
    }
  }
}

// Whether `tree` watches everything `other` does.
const covers = (tree: WatchTree, other: WatchTree): boolean => {
  if (!within(tree.directory, other.directory)) return false
  if (tree.depth === undefined) return true
  if (other.depth === undefined) return false
  const levels = relative(tree.directory, other.directory).split(sep).filter(Boolean).length
  return levels + other.depth <= tree.depth
}

const within = (directory: string, path: string): boolean => {
  const local = relative(directory, path)
  return local === '' || (!local.startsWith(`..${sep}`) && local !== '..' && !isAbsolute(local))
}

const watcherReady = (watcher: FSWatcher): Promise<void> =>
  new Promise((resolve, reject) => {
    const ready = (): void => {
      watcher.off('error', failed)
      resolve()
    }
    const failed = (error: unknown): void => {
      watcher.off('ready', ready)
      reject(error)
    }
    watcher.once('ready', ready)
    watcher.once('error', failed)
  })
