import { generatedHeaderLine } from '../generated-header.js'
import { rustStringLiteral } from '../shared/rust-literals.js'

// Generated Rust is built as a syntax tree and printed here, so that no generated declaration is
// assembled from text. The printer writes one statement per line with four-space indentation, the
// layout rustfmt gives code of this shape.

export type RustType =
  // `unequal` marks a type that has no `PartialEq`, which nothing printed shows.
  | { kind: 'path'; path: string[]; generics?: RustType[]; unequal?: boolean }
  | { kind: 'reference'; type: RustType; mutable?: boolean; lifetime?: string }
  | { kind: 'tuple'; items: RustType[] }
  | { kind: 'slice'; type: RustType }
  | { kind: 'impl'; bounds: RustType[] }
  | { kind: 'dyn'; bounds: RustType[] }
  | { kind: 'function'; parameters: RustType[]; result?: RustType }
  | { kind: 'infer' }
  // What an associated type of a trait is, among the trait's parameters.
  | { kind: 'binding'; name: string; type: RustType }
  // The value of a const generic parameter.
  | { kind: 'number'; value: number }
  | { kind: 'lifetime'; name: string }

export type RustPattern =
  | { kind: 'ident'; name: string; mutable?: boolean; reference?: boolean }
  | { kind: 'wild' }
  | { kind: 'path'; path: string[] }
  | { kind: 'tuple-struct'; path: string[]; items: RustPattern[] }
  | {
      kind: 'struct'
      path: string[]
      fields: { name: string; pattern?: RustPattern }[]
      rest?: boolean
    }
  | { kind: 'tuple'; items: RustPattern[] }
  | { kind: 'literal'; value: RustExpression }
  | { kind: 'or'; items: RustPattern[] }
  | { kind: 'reference'; pattern: RustPattern }

export type RustExpression =
  | { kind: 'path'; path: string[]; generics?: RustType[] }
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'char'; value: string }
  | { kind: 'call'; callee: RustExpression; arguments: RustExpression[] }
  | {
      kind: 'method'
      receiver: RustExpression
      name: string
      generics?: RustType[]
      arguments: RustExpression[]
    }
  | { kind: 'field'; receiver: RustExpression; name: string }
  | { kind: 'index'; receiver: RustExpression; index: RustExpression }
  | {
      kind: 'struct'
      path: string[]
      fields: { name: string; value?: RustExpression }[]
      base?: RustExpression
    }
  | { kind: 'tuple'; items: RustExpression[] }
  | { kind: 'array'; items: RustExpression[] }
  | { kind: 'macro'; name: string; arguments: RustExpression[]; delimiter?: '(' | '[' }
  | { kind: 'unary'; operator: '!' | '-' | '*' | '&' | '&mut '; operand: RustExpression }
  | { kind: 'binary'; operator: string; left: RustExpression; right: RustExpression }
  | { kind: 'cast'; value: RustExpression; type: RustType }
  | { kind: 'try'; value: RustExpression }
  | { kind: 'await'; value: RustExpression }
  | {
      kind: 'closure'
      parameters: { pattern: RustPattern; type?: RustType }[]
      body: RustExpression
      move?: boolean
    }
  | {
      kind: 'block'
      statements: RustStatement[]
      unsafe?: boolean
      async?: boolean
      move?: boolean
    }
  | {
      kind: 'if'
      condition: RustExpression
      then: RustStatement[]
      else?: RustStatement[] | RustExpression
    }
  | {
      kind: 'if-let'
      pattern: RustPattern
      value: RustExpression
      then: RustStatement[]
      else?: RustStatement[]
    }
  | {
      kind: 'match'
      value: RustExpression
      arms: { pattern: RustPattern; guard?: RustExpression; body: RustExpression }[]
    }
  | { kind: 'return'; value?: RustExpression }
  | { kind: 'range'; from?: RustExpression; to?: RustExpression; inclusive?: boolean }
  | { kind: 'paren'; value: RustExpression }
  | { kind: 'qualified'; type: RustType; trait: RustType; name: string }
  // A type given to a macro.
  | { kind: 'type'; type: RustType }

export type RustStatement =
  | {
      kind: 'let'
      pattern: RustPattern
      type?: RustType
      value?: RustExpression
      else?: RustStatement[]
    }
  | { kind: 'expression'; value: RustExpression; semicolon?: boolean }
  | { kind: 'item'; item: RustItem }
  | { kind: 'for'; pattern: RustPattern; iterable: RustExpression; body: RustStatement[] }
  | { kind: 'while'; condition: RustExpression; body: RustStatement[] }

export type RustAttribute = { path: string; arguments?: string[] }
export type RustVisibility = 'pub' | 'pub(crate)' | 'pub(super)' | undefined
export type RustGeneric = { name: string; bounds?: RustType[]; lifetime?: boolean }
export type RustField = {
  name?: string
  type: RustType
  visibility?: RustVisibility
  attributes?: RustAttribute[]
  doc?: string
}
export type RustVariant = {
  name: string
  fields?: { kind: 'tuple' | 'struct'; items: RustField[] }
  attributes?: RustAttribute[]
  doc?: string
}
export type RustFunction = {
  kind: 'fn'
  name: string
  visibility?: RustVisibility
  async?: boolean
  generics?: RustGeneric[]
  receiver?: '&self' | '&mut self' | 'self' | 'mut self'
  parameters: { pattern: RustPattern; type: RustType }[]
  result?: RustType
  where?: { type: RustType; bounds: RustType[] }[]
  body?: RustStatement[]
  attributes?: RustAttribute[]
  doc?: string
}

