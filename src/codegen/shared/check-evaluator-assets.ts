import { gunzipSync, gzipSync } from 'node:zlib'
import { checkRustAsset } from './check-rust-assets.js'
import type { CheckRustRuntimeTranslation } from './check-rust-transpile.js'

// The evaluator as it is translated when the package is built. What translating checks against it
// needs is one file, whatever they are translated to; each target's declarations are two, an index
// and their texts one after another, so that a run decodes only the texts it keeps.

export type CheckEvaluatorRuntime = Pick<
  CheckRustRuntimeTranslation,
  'items' | 'parserFacts' | 'typescriptFacts' | 'typescriptGrowing'
>

const directory = 'check-evaluation'
const packed = (value: unknown): Buffer => gzipSync(JSON.stringify(value))
const unpacked = (name: string): Buffer => gunzipSync(checkRustAsset(`${directory}/${name}`))

const freezeDeep = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) freezeDeep(entry)
    Object.freeze(value)
  }
  return value
}

// Checks are translated against the evaluator's declarations; its bodies change nothing about
// their own output.
export const checkEvaluatorRuntimeAsset = (
  runtime: CheckEvaluatorRuntime,
): Record<string, Buffer> => ({
  'runtime.json.gz': packed({
    items: runtime.items.map((item) => (item.kind === 'function' ? { ...item, body: [] } : item)),
    parserFacts: runtime.parserFacts,
    typescriptFacts: runtime.typescriptFacts,
    typescriptGrowing: runtime.typescriptGrowing,
  }),
  'bodies.json.gz': packed(
    Object.fromEntries(
      runtime.items
        .filter(
          (item): item is Extract<(typeof runtime.items)[number], { kind: 'function' }> =>
            item.kind === 'function',
        )
        .map((item) => [item.name, item.body]),
    ),
  ),
})

// Every translation of a run reads this one object, so it is frozen: none can change what a later
// one reads.
let runtime: CheckEvaluatorRuntime | undefined
export const checkEvaluatorRuntime = (): CheckEvaluatorRuntime =>
  (runtime ??= freezeDeep(
    JSON.parse(unpacked('runtime.json.gz').toString('utf8')) as CheckEvaluatorRuntime,
  ))

// Function bodies for static outcome analysis, loaded lazily only when expression codegen runs.
let bodies: Readonly<Record<string, readonly unknown[]>> | undefined
export const checkEvaluatorBodies = (): Readonly<Record<string, readonly unknown[]>> =>
  (bodies ??= JSON.parse(unpacked('bodies.json.gz').toString('utf8')) as Readonly<
    Record<string, readonly unknown[]>
  >)

export const checkEvaluatorTextAssets = (
  name: string,
  index: unknown,
  texts: readonly string[],
): Record<string, Buffer> => ({
  [`${name}.json.gz`]: packed({ index, lengths: texts.map((text) => Buffer.byteLength(text)) }),
  [`${name}.txt.gz`]: gzipSync(texts.join('')),
})

export function readCheckEvaluatorTexts<Index>(name: string): {
  index: Index
  text: (position: number) => string
} {
  const { index, lengths } = JSON.parse(unpacked(`${name}.json.gz`).toString('utf8')) as {
    index: Index
    lengths: number[]
  }
  // The texts are read with the first one asked for: a build that names the evaluator's
  // declarations and writes none of them reads the index alone.
  let texts: Buffer | undefined
  const ends: number[] = []
  let end = 0
  for (const length of lengths) ends.push((end += length))
  return {
    index,
    text: (position) =>
      (texts ??= unpacked(`${name}.txt.gz`)).toString(
        'utf8',
        ends[position]! - lengths[position]!,
        ends[position],
      ),
  }
}
