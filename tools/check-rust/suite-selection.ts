import type { CallFingerprint } from './generation-fingerprint.js'
import type { Observation, RecordedCall, SuiteRecord } from './generation-record.js'
import { moduleClosure, suiteBoundary, type EntryPoints, type ModuleGraph } from './suite-graph.js'

// Whether a suite's result can differ from its last recorded run, and why. A suite keeps its
// result only when its last run passed and nothing that run depended on has changed since:
// - the toolchain, the modules whose code runs outside recorded generation calls (the suite's own,
//   and those of the processes and threads it starts), and every path the run or those processes
//   read outside those calls are as they were;
// - every recorded call whose code or reads changed returns, replayed on the current tree, what
//   it returned then;
// - the runtime items the carried checks reach, and what their names bind to, are as they were.
// The generation code inside the calls reaches the suite only through what the calls return and
// do to their arguments, so equal fingerprints leave the rest of the run as it was.

export type SelectionInputs = {
  graph: ModuleGraph
  entries: EntryPoints
  // The content hash of every module of the current tree.
  hashes: Readonly<Record<string, string>>
  observe: (key: string) => Observation
  toolchain: Readonly<Record<string, string>>
  // Why the maintained runtime the record's calls carried may now change the suite's result.
  runtime: (record: SuiteRecord) => string | undefined
  tree: (id: string) => Readonly<Record<string, string>> | undefined
  replay: (call: RecordedCall) => Promise<CallFingerprint>
  // Loads an entry module of the current tree, failing as an import of it would.
  load: (module: string) => Promise<void>
}

export type Verdict = { selected: true; reason: string } | { selected: false; replayed: number }

const moduleOf = (entry: string): string => entry.slice(0, entry.indexOf('#'))

export async function judgeSuite(
  suite: string,
  record: SuiteRecord | undefined,
  inputs: SelectionInputs,
  closures = new Map<string, Set<string>>(),
): Promise<Verdict> {
  const select = (reason: string): Verdict => ({ selected: true, reason })
  if (!record) return select('no recorded run')
  if (record.problem) return select(`the last run could not be recorded: ${record.problem}`)
  if (!record.passed) return select('the last recorded run did not pass')
  for (const [tool, version] of Object.entries(record.toolchain))
    if (inputs.toolchain[tool] !== version) return select(`${tool} version changed`)
  // Code reached only through an entry point the run did not record ran unrecorded.
  for (const [module, names] of inputs.entries)
    for (const name of names)
      if (!record.entries.includes(`${module}#${name}`))
        return select(`the run did not record calls of ${module}#${name}`)
  const recordedTree = inputs.tree(record.tree)
  if (!recordedTree) return select('the recorded module hashes are missing')
  const changed = (path: string) => recordedTree[path] !== inputs.hashes[path]

  // A module of an entry point that a call could not record runs as if the suite called it itself.
  const opaque = new Set(
    record.calls.filter((call) => call.opaque).map((call) => moduleOf(call.entry)),
  )
  const entries: EntryPoints = new Map(
    [...inputs.entries].filter(([module]) => !opaque.has(module)),
  )
  const roots = [...new Set([...record.roots, suite])]
  const staticClosure = suiteBoundary(inputs.graph, roots, entries).closure
  // A module the run loaded that no import reaches was loaded by a path the graph cannot follow.
  const boundary = suiteBoundary(
    inputs.graph,
    [...roots, ...record.loaded.filter((path) => !staticClosure.has(path))],
    entries,
  )
  for (const path of [...boundary.outside].sort()) {
    if (changed(path)) return select(`${path} changed`)
    const missing = inputs.graph.get(path)?.unresolved ?? []
    if (missing.length) return select(`${path} imports a missing module ${missing[0]}`)
  }

  const reads = Object.entries(record.reads)
  for (const [key, read] of Object.entries(record.insideReads))
    if (read.modules.some((module) => opaque.has(module))) reads.push([key, read.observation])
  // A module a started process or thread was given runs there with everything it imports, none
  // of it inside a recorded call. What that process loaded and read is in the recorded reads.
  const launched = new Set<string>()
  for (const module of record.processModules)
    for (const path of moduleClosure(inputs.graph, module)) launched.add(path)
  for (const path of [...launched].sort()) {
    if (changed(path)) return select(`${path} changed`)
    const missing = inputs.graph.get(path)?.unresolved ?? []
    if (missing.length) return select(`${path} imports a missing module ${missing[0]}`)
  }

  for (const [key, observation] of reads)
    if (observation === 'unstable' || inputs.observe(key) !== observation)
      return select(`${key.replace(/^tree:/u, '')} changed`)

  const runtime = inputs.runtime(record)
  if (runtime) return select(runtime)

  const closureOf = (module: string) => {
    let closure = closures.get(module)
    if (!closure) closures.set(module, (closure = moduleClosure(inputs.graph, module)))
    return closure
  }
  const insideChanged = [...boundary.closure].filter(
    (path) => !boundary.outside.has(path) && changed(path),
  )
  // A changed module reached only through entry points still runs when its entry module loads.
  for (const module of entries.keys())
    if (
      boundary.closure.has(module) &&
      !boundary.outside.has(module) &&
      insideChanged.some((path) => closureOf(module).has(path))
    )
      try {
        await inputs.load(module)
      } catch (error) {
        return select(`${module} fails to load: ${(error as Error).message.split('\n')[0]}`)
      }
  const changedReads = Object.entries(record.insideReads).filter(
    ([key, read]) => read.observation === 'unstable' || inputs.observe(key) !== read.observation,
  )
  let replayed = 0
  for (const call of record.calls) {
    if (call.opaque) continue
    const closure = closureOf(moduleOf(call.entry))
    // Content one call read can be kept by a module and handed to a later call of any entry
    // point whose code shares that module.
    const stale =
      insideChanged.some((path) => closure.has(path)) ||
      changedReads.some(([, read]) =>
        read.modules.some((module) => [...closureOf(module)].some((path) => closure.has(path))),
      )
    if (!stale) continue
    replayed++
    let result: CallFingerprint
    try {
      result = await inputs.replay(call)
    } catch (error) {
      return select(`replaying ${call.entry} failed: ${(error as Error).message.split('\n')[0]}`)
    }
    if (result.fingerprint !== call.fingerprint) return select(`${call.entry} output changed`)
  }
  return { selected: false, replayed }
}
