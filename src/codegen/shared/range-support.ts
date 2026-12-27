import { splitQualifiedName } from '../../catalog/qualified-name.js'
import { quotedIdentifier } from '../../catalog/type-lookup.js'
import type { CatalogSnapshot, RangeTypeInfo } from '../../catalog/types.js'
import { catalogRangeType } from '../../sql-semantics/catalog-types.js'
import {
  rangeProfileSupport,
  rangeTypeProfile,
  type RangeProfile,
} from '../../sql-semantics/range-profiles.js'
import {
  columnCollation,
  compositeFieldCollation,
  type ColumnCollation,
} from './column-collations.js'
import { externalType } from './external-types.js'
import { rangeSubtype } from './range-subtype.js'

// Which range types the generated code can order and bring to the form the server stores, by the catalog
// alone, and what each is told of its bounds.

/** What the generated code knows of a range type, which a multirange type has of its ranges. */
export interface RangeSupport {
  readonly kind: 'range' | 'multirange'
  /** The range type and its multirange type, each as a name of the catalog. */
  readonly range: { readonly schema: string; readonly name: string }
  readonly multirange: { readonly schema: string; readonly name: string }
  readonly subtype: string
  /** The collation the bounds are ordered under, where they are text or arrays of text. */
  readonly collation: ColumnCollation | null
  /** Why only the server orders the type's bounds, or null where they are ordered here too. */
  readonly unchecked: string | null
}

// Types the server orders whose values here have no order.
const unorderedTypes = new Set([
  'jsonb',
  'tsquery',
  'regclass',
  'regcollation',
  'regconfig',
  'regdictionary',
  'regnamespace',
  'regoper',
  'regoperator',
  'regproc',
  'regprocedure',
  'regrole',
  'regtype',
])
// Types that have no order on the server either, which finds that out when it compares two composites or two
// arrays that hold one.
const incomparableTypes = new Set([
  'json',
  'jsonpath',
  'xml',
  'aclitem',
  'refcursor',
  'pg_snapshot',
  'txid_snapshot',
  'xid',
  'cid',
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
])

type Catalog = Pick<
  CatalogSnapshot,
  | 'domains'
  | 'enums'
  | 'externalTypes'
  | 'rangeTypes'
  | 'compositeTypes'
  | 'compositeTypeGraph'
  | 'tables'
  | 'views'
  | 'materializedViews'
>

const identityName = (identity: string): { schema: string; name: string } => {
  const { schema, name } = splitQualifiedName(identity)
  return { schema: schema ?? 'pg_catalog', name }
}

/** A type's name as the snapshot prints it: qualified, but for one of pg_catalog. */
export const printedTypeName = ({ schema, name }: { schema: string; name: string }): string =>
  schema === 'pg_catalog' ? name : `${quotedIdentifier(schema)}.${quotedIdentifier(name)}`

// The collation of a range type, from what the catalog has of it.
const rangeCollation = (range: RangeTypeInfo): ColumnCollation | null => {
  if (range.collation === null) return null
  if (range.collationIsDefault) return 'default'
  const { schema, name } = identityName(range.collation)
  if (schema === 'pg_catalog' && (name === 'C' || name === 'POSIX')) return name
  return {
    name: schema === 'pg_catalog' ? name : `${quotedIdentifier(schema)}.${quotedIdentifier(name)}`,
    deterministic: range.collationDeterministic === true,
    ...(range.collationByCodePoint ? { order: 'C' } : {}),
  }
}

// Whether a type is an external one, an array of one or a domain over either. Such a type may have a collation,
// which its own operators read.
const externalBeneath = (type: string, catalog: Catalog): boolean => {
  const element = type.replace(/(?:\[\])+$/u, '')
  const { schema, name } = splitQualifiedName(element)
  const domain = catalog.domains.find((item) => item.schema === schema && item.name === name)
  return domain
    ? externalBeneath(domain.baseTypeName, catalog)
    : externalType(element, catalog) !== null
}

// The fields of a composite type or of a relation's row type, or nothing for any other.
const compositeFields = (
  schema: string,
  name: string,
  catalog: Catalog,
): readonly { readonly type: string; readonly collation: ColumnCollation | null }[] | undefined => {
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  const type = catalog.compositeTypes.find(named)
  if (type)
    return type.attributes.map((field) => ({
      type: field.typeName,
      collation: compositeFieldCollation(type, field, catalog),
    }))
  return [...catalog.tables, ...catalog.views, ...catalog.materializedViews]
    .find(named)
    ?.columns.map((column) => ({
      type: column.typeName,
      collation: columnCollation(column, catalog),
    }))
}

