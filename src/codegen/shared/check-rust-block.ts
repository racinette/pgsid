import { rust, type RustExpression, type RustFunction, type RustStatement } from '../rust/ast.js'

// Builds the statements of generated CHECK evaluators. It can express only the evaluator dialect:
// `let`, typed `let mut`, assignment, `if`/`else` and `while`, whose values are a call of a named
// function or an operand, and whose call arguments are operands. An operand is never a call,
// which the types enforce: only the constructors below make one.

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u

function identifier(name: string, role: string): string {
  if (!identifierPattern.test(name))
    throw new Error(`Invalid Rust ${role}: ${JSON.stringify(name)}`)
  return name
}

declare const operandBrand: unique symbol
declare const callBrand: unique symbol
declare const isFalseBrand: unique symbol

export type Operand = { readonly [operandBrand]: true; readonly node: RustExpression }
export type Call = { readonly [callBrand]: true; readonly node: RustExpression }
export type IsFalse = { readonly [isFalseBrand]: true; readonly node: RustExpression }

// A plain string is the name of a binding, checked to be one identifier so that no Rust text can
// pass for a name.
export type OperandLike = string | Operand
export type Value = OperandLike | Call
export type Condition = Value | IsFalse

const operand = (node: RustExpression): Operand => ({ node }) as unknown as Operand

function expressionOf(value: Value | IsFalse): RustExpression {
  return typeof value === 'string' ? rust.ident(identifier(value, 'binding')) : value.node
}

export const borrow = (name: string): Operand =>
  operand({ kind: 'unary', operator: '&', operand: rust.ident(identifier(name, 'binding')) })

export const cloned = (name: string): Operand =>
  operand(rust.method(rust.ident(identifier(name, 'binding')), 'clone'))

// An integer literal, negative ones written as a negated literal as Rust parses them. A string
// must be decimal digits, so that a value computed as text still enters as one literal.
export function int(value: number | bigint | string, suffix?: 'i64'): Operand {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new Error(`Rust integer literal needs a safe integer: ${value}`)
  const text = String(value)
  if (!/^-?(?:0|[1-9][0-9]*)$/u.test(text))
    throw new Error(`Invalid Rust integer literal: ${JSON.stringify(text)}`)
  const negative = text.startsWith('-')
  const literal: RustExpression = rust.number(`${negative ? text.slice(1) : text}${suffix ?? ''}`)
  return operand(negative ? { kind: 'unary', operator: '-', operand: literal } : literal)
}

// The i32 minimum as the evaluator dialect writes it: its i32 literals stop at 2147483647.
export const int4Minimum = (): Operand =>
  operand({
    kind: 'binary',
    operator: '-',
    left: { kind: 'unary', operator: '-', operand: rust.number('2147483647') },
    right: rust.number('1'),
  })

export const bool = (value: boolean): Operand => operand(rust.bool(value))

export const str = (value: string): Operand => operand(rust.string(value))

export const invoke = (name: string, ...arguments_: OperandLike[]): Call =>
  ({
    node: rust.call(rust.ident(identifier(name, 'function name')), ...arguments_.map(expressionOf)),
  }) as unknown as Call

export const isFalse = (value: Value): IsFalse =>
  ({
    node: { kind: 'binary', operator: '==', left: expressionOf(value), right: rust.bool(false) },
  }) as unknown as IsFalse

type Fill = Block | ((block: Block) => void)

// The `else if` arm of a `when`. Its blocks are filled when the `when` runs, after the arms before
// it, so names drawn while filling keep the order of the arms.
export class ElseWhen {
  constructor(
    readonly condition: Condition,
    readonly then: Fill,
    readonly otherwise?: Fill | ElseWhen,
  ) {}
}

export const elseWhen = (condition: Condition, then: Fill, otherwise?: Fill | ElseWhen): ElseWhen =>
  new ElseWhen(condition, then, otherwise)

export type Mark = { readonly position: number }

function expressionReferences(node: RustExpression, name: string): boolean {
  switch (node.kind) {
    case 'path':
      return node.path.length === 1 && node.path[0] === name
    case 'string':
    case 'number':
    case 'bool':
      return false
    case 'call':
      return (
        expressionReferences(node.callee, name) ||
        node.arguments.some((argument) => expressionReferences(argument, name))
      )
    case 'method':
      return (
        expressionReferences(node.receiver, name) ||
        node.arguments.some((argument) => expressionReferences(argument, name))
      )
    case 'unary':
      return expressionReferences(node.operand, name)
    case 'binary':
      return expressionReferences(node.left, name) || expressionReferences(node.right, name)
    case 'if':
      return (
        expressionReferences(node.condition, name) ||
        statementsReference(node.then, name) ||
        (node.else !== undefined &&
          (Array.isArray(node.else)
            ? statementsReference(node.else, name)
            : expressionReferences(node.else, name)))
      )
    default:
      throw new Error(`A CHECK evaluator block holds no ${node.kind} expression`)
  }
}