export type RustItem =
  | { kind: 'use'; path: string; visibility?: RustVisibility }
  | {
      kind: 'struct'
      name: string
      visibility?: RustVisibility
      generics?: RustGeneric[]
      fields: { kind: 'tuple' | 'struct' | 'unit'; items: RustField[] }
      attributes?: RustAttribute[]
      doc?: string
    }
  | {
      kind: 'enum'
      name: string
      visibility?: RustVisibility
      generics?: RustGeneric[]
      variants: RustVariant[]
      attributes?: RustAttribute[]
      doc?: string
    }
  | {
      kind: 'impl'
      generics?: RustGeneric[]
      trait?: RustType
      type: RustType
      where?: { type: RustType; bounds: RustType[] }[]
      items: (
        | RustFunction
        | { kind: 'type'; name: string; type: RustType }
        | { kind: 'const'; name: string; type: RustType; value: RustExpression }
        | { kind: 'macro'; path: string[] }
      )[]
      attributes?: RustAttribute[]
    }
  | RustFunction
  | {
      kind: 'type'
      name: string
      visibility?: RustVisibility
      generics?: RustGeneric[]
      type: RustType
      doc?: string
    }
  | {
      kind: 'const'
      name: string
      visibility?: RustVisibility
      type: RustType
      value: RustExpression
      doc?: string
    }
  // A macro of the runtime crate that writes items.
  | { kind: 'macro'; path: string[]; arguments: RustExpression[] }
  | {
      kind: 'mod'
      name: string
      visibility?: RustVisibility
      items?: RustItem[]
      attributes?: RustAttribute[]
    }

// The standard library's items generated code names, each by its global path: a generated module
// declares items named for the user's objects, and one of them may take the name of a prelude
// item, which an unqualified name would then reach instead.
const rustStdPaths = {
  Option: ['', 'core', 'option', 'Option'],
  Some: ['', 'core', 'option', 'Option', 'Some'],
  None: ['', 'core', 'option', 'Option', 'None'],
  Result: ['', 'core', 'result', 'Result'],
  Ok: ['', 'core', 'result', 'Result', 'Ok'],
  Err: ['', 'core', 'result', 'Result', 'Err'],
  String: ['', 'std', 'string', 'String'],
  Vec: ['', 'std', 'vec', 'Vec'],
  Box: ['', 'std', 'boxed', 'Box'],
  From: ['', 'core', 'convert', 'From'],
  Default: ['', 'core', 'default', 'Default'],
  Send: ['', 'core', 'marker', 'Send'],
  Sync: ['', 'core', 'marker', 'Sync'],
  Error: ['', 'std', 'error', 'Error'],
} as const
export type RustStdName = keyof typeof rustStdPaths

/** The global path of a standard library item. */
export const rustStdPath = (name: RustStdName, ...rest: string[]): string[] => [
  ...rustStdPaths[name],
  ...rest,
]

/** Whether a type is the standard library item `name`, as `rust.std` builds it. */
export const isRustStd = (type: RustType | undefined, name: RustStdName): boolean =>
  type?.kind === 'path' &&
  type.path.length === rustStdPaths[name].length &&
  type.path.every((segment, index) => segment === rustStdPaths[name][index])

// Expressions known to be references already, which a borrow passes on as they are: borrowing one
// again only makes a reference the compiler dereferences at once.
const references = new WeakSet<RustExpression>()

