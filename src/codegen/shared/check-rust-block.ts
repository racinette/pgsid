import { rust, type RustExpression, type RustFunction, type RustStatement } from '../rust/ast.js' // espalier-debt: import_against_direction (blocks for every target are built with the Rust target's tree; the tree belongs in the shared part)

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

// Types in generated CHECK evaluator entries that implement `Copy` and therefore never need `.clone()`.
const copyTypes = new Set(['bool', 'i32', 'i64', 'u32', 'usize', 'f64', '&str', 'RangeSupport'])

// Runtime functions callable from generated CHECK entries whose return type is `Copy` (`bool`,
// `i32`, or a `Copy` struct) rather than a `Clone`-only evaluator value type.
const copyReturningFunctions = new Set([
  'and_stops',
  'array_binary_has_element',
  'array_bucket_continues',
  'array_comparison_continues',
  'array_comparison_flavor',
  'array_dimensions_valid',
  'array_element_family',
  'array_hash_continues32',
  'array_hash_continues64',
  'array_hash_requires_scalar32',
  'array_hash_requires_scalar64',
  'array_membership_continues',
  'array_membership_scan_continues',
  'array_output_flavor',
  'array_output_has_element',
  'array_pair_requires_scalar',
  'array_quantifier_continues',
  'array_quantifier_needs_call',
  'array_rewrite_continues',
  'array_search_continues',
  'array_sort_continues',
  'array_sort_needs_pair',
  'array_sort_pair_continues',
  'array_subscript_continues',
  'array_text_event_needs_input',
  'array_text_has_event',
  'array_validity_unknown',
  'bit_payload_length',
  'case_guard_stops',
  'case_guard_takes',
  'check_bytea_requirement',
  'check_engine_length_requirement',
  'check_requirement_code',
  'check_requirement_filter',
  'check_requirement_for_outcome',
  'check_requirement_merge',
  'check_text_requirement',
  'check_xml_requirement',
  'composite_output_has_field',
  'composite_output_matches',
  'composite_text_has_field',
  'concat_should_render',
  'container_binary_continues',
  'distinct_needs_comparison',
  'domain_conversion_continues',
  'format_continues',
  'format_needs_argument',
  'format_requests',
  'format_should_render',
  'json_populate_array_has_event',
  'json_populate_domain_ready',
  'json_populate_kind',
  'json_populate_record_object',
  'json_populate_should_convert',
  'json_record_has_field',
  'json_record_layout_matches',
  'jsonb_array_input_continues',
  'jsonb_array_input_is_key',
  'limit_passes',
  'limit_reached',
  'make_range_support',
  'multirange_binary_continues32',
  'multirange_binary_continues64',
  'multirange_binary_continues_send',
  'multirange_output_continues',
  'multirange_text_has_member',
  'or_stops',
  'range_text_bound_continues',
  'range_text_bound_present',
  'range_text_needs_bounds',
  'record_comparison_ready',
  'record_hash_ready',
  'resolution_context',
  'row_compare_continues',
  'row_index_more',
  'row_series_int4_more',
  'row_series_int8_more',
  'row_sort_ambiguous',
  'row_sort_continues',
  'row_sort_equal',
  'row_sort_needs_pair',
  'row_sort_order_open',
  'row_sorted_more',
  'row_sorted_tie',
  'setting_byte_order_first',
  'setting_byte_order_second',
  'setting_codepoint_order',
  'setting_collation_ctype',
  'setting_ctype',
  'setting_ctype_names',
  'setting_date_style',
  'setting_both',
  'setting_fields_whole',
  'setting_range_comparison',
  'xpath_diagnostic_requirement',
])

function isCloneExpression(node: RustExpression, cloneBindings: ReadonlySet<string>): boolean {
  switch (node.kind) {
    case 'path':
      return node.path.length === 1 && cloneBindings.has(node.path[0]!)
    case 'method':
      return node.name === 'clone' && isCloneExpression(node.receiver, cloneBindings)
    case 'call':
      return (
        node.callee.kind === 'path' &&
        node.callee.path.length === 1 &&
        !copyReturningFunctions.has(node.callee.path[0]!)
      )
    default:
      return false
  }
}

