import { typeNamed } from '../catalog/type-lookup.js'
import {
  rangeArraySubtype,
  rangeContainerSubtype,
  rangeNestedProfile,
  capturedRangeType,
  multirangeTypeProfile,
} from './range-profiles.js'
import { catalogCompositeType, catalogCompositeArrayType } from './composite-profiles.js'
import { rangeCallTypeKey } from './range-callables.js'
import { parseIfSql } from '../sql-parser.js'
import type { CompositeTypeGraph, DomainInfo, EnumInfo, RangeTypeInfo } from '../catalog/types.js'
import {
  enumType,
  catalogScalarType,
  arrayType,
  isCatalogVectorType,
  type CatalogVectorType,
  domainElementType,
  type ArrayType,
  type ArrayElementType,
  isOidType,
  isSnapshotType,
  isRangeType,
  isMultirangeType,
  type MultirangeType,
  type RangeType,
  type ScalarType,
  type SnapshotType,
} from './expressions.js'

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null
const strings = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null
  const names = value.map((entry) => fields(fields(entry)?.['String'])?.['sval'])
  return names.every((name): name is string => typeof name === 'string') ? names : null
}

export function catalogEnumDefinition(
  name: string,
  enums: readonly EnumInfo[],
  oid?: number,
  domains: readonly DomainInfo[] = [],
): EnumInfo | null {
  const seen = new Set<number>()
  while (oid !== undefined && !seen.has(oid)) {
    seen.add(oid)
    const definition = enums.find((item) => item.oid === oid)
    if (definition) return definition
    const domain = domains.find((item) => item.oid === oid)
    if (!domain) break
    oid = domain.baseTypeOid
  }
  if (oid !== undefined) return null
  const parsed = parseIfSql(`SELECT NULL::${name}`)
  if (parsed === null) return null
  const select = fields(fields(parsed.stmts?.[0]?.stmt)?.['SelectStmt'])
  const targets = select?.['targetList']
  const target = Array.isArray(targets) ? fields(fields(targets[0])?.['ResTarget']) : null
  const cast = fields(fields(target?.['val'])?.['TypeCast'])
  const type = fields(cast?.['typeName'])
  if (Array.isArray(type?.['arrayBounds']) && type['arrayBounds'].length) return null
  const names = strings(type?.['names'])
  const matches = enums.filter((item) => typeNamed(names, item))
  return matches.length === 1 ? matches[0]! : null
}

export const compositeDomainBaseType = (
  definition: DomainInfo | undefined,
  domains: readonly DomainInfo[],
  graph: CompositeTypeGraph | undefined,
  ranges: readonly RangeTypeInfo[],
): ReturnType<typeof catalogCompositeType> => {
  const seen = new Set<number>()
  let layer = definition
  while (layer && !seen.has(layer.oid)) {
    seen.add(layer.oid)
    const next = domains.find((d) => d.oid === layer!.baseTypeOid)
    if (!next) return catalogCompositeType(layer.baseTypeName, graph, ranges)
    layer = next
  }
  return null
}

