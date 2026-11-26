// PostgreSQL's node string format, as nodeToString writes it, read into a plain tree and written
// back byte for byte. The reader knows no node layouts: every `{NAME :field value ...}` parses
// the same way, so a node kind it has never seen reads like any other.

export type PgNode = {
  readonly kind: 'node'
  readonly name: string
  // Bare words written between the node name and its first field (A_EXPR's ` ANY`, A_CONST's
  // ` NULL`).
  readonly flags: readonly string[]
  // Written order is kept: a field name is a C identifier, never an array index, so the keys
  // enumerate in insertion order.
  readonly fields: Readonly<Record<string, PgValue>>
}

// `nodes` is a List of nodes or values; `array` is a fixed-length C array written by the
// scalar or node array writers, which put a space after the opening parenthesis.
export type PgValueList = {
  readonly kind: 'list'
  readonly form: 'nodes' | 'array'
  readonly items: readonly PgValue[]
}

export type PgNumberList = {
  readonly kind: 'list'
  readonly form: 'int' | 'oid' | 'xid' | 'bitmapset'
  readonly items: readonly number[]
}

export type PgList = PgValueList | PgNumberList

export function isValueList(value: PgValue | undefined): value is PgValueList {
  return value?.kind === 'list' && (value.form === 'nodes' || value.form === 'array')
}

// A Const's constvalue: the datum's length, then its bytes as signed chars. A pass-by-value
// datum prints every byte of the Datum word, so `bytes` can be longer than `length`.
export type PgDatum = {
  readonly kind: 'datum'
  readonly length: number
  readonly bytes: readonly number[]
}

// A scalar exactly as written, protective backslashes included: whether it is a number, a
// name or a String node depends on the field, which the format does not record.
export type PgToken = { readonly kind: 'token'; readonly raw: string }

export type PgNull = { readonly kind: 'null' }

export type PgValue = PgNode | PgList | PgDatum | PgToken | PgNull

export class NodeStringError extends Error {}

type Token = { text: string; offset: number; spaced: boolean }

const delimiters = new Set(['(', ')', '{', '}'])
const whitespace = new Set([' ', '\n', '\t'])

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  let spaced = false
  while (index < source.length) {
    const char = source[index]!
    if (whitespace.has(char)) {
      spaced = true
      index++
      continue
    }
    const offset = index
    if (delimiters.has(char)) {
      index++
    } else {
      while (index < source.length) {
        const next = source[index]!
        if (whitespace.has(next) || delimiters.has(next)) break
        // The escaped character belongs to the token whatever it is.
        index += next === '\\' ? 2 : 1
      }
      if (index > source.length) {
        throw new NodeStringError(`dangling backslash at offset ${offset}`)
      }
    }
    tokens.push({ text: source.slice(offset, index), offset, spaced })
    spaced = false
  }
  return tokens
}

class Reader {
  private position = 0
  private readonly tokens: readonly Token[]
  constructor(tokens: readonly Token[]) {
    this.tokens = tokens
  }

  peek(): Token | undefined {
    return this.tokens[this.position]
  }

  // Any token; `wanted` only names what was being read when the input ends.
  take(wanted: string): Token {
    const token = this.tokens[this.position]
    if (token === undefined) throw new NodeStringError(`input ends where ${wanted} belongs`)
    this.position++
    return token
  }

  done(): boolean {
    return this.position === this.tokens.length
  }
}

const typedListForms = { i: 'int', o: 'oid', x: 'xid', b: 'bitmapset' } as const

function readInteger(token: Token): number {
  if (!/^-?[0-9]+$/.test(token.text)) {
    throw new NodeStringError(`expected an integer at offset ${token.offset}, found ${token.text}`)
  }
  return Number(token.text)
}

