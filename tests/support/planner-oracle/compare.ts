import type { PGlite } from '@electric-sql/pglite'
import {
  boolField,
  field,
  intField,
  isNode,
  listField,
  nodeField,
  nodeItems,
  planField,
  stringField,
  tokenStringNode,
  type PgNode,
  type PgValue,
} from './node-string.js'
import {
  constantKnown,
  simplifiedNodes,
  type IrNode,
  type Simplified,
} from '../../../src/sql-semantics/expression-simplification.js'
import type { CollationFact } from '../../../src/sql-semantics/eval-expressions.js'

// A node's type modifier and collation OID; null where a side does not state it, which is
// counted and never compared. On the simplifier's side a collation it states but whose OID the
// catalog does not give is 'unresolved'.
export type ShapeFacts = {
  readonly typmod: number | null
  readonly collation: number | null | 'unresolved'
}

// Expression trees reduced to what both sides can state: node kinds, the operators and functions
// they call by catalog identity, result types where the bound tree has them, each node's type
// modifier and collation, constants with their nullness and, for booleans, integers and text,
// their values, and columns by name.
// SQLValueFunctionOp in its declaration order (primnodes.h), the forms with a precision included.
const sessionOperations: readonly string[] = [
  'current_date',
  'current_time',
  'current_time_n',
  'current_timestamp',
  'current_timestamp_n',
  'localtime',
  'localtime_n',
  'localtimestamp',
  'localtimestamp_n',
]

export type Shape = ShapeNode & { readonly facts?: ShapeFacts }

type ShapeNode =
  | {
      readonly k: 'const'
      readonly type: string | null
      readonly isNull: boolean | null
      readonly value: string | null
      // On the simplifier's side, the expression an engine computed the value from; on
      // PostgreSQL's, the Const itself.
      readonly computed?: IrNode
      readonly node?: PgNode
      // On PostgreSQL's side, the type the Const's bytes have: a domain's base type.
      readonly storage?: string
    }
  // A constant whose value is not computed: any constant of the type matches it.
  | { readonly k: 'pending'; readonly type: string | null }
  // A node the simplifier cannot tell: any subtree matches it.
  | { readonly k: 'hole'; readonly reason: string }
  | { readonly k: 'var'; readonly name: string }
  // A SQLValueFunction by its operation, as the SQLValueFunctionOp enum numbers it.
  | { readonly k: 'session'; readonly op: number }
  // A statement's parameter by its number; null for a value a subquery supplies.
  | { readonly k: 'param'; readonly number: number | null }
  | { readonly k: 'case-test' }
  | {
      readonly k: 'op' | 'func' | 'distinct' | 'nullif'
      readonly id: string
      readonly args: readonly Shape[]
    }
  | {
      readonly k: 'saop'
      readonly id: string
      readonly any: boolean
      readonly args: readonly Shape[]
    }
  | { readonly k: 'bool'; readonly op: string; readonly args: readonly Shape[] }
  | {
      readonly k: 'case'
      readonly arg: Shape | null
      readonly whens: readonly (readonly [Shape, Shape])[]
      readonly otherwise: Shape
    }
  | { readonly k: 'coalesce' | 'array' | 'row' | 'xml'; readonly args: readonly Shape[] }
  | { readonly k: 'minmax'; readonly op: string; readonly args: readonly Shape[] }
  | {
      readonly k: 'null-test'
      readonly isNull: boolean
      readonly row: boolean | null
      readonly arg: Shape
    }
  | { readonly k: 'boolean-test'; readonly test: number; readonly arg: Shape }
  | {
      readonly k: 'relabel' | 'coerce-io' | 'coerce-domain' | 'convert-row'
      readonly type: string | null
      readonly arg: Shape
      // A RelabelType the simplifier says PostgreSQL may not have built.
      readonly unsure?: true
    }
  | { readonly k: 'array-coerce'; readonly arg: Shape; readonly element: Shape }
  | { readonly k: 'row-compare'; readonly left: readonly Shape[]; readonly right: readonly Shape[] }
  | { readonly k: 'subscript'; readonly args: readonly Shape[] }
  | { readonly k: 'field'; readonly index: number; readonly arg: Shape }
  // A subquery: compared as a node only, never its body.
  | { readonly k: 'sublink' }
  | { readonly k: 'other'; readonly name: string }

// --- The simplifier's side ------------------------------------------------------------------

function literalValue(node: Simplified & { kind: 'constant' }): string | null {
  const value = node.value
  const written =
    value.kind === 'computed'
      ? value.value.expression
      : value.kind === 'literal'
        ? value.literal
        : null
  const expression = written?.kind === 'certain' ? written.expression : null
  if (value.kind === 'made') return value.truth === null ? null : String(value.truth)
  if (expression === null) return null
  if (expression.kind === 'boolean')
    return expression.value === null ? null : String(expression.value)
  if (expression.kind === 'integer')
    return expression.value === null ? null : BigInt(expression.value).toString()
  if (expression.kind === 'text') return expression.value
  return null
}

const booleanTests = { true: 0, false: 2, unknown: 4 } as const

// The OID of a collation the simplified tree states, from what `readCollations` read; undefined
// for one it did not read.
export type CollationOids = (fact: CollationFact) => number | undefined

export function simplifiedShape(node: Simplified, collations: CollationOids): Shape {
  const shape = shapeNode(node, collations)
  if (node.kind === 'unknown') return shape
  const collation = node.facts.collation
  return {
    ...shape,
    facts: {
      typmod: node.facts.typmod,
      collation: collation === null ? null : (collations(collation) ?? 'unresolved'),
    },
  }
}

