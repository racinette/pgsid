import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'tsup'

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
    publicDir: 'src/codegen/go/assets',
    // The Rust assets sit beside the bundle where the Rust generator looks for them.
    async onSuccess() {
      await cp('src/codegen/rust/assets/values', join(outDir, 'values'), { recursive: true })
    },
  }
})
