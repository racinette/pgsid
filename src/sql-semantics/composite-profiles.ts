import { isBuiltinTypeName } from '../catalog/type-lookup.js'
import { parseIfSql } from '../sql-parser.js'
import type {
  CompositeTypeGraph,
  CompositeTypeDefinition,
  RangeTypeInfo,
} from '../catalog/types.js'
import {
  catalogScalarType,
  isCatalogVectorType,
  arrayType,
  domainElementType,
  arrayElementBaseType,
  enumType,
  type ScalarType,
  type ArrayElementType,
  type ArrayType,
} from './expressions.js'
import { capturedRangeType, rangeTypeProfile, multirangeTypeProfile } from './range-profiles.js'

export type CompositeType = `composite:${string}`
export interface CompositeProfile {
  identity: string
  graph: CompositeTypeGraph
  ranges: Record<string, string>
}

export function catalogCompositeArrayType(
  name: string,
  graph?: CompositeTypeGraph,
  rangeTypes: readonly RangeTypeInfo[] = [],
): ArrayType | null {
  if (!graph) return null
  if (!name.endsWith('[]') && isCatalogVectorType(catalogScalarType(name))) return null
  const index = graphIndex(graph)
  const found = typesFound(index, rangeTypes).arrays
  if (found.has(name)) return found.get(name)!
  const explicit = name.endsWith('[]'),
    parts = indexedNames(index, explicit ? name.replace(/(?:\[\])+$/u, '') : name)
  if (!parts) return remember(found, name, null)
  const matches = named(index, parts)
  if (matches.length !== 1) return remember(found, name, null)
  const element = explicit ? matches[0] : index.identities.get(matches[0]!.element!)?.[0]
  const visiting = new Set<string>()
  const build = (identity: string): ScalarType | null => {
    if (visiting.has(identity)) return null
    visiting.add(identity)
    const node = index.identities.get(identity)?.[0]
    if (!node) return null
    const builtin = catalogScalarType(identity)
    if (isCatalogVectorType(builtin)) return builtin
    if (node.kind === 'c') return catalogCompositeType(identity, graph, rangeTypes)
    if (node.kind === 'd' && node.base) {
      const base = build(node.base)
      return base
        ? domainElementType(
            node,
            arrayElementBaseType(base) as Exclude<ScalarType, `domain:${string}`>,
          )
        : null
    }
    if (node.element) {
      const child = build(node.element)
      return child && !child.startsWith('array:') ? arrayType(child as ArrayElementType) : null
    }
    return null
  }
  const type = element ? build(element.identity) : null
  return remember(
    found,
    name,
    type && !type.startsWith('array:') ? arrayType(type as ArrayElementType) : null,
  )
}

// A graph's definitions by identity, by name and by schema and name, in the graph's order, and the
// multiranges over each range, indexed once for the graph rather than scanned for each name.
interface GraphIndex {
  identities: ReadonlyMap<string, readonly CompositeTypeDefinition[]>
  named: ReadonlyMap<string, readonly CompositeTypeDefinition[]>
  qualified: ReadonlyMap<string, ReadonlyMap<string, readonly CompositeTypeDefinition[]>>
  multiranges: ReadonlyMap<string, readonly CompositeTypeDefinition[]>
  // The names each spelling parses to.
  names: Map<string, string[] | null>
  // The types each spelling was found to be, by the range types they were found with.
  found: WeakMap<
    readonly RangeTypeInfo[],
    { composites: Map<string, CompositeType | null>; arrays: Map<string, ArrayType | null> }
  >
}

const graphIndexes = new WeakMap<CompositeTypeGraph, GraphIndex>()