export const rust = {
  path: (...path: string[]): RustType => ({ kind: 'path', path }),
  generic: (path: string | string[], ...generics: RustType[]): RustType => ({
    kind: 'path',
    path: typeof path === 'string' ? [path] : path,
    generics,
  }),
  std: (name: RustStdName, ...generics: RustType[]): RustType => ({
    kind: 'path',
    path: rustStdPath(name),
    ...(generics.length ? { generics } : {}),
  }),
  option: (type: RustType): RustType => rust.std('Option', type),
  vec: (type: RustType): RustType => rust.std('Vec', type),
  result: (ok: RustType, error: RustType): RustType => rust.std('Result', ok, error),
  // A standard library item's path as an expression, such as `Vec::new`.
  stdValue: (name: RustStdName, ...rest: string[]): RustExpression => ({
    kind: 'path',
    path: rustStdPath(name, ...rest),
  }),
  // `Box<dyn Error + Sync + Send>`, the error a trait of tokio-postgres returns.
  boxError: (): RustType =>
    rust.std('Box', {
      kind: 'dyn',
      bounds: [rust.std('Error'), rust.std('Sync'), rust.std('Send')],
    }),
  ref: (type: RustType, lifetime?: string): RustType => ({
    kind: 'reference',
    type,
    ...(lifetime ? { lifetime } : {}),
  }),
  ident: (name: string): RustExpression => ({ kind: 'path', path: [name] }),
  expressionPath: (...path: string[]): RustExpression => ({ kind: 'path', path }),
  string: (value: string): RustExpression => ({ kind: 'string', value }),
  number: (value: number | bigint | string): RustExpression => ({
    kind: 'number',
    value: String(value),
  }),
  bool: (value: boolean): RustExpression => ({ kind: 'bool', value }),
  call: (callee: RustExpression, ...arguments_: RustExpression[]): RustExpression => ({
    kind: 'call',
    callee,
    arguments: arguments_,
  }),
  method: (
    receiver: RustExpression,
    name: string,
    ...arguments_: RustExpression[]
  ): RustExpression => ({
    kind: 'method',
    receiver,
    name,
    arguments: arguments_,
  }),
  field: (receiver: RustExpression, name: string): RustExpression => ({
    kind: 'field',
    receiver,
    name,
  }),
  try: (value: RustExpression): RustExpression => ({ kind: 'try', value }),
  await: (value: RustExpression): RustExpression => ({ kind: 'await', value }),
  ref_: (operand: RustExpression): RustExpression => ({ kind: 'unary', operator: '&', operand }),
  // Marks an expression whose value is a reference, such as a closure's binding of a borrowed
  // item or a method that returns one.
  reference: (expression: RustExpression): RustExpression => {
    references.add(expression)
    return expression
  },
  // A reference to an expression's value: the expression itself where it is one already.
  borrow: (operand: RustExpression): RustExpression =>
    references.has(operand) ? operand : { kind: 'unary', operator: '&', operand },
  // `vec!` takes the brackets its own documentation and clippy expect.
  macro: (name: string, ...arguments_: RustExpression[]): RustExpression => ({
    kind: 'macro',
    name,
    arguments: arguments_,
    ...(name === 'vec' ? { delimiter: '[' as const } : {}),
  }),
  let: (name: string, value: RustExpression, type?: RustType, mutable = false): RustStatement => ({
    kind: 'let',
    pattern: { kind: 'ident', name, ...(mutable ? { mutable } : {}) },
    value,
    ...(type ? { type } : {}),
  }),
  expression: (value: RustExpression, semicolon = true): RustStatement => ({
    kind: 'expression',
    value,
    semicolon,
  }),
  return: (value: RustExpression): RustStatement => ({
    kind: 'expression',
    value,
    semicolon: false,
  }),
  binding: (name: string): RustPattern => ({ kind: 'ident', name }),
  assign: (target: RustExpression, value: RustExpression): RustStatement => ({
    kind: 'expression',
    value: { kind: 'binary', operator: '=', left: target, right: value },
  }),
  // An if statement, closed by a semicolon so that it never yields a value.
  if: (
    condition: RustExpression,
    then: RustStatement[],
    otherwise?: RustStatement[] | RustExpression,
  ): RustStatement => ({
    kind: 'expression',
    value: { kind: 'if', condition, then, ...(otherwise ? { else: otherwise } : {}) },
  }),
  while: (condition: RustExpression, body: RustStatement[]): RustStatement => ({
    kind: 'while',
    condition,
    body,
  }),
  derive: (...names: string[]): RustAttribute => ({ path: 'derive', arguments: names }),
}

const KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'box',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'gen',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'try',
  'type',
  'unsafe',
  'use',
  'where',
  'while',
  'yield',
  'abstract',
  'become',
  'do',
  'final',
  'macro',
  'override',
  'priv',
  'typeof',
  'unsized',
  'virtual',
])
const RESERVED_RAW = new Set(['crate', 'self', 'Self', 'super'])

// An identifier, written raw where it is a keyword.
export function rustIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) throw new Error(`Invalid Rust identifier: ${name}`)
  if (RESERVED_RAW.has(name)) throw new Error(`Rust identifier cannot be raw: ${name}`)
  return KEYWORDS.has(name) ? `r#${name}` : name
}
const segment = (name: string): string =>
  ['crate', 'self', 'Self', 'super'].includes(name) || /^'/u.test(name)
    ? name
    : rustIdentifier(name)
// A leading empty segment makes the path global, starting at an external crate such as `core`.
const pathText = (path: string[]): string =>
  path.map((name, index) => (index === 0 && name === '' ? '' : segment(name))).join('::')

export function printRustType(type: RustType): string {
  switch (type.kind) {
    case 'path':
      return `${pathText(type.path)}${type.generics?.length ? `<${type.generics.map(printRustType).join(', ')}>` : ''}`
    case 'reference': {
      const inner = printRustType(type.type)
      const wrapped =
        (type.type.kind === 'dyn' || type.type.kind === 'impl') && type.type.bounds.length > 1
          ? `(${inner})`
          : inner
      return `&${type.lifetime ? `'${type.lifetime} ` : ''}${type.mutable ? 'mut ' : ''}${wrapped}`
    }
    case 'tuple':
      return type.items.length === 1
        ? `(${printRustType(type.items[0]!)},)`
        : `(${type.items.map(printRustType).join(', ')})`
    case 'slice':
      return `[${printRustType(type.type)}]`
    case 'impl':
      return `impl ${type.bounds.map(printRustType).join(' + ')}`
    case 'dyn':
      return `dyn ${type.bounds.map(printRustType).join(' + ')}`
    case 'function':
      return `fn(${type.parameters.map(printRustType).join(', ')})${type.result ? ` -> ${printRustType(type.result)}` : ''}`
    case 'infer':
      return '_'
    case 'binding':
      return `${type.name} = ${printRustType(type.type)}`
    case 'number':
      return String(type.value)
    case 'lifetime':
      return `'${type.name}`
  }
}

