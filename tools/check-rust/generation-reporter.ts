import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { SerializedError } from 'vitest'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import {
  fileStore,
  loadRecord,
  loadTree,
  recordName,
  repoPath,
  storeTree,
  treeContextKey,
  treeHasher,
  type PendingRecord,
  type SuiteRecord,
} from './generation-record.js'

type EnvironmentModuleNodeLike = {
  id: string | null
  url: string
  transformResult?: { etag?: string } | null
  importedModules?: Set<EnvironmentModuleNodeLike>
  importers?: Set<EnvironmentModuleNodeLike>
}

type EnvironmentModuleGraphLike = {
  fileToModulesMap?: Map<string, Set<EnvironmentModuleNodeLike>>
  idToModuleMap?: Map<string, EnvironmentModuleNodeLike>
  urlToModuleMap?: Map<string, EnvironmentModuleNodeLike>
  etagToModuleMap?: Map<string, EnvironmentModuleNodeLike>
  _unresolvedUrlToModuleMap?: Map<string, EnvironmentModuleNodeLike>
  _hasResolveFailedErrorModules?: Set<EnvironmentModuleNodeLike>
}

type ViteNodeCachesLike = {
  fetchCache?: Map<string, unknown>
  fetchCaches?: Record<string, Map<string, unknown>>
  externalizeCache?: Map<string, unknown>
  durations?: Record<string, Map<string, unknown>>
}

type VitestInternals = {
  vite?: {
    config?: { configFile?: string }
    environments?: Record<string, { moduleGraph?: EnvironmentModuleGraphLike }>
  }
  vitenode?: ViteNodeCachesLike
}

// Removes vanished files created under the run's temporary directory from Vite's environment
// module graphs and vite-node's caches. Without this, every suite that dynamically imports
// generated TypeScript or JavaScript from a temporary directory leaves its transformed source and
// inline source map retained in the main Vitest process for the rest of the run.
export function evictDeletedTempModules(
  vitest: VitestInternals | undefined,
  tempDirectory: string | undefined,
  exists: (path: string) => boolean = existsSync,
): void {
  if (!vitest || !tempDirectory) return
  const prefix = `${tempDirectory.replace(/\/+$/u, '')}/`
  const vanished = (path: string): boolean => path.startsWith(prefix) && !exists(path)
  for (const environment of Object.values(vitest.vite?.environments ?? {})) {
    const graph = environment.moduleGraph
    if (!graph?.fileToModulesMap) continue
    const removed = new Set<EnvironmentModuleNodeLike>()
    for (const [file, modules] of [...graph.fileToModulesMap]) {
      if (!vanished(file)) continue
      for (const mod of modules) {
        removed.add(mod)
        for (const imported of mod.importedModules ?? []) imported.importers?.delete(mod)
        for (const importer of mod.importers ?? []) importer.importedModules?.delete(mod)
        if (mod.id !== null) graph.idToModuleMap?.delete(mod.id)
        graph.urlToModuleMap?.delete(mod.url)
        const etag = mod.transformResult?.etag
        if (etag) graph.etagToModuleMap?.delete(etag)
        graph._hasResolveFailedErrorModules?.delete(mod)
        mod.transformResult = null
      }
      graph.fileToModulesMap.delete(file)
    }
    if (removed.size && graph._unresolvedUrlToModuleMap) {
      for (const [url, mod] of [...graph._unresolvedUrlToModuleMap])
        if (removed.has(mod)) graph._unresolvedUrlToModuleMap.delete(url)
    }
  }
  const vitenode = vitest.vitenode
  if (!vitenode) return
  const maps: (Map<string, unknown> | undefined)[] = [
    vitenode.fetchCache,
    vitenode.externalizeCache,
    ...Object.values(vitenode.fetchCaches ?? {}),
    ...Object.values(vitenode.durations ?? {}),
  ]
  for (const map of maps) {
    if (!map) continue
    for (const key of [...map.keys()]) if (vanished(key)) map.delete(key)
  }
}

// Completes the record a suite's run left behind with whether the run passed. A record is kept
// only for a run that passed or failed as a whole; a run cut short leaves no record, and with none
// the suite is selected. The module hashes a record names are taken as the run starts, and a suite
// whose modules differ from them when it ends ran on modules changed during the run.
export default class GenerationRecordReporter implements Reporter {
  private readonly root = process.cwd()
  private readonly store = fileStore(this.root)
  private readonly hashTree = treeHasher(this.root)
  private readonly finished: string[] = []
  private roots: string[] = []
  private vitest?: Vitest
  private readonly trees = new Map<string, Record<string, string> | undefined>()

  onTestRunStart(): void {
    const hashes = this.hashTree()
    const id = storeTree(this.store, hashes)
    this.trees.set(id, hashes)
    this.vitest?.provide(treeContextKey, id)
  }

  onInit(vitest: Vitest): void {
    this.vitest = vitest
    const configFile = (vitest as unknown as VitestInternals).vite?.config?.configFile
    const globalSetup = (vitest.config as unknown as { globalSetup?: string | string[] })
      .globalSetup
    this.roots = [
      ...(configFile ? [configFile] : []),
      ...(typeof globalSetup === 'string' ? [globalSetup] : (globalSetup ?? [])),
      fileURLToPath(import.meta.url),
    ].flatMap((path) => repoPath(this.root, path) ?? [])
  }

  onTestModuleEnd(module: TestModule): void {
    evictDeletedTempModules(
      this.vitest as unknown as VitestInternals | undefined,
      process.env['TMPDIR'],
    )
    const suite = repoPath(this.root, module.moduleId)
    if (!suite) return
    const pendingPath = `pending/${recordName(suite)}`
    const pending = this.store.read(pendingPath)
    if (pending === undefined) return
    const { complete, ...record } = JSON.parse(pending.toString('utf8')) as PendingRecord
    if (!this.trees.has(record.tree)) this.trees.set(record.tree, loadTree(this.store, record.tree))
    const start = this.trees.get(record.tree) ?? {}
    const end = this.hashTree()
    const changed = Object.keys({ ...start, ...end }).filter((path) => start[path] !== end[path])
    const problems = [
      ...(record.problem ? [record.problem] : []),
      ...(changed.length ? [`modules changed during the run: ${changed.join(', ')}`] : []),
    ]
    const result: SuiteRecord = {
      ...record,
      ...(problems.length ? { problem: problems.join('; ') } : {}),
      passed: complete && !changed.length && module.state() === 'passed',
      roots: [...new Set([...record.roots, ...this.roots])],
    }
    this.store.write(`records/${recordName(suite)}`, JSON.stringify(result, null, 1) + '\n')
    this.store.remove(pendingPath)
    this.finished.push(suite)
  }

  // An error no test owns may come from any suite of the run.
  onTestRunEnd(
    _modules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<SerializedError>,
  ): void {
    if (!unhandledErrors.length) return
    for (const suite of this.finished) {
      const record = loadRecord(this.store, suite)
      if (record)
        this.store.write(
          `records/${recordName(suite)}`,
          JSON.stringify({ ...record, passed: false }, null, 1) + '\n',
        )
    }
  }
}