function shapeNode(node: Simplified, collations: CollationOids): ShapeNode {
  const shape = (child: Simplified): Shape => simplifiedShape(child, collations)
  const all = (nodes: readonly Simplified[]): Shape[] => nodes.map(shape)
  switch (node.kind) {
    case 'constant': {
      if (node.value.kind === 'not-computed') return { k: 'pending', type: node.type }
      const known = constantKnown(node)
      return {
        k: 'const',
        type: node.type,
        isNull: known === null ? null : known.isNull,
        value: known?.isNull ? null : literalValue(node),
        ...(node.value.kind === 'computed' ? { computed: node.value.value.expression } : {}),
      }
    }
    case 'unknown':
      return { k: 'hole', reason: `${node.reason}: ${node.detail}` }
    case 'var': {
      const origin = node.origins.find((item) => item.kind === 'session-value')
      if (origin?.kind === 'session-value')
        return { k: 'session', op: sessionOperations.indexOf(origin.operation) }
      return { k: 'var', name: node.name }
    }
    case 'param': {
      const number = /^\$([1-9][0-9]*)$/u.exec(node.name)
      return { k: 'param', number: number === null ? null : Number(number[1]) }
    }
    case 'case-test':
      return { k: 'case-test' }
    case 'call':
      return {
        k: node.call.kind === 'operator' ? 'op' : 'func',
        id: node.call.signature,
        args: all(node.operands),
      }
    case 'distinct':
    case 'nullif':
      return { k: node.kind, id: node.comparison.signature, args: all(node.operands) }
    case 'scalar-array-op':
      return { k: 'saop', id: node.comparison.signature, any: node.any, args: all(node.operands) }
    case 'bool':
      return { k: 'bool', op: node.operation, args: all(node.operands) }
    case 'case':
      return {
        k: 'case',
        arg: node.arg === null ? null : shape(node.arg),
        whens: node.branches.map(
          (branch) => [shape(branch.condition), shape(branch.result)] as const,
        ),
        otherwise: shape(node.otherwise),
      }
    case 'coalesce':
    case 'array':
    case 'row':
    case 'xml':
      return { k: node.kind, args: all(node.operands) }
    case 'minmax':
      return { k: 'minmax', op: node.operation, args: all(node.operands) }
    case 'null-test':
      return {
        k: 'null-test',
        isNull: !node.negated,
        row: node.row,
        arg: shape(node.operand),
      }
    case 'boolean-test':
      return {
        k: 'boolean-test',
        test: booleanTests[node.test] + (node.negated ? 1 : 0),
        arg: shape(node.operand),
      }
    case 'relabel':
      return {
        k: node.kind,
        type: node.type,
        arg: shape(node.operand),
        ...(node.unsure ? { unsure: true as const } : {}),
      }
    case 'coerce-io':
    case 'coerce-domain':
    case 'convert-row':
      return { k: node.kind, type: node.type, arg: shape(node.operand) }
    case 'array-coerce':
      return {
        k: 'array-coerce',
        arg: shape(node.operand),
        element: shape(node.element),
      }
    case 'row-compare':
      return { k: 'row-compare', left: all(node.left), right: all(node.right) }
    case 'subscript':
      return {
        k: 'subscript',
        args: [...node.upper, ...node.lower, node.operand].map((child) =>
          child === null ? ({ k: 'other', name: 'none' } as const) : shape(child),
        ),
      }
    case 'field':
      return { k: 'field', index: node.index + 1, arg: shape(node.operand) }
    case 'sublink':
      return { k: 'sublink' }
  }
}

// Every collation a simplified tree states.
export function statedCollations(tree: Simplified): CollationFact[] {
  return [...simplifiedNodes(tree)].flatMap((node) =>
    node.facts.collation === null ? [] : [node.facts.collation],
  )
}

// The OIDs of the collations the trees state, read from the catalog: a name as the binder writes
// it, schema first where it has one, and a column's own collation in the given table.
export async function readCollations(
  pg: PGlite,
  facts: readonly CollationFact[],
  table: string | null,
): Promise<CollationOids> {
  const named = new Map<string, number>()
  const columns = new Map<string, number>()
  for (const fact of facts) {
    if (fact.form === 'named') {
      const key = JSON.stringify(fact.names)
      if (named.has(key)) continue
      const { rows } = await pg.query<{ oid: number | null }>(
        `SELECT to_regcollation($1)::oid::int AS oid`,
        [fact.names.map((name) => `"${name.replaceAll('"', '""')}"`).join('.')],
      )
      if (rows[0]?.oid != null) named.set(key, rows[0].oid)
    } else if (fact.form === 'column' && table !== null && !columns.has(fact.column)) {
      const { rows } = await pg.query<{ oid: number }>(
        `SELECT attcollation::int AS oid FROM pg_attribute
         WHERE attrelid = to_regclass($1) AND attname = $2`,
        [table, fact.column],
      )
      if (rows[0]) columns.set(fact.column, rows[0].oid)
    }
  }
  return (fact) => {
    switch (fact.form) {
      case 'none':
        return 0
      case 'oid':
        return fact.oid
      case 'named':
        return named.get(JSON.stringify(fact.names))
      case 'column':
        return columns.get(fact.column)
    }
  }
}

// --- PostgreSQL's side ----------------------------------------------------------------------

const outerVar = -2
const innerVar = -1

// The expression a plan node computes for one of its output columns, with every reference to a
// child's output replaced by the expression the child computes for it, so the expression reads as
// written over the scanned table's columns.
export function planTargetExpression(plan: PgNode, resno: number): PgNode | null {
  const targets = nodeItems(planField(plan, 'targetlist'), `${plan.name} targetlist`)
  const entry = targets.find((target) => intField(target, 'resno') === resno)
  if (entry === undefined) return null
  const expr = nodeField(entry, 'expr')
  return expr === null ? null : resolveChildren(expr, plan)
}

function resolveChildren(value: PgNode, plan: PgNode): PgNode {
  const rewrite = (item: PgValue): PgValue => {
    if (item.kind === 'node') {
      if (item.name === 'VAR') {
        const varno = intField(item, 'varno')
        if (varno === outerVar || varno === innerVar) {
          const child = planField(plan, varno === outerVar ? 'lefttree' : 'righttree')
          if (!isNode(child))
            throw new Error(`a ${varno === outerVar ? 'outer' : 'inner'} Var without that child`)
          const resolved = planTargetExpression(child, intField(item, 'varattno'))
          if (resolved === null) throw new Error('a Var naming no column of its child')
          return resolved
        }
      }
      if (item.name === 'SUBPLAN' || item.name === 'ALTERNATIVESUBPLAN') return item
      return {
        ...item,
        fields: Object.fromEntries(
          Object.entries(item.fields).map(([name, child]) => [name, rewrite(child)]),
        ),
      }
    }
    if (item.kind === 'list' && (item.form === 'nodes' || item.form === 'array'))
      return { ...item, items: item.items.map(rewrite) }
    return item
  }
  return rewrite(value) as PgNode
}

type Catalog = {
  readonly operators: ReadonlyMap<number, string>
  readonly functions: ReadonlyMap<number, string>
  readonly types: ReadonlyMap<number, string>
  // Each type's storage: a domain's base type, an array of domains' the array of that base.
  readonly storage: ReadonlyMap<number, string>
}

