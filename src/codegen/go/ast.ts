import { existsSync, readFileSync } from 'node:fs'
import { generatedHeaderLine } from '../generated-header.js'

export interface GoImport {
  alias?: string
  path: string
}

export interface GoField {
  names?: string[]
  type: GoExpression
  tag?: string
  sqlNullable?: boolean
  sqlJson?: boolean
  jsonValidation?: { contract: string; column: string; query: string }
  // Whether the value is an array, or one of a domain over an array.
  array?: boolean
  // What an array is read with: the names an error has, where its numbers of dimensions are declared,
  // its elements' collation where they are text of one that is known, and the interface that arrays of
  // several numbers share, with their types.
  arrayColumn?: {
    query: string
    column: string
    setting: string
    collation?: GoExpression
    choice?: { type: GoExpression; members: readonly GoExpression[] }
  }
}

export type GoExpression =
  | { kind: 'ident'; name: string }
  | { kind: 'parsed'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'index'; left: GoExpression; right: GoExpression }
  | { kind: 'index-list'; left: GoExpression; elements: GoExpression[] }
  | { kind: 'selector'; left: GoExpression; name: string }
  | { kind: 'pointer'; type: GoExpression }
  | { kind: 'slice'; type: GoExpression }
  | { kind: 'map'; left: GoExpression; right: GoExpression }
  | { kind: 'struct'; fields: GoField[] }
  | { kind: 'interface'; fields?: GoField[] }
  | { kind: 'function-type'; parameters: GoField[]; results: GoField[] }
  | { kind: 'function-literal'; parameters: GoField[]; results: GoField[]; body: GoStatement[] }
  | { kind: 'ellipsis'; type: GoExpression }
  | { kind: 'number'; value: string }
  | { kind: 'call'; expression: GoExpression; arguments: GoExpression[] }
  | { kind: 'unary'; operator: '&' | '*' | '!'; expression: GoExpression }
  | { kind: 'binary'; operator: '!=' | '==' | '&&' | '||'; left: GoExpression; right: GoExpression }
  | { kind: 'composite'; type: GoExpression; elements: GoExpression[] }
  | { kind: 'key-value'; left: GoExpression; right: GoExpression }

export type GoStatement =
  | { kind: 'assign'; targets: GoExpression[]; expressions: GoExpression[]; operator: ':=' | '=' }
  | { kind: 'local-type'; name: string; type: GoExpression }
  | { kind: 'var'; name: string; type: GoExpression }
  | { kind: 'return'; expressions: GoExpression[] }
  | { kind: 'expression-statement' | 'defer'; expression: GoExpression }
  | { kind: 'if'; init?: GoStatement; condition: GoExpression; body: GoStatement[] }
  | { kind: 'for'; condition: GoExpression; body: GoStatement[] }

export type GoDeclaration =
  | { kind: 'type'; name: string; doc?: string; type: GoExpression; typeParams?: GoField[] }
  | { kind: 'alias'; name: string; doc?: string; type: GoExpression; typeParams?: GoField[] }
  | { kind: 'const' | 'var'; name: string; type?: GoExpression; expression: GoExpression }
  | {
      kind: 'function'
      name: string
      doc?: string
      typeParams?: GoField[]
      receiver?: GoField[]
      parameters: GoField[]
      results: GoField[]
      body: GoStatement[]
    }

export interface GoFile {
  package: string
  imports: GoImport[]
  declarations: GoDeclaration[]
  source?: string
  // Comments to keep before the package clause, such as a license notice, each whole.
  notices?: readonly string[]
}

interface GoAstExports {
  memory: { buffer: ArrayBufferLike }
  _initialize(): void
  alloc(size: number): number
  render(): number
  output_ptr(): number
  output_len(): number
  dispose(): void
}

let bridgeModule: unknown

