import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createVitest } from 'vitest/node'
import { generationEntry, generationEntryPoints } from './generation-entries.js'
import { maintainedRuntime } from './generation-fingerprint.js'
import {
  fileStore,
  loadRecord,
  loadTree,
  observeKey,
  repoPath,
  treeHashes,
} from './generation-record.js'
import { recordSharer } from './record-parts.js'
import { replayThread } from './replay-thread.js'
import { runtimeJudge } from './runtime-items.js'
import { moduleGraph } from './suite-graph.js'
import { judgeSuites, type SelectionInputs } from './suite-selection.js'

// Prints the suites whose result can differ from their last recorded run on the current tree, one
// per line, with the reason for each and a total on stderr. The suites are the files Vitest's
// configuration includes. A suite with no recorded run, or whose last run failed, is always printed;
// a run of the suite records it again. A runtime variant whose items changed only outside every
// reach is printed through one suite carrying it, so that the variant is compiled whole once.
// --replay-all replays every recorded call twice instead, and reports the time and any call whose
// fingerprint differs from its record or between the two passes.

const root = process.cwd()
const store = fileStore(root)
const vitest = await createVitest('test', { watch: false, reporters: [] })
const suites = (await vitest.globTestSpecifications())
  .flatMap((specification) => repoPath(root, specification.moduleId) ?? [])
  .sort()
await vitest.close()
const shared = recordSharer()
const records = new Map(
  suites.map((suite) => {
    const record = loadRecord(store, suite)
    return [suite, record && shared(record)] as const
  }),
)

const version = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, { encoding: 'utf8' }).trim()
  } catch {
    return 'unavailable'
  }
}
const toolchain = {
  node: process.version,
  rustc: version('rustc', ['--version']),
  go: version('go', ['version']),
}

const maintained = maintainedRuntime()

const replays = replayThread(store)

const seconds = (milliseconds: number) => (milliseconds / 1000).toFixed(1) + ' s'

if (process.argv.includes('--replay-all')) {
  const calls = [...records.values()].flatMap((record) =>
    (record?.calls ?? []).filter((call) => !call.opaque),
  )
  const unique = [...new Map(calls.map((call) => [`${call.entry} ${call.args}`, call])).values()]
  unique.sort((left, right) => (left.entry < right.entry ? -1 : left.entry > right.entry ? 1 : 0))
  const passes: string[][] = []
  for (const pass of [1, 2]) {
    const timing = new Map<string, number>()
    const started = performance.now()
    const fingerprints: string[] = []
    let mismatched = 0
    for (const call of unique) {
      const before = performance.now()
      const result = await replays.replay(call)
      const { entry } = generationEntry(call.entry)
      timing.set(entry.module, (timing.get(entry.module) ?? 0) + performance.now() - before)
      fingerprints.push(result.fingerprint)
      if (result.fingerprint !== call.fingerprint) {
        mismatched++
        process.stderr.write(`pass ${pass}: ${call.entry} differs from its record\n`)
      }
    }
    passes.push(fingerprints)
    process.stderr.write(
      `pass ${pass}: ${unique.length} distinct calls of ${records.size} suites replayed in ${seconds(performance.now() - started)}, ${mismatched} differ from their records\n`,
    )
    for (const [module, time] of [...timing].sort())
      process.stderr.write(`  ${module}: ${seconds(time)}\n`)
  }
  const unstable = passes[0]!.filter((value, index) => value !== passes[1]![index]).length
  process.stderr.write(`${unstable} calls gave different fingerprints in the two passes\n`)
  process.exit(0)
}

const started = performance.now()
const judge = runtimeJudge(store, maintained.text)
const parsed = judge.prepare()
process.stderr.write(
  `The runtime's ${parsed.items} items ${parsed.stored ? 'were read from a stored parse' : 'were parsed'} in ${seconds(parsed.milliseconds)}.\n`,
)
const hashes = treeHashes(root)
const graphRoots = new Set<string>(suites)
for (const record of records.values())
  for (const path of [
    ...(record?.roots ?? []),
    ...(record?.loaded ?? []),
    ...(record?.processModules ?? []),
  ])
    if (existsSync(join(root, path))) graphRoots.add(path)
// What is judged is the tree as the tool finds it, each path read once.
const once = <T>(read: (key: string) => T): ((key: string) => T) => {
  const known = new Map<string, T>()
  return (key) => {
    if (!known.has(key)) known.set(key, read(key))
    return known.get(key)!
  }
}
let replayedCalls = 0
const inputs: SelectionInputs = {
  graph: moduleGraph(root, graphRoots),
  entries: generationEntryPoints,
  hashes,
  observe: once((key) => observeKey(root, key)),
  toolchain,
  runtime: (record) => judge.change(record),
  tree: once((id) => loadTree(store, id)),
  replay: (call) => {
    replayedCalls++
    return replays.replay(call)
  },
  load: replays.load,
}
const selected = new Set<string>()
let replayed = 0
const choose = (suite: string, reason: string) => {
  selected.add(suite)
  process.stdout.write(suite + '\n')
  process.stderr.write(`${suite}: ${reason}\n`)
}
let reported = performance.now()
await judgeSuites(
  records,
  inputs,
  (suite, verdict) => {
    if (verdict.selected) choose(suite, verdict.reason)
    else replayed += verdict.replayed
  },
  (calls, total) => {
    if (performance.now() - reported < 60_000) return
    reported = performance.now()
    process.stderr.write(`At call ${calls} of ${total} after ${seconds(reported - started)}.\n`)
  },
)
await replays.close()
const carriers = new Map<string, Set<string>>()
const witnessed = new Set<string>()
const unwitnessed = new Set<string>()
for (const suite of suites) {
  const record = records.get(suite)
  if (!record) continue
  for (const call of record.calls)
    for (const variant of judge.variants(record, call)) {
      if (selected.has(suite)) witnessed.add(variant.key)
      else {
        if (variant.changed) unwitnessed.add(variant.key)
        let carrying = carriers.get(variant.key)
        if (!carrying) carriers.set(variant.key, (carrying = new Set()))
        carrying.add(suite)
      }
    }
}
for (const key of witnessed) unwitnessed.delete(key)
while (unwitnessed.size) {
  let best: { suite: string; keys: string[] } | undefined
  for (const suite of suites) {
    const keys = [...unwitnessed].filter((key) => carriers.get(key)!.has(suite))
    if (keys.length > (best?.keys.length ?? 0)) best = { suite, keys }
  }
  const count = best!.keys.length
  choose(
    best!.suite,
    `carries ${count === 1 ? 'a runtime variant' : `${count} runtime variants`} changed outside every reach that no selected suite carries`,
  )
  for (const key of best!.keys) unwitnessed.delete(key)
}
process.stderr.write(
  `Selected ${selected.size} of ${suites.length} suites; ${replayedCalls} distinct generation calls replayed for ${replayed} calls of unselected suites, in ${seconds(performance.now() - started)}.\n`,
)