const typeIdentity = (column: string): string =>
  `(SELECT quote_ident(tn.nspname) || '.' || quote_ident(ty.typname) FROM pg_type ty JOIN pg_namespace tn ON tn.oid = ty.typnamespace WHERE ty.oid = ${column})`

function collectOids(
  value: PgValue,
  into: { operators: Set<number>; functions: Set<number>; types: Set<number> },
): void {
  if (value.kind === 'node') {
    const take = (set: Set<number>, name: string): void => {
      if (Object.hasOwn(value.fields, name)) set.add(intField(value, name))
    }
    if (['OPEXPR', 'DISTINCTEXPR', 'NULLIFEXPR', 'SCALARARRAYOPEXPR'].includes(value.name))
      take(into.operators, 'opno')
    if (value.name === 'FUNCEXPR') take(into.functions, 'funcid')
    if (value.name === 'CONST') take(into.types, 'consttype')
    if (['RELABELTYPE', 'COERCEVIAIO', 'COERCETODOMAIN'].includes(value.name))
      take(into.types, 'resulttype')
    for (const child of Object.values(value.fields)) collectOids(child, into)
  } else if (value.kind === 'list' && (value.form === 'nodes' || value.form === 'array')) {
    for (const item of value.items) collectOids(item, into)
  }
}

// Operator, function and type identities in the form the builtin inventory names them, read from
// the catalog of the database the trees came from. An array type is named by its element, as the
// bound tree names it.
export async function readCatalog(pg: PGlite, values: readonly PgValue[]): Promise<Catalog> {
  const oids = {
    operators: new Set<number>(),
    functions: new Set<number>(),
    types: new Set<number>(),
  }
  for (const value of values) collectOids(value, oids)
  const operators = new Map<number, string>()
  const functions = new Map<number, string>()
  const types = new Map<number, string>()
  const storage = new Map<number, string>()
  if (oids.operators.size > 0) {
    const rows = await pg.query<{
      oid: number
      schema: string
      name: string
      left: string | null
      right: string | null
    }>(
      `SELECT o.oid::int AS oid, n.nspname AS schema, o.oprname AS name, ${typeIdentity('o.oprleft')} AS left, ${typeIdentity('o.oprright')} AS right
       FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace WHERE o.oid = ANY($1::oid[])`,
      [[...oids.operators]],
    )
    for (const row of rows.rows)
      operators.set(
        row.oid,
        `operator:${JSON.stringify([row.schema, row.name])}(${row.left ?? ''},${row.right ?? ''})`,
      )
  }
  if (oids.functions.size > 0) {
    const rows = await pg.query<{
      oid: number
      schema: string
      name: string
      args: string[] | null
    }>(
      `SELECT p.oid::int AS oid, n.nspname AS schema, p.proname AS name,
         (SELECT array_agg(${typeIdentity('u.t')} ORDER BY u.o) FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS args
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.oid = ANY($1::oid[])`,
      [[...oids.functions]],
    )
    for (const row of rows.rows)
      functions.set(
        row.oid,
        `function:${JSON.stringify([row.schema, row.name])}(${(row.args ?? []).join(',')})`,
      )
  }
  if (oids.types.size > 0) {
    const base = (column: string) =>
      `(WITH RECURSIVE chain(oid, base) AS (SELECT ${column}, ${column}
          UNION ALL SELECT chain.oid, b.typbasetype FROM chain JOIN pg_type b ON b.oid = chain.base
          WHERE b.typtype = 'd')
        SELECT ${typeIdentity('chain.base')} FROM chain JOIN pg_type c ON c.oid = chain.base
        WHERE c.typtype <> 'd')`
    const rows = await pg.query<{
      oid: number
      identity: string
      element: string | null
      base: string
      element_base: string | null
    }>(
      `SELECT t.oid::int AS oid, ${typeIdentity('t.oid')} AS identity,
         CASE WHEN t.typcategory = 'A' AND t.typelem <> 0 THEN ${typeIdentity('t.typelem')} END AS element,
         ${base('t.oid')} AS base,
         CASE WHEN t.typcategory = 'A' AND t.typelem <> 0 THEN ${base('t.typelem')} END AS element_base
       FROM pg_type t WHERE t.oid = ANY($1::oid[])`,
      [[...oids.types]],
    )
    for (const row of rows.rows) {
      types.set(row.oid, row.element === null ? row.identity : `array:${row.element}`)
      storage.set(row.oid, row.element_base === null ? row.base : `array:${row.element_base}`)
    }
  }
  return { operators, functions, types, storage }
}

function lookup(map: ReadonlyMap<number, string>, oid: number, what: string): string {
  const found = map.get(oid)
  if (found === undefined) throw new Error(`no ${what} identity was read for ${oid}`)
  return found
}

function signedLittleEndian(bytes: readonly number[], length: number): string {
  let value = 0n
  for (let index = length - 1; index >= 0; index--)
    value = (value << 8n) | BigInt(bytes[index]! & 0xff)
  const bits = BigInt(length * 8)
  if (value >= 1n << (bits - 1n)) value -= 1n << bits
  return value.toString()
}

function varlenaText(bytes: readonly number[]): string {
  const unsigned = bytes.map((byte) => byte & 0xff)
  const first = unsigned[0]!
  const data =
    (first & 1) === 1
      ? unsigned.slice(1, (first >> 1) & 0x7f)
      : unsigned.slice(
          4,
          (unsigned[0]! | (unsigned[1]! << 8) | (unsigned[2]! << 16) | (unsigned[3]! << 24)) >>> 2,
        )
  return Buffer.from(data).toString('utf8')
}

// A Const's value as text, for the types whose bytes are read here.
export function constValue(node: PgNode, type: string): string | null {
  if (boolField(node, 'constisnull')) return null
  const datum = field(node, 'constvalue')
  if (datum.kind !== 'datum') return null
  if (type === 'pg_catalog.bool') return String((datum.bytes[0]! & 0xff) !== 0)
  // An integer prints its bytes whether it is passed by value or not.
  if (['pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8'].includes(type))
    return signedLittleEndian(datum.bytes, intField(node, 'constlen'))
  // A refcursor is stored as text is.
  if (
    [
      'pg_catalog.text',
      'pg_catalog."varchar"',
      'pg_catalog.bpchar',
      'pg_catalog.refcursor',
    ].includes(type)
  )
    return varlenaText(datum.bytes)
  return null
}