function collectCloneBindings(
  statements: readonly RustStatement[],
  cloneBindings: Set<string>,
): void {
  for (const statement of statements) {
    if (statement.kind === 'let' && statement.pattern.kind === 'ident') {
      const name = statement.pattern.name
      if (statement.type !== undefined) {
        if (statement.type.kind === 'path' && statement.type.path.length === 1) {
          if (!copyTypes.has(statement.type.path[0]!)) cloneBindings.add(name)
        } else {
          cloneBindings.add(name)
        }
      } else if (
        statement.value !== undefined &&
        isCloneExpression(statement.value, cloneBindings)
      ) {
        cloneBindings.add(name)
      }
    } else if (statement.kind === 'expression' && statement.value.kind === 'if') {
      collectCloneIf(statement.value, cloneBindings)
    } else if (statement.kind === 'while') {
      collectCloneBindings(statement.body, cloneBindings)
    }
  }
}

function collectCloneIf(
  branch: Extract<RustExpression, { kind: 'if' }>,
  cloneBindings: Set<string>,
): void {
  collectCloneBindings(branch.then, cloneBindings)
  if (branch.else !== undefined) {
    if (Array.isArray(branch.else)) collectCloneBindings(branch.else, cloneBindings)
    else if (branch.else.kind === 'if') collectCloneIf(branch.else, cloneBindings)
  }
}

function collectReadsExpression(node: RustExpression, reads: Set<string>): void {
  switch (node.kind) {
    case 'path':
      if (node.path.length === 1) reads.add(node.path[0]!)
      return
    case 'call':
      for (const arg of node.arguments) collectReadsExpression(arg, reads)
      return
    case 'method':
      collectReadsExpression(node.receiver, reads)
      for (const arg of node.arguments) collectReadsExpression(arg, reads)
      return
    case 'unary':
      collectReadsExpression(node.operand, reads)
      return
    case 'binary':
      if (node.operator === '=') {
        collectReadsExpression(node.right, reads)
      } else {
        collectReadsExpression(node.left, reads)
        collectReadsExpression(node.right, reads)
      }
      return
    case 'if':
      collectReadsExpression(node.condition, reads)
      collectReadsStatements(node.then, reads)
      if (node.else !== undefined) {
        if (Array.isArray(node.else)) collectReadsStatements(node.else, reads)
        else collectReadsExpression(node.else, reads)
      }
      return
    case 'return':
      if (node.value !== undefined) collectReadsExpression(node.value, reads)
      return
    default:
      return
  }
}

function collectDeclaredStatements(
  statements: readonly RustStatement[],
  declared: Set<string>,
): void {
  for (const statement of statements) {
    if (statement.kind === 'let' && statement.pattern.kind === 'ident') {
      declared.add(statement.pattern.name)
    } else if (statement.kind === 'expression' && statement.value.kind === 'if') {
      collectDeclaredIf(statement.value, declared)
    } else if (statement.kind === 'while') {
      collectDeclaredStatements(statement.body, declared)
    }
  }
}

function collectDeclaredIf(
  branch: Extract<RustExpression, { kind: 'if' }>,
  declared: Set<string>,
): void {
  collectDeclaredStatements(branch.then, declared)
  if (branch.else !== undefined) {
    if (Array.isArray(branch.else)) collectDeclaredStatements(branch.else, declared)
    else if (branch.else.kind === 'if') collectDeclaredIf(branch.else, declared)
  }
}

function collectReadsStatements(statements: readonly RustStatement[], reads: Set<string>): void {
  for (const statement of statements) {
    switch (statement.kind) {
      case 'let':
        if (statement.value !== undefined) collectReadsExpression(statement.value, reads)
        break
      case 'expression':
        collectReadsExpression(statement.value, reads)
        break
      case 'while':
        collectReadsExpression(statement.condition, reads)
        collectReadsStatements(statement.body, reads)
        break
      default:
        break
    }
  }
}

