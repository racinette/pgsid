import { readFileSync, writeFileSync } from 'node:fs'
import ts from 'typescript'

type TypeNode =
  | { kind: 'path'; segments: string[]; typeArguments?: TypeNode[] }
  | { kind: 'reference'; inner: TypeNode }
  | { kind: 'slice'; inner: TypeNode }

type Expr =
  | { kind: 'array'; elements: Expr[] }
  | { kind: 'path'; segments: string[] }
  | { kind: 'float'; digits: string }
  | { kind: 'index-from-signed'; value: Expr; fallback: Expr }
  | { kind: 'float-from-text'; value: Expr; fallback: Expr }
  | {
      kind: 'float-bits'
      operation: 'decode-double' | 'encode-double' | 'decode-single' | 'encode-single'
      value: Expr
    }
  | { kind: 'integer'; digits: string; integerType?: 'i64' }
  | { kind: 'character'; scalar: string }
  | { kind: 'character-from-codepoint'; value: Expr; fallback: Expr }
  | { kind: 'boolean'; state: boolean }
  | { kind: 'string'; text: string }
  | { kind: 'parenthesized'; inner: Expr }
  | { kind: 'borrow'; value: Expr }
  | { kind: 'unary'; operator: 'negate'; value: Expr }
  | { kind: 'cast'; value: Expr; targetType: TypeNode }
  | { kind: 'binary'; operator: string; left: Expr; right: Expr }
  | { kind: 'assign'; left: Expr; right: Expr }
  | { kind: 'field'; base: Expr; member: string }
  | { kind: 'index'; base: Expr; index: Expr }
  | { kind: 'method-call'; receiver: Expr; method: string; arguments: Expr[] }
  | { kind: 'struct-literal'; path: string[]; fields: { name: string; value: Expr }[] }
  | { kind: 'call'; callee: Expr; arguments: Expr[] }
  | { kind: 'if'; condition: Expr; body: Stmt[]; elseBody?: Stmt[] }
  | {
      kind: 'if-let'
      enumName: string
      variant: string
      payloadBinding: string | null
      source: Expr
      body: Stmt[]
    }
  | { kind: 'while'; condition: Expr; body: Stmt[] }
  | { kind: 'return'; value: Expr }
  | { kind: 'break' }

type Stmt =
  | {
      kind: 'local'
      binding: { name: string; mutable: boolean }
      type?: TypeNode
      initializer: Expr
    }
  | { kind: 'expression'; semicolon: boolean; value: Expr }

type Item =
  | { kind: 'constant'; visibility: string; name: string; type: TypeNode; value: Expr }
  | {
      kind: 'struct'
      visibility: string
      name: string
      derives: string[]
      fields: { visibility: string; name: string; type: TypeNode }[]
    }
  | {
      kind: 'enum'
      visibility: string
      name: string
      derives: string[]
      variants: { name: string; payload?: TypeNode }[]
    }
  | {
      kind: 'function'
      visibility: string
      name: string
      parameters: { name: string; mutable: boolean; type: TypeNode }[]
      returnType: TypeNode
      body: Stmt[]
      kernel?: boolean
    }

// The module an item is declared in, where the document has modules.
type ItemModule = { module?: string }

type Document = {
  schemaVersion: number
  items: (Item & ItemModule & { sourceFile?: string })[]
  modules?: { name: string; dependencies: string[] }[]
}
type TranspileOptions = {
  immutableValueTypes?: readonly string[]
  readonlyValueTypes?: readonly string[]
  // Emits only this module's items and no prelude; the other items still inform their lowering.
  module?: string
  // The functions lowered elsewhere that grow a text, as their own translation found; where it is
  // not given, any of them may.
  growing?: readonly string[]
}

function pascalCase(name: string): string {
  return name
    .split('_')
    .filter(Boolean)
    .map((part) => {
      const word = part.toUpperCase() === part ? part.toLowerCase() : part
      return word[0]!.toUpperCase() + word.slice(1)
    })
    .join('')
}

// The runtime function a struct's unknown is made by: its name in snake case, then `unknown`.
export const structUnknownName = (name: string): string =>
  [...name]
    .map((letter, at) =>
      letter >= 'A' && letter <= 'Z' ? `${at > 0 ? '_' : ''}${letter.toLowerCase()}` : letter,
    )
    .join('') + '_unknown'

function camelCase(name: string): string {
  const result = pascalCase(name)
  return result[0]!.toLowerCase() + result.slice(1)
}

const f64Methods: Record<string, string> = {
  abs: 'f64Abs',
  sqrt: 'f64Sqrt',
}
const f = ts.factory
const identifier = (name: string): ts.Identifier => f.createIdentifier(name)
const call = (name: string, ...args: ts.Expression[]): ts.Expression =>
  f.createCallExpression(identifier(name), undefined, args)
const member = (base: ts.Expression, name: string): ts.Expression =>
  f.createPropertyAccessExpression(base, name)
const object = (fields: [string, ts.Expression][]): ts.Expression =>
  f.createObjectLiteralExpression(
    fields.map(([name, value]) => f.createPropertyAssignment(name, value)),
  )
const parameter = (name: string, type: ts.TypeNode): ts.ParameterDeclaration =>
  f.createParameterDeclaration(undefined, undefined, name, undefined, type)
const exported = (visibility: string): ts.Modifier[] | undefined =>
  visibility === 'public' || visibility === 'crate'
    ? [f.createModifier(ts.SyntaxKind.ExportKeyword)]
    : undefined
const constant = (name: string, value: ts.Expression): ts.Statement =>
  f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [f.createVariableDeclaration(name, undefined, undefined, value)],
      ts.NodeFlags.Const,
    ),
  )
const comparison = (
  left: ts.Expression,
  operator: ts.BinaryOperator,
  right: ts.Expression,
): ts.Expression => f.createBinaryExpression(left, operator, right)
const andAll = (values: ts.Expression[]): ts.Expression =>
  values.length === 0
    ? f.createTrue()
    : values
        .slice(1)
        .reduce(
          (left, right) => comparison(left, ts.SyntaxKind.AmpersandAmpersandToken, right),
          values[0]!,
        )

function typePath(type: TypeNode): string {
  if (type.kind === 'slice') return `[${typePath(type.inner)}]`
  if (type.kind === 'reference') return `&${typePath(type.inner)}`
  const name = type.segments.join('::')
  return type.typeArguments
    ? `${name}<${type.typeArguments.map((item) => typePath(item)).join(',')}>`
    : name
}

// The element types, as Rust paths, of every vector type the items name anywhere.
export function vectorElementTypes(items: readonly object[]): Set<string> {
  const elements = new Set<string>()
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    const node = value as Partial<Extract<TypeNode, { kind: 'path' }>>
    if (node.kind === 'path' && node.segments?.[0] === 'Vec') {
      const element = node.typeArguments?.[0]
      if (element) elements.add(typePath(element))
    }
    for (const child of Object.values(value)) collect(child)
  }
  collect(items)
  return elements
}

// How a local is held where it is not its type's own value: a mutable text as a buffer it is
// appended to, the characters of a text read only by position as a view of that text, characters
// read only by position that may be either that view, a vector or an array, characters pushed
// to and read only by position as a vector, and mutable bytes as a buffer they are appended to.
type LocalForm = 'buffer' | 'view' | 'characters' | 'vector' | 'bytes'

// Each binding of a name is a place of its own, which a binding of characters records.
class LocalBindings extends Map<
  string,
  { type: string; name: string; form?: LocalForm; place?: string }
> {
  private readonly usedNames: Set<string>

  constructor(parent?: LocalBindings) {
    super(parent)
    this.usedNames = new Set(parent?.usedNames)
  }

  bind(rustName: string, type: string, form?: LocalForm, place?: string): string {
    const base = camelCase(rustName)
    let name = base,
      suffix = 1
    while (this.usedNames.has(name)) name = `${base}${suffix++}`
    this.usedNames.add(name)
    this.set(rustName, {
      type,
      name,
      ...(form === undefined ? {} : { form }),
      ...(place === undefined ? {} : { place }),
    })
    return name
  }
}

// Whether lowered statements read a local. Each local's name is unique along its scope chain, so a
// mention outside member and property names is a read of that local.
function readsLocal(nodes: readonly ts.Node[], name: string): boolean {
  const reads = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return node.text === name
    if (ts.isPropertyAccessExpression(node)) return reads(node.expression)
    if (ts.isPropertyAssignment(node))
      return (ts.isComputedPropertyName(node.name) && reads(node.name)) || reads(node.initializer)
    return ts.forEachChild(node, (child) => reads(child) || undefined) === true
  }
  return nodes.some(reads)
}

// `text.chars().collect()`: a text's characters, one element each.
function collectedCharacters(value: Expr): Expr | undefined {
  return value.kind === 'method-call' &&
    value.method === 'collect' &&
    value.arguments.length === 0 &&
    value.receiver.kind === 'method-call' &&
    value.receiver.method === 'chars' &&
    value.receiver.arguments.length === 0
    ? value.receiver.receiver
    : undefined
}

// The keys under which a node holds a type, whose paths name no local.
const typeKeys = new Set(['type', 'targetType', 'returnType', 'typeArguments'])