// --- A Const against the evaluator's runtime form --------------------------------------------

function unsignedBytes(node: PgNode): number[] {
  const datum = field(node, 'constvalue')
  if (datum.kind !== 'datum') throw new Error('a Const without a datum')
  return datum.bytes.slice(0, datum.length).map((byte) => byte & 0xff)
}

function readUnsigned(bytes: readonly number[], offset: number, length: number): bigint {
  let value = 0n
  for (let index = length - 1; index >= 0; index--)
    value = (value << 8n) | BigInt(bytes[offset + index]!)
  return value
}

function readSigned(bytes: readonly number[], offset: number, length: number): bigint {
  const value = readUnsigned(bytes, offset, length)
  const bits = BigInt(length * 8)
  return value >= 1n << (bits - 1n) ? value - (1n << bits) : value
}

const align = (offset: number, to: number): number => Math.ceil(offset / to) * to

// The bytes after a varlena's header, short or four-byte.
function varlenaData(bytes: readonly number[], offset = 0): number[] {
  const first = bytes[offset]!
  if ((first & 1) === 1) return bytes.slice(offset + 1, offset + (first >> 1))
  const length = Number(readUnsigned(bytes, offset, 4)) >>> 2
  return bytes.slice(offset + 4, offset + length)
}

const integerWidths: Readonly<Record<string, number>> = {
  'pg_catalog.int2': 2,
  'pg_catalog.int4': 4,
  'pg_catalog.int8': 8,
}

const runtimeIntegerKinds: Readonly<Record<string, number>> = { Int2: 2, Int4: 4, Int8: 8 }

const rangeIntegerWidths: Readonly<Record<string, number>> = {
  'pg_catalog.int4range': 4,
  'pg_catalog.int8range': 8,
}

type IntegerRange = {
  empty: boolean
  lower: string | null
  upper: string | null
  lowerInclusive: boolean
  upperInclusive: boolean
}

// A range's bounds after its type OID, then its flags byte: empty, lower
// and upper inclusive, lower and upper infinite.
function integerRange(bytes: readonly number[], width: number): IntegerRange {
  const data = varlenaData(bytes)
  const flags = data.at(-1)!
  const empty = (flags & 0x01) !== 0
  const lowerInfinite = (flags & 0x08) !== 0
  const upperInfinite = (flags & 0x10) !== 0
  let offset = 4
  const read = (): string => {
    offset = 4 + align(offset - 4, width)
    const value = readSigned(data, offset, width).toString()
    offset += width
    return value
  }
  const lower = empty || lowerInfinite ? null : read()
  const upper = empty || upperInfinite ? null : read()
  return {
    empty,
    lower,
    upper,
    lowerInclusive: (flags & 0x02) !== 0,
    upperInclusive: (flags & 0x04) !== 0,
  }
}

function runtimeRange(value: {
  empty: boolean
  lowerInclusive: boolean
  upperInclusive: boolean
  bounds: { kind: string; value?: unknown }[]
}): IntegerRange {
  const bound = (index: number): string | null => {
    const item = value.bounds[index]
    return item === undefined || runtimeIntegerKinds[item.kind] === undefined
      ? null
      : String(item.value)
  }
  return {
    empty: value.empty,
    lower: value.empty ? null : bound(0),
    upper: value.empty ? null : bound(1),
    lowerInclusive: value.lowerInclusive,
    upperInclusive: value.upperInclusive,
  }
}

// The array's dimensions and its elements' integer values, NULL as null.
function integerArray(
  bytes: readonly number[],
  width: number,
): { dimensions: { lower: number; length: number }[]; elements: (string | null)[] } {
  if ((bytes[0]! & 1) === 1) throw new Error('an array Const with a short header')
  const dimensionCount = Number(readSigned(bytes, 4, 4))
  const dataOffset = Number(readSigned(bytes, 8, 4))
  const dimensions = Array.from({ length: dimensionCount }, (_, index) => ({
    length: Number(readSigned(bytes, 16 + 4 * index, 4)),
    lower: Number(readSigned(bytes, 16 + 4 * (dimensionCount + index), 4)),
  }))
  const count = dimensions.reduce((product, dimension) => product * dimension.length, 1)
  const bitmap = 16 + 8 * dimensionCount
  let offset = dataOffset === 0 ? align(bitmap, 8) : dataOffset
  const elements: (string | null)[] = []
  for (let index = 0; index < count; index++) {
    if (dataOffset !== 0 && ((bytes[bitmap + (index >> 3)]! >> (index & 7)) & 1) === 0) {
      elements.push(null)
      continue
    }
    offset = align(offset, width)
    elements.push(readSigned(bytes, offset, width).toString())
    offset += width
  }
  return { dimensions, elements }
}

// A text array's dimensions and elements, NULL as null. An element starts at a four-byte boundary
// unless its first byte is a one-byte header's, as att_align_pointer reads it.
function textArray(bytes: readonly number[]): {
  dimensions: { lower: number; length: number }[]
  elements: (string | null)[]
} {
  if ((bytes[0]! & 1) === 1) throw new Error('an array Const with a short header')
  const dimensionCount = Number(readSigned(bytes, 4, 4))
  const dataOffset = Number(readSigned(bytes, 8, 4))
  const dimensions = Array.from({ length: dimensionCount }, (_, index) => ({
    length: Number(readSigned(bytes, 16 + 4 * index, 4)),
    lower: Number(readSigned(bytes, 16 + 4 * (dimensionCount + index), 4)),
  }))
  const count = dimensions.reduce((product, dimension) => product * dimension.length, 1)
  const bitmap = 16 + 8 * dimensionCount
  let offset = dataOffset === 0 ? align(bitmap, 8) : dataOffset
  const elements: (string | null)[] = []
  for (let index = 0; index < count; index++) {
    if (dataOffset !== 0 && ((bytes[bitmap + (index >> 3)]! >> (index & 7)) & 1) === 0) {
      elements.push(null)
      continue
    }
    if (bytes[offset] === 0) offset = align(offset, 4)
    const data = varlenaData(bytes, offset)
    elements.push(Buffer.from(data).toString('utf8'))
    offset += (bytes[offset]! & 1) === 1 ? data.length + 1 : data.length + 4
  }
  return { dimensions, elements }
}