export function catalogArrayType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
  enums: readonly EnumInfo[] = [],
  rangeTypes: readonly RangeTypeInfo[] = [],
  elementDomains: ReadonlySet<number> = new Set(),
  compositeGraph?: CompositeTypeGraph,
): ArrayType | null {
  const seen = new Set<number>()
  while (oid !== undefined && !seen.has(oid)) {
    seen.add(oid)
    const domain = domains.find((item) => item.oid === oid)
    if (!domain) break
    name = domain.baseTypeName
    oid = domain.baseTypeOid
  }
  const builtin = catalogScalarType(name)
  if (builtin?.startsWith('array:')) return builtin as ArrayType
  const composite = catalogCompositeArrayType(name, compositeGraph, rangeTypes)
  if (composite) return composite
  // The spelling's key is read once, where a range of the catalog's is there to compare it with.
  const key = rangeTypes.length ? rangeCallTypeKey(name) : ''
  for (const profile of rangeTypes) {
    const node = profile.subtypeDefinitions?.find((node) => rangeCallTypeKey(node.identity) === key)
    if (node?.element) {
      const captured = rangeArraySubtype({
        subtype: node.identity,
        subtypeDefinitions: profile.subtypeDefinitions,
        subtypeRanges: profile.subtypeRanges,
      })
      if (captured) return captured
    }
  }
  const relative =
    !name.endsWith('[]') &&
    catalogRangeDefinitions(rangeTypes).find(
      (p) => rangeCallTypeKey(p.array) === key || rangeCallTypeKey(p.multirangeArray) === key,
    )
  if (relative) {
    const scalar = catalogBaseScalarType(
      rangeCallTypeKey(relative.array) === key ? relative.identity : relative.multirange,
      undefined,
      domains,
      rangeTypes,
    )
    return scalar ? arrayType(scalar as ArrayElementType) : null
  }
  if (!name.endsWith('[]')) return null
  const scalar = catalogBaseScalarType(
    name.replace(/(?:\[\])+$/u, ''),
    undefined,
    domains,
    rangeTypes,
  )
  if (isRangeType(scalar) || isMultirangeType(scalar)) return arrayType(scalar)
  const definition = catalogEnumDefinition(name.replace(/(?:\[\])+$/u, ''), enums)
  if (definition) return arrayType(enumType(definition))
  const parsed = parseIfSql(`SELECT NULL::${name}`)
  if (parsed === null) return null
  const select = fields(fields(parsed.stmts?.[0]?.stmt)?.['SelectStmt'])
  const targets = select?.['targetList']
  const target = Array.isArray(targets) ? fields(fields(targets[0])?.['ResTarget']) : null
  const cast = fields(fields(target?.['val'])?.['TypeCast'])
  const typeName = fields(cast?.['typeName'])
  const names = strings(typeName?.['names'])
  const matches = domains.filter((item) => typeNamed(names, item))
  if (matches.length !== 1) return null
  const domain = matches[0]!
  if (elementDomains.has(domain.oid)) return null
  const base =
    catalogArrayType(
      domain.baseTypeName,
      domain.baseTypeOid,
      domains,
      enums,
      rangeTypes,
      new Set([...elementDomains, domain.oid]),
      compositeGraph,
    ) ?? catalogBaseScalarType(domain.baseTypeName, domain.baseTypeOid, domains, rangeTypes)
  const enumBase = catalogEnumDefinition(domain.baseTypeName, enums, domain.baseTypeOid, domains)
  const carrier = enumBase
    ? enumType(enumBase)
    : (base ?? compositeDomainBaseType(domain, domains, compositeGraph, rangeTypes))
  return carrier && !carrier.startsWith('domain:')
    ? arrayType(domainElementType(domain, carrier as Exclude<ScalarType, `domain:${string}`>))
    : null
}

export function catalogDateType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogTemporalType(name, oid, domains) === 'pg_catalog.date'
}

export function catalogRangeDefinitions(roots: readonly RangeTypeInfo[]): RangeTypeInfo[] {
  const result = new Map(roots.map((profile) => [profile.identity, profile]))
  const visit = (profile: RangeTypeInfo) => {
    for (const child of profile.subtypeRanges ?? []) {
      if (!result.has(child.identity)) result.set(child.identity, child)
      visit(child)
    }
  }
  roots.forEach(visit)
  return [...result.values()]
}

function capturedCatalogRange(
  name: string,
  domains: readonly DomainInfo[],
  rangeTypes: readonly RangeTypeInfo[],
  multi: boolean,
): RangeType | MultirangeType | null {
  if (!rangeTypes.length) return null
  const names = catalogTypeNames(name)
  if (!names) return null
  const matches = catalogRangeDefinitions(rangeTypes).filter((profile) => {
    const schema = multi ? profile.multirangeSchema : profile.schema
    const typeName = multi ? profile.multirangeName : profile.name
    return typeNamed(names, { schema, name: typeName })
  })
  if (matches.length !== 1) return null
  const profile = matches[0]!
  const subtypeNames = catalogTypeNames(profile.subtype)
  const subtypeDomain = domains.find(
    (domain) =>
      subtypeNames?.length === 2 &&
      domain.schema === subtypeNames[0] &&
      domain.name === subtypeNames[1],
  )
  const element = profile.subtypeEnum
    ? enumType(profile.subtypeEnum)
    : (rangeContainerSubtype(profile) ??
      catalogBaseScalarType(profile.subtype, subtypeDomain?.oid, domains))
  const inherited = !element
    ? rangeTypes.map((root) => rangeNestedProfile(root, profile.identity)).find((p) => p !== null)
    : null
  const type = element ? capturedRangeType(profile, element) : (inherited?.rangeType ?? null)
  return type && multi ? multirangeTypeProfile(`multirange:${type.slice(6)}`)!.multirangeType : type
}