// The places that hold a text's characters: a function's parameter or local, or a struct's field,
// by the Rust names of the function or struct and of the place, and a local by its binding too.
const parameterPlace = (callee: string, name: string): string => `parameter ${callee} ${name}`
const localPlace = (owner: string, name: string, binding: number): string =>
  `local ${owner} ${name} ${binding}`
const fieldPlace = (struct: string, name: string): string => `field ${struct} ${name}`

// The types of bytes, owned or borrowed: both are a typed array nothing writes in place.
const byteTypes: ReadonlySet<string> = new Set(['Vec<u8>', '&[u8]'])

// The types of a place that holds characters, owned or borrowed.
const characterTypes: ReadonlySet<string> = new Set(['Vec<char>', '&Vec<char>', '&[char]'])

// What reads a value: by its count or a position; what it is handed to whole, as the initializer
// of a local, the argument of a parameter or the value of a field, where that place is one of
// characters (null for any other); or anything else.
type Reader = 'position' | 'other' | { readonly into: string | null }

class Transpiler {
  private readonly structs = new Map<string, Extract<Item, { kind: 'struct' }> & ItemModule>()
  private readonly enums = new Map<string, Extract<Item, { kind: 'enum' }> & ItemModule>()
  private readonly functions = new Map<string, Extract<Item, { kind: 'function' }> & ItemModule>()
  private readonly constants = new Map<string, string>()
  private readonly names = new Map<string, string>()
  private readonly copy = new Set<string>()
  private readonly vectorElements = new Set<string>()
  private readonly immutableValues: Set<string>
  private readonly readonlyValues: Set<string>
  private readonly equality = new Set<string>()
  private readonly opaque = new Set<string>()
  private returningOpaque = false
  private readonly module: string | undefined
  // The function whose body is being lowered, the ones that append to a string or a vector or
  // take a text's characters themselves, and the ones each function calls, by Rust name.
  private lowering: string | undefined
  // The places of characters read only by their count and by position, there or in the places
  // they are handed to whole.
  private readonly positional: ReadonlySet<string>
  // The place of each local bound to characters.
  private readonly localPlaces = new Map<Stmt, string>()
  private readonly growing = new Set<string>()
  private readonly calls = new Map<string, Set<string>>()
  private readonly growingElsewhere: ReadonlySet<string> | undefined
  // The functions found to grow a text once every function is lowered.
  grown: ReadonlySet<string> = new Set()

  constructor(
    private readonly document: Document,
    options: TranspileOptions = {},
  ) {
    this.module = options.module
    this.growingElsewhere = options.growing && new Set(options.growing)
    this.immutableValues = new Set(options.immutableValueTypes)
    this.readonlyValues = new Set([
      ...(options.immutableValueTypes ?? []),
      ...(options.readonlyValueTypes ?? []),
    ])
    if (document.schemaVersion !== 1)
      throw new Error(`unsupported AST version ${document.schemaVersion}`)
    // Vector elements decide which runtime copy helpers exist, so only the runtime modules
    // decide them; a check may not need a copy the runtime omits.
    const checkVectors = vectorElementTypes(
      document.items.filter((item) => item.module === 'checks'),
    )
    for (const name of vectorElementTypes(
      document.items.filter((item) => item.module !== 'checks'),
    ))
      this.vectorElements.add(name)
    for (const name of checkVectors)
      if (!this.vectorElements.has(name) && this.immutableValues.has(name))
        throw new Error(`CHECK evaluators copy vectors of ${name}, which the runtime does not copy`)
    for (const item of document.items) {
      // Items are found by Rust name across modules, so a repeated name would silently
      // resolve to whichever came last.
      if (this.names.has(item.name))
        throw new Error(`CHECK item name ${item.name} is declared more than once`)
      this.names.set(
        item.name,
        item.kind === 'struct' || item.kind === 'enum'
          ? pascalCase(item.name)
          : camelCase(item.name),
      )
      if (item.kind === 'constant') this.constants.set(item.name, this.path(item.type))
      if (item.kind === 'function') this.functions.set(item.name, item)
      if (item.kind === 'struct' || item.kind === 'enum') {
        if (item.kind === 'struct') {
          this.structs.set(item.name, item)
          if (
            item.visibility === 'public' &&
            item.fields.length > 0 &&
            item.fields.every((field) => field.visibility === 'private')
          )
            this.opaque.add(item.name)
        } else this.enums.set(item.name, item)
        if (item.derives.includes('Copy')) this.copy.add(item.name)
        if (item.derives.includes('PartialEq')) this.equality.add(item.name)
      }
    }
    for (const name of this.readonlyValues) {
      const item = this.structs.get(name) ?? this.enums.get(name)
      if (!item || !item.derives.includes('Clone') || this.opaque.has(name))
        throw new Error(`readonly value type must be a nonopaque Clone type: ${name}`)
    }
    for (const name of this.immutableValues) {
      const item = this.structs.get(name) ?? this.enums.get(name)
      if (!item || !item.derives.includes('Clone') || this.opaque.has(name))
        throw new Error(`immutable value type must be a nonopaque Clone type: ${name}`)
      const types =
        item.kind === 'struct'
          ? item.fields.map((field) => field.type)
          : item.variants.flatMap((variant) => (variant.payload ? [variant.payload] : []))
      if (types.some((type) => !this.immutableField(type)))
        throw new Error(`immutable value type has an unsupported field: ${name}`)
    }
    this.positional = this.positionallyRead()
  }

