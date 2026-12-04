import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import type { RecordedCall, Store } from './generation-record.js'
import type { ReplayAnswer, ReplayRequest, ReplayThreadData } from './replay-worker.js'

// Replays recorded calls one at a time on a thread that holds the generator. The generator keeps what
// it translated for as long as its process lives, which a suite's run bounds and the calls of all
// suites together do not, so the thread is replaced when it holds too much: a call returns on a new
// thread what it returns on one that replayed others.
const heldLimit = 1.5 * 2 ** 30

export type ReplayThread = {
  replay(call: RecordedCall): Promise<{ fingerprint: string }>
  // Loads an entry module of the current tree, failing as an import of it would.
  load(module: string): Promise<void>
  close(): Promise<void>
}

export function replayThread(store: Store, limit = heldLimit): ReplayThread {
  let worker: Worker | undefined
  let runtime: RecordedCall['runtime'] | undefined
  const close = async () => {
    const closing = worker
    worker = undefined
    runtime = undefined
    await closing?.terminate()
  }
  const ask = async (request: (known: typeof runtime) => ReplayRequest): Promise<ReplayAnswer> => {
    worker ??= new Worker(new URL('./replay-worker.ts', import.meta.url), {
      execArgv: ['--import', 'tsx'],
      workerData: { storeRoot: store.root } satisfies ReplayThreadData,
    })
    worker.postMessage(request(runtime))
    let answer: ReplayAnswer
    try {
      const stopped = new AbortController()
      try {
        ;[answer] = (await Promise.race([
          once(worker, 'message', stopped),
          once(worker, 'exit', stopped).then(([code]) => {
            throw new Error(`the replaying thread stopped with code ${code}`)
          }),
        ])) as [ReplayAnswer]
      } finally {
        stopped.abort()
      }
    } catch (error) {
      await close()
      throw error
    }
    if (answer.held > limit) await close()
    if (answer.error !== undefined) throw new Error(answer.error)
    return answer
  }
  return {
    async replay(call) {
      const { entry, args } = call
      try {
        const answer = await ask((known) => ({
          call: { entry, args },
          ...(known === call.runtime ? {} : { runtime: call.runtime }),
        }))
        return { fingerprint: answer.fingerprint! }
      } finally {
        // A thread that is still there took the runtime, whether or not the call could be replayed.
        if (worker) runtime = call.runtime
      }
    },
    async load(module) {
      await ask(() => ({ load: module }))
    },
    close,
  }
}