function printPattern(pattern: RustPattern): string {
  switch (pattern.kind) {
    case 'ident':
      return `${pattern.reference ? 'ref ' : ''}${pattern.mutable ? 'mut ' : ''}${rustIdentifier(pattern.name)}`
    case 'wild':
      return '_'
    case 'path':
      return pathText(pattern.path)
    case 'tuple-struct':
      return `${pathText(pattern.path)}(${pattern.items.map(printPattern).join(', ')})`
    case 'struct': {
      const fields = pattern.fields.map((field) =>
        field.pattern
          ? `${rustIdentifier(field.name)}: ${printPattern(field.pattern)}`
          : rustIdentifier(field.name),
      )
      if (pattern.rest) fields.push('..')
      return `${pathText(pattern.path)} { ${fields.join(', ')} }`
    }
    case 'tuple':
      return `(${pattern.items.map(printPattern).join(', ')}${pattern.items.length === 1 ? ',' : ''})`
    case 'literal':
      return printExpression(pattern.value, 0)
    case 'or':
      return pattern.items.map(printPattern).join(' | ')
    case 'reference':
      return `&${printPattern(pattern.pattern)}`
  }
}

const indentation = (depth: number): string => '    '.repeat(depth)

function printBlock(statements: RustStatement[], depth: number): string {
  if (!statements.length) return '{}'
  return `{\n${statements.map((statement) => printStatement(statement, depth + 1)).join('\n')}\n${indentation(depth)}}`
}

function printExpression(expression: RustExpression, depth: number): string {
  switch (expression.kind) {
    case 'path':
      return `${pathText(expression.path)}${expression.generics?.length ? `::<${expression.generics.map(printRustType).join(', ')}>` : ''}`
    case 'string':
      return rustStringLiteral(expression.value)
    case 'number':
      return expression.value
    case 'bool':
      return String(expression.value)
    case 'char':
      return `'${expression.value === "'" ? "\\'" : expression.value === '\\' ? '\\\\' : expression.value}'`
    case 'call':
      return `${printExpression(expression.callee, depth)}(${expression.arguments.map((item) => printExpression(item, depth)).join(', ')})`
    case 'method':
      return `${printExpression(expression.receiver, depth)}.${rustIdentifier(expression.name)}${expression.generics?.length ? `::<${expression.generics.map(printRustType).join(', ')}>` : ''}(${expression.arguments.map((item) => printExpression(item, depth)).join(', ')})`
    case 'field':
      return `${printExpression(expression.receiver, depth)}.${/^\d+$/u.test(expression.name) ? expression.name : rustIdentifier(expression.name)}`
    case 'index':
      return `${printExpression(expression.receiver, depth)}[${printExpression(expression.index, depth)}]`
    case 'struct': {
      const fields = expression.fields.map((field) =>
        field.value
          ? `${rustIdentifier(field.name)}: ${printExpression(field.value, depth + 1)}`
          : rustIdentifier(field.name),
      )
      // The base takes no comma after it.
      const lines = [
        ...fields.map((field) => `${indentation(depth + 1)}${field},`),
        ...(expression.base
          ? [`${indentation(depth + 1)}..${printExpression(expression.base, depth + 1)}`]
          : []),
      ]
      if (!lines.length) return `${pathText(expression.path)} {}`
      return `${pathText(expression.path)} {\n${lines.join('\n')}\n${indentation(depth)}}`
    }
    case 'tuple':
      return `(${expression.items.map((item) => printExpression(item, depth)).join(', ')}${expression.items.length === 1 ? ',' : ''})`
    case 'array':
      return `[${expression.items.map((item) => printExpression(item, depth)).join(', ')}]`
    case 'macro': {
      const [open, close] = expression.delimiter === '[' ? ['[', ']'] : ['(', ')']
      return `${expression.name}!${open}${expression.arguments.map((item) => printExpression(item, depth)).join(', ')}${close}`
    }
    case 'unary':
      return `${expression.operator}${printExpression(expression.operand, depth)}`
    case 'binary':
      return `${printExpression(expression.left, depth)} ${expression.operator} ${printExpression(expression.right, depth)}`
    case 'cast':
      return `${printExpression(expression.value, depth)} as ${printRustType(expression.type)}`
    case 'try':
      return `${printExpression(expression.value, depth)}?`
    case 'await':
      return `${printExpression(expression.value, depth)}.await`
    case 'closure':
      return `${expression.move ? 'move ' : ''}|${expression.parameters
        .map(
          (parameter) =>
            `${printPattern(parameter.pattern)}${parameter.type ? `: ${printRustType(parameter.type)}` : ''}`,
        )
        .join(', ')}| ${printExpression(expression.body, depth)}`
    case 'block':
      return `${expression.unsafe ? 'unsafe ' : ''}${expression.async ? 'async ' : ''}${expression.move ? 'move ' : ''}${printBlock(expression.statements, depth)}`
    case 'if': {
      const otherwise =
        expression.else === undefined
          ? ''
          : Array.isArray(expression.else)
            ? ` else ${printBlock(expression.else, depth)}`
            : ` else ${printExpression(expression.else, depth)}`
      return `if ${printExpression(expression.condition, depth)} ${printBlock(expression.then, depth)}${otherwise}`
    }
    case 'if-let':
      return `if let ${printPattern(expression.pattern)} = ${printExpression(expression.value, depth)} ${printBlock(expression.then, depth)}${expression.else ? ` else ${printBlock(expression.else, depth)}` : ''}`
    case 'match':
      return `match ${printExpression(expression.value, depth)} {\n${expression.arms
        .map(
          (arm) =>
            `${indentation(depth + 1)}${printPattern(arm.pattern)}${arm.guard ? ` if ${printExpression(arm.guard, depth + 1)}` : ''} => ${printExpression(arm.body, depth + 1)},`,
        )
        .join('\n')}\n${indentation(depth)}}`
    case 'return':
      return expression.value ? `return ${printExpression(expression.value, depth)}` : 'return'
    case 'range':
      return `${expression.from ? printExpression(expression.from, depth) : ''}${expression.inclusive ? '..=' : '..'}${expression.to ? printExpression(expression.to, depth) : ''}`
    case 'paren':
      return `(${printExpression(expression.value, depth)})`
    case 'qualified':
      return `<${printRustType(expression.type)} as ${printRustType(expression.trait)}>::${rustIdentifier(expression.name)}`
    case 'type':
      return printRustType(expression.type)
  }
}