  // The places of characters that nothing reads but by their count and by position, there or in
  // another such place they are handed to whole, and that nothing writes but by pushing to a local:
  // each binding of a local, an immutable parameter, and a field of a struct without equality. Each
  // holds a view of a text, the characters pushed to a vector, or an array, as handed to it, and
  // none needs an array of its own; a local pushed to holds a vector of its own. Every place that
  // reads an item is translated with it, but for the checks, which are translated apart from the
  // runtime they call: the runtime decides its places alone, and a check reads none of them.
  private positionallyRead(): Set<string> {
    const candidates = new Set<string>()
    const escaped = new Set<string>()
    const flows = new Map<string, Set<string>>()
    // A translation of one module reads that module's items alone.
    const items = this.document.items.filter(
      (item) => this.module === undefined || item.module === this.module,
    )
    const functions = items.filter(
      (item): item is Extract<Item, { kind: 'function' }> & ItemModule => item.kind === 'function',
    )
    for (const item of items)
      if (item.kind === 'struct' && !this.equality.has(item.name))
        for (const field of item.fields)
          if (this.path(field.type) === 'Vec<char>')
            candidates.add(fieldPlace(item.name, field.name))
    for (const item of functions)
      if (!item.kernel)
        for (const parameter of item.parameters)
          if (!parameter.mutable && characterTypes.has(this.path(parameter.type)))
            candidates.add(parameterPlace(item.name, parameter.name))
    // The locals pushed to, by their places.
    const vectors = new Set<string>()
    for (const item of functions) {
      if (item.kernel) continue
      // The places this function's names stand for, as they are bound in each scope.
      const scope = new LocalBindings()
      for (const parameter of item.parameters) {
        const place = parameterPlace(item.name, parameter.name)
        scope.bind(
          parameter.name,
          this.path(parameter.type),
          undefined,
          candidates.has(place) ? place : undefined,
        )
      }
      // A check is translated apart from the runtime it calls, so it may not hold the runtime's
      // characters: whether a place of the runtime reads them from a text is not known there.
      const check = item.module === 'checks'
      const runtimeCharacters = (owner: ItemModule | undefined, type: TypeNode): void => {
        if (check && owner !== undefined && owner.module !== 'checks' && this.charactersType(type))
          throw new Error(`CHECK evaluator ${item.name} reads characters the runtime holds`)
      }
      const placeOf = (value: Expr, locals: LocalBindings): string | undefined => {
        if (value.kind === 'parenthesized') return placeOf(value.inner, locals)
        if (value.kind === 'path' && value.segments.length === 1)
          return locals.get(value.segments[0]!)?.place
        if (value.kind !== 'field') return undefined
        const base = this.infer(value.base, locals)
        const struct = base && this.structs.get(base.startsWith('&') ? base.slice(1) : base)
        const field = struct && struct.fields.find((field) => field.name === value.member)
        if (field) runtimeCharacters(struct, field.type)
        const place = this.fieldOf(value, locals)
        return place !== undefined && candidates.has(place) ? place : undefined
      }
      const read = (place: string, reader: Reader): void => {
        if (reader === 'position') return
        if (reader === 'other' || reader.into === null) escaped.add(place)
        else flows.set(place, (flows.get(place) ?? new Set()).add(reader.into))
      }
      const into = (place: string): Reader => ({ into: candidates.has(place) ? place : null })
      const expression = (value: Expr, locals: LocalBindings, reader: Reader): void => {
        const place = placeOf(value, locals)
        if (place !== undefined) {
          read(place, reader)
          if (value.kind === 'field') expression(value.base, locals, 'other')
          return
        }
        switch (value.kind) {
          case 'parenthesized':
            return expression(value.inner, locals, reader)
          case 'borrow':
            return expression(value.value, locals, reader)
          case 'method-call': {
            if (value.arguments.length === 0 && value.method === 'len')
              return expression(value.receiver, locals, 'position')
            const pushed = value.method === 'push' && placeOf(value.receiver, locals)
            if (pushed && vectors.has(pushed))
              return value.arguments.forEach((argument) => expression(argument, locals, 'other'))
            break
          }
          case 'index':
            expression(value.base, locals, 'position')
            return expression(value.index, locals, 'other')
          case 'call': {
            const callee =
              value.callee.kind === 'path' && value.callee.segments.length === 1
                ? this.functions.get(value.callee.segments[0]!)
                : undefined
            if (callee === undefined) break
            value.arguments.forEach((argument, at) => {
              const parameter = callee.parameters[at]
              if (parameter) runtimeCharacters(callee, parameter.type)
              expression(
                argument,
                locals,
                parameter ? into(parameterPlace(callee.name, parameter.name)) : 'other',
              )
            })
            return
          }
          case 'struct-literal': {
            const struct = this.structs.get(value.path.join('::'))
            for (const field of value.fields) {
              const declared = struct?.fields.find((candidate) => candidate.name === field.name)
              if (declared) runtimeCharacters(struct, declared.type)
              expression(field.value, locals, into(fieldPlace(value.path.join('::'), field.name)))
            }
            return
          }
          case 'assign': {
            // A local pushed to is handed what replaces it whole; any other place assigned, or an
            // element of it, is written.
            const replaced = placeOf(value.left, locals)
            if (replaced !== undefined && vectors.has(replaced))
              return expression(value.right, locals, { into: replaced })
            const written = placeOf(
              value.left.kind === 'index' ? value.left.base : value.left,
              locals,
            )
            if (written !== undefined) escaped.add(written)
            break
          }
        }
        for (const [key, child] of Object.entries(value))
          if (!typeKeys.has(key)) children(child, locals)
      }
      const children = (value: unknown, locals: LocalBindings): void => {
        if (!value || typeof value !== 'object') return
        if (Array.isArray(value)) return value.forEach((child) => children(child, locals))
        if (typeof (value as { kind?: unknown }).kind === 'string')
          return expression(value as Expr, locals, 'other')
        for (const [key, child] of Object.entries(value))
          if (!typeKeys.has(key)) children(child, locals)
      }
      const statements = (body: readonly Stmt[], locals: LocalBindings): void => {
        for (const statement of body) {
          if (statement.kind === 'local') {
            const name = statement.binding.name
            const type = statement.type
              ? this.path(statement.type)
              : this.infer(statement.initializer, locals)
            let place: string | undefined
            if (type === 'Vec<char>') {
              place = localPlace(item.name, name, this.localPlaces.size)
              this.localPlaces.set(statement, place)
              candidates.add(place)
              if (statement.binding.mutable) vectors.add(place)
            }
            expression(statement.initializer, locals, { into: place ?? null })
            locals.bind(name, type ?? '', undefined, place)
            continue
          }
          const value = statement.value
          if (value.kind === 'if') {
            expression(value.condition, locals, 'other')
            statements(value.body, new LocalBindings(locals))
            if (value.elseBody) statements(value.elseBody, new LocalBindings(locals))
          } else if (value.kind === 'while') {
            expression(value.condition, locals, 'other')
            statements(value.body, new LocalBindings(locals))
          } else if (value.kind === 'if-let') {
            expression(value.source, locals, 'other')
            const branch = new LocalBindings(locals)
            const payload = this.enums
              .get(value.enumName)
              ?.variants.find((variant) => variant.name === value.variant)?.payload
            if (value.payloadBinding !== null && payload)
              branch.bind(value.payloadBinding, this.path(payload))
            statements(value.body, branch)
          } else if (value.kind === 'return') expression(value.value, locals, 'other')
          else if (value.kind !== 'break') expression(value, locals, 'other')
        }
      }
      statements(item.body, scope)
    }
    const positional = new Set([...candidates].filter((place) => !escaped.has(place)))
    for (let changed = true; changed;) {
      changed = false
      for (const place of positional)
        if ([...(flows.get(place) ?? [])].some((target) => !positional.has(target))) {
          positional.delete(place)
          changed = true
        }
    }
    return positional
  }

  private charactersType(type: TypeNode): boolean {
    return characterTypes.has(this.path(type))
  }

  // The place of a struct's field an access names, by the struct its base is or borrows.
  private fieldOf(
    value: Extract<Expr, { kind: 'field' }>,
    locals: LocalBindings,
  ): string | undefined {
    const base = this.infer(value.base, locals)
    if (base === undefined) return undefined
    return fieldPlace(base.startsWith('&') ? base.slice(1) : base, value.member)
  }

  // How the characters an expression names are held where they are read only by position: as a
  // view of a text, or as either that or an array.
  private positionalForm(value: Expr, locals: LocalBindings): 'view' | 'characters' | undefined {
    if (value.kind === 'parenthesized') return this.positionalForm(value.inner, locals)
    if (value.kind === 'path' && value.segments.length === 1) {
      const form = locals.get(value.segments[0]!)?.form
      return form === 'view'
        ? form
        : form === 'characters' || form === 'vector'
          ? 'characters'
          : undefined
    }
    if (value.kind !== 'field') return undefined
    const place = this.fieldOf(value, locals)
    return place !== undefined && this.positional.has(place) ? 'characters' : undefined
  }

  // Characters handed whole to a place read only by position: a text's characters collected
  // there as a view of the text, and any others as they are held.
  private characters(value: Expr, locals: LocalBindings): ts.Expression {
    const text = collectedCharacters(value)
    if (text === undefined) return this.expression(value, locals)
    if (this.lowering !== undefined) this.growing.add(this.lowering)
    return call('textView', this.expression(text, locals))
  }

  private immutableField(type: TypeNode): boolean {
    const name = this.path(type)
    return (
      ['usize', 'u32', 'i32', 'i64', 'f64', 'bool', 'char', '&str', 'String', 'Vec<u8>'].includes(
        name,
      ) || this.immutableValues.has(name)
    )
  }

  private path(type: TypeNode): string {
    return typePath(type)
  }

  private type(type: TypeNode): ts.TypeNode {
    return this.typeName(this.path(type))
  }

  // The vector a local's characters are pushed to, where the expression names one.
  private vector(value: Expr, locals: LocalBindings): ts.Expression | undefined {
    const local =
      value.kind === 'path' && value.segments.length === 1
        ? locals.get(value.segments[0]!)
        : undefined
    return local?.form === 'vector' ? identifier(local.name) : undefined
  }

  // Characters handed whole to a local pushed to, as a vector of its own.
  private owned(value: Expr, locals: LocalBindings): ts.Expression {
    if (this.lowering !== undefined) this.growing.add(this.lowering)
    return call('ownedCharacters', this.characters(value, locals))
  }

  // The buffer a local text is appended to, where the expression names one.
  private buffered(value: Expr, locals: LocalBindings): ts.Expression | undefined {
    const local =
      value.kind === 'path' && value.segments.length === 1
        ? locals.get(value.segments[0]!)
        : undefined
    return local?.form === 'buffer' ? identifier(local.name) : undefined
  }

  // The buffer a local's bytes are appended to, where the expression names one.
  private byteBuffered(value: Expr, locals: LocalBindings): ts.Expression | undefined {
    if (value.kind === 'parenthesized') return this.byteBuffered(value.inner, locals)
    const local =
      value.kind === 'path' && value.segments.length === 1
        ? locals.get(value.segments[0]!)
        : undefined
    return local?.form === 'bytes' ? identifier(local.name) : undefined
  }

  private vectorElement(name: string): string | undefined {
    return name.startsWith('Vec<') && name.endsWith('>') ? name.slice(4, -1) : undefined
  }