function graphIndex(graph: CompositeTypeGraph): GraphIndex {
  let index = graphIndexes.get(graph)
  if (index) return index
  const identities = new Map<string, CompositeTypeDefinition[]>()
  const named = new Map<string, CompositeTypeDefinition[]>()
  const qualified = new Map<string, Map<string, CompositeTypeDefinition[]>>()
  const multiranges = new Map<string, CompositeTypeDefinition[]>()
  const add = <K>(map: Map<K, CompositeTypeDefinition[]>, key: K, n: CompositeTypeDefinition) => {
    const list = map.get(key)
    if (list) list.push(n)
    else map.set(key, [n])
  }
  for (const n of graph.definitions) {
    add(identities, n.identity, n)
    add(named, n.name, n)
    let schema = qualified.get(n.schema)
    if (!schema) qualified.set(n.schema, (schema = new Map()))
    add(schema, n.name, n)
    if (n.kind === 'm' && n.member) add(multiranges, n.member, n)
  }
  index = { identities, named, qualified, multiranges, names: new Map(), found: new WeakMap() }
  graphIndexes.set(graph, index)
  return index
}

function typesFound(
  index: GraphIndex,
  rangeTypes: readonly RangeTypeInfo[],
): { composites: Map<string, CompositeType | null>; arrays: Map<string, ArrayType | null> } {
  let found = index.found.get(rangeTypes)
  if (!found) index.found.set(rangeTypes, (found = { composites: new Map(), arrays: new Map() }))
  return found
}

const remember = <T>(found: Map<string, T>, name: string, type: T): T => {
  found.set(name, type)
  return type
}

function indexedNames(index: GraphIndex, name: string): string[] | null {
  if (index.names.has(name)) return index.names.get(name)!
  const parts = names(name)
  index.names.set(name, parts)
  return parts
}

// The definitions a name of one or two parts names, in the graph's order. An unqualified name of a
// type pg_catalog has is that type, which the graph does not hold.
const named = (index: GraphIndex, parts: readonly string[]): readonly CompositeTypeDefinition[] =>
  (parts.length === 2
    ? index.qualified.get(parts[0]!)?.get(parts[1]!)
    : parts.length === 1 && !isBuiltinTypeName(parts[0]!)
      ? index.named.get(parts[0]!)
      : undefined) ?? []

function names(name: string): string[] | null {
  const statement: unknown = parseIfSql(`SELECT NULL::${name}`)
  if (statement === null) return null
  const parsed = statement as {
    stmts?: {
      stmt?: {
        SelectStmt?: {
          targetList?: {
            ResTarget?: {
              val?: {
                TypeCast?: {
                  typeName?: { names?: { String?: { sval?: string } }[]; arrayBounds?: unknown[] }
                }
              }
            }
          }[]
        }
      }
    }[]
  }
  const t = parsed.stmts?.[0]?.stmt?.SelectStmt?.targetList?.[0]?.ResTarget?.val?.TypeCast?.typeName
  return t?.arrayBounds?.length ? null : (t?.names?.map((n) => n.String?.sval ?? '') ?? null)
}

function closure(identity: string, graph: CompositeTypeGraph): CompositeTypeGraph | null {
  const index = graphIndex(graph),
    needed = new Set<string>()
  const visit = (id: string): boolean => {
    if (needed.has(id)) return true
    const n = index.identities.get(id)?.at(-1)
    if (!n) return false
    needed.add(id)
    for (const ref of [
      n.array,
      n.base,
      n.element,
      n.subtype,
      n.member,
      n.typedOf,
      ...(n.parents ?? []),
      ...(n.rowCasts ?? []).map((cast) => cast.target),
      ...n.fields.map((f) => f.type),
    ])
      if (ref && !visit(ref)) return false
    for (const multi of index.multiranges.get(id) ?? []) if (!visit(multi.identity)) return false
    return true
  }
  return visit(identity)
    ? {
        roots: [identity],
        definitions: [...needed]
          .flatMap((id) => index.identities.get(id)!)
          .sort((a, b) => (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0)),
      }
    : null
}

