import { fileURLToPath } from 'node:url'
import type { SerializedError } from 'vitest'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import {
  fileStore,
  loadRecord,
  recordName,
  repoPath,
  type PendingRecord,
  type SuiteRecord,
} from './generation-record.js'

// Completes the record a suite's run left behind with whether the run passed. A record is kept
// only for a run that passed or failed as a whole; a run cut short leaves no record, and with none
// the suite is selected.
export default class GenerationRecordReporter implements Reporter {
  private readonly root = process.cwd()
  private readonly store = fileStore(this.root)
  private readonly finished: string[] = []
  private roots: string[] = []

  onInit(vitest: Vitest): void {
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
    const {
      complete,
      problem: _problem,
      ...record
    } = JSON.parse(pending.toString('utf8')) as PendingRecord
    const result: SuiteRecord = {
      ...record,
      passed: complete && module.state() === 'passed',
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