  private typeName(name: string): ts.TypeNode {
    if (name === '&[u16]')
      return f.createTypeReferenceNode('Readonly', [f.createTypeReferenceNode('Uint16Array')])
    if (byteTypes.has(name)) return f.createTypeReferenceNode('Uint8Array')
    if (name.startsWith('&[') && name.endsWith(']'))
      return f.createTypeReferenceNode('ReadonlyArray', [this.typeName(name.slice(2, -1))])
    if (['usize', 'u8', 'u16', 'u32', 'i32', 'f64'].includes(name))
      return f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword)
    if (name === 'i64') return f.createKeywordTypeNode(ts.SyntaxKind.BigIntKeyword)
    if (name === 'bool') return f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword)
    if (['char', 'str', '&str', 'String'].includes(name))
      return f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
    if (name.startsWith('&') && this.structs.has(name.slice(1))) return this.typeName(name.slice(1))
    if (name === 'Vec<char>')
      return f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword))
    if (name === 'Vec<usize>')
      return f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword))
    const element = this.vectorElement(name)
    if (element && (this.structs.has(element) || this.enums.has(element)))
      return f.createArrayTypeNode(this.typeName(element))
    if (this.structs.has(name) || this.enums.has(name))
      return f.createTypeReferenceNode(this.names.get(name)!)
    throw new Error(`type outside TypeScript lowering: ${name}`)
  }

  private crateRecordTransfer(value: Expr, destination: string): boolean {
    const structure = this.structs.get(destination)
    if (
      !structure?.derives.includes('Clone') ||
      structure.derives.includes('Copy') ||
      value.kind !== 'call' ||
      value.callee.kind !== 'path' ||
      value.callee.segments.length !== 1
    )
      return false
    const fn = this.functions.get(value.callee.segments[0]!)
    return fn?.visibility === 'crate' && this.path(fn.returnType) === destination
  }

  // The copy or comparison helper of a record, which its record's translation declares, exported
  // where the record is: a translation that calls one its record's translation does not keep, or
  // a check one the runtime keeps private, fails here rather than in the compiler reading it.
  private helper(kind: 'copy' | 'equal', name: string): string {
    const item = this.structs.get(name) ?? this.enums.get(name)
    if (!item) throw new Error(`CHECK evaluators ${kind} ${name}, which is no record`)
    if (!this.declaresHelper(kind, name))
      throw new Error(`CHECK evaluators ${kind} ${name}, whose translation declares no ${kind}`)
    if (
      this.module !== undefined &&
      item.module !== this.module &&
      item.visibility !== 'public' &&
      item.visibility !== 'crate'
    )
      throw new Error(`CHECK evaluators ${kind} ${name}, whose ${kind} the runtime keeps private`)
    return kind + this.names.get(name)!
  }

  // Whether a record's translation declares its copy or comparison helper: an immutable value is
  // shared rather than copied, but where vectors of it are copied.
  private declaresHelper(kind: 'copy' | 'equal', name: string): boolean {
    return kind === 'copy'
      ? !this.immutableValues.has(name) || this.vectorElements.has(name)
      : this.equality.has(name)
  }

  private clone(value: ts.Expression, type: TypeNode | string): ts.Expression {
    const name = typeof type === 'string' ? type : this.path(type)
    return this.copy.has(name) && !this.immutableValues.has(name)
      ? call(this.helper('copy', name), value)
      : value
  }

  private detach(value: ts.Expression, type: TypeNode | string): ts.Expression {
    const name = typeof type === 'string' ? type : this.path(type)
    if (name === 'usize' || name === 'u32') return call('checkedIndex', value)
    if (name === 'i32') return call('checkedI32', value)
    if (name === 'i64') return call('checkedI64', value)
    if (name === 'f64') return call('checkedF64', value)
    if (name === 'bool') return call('checkedBool', value)
    if (name === 'char') return call('checkedChar', value)
    if (name === '&str' || name === 'String') return call('checkedString', value)
    // Bytes are shared: nothing writes them in place.
    if (byteTypes.has(name)) return call('checkedBytes', value)
    if (this.immutableValues.has(name)) return value
    if (name.startsWith('&') && this.structs.has(name.slice(1))) {
      const inner = name.slice(1)
      // An immutable value is shared wherever it is reached, as it is where it is owned.
      if (this.immutableValues.has(inner)) return value
      return this.opaque.has(inner)
        ? call('checkedOpaque', value)
        : call(this.helper('copy', inner), value)
    }
    if (name === 'Vec<char>') return call('checkedChars', value)
    if (name === 'Vec<usize>') return call('checkedIndices', value)
    const element = this.vectorElement(name)
    if (element && (this.structs.has(element) || this.enums.has(element)))
      return call('checkedStructs', value, identifier(this.helper('copy', element)))
    return this.structs.has(name) || this.enums.has(name)
      ? call(this.helper('copy', name), value)
      : value
  }

  private equal(left: ts.Expression, right: ts.Expression, type: TypeNode | string): ts.Expression {
    const name = typeof type === 'string' ? type : this.path(type)
    if (byteTypes.has(name)) return call('equalBytes', left, right)
    return this.equality.has(name)
      ? call(this.helper('equal', name), left, right)
      : comparison(left, ts.SyntaxKind.EqualsEqualsEqualsToken, right)
  }

  private infer(value: Expr, locals: LocalBindings): string | undefined {
    switch (value.kind) {
      case 'path':
        if (value.segments.length === 2 && this.enums.has(value.segments[0]!))
          return value.segments[0]
        return (
          locals.get(value.segments.join('::'))?.type ??
          this.constants.get(value.segments.join('::'))
        )
      case 'index-from-signed':
        return 'usize'
      case 'float':
      case 'float-from-text':
        return 'f64'
      case 'float-bits':
        return value.operation === 'encode-double'
          ? 'i64'
          : value.operation === 'encode-single'
            ? 'i32'
            : 'f64'
      case 'integer':
        return value.integerType ?? 'usize'
      case 'character':
      case 'character-from-codepoint':
        return 'char'
      case 'boolean':
        return 'bool'
      case 'string':
        return '&str'
      case 'parenthesized':
        return this.infer(value.inner, locals)
      case 'borrow': {
        const inner = this.infer(value.value, locals)
        return inner === 'Vec<u8>' ? '&[u8]' : inner ? `&${inner}` : undefined
      }
      case 'unary':
        return this.infer(value.value, locals) === 'f64' ? 'f64' : 'i32'
      case 'cast':
        return this.path(value.targetType)
      case 'binary':
        if (['add', 'subtract', 'multiply', 'divide', 'remainder'].includes(value.operator))
          return this.infer(value.left, locals) === 'i32' ||
            this.infer(value.right, locals) === 'i32'
            ? 'i32'
            : this.infer(value.left, locals)
        return value.operator === 'add-assign' ? undefined : 'bool'
      case 'field': {
        const base = this.infer(value.base, locals)
        const field = base
          ? this.structs
              .get(base.startsWith('&') ? base.slice(1) : base)
              ?.fields.find((candidate) => candidate.name === value.member)
          : undefined
        return field ? this.path(field.type) : undefined
      }
      case 'index': {
        const base = this.infer(value.base, locals)
        return base?.startsWith('&[')
          ? base.slice(2, -1)
          : base
            ? this.vectorElement(base)
            : undefined
      }
      case 'struct-literal':
        return value.path.join('::')
      case 'method-call':
        if (['abs', 'sqrt'].includes(value.method)) return 'f64'
        if (value.method === 'clone') return this.infer(value.receiver, locals)
        if (value.method === 'to_owned') return 'String'
        if (value.method === 'as_str') return '&str'
        return value.method === 'collect'
          ? 'Vec<char>'
          : value.method === 'len'
            ? 'usize'
            : value.method === 'to_ascii_lowercase'
              ? 'char'
              : undefined
      case 'call':
        if (value.callee.kind === 'path' && value.callee.segments.length === 1)
          return this.functions.get(value.callee.segments[0]!)
            ? this.path(this.functions.get(value.callee.segments[0]!)!.returnType)
            : undefined
        if (value.callee.kind === 'path' && value.callee.segments.join('::') === 'Vec::new')
          return 'Vec<usize>'
        return value.callee.kind === 'path' && value.callee.segments.length === 2
          ? value.callee.segments[0]
          : undefined
      default:
        return undefined
    }
  }

  private expression(value: Expr, locals: LocalBindings): ts.Expression {
    switch (value.kind) {
      case 'array':
        return f.createArrayLiteralExpression(
          value.elements.map((entry) =>
            entry.kind === 'unary' && entry.value.kind === 'integer'
              ? f.createPrefixUnaryExpression(
                  ts.SyntaxKind.MinusToken,
                  this.expression(entry.value, locals),
                )
              : this.expression(entry, locals),
          ),
        )
      case 'path': {
        if (value.segments.length === 1) {
          const name = value.segments[0]!
          const local = locals.get(name)
          // A buffer is read as the text appended to it so far.
          if (local?.form === 'buffer') return call('bufferedText', identifier(local.name))
          // Bytes being appended to are read as a copy of those appended so far.
          if (local?.form === 'bytes') return call('bufferedBytes', identifier(local.name))
          return identifier(local?.name ?? this.names.get(name) ?? camelCase(name))
        }
        const [enumName, variant] = value.segments
        if (
          !this.enums
            .get(enumName!)
            ?.variants.some((candidate) => candidate.name === variant && !candidate.payload)
        )
          throw new Error(`unknown unit variant ${value.segments.join('::')}`)
        return object([['kind', f.createStringLiteral(variant!)]])
      }
      case 'index-from-signed':
        return call(
          'indexFromI32',
          this.expression(value.value, locals),
          this.expression(value.fallback, locals),
        )
      case 'float-from-text':
        return call(
          'f64FromText',
          this.expression(value.value, locals),
          this.expression(value.fallback, locals),
        )
      case 'float-bits':
        return call(
          {
            'decode-double': 'f64FromI64Bits',
            'encode-double': 'f64ToI64Bits',
            'decode-single': 'f32FromI32Bits',
            'encode-single': 'f32ToI32Bits',
          }[value.operation],
          this.expression(value.value, locals),
        )
      case 'float': {
        const literal = f.createNumericLiteral(value.digits.replace(/^-/, ''))
        return value.digits.startsWith('-')
          ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal)
          : literal
      }
      case 'integer':
        if (value.integerType === 'i64') {
          const literal = f.createBigIntLiteral(`${value.digits.replace(/^-/, '')}n`)
          return value.digits.startsWith('-')
            ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal)
            : literal
        }
        return f.createNumericLiteral(value.digits)
      case 'character-from-codepoint':
        return call(
          'characterFromI32',
          this.expression(value.value, locals),
          this.expression(value.fallback, locals),
        )
      case 'character':
        return f.createStringLiteral(value.scalar)
      case 'boolean':
        return value.state ? f.createTrue() : f.createFalse()
      case 'string':
        return f.createStringLiteral(value.text)
      case 'parenthesized':
        return f.createParenthesizedExpression(this.expression(value.inner, locals))
      case 'borrow':
        return this.expression(value.value, locals)
      case 'unary':
        if (value.operator !== 'negate') throw new Error('unsupported unary operator')
        return call(
          this.infer(value.value, locals) === 'f64' ? 'f64Negate' : 'checkedSignedNegate',
          this.expression(value.value, locals),
        )
      case 'cast':
        if (this.path(value.targetType) === 'u8')
          return call('toByte', this.expression(value.value, locals))
        if (this.infer(value.value, locals) === 'u8') {
          if (!['i32', 'usize'].includes(this.path(value.targetType)))
            throw new Error('unsupported cast target')
          return this.expression(value.value, locals)
        }
        if (this.path(value.targetType) === 'f64')
          return call('Number', call('checkedI32', this.expression(value.value, locals)))
        if (this.path(value.targetType) === 'i32' && this.infer(value.value, locals) === 'f64')
          return call('f64ToI32', this.expression(value.value, locals))
        if (
          this.path(value.targetType) === 'u32' ||
          (this.path(value.targetType) === 'i32' && this.infer(value.value, locals) === 'char')
        )
          return f.createNonNullExpression(
            f.createCallExpression(
              member(call('checkedChar', this.expression(value.value, locals)), 'codePointAt'),
              undefined,
              [f.createNumericLiteral(0)],
            ),
          )
        if (this.path(value.targetType) === 'i32' && this.infer(value.value, locals) === 'usize')
          return call('checkedI32', call('checkedIndex', this.expression(value.value, locals)))
        if (this.path(value.targetType) === 'i32')
          return call(
            'Number',
            f.createCallExpression(member(identifier('BigInt'), 'asIntN'), undefined, [
              f.createNumericLiteral(32),
              call('checkedI64', this.expression(value.value, locals)),
            ]),
          )
        if (this.path(value.targetType) === 'i64')
          return call('BigInt', call('checkedI32', this.expression(value.value, locals)))
        if (this.path(value.targetType) === 'usize')
          return call('checkedIndex', this.expression(value.value, locals))
        throw new Error('unsupported cast target')
      case 'binary': {
        const left = this.expression(value.left, locals)
        const right = this.expression(value.right, locals)
        if (this.infer(value.left, locals) === 'f64') {
          const helpers: Record<string, string> = {
            add: 'f64Add',
            subtract: 'f64Subtract',
            multiply: 'f64Multiply',
            divide: 'f64Divide',
          }
          const helper = helpers[value.operator]
          if (helper) return call(helper, left, right)
        }
        const signed =
          this.infer(value.left, locals) === 'i32' || this.infer(value.right, locals) === 'i32'
        if (this.infer(value.left, locals) === 'i64') {
          if (value.operator === 'multiply') return call('checkedI64Multiply', left, right)
          if (value.operator === 'add') return call('checkedI64Add', left, right)
          if (value.operator === 'subtract') return call('checkedI64Subtract', left, right)
          if (value.operator === 'divide') return call('checkedI64Divide', left, right)
          if (value.operator === 'remainder') return call('checkedI64Remainder', left, right)
        }
        if (value.operator === 'multiply') return call('checkedSignedMultiply', left, right)
        if (value.operator === 'divide') return call('checkedSignedDivide', left, right)
        if (value.operator === 'remainder') return call('checkedSignedRemainder', left, right)
        if (value.operator === 'add')
          return call(signed ? 'checkedSignedAdd' : 'checkedAdd', left, right)
        if (value.operator === 'subtract')
          return call(signed ? 'checkedSignedSubtract' : 'checkedSubtract', left, right)
        if (value.operator === 'add-assign')
          return comparison(left, ts.SyntaxKind.EqualsToken, call('checkedAdd', left, right))
        if (value.operator === 'equal' || value.operator === 'not-equal') {
          const equality = this.equal(left, right, this.infer(value.left, locals) ?? '')
          return value.operator === 'equal'
            ? equality
            : f.createPrefixUnaryExpression(
                ts.SyntaxKind.ExclamationToken,
                f.createParenthesizedExpression(equality),
              )
        }
        const symbols: Record<string, ts.BinaryOperator> = {
          'less-than': ts.SyntaxKind.LessThanToken,
          'less-or-equal': ts.SyntaxKind.LessThanEqualsToken,
          'greater-than': ts.SyntaxKind.GreaterThanToken,
          'greater-or-equal': ts.SyntaxKind.GreaterThanEqualsToken,
          and: ts.SyntaxKind.AmpersandAmpersandToken,
          or: ts.SyntaxKind.BarBarToken,
        }
        const operator = symbols[value.operator]
        if (operator === undefined) throw new Error(`unknown operator ${value.operator}`)
        return comparison(left, operator, right)
      }
      case 'field':
        return member(this.expression(value.base, locals), camelCase(value.member))
      case 'index': {
        const form = this.positionalForm(value.base, locals)
        if (form !== undefined)
          return call(
            form === 'view' ? 'indexView' : 'indexCharacters',
            this.expression(value.base, locals),
            call('checkedIndex', this.expression(value.index, locals)),
          )
        const baseType = this.infer(value.base, locals) ?? ''
        if (byteTypes.has(baseType)) {
          const buffer = this.byteBuffered(value.base, locals)
          const at = call('checkedIndex', this.expression(value.index, locals))
          return buffer !== undefined
            ? call('indexByteBuffer', buffer, at)
            : call('indexBytes', this.expression(value.base, locals), at)
        }
        if (baseType.startsWith('&['))
          return call(
            'indexStatic',
            this.expression(value.base, locals),
            call('checkedIndex', this.expression(value.index, locals)),
          )
        const element = this.vectorElement(baseType)
        const values = this.expression(value.base, locals)
        const index = call('checkedIndex', this.expression(value.index, locals))
        if (element && (this.structs.has(element) || this.enums.has(element)))
          return call('indexStruct', values, index, identifier(this.helper('copy', element)))
        return call(element === 'usize' ? 'indexNumber' : 'indexChar', values, index)
      }
      case 'method-call':
        if (['abs', 'sqrt'].includes(value.method) && value.arguments.length === 0)
          return call(f64Methods[value.method]!, this.expression(value.receiver, locals))
        if (value.method === 'clone')
          return this.detach(
            this.expression(value.receiver, locals),
            this.infer(value.receiver, locals)!,
          )
        if (value.method === 'to_owned' || value.method === 'as_str')
          return this.expression(value.receiver, locals)
        if (value.method === 'len' && value.arguments.length === 0)
          return member(
            this.byteBuffered(value.receiver, locals) ?? this.expression(value.receiver, locals),
            'length',
          )
        if (value.method === 'to_ascii_lowercase' && value.arguments.length === 0)
          return call('asciiLowercase', this.expression(value.receiver, locals))
        if (
          value.method === 'collect' &&
          value.arguments.length === 0 &&
          value.receiver.kind === 'method-call' &&
          value.receiver.method === 'chars' &&
          value.receiver.arguments.length === 0
        ) {
          if (this.lowering !== undefined) this.growing.add(this.lowering)
          return call('textCharacters', this.expression(value.receiver.receiver, locals))
        }
        throw new Error(`unsupported method ${value.method}`)
      case 'struct-literal': {
        const item = this.structs.get(value.path.join('::'))
        if (!item) throw new Error(`unknown struct ${value.path.join('::')}`)
        return object(
          value.fields.map((field) => {
            const declaration = item.fields.find((candidate) => candidate.name === field.name)
            if (!declaration) throw new Error(`unknown field ${item.name}.${field.name}`)
            if (this.positional.has(fieldPlace(item.name, field.name)))
              return [camelCase(field.name), this.characters(field.value, locals)]
            return [
              camelCase(field.name),
              this.clone(this.expression(field.value, locals), declaration.type),
            ]
          }),
        )
      }
      case 'call': {
        if (
          value.callee.kind === 'path' &&
          value.callee.segments.join('::') === 'String::new' &&
          value.arguments.length === 0
        )
          return f.createStringLiteral('')
        if (
          value.callee.kind === 'path' &&
          value.callee.segments.join('::') === 'Vec::new' &&
          value.arguments.length === 0
        )
          return f.createArrayLiteralExpression()
        if (value.callee.kind === 'path' && value.callee.segments.length === 1) {
          const name = value.callee.segments[0]!
          const functionItem = this.functions.get(name)
          if (!functionItem || functionItem.parameters.length !== value.arguments.length)
            throw new Error(`unknown function or wrong argument count ${name}`)
          if (this.lowering !== undefined) this.calls.get(this.lowering)?.add(name)
          return call(
            this.names.get(name)!,
            ...value.arguments.map((argument, at) =>
              this.positional.has(parameterPlace(name, functionItem.parameters[at]!.name))
                ? this.characters(argument, locals)
                : this.expression(argument, locals),
            ),
          )
        }
        if (
          value.callee.kind !== 'path' ||
          value.callee.segments.length !== 2 ||
          value.arguments.length !== 1
        )
          throw new Error('unsupported call')
        const [enumName, variant] = value.callee.segments
        const payload = this.enums
          .get(enumName!)
          ?.variants.find((candidate) => candidate.name === variant)?.payload
        if (!payload) throw new Error(`unknown payload variant ${enumName}::${variant}`)
        const argument = this.expression(value.arguments[0]!, locals)
        const payloadValue =
          payload.kind === 'path' && this.opaque.has(payload.segments.join('::'))
            ? call('sealOpaque', argument)
            : this.clone(argument, payload)
        return object([
          ['kind', f.createStringLiteral(variant!)],
          ['value', payloadValue],
        ])
      }
      default:
        throw new Error(`expression ${value.kind} needs statement lowering`)
    }
  }

  private statements(statements: Stmt[], locals: LocalBindings): ts.Statement[] {
    const result: ts.Statement[] = []
    for (const [index, statement] of statements.entries()) {
      if (statement.kind === 'local') {
        const rustName = statement.binding.name
        const type = statement.type
          ? this.path(statement.type)
          : this.infer(statement.initializer, locals)
        if (!type) throw new Error(`cannot infer ${rustName}`)
        const place = this.localPlaces.get(statement)
        if (place !== undefined && this.positional.has(place)) {
          if (statement.binding.mutable) {
            const value = this.owned(statement.initializer, locals)
            result.push(
              f.createVariableStatement(
                undefined,
                f.createVariableDeclarationList(
                  [
                    f.createVariableDeclaration(
                      locals.bind(rustName, type, 'vector'),
                      undefined,
                      f.createTypeReferenceNode('CharacterVector'),
                      value,
                    ),
                  ],
                  ts.NodeFlags.Let,
                ),
              ),
            )
            continue
          }
          const view = collectedCharacters(statement.initializer) !== undefined
          const value = this.characters(statement.initializer, locals)
          const name = locals.bind(rustName, type, view ? 'view' : 'characters')
          result.push(
            view
              ? constant(name, value)
              : f.createVariableStatement(
                  undefined,
                  f.createVariableDeclarationList(
                    [
                      f.createVariableDeclaration(
                        name,
                        undefined,
                        f.createTypeReferenceNode('Characters'),
                        value,
                      ),
                    ],
                    ts.NodeFlags.Const,
                  ),
                ),
          )
          continue
        }
        if (type === 'Vec<u8>') {
          const fresh =
            statement.initializer.kind === 'call' &&
            statement.initializer.callee.kind === 'path' &&
            statement.initializer.callee.segments.join('::') === 'Vec::new'
          const bytes = fresh
            ? f.createNewExpression(identifier('Uint8Array'), undefined, [
                f.createNumericLiteral(0),
              ])
            : this.expression(statement.initializer, locals)
          // Mutable bytes are appended to through a buffer of their own storage.
          if (statement.binding.mutable) {
            if (this.lowering !== undefined) this.growing.add(this.lowering)
            result.push(constant(locals.bind(rustName, type, 'bytes'), call('byteBuffer', bytes)))
          } else
            result.push(
              f.createVariableStatement(
                undefined,
                f.createVariableDeclarationList(
                  [
                    f.createVariableDeclaration(
                      locals.bind(rustName, type),
                      undefined,
                      this.typeName(type),
                      bytes,
                    ),
                  ],
                  ts.NodeFlags.Const,
                ),
              ),
            )
          continue
        }
        const value = this.clone(this.expression(statement.initializer, locals), type)
        // A mutable text is appended to through a buffer, whose pieces join a block at a time.
        if (statement.binding.mutable && type === 'String') {
          const name = locals.bind(rustName, type, 'buffer')
          result.push(constant(name, call('textBuffer', value)))
          continue
        }
        const name = locals.bind(rustName, type)
        result.push(
          f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [f.createVariableDeclaration(name, undefined, this.typeName(type), value)],
              statement.binding.mutable ? ts.NodeFlags.Let : ts.NodeFlags.Const,
            ),
          ),
        )
        continue
      }
      const value = statement.value
      if (value.kind === 'return')
        result.push(
          f.createReturnStatement(
            this.returningOpaque
              ? call('sealOpaque', this.expression(value.value, locals))
              : this.expression(value.value, locals),
          ),
        )
      else if (value.kind === 'break') result.push(f.createBreakStatement())
      else if (value.kind === 'assign' && this.vector(value.left, locals) !== undefined)
        result.push(
          f.createExpressionStatement(
            comparison(
              this.vector(value.left, locals)!,
              ts.SyntaxKind.EqualsToken,
              this.owned(value.right, locals),
            ),
          ),
        )
      else if (
        value.kind === 'method-call' &&
        value.method === 'push' &&
        this.vector(value.receiver, locals) !== undefined
      ) {
        if (this.lowering !== undefined) this.growing.add(this.lowering)
        result.push(
          f.createExpressionStatement(
            call(
              'pushCharacter',
              this.vector(value.receiver, locals)!,
              this.expression(value.arguments[0]!, locals),
            ),
          ),
        )
      } else if (value.kind === 'assign' && this.byteBuffered(value.left, locals) !== undefined) {
        result.push(
          f.createExpressionStatement(
            call(
              'byteBufferReplace',
              this.byteBuffered(value.left, locals)!,
              this.expression(value.right, locals),
            ),
          ),
        )
      } else if (
        value.kind === 'method-call' &&
        value.method === 'push' &&
        this.byteBuffered(value.receiver, locals) !== undefined
      ) {
        if (this.lowering !== undefined) this.growing.add(this.lowering)
        result.push(
          f.createExpressionStatement(
            call(
              'pushByte',
              this.byteBuffered(value.receiver, locals)!,
              this.expression(value.arguments[0]!, locals),
            ),
          ),
        )
      } else if (value.kind === 'assign' && this.buffered(value.left, locals) !== undefined) {
        result.push(
          f.createExpressionStatement(
            call(
              'bufferReplace',
              this.buffered(value.left, locals)!,
              this.detach(this.expression(value.right, locals), 'String'),
            ),
          ),
        )
      } else if (value.kind === 'assign') {
        const left =
          value.left.kind === 'index'
            ? f.createElementAccessExpression(
                this.expression(value.left.base, locals),
                call(
                  'checkedIndexIn',
                  this.expression(value.left.base, locals),
                  this.expression(value.left.index, locals),
                ),
              )
            : this.expression(value.left, locals)
        const type = this.infer(value.left, locals)
        if (!type) throw new Error('cannot infer assignment destination')
        result.push(
          f.createExpressionStatement(
            comparison(
              left,
              ts.SyntaxKind.EqualsToken,
              this.crateRecordTransfer(value.right, type)
                ? this.expression(value.right, locals)
                : this.detach(this.expression(value.right, locals), type),
            ),
          ),
        )
      } else if (
        value.kind === 'method-call' &&
        ['push', 'push_str'].includes(value.method) &&
        this.infer(value.receiver, locals) === 'String'
      ) {
        if (this.lowering !== undefined) this.growing.add(this.lowering)
        const argument = this.expression(value.arguments[0]!, locals)
        const appended = value.method === 'push' ? call('checkedChar', argument) : argument
        const buffer = this.buffered(value.receiver, locals)
        if (buffer !== undefined) {
          result.push(f.createExpressionStatement(call('bufferAppend', buffer, appended)))
          continue
        }
        const receiver = this.expression(value.receiver, locals)
        result.push(
          f.createExpressionStatement(
            comparison(receiver, ts.SyntaxKind.EqualsToken, call('appendText', receiver, appended)),
          ),
        )
      } else if (value.kind === 'method-call' && value.method === 'push') {
        if (this.lowering !== undefined) this.growing.add(this.lowering)
        const element = this.vectorElement(this.infer(value.receiver, locals) ?? '')
        result.push(
          f.createExpressionStatement(
            element && (this.structs.has(element) || this.enums.has(element))
              ? call(
                  'pushStruct',
                  this.expression(value.receiver, locals),
                  this.expression(value.arguments[0]!, locals),
                  identifier(this.helper('copy', element)),
                )
              : call(
                  element === 'char' ? 'pushChar' : 'pushIndex',
                  this.expression(value.receiver, locals),
                  this.expression(value.arguments[0]!, locals),
                ),
          ),
        )
      } else if (value.kind === 'if-let') {
        if (value.source.kind !== 'path' || value.source.segments.length !== 1)
          throw new Error('if-let source must be an identifier')
        const variant = this.enums
          .get(value.enumName)
          ?.variants.find((variant) => variant.name === value.variant)
        const payload = variant?.payload
        if (
          !variant ||
          (!payload && value.payloadBinding !== null) ||
          this.infer(value.source, locals) !== value.enumName
        )
          throw new Error('if-let pattern is not a matching payload enum variant')
        const source = this.expression(value.source, locals)
        const branchLocals = new LocalBindings(locals)
        const bindings: ts.Statement[] = []
        let bound: string | undefined
        if (value.payloadBinding !== null) {
          if (!payload) throw new Error('unit variant has no payload')
          if (typeof value.payloadBinding !== 'string' || !value.payloadBinding.length)
            throw new Error('if-let payload binding must be a name or null')
          bound = branchLocals.bind(value.payloadBinding, this.path(payload))
          bindings.push(
            f.createVariableStatement(
              undefined,
              f.createVariableDeclarationList(
                [
                  f.createVariableDeclaration(
                    bound,
                    undefined,
                    this.type(payload),
                    this.detach(member(source, 'value'), payload),
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            ),
          )
        }
        const body = this.statements(value.body, branchLocals)
        result.push(
          f.createIfStatement(
            comparison(
              member(source, 'kind'),
              ts.SyntaxKind.EqualsEqualsEqualsToken,
              f.createStringLiteral(value.variant),
            ),
            // A payload the branch never reads, as Rust's `_name` binds it, is not copied out.
            f.createBlock(
              [...(bound !== undefined && readsLocal(body, bound) ? bindings : []), ...body],
              true,
            ),
          ),
        )
      } else if (value.kind === 'if') {
        const alternate = value.elseBody
          ? this.statements(value.elseBody, new LocalBindings(locals))
          : undefined
        result.push(
          f.createIfStatement(
            this.expression(value.condition, locals),
            f.createBlock(this.statements(value.body, new LocalBindings(locals)), true),
            alternate?.length === 1 && ts.isIfStatement(alternate[0]!)
              ? alternate[0]
              : alternate
                ? f.createBlock(alternate, true)
                : undefined,
          ),
        )
      } else if (value.kind === 'while')
        result.push(
          f.createWhileStatement(
            this.expression(value.condition, locals),
            f.createBlock(this.statements(value.body, new LocalBindings(locals)), true),
          ),
        )
      else {
        const expression = this.expression(value, locals)
        result.push(
          index === statements.length - 1 && !statement.semicolon
            ? f.createReturnStatement(
                this.returningOpaque ? call('sealOpaque', expression) : expression,
              )
            : f.createExpressionStatement(expression),
        )
      }
    }
    return result
  }

  // The functions that append to a string or a vector or take a text's characters, themselves or
  // through a function they call. A function lowered elsewhere may where its own translation is
  // not told, but for a kernel, which computes digits natively.
  private reachesGrowth(): Set<string> {
    const reached = new Set(this.growing)
    const elsewhere = (callee: string): boolean =>
      this.growingElsewhere?.has(callee) ?? !this.functions.get(callee)?.kernel
    const grows = (callee: string): boolean =>
      reached.has(callee) || (!this.calls.has(callee) && elsewhere(callee))
    for (let grown = true; grown;) {
      grown = false
      for (const [caller, callees] of this.calls)
        if (!reached.has(caller) && [...callees].some(grows)) {
          reached.add(caller)
          grown = true
        }
    }
    return reached
  }

  // A type's unknown, where it has one: an enum's Unknown variant, or what the runtime's function
  // named for a struct and `unknown` returns.
  private unknownOf(type: TypeNode): ts.Expression | undefined {
    const name = this.path(type)
    const item = this.enums.get(name)
    if (item?.variants.some((variant) => variant.name === 'Unknown' && !variant.payload))
      return object([['kind', f.createStringLiteral('Unknown')]])
    const constructor = this.functions.get(structUnknownName(name))
    return this.structs.has(name) &&
      constructor?.parameters.length === 0 &&
      this.path(constructor.returnType) === name
      ? call(this.names.get(constructor.name)!)
      : undefined
  }

  private function(
    name: string,
    params: ts.ParameterDeclaration[],
    result: ts.TypeNode,
    body: ts.Statement[],
    visibility = 'private',
  ): ts.FunctionDeclaration {
    return f.createFunctionDeclaration(
      exported(visibility),
      undefined,
      name,
      undefined,
      params,
      result,
      f.createBlock(body, true),
    )
  }

  private emitStruct(item: Extract<Item, { kind: 'struct' }>): ts.Statement[] {
    const name = this.names.get(item.name)!
    const fields = item.fields.map((field) =>
      f.createPropertySignature(
        this.opaque.has(item.name) || this.readonlyValues.has(item.name)
          ? [f.createModifier(ts.SyntaxKind.ReadonlyKeyword)]
          : undefined,
        camelCase(field.name),
        undefined,
        this.positional.has(fieldPlace(item.name, field.name))
          ? f.createTypeReferenceNode('Characters')
          : this.type(field.type),
      ),
    )
    const declarations: ts.Statement[] = [
      f.createInterfaceDeclaration(exported(item.visibility), name, undefined, undefined, fields),
    ]
    const nameType = f.createTypeReferenceNode(name)
    if (this.declaresHelper('copy', item.name))
      declarations.push(
        this.function(
          `copy${name}`,
          [parameter('value', nameType)],
          nameType,
          [
            f.createReturnStatement(
              this.opaque.has(item.name)
                ? call('checkedOpaque', identifier('value'))
                : object(
                    item.fields.map((field) => [
                      camelCase(field.name),
                      // Characters nothing writes are shared, not copied, but a vector, which its
                      // owner pushes to; a struct a caller outside the translation may hand over
                      // checks what it is given.
                      this.positional.has(fieldPlace(item.name, field.name))
                        ? call(
                            item.visibility === 'private' ? 'copyCharacters' : 'checkedCharacters',
                            member(identifier('value'), camelCase(field.name)),
                          )
                        : this.detach(
                            member(identifier('value'), camelCase(field.name)),
                            field.type,
                          ),
                    ]),
                  ),
            ),
          ],
          item.visibility,
        ),
      )
    if (this.declaresHelper('equal', item.name))
      declarations.push(
        this.function(
          `equal${name}`,
          [parameter('left', nameType), parameter('right', nameType)],
          f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
          [
            f.createReturnStatement(
              andAll(
                item.fields.map((field) =>
                  this.equal(
                    member(identifier('left'), camelCase(field.name)),
                    member(identifier('right'), camelCase(field.name)),
                    field.type,
                  ),
                ),
              ),
            ),
          ],
          item.visibility,
        ),
      )
    return declarations
  }

  private emitEnum(item: Extract<Item, { kind: 'enum' }>): ts.Statement[] {
    const name = this.names.get(item.name)!
    const nameType = f.createTypeReferenceNode(name)
    const union = f.createUnionTypeNode(
      item.variants.map((variant) =>
        f.createTypeLiteralNode([
          f.createPropertySignature(
            this.readonlyValues.has(item.name)
              ? [f.createModifier(ts.SyntaxKind.ReadonlyKeyword)]
              : undefined,
            'kind',
            undefined,
            f.createLiteralTypeNode(f.createStringLiteral(variant.name)),
          ),
          ...(variant.payload
            ? [
                f.createPropertySignature(
                  this.readonlyValues.has(item.name)
                    ? [f.createModifier(ts.SyntaxKind.ReadonlyKeyword)]
                    : undefined,
                  'value',
                  undefined,
                  this.type(variant.payload),
                ),
              ]
            : []),
        ]),
      ),
    )
    const declarations: ts.Statement[] = [
      f.createTypeAliasDeclaration(exported(item.visibility), name, undefined, union),
    ]
    const clauses = item.variants.map((variant) =>
      f.createCaseClause(f.createStringLiteral(variant.name), [
        f.createReturnStatement(
          object([
            ['kind', f.createStringLiteral(variant.name)],
            ...(variant.payload
              ? [
                  ['value', this.detach(member(identifier('value'), 'value'), variant.payload)] as [
                    string,
                    ts.Expression,
                  ],
                ]
              : []),
          ]),
        ),
      ]),
    )
    if (this.declaresHelper('copy', item.name))
      declarations.push(
        this.function(
          `copy${name}`,
          [parameter('value', nameType)],
          nameType,
          [
            f.createSwitchStatement(
              member(identifier('value'), 'kind'),
              f.createCaseBlock(clauses),
            ),
          ],
          item.visibility,
        ),
      )
    if (this.declaresHelper('equal', item.name)) {
      const body: ts.Statement[] = [
        f.createIfStatement(
          comparison(
            member(identifier('left'), 'kind'),
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
            member(identifier('right'), 'kind'),
          ),
          f.createReturnStatement(f.createFalse()),
        ),
      ]
      for (const variant of item.variants)
        if (variant.payload)
          body.push(
            f.createIfStatement(
              comparison(
                comparison(
                  member(identifier('left'), 'kind'),
                  ts.SyntaxKind.EqualsEqualsEqualsToken,
                  f.createStringLiteral(variant.name),
                ),
                ts.SyntaxKind.AmpersandAmpersandToken,
                comparison(
                  member(identifier('right'), 'kind'),
                  ts.SyntaxKind.EqualsEqualsEqualsToken,
                  f.createStringLiteral(variant.name),
                ),
              ),
              f.createReturnStatement(
                this.equal(
                  member(identifier('left'), 'value'),
                  member(identifier('right'), 'value'),
                  variant.payload,
                ),
              ),
            ),
          )
      body.push(f.createReturnStatement(f.createTrue()))
      declarations.push(
        this.function(
          `equal${name}`,
          [parameter('left', nameType), parameter('right', nameType)],
          f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
          body,
          item.visibility,
        ),
      )
    }
    return declarations
  }

  transpile(runtimePrelude: string): string {
    const { source, statements } = this.lower(runtimePrelude)
    return ts
      .createPrinter({ newLine: ts.NewLineKind.LineFeed })
      .printFile(f.updateSourceFile(source, statements))
  }

  // The translation as nodes, and the prelude's file they are printed in.
  lower(runtimePrelude: string): { source: ts.SourceFile; statements: ts.Statement[] } {
    const source = ts.createSourceFile(
      'runtime-prelude.ts',
      runtimePrelude,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    )
    const declarations: ts.Statement[] = this.module === undefined ? [...source.statements] : []
    // Each lowered function and its place among the declarations: one that grows a text, itself
    // or through what it calls, is known only once every function is lowered.
    const lowered: {
      readonly at: number
      readonly item: Extract<Item, { kind: 'function' }>
      readonly parameters: ts.ParameterDeclaration[]
      readonly body: ts.Statement[]
    }[] = []
    for (const item of this.document.items) {
      if (this.module !== undefined && item.module !== this.module) continue
      switch (item.kind) {
        case 'constant': {
          const value = this.expression(item.value, new LocalBindings())
          declarations.push(
            f.createVariableStatement(
              exported(item.visibility),
              f.createVariableDeclarationList(
                [
                  f.createVariableDeclaration(
                    this.names.get(item.name)!,
                    undefined,
                    this.path(item.type).startsWith('&[') ? this.type(item.type) : undefined,
                    this.path(item.type) === '&[u16]'
                      ? f.createNewExpression(identifier('Uint16Array'), undefined, [value])
                      : value,
                  ),
                ],
                ts.NodeFlags.Const,
              ),
            ),
          )
          break
        }
        case 'struct':
          declarations.push(...this.emitStruct(item))
          break
        case 'enum':
          declarations.push(...this.emitEnum(item))
          break
        case 'function': {
          const locals = new LocalBindings()
          // Characters read only by position are taken as they are handed over, a view or an array.
          const positional = (name: string): boolean =>
            this.positional.has(parameterPlace(item.name, name))
          const parameters = item.parameters.map((item) =>
            positional(item.name)
              ? parameter(
                  locals.bind(item.name, this.path(item.type), 'characters'),
                  f.createTypeReferenceNode('Characters'),
                )
              : parameter(locals.bind(item.name, this.path(item.type)), this.type(item.type)),
          )
          if (item.kernel) {
            // The language runtime implements each kernel natively and only reads its inputs.
            const name = this.names.get(item.name)!
            const native = `kernel${name[0]!.toUpperCase()}${name.slice(1)}`
            const inputs = item.parameters.map((parameter) =>
              identifier(locals.get(parameter.name)!.name),
            )
            declarations.push(
              this.function(
                name,
                parameters,
                this.type(item.returnType),
                [f.createReturnStatement(call(native, ...inputs))],
                item.visibility,
              ),
            )
            break
          }
          const body: ts.Statement[] = []
          for (const parameter of item.parameters) {
            if (item.visibility === 'crate') continue
            const name = locals.get(parameter.name)!.name
            if (positional(parameter.name)) {
              // A caller outside the translation may hand any array, or a vector it keeps.
              if (item.visibility === 'public')
                body.push(
                  f.createExpressionStatement(
                    comparison(
                      identifier(name),
                      ts.SyntaxKind.EqualsToken,
                      call('checkedCharacters', identifier(name)),
                    ),
                  ),
                )
              continue
            }
            if (
              item.visibility !== 'public' &&
              parameter.type.kind === 'reference' &&
              this.structs.has(this.path(parameter.type.inner))
            )
              continue
            const detached = this.detach(identifier(name), parameter.type)
            if (detached.kind !== ts.SyntaxKind.Identifier)
              body.push(
                f.createExpressionStatement(
                  comparison(identifier(name), ts.SyntaxKind.EqualsToken, detached),
                ),
              )
          }
          this.returningOpaque =
            item.visibility === 'public' && this.opaque.has(this.path(item.returnType))
          this.lowering = item.name
          this.calls.set(item.name, new Set())
          body.push(...this.statements(item.body, locals))
          this.lowering = undefined
          this.returningOpaque = false
          // A parameter the function never reads, as Rust's `_name` declares it, is named as unused.
          const read = parameters.map((declaration) =>
            ts.isIdentifier(declaration.name) && !readsLocal(body, declaration.name.text)
              ? f.updateParameterDeclaration(
                  declaration,
                  declaration.modifiers,
                  declaration.dotDotDotToken,
                  `_${declaration.name.text}`,
                  declaration.questionToken,
                  declaration.type,
                  declaration.initializer,
                )
              : declaration,
          )
          lowered.push({ at: declarations.length, item, parameters: read, body })
          declarations.push(
            this.function(
              this.names.get(item.name)!,
              read,
              this.type(item.returnType),
              body,
              item.visibility,
            ),
          )
          break
        }
      }
    }
    const grows = this.reachesGrowth()
    this.grown = grows
    for (const { at, item, parameters, body } of lowered) {
      const unknown = this.unknownOf(item.returnType)
      if (item.visibility === 'private' || unknown === undefined || !grows.has(item.name)) continue
      declarations[at] = this.function(
        this.names.get(item.name)!,
        parameters,
        this.type(item.returnType),
        [
          f.createTryStatement(
            f.createBlock(body, true),
            f.createCatchClause(
              'cause',
              f.createBlock(
                [f.createReturnStatement(call('beyondEngineLength', identifier('cause'), unknown))],
                true,
              ),
            ),
            undefined,
          ),
        ],
        item.visibility,
      )
    }
    return { source, statements: readDeclarations(declarations, source.statements) }
  }
}