export const go = {
  index: (left: GoExpression, right: GoExpression): GoExpression => ({
    kind: 'index',
    left,
    right,
  }),
  // A generic type of several type arguments.
  indexList: (left: GoExpression, elements: GoExpression[]): GoExpression => ({
    kind: 'index-list',
    left,
    elements,
  }),
  ident: (name: string): GoExpression => ({ kind: 'ident', name }),
  parsed: (value: string): GoExpression => ({ kind: 'parsed', value }),
  string: (value: string): GoExpression => ({ kind: 'string', value }),
  selector: (left: GoExpression, name: string): GoExpression => ({ kind: 'selector', left, name }),
  pointer: (type: GoExpression): GoExpression => ({ kind: 'pointer', type }),
  slice: (type: GoExpression): GoExpression => ({ kind: 'slice', type }),
  map: (key: GoExpression, value: GoExpression): GoExpression => ({
    kind: 'map',
    left: key,
    right: value,
  }),
  struct: (fields: GoField[]): GoExpression => ({ kind: 'struct', fields }),
  interface: (fields: GoField[]): GoExpression => ({ kind: 'interface', fields }),
  functionType: (parameters: GoField[], results: GoField[]): GoExpression => ({
    kind: 'function-type',
    parameters,
    results,
  }),
  ellipsis: (type: GoExpression): GoExpression => ({ kind: 'ellipsis', type }),
  number: (value: number | bigint): GoExpression => ({ kind: 'number', value: String(value) }),
  call: (expression: GoExpression, arguments_: GoExpression[] = []): GoExpression => ({
    kind: 'call',
    expression,
    arguments: arguments_,
  }),
  dereference: (expression: GoExpression): GoExpression => ({
    kind: 'unary',
    operator: '*',
    expression,
  }),
  address: (expression: GoExpression): GoExpression => ({
    kind: 'unary',
    operator: '&',
    expression,
  }),
  notEqual: (left: GoExpression, right: GoExpression): GoExpression => ({
    kind: 'binary',
    operator: '!=',
    left,
    right,
  }),
  equal: (left: GoExpression, right: GoExpression): GoExpression => ({
    kind: 'binary',
    operator: '==',
    left,
    right,
  }),
  and: (left: GoExpression, right: GoExpression): GoExpression => ({
    kind: 'binary',
    operator: '&&',
    left,
    right,
  }),
  not: (expression: GoExpression): GoExpression => ({ kind: 'unary', operator: '!', expression }),
  composite: (type: GoExpression, elements: GoExpression[] = []): GoExpression => ({
    kind: 'composite',
    type,
    elements,
  }),
  keyValue: (name: string, value: GoExpression): GoExpression => ({
    kind: 'key-value',
    left: go.ident(name),
    right: value,
  }),
  assign: (
    targets: GoExpression[],
    expressions: GoExpression[],
    operator: ':=' | '=' = ':=',
  ): GoStatement => ({ kind: 'assign', targets, expressions, operator }),
  localType: (name: string, type: GoExpression): GoStatement => ({
    kind: 'local-type',
    name,
    type,
  }),
  variable: (name: string, type: GoExpression): GoStatement => ({ kind: 'var', name, type }),
  return: (...expressions: GoExpression[]): GoStatement => ({ kind: 'return', expressions }),
  expression: (expression: GoExpression): GoStatement => ({
    kind: 'expression-statement',
    expression,
  }),
  defer: (expression: GoExpression): GoStatement => ({ kind: 'defer', expression }),
  if: (condition: GoExpression, body: GoStatement[], init?: GoStatement): GoStatement => ({
    kind: 'if',
    condition,
    body,
    ...(init ? { init } : {}),
  }),
  for: (condition: GoExpression, body: GoStatement[]): GoStatement => ({
    kind: 'for',
    condition,
    body,
  }),
  function: (
    name: string,
    parameters: GoField[],
    results: GoField[],
    body: GoStatement[],
    receiver?: GoField[],
    typeParams?: GoField[],
    doc?: string,
  ): GoDeclaration => ({
    kind: 'function',
    name,
    ...(doc ? { doc } : {}),
    parameters,
    results,
    body,
    ...(receiver ? { receiver } : {}),
    ...(typeParams ? { typeParams } : {}),
  }),
  any: (): GoExpression => ({ kind: 'ident', name: 'any' }),
  type: (
    name: string,
    type: GoExpression,
    typeParams?: GoField[],
    doc?: string,
  ): GoDeclaration => ({
    kind: 'type',
    name,
    ...(doc ? { doc } : {}),
    type,
    ...(typeParams ? { typeParams } : {}),
  }),
  alias: (
    name: string,
    type: GoExpression,
    typeParams?: GoField[],
    doc?: string,
  ): GoDeclaration => ({
    kind: 'alias',
    name,
    ...(doc ? { doc } : {}),
    type,
    ...(typeParams ? { typeParams } : {}),
  }),
  const: (name: string, expression: GoExpression, type?: GoExpression): GoDeclaration => ({
    kind: 'const',
    name,
    ...(type ? { type } : {}),
    expression,
  }),
  var: (name: string, expression: GoExpression): GoDeclaration => ({
    kind: 'var',
    name,
    expression,
  }),
}

