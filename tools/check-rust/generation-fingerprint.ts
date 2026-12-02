import { readFileSync } from 'node:fs'
import { checkRustAssetUrl } from '../../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../../src/codegen/shared/check-rust-source.js'
import { encode, fingerprint, type Encoded } from './generation-codec.js'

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

// The fingerprint of a call: its outcome and its arguments as the call left them. A runtime file
// carried exactly as the maintained sources have it stands by its path, so that a change to the
// runtime alone leaves the fingerprint as it was and is judged by what the carried checks reach.
// A replay also lets a file stand by its path when it is the content the recorded call carried,
// since replayed arguments hold the runtime of the recorded run.
export function callFingerprint(
  args: unknown[],
  outcome: { value: unknown } | { thrown: unknown },
  sources: ReadonlyMap<string, string>,
  recorded: Readonly<Record<string, string>> = {},
): CallFingerprint {
  const runtime: Record<string, string> = {}
  const carried = new Map<string, CarriedSource>()
  const maintained = (value: object): string | undefined => {
    const { path, source } = value as { path?: unknown; source?: unknown }
    if (typeof path !== 'string' || typeof source !== 'string') return undefined
    if (sources.get(path) === source) return fingerprint(source)
    if (recorded[path] === undefined) return undefined
    const hash = fingerprint(source)
    return recorded[path] === hash ? hash : undefined
  }
  const replace = (value: object): Encoded | undefined => {
    if (isCheckRustSource(value)) {
      const graph: CarriedSource = value.modules.map((module) => ({
        name: module.name,
        dependencies: [...module.dependencies],
        files: module.files.map((file) =>
          maintained(file) === undefined ? { path: file.path, text: file.source } : file.path,
        ),
      }))
      carried.set(JSON.stringify(graph), graph)
      return undefined
    }
    const hash = maintained(value)
    if (hash === undefined) return undefined
    const { path, source: _source, ...rest } = value as { path: string; source: string }
    runtime[path] = hash
    return Object.keys(rest).length ? ['A', path, encode(rest)] : ['A', path]
  }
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
  const encoded = encode(
    ['value' in outcome ? ['value', outcome.value] : ['thrown', thrown], args],
    { replace },
  )
  return { fingerprint: fingerprint(encoded), runtime, sources: [...carried.values()] }
}