// The declarations without the private functions, constants and types nothing exported reaches,
// such as the copy and comparison helpers of records no lowered code copies or compares. The
// language prelude's declarations are all public, exported or not.
function readDeclarations(
  declarations: readonly ts.Statement[],
  prelude: readonly ts.Statement[],
): ts.Statement[] {
  const exported = (statement: ts.Statement): boolean =>
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
  const names = (statement: ts.Statement): string[] =>
    exported(statement)
      ? []
      : (ts.isFunctionDeclaration(statement) ||
            ts.isInterfaceDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement)) &&
          statement.name
        ? [statement.name.text]
        : ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.map((declaration) =>
              ts.isIdentifier(declaration.name) ? declaration.name.text : '',
            )
          : []
  const declaring = new Map<string, ts.Statement[]>()
  for (const statement of declarations)
    for (const name of names(statement)) {
      if (!name) continue
      declaring.set(name, [...(declaring.get(name) ?? []), statement])
    }
  const removable = (statement: ts.Statement): boolean => {
    if (prelude.includes(statement)) return false
    const declared = names(statement)
    return declared.length > 0 && declared.every(Boolean)
  }
  const kept = new Set(declarations.filter((statement) => !removable(statement)))
  const pending = [...kept]
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node))
      for (const statement of declaring.get(node.text) ?? [])
        if (!kept.has(statement)) {
          kept.add(statement)
          pending.push(statement)
        }
    ts.forEachChild(node, visit)
  }
  while (pending.length) {
    const statement = pending.pop()!
    if (ts.isFunctionDeclaration(statement)) {
      statement.parameters.forEach(visit)
      if (statement.type) visit(statement.type)
      if (statement.body) visit(statement.body)
    } else ts.forEachChild(statement, visit)
  }
  return declarations.filter((statement) => kept.has(statement))
}