function statementsReference(statements: readonly RustStatement[], name: string): boolean {
  return statements.some((statement) => {
    switch (statement.kind) {
      case 'let':
        return statement.value !== undefined && expressionReferences(statement.value, name)
      case 'expression':
        return expressionReferences(statement.value, name)
      case 'while':
        return (
          expressionReferences(statement.condition, name) ||
          statementsReference(statement.body, name)
        )
      default:
        throw new Error(`A CHECK evaluator block holds no ${statement.kind} statement`)
    }
  })
}

// The statements of one `{ ... }`, in the order they are added.
export class Block {
  readonly #fresh: (prefix: string) => string
  readonly #statements: RustStatement[] = []

  constructor(fresh: (prefix: string) => string) {
    this.#fresh = fresh
  }

  // A new empty block drawing names from the same generator.
  child(): Block {
    return new Block(this.#fresh)
  }

  // Adds `let <fresh name> = value;` and returns the name.
  bind(prefix: string, value: Value): string {
    const name = this.#fresh(prefix)
    this.let(name, value)
    return name
  }

  let(name: string, value: Value): void {
    this.#add(rust.let(identifier(name, 'binding'), expressionOf(value)))
  }

  declare(name: string, type: string, value: Value): void {
    this.#add(
      rust.let(
        identifier(name, 'binding'),
        expressionOf(value),
        rust.path(identifier(type, 'type')),
        true,
      ),
    )
  }

  assign(name: string, value: Value): void {
    this.#add(rust.assign(rust.ident(identifier(name, 'binding')), expressionOf(value)))
  }

  when(condition: Condition, then: Fill, otherwise?: Fill | ElseWhen): void {
    this.#add(rust.expression(this.#if(condition, then, otherwise)))
  }

  loop(condition: Condition, body: Fill): void {
    this.#add(rust.while(expressionOf(condition), this.#fill(body)))
  }

  append(other: Block): void {
    this.#statements.push(...other.#statements)
  }

  prepend(other: Block): void {
    this.#statements.unshift(...other.#statements)
  }

  isEmpty(): boolean {
    return this.#statements.length === 0
  }

  mark(): Mark {
    return { position: this.#statements.length }
  }

  // Drops what was added after the mark, as an emitter does when a lowering it tried is abandoned.
  rollback(mark: Mark): void {
    if (mark.position > this.#statements.length)
      throw new Error('Rollback past the end of the block')
    this.#statements.length = mark.position
  }

  // Whether any statement uses the binding (a declaration of it is not a use).
  references(name: string): boolean {
    return statementsReference(this.#statements, identifier(name, 'binding'))
  }

  statements(): RustStatement[] {
    return [...this.#statements]
  }

  #add(statement: RustStatement): void {
    this.#statements.push(statement)
  }

  #fill(fill: Fill): RustStatement[] {
    if (fill instanceof Block) return [...fill.#statements]
    const child = this.child()
    fill(child)
    return [...child.#statements]
  }

  #if(condition: Condition, then: Fill, otherwise?: Fill | ElseWhen): RustExpression {
    const body = this.#fill(then)
    const branch =
      otherwise === undefined
        ? undefined
        : otherwise instanceof ElseWhen
          ? this.#if(otherwise.condition, otherwise.then, otherwise.otherwise)
          : this.#fill(otherwise)
    return {
      kind: 'if',
      condition: expressionOf(condition),
      then: body,
      ...(branch === undefined ? {} : { else: branch }),
    }
  }
}

// A public entry: `pub fn name(parameters) -> result { body tail }`. Parameters and the result
// are value-type names, which the dialect requires to be plain paths.
export function entryFunction(
  name: string,
  parameters: readonly { name: string; type: string }[],
  result: string,
  body: readonly RustStatement[],
  tail: Value,
): RustFunction {
  return {
    kind: 'fn',
    name: identifier(name, 'function name'),
    visibility: 'pub',
    parameters: parameters.map((parameter) => ({
      pattern: rust.binding(identifier(parameter.name, 'parameter')),
      type: rust.path(identifier(parameter.type, 'type')),
    })),
    result: rust.path(identifier(result, 'type')),
    body: [...body, rust.return(expressionOf(tail))],
  }
}