export function compositeProfile(type: string): CompositeProfile | null {
  if (!type.startsWith('composite:')) return null
  let p: CompositeProfile
  try {
    p = JSON.parse(type.slice(10)) as CompositeProfile
  } catch (error) {
    // A spelling that only begins as a profile's.
    if (error instanceof SyntaxError) return null
    throw error
  }
  if (
    !p ||
    typeof p.identity !== 'string' ||
    !p.graph ||
    !Array.isArray(p.graph.definitions) ||
    !p.ranges ||
    typeof p.ranges !== 'object'
  )
    return null
  const graph = closure(p.identity, p.graph)
  if (!graph || graph.definitions.find((n) => n.identity === p.identity)?.kind !== 'c') return null
  return { ...p, graph }
}

export function compositeRowCoercion(
  source: string,
  target: string,
  context: 'i' | 'a' | 'e',
):
  | { kind: 'row'; mapping: number[] }
  | { kind: 'cast'; cast: NonNullable<CompositeTypeDefinition['rowCasts']>[number] }
  | null {
  const from = compositeProfile(source),
    to = compositeProfile(target)
  if (!from || !to || from.identity === to.identity) return null
  const nodes = new Map(from.graph.definitions.map((n) => [n.identity, n]))
  const child = nodes.get(from.identity),
    parent = to.graph.definitions.find((n) => n.identity === to.identity)
  if (!child || !parent) return null
  const cast = child.rowCasts?.find((cast) => cast.target === to.identity)
  if (
    cast &&
    (context === 'e' || cast.context === 'i' || (context === 'a' && cast.context === 'a'))
  )
    return { kind: 'cast', cast }
  const mapping = compositeStructuralMapping(source, target)
  return mapping ? { kind: 'row', mapping } : null
}

export function compositeStructuralMapping(
  source: string,
  target: string,
  native = false,
): number[] | null {
  const from = compositeProfile(source),
    to = compositeProfile(target)
  if (!from || !to || from.identity === to.identity) return null
  const nodes = new Map(from.graph.definitions.map((n) => [n.identity, n])),
    seen = new Set<string>(),
    child = nodes.get(from.identity),
    parent = to.graph.definitions.find((n) => n.identity === to.identity)
  if (!child || !parent) return null
  const inherits = (identity: string): boolean => {
    if (identity === to.identity) return true
    if (seen.has(identity)) return false
    seen.add(identity)
    return nodes.get(identity)?.parents?.some(inherits) ?? false
  }
  if (!native && !inherits(from.identity) && child.typedOf !== to.identity) return null
  const mapping = parent.fields.map((f) =>
    child.fields.findIndex(
      (c) => c.name === f.name && c.type === f.type && c.typeMod === f.typeMod,
    ),
  )
  return mapping.every((i) => i >= 0) ? mapping : null
}

export function compositeAncestorMapping(
  source: string,
  target: string,
  context: 'i' | 'a' | 'e' = 'e',
): number[] | null {
  const coercion = compositeRowCoercion(source, target, context)
  return coercion?.kind === 'row' ? coercion.mapping : null
}

export function compositeContainerProfile(type: string): CompositeProfile | null {
  type = arrayElementBaseType(type)
  while (type.startsWith('array:')) type = arrayElementBaseType(type.slice(6))
  return compositeProfile(type)
}

const encoded = (identity: string, p: CompositeProfile): CompositeType | null => {
  const graph = closure(identity, p.graph)
  if (!graph) return null
  const ids = new Set(graph.definitions.map((n) => n.identity))
  return `composite:${JSON.stringify({
    identity,
    graph,
    ranges: Object.fromEntries(
      Object.entries(p.ranges)
        .filter(([key]) => ids.has(key))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  })}`
}

export function compositePhysicalType(
  p: CompositeProfile,
  identity: string,
): CompositeTypeDefinition | null {
  const seen = new Set<string>()
  let node = p.graph.definitions.find((n) => n.identity === identity)
  while (node?.kind === 'd') {
    if (seen.has(node.identity) || !node.base) return null
    seen.add(node.identity)
    node = p.graph.definitions.find((n) => n.identity === node!.base)
  }
  return node ?? null
}