function readValue(reader: Reader): PgValue {
  const token = reader.take('a value')
  switch (token.text) {
    case '{':
      return readNode(reader)
    case '(':
      return readList(reader)
    case ')':
    case '}':
      throw new NodeStringError(`unexpected ${token.text} at offset ${token.offset}`)
    case '<>':
      return { kind: 'null' }
  }
  if (reader.peek()?.text === '[') {
    reader.take('[')
    const bytes: number[] = []
    for (;;) {
      const byte = reader.take(']')
      if (byte.text === ']') break
      bytes.push(readInteger(byte))
    }
    return { kind: 'datum', length: readInteger(token), bytes }
  }
  return { kind: 'token', raw: token.text }
}

function readList(reader: Reader): PgList {
  const first = reader.peek()
  if (first === undefined) throw new NodeStringError('unexpected end of input in a list')
  const form = Object.hasOwn(typedListForms, first.text)
    ? typedListForms[first.text as keyof typeof typedListForms]
    : undefined
  if (form !== undefined && !first.spaced) {
    reader.take('a list form')
    const items: number[] = []
    for (;;) {
      const item = reader.take(')')
      if (item.text === ')') return { kind: 'list', form, items }
      items.push(readInteger(item))
    }
  }
  const items: PgValue[] = []
  // An empty C array prints `()`; an empty List is NIL and prints `<>`.
  const array = first.spaced || first.text === ')'
  for (;;) {
    if (reader.peek()?.text === ')') {
      reader.take(')')
      return { kind: 'list', form: array ? 'array' : 'nodes', items }
    }
    items.push(readValue(reader))
  }
}

function readNode(reader: Reader): PgNode {
  const name = reader.take('a node name')
  if (delimiters.has(name.text) || name.text.startsWith(':')) {
    throw new NodeStringError(`expected a node name at offset ${name.offset}, found ${name.text}`)
  }
  const flags: string[] = []
  const fields: Record<string, PgValue> = {}
  for (;;) {
    const token = reader.take('}')
    if (token.text === '}') return { kind: 'node', name: name.text, flags, fields }
    if (!token.text.startsWith(':')) {
      if (Object.keys(fields).length > 0) {
        throw new NodeStringError(
          `expected a field or } at offset ${token.offset} in ${name.text}, found ${token.text}`,
        )
      }
      flags.push(token.text)
      continue
    }
    const fieldName = token.text.slice(1)
    if (fieldName === '' || Object.hasOwn(fields, fieldName)) {
      throw new NodeStringError(`bad or repeated field ${token.text} at offset ${token.offset}`)
    }
    // Every field writer prints exactly one value after the label, and a string field whose
    // value starts with a colon is not escaped, so the value is taken whatever it looks like.
    fields[fieldName] = readValue(reader)
  }
}

export function parseNodeString(source: string): PgValue {
  const reader = new Reader(tokenize(source))
  const value = readValue(reader)
  if (!reader.done()) {
    const extra = reader.peek()!
    throw new NodeStringError(`trailing input at offset ${extra.offset}: ${extra.text}`)
  }
  return value
}

export function writeNodeString(value: PgValue): string {
  switch (value.kind) {
    case 'null':
      return '<>'
    case 'token':
      return value.raw
    case 'datum':
      return `${value.length} [ ${value.bytes.map((byte) => `${byte} `).join('')}]`
    case 'node': {
      const flags = value.flags.map((flag) => ` ${flag}`).join('')
      const fields = Object.entries(value.fields)
        .map(([name, field]) => ` :${name} ${writeNodeString(field)}`)
        .join('')
      return `{${value.name}${flags}${fields}}`
    }
    case 'list':
      switch (value.form) {
        case 'nodes':
          return `(${value.items.map(writeNodeString).join(' ')})`
        case 'array':
          return `(${value.items.map((item) => ` ${writeNodeString(item)}`).join('')})`
        default: {
          const letter = { int: 'i', oid: 'o', xid: 'x', bitmapset: 'b' }[value.form]
          return `(${letter}${value.items.map((item) => ` ${item}`).join('')})`
        }
      }
  }
}

