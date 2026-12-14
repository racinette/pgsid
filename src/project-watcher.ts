import { watch, type ChokidarOptions, type FSWatcher } from 'chokidar'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  ProjectBuildCoordinator,
  type ProjectBuildCoordinatorOptions,
  type ProjectBuildRequest,
} from './project-coordinator.js'
import type { ProjectBuildState, ProjectBuildUpdate } from './project-build.js'

export interface ProjectBuildWatcherOptions {
  paths: string | readonly string[]
  acquire: () => Promise<ProjectBuildRequest>
  debounceMs?: number
  coordinator?: ProjectBuildCoordinator
  coordinatorOptions?: ProjectBuildCoordinatorOptions
  watchOptions?: Omit<ChokidarOptions, 'ignoreInitial'>
  // Whether a file event (`add`, `change`, `unlink`, `addDir` or `unlinkDir`) can change what a
  // build reads; every event does where this is unset.
  affects?: (event: string, path: string) => boolean | Promise<boolean>
  onUpdate?: (update: ProjectBuildUpdate) => void
  onError?: (error: unknown) => void
  allowInitialError?: boolean
}

export class ProjectBuildWatcher {
  readonly #watcher: FSWatcher
  readonly #added: FSWatcher[] = []
  readonly #affects: ProjectBuildWatcherOptions['affects']
  readonly #coordinator: ProjectBuildCoordinator
  readonly #acquire: () => Promise<ProjectBuildRequest>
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
    this.#watcher = this.#listen(
      watch([...asPaths(options.paths)], { ...options.watchOptions, ignoreInitial: true }),
    )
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
      await watcherReady(project.#watcher)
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

  // Watches files beside those under the paths the watcher started with, such as a file outside
  // them that a build read or looked for, and resolves once a change to them is seen. A file is
  // watched through its directory, since chokidar reports ready before it watches a file that does
  // not exist yet; a file whose directory does not exist is not watched.
  async add(files: readonly string[]): Promise<void> {
    if (!files.length || this.#closing || this.#closed) return
    const wanted = new Set(files)
    // One watcher a directory, since one watcher of nested directories to depth 0 drops the inner
    // ones.
    const watchers = [...new Set(files.map((file) => dirname(file)))]
      .filter((directory) => existsSync(directory))
      .map((directory) =>
        this.#listen(
          watch(directory, {
            ignoreInitial: true,
            depth: 0,
            ignored: (path) => path !== directory && !wanted.has(path),
          }),
        ),
      )
    this.#added.push(...watchers)
    await Promise.all(watchers.map((watcher) => watcherReady(watcher).catch(() => undefined)))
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
    await Promise.all([this.#watcher, ...this.#added].map((watcher) => watcher.close()))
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
        const request = await this.#acquire()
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

const asPaths = (paths: string | readonly string[]): readonly string[] =>
  typeof paths === 'string' ? [paths] : paths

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