function printStatement(statement: RustStatement, depth: number): string {
  const pad = indentation(depth)
  switch (statement.kind) {
    case 'let':
      return `${pad}let ${printPattern(statement.pattern)}${statement.type ? `: ${printRustType(statement.type)}` : ''}${statement.value ? ` = ${printExpression(statement.value, depth)}` : ''}${statement.else ? ` else ${printBlock(statement.else, depth)}` : ''};`
    case 'expression':
      return `${pad}${printExpression(statement.value, depth)}${statement.semicolon === false ? '' : ';'}`
    case 'item':
      return printItem(statement.item, depth)
    case 'for':
      return `${pad}for ${printPattern(statement.pattern)} in ${printExpression(statement.iterable, depth)} ${printBlock(statement.body, depth)}`
    case 'while':
      return `${pad}while ${printExpression(statement.condition, depth)} ${printBlock(statement.body, depth)}`
  }
}

function printAttributes(attributes: RustAttribute[] | undefined, depth: number): string {
  return (attributes ?? [])
    .map(
      (attribute) =>
        `${indentation(depth)}#[${attribute.path}${attribute.arguments ? `(${attribute.arguments.join(', ')})` : ''}]\n`,
    )
    .join('')
}
function printDoc(doc: string | undefined, depth: number): string {
  return doc
    ? doc
        .split('\n')
        .map((line) => `${indentation(depth)}///${line ? ` ${line}` : ''}\n`)
        .join('')
    : ''
}
const visibility = (value: RustVisibility): string => (value ? `${value} ` : '')
function printGenerics(generics: RustGeneric[] | undefined): string {
  if (!generics?.length) return ''
  return `<${generics
    .map((generic) =>
      generic.lifetime
        ? `'${generic.name}`
        : `${generic.name}${generic.bounds?.length ? `: ${generic.bounds.map(printRustType).join(' + ')}` : ''}`,
    )
    .join(', ')}>`
}
function printWhere(
  where: { type: RustType; bounds: RustType[] }[] | undefined,
  depth: number,
): string {
  if (!where?.length) return ''
  return `\nwhere\n${where
    .map(
      (clause) =>
        `${indentation(depth + 1)}${printRustType(clause.type)}: ${clause.bounds.map(printRustType).join(' + ')},`,
    )
    .join('\n')}\n${indentation(depth)}`
}
function printField(field: RustField, depth: number, tuple: boolean): string {
  const text = `${visibility(field.visibility)}${field.name && !tuple ? `${rustIdentifier(field.name)}: ` : ''}${printRustType(field.type)}`
  return tuple
    ? text
    : `${printDoc(field.doc, depth)}${printAttributes(field.attributes, depth)}${indentation(depth)}${text},`
}

function printFunction(item: RustFunction, depth: number): string {
  const parameters = [
    ...(item.receiver ? [item.receiver] : []),
    ...item.parameters.map(
      (parameter) => `${printPattern(parameter.pattern)}: ${printRustType(parameter.type)}`,
    ),
  ]
  const where = printWhere(item.where, depth)
  return `${printDoc(item.doc, depth)}${printAttributes(item.attributes, depth)}${indentation(depth)}${visibility(item.visibility)}${item.async ? 'async ' : ''}fn ${rustIdentifier(item.name)}${printGenerics(item.generics)}(${parameters.join(', ')})${item.result ? ` -> ${printRustType(item.result)}` : ''}${where}${item.body ? `${where ? '' : ' '}${printBlock(item.body, depth)}` : ';'}`
}

export function printItem(item: RustItem, depth = 0): string {
  const pad = indentation(depth)
  switch (item.kind) {
    case 'use':
      return `${pad}${visibility(item.visibility)}use ${item.path};`
    case 'struct': {
      const head = `${printDoc(item.doc, depth)}${printAttributes(item.attributes, depth)}${pad}${visibility(item.visibility)}struct ${rustIdentifier(item.name)}${printGenerics(item.generics)}`
      if (item.fields.kind === 'unit') return `${head};`
      if (item.fields.kind === 'tuple')
        return `${head}(${item.fields.items.map((field) => printField(field, depth, true)).join(', ')});`
      if (!item.fields.items.length) return `${head} {}`
      return `${head} {\n${item.fields.items.map((field) => printField(field, depth + 1, false)).join('\n')}\n${pad}}`
    }
    case 'enum': {
      const variants = item.variants.map((variant) => {
        const head = `${printDoc(variant.doc, depth + 1)}${printAttributes(variant.attributes, depth + 1)}${indentation(depth + 1)}${rustIdentifier(variant.name)}`
        if (!variant.fields) return `${head},`
        if (variant.fields.kind === 'tuple')
          return `${head}(${variant.fields.items.map((field) => printField(field, depth + 1, true)).join(', ')}),`
        return `${head} {\n${variant.fields.items.map((field) => printField(field, depth + 2, false)).join('\n')}\n${indentation(depth + 1)}},`
      })
      return `${printDoc(item.doc, depth)}${printAttributes(item.attributes, depth)}${pad}${visibility(item.visibility)}enum ${rustIdentifier(item.name)}${printGenerics(item.generics)} {\n${variants.join('\n')}\n${pad}}`
    }
    case 'impl': {
      const members = item.items.map((member) =>
        member.kind === 'fn'
          ? printFunction(member, depth + 1)
          : member.kind === 'type'
            ? `${indentation(depth + 1)}type ${rustIdentifier(member.name)} = ${printRustType(member.type)};`
            : member.kind === 'macro'
              ? `${indentation(depth + 1)}${pathText(member.path)}!();`
              : `${indentation(depth + 1)}const ${member.name}: ${printRustType(member.type)} = ${printExpression(member.value, depth + 1)};`,
      )
      const where = printWhere(item.where, depth)
      return `${printAttributes(item.attributes, depth)}${pad}impl${printGenerics(item.generics)} ${item.trait ? `${printRustType(item.trait)} for ` : ''}${printRustType(item.type)}${where}${where ? '' : ' '}{\n${members.join('\n\n')}\n${pad}}`
    }
    case 'fn':
      return printFunction(item, depth)
    case 'type':
      return `${printDoc(item.doc, depth)}${pad}${visibility(item.visibility)}type ${rustIdentifier(item.name)}${printGenerics(item.generics)} = ${printRustType(item.type)};`
    case 'const':
      return `${printDoc(item.doc, depth)}${pad}${visibility(item.visibility)}const ${item.name}: ${printRustType(item.type)} = ${printExpression(item.value, depth)};`
    case 'macro':
      return `${pad}${pathText(item.path)}!(${item.arguments.map((argument) => printExpression(argument, depth)).join(', ')});`
    case 'mod':
      return item.items
        ? `${printAttributes(item.attributes, depth)}${pad}${visibility(item.visibility)}mod ${rustIdentifier(item.name)} {\n${item.items.map((member) => printItem(member, depth + 1)).join('\n\n')}\n${pad}}`
        : `${printAttributes(item.attributes, depth)}${pad}${visibility(item.visibility)}mod ${rustIdentifier(item.name)};`
  }
}

// Stable rustfmt formats a file marked generated, which `cargo fmt --check` then reports; each
// generated file opts out itself, with an attribute rustc ignores.
const generatedFileAttributes: readonly RustAttribute[] = [
  { path: 'cfg_attr', arguments: ['rustfmt', 'rustfmt::skip'] },
]

const printInnerAttributes = (attributes: readonly RustAttribute[]): string =>
  attributes
    .map(
      (attribute) =>
        `#![${attribute.path}${attribute.arguments ? `(${attribute.arguments.join(', ')})` : ''}]\n`,
    )
    .join('')

