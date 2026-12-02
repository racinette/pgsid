import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import type { CheckRustSource } from '../../src/codegen/shared/check-rust-source.js'
import {
  translateCheckRustChecks,
  translateCheckRustRuntime,
  type CheckRustRuntimeTranslation,
} from '../../src/codegen/shared/check-rust-transpile.js'
import {
  checkRustRuntimeDirectory,
  ownDirectory,
  trimVariants,
  useVariant,
} from './rust-runtime.js'
import { moduleClosure, moduleGraph } from './suite-graph.js'

// The runtime is translated once per variant and each parity group translates only its checks.
// The key covers everything the translation reads: the runtime modules, the translator assets
// and every module the translator imports, so a changed translator never reuses a stale runtime.
const translatorModule = 'src/codegen/shared/check-rust-transpile.ts'
const translatorAssets = [
  'check-rust-parser.wasm',
  'check-go-transpiler.wasm',
  'check-ts-prelude.ts',
]

let translatorKey: string | undefined
const translations = new Map<string, Promise<CheckRustRuntimeTranslation>>()

function variantKey(source: CheckRustSource, schemaImportPath: string): string {
  if (!translatorKey) {
    const hash = createHash('sha256')
    const root = process.cwd()
    for (const path of [
      ...moduleClosure(moduleGraph(root, [translatorModule]), translatorModule),
    ].sort())
      hash.update(path).update(readFileSync(join(root, path)))
    for (const name of translatorAssets) hash.update(name).update(checkRustAsset(name))
    translatorKey = hash.digest('hex')
  }
  return createHash('sha256')
    .update(translatorKey)
    .update(schemaImportPath)
    .update(JSON.stringify(source.modules.filter((module) => module.name !== 'checks')))
    .digest('hex')
    .slice(0, 32)
}

async function runtimeTranslation(
  source: CheckRustSource,
  schemaImportPath: string,
  key: string,
): Promise<CheckRustRuntimeTranslation> {
  await ownDirectory(checkRustRuntimeDirectory)
  const target = join(checkRustRuntimeDirectory, key)
  const path = join(target, 'translation.json')
  try {
    const translation = JSON.parse(await readFile(path, 'utf8')) as CheckRustRuntimeTranslation
    await useVariant(target)
    return translation
  } catch {
    // Not translated yet.
  }
  const translation = translateCheckRustRuntime(source, schemaImportPath)
  await mkdir(target, { recursive: true })
  const partial = `${path}.${process.pid}`
  try {
    await writeFile(partial, JSON.stringify(translation))
    await rename(partial, path)
  } finally {
    await rm(partial, { force: true })
  }
  await trimVariants(checkRustRuntimeDirectory)
  return translation
}

export type CheckRustTranslation = ReturnType<typeof translateCheckRustChecks> & {
  variant: string
}

export async function checkRustTranslation(
  source: CheckRustSource,
  schemaImportPath: string,
): Promise<CheckRustTranslation> {
  const key = variantKey(source, schemaImportPath)
  let runtime = translations.get(key)
  if (!runtime) {
    runtime = runtimeTranslation(source, schemaImportPath, key)
    translations.set(key, runtime)
    runtime.catch(() => translations.delete(key))
  }
  const translation = await runtime
  const variant = join(checkRustRuntimeDirectory, key)
  // Another run may have trimmed the variant since this process translated it.
  await mkdir(variant, { recursive: true })
  await useVariant(variant)
  return { ...translateCheckRustChecks(source, translation, schemaImportPath), variant }
}
