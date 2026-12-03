import { readFileSync } from 'node:fs'
import { checkRustAssetUrl } from '../../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../../src/codegen/shared/check-rust-source.js'
import { createEncoder, encode, fingerprint, type Encoder } from './generation-codec.js'

// The maintained runtime sources as the generator reads them: the text of the source graph and
// each file's source by path.
export function maintainedRuntime(): { text: string; files: Map<string, string> } {
  const text = readFileSync(checkRustAssetUrl('check-rust-sources.json'), 'utf8')
  const source = JSON.parse(text) as CheckRustSource
  return {
    text,
    files: new Map(
      source.modules.flatMap((module) =>
        module.files.map((file) => [file.path, file.source] as const),
      ),
    ),
  }
}

const isCheckRustSource = (value: unknown): value is CheckRustSource =>
  typeof value === 'object' &&
  value !== null &&
  (value as { schemaVersion?: unknown }).schemaVersion === 1 &&
  Array.isArray((value as { modules?: unknown }).modules) &&
  (value as { modules: unknown[] }).modules.every(
    (module) =>
      typeof module === 'object' &&
      module !== null &&
      Array.isArray((module as { files?: unknown }).files),
  )

// A file of a carried source graph: a maintained file by its path, any other file with its text.
export type CarriedFile = string | { path: string; text: string }

export type CarriedSource = { name: string; dependencies: string[]; files: CarriedFile[] }[]

export type CallFingerprint = {
  fingerprint: string
  // Runtime files carried as the maintained sources have them, by content hash.
  runtime: Record<string, string>
  // Every source graph the call took or returned.
  sources: CarriedSource[]
}

// The fingerprint of a call: its arguments as the call left them and its outcome. A runtime file
// carried exactly as the maintained sources have it stands by its path, so that a change to the
// runtime alone leaves the fingerprint as it was and is judged by what the carried checks reach.
// A replay also lets a file stand by its path when it is the content the recorded call carried,
// since replayed arguments hold the runtime of the recorded run. A fingerprinter keeps the units its
// encoder wrote, so that the calls of a run fingerprint an argument they share by comparing it, and
// takes the frozen ones of the encoder that wrote the calls' arguments.
export function callFingerprinter(
  sources: ReadonlyMap<string, string>,
  recorded: Readonly<Record<string, string>> = {},
  frozenFrom?: Encoder,
): (args: unknown[], outcome: { value: unknown } | { thrown: unknown }) => CallFingerprint {
  const maintainedHashes = new Map<string, string>()
  const maintained = (value: object): string | undefined => {
    const { path, source } = value as { path?: unknown; source?: unknown }
    if (typeof path !== 'string' || typeof source !== 'string') return undefined
    if (sources.get(path) === source) {
      let hash = maintainedHashes.get(path)
      if (hash === undefined) maintainedHashes.set(path, (hash = fingerprint(source)))
      return hash
    }
    if (recorded[path] === undefined) return undefined
    const hash = fingerprint(source)
    return recorded[path] === hash ? hash : undefined
  }
  type Effect = { runtime: [string, string] } | { graph: CarriedSource }
  let runtime: Record<string, string> = {}
  let carried = new Map<string, CarriedSource>()
  const encoder = createEncoder({
    frozenFrom,
    replace: (value, report) => {
      if (isCheckRustSource(value)) {
        const graph: CarriedSource = value.modules.map((module) => ({
          name: module.name,
          dependencies: [...module.dependencies],
          files: module.files.map((file) =>
            maintained(file) === undefined ? { path: file.path, text: file.source } : file.path,
          ),
        }))
        report({ graph } satisfies Effect)
        return undefined
      }
      const hash = maintained(value)
      if (hash === undefined) return undefined
      const { path, source: _source, ...rest } = value as { path: string; source: string }
      report({ runtime: [path, hash] } satisfies Effect)
      return Object.keys(rest).length ? ['A', path, encode(rest)] : ['A', path]
    },
    effect: (effect) => {
      const known = effect as Effect
      if ('graph' in known) carried.set(JSON.stringify(known.graph), known.graph)
      else runtime[known.runtime[0]] = known.runtime[1]
    },
  })
  return (args, outcome) => {
    runtime = {}
    carried = new Map()
    const thrown =
      'thrown' in outcome
        ? outcome.thrown instanceof Error
          ? {
              name: outcome.thrown.constructor.name,
              message: outcome.thrown.message,
              fields: { ...outcome.thrown },
            }
          : outcome.thrown
        : undefined
    const encoded = encoder.encode(
      [args, 'value' in outcome ? ['value', outcome.value] : ['thrown', thrown]],
      args,
    )
    return { fingerprint: fingerprint(encoded), runtime, sources: [...carried.values()] }
  }
}

export const callFingerprint = (
  args: unknown[],
  outcome: { value: unknown } | { thrown: unknown },
  sources: ReadonlyMap<string, string>,
  recorded: Readonly<Record<string, string>> = {},
): CallFingerprint => callFingerprinter(sources, recorded)(args, outcome)