// A generated file: pgsid's header, its inner attributes, then the rest, before whose first item
// only comments and inner doc comments may come.
const printGeneratedRust = (innerAttributes: readonly RustAttribute[], rest: string): string =>
  `${[
    generatedHeaderLine('rust'),
    printInnerAttributes([...generatedFileAttributes, ...innerAttributes]),
    rest,
  ]
    .map((part) => part.trimEnd())
    .filter(Boolean)
    .join('\n\n')}\n`

// A generated source file of items, separated by blank lines, opening with pgsid's header.
export function printRustFile(
  items: readonly RustItem[],
  innerAttributes: readonly RustAttribute[] = [],
): string {
  return printGeneratedRust(innerAttributes, items.length ? printRustItems(items) : '')
}

// Fixed Rust source pgsid copies into a project, as a generated file.
export function printRustSource(source: string): string {
  return printGeneratedRust([], source)
}

// Items as a part of a file, the uses first.
export function printRustItems(items: readonly RustItem[]): string {
  const uses = items.filter((item) => item.kind === 'use')
  const rest = items.filter((item) => item.kind !== 'use')
  return `${[uses.map((item) => printItem(item)).join('\n'), ...rest.map((item) => printItem(item))]
    .filter(Boolean)
    .join('\n\n')}\n`
}