// A row's fields read with the layouts of the runtime's field kinds: integers, booleans, text, and
// the C string an unknown-typed field holds.
function rowFields(bytes: readonly number[], kinds: readonly string[]): (string | null)[] | null {
  const infomask = Number(readUnsigned(bytes, 20, 2))
  const start = bytes[22]!
  const hasNull = (infomask & 1) === 1
  let offset = start
  const fields: (string | null)[] = []
  for (const [index, kind] of kinds.entries()) {
    if (hasNull && ((bytes[23 + (index >> 3)]! >> (index & 7)) & 1) === 0) {
      fields.push(null)
      continue
    }
    const width = runtimeIntegerKinds[kind]
    if (width !== undefined) {
      offset = start + align(offset - start, width)
      fields.push(readSigned(bytes, offset, width).toString())
      offset += width
    } else if (kind === 'Bool') {
      fields.push(String(bytes[offset] !== 0))
      offset += 1
    } else if (kind === 'Unknown-typed') {
      const end = bytes.indexOf(0, offset)
      fields.push(Buffer.from(bytes.slice(offset, end)).toString('utf8'))
      offset = end + 1
    } else if (kind === 'Text') {
      if (bytes[offset] === 0) offset = start + align(offset - start, 4)
      const data = varlenaData(bytes, offset)
      fields.push(Buffer.from(data).toString('utf8'))
      offset += (bytes[offset]! & 1) === 1 ? data.length + 1 : data.length + 4
    } else return null
  }
  return fields
}

function runtimeScalar(value: unknown): string | null {
  const item = value as { kind?: string; value?: unknown }
  if (item.kind === 'Null') return null
  return String(item.value)
}

// Whether a Const holds the value the evaluator's runtime gives in its own form, for the types
// whose bytes are read here; null for any other type.
export function constMatchesRuntime(node: PgNode, type: string, value: unknown): boolean | null {
  const bytes = unsignedBytes(node)
  if (type === 'pg_catalog.float8')
    return typeof value === 'bigint' && readUnsigned(bytes, 0, 8) === value
  if (type === 'pg_catalog.cstring') {
    const end = bytes.indexOf(0)
    return Buffer.from(bytes.slice(0, end < 0 ? bytes.length : end)).toString('utf8') === value
  }
  if (type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit') {
    const data = varlenaData(bytes)
    const length = Number(readSigned(data, 0, 4))
    const ours = value as { bytes: Uint8Array; length: number }
    const stored = data.slice(4, 4 + Math.ceil(length / 8))
    return (
      ours.length === length &&
      ours.bytes.length === stored.length &&
      stored.every((byte, index) => byte === ours.bytes[index])
    )
  }
  if (type === 'array:pg_catalog.text') {
    const ours = value as {
      dimensions: { lower: number; length: number }[]
      elements: unknown[]
    }
    return (
      JSON.stringify(textArray(bytes)) ===
      JSON.stringify({
        dimensions: ours.dimensions.map(({ length, lower }) => ({ length, lower })),
        elements: ours.elements.map(runtimeScalar),
      })
    )
  }
  const width = type.startsWith('array:') ? integerWidths[type.slice('array:'.length)] : undefined
  if (width !== undefined) {
    const ours = value as {
      dimensions: { lower: number; length: number }[]
      elements: unknown[]
    }
    const theirs = integerArray(bytes, width)
    return (
      JSON.stringify(theirs) ===
      JSON.stringify({
        dimensions: ours.dimensions.map(({ length, lower }) => ({ length, lower })),
        elements: ours.elements.map(runtimeScalar),
      })
    )
  }
  const rangeWidth = rangeIntegerWidths[type]
  if (rangeWidth !== undefined) {
    const ours = value as {
      empty: boolean
      lowerInclusive: boolean
      upperInclusive: boolean
      bounds: { kind: string; value?: unknown }[]
    }
    return JSON.stringify(integerRange(bytes, rangeWidth)) === JSON.stringify(runtimeRange(ours))
  }
  if (type === 'pg_catalog.record') {
    const row = value as { typeName: string; fields: { kind: string; value?: unknown }[] }
    const ours = row.fields
    const prefix = 'anonymous-record-layout:'
    const layout = row.typeName.startsWith(prefix)
      ? (JSON.parse(row.typeName.slice(prefix.length)) as { unknown?: boolean }[])
      : []
    const theirs = rowFields(
      bytes,
      ours.map((item, index) => (layout[index]?.unknown ? 'Unknown-typed' : item.kind)),
    )
    return theirs === null
      ? null
      : JSON.stringify(theirs) === JSON.stringify(ours.map(runtimeScalar))
  }
  return null
}

// PostgreSQL's expression as a shape; `columnName` names a scan-level Var.
export function pgShape(
  node: PgNode,
  catalog: Catalog,
  columnName: (node: PgNode) => string,
): Shape {
  return { ...pgShapeNode(node, catalog, columnName), facts: pgFacts(node) }
}

const int4Oid = 23
const boolOid = 16
// CoercionForm's COERCE_EXPLICIT_CAST and COERCE_IMPLICIT_CAST.
const castForms = new Set([1, 2])
// XmlExprOp's IS_XMLSERIALIZE, and DEFAULT_COLLATION_OID.
const xmlSerialize = 6
const defaultCollationOid = 100

// exprType of the node kinds whose type a derived modifier reads; null for any other.
function pgType(node: PgNode): number | null {
  const field = (name: string): number => intField(node, name)
  switch (node.name) {
    case 'VAR':
      return field('vartype')
    case 'SQLVALUEFUNCTION':
      return field('type')
    case 'CONST':
      return field('consttype')
    case 'PARAM':
      return field('paramtype')
    case 'FUNCEXPR':
      return field('funcresulttype')
    case 'OPEXPR':
    case 'DISTINCTEXPR':
    case 'NULLIFEXPR':
      return field('opresulttype')
    case 'SCALARARRAYOPEXPR':
    case 'BOOLEXPR':
    case 'NULLTEST':
    case 'BOOLEANTEST':
    case 'ROWCOMPAREEXPR':
      return boolOid
    case 'RELABELTYPE':
    case 'COERCEVIAIO':
    case 'ARRAYCOERCEEXPR':
    case 'COERCETODOMAIN':
    case 'FIELDSELECT':
      return field('resulttype')
    case 'CASEEXPR':
      return field('casetype')
    case 'CASETESTEXPR':
      return field('typeId')
    case 'ARRAYEXPR':
      return field('array_typeid')
    case 'COALESCEEXPR':
      return field('coalescetype')
    case 'MINMAXEXPR':
      return field('minmaxtype')
    case 'SUBSCRIPTINGREF':
      return field('refrestype')
    default:
      return null
  }
}