// A log message's node dump arrives wrapped at 78 bytes: a line ends at the last space that fits
// (the space is dropped), or at 78 bytes exactly when the next byte is a space (dropped too) or
// when no space fits at all (nothing dropped, a token is cut). Only the last two are told apart
// by nothing in the text, so each such junction is tried both ways and must leave exactly one
// reading that parses.
const wrapWidth = 78
const maxAmbiguousJunctions = 6

// The unwrapped text is returned with the tree, so a reader can check that writing the tree
// back reproduces it.
export function parseNodeDump(dump: string): { source: string; value: PgValue } {
  if (dump.includes('\uFFFD')) {
    throw new NodeStringError(
      'node dump holds a replacement character: a wrap cut a UTF-8 sequence',
    )
  }
  if (!dump.endsWith('\n')) throw new NodeStringError('node dump does not end with a newline')
  const lines = dump.slice(0, -1).split('\n')
  const joints: ('space' | 'none' | 'either')[] = []
  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index]!
    const bytes = Buffer.byteLength(line, 'utf8')
    if (bytes > wrapWidth) {
      throw new NodeStringError(`node dump line ${index + 1} is longer than ${wrapWidth} bytes`)
    }
    if (bytes < wrapWidth || line.slice(1).includes(' ')) {
      joints.push('space')
      continue
    }
    joints.push(cutChangesTokens(line, lines[index + 1]!) ? 'either' : 'space')
  }
  const ambiguous = joints.filter((joint) => joint === 'either').length
  if (ambiguous > maxAmbiguousJunctions) {
    throw new NodeStringError(`node dump has ${ambiguous} ambiguous wraps`)
  }
  const readings: { value: PgValue; source: string }[] = []
  let firstError: unknown
  for (let choice = 0; choice < 2 ** ambiguous; choice++) {
    let bit = 0
    let source = lines[0]!
    joints.forEach((joint, index) => {
      const cut = joint === 'either' && ((choice >> bit++) & 1) === 1
      source += (cut ? '' : ' ') + lines[index + 1]!
    })
    try {
      readings.push({ value: parseNodeString(source), source })
    } catch (error) {
      if (!(error instanceof NodeStringError)) throw error
      firstError ??= error
    }
  }
  if (readings.length === 1) return readings[0]!
  if (readings.length === 0) throw firstError
  throw new NodeStringError(`node dump has ${readings.length} readings that parse`)
}

// Whether joining two wrapped lines with or without the dropped space can tokenize differently:
// it cannot when an unescaped delimiter stands on either side of the junction.
function cutChangesTokens(line: string, next: string): boolean {
  if (backslashRun(line, line.length) % 2 === 1) return true
  const lastEscaped = backslashRun(line, line.length - 1) % 2 === 1
  if (delimiters.has(line[line.length - 1]!) && !lastEscaped) return false
  return !delimiters.has(next[0] ?? '')
}

function backslashRun(line: string, end: number): number {
  let count = 0
  for (let index = end - 1; index >= 0 && line[index] === '\\'; index--) count++
  return count
}

// --- Reading values -------------------------------------------------------------------------

export function isNode(value: PgValue | undefined, name?: string): value is PgNode {
  return value?.kind === 'node' && (name === undefined || value.name === name)
}

export function field(node: PgNode, name: string): PgValue {
  const value = node.fields[name]
  if (value === undefined) throw new NodeStringError(`${node.name} has no field ${name}`)
  return value
}

export function hasField(node: PgNode, name: string): boolean {
  return Object.hasOwn(node.fields, name)
}

// A plan node's inherited fields are written with the path of the embedded struct
// (`scan.plan.qual`, `sort.plan.targetlist`), so a field is found by its last segments.
export function planField(node: PgNode, name: string): PgValue | undefined {
  const matches = Object.keys(node.fields).filter((key) => key === name || key.endsWith(`.${name}`))
  if (matches.length > 1) {
    throw new NodeStringError(`${node.name} has several fields ending in ${name}: ${matches}`)
  }
  return matches.length === 1 ? node.fields[matches[0]!] : undefined
}