// Why the values of a type have no order here, or null.
const unordered = (type: string, catalog: Catalog, seen: ReadonlySet<string>): string | null => {
  if (type.endsWith('[]')) return unordered(type.slice(0, -2), catalog, seen)
  const { schema, name } = identityName(type.replace(/\([^)]*\)$/u, ''))
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  if (catalog.enums.some(named)) return null
  const domain = catalog.domains.find(named)
  if (domain) return unordered(domain.baseTypeName, catalog, seen)
  const composite = compositeFields(schema, name, catalog)
  if (composite) {
    for (const field of composite) {
      const reason =
        unordered(field.type, catalog, seen) ??
        (field.collation !== null &&
        typeof field.collation !== 'string' &&
        field.collation.order !== 'C'
          ? `the order of the collation ${field.collation.name} is not implemented`
          : null)
      if (reason) return reason
    }
    return null
  }
  const range = supportOf(schema, name, catalog, seen)
  if (range) return range.unchecked
  return schema === 'pg_catalog' && (unorderedTypes.has(name) || incomparableTypes.has(name))
    ? `the order of ${name} is not implemented`
    : null
}

const uncheckedReason = (
  profile: RangeProfile | null,
  subtype: string,
  collation: ColumnCollation | null,
  catalog: Catalog,
  seen: ReadonlySet<string>,
): string | null => {
  if (!profile) return `the order of its subtype ${subtype} is not implemented`
  const { canonical, comparison } = rangeProfileSupport(profile)
  if (canonical === 0) return 'its canonical function is not implemented'
  const order = unordered(subtype, catalog, seen)
  if (order) return order
  if (collation !== null && typeof collation !== 'string' && collation.order !== 'C')
    return `the order of the collation ${collation.name} is not implemented`
  return typeof comparison === 'number' && [0, 100, 200].includes(comparison)
    ? 'its operator class is not the default one of its subtype'
    : null
}

/** What is known of a range type or a multirange type of the catalog or of PostgreSQL, or null. */
export const rangeSupport = (
  schema: string | undefined,
  name: string,
  catalog: Catalog | undefined,
): RangeSupport | null => supportOf(schema, name, catalog, new Set())

function supportOf(
  schema: string | undefined,
  name: string,
  catalog: Catalog | undefined,
  seen: ReadonlySet<string>,
): RangeSupport | null {
  const found = rangeSubtype(schema, name, catalog)
  if (!found) return null
  const { kind, subtype } = found
  const owner = schema ?? 'pg_catalog'
  const info = catalog?.rangeTypes?.find((range) =>
    kind === 'range'
      ? range.schema === owner && range.name === name
      : range.multirangeSchema === owner && range.multirangeName === name,
  )
  if (!info || !catalog) {
    // The names of PostgreSQL's own differ in one word alone.
    const base = name.replace(/(?:multi)?range$/u, '')
    return {
      kind,
      range: { schema: owner, name: `${base}range` },
      multirange: { schema: owner, name: `${base}multirange` },
      subtype,
      collation: null,
      unchecked: null,
    }
  }
  const range = { schema: info.schema, name: info.name }
  const collation = rangeCollation(info)
  const identity = printedTypeName(range)
  const type = catalogRangeType(info.identity, undefined, catalog.domains, catalog.rangeTypes)
  return {
    kind,
    range,
    multirange: { schema: info.multirangeSchema, name: info.multirangeName },
    subtype,
    collation: collation !== null && externalBeneath(subtype, catalog) ? null : collation,
    unchecked: seen.has(identity)
      ? null
      : uncheckedReason(
          type && rangeTypeProfile(type),
          subtype,
          collation,
          catalog,
          new Set([...seen, identity]),
        ),
  }
}

/** Each range type of the project that only the server orders, with the reason. */
export const uncheckedRangeTypes = (
  catalog: Catalog,
): readonly { readonly type: string; readonly reason: string }[] =>
  (catalog.rangeTypes ?? []).flatMap((range) => {
    const support = rangeSupport(range.schema, range.name, catalog)
    return support?.unchecked
      ? [{ type: printedTypeName(support.range), reason: support.unchecked }]
      : []
  })

export const uncheckedRangeMessage = ({
  type,
  reason,
}: {
  readonly type: string
  readonly reason: string
}): string =>
  `Range type ${type} is unchecked: ${reason}, so its values have no operators and are checked by the server alone`