// exprTypmod of a CASE, COALESCE, GREATEST or LEAST and an array constructor.
function sharedPgTypmod(type: number, alternatives: readonly PgNode[]): number | null {
  if (alternatives.length === 0) return -1
  let typmod: number | null = null
  for (const [index, alternative] of alternatives.entries()) {
    const own = pgType(alternative)
    if (own === null) return null
    if (own !== type) return -1
    const modifier = pgFacts(alternative).typmod
    if (modifier === null) return null
    if (index === 0) {
      if (modifier < 0) return -1
      typmod = modifier
    } else if (modifier !== typmod) return -1
  }
  return typmod
}

// exprTypmod and exprCollation of a plan's expression node, null where not ported here.
function pgFacts(node: PgNode): {
  readonly typmod: number | null
  readonly collation: number | null
} {
  const field = (name: string): number => intField(node, name)
  switch (node.name) {
    case 'VAR':
      return { typmod: field('vartypmod'), collation: field('varcollid') }
    // Every SQLValueFunction returns a type without collations.
    case 'SQLVALUEFUNCTION':
      return { typmod: field('typmod'), collation: 0 }
    case 'CONST':
      return { typmod: field('consttypmod'), collation: field('constcollid') }
    case 'PARAM':
      return { typmod: field('paramtypmod'), collation: field('paramcollid') }
    case 'FUNCEXPR': {
      const args = listField(node, 'args')
      const second = args[1]
      const length =
        castForms.has(field('funcformat')) &&
        args.length >= 2 &&
        args.length <= 3 &&
        second?.name === 'CONST' &&
        intField(second, 'consttype') === int4Oid &&
        !boolField(second, 'constisnull')
      return {
        typmod: length ? Number(constValue(second!, 'pg_catalog.int4')) : -1,
        collation: field('funccollid'),
      }
    }
    case 'OPEXPR':
    case 'DISTINCTEXPR':
      return { typmod: -1, collation: field('opcollid') }
    case 'NULLIFEXPR': {
      const first = listField(node, 'args')[0]
      return {
        typmod: first === undefined ? -1 : pgFacts(first).typmod,
        collation: field('opcollid'),
      }
    }
    case 'SCALARARRAYOPEXPR':
    case 'BOOLEXPR':
    case 'NULLTEST':
    case 'BOOLEANTEST':
    case 'ROWEXPR':
    case 'ROWCOMPAREEXPR':
      return { typmod: -1, collation: 0 }
    case 'RELABELTYPE':
    case 'ARRAYCOERCEEXPR':
    case 'COERCETODOMAIN':
    case 'FIELDSELECT':
      return { typmod: field('resulttypmod'), collation: field('resultcollid') }
    case 'COERCEVIAIO':
      return { typmod: -1, collation: field('resultcollid') }
    case 'CASEEXPR': {
      const results = [
        nodeField(node, 'defresult'),
        ...listField(node, 'args').map((when) => nodeField(when, 'result')),
      ]
      return {
        typmod: results.some((result) => result === null)
          ? -1
          : sharedPgTypmod(field('casetype'), results as PgNode[]),
        collation: field('casecollid'),
      }
    }
    case 'CASETESTEXPR':
      return { typmod: field('typeMod'), collation: field('collation') }
    case 'ARRAYEXPR':
      return {
        typmod: sharedPgTypmod(
          boolField(node, 'multidims') ? field('array_typeid') : field('element_typeid'),
          listField(node, 'elements'),
        ),
        collation: field('array_collid'),
      }
    case 'COALESCEEXPR':
      return {
        typmod: sharedPgTypmod(field('coalescetype'), listField(node, 'args')),
        collation: field('coalescecollid'),
      }
    case 'MINMAXEXPR':
      return {
        typmod: sharedPgTypmod(field('minmaxtype'), listField(node, 'args')),
        collation: field('minmaxcollid'),
      }
    case 'SUBSCRIPTINGREF':
      return { typmod: field('reftypmod'), collation: field('refcollid') }
    // XMLSERIALIZE has the default collation, every other XML node none.
    case 'XMLEXPR':
      return { typmod: -1, collation: field('op') === xmlSerialize ? defaultCollationOid : 0 }
    default:
      return { typmod: null, collation: null }
  }
}

