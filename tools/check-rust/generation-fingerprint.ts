import { readFileSync } from 'node:fs'
import { checkRustAssetUrl } from '../../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../../src/codegen/shared/check-rust-source.js'
import { encode, fingerprint, type Encoded } from './generation-codec.js'
import { checkRustReach } from './reach.js'

// The maintained runtime sources, by path, as the generator reads them.
export function maintainedRuntimeSources(): Map<string, string> {
  const source = JSON.parse(
    readFileSync(checkRustAssetUrl('check-rust-sources.json'), 'utf8'),
  ) as CheckRustSource
  return new Map(
    source.modules.flatMap((module) =>
      module.files.map((file) => [file.path, file.source] as const),
    ),
  )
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

export type CallFingerprint = {
  fingerprint: string
  // Runtime files carried as the maintained sources have them, by content hash.
  runtime: Record<string, string>
  // The runtime files the checks of every CHECK source in the call can reach.
  reach: string[]
}

// The fingerprint of a call: its outcome and its arguments as the call left them. A runtime file
// carried exactly as the maintained sources have it stands by its path, so that a change to the
// runtime alone leaves the fingerprint as it was and is judged by whether the checks reach it.
export function callFingerprint(
  args: unknown[],
  outcome: { value: unknown } | { thrown: unknown },
  sources: ReadonlyMap<string, string>,
): CallFingerprint {
  const runtime: Record<string, string> = {}
  const reach = new Set<string>()
  const replace = (value: object): Encoded | undefined => {
    if (isCheckRustSource(value)) for (const path of checkRustReach(value)) reach.add(path)
    const file = value as { path?: unknown; source?: unknown }
    if (
      Object.keys(value).length === 2 &&
      typeof file.path === 'string' &&
      typeof file.source === 'string' &&
      sources.get(file.path) === file.source
    ) {
      runtime[file.path] = fingerprint(file.source)
      return ['A', file.path]
    }
    return undefined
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
  return { fingerprint: fingerprint(encoded), runtime, reach: [...reach].sort() }
}
