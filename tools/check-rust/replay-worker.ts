import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { loadModule } from 'libpg-query'
import { maintainedRuntime } from './generation-fingerprint.js'
import { fileStore, type RecordedCall } from './generation-record.js'
import { generationReplayer } from './generation-replay.js'

// The thread recorded calls are replayed on, with a heap of its own.

export type ReplayThreadData = { storeRoot: string }

export type ReplayRequest =
  | { load: string }
  // The runtime is sent when it differs from that of the call before.
  | { call: Pick<RecordedCall, 'entry' | 'args'>; runtime?: RecordedCall['runtime'] }

export type ReplayAnswer = {
  fingerprint?: string
  error?: string
  // Bytes the thread holds, garbage included.
  held: number
}

const root = process.cwd()
const load = (module: string) =>
  import(pathToFileURL(join(root, module)).href) as Promise<Record<string, unknown>>
const store = fileStore((workerData as ReplayThreadData).storeRoot)
const replay = generationReplayer(store, maintainedRuntime().files, load)

// The generator parses CHECK text with the parser's synchronous entry points, which work only
// once the parser's module is loaded. A call made in a run before that is recorded opaque, so
// every replayed call was made with it loaded.
await loadModule()

let runtime: RecordedCall['runtime'] = {}
const answer = async (request: ReplayRequest): Promise<{ fingerprint?: string }> => {
  if ('load' in request) {
    await load(request.load)
    return {}
  }
  runtime = request.runtime ?? runtime
  return { fingerprint: (await replay({ ...request.call, runtime, sources: [] })).fingerprint }
}

parentPort!.on('message', (request: ReplayRequest) => {
  void answer(request)
    .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
    .then((result) => {
      const { heapUsed, external } = process.memoryUsage()
      parentPort!.postMessage({ ...result, held: heapUsed + external } satisfies ReplayAnswer)
    })
})
