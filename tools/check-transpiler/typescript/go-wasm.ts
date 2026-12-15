import { readFileSync, writeFileSync } from 'node:fs'

interface Bridge {
  memory: { buffer: ArrayBufferLike }
  _initialize(): void
  alloc(size: number): number
  transpile(): number
  transpile_configured(): number
  references(): number
  declared(): number
  output_ptr(): number
  output_len(): number
}

// The names Go files select from the packages beneath an import path.
export function goReferences(
  sources: readonly string[],
  importPath: string,
  wasmBytes: Buffer,
): { package: string; name: string }[] {
  return JSON.parse(
    call(wasmBytes, Buffer.from(JSON.stringify({ sources, importPath })), 'references'),
  ) as { package: string; name: string }[]
}

// The names each Go file declares in its package's scope.
export function goDeclared(sources: readonly string[], wasmBytes: Buffer): string[][] {
  return JSON.parse(
    call(wasmBytes, Buffer.from(JSON.stringify({ sources })), 'declared'),
  ) as string[][]
}

export function transpileGo(
  ast: Uint8Array,
  wasmBytes: Buffer,
  options?: {
    immutableValueTypes: readonly string[]
    readonlyValueTypes?: readonly string[]
    split?: boolean
    schemaImportPath?: string
    runtimeFacts?: unknown
    emitFacts?: boolean
    emitDeclarations?: boolean
    checksPackage?: string
  },
): string {
  return options
    ? call(
        wasmBytes,
        Buffer.from(
          JSON.stringify({ ast: JSON.parse(Buffer.from(ast).toString('utf8')), options }),
        ),
        'transpile_configured',
      )
    : call(wasmBytes, ast, 'transpile')
}

// A document already written as JSON.stringify writes it reads the same embedded as it is, so it
// is not decoded and written again.
export function transpileGoDocument(
  ast: string,
  wasmBytes: Buffer,
  options: NonNullable<Parameters<typeof transpileGo>[2]>,
): string {
  return call(
    wasmBytes,
    Buffer.from(`{"ast":${ast},"options":${JSON.stringify(options)}}`),
    'transpile_configured',
  )
}

function call(
  wasmBytes: Buffer,
  input: Uint8Array,
  operation: 'transpile' | 'transpile_configured' | 'references' | 'declared',
): string {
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
    throw new Error('Go transpiler unexpectedly requires WASM imports')
  }
  const instance = new wasm.Instance(module)
  const bridge = instance.exports as unknown as Bridge
  bridge._initialize()
  const pointer = bridge.alloc(input.length) >>> 0
  new Uint8Array(bridge.memory.buffer, pointer, input.length).set(input)
  // The instance serves this one call and is dropped, so nothing in it is cleaned up: after a trap
  // its stack and state are left where they failed, and a clean-up call would fail too, hiding the
  // first error.
  const status = bridge[operation]()
  const result = Buffer.from(
    new Uint8Array(bridge.memory.buffer, bridge.output_ptr() >>> 0, bridge.output_len() >>> 0),
  ).toString('utf8')
  if (status !== 0) throw new Error(result)
  return result
}

if (process.argv[1]?.endsWith('/go-wasm.ts')) {
  const [wasmPath, astPath, outputPath] = process.argv.slice(2)
  if (!wasmPath || !astPath || !outputPath) {
    throw new Error('usage: go-wasm.ts WASM AST_JSON OUTPUT_GO')
  }
  const result = transpileGo(readFileSync(astPath), readFileSync(wasmPath))
  writeFileSync(outputPath, result)
}