export function transpile(
  document: Document,
  options: TranspileOptions,
  runtimePrelude: string,
): string {
  return new Transpiler(document, options).transpile(runtimePrelude)
}

// One module's translation as nodes, which no printed text stands behind.
export function transpileModule(
  document: Document,
  options: TranspileOptions & { module: string },
  runtimePrelude: string,
): readonly ts.Statement[] {
  return new Transpiler(document, options).lower(runtimePrelude).statements
}

// The translation, and the functions in it that grow a text, themselves or through what they call.
export function transpileGrowth(
  document: Document,
  options: TranspileOptions,
  runtimePrelude: string,
): { typescript: string; growing: string[] } {
  const transpiler = new Transpiler(document, options)
  const typescript = transpiler.transpile(runtimePrelude)
  return { typescript, growing: [...transpiler.grown].sort() }
}

if (process.argv[1]?.endsWith('/transpile.ts')) {
  const [source, output] = process.argv.slice(2)
  if (!source || !output) throw new Error('usage: transpile.ts AST_JSON OUTPUT_TS')
  const prelude = readFileSync(new URL('./runtime-prelude.ts', import.meta.url), 'utf8')
  writeFileSync(
    output,
    transpile(JSON.parse(readFileSync(source, 'utf8')) as Document, {}, prelude),
  )
}
