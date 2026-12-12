import { readFileSync, writeFileSync } from 'node:fs'

interface Bridge {
  memory: { buffer: ArrayBufferLike }
  alloc(size: number): number
  parse(): number
  output_ptr(): number
  output_len(): number
}

export function parseRust(source: string, wasmBytes: Buffer): string {
  const bytes = new Uint8Array(wasmBytes.length)
  bytes.set(wasmBytes)
  const wasm = (
    globalThis as unknown as {
      WebAssembly: {
        Module: { new (bytes: Uint8Array): unknown; imports(module: unknown): unknown[] }
        Instance: new (module: unknown) => { exports: unknown }
      }
    }
  ).WebAssembly
  const module = new wasm.Module(bytes)
  if (wasm.Module.imports(module).length !== 0) {
    throw new Error('Rust AST parser unexpectedly requires WASM imports')
  }
  const instance = new wasm.Instance(module)
  const bridge = instance.exports as unknown as Bridge
  const input = Buffer.from(source, 'utf8')
  const pointer = bridge.alloc(input.length) >>> 0
  new Uint8Array(bridge.memory.buffer, pointer, input.length).set(input)
  // The instance serves this one call and is dropped, so nothing in it is cleaned up: after a trap
  // its stack and state are left where they failed, and a clean-up call would fail too, hiding the
  // first error.
  const status = bridge.parse()
  const result = Buffer.from(
    new Uint8Array(bridge.memory.buffer, bridge.output_ptr() >>> 0, bridge.output_len() >>> 0),
  ).toString('utf8')
  if (status !== 0) throw new Error(result)
  return result
}

if (process.argv[1]?.endsWith('/rust-wasm.ts')) {
  const [wasmPath, rustPath, outputPath] = process.argv.slice(2)
  if (!wasmPath || !rustPath || !outputPath) {
    throw new Error('usage: rust-wasm.ts WASM RUST_SOURCE OUTPUT_AST_JSON')
  }
  const result = parseRust(readFileSync(rustPath, 'utf8'), readFileSync(wasmPath))
  writeFileSync(outputPath, result)
}
