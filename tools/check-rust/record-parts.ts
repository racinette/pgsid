import type { RecordedCall, RecordedSource, SuiteRecord } from './generation-record.js'

// Records as they are kept while many are judged. Each call of a record names every runtime file it
// carried and every file of the source graphs it took or returned, and the calls of all suites
// carry a few runtimes between them, so a part equal to one met before is replaced by it. A record
// holds what it held; its equal parts are the same object, which lets what is derived from a part
// be derived once.
export function recordSharer(): (record: SuiteRecord) => SuiteRecord {
  const parts = new Map<string, unknown>()
  const share = <T>(key: string, part: T): T => {
    const known = parts.get(key)
    if (known === undefined) parts.set(key, part)
    return (known as T | undefined) ?? part
  }
  const moduleIds = new Map<object, number>()
  const shareGraph = (graph: RecordedSource): RecordedSource => {
    const modules = graph.map((module) => share(JSON.stringify(module), module))
    const ids = modules.map((module) => {
      const id = moduleIds.get(module) ?? moduleIds.size
      moduleIds.set(module, id)
      return id
    })
    return share(`graph ${ids.join(' ')}`, modules)
  }
  return (record) => ({
    ...record,
    calls: record.calls.map((call): RecordedCall => ({
      ...call,
      entry: share(`entry ${call.entry}`, call.entry),
      runtime: share(JSON.stringify(call.runtime), call.runtime),
      sources: call.sources.map(shareGraph),
    })),
  })
}
