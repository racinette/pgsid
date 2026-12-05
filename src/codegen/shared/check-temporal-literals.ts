import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { checkRustAssetUrl } from './check-rust-assets.js'

type Read = { readonly kind: string }
type Reader = (text: unknown) => Read

const load = createRequire(import.meta.url)

// The packaged evaluator's own reading of a literal's text through the reader that has no zone
// tables, named by the literal's type prefix, such as `date` or `timetz`.
function readWithoutZones(prefix: string, text: string): Read {
  const runtime = load(
    fileURLToPath(checkRustAssetUrl('check-evaluation/checkruntime/runtime.js')),
  ) as { makeTextValue: (text: string) => unknown }
  const operations = load(
    fileURLToPath(checkRustAssetUrl('check-evaluation/pg_catalog/operations.js')),
  ) as Record<string, Reader>
  const name = `${prefix}FromConstantText`
  const reader = operations[name]
  if (typeof reader !== 'function') throw new Error(`The evaluator has no reader ${name}.`)
  return reader(runtime.makeTextValue(text))
}

// Whether a temporal literal needs the zone tables to be read: only text naming a zone, or one the
// session's zone or date order decides, leaves the reader without them undecided.
export function temporalLiteralNeedsZones(prefix: string, text: string): boolean {
  const kind = readWithoutZones(prefix, text).kind
  return kind === 'Unknown' || kind === 'Unimplemented'
}