export function compositeFieldType(
  p: CompositeProfile,
  identity: string,
  nominal = false,
): ScalarType | null {
  const n = p.graph.definitions.find((n) => n.identity === identity)
  if (!n) return null
  const builtin = catalogScalarType(identity)
  if (isCatalogVectorType(builtin)) return builtin
  if (n.kind === 'd') {
    const base = compositePhysicalType(p, n.identity)
    if (!base) return null
    const type = compositeFieldType(p, base.identity)
    return type && nominal
      ? domainElementType(n, type as Exclude<ScalarType, `domain:${string}`>)
      : type
  }
  if (n.element) {
    const element = compositeFieldType(p, n.element, true)
    return element && !element.startsWith('array:') ? arrayType(element as ArrayElementType) : null
  }
  if (n.kind === 'c') return encoded(n.identity, p)
  if (n.kind === 'e') return enumType({ schema: n.schema, name: n.name })
  if (n.kind === 'r' || n.kind === 'm')
    return (p.ranges[n.identity] as ScalarType | undefined) ?? catalogScalarType(n.identity)
  return catalogScalarType(n.identity)
}

export function catalogCompositeType(
  name: string,
  graph?: CompositeTypeGraph,
  rangeTypes: readonly RangeTypeInfo[] = [],
): CompositeType | null {
  if (!graph) return null
  const index = graphIndex(graph)
  const found = typesFound(index, rangeTypes).composites
  if (found.has(name)) return found.get(name)!
  const parts = indexedNames(index, name)
  if (!parts) return remember(found, name, null)
  const matches = named(index, parts)
  if (matches.length !== 1) return remember(found, name, null)
  const p: CompositeProfile = { identity: matches[0]!.identity, graph, ranges: {} }
  const node = compositePhysicalType(p, p.identity)
  if (node?.kind !== 'c') return remember(found, name, null)
  p.identity = node.identity
  const selected = closure(node.identity, graph)
  if (!selected) return remember(found, name, null)
  p.graph = selected
  const all = new Map<string, RangeTypeInfo>()
  const collect = (items: readonly RangeTypeInfo[]) => {
    for (const r of items) {
      all.set(r.identity, r)
      collect(r.subtypeRanges ?? [])
    }
  }
  collect(rangeTypes)
  const building = new Set<string>()
  const buildRange = (id: string): string | null => {
    if (p.ranges[id]) return p.ranges[id]!
    const builtin = catalogScalarType(id)
    if (builtin && (rangeTypeProfile(builtin) || multirangeTypeProfile(builtin)))
      return (p.ranges[id] = builtin)
    if (building.has(id)) return null
    building.add(id)
    const definition = p.graph.definitions.find((n) => n.identity === id)
    if (definition?.kind === 'm' && definition.member) {
      const member = buildRange(definition.member)
      if (member) return (p.ranges[id] = `multirange:${member.slice(6)}`)
    }
    const r = all.get(id)
    if (r) {
      const child = compositePhysicalType(p, r.subtype)
      if (child?.kind === 'r' || child?.kind === 'm') buildRange(child.identity)
      for (const candidate of p.graph.definitions)
        if (
          candidate.kind === 'r' &&
          candidate.identity !== id &&
          !building.has(candidate.identity)
        )
          buildRange(candidate.identity)
      const element = compositeFieldType(p, r.subtype)
      const type = element ? capturedRangeType(r, element) : null
      if (type) p.ranges[id] = type
    }
    building.delete(id)
    return p.ranges[id] ?? null
  }
  for (const n of p.graph.definitions) if (n.kind === 'r' || n.kind === 'm') buildRange(n.identity)
  return remember(found, name, encoded(p.identity, p))
}