// Rewrites by-value reads of `Clone` bindings to `.clone()` whenever the binding is still live
// after that read (or may be read again on a subsequent loop iteration).
function cloneLiveExpression(
  node: RustExpression,
  live: Set<string>,
  cloneBindings: ReadonlySet<string>,
): RustExpression {
  switch (node.kind) {
    case 'path': {
      if (node.path.length === 1) {
        const name = node.path[0]!
        if (cloneBindings.has(name)) {
          if (live.has(name)) return rust.method(node, 'clone')
          live.add(name)
        }
      }
      return node
    }
    case 'method': {
      if (
        node.name === 'clone' &&
        node.arguments.length === 0 &&
        node.receiver.kind === 'path' &&
        node.receiver.path.length === 1
      ) {
        const name = node.receiver.path[0]!
        if (cloneBindings.has(name)) live.add(name)
        return node
      }
      const arguments_ = new Array<RustExpression>(node.arguments.length)
      for (let i = node.arguments.length - 1; i >= 0; i--) {
        arguments_[i] = cloneLiveExpression(node.arguments[i]!, live, cloneBindings)
      }
      const receiver = cloneLiveExpression(node.receiver, live, cloneBindings)
      return { ...node, receiver, arguments: arguments_ }
    }
    case 'unary': {
      if (node.operator === '&' && node.operand.kind === 'path' && node.operand.path.length === 1) {
        const name = node.operand.path[0]!
        if (cloneBindings.has(name)) live.add(name)
        return node
      }
      return { ...node, operand: cloneLiveExpression(node.operand, live, cloneBindings) }
    }
    case 'call': {
      const arguments_ = new Array<RustExpression>(node.arguments.length)
      for (let i = node.arguments.length - 1; i >= 0; i--) {
        arguments_[i] = cloneLiveExpression(node.arguments[i]!, live, cloneBindings)
      }
      return { ...node, arguments: arguments_ }
    }
    case 'binary': {
      if (node.operator === '=' && node.left.kind === 'path' && node.left.path.length === 1) {
        live.delete(node.left.path[0]!)
        const right = cloneLiveExpression(node.right, live, cloneBindings)
        return { ...node, right }
      }
      const right = cloneLiveExpression(node.right, live, cloneBindings)
      const left = cloneLiveExpression(node.left, live, cloneBindings)
      return { ...node, left, right }
    }
    case 'if': {
      const thenLive = new Set(live)
      const thenBody = cloneLiveStatements(node.then, thenLive, cloneBindings)
      const elseLive = new Set(live)
      let elseBranch: RustStatement[] | RustExpression | undefined
      if (node.else !== undefined) {
        elseBranch = Array.isArray(node.else)
          ? cloneLiveStatements(node.else, elseLive, cloneBindings)
          : cloneLiveExpression(node.else, elseLive, cloneBindings)
      }
      live.clear()
      for (const name of thenLive) live.add(name)
      for (const name of elseLive) live.add(name)
      const condition = cloneLiveExpression(node.condition, live, cloneBindings)
      return {
        kind: 'if',
        condition,
        then: thenBody,
        ...(elseBranch === undefined ? {} : { else: elseBranch }),
      }
    }
    case 'return': {
      live.clear()
      const value =
        node.value === undefined ? undefined : cloneLiveExpression(node.value, live, cloneBindings)
      return value === undefined ? node : { ...node, value }
    }
    default:
      return node
  }
}

function cloneLiveStatements(
  statements: readonly RustStatement[],
  live: Set<string>,
  cloneBindings: ReadonlySet<string>,
): RustStatement[] {
  const result = new Array<RustStatement>(statements.length)
  for (let i = statements.length - 1; i >= 0; i--) {
    const statement = statements[i]!
    switch (statement.kind) {
      case 'let': {
        if (statement.pattern.kind === 'ident') live.delete(statement.pattern.name)
        const value =
          statement.value === undefined
            ? undefined
            : cloneLiveExpression(statement.value, live, cloneBindings)
        result[i] = value === undefined ? statement : { ...statement, value }
        break
      }
      case 'expression': {
        const value = cloneLiveExpression(statement.value, live, cloneBindings)
        result[i] = { ...statement, value }
        break
      }
      case 'while': {
        const bodyDeclared = new Set<string>()
        collectDeclaredStatements(statement.body, bodyDeclared)
        const loopReads = new Set<string>()
        collectReadsExpression(statement.condition, loopReads)
        collectReadsStatements(statement.body, loopReads)
        const bodyLive = new Set(live)
        for (const name of loopReads) {
          if (cloneBindings.has(name) && !bodyDeclared.has(name)) bodyLive.add(name)
        }
        const body = cloneLiveStatements(statement.body, bodyLive, cloneBindings)
        const condLive = new Set(live)
        for (const name of bodyLive) condLive.add(name)
        for (const name of loopReads) {
          if (cloneBindings.has(name) && !bodyDeclared.has(name)) condLive.add(name)
        }
        const condition = cloneLiveExpression(statement.condition, condLive, cloneBindings)
        live.clear()
        for (const name of condLive) live.add(name)
        result[i] = { ...statement, condition, body }
        break
      }
      default:
        result[i] = statement
        break
    }
  }
  return result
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
  const cloneBindings = new Set<string>()
  for (const parameter of parameters) {
    if (!copyTypes.has(parameter.type)) cloneBindings.add(parameter.name)
  }
  const statements: RustStatement[] = withoutDeadStores([...body, rust.return(expressionOf(tail))])
  collectCloneBindings(statements, cloneBindings)
  const clonedBody = cloneLiveStatements(statements, new Set(), cloneBindings)
  return {
    kind: 'fn',
    name: identifier(name, 'function name'),
    visibility: 'pub',
    parameters: parameters.map((parameter) => ({
      pattern: rust.binding(identifier(parameter.name, 'parameter')),
      type:
        parameter.type === '&str'
          ? rust.ref(rust.path('str'))
          : rust.path(identifier(parameter.type, 'type')),
    })),
    result: rust.path(identifier(result, 'type')),
    body: clonedBody,
  }
}

