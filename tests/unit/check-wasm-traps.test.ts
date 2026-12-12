import { expect, it } from 'vitest'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import { transpileGo } from '../../tools/check-transpiler/typescript/go-wasm.js'
import { parseRust } from '../../tools/check-transpiler/typescript/rust-wasm.js'

// A module whose operations read past the end of memory, and whose clean-up is unreachable.
const trappingModule = (): Buffer => {
  const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes]
  const body = (...code: number[]) => [code.length + 1, 0, ...code]
  const exports: [string, number, number][] = [
    ['memory', 2, 0],
    ['alloc', 0, 0],
    ['parse', 0, 1],
    ['transpile', 0, 1],
    ['transpile_configured', 0, 1],
    ['output_ptr', 0, 2],
    ['output_len', 0, 2],
    ['_initialize', 0, 3],
    ['dispose', 0, 4],
  ]
  return Buffer.from([
    ...[0, 97, 115, 109, 1, 0, 0, 0],
    // Types: (i32) -> i32, () -> i32, () -> ().
    ...section(1, [3, 96, 1, 127, 1, 127, 96, 0, 1, 127, 96, 0, 0]),
    ...section(3, [5, 0, 1, 1, 2, 2]),
    ...section(5, [1, 0, 1]),
    ...section(
      7,
      [exports.length].concat(
        ...exports.map(([name, kind, index]) => [name.length, ...Buffer.from(name), kind, index]),
      ),
    ),
    ...section(10, [
      5,
      // alloc: i32.const 0
      ...body(65, 0, 11),
      // parse and transpile: i32.const -1; i32.load; end
      ...body(65, 127, 40, 2, 0, 11),
      // output_ptr and output_len: i32.const 0
      ...body(65, 0, 11),
      // _initialize: nothing
      ...body(11),
      // dispose: unreachable
      ...body(0, 11),
    ]),
  ])
}

it('reports the trap of the Rust parser, not a failure of a clean-up after it', () => {
  expect(() => parseRust('fn f() {}', trappingModule())).toThrow('memory access out of bounds')
})

it('reports the trap of the Go transpiler, not a failure of a clean-up after it', () => {
  expect(() => transpileGo(Buffer.from('{}'), trappingModule())).toThrow(
    'memory access out of bounds',
  )
})

it('reports the stack running out when the Rust parser reads source nested too deep', () => {
  const nested = Array.from({ length: 20_000 }).reduce<string>((inner) => `(${inner} + 1)`, 'x')
  expect(() =>
    parseRust(`fn f(x: i32) -> i32 { ${nested} }`, checkRustAsset('check-rust-parser.wasm')),
  ).toThrow(/Maximum call stack size exceeded|memory access out of bounds/)
})