// The names the items' expressions use as a path of one segment: the functions they call or pass
// by name, and their local bindings. A longer path, such as `Vec::new`, reaches its target through
// a module or type and is left out, and so are patterns, which bind names rather than use them.
export function rustBareExpressionNames(items: readonly RustItem[]): Set<string> {
  const names = new Set<string>()
  const statements = (list: readonly RustStatement[]): void => {
    for (const statement of list)
      switch (statement.kind) {
        case 'let':
          if (statement.value) expression(statement.value)
          if (statement.else) statements(statement.else)
          break
        case 'expression':
          expression(statement.value)
          break
        case 'item':
          item(statement.item)
          break
        case 'for':
          expression(statement.iterable)
          statements(statement.body)
          break
        case 'while':
          expression(statement.condition)
          statements(statement.body)
          break
        default:
          unreachable(statement)
      }
  }
  const expression = (node: RustExpression): void => {
    switch (node.kind) {
      case 'path':
        if (node.path.length === 1) names.add(node.path[0]!)
        return
      case 'string':
      case 'number':
      case 'bool':
      case 'char':
      case 'qualified':
      case 'type':
        return
      case 'call':
        expression(node.callee)
        node.arguments.forEach(expression)
        return
      case 'method':
        expression(node.receiver)
        node.arguments.forEach(expression)
        return
      case 'field':
        expression(node.receiver)
        return
      case 'index':
        expression(node.receiver)
        expression(node.index)
        return
      case 'struct':
        // A field written without a value takes the binding of its own name.
        for (const field of node.fields)
          if (field.value) expression(field.value)
          else names.add(field.name)
        if (node.base) expression(node.base)
        return
      case 'tuple':
      case 'array':
        node.items.forEach(expression)
        return
      case 'macro':
        node.arguments.forEach(expression)
        return
      case 'unary':
        expression(node.operand)
        return
      case 'binary':
        expression(node.left)
        expression(node.right)
        return
      case 'cast':
      case 'try':
      case 'await':
      case 'paren':
        expression(node.value)
        return
      case 'closure':
        expression(node.body)
        return
      case 'block':
        statements(node.statements)
        return
      case 'if':
        expression(node.condition)
        statements(node.then)
        if (Array.isArray(node.else)) statements(node.else)
        else if (node.else) expression(node.else)
        return
      case 'if-let':
        expression(node.value)
        statements(node.then)
        if (node.else) statements(node.else)
        return
      case 'match':
        expression(node.value)
        for (const arm of node.arms) {
          if (arm.guard) expression(arm.guard)
          expression(arm.body)
        }
        return
      case 'return':
        if (node.value) expression(node.value)
        return
      case 'range':
        if (node.from) expression(node.from)
        if (node.to) expression(node.to)
        return
      default:
        unreachable(node)
    }
  }
  const item = (node: RustItem): void => {
    switch (node.kind) {
      case 'use':
      case 'struct':
      case 'enum':
      case 'type':
        return
      case 'impl':
        for (const member of node.items)
          if (member.kind === 'fn') item(member)
          else if (member.kind === 'const') expression(member.value)
        return
      case 'fn':
        if (node.body) statements(node.body)
        return
      case 'const':
        expression(node.value)
        return
      case 'macro':
        node.arguments.forEach(expression)
        return
      case 'mod':
        node.items?.forEach(item)
        return
      default:
        unreachable(node)
    }
  }
  items.forEach(item)
  return names
}

