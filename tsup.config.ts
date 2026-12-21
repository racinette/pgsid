import { cp, mkdir, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { defineConfig } from 'tsup'

const goAssets = 'src/codegen/go/assets'
const packageSources = new Set(['typescript.txt.gz', 'go.txt.gz'])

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
      // The assets sit beside the bundle, where the generators look for them. The translated
      // evaluator's text in TypeScript and in Go is what the runtime packages are written from, in
      // a checkout; a generator names the evaluator's declarations and writes none of them.
      await cp(goAssets, outDir, {
        recursive: true,
        filter: (source) => !source.endsWith('.go') && !packageSources.has(basename(source)),
      })
      // The Go files written into a project go to `_go`, a directory the go tool skips, since a module whose
      // directory holds node_modules builds every package beneath it with `go build ./...`.
      await mkdir(join(outDir, '_go'), { recursive: true })
      for (const name of await readdir(goAssets)) {
        if (name.endsWith('.go')) await cp(join(goAssets, name), join(outDir, '_go', name))
      }
    },
  }
})