export function catalogTypeNames(name: string): string[] | null {
  const parsed = parseIfSql(`SELECT NULL::${name}`)
  if (parsed === null) return null
  if (parsed.stmts?.length !== 1) return null
  const select = fields(fields(parsed.stmts[0]?.stmt)?.['SelectStmt'])
  const targets = select?.['targetList']
  const target = Array.isArray(targets) ? fields(fields(targets[0])?.['ResTarget']) : null
  const cast = fields(fields(target?.['val'])?.['TypeCast'])
  const type = fields(cast?.['typeName'])
  if (Array.isArray(type?.['arrayBounds']) && type['arrayBounds'].length) return null
  if (Array.isArray(type?.['typmods']) && type['typmods'].length) return null
  return strings(type?.['names'])
}

export function catalogBaseScalarType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
  rangeTypes: readonly RangeTypeInfo[] = [],
): ScalarType | null {
  const seen = new Set<number>()
  while (oid !== undefined && !seen.has(oid)) {
    seen.add(oid)
    const domain = domains.find((domain) => domain.oid === oid)
    if (!domain) break
    name = domain.baseTypeName
    oid = domain.baseTypeOid
  }
  return (
    catalogScalarType(name) ??
    capturedCatalogRange(name, domains, rangeTypes, false) ??
    capturedCatalogRange(name, domains, rangeTypes, true)
  )
}

export function catalogVectorType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): CatalogVectorType | null {
  const type = catalogBaseScalarType(name, oid, domains)
  return isCatalogVectorType(type) ? type : null
}

export function catalogPointType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.point'
}

export function catalogLineType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.line'
}
export function catalogLsegType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.lseg'
}
export function catalogTsvectorType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.tsvector'
}

export function catalogTsqueryType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.tsquery'
}

export function catalogAclitemType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.aclitem'
}

export function catalogMoneyType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.money'
}

export function catalogXidType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.xid'
}

export function catalogUuidType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.uuid'
}

export function catalogNetworkType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  const type = catalogBaseScalarType(name, oid, domains)
  return type === 'pg_catalog.inet' || type === 'pg_catalog.cidr'
}

export function catalogMacaddrType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.macaddr'
}

export function catalogMacaddr8Type(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.macaddr8'
}

export function catalogBitType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  const type = catalogBaseScalarType(name, oid, domains)
  return type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit'
}

export function catalogCidType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.cid'
}

export function catalogPgLsnType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.pg_lsn'
}

export function catalogInternalCharType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog."char"'
}

export function catalogTidType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.tid'
}

export function catalogXid8Type(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.xid8'
}

export function catalogOidType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return isOidType(catalogBaseScalarType(name, oid, domains))
}

export function catalogSnapshotType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): SnapshotType | null {
  const type = catalogBaseScalarType(name, oid, domains)
  return isSnapshotType(type) ? type : null
}

export function catalogMultirangeType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
  rangeTypes: readonly RangeTypeInfo[] = [],
): MultirangeType | null {
  const type = catalogBaseScalarType(name, oid, domains, rangeTypes)
  return isMultirangeType(type) ? type : null
}

export function catalogRangeType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
  rangeTypes: readonly RangeTypeInfo[] = [],
): RangeType | null {
  const type = catalogBaseScalarType(name, oid, domains, rangeTypes)
  return isRangeType(type) ? type : null
}

export function catalogJsonType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog."json"'
}

export function catalogJsonbType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.jsonb'
}

export function catalogJsonpathType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.jsonpath'
}

export function catalogXmlType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.xml'
}

export function catalogPolygonType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.polygon'
}

export function catalogPathType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.path'
}

export function catalogCircleType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.circle'
}

export function catalogBoxType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog.box'
}

export function catalogNumericType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): boolean {
  return catalogBaseScalarType(name, oid, domains) === 'pg_catalog."numeric"'
}

export function catalogFloatType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
): 'pg_catalog.float4' | 'pg_catalog.float8' | null {
  const type = catalogBaseScalarType(name, oid, domains)
  return type === 'pg_catalog.float4' || type === 'pg_catalog.float8' ? type : null
}

export function catalogTemporalType(
  name: string,
  oid: number | undefined,
  domains: readonly DomainInfo[],
):
  | 'pg_catalog.date'
  | 'pg_catalog."timestamp"'
  | 'pg_catalog.timestamptz'
  | 'pg_catalog."time"'
  | 'pg_catalog.timetz'
  | 'pg_catalog."interval"'
  | null {
  const type = catalogBaseScalarType(name, oid, domains)
  return type === 'pg_catalog."time"' ||
    type === 'pg_catalog.timetz' ||
    type === 'pg_catalog."interval"' ||
    type === 'pg_catalog.date' ||
    type === 'pg_catalog."timestamp"' ||
    type === 'pg_catalog.timestamptz'
    ? type
    : null
}