// The paths an item names outside itself, in types, expressions and patterns, with the names
// macros are called by. A one-segment path a local binding shadows names the binding, so it is left
// out; so are field and method names, which belong to a value's type. An identifier pattern binds.
// Attributes and use declarations, held as text, name nothing.
export function rustItemPaths(root: RustItem): string[][] {
  const paths: string[][] = []
  const scopes: Set<string>[] = []
  const scoped = (body: () => void): void => {
    scopes.push(new Set())
    body()
    scopes.pop()
  }
  const path = (segments: readonly string[]): void => {
    if (segments.length === 1 && scopes.some((scope) => scope.has(segments[0]!))) return
    paths.push([...segments])
  }
  const type = (node: RustType): void => {
    switch (node.kind) {
      case 'path':
        path(node.path)
        node.generics?.forEach(type)
        return
      case 'reference':
      case 'slice':
      case 'binding':
        type(node.type)
        return
      case 'tuple':
        node.items.forEach(type)
        return
      case 'impl':
      case 'dyn':
        node.bounds.forEach(type)
        return
      case 'function':
        node.parameters.forEach(type)
        if (node.result) type(node.result)
        return
      case 'infer':
      case 'number':
      case 'lifetime':
        return
      default:
        unreachable(node)
    }
  }
  const pattern = (node: RustPattern): void => {
    switch (node.kind) {
      case 'ident':
        scopes.at(-1)!.add(node.name)
        return
      case 'wild':
        return
      case 'path':
        path(node.path)
        return
      case 'tuple-struct':
        path(node.path)
        node.items.forEach(pattern)
        return
      case 'struct':
        path(node.path)
        for (const field of node.fields)
          if (field.pattern) pattern(field.pattern)
          else scopes.at(-1)!.add(field.name)
        return
      case 'tuple':
      case 'or':
        node.items.forEach(pattern)
        return
      case 'literal':
        expression(node.value)
        return
      case 'reference':
        pattern(node.pattern)
        return
      default:
        unreachable(node)
    }
  }
  const statements = (list: readonly RustStatement[]): void =>
    scoped(() => {
      for (const statement of list)
        switch (statement.kind) {
          case 'let':
            if (statement.type) type(statement.type)
            if (statement.value) expression(statement.value)
            if (statement.else) statements(statement.else)
            pattern(statement.pattern)
            break
          case 'expression':
            expression(statement.value)
            break
          case 'item':
            item(statement.item)
            break
          case 'for':
            expression(statement.iterable)
            scoped(() => {
              pattern(statement.pattern)
              statements(statement.body)
            })
            break
          case 'while':
            expression(statement.condition)
            statements(statement.body)
            break
          default:
            unreachable(statement)
        }
    })
  const expression = (node: RustExpression): void => {
    switch (node.kind) {
      case 'path':
        path(node.path)
        node.generics?.forEach(type)
        return
      case 'string':
      case 'number':
      case 'bool':
      case 'char':
        return
      case 'qualified':
        type(node.type)
        type(node.trait)
        paths.push([node.name])
        return
      case 'type':
        type(node.type)
        return
      case 'call':
        expression(node.callee)
        node.arguments.forEach(expression)
        return
      case 'method':
        expression(node.receiver)
        node.generics?.forEach(type)
        node.arguments.forEach(expression)
        return
      case 'field':
        expression(node.receiver)
        return
      case 'index':
        expression(node.receiver)
        expression(node.index)
        return
      case 'struct':
        path(node.path)
        // A field written without a value takes the binding of its own name.
        for (const field of node.fields)
          if (field.value) expression(field.value)
          else path([field.name])
        if (node.base) expression(node.base)
        return
      case 'tuple':
      case 'array':
        node.items.forEach(expression)
        return
      case 'macro':
        paths.push([node.name])
        node.arguments.forEach(expression)
        return
      case 'unary':
        expression(node.operand)
        return
      case 'binary':
        expression(node.left)
        expression(node.right)
        return
      case 'cast':
        expression(node.value)
        type(node.type)
        return
      case 'try':
      case 'await':
      case 'paren':
        expression(node.value)
        return
      case 'closure':
        scoped(() => {
          for (const parameter of node.parameters) {
            if (parameter.type) type(parameter.type)
            pattern(parameter.pattern)
          }
          expression(node.body)
        })
        return
      case 'block':
        statements(node.statements)
        return
      case 'if':
        expression(node.condition)
        statements(node.then)
        if (Array.isArray(node.else)) statements(node.else)
        else if (node.else) expression(node.else)
        return
      case 'if-let':
        expression(node.value)
        scoped(() => {
          pattern(node.pattern)
          statements(node.then)
        })
        if (node.else) statements(node.else)
        return
      case 'match':
        expression(node.value)
        for (const arm of node.arms)
          scoped(() => {
            pattern(arm.pattern)
            if (arm.guard) expression(arm.guard)
            expression(arm.body)
          })
        return
      case 'return':
        if (node.value) expression(node.value)
        return
      case 'range':
        if (node.from) expression(node.from)
        if (node.to) expression(node.to)
        return
      default:
        unreachable(node)
    }
  }
  const generics = (list: readonly RustGeneric[] = []): void => {
    for (const generic of list) generic.bounds?.forEach(type)
  }
  const where = (clauses: RustFunction['where'] = []): void => {
    for (const clause of clauses) {
      type(clause.type)
      clause.bounds.forEach(type)
    }
  }
  const fields = (list: readonly RustField[]): void => {
    for (const field of list) type(field.type)
  }
  const item = (node: RustItem): void => {
    switch (node.kind) {
      case 'use':
        return
      case 'struct':
        generics(node.generics)
        fields(node.fields.items)
        return
      case 'enum':
        generics(node.generics)
        for (const variant of node.variants) if (variant.fields) fields(variant.fields.items)
        return
      case 'impl':
        generics(node.generics)
        if (node.trait) type(node.trait)
        type(node.type)
        where(node.where)
        for (const member of node.items)
          if (member.kind === 'fn') item(member)
          else if (member.kind === 'type') type(member.type)
          else if (member.kind === 'const') {
            type(member.type)
            expression(member.value)
          } else path(member.path)
        return
      case 'fn':
        scoped(() => {
          generics(node.generics)
          where(node.where)
          for (const parameter of node.parameters) {
            type(parameter.type)
            pattern(parameter.pattern)
          }
          if (node.result) type(node.result)
          if (node.body) statements(node.body)
        })
        return
      case 'type':
        generics(node.generics)
        type(node.type)
        return
      case 'const':
        type(node.type)
        expression(node.value)
        return
      case 'macro':
        path(node.path)
        node.arguments.forEach(expression)
        return
      case 'mod':
        node.items?.forEach(item)
        return
      default:
        unreachable(node)
    }
  }
  item(root)
  return paths
}

/** Every segment of the paths an item names outside itself. */
export const rustItemNames = (item: RustItem): Set<string> => new Set(rustItemPaths(item).flat())

const unreachable = (node: never): never => {
  throw new Error(`Unhandled Rust syntax node: ${JSON.stringify(node)}`)
}