function pgShapeNode(
  node: PgNode,
  catalog: Catalog,
  columnName: (node: PgNode) => string,
): ShapeNode {
  const shape = (child: PgNode): Shape => pgShape(child, catalog, columnName)
  const list = (name: string): Shape[] => listField(node, name).map(shape)
  const child = (name: string): Shape => {
    const found = nodeField(node, name)
    return found === null ? { k: 'other', name: 'none' } : shape(found)
  }
  const type = (name: string): string => lookup(catalog.types, intField(node, name), 'type')
  switch (node.name) {
    case 'CONST': {
      const constType = type('consttype')
      const storage = lookup(catalog.storage, intField(node, 'consttype'), 'type')
      const isNull = boolField(node, 'constisnull')
      return {
        k: 'const',
        type: constType,
        isNull,
        value: isNull ? null : constValue(node, storage),
        node,
        storage,
      }
    }
    case 'VAR':
      return { k: 'var', name: columnName(node) }
    case 'SQLVALUEFUNCTION':
      return { k: 'session', op: intField(node, 'op') }
    case 'PARAM':
      // PARAM_EXTERN, a statement's parameter.
      return {
        k: 'param',
        number: intField(node, 'paramkind') === 0 ? intField(node, 'paramid') : null,
      }
    case 'CASETESTEXPR':
      return { k: 'case-test' }
    case 'OPEXPR':
      return {
        k: 'op',
        id: lookup(catalog.operators, intField(node, 'opno'), 'operator'),
        args: list('args'),
      }
    case 'DISTINCTEXPR':
      return {
        k: 'distinct',
        id: lookup(catalog.operators, intField(node, 'opno'), 'operator'),
        args: list('args'),
      }
    case 'NULLIFEXPR':
      return {
        k: 'nullif',
        id: lookup(catalog.operators, intField(node, 'opno'), 'operator'),
        args: list('args'),
      }
    case 'SCALARARRAYOPEXPR':
      return {
        k: 'saop',
        id: lookup(catalog.operators, intField(node, 'opno'), 'operator'),
        any: boolField(node, 'useOr'),
        args: list('args'),
      }
    case 'FUNCEXPR':
      return {
        k: 'func',
        id: lookup(catalog.functions, intField(node, 'funcid'), 'function'),
        args: list('args'),
      }
    case 'BOOLEXPR':
      return { k: 'bool', op: stringField(node, 'boolop') ?? '', args: list('args') }
    case 'CASEEXPR':
      return {
        k: 'case',
        arg: nodeField(node, 'arg') === null ? null : child('arg'),
        whens: listField(node, 'args').map((when) => {
          const condition = nodeField(when, 'expr')
          const result = nodeField(when, 'result')
          if (condition === null || result === null) throw new Error('CASEWHEN without its parts')
          return [shape(condition), shape(result)] as const
        }),
        otherwise: child('defresult'),
      }
    case 'COALESCEEXPR':
      return { k: 'coalesce', args: list('args') }
    case 'MINMAXEXPR':
      return {
        k: 'minmax',
        op: intField(node, 'op') === 0 ? 'greatest' : 'least',
        args: list('args'),
      }
    case 'NULLTEST':
      return {
        k: 'null-test',
        isNull: intField(node, 'nulltesttype') === 0,
        row: boolField(node, 'argisrow'),
        arg: child('arg'),
      }
    case 'BOOLEANTEST':
      return { k: 'boolean-test', test: intField(node, 'booltesttype'), arg: child('arg') }
    case 'ARRAYEXPR':
      return { k: 'array', args: list('elements') }
    case 'ROWEXPR':
      return { k: 'row', args: list('args') }
    case 'XMLEXPR':
      return { k: 'xml', args: list('args') }
    case 'RELABELTYPE':
      return { k: 'relabel', type: type('resulttype'), arg: child('arg') }
    case 'COERCEVIAIO':
      return { k: 'coerce-io', type: type('resulttype'), arg: child('arg') }
    case 'COERCETODOMAIN':
      return { k: 'coerce-domain', type: type('resulttype'), arg: child('arg') }
    case 'CONVERTROWTYPEEXPR':
      return { k: 'convert-row', type: type('resulttype'), arg: child('arg') }
    case 'ARRAYCOERCEEXPR':
      return { k: 'array-coerce', arg: child('arg'), element: child('elemexpr') }
    case 'ROWCOMPAREEXPR':
      return { k: 'row-compare', left: list('largs'), right: list('rargs') }
    case 'SUBSCRIPTINGREF': {
      const indexes = (name: string): Shape[] =>
        nodeItemsOrNone(field(node, name)).map((item) =>
          item === null ? { k: 'other', name: 'none' } : shape(item),
        )
      return {
        k: 'subscript',
        args: [...indexes('refupperindexpr'), ...indexes('reflowerindexpr'), child('refexpr')],
      }
    }
    case 'FIELDSELECT':
      return { k: 'field', index: intField(node, 'fieldnum'), arg: child('arg') }
    case 'SUBPLAN':
    case 'ALTERNATIVESUBPLAN':
      return { k: 'sublink' }
    default:
      return { k: 'other', name: node.name }
  }
}

function nodeItemsOrNone(value: PgValue): (PgNode | null)[] {
  if (value.kind === 'null') return []
  if (value.kind !== 'list' || (value.form !== 'nodes' && value.form !== 'array'))
    throw new Error('not a list of nodes')
  return value.items.map((item) => (item.kind === 'null' ? null : (item as PgNode)))
}

// A scan-level Var named by the plan's range table.
export function planColumnName(rangeTable: readonly PgNode[]): (node: PgNode) => string {
  return (node) => {
    const entry = rangeTable[intField(node, 'varno') - 1]
    const eref = entry === undefined ? null : nodeField(entry, 'eref')
    const attno = intField(node, 'varattno')
    const columns = eref === null ? undefined : field(eref, 'colnames')
    if (
      columns?.kind === 'list' &&
      columns.form === 'nodes' &&
      attno > 0 &&
      columns.items[attno - 1]
    )
      return tokenStringNode(columns.items[attno - 1]!)
    return `#${attno}`
  }
}

// --- Comparing ------------------------------------------------------------------------------

// A computed constant and the Const PostgreSQL holds in its place, both not NULL.
export type ComputedPair = {
  readonly path: string
  readonly type: string
  readonly computed: IrNode
  readonly node: PgNode
}

export type Comparison = {
  readonly mismatches: readonly string[]
  readonly holes: readonly string[]
  readonly pending: number
  readonly sublinks: number
  readonly computed: readonly ComputedPair[]
  // Nodes compared whose modifier, or collation, one side does not state.
  readonly unstatedTypmods: number
  readonly unstatedCollations: number
}

// Whether the two types can be compared: the bound tree names composite, record, enum and domain
// types its own way.
function comparableType(type: string | null): type is string {
  return type !== null && (type.startsWith('pg_catalog.') || type.startsWith('array:pg_catalog.'))
}

