import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function checkRustAsset(name: string): Buffer {
  return readFileSync(checkRustAssetUrl(name))
}

// Where an asset lives: beside the sources in a checkout, beside the bundle once built.
export function checkRustAssetUrl(name: string): URL {
  const source = new URL(`../go/assets/${name}`, import.meta.url)
  const bundled = new URL(`./${name}`, import.meta.url)
  if (!existsSync(source) && !existsSync(bundled)) {
    const script =
      name === 'check-catalog-grammar.wasm'
        ? 'build-check-catalog-grammar.sh'
        : 'build-check-rust-wasm.sh'
    const build = new URL('../../../scripts/' + script, import.meta.url)
    if (!existsSync(build)) throw new Error(`Missing packaged CHECK Rust asset: ${name}`)
    execFileSync('bash', [fileURLToPath(build)], { stdio: 'inherit' })
  }
  return existsSync(source) ? source : bundled
}
