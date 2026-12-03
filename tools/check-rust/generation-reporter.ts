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
  treeHashes,
  type PendingRecord,
  type SuiteRecord,
} from './generation-record.js'

// Completes the record a suite's run left behind with whether the run passed. A record is kept
// only for a run that passed or failed as a whole; a run cut short leaves no record, and with none
// the suite is selected. The module hashes a record names are taken as the run starts, and a suite
// whose modules differ from them when it ends ran on modules changed during the run.
export default class GenerationRecordReporter implements Reporter {
  private readonly root = process.cwd()
  private readonly store = fileStore(this.root)
  private readonly finished: string[] = []
  private roots: string[] = []
  private vitest?: Vitest
  private readonly trees = new Map<string, Record<string, string> | undefined>()

  onTestRunStart(): void {
    const hashes = treeHashes(this.root)
    const id = storeTree(this.store, hashes)
    this.trees.set(id, hashes)
    this.vitest?.provide(treeContextKey, id)
  }

  onInit(vitest: Vitest): void {
    this.vitest = vitest
    const configFile = (vitest as unknown as { vite?: { config?: { configFile?: string } } }).vite
      ?.config?.configFile
    const globalSetup = (vitest.config as unknown as { globalSetup?: string | string[] })
      .globalSetup
    this.roots = [
      ...(configFile ? [configFile] : []),
      ...(typeof globalSetup === 'string' ? [globalSetup] : (globalSetup ?? [])),
      fileURLToPath(import.meta.url),
    ].flatMap((path) => repoPath(this.root, path) ?? [])
  }

  onTestModuleEnd(module: TestModule): void {
    const suite = repoPath(this.root, module.moduleId)
    if (!suite) return
    const pendingPath = `pending/${recordName(suite)}`
    const pending = this.store.read(pendingPath)
    if (pending === undefined) return
    const { complete, ...record } = JSON.parse(pending.toString('utf8')) as PendingRecord
    if (!this.trees.has(record.tree)) this.trees.set(record.tree, loadTree(this.store, record.tree))
    const start = this.trees.get(record.tree) ?? {}
    const end = treeHashes(this.root)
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