// What a body does before its result, without the stores nothing reads.
export const usedStatements = (body: readonly RustStatement[], tail: Value): RustStatement[] =>
  withoutDeadStores([...body, rust.return(expressionOf(tail))]).slice(0, -1)

// The bindings a body and its result read, its own locals among them.
export function usedNames(body: readonly RustStatement[], tail: Value): Set<string> {
  const names = new Set<string>()
  collectReadsStatements([...body, rust.return(expressionOf(tail))], names)
  return names
}

// A store into a local that is never read, such as a requirement code no diagnostic consults,
// does nothing: an evaluator call computes a value and changes nothing else, unless it is handed
// a mutable borrow. Such locals go, their declarations and assignments with them, and so do those
// only they read.
function withoutDeadStores(statements: RustStatement[]): RustStatement[] {
  for (;;) {
    const pruned = withoutDeadStoresOnce(statements)
    if (pruned === statements) return statements
    statements = pruned
  }
}

function withoutDeadStoresOnce(statements: RustStatement[]): RustStatement[] {
  const declared = new Set<string>()
  const visit = (node: unknown, found: (record: Record<string, unknown>) => void): void => {
    if (Array.isArray(node)) for (const item of node) visit(item, found)
    else if (node !== null && typeof node === 'object') {
      const record = node as Record<string, unknown>
      found(record)
      for (const value of Object.values(record)) visit(value, found)
    }
  }
  const assigned = (record: Record<string, unknown>): string | undefined => {
    const left = record['left'] as { kind?: string; path?: string[] } | undefined
    return record['kind'] === 'binary' &&
      record['operator'] === '=' &&
      left?.kind === 'path' &&
      left.path?.length === 1
      ? left.path[0]
      : undefined
  }
  let mutableBorrow = false
  visit(statements, (record) => {
    const pattern = record['pattern'] as { kind?: string; name?: string; mutable?: boolean }
    if (record['kind'] === 'let' && pattern?.kind === 'ident') declared.add(pattern.name!)
    if (record['kind'] === 'unary' && record['operator'] === '&mut ') mutableBorrow = true
  })
  if (mutableBorrow || !declared.size) return statements
  // A local is read wherever its name appears but as the target of an assignment.
  const read = new Set<string>()
  const reads = (node: unknown): void => {
    if (Array.isArray(node)) for (const item of node) reads(item)
    else if (node !== null && typeof node === 'object') {
      const record = node as Record<string, unknown>
      const path = record['path'] as string[] | undefined
      if (record['kind'] === 'path' && path?.length === 1) read.add(path[0]!)
      for (const [key, value] of Object.entries(record))
        if (!(key === 'left' && assigned(record) !== undefined) && key !== 'pattern') reads(value)
    }
  }
  reads(statements)
  const dead = new Set([...declared].filter((name) => !read.has(name)))
  if (!dead.size) return statements
  const kept = (statement: RustStatement): boolean => {
    if (statement.kind === 'let' && statement.pattern.kind === 'ident')
      return !dead.has(statement.pattern.name)
    if (statement.kind === 'expression') {
      const target = assigned(statement.value as unknown as Record<string, unknown>)
      return target === undefined || !dead.has(target)
    }
    return true
  }
  const prune = (node: unknown): unknown => {
    if (Array.isArray(node))
      return node.filter((item) => !isStatement(item) || kept(item)).map((item) => prune(item))
    if (node !== null && typeof node === 'object')
      return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, prune(value)]))
    return node
  }
  return prune(statements) as RustStatement[]
}

const isStatement = (item: unknown): item is RustStatement =>
  item !== null &&
  typeof item === 'object' &&
  ['let', 'expression', 'while', 'return'].includes((item as { kind?: string }).kind ?? '')