export function nodeOrNull(value: PgValue, context = 'value'): PgNode | null {
  if (value.kind === 'null') return null
  if (value.kind !== 'node') throw new NodeStringError(`${context} is not a node`)
  return value
}

export function nodeItems(value: PgValue | undefined, context = 'value'): PgNode[] {
  if (value === undefined || value.kind === 'null') return []
  if (!isValueList(value)) {
    throw new NodeStringError(`${context} is not a list of nodes`)
  }
  return value.items.map((item) => {
    if (item.kind !== 'node') throw new NodeStringError(`${context} holds a non-node item`)
    return item
  })
}

// The items of a List or array whatever they are: a VALUES list is a List of Lists.
export function valueItems(value: PgValue | undefined, context = 'value'): PgValue[] {
  if (value === undefined || value.kind === 'null') return []
  if (!isValueList(value)) {
    throw new NodeStringError(`${context} is not a list of values`)
  }
  return [...value.items]
}

export function numberItems(value: PgValue | undefined, context = 'value'): number[] {
  if (value === undefined || value.kind === 'null') return []
  if (value.kind !== 'list') throw new NodeStringError(`${context} is not a list`)
  if (!isValueList(value)) return [...value.items]
  return value.items.map((item) => {
    if (item.kind !== 'token') throw new NodeStringError(`${context} holds a non-scalar item`)
    return tokenInteger(item, context)
  })
}

export function tokenInteger(value: PgValue, context = 'value'): number {
  if (value.kind !== 'token' || !/^-?[0-9]+$/.test(value.raw)) {
    throw new NodeStringError(`${context} is not an integer`)
  }
  return Number(value.raw)
}

export function tokenBoolean(value: PgValue, context = 'value'): boolean {
  if (value.kind === 'token' && (value.raw === 'true' || value.raw === 'false')) {
    return value.raw === 'true'
  }
  throw new NodeStringError(`${context} is not a boolean`)
}

// A string field as the reader of a string field sees it: `<>` is NULL, `""` is empty, and
// every other backslash protects the character after it.
export function tokenString(value: PgValue, context = 'value'): string | null {
  if (value.kind === 'null') return null
  if (value.kind !== 'token') throw new NodeStringError(`${context} is not a string`)
  if (value.raw === '""') return ''
  return value.raw.replace(/\\(.)/gs, '$1')
}

// A String node: the token is quoted, and its content escaped as a string field's is.
export function tokenStringNode(value: PgValue, context = 'value'): string {
  if (value.kind !== 'token' || !/^".*"$/s.test(value.raw) || value.raw.length < 2) {
    throw new NodeStringError(`${context} is not a String node`)
  }
  return value.raw.slice(1, -1).replace(/\\(.)/gs, '$1')
}

export function intField(node: PgNode, name: string): number {
  return tokenInteger(field(node, name), `${node.name}.${name}`)
}

export function boolField(node: PgNode, name: string): boolean {
  return tokenBoolean(field(node, name), `${node.name}.${name}`)
}

export function stringField(node: PgNode, name: string): string | null {
  return tokenString(field(node, name), `${node.name}.${name}`)
}

export function nodeField(node: PgNode, name: string): PgNode | null {
  return nodeOrNull(field(node, name), `${node.name}.${name}`)
}

export function listField(node: PgNode, name: string): PgNode[] {
  return nodeItems(field(node, name), `${node.name}.${name}`)
}

// Every node below a value, depth first in written order, the value itself first.
export function* walkNodes(value: PgValue): Generator<PgNode> {
  if (value.kind === 'node') {
    yield value
    for (const child of Object.values(value.fields)) yield* walkNodes(child)
  } else if (isValueList(value)) {
    for (const item of value.items) yield* walkNodes(item)
  }
}
