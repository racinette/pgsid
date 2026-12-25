import { splitQualifiedName } from '../../catalog/qualified-name.js'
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
  /** The collation the bounds are ordered under, where the subtype has one. */
  readonly collation: ColumnCollation | null
  /** Why only the server orders the type's bounds, or null where they are ordered here too. */
  readonly unchecked: string | null
}

/** What a target orders beside the types every target does. */
export interface RangeOrders {
  // To be removed, and composites ordered for every target, once Rust and Go compare their composites.
  readonly composites?: boolean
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

const quoted = (name: string): string =>
  /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`

/** A type's name as the snapshot prints it: qualified, but for one of pg_catalog. */
export const printedTypeName = ({ schema, name }: { schema: string; name: string }): string =>
  schema === 'pg_catalog' ? name : `${quoted(schema)}.${quoted(name)}`

// The collation of a range type, from what the catalog has of it.
const rangeCollation = (range: RangeTypeInfo): ColumnCollation | null => {
  if (range.collation === null) return null
  if (range.collationIsDefault) return 'default'
  const { schema, name } = identityName(range.collation)
  // One a project makes of the C locale orders as C does.
  if (range.collationIsC) return name === 'POSIX' ? 'POSIX' : 'C'
  return {
    name: schema === 'pg_catalog' ? name : `${quoted(schema)}.${quoted(name)}`,
    deterministic: range.collationDeterministic === true,
  }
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
const unordered = (
  type: string,
  catalog: Catalog,
  orders: RangeOrders,
  seen: ReadonlySet<string>,
): string | null => {
  if (type.endsWith('[]')) return unordered(type.slice(0, -2), catalog, orders, seen)
  const { schema, name } = identityName(type.replace(/\([^)]*\)$/u, ''))
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  if (catalog.enums.some(named)) return null
  const domain = catalog.domains.find(named)
  if (domain) return unordered(domain.baseTypeName, catalog, orders, seen)
  const composite = compositeFields(schema, name, catalog)
  if (composite && !orders.composites)
    return `the order of the composite type ${printedTypeName({ schema, name })} is not implemented`
  if (composite) {
    for (const field of composite) {
      const reason =
        unordered(field.type, catalog, orders, seen) ??
        (field.collation !== null && typeof field.collation !== 'string'
          ? `the order of the collation ${field.collation.name} is not implemented`
          : null)
      if (reason) return reason
    }
    return null
  }
  const range = supportOf(schema, name, catalog, orders, seen)
  if (range) return range.unchecked
  return schema === 'pg_catalog' &&
    (unorderedTypes.has(name) || (orders.composites && incomparableTypes.has(name)))
    ? `the order of ${name} is not implemented`
    : null
}

const uncheckedReason = (
  profile: RangeProfile | null,
  subtype: string,
  collation: ColumnCollation | null,
  catalog: Catalog,
  orders: RangeOrders,
  seen: ReadonlySet<string>,
): string | null => {
  if (!profile) return `the order of its subtype ${subtype} is not implemented`
  const { canonical, comparison } = rangeProfileSupport(profile)
  if (canonical === 0) return 'its canonical function is not implemented'
  const order = unordered(subtype, catalog, orders, seen)
  if (order) return order
  if (collation !== null && typeof collation !== 'string')
    return `the order of the collation ${collation.name} is not implemented`
  return [0, 100, 200].includes(comparison)
    ? 'its operator class is not the default one of its subtype'
    : null
}

/** What is known of a range type or a multirange type of the catalog or of PostgreSQL, or null. */
export const rangeSupport = (
  schema: string | undefined,
  name: string,
  catalog: Catalog | undefined,
  orders: RangeOrders = {},
): RangeSupport | null => supportOf(schema, name, catalog, orders, new Set())

function supportOf(
  schema: string | undefined,
  name: string,
  catalog: Catalog | undefined,
  orders: RangeOrders,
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
    collation,
    unchecked: seen.has(identity)
      ? null
      : uncheckedReason(
          type && rangeTypeProfile(type),
          subtype,
          collation,
          catalog,
          orders,
          new Set([...seen, identity]),
        ),
  }
}

/** Each range type of the project that only the server orders, with the reason. */
export const uncheckedRangeTypes = (
  catalog: Catalog,
  orders: RangeOrders = {},
): readonly { readonly type: string; readonly reason: string }[] =>
  (catalog.rangeTypes ?? []).flatMap((range) => {
    const support = rangeSupport(range.schema, range.name, catalog, orders)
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
