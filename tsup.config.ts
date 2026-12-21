import { cp, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'tsup'
import { goRuntimeModuleFiles } from './src/codegen/go/runtime-source.js'

const goAssets = 'src/codegen/go/assets'

export default defineConfig((overrides) => {
  const outDir = overrides.outDir ?? 'dist'
  return {
    entry: ['src/bin.ts', 'src/language-server-bin.ts'],
    format: ['esm'],
    // Node reads a source map only under --enable-source-maps, so the package goes without them;
    // `tsup --sourcemap` writes them for a build that wants them.
    sourcemap: false,
    clean: true,
    target: 'es2022',
    platform: 'node',
    outDir,
    async onSuccess() {
      // The assets sit beside the bundle, where the generators look for them.
      await cp(goAssets, outDir, { recursive: true, filter: (source) => !source.endsWith('.go') })
      // The Go runtime files go to `_go`, a directory the go tool skips, since a module whose
      // directory holds node_modules builds every package beneath it with `go build ./...`.
      await mkdir(join(outDir, '_go'), { recursive: true })
      for (const name of await readdir(goAssets)) {
        if (name.endsWith('.go')) await cp(join(goAssets, name), join(outDir, '_go', name))
      }
      for (const path of goRuntimeModuleFiles) await cp(join('go', path), join(outDir, '_go', path))
      const rustValues = 'crates/pgsid/src'
      await mkdir(join(outDir, 'values'), { recursive: true })
      for (const name of await readdir(rustValues)) {
        if (name.endsWith('.rs')) await cp(join(rustValues, name), join(outDir, 'values', name))
      }
      await cp('src/codegen/rust/assets/evaluator-mod.rs', join(outDir, 'values/evaluator-mod.rs'))
    },
  }
})