// The names declarations select from the runtime package and from the project's own, which decide
// the files of the project's.
export function goValueNames(declarations: readonly GoDeclaration[]): Set<string> {
  return new Set([
    ...goSelectedNames(declarations, 'pgsid'),
    ...goSelectedNames(declarations, 'pgsiddb'),
  ])
}

// The names declarations select from the package imported as `alias`.
export function goSelectedNames(
  declarations: readonly GoDeclaration[],
  alias: string,
): Set<string> {
  const names = new Set<string>()
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(visit)
    const expression = node as Partial<Extract<GoExpression, { kind: 'selector' }>>
    if (
      expression.kind === 'selector' &&
      expression.left?.kind === 'ident' &&
      expression.left.name === alias
    )
      names.add(expression.name!)
    Object.values(node).forEach(visit)
  }
  visit(declarations)
  return names
}

export function printGoFile(file: GoFile): string {
  const runtime = loadBridge()
  const { notices = [], ...rest } = file
  // The block comments that open a runtime source, such as its license, stay above its package.
  const sourceNotices =
    file.source?.match(/^(?:\s*\/\*[\s\S]*?\*\/\s*)+/u)?.[0].match(/\/\*[\s\S]*?\*\//gu) ?? []
  const input = Buffer.from(
    JSON.stringify({
      ...rest,
      comments: [generatedHeaderLine('go'), ...notices, ...sourceNotices],
    }),
  )
  const pointer = runtime.alloc(input.length) >>> 0
  try {
    new Uint8Array(runtime.memory.buffer, pointer, input.length).set(input)
    const status = runtime.render()
    const output = Buffer.from(
      new Uint8Array(runtime.memory.buffer, runtime.output_ptr() >>> 0, runtime.output_len() >>> 0),
    ).toString('utf8')
    if (status !== 0) throw new Error(output)
    return output
  } finally {
    runtime.dispose()
  }
}

const loadBridge = (): GoAstExports => {
  const wasm = (
    globalThis as unknown as {
      WebAssembly: {
        Module: {
          new (bytes: Buffer): unknown
          imports(module: unknown): unknown[]
        }
        Instance: new (module: unknown) => { exports: unknown }
      }
    }
  ).WebAssembly
  let module = bridgeModule
  if (!module) {
    const source = new URL('./assets/go-ast.wasm', import.meta.url)
    const bundled = new URL('./go-ast.wasm', import.meta.url)
    const bytes = readFileSync(existsSync(source) ? source : bundled)
    module = new wasm.Module(bytes)
    const imports = wasm.Module.imports(module)
    if (imports.length) throw new Error('The Go AST bridge unexpectedly requires runtime imports')
    bridgeModule = module
  }
  const instance = new wasm.Instance(module)
  const exports = instance.exports as GoAstExports
  exports._initialize()
  return exports
}