export function compareShapes(simplified: Shape, actual: Shape): Comparison {
  const mismatches: string[] = []
  const holes: string[] = []
  const computed: ComputedPair[] = []
  let pending = 0
  let sublinks = 0
  let unstatedTypmods = 0
  let unstatedCollations = 0
  const types = (path: string, ours: string | null, theirs: string | null): void => {
    if (comparableType(ours) && ours !== theirs)
      mismatches.push(`${path}: type ${ours} vs ${theirs}`)
  }
  const facts = (path: string, ours: Shape, theirs: Shape): void => {
    if (ours.facts === undefined || theirs.facts === undefined) return
    const [mine, other] = [ours.facts, theirs.facts]
    if (mine.typmod === null || other.typmod === null) unstatedTypmods++
    else if (mine.typmod !== other.typmod)
      mismatches.push(`${path}: typmod ${mine.typmod} vs ${other.typmod}`)
    if (mine.collation === null || other.collation === null) unstatedCollations++
    else if (mine.collation !== other.collation)
      mismatches.push(`${path}: collation ${mine.collation} vs ${other.collation}`)
  }
  const many = (path: string, ours: readonly Shape[], theirs: readonly Shape[]): void => {
    if (ours.length !== theirs.length) {
      mismatches.push(`${path}: ${ours.length} arguments vs ${theirs.length}`)
      return
    }
    ours.forEach((item, index) => walk(`${path}.${index}`, item, theirs[index]!))
  }
  const walk = (path: string, ours: Shape, theirs: Shape): void => {
    if (ours.k === 'relabel' && ours.unsure && theirs.k !== 'relabel') {
      facts(path, ours, theirs)
      walk(path, ours.arg, theirs)
      return
    }
    if (ours.k === 'hole') {
      holes.push(ours.reason)
      return
    }
    if (ours.k === 'pending') {
      if (theirs.k !== 'const') mismatches.push(`${path}: a folded constant vs ${describe(theirs)}`)
      else {
        pending++
        types(path, ours.type, theirs.type)
        facts(path, ours, theirs)
      }
      return
    }
    // An uncorrelated subquery runs once before the plan, which reads its result as a parameter.
    if (ours.k === 'sublink' && (theirs.k === 'sublink' || theirs.k === 'param')) {
      sublinks++
      return
    }
    if (ours.k !== theirs.k) {
      mismatches.push(`${path}: ${describe(ours)} vs ${describe(theirs)}`)
      return
    }
    facts(path, ours, theirs)
    switch (ours.k) {
      case 'const': {
        const other = theirs as typeof ours
        types(path, ours.type, other.type)
        if (ours.isNull !== null && ours.isNull !== other.isNull)
          mismatches.push(`${path}: NULL ${ours.isNull} vs ${other.isNull}`)
        if (ours.value !== null && other.value !== null && ours.value !== other.value)
          mismatches.push(`${path}: value ${ours.value} vs ${other.value}`)
        if (ours.computed && other.node && other.type !== null && !ours.isNull && !other.isNull)
          computed.push({
            path,
            type: other.storage ?? other.type,
            computed: ours.computed,
            node: other.node,
          })
        return
      }
      case 'var':
        if (ours.name !== (theirs as typeof ours).name)
          mismatches.push(`${path}: column ${ours.name} vs ${(theirs as typeof ours).name}`)
        return
      case 'session':
        if (ours.op !== (theirs as typeof ours).op)
          mismatches.push(`${path}: value function ${ours.op} vs ${(theirs as typeof ours).op}`)
        return
      case 'param':
        if (ours.number !== (theirs as typeof ours).number)
          mismatches.push(`${path}: parameter ${ours.number} vs ${(theirs as typeof ours).number}`)
        return
      case 'case-test':
      case 'sublink':
        return
      case 'op':
      case 'func':
      case 'distinct':
      case 'nullif': {
        const other = theirs as typeof ours
        if (ours.id !== other.id) mismatches.push(`${path}: ${ours.id} vs ${other.id}`)
        many(path, ours.args, other.args)
        return
      }
      case 'saop': {
        const other = theirs as typeof ours
        if (ours.id !== other.id || ours.any !== other.any)
          mismatches.push(
            `${path}: ${ours.id} ${ours.any ? 'ANY' : 'ALL'} vs ${other.id} ${other.any ? 'ANY' : 'ALL'}`,
          )
        many(path, ours.args, other.args)
        return
      }
      case 'bool': {
        const other = theirs as typeof ours
        if (ours.op !== other.op) mismatches.push(`${path}: ${ours.op} vs ${other.op}`)
        many(path, ours.args, other.args)
        return
      }
      case 'case': {
        const other = theirs as typeof ours
        if ((ours.arg === null) !== (other.arg === null))
          mismatches.push(`${path}: CASE test value presence differs`)
        else if (ours.arg !== null) walk(`${path}.arg`, ours.arg, other.arg!)
        if (ours.whens.length !== other.whens.length) {
          mismatches.push(`${path}: ${ours.whens.length} WHENs vs ${other.whens.length}`)
          return
        }
        ours.whens.forEach(([condition, result], index) => {
          walk(`${path}.when${index}`, condition, other.whens[index]![0])
          walk(`${path}.then${index}`, result, other.whens[index]![1])
        })
        walk(`${path}.else`, ours.otherwise, other.otherwise)
        return
      }
      case 'coalesce':
      case 'array':
      case 'row':
      case 'xml':
      case 'subscript':
        many(path, ours.args, (theirs as typeof ours).args)
        return
      case 'minmax': {
        const other = theirs as typeof ours
        if (ours.op !== other.op) mismatches.push(`${path}: ${ours.op} vs ${other.op}`)
        many(path, ours.args, other.args)
        return
      }
      case 'null-test': {
        const other = theirs as typeof ours
        if (ours.isNull !== other.isNull)
          mismatches.push(`${path}: IS NULL ${ours.isNull} vs ${other.isNull}`)
        if (ours.row !== null && ours.row !== other.row)
          mismatches.push(`${path}: row test ${ours.row} vs ${other.row}`)
        walk(`${path}.arg`, ours.arg, other.arg)
        return
      }
      case 'boolean-test': {
        const other = theirs as typeof ours
        if (ours.test !== other.test) mismatches.push(`${path}: test ${ours.test} vs ${other.test}`)
        walk(`${path}.arg`, ours.arg, other.arg)
        return
      }
      case 'relabel':
      case 'coerce-io':
      case 'coerce-domain':
      case 'convert-row': {
        const other = theirs as typeof ours
        types(path, ours.type, other.type)
        walk(`${path}.arg`, ours.arg, other.arg)
        return
      }
      case 'array-coerce': {
        const other = theirs as typeof ours
        walk(`${path}.arg`, ours.arg, other.arg)
        walk(`${path}.element`, ours.element, other.element)
        return
      }
      case 'row-compare': {
        const other = theirs as typeof ours
        many(`${path}.left`, ours.left, other.left)
        many(`${path}.right`, ours.right, other.right)
        return
      }
      case 'field': {
        const other = theirs as typeof ours
        if (ours.index !== other.index)
          mismatches.push(`${path}: field ${ours.index} vs ${other.index}`)
        walk(`${path}.arg`, ours.arg, other.arg)
        return
      }
      case 'other':
        mismatches.push(`${path}: ${ours.name} vs ${describe(theirs)}`)
        return
    }
  }
  walk('$', simplified, actual)
  return { mismatches, holes, pending, sublinks, computed, unstatedTypmods, unstatedCollations }
}

function describe(shape: Shape): string {
  switch (shape.k) {
    case 'other':
      return shape.name
    case 'op':
    case 'func':
      return `${shape.k} ${shape.id}`
    case 'const':
      return `const ${shape.isNull ? 'NULL' : (shape.value ?? '?')}`
    default:
      return shape.k
  }
}
