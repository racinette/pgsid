import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, RangeTypeInfo } from '../../catalog/types.js'
import { catalogRangeType } from '../../sql-semantics/catalog-types.js'
import {
  rangeProfileSupport,
  rangeTypeProfile,
  type RangeProfile,
} from '../../sql-semantics/range-profiles.js'
import type { ColumnCollation } from './column-collations.js'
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

type Catalog = Pick<
  CatalogSnapshot,
  'domains' | 'enums' | 'rangeTypes' | 'compositeTypes' | 'tables' | 'views' | 'materializedViews'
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

// Why the values of a type have no order here, or null.
const unordered = (type: string, catalog: Catalog, seen: ReadonlySet<string>): string | null => {
  if (type.endsWith('[]')) return unordered(type.slice(0, -2), catalog, seen)
  const { schema, name } = identityName(type.replace(/\([^)]*\)$/u, ''))
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  if (catalog.enums.some(named)) return null
  const domain = catalog.domains.find(named)
  if (domain) return unordered(domain.baseTypeName, catalog, seen)
  if (
    [
      ...catalog.compositeTypes,
      ...catalog.tables,
      ...catalog.views,
      ...catalog.materializedViews,
    ].some(named)
  )
    return `the order of the composite type ${printedTypeName({ schema, name })} is not implemented`
  const range = rangeSupport(schema, name, catalog, seen)
  if (range) return range.unchecked
  return schema === 'pg_catalog' && unorderedTypes.has(name)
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
  if (collation !== null && typeof collation !== 'string')
    return `the order of the collation ${collation.name} is not implemented`
  return [0, 100, 200].includes(comparison)
    ? 'its operator class is not the default one of its subtype'
    : null
}

/** What is known of a range type or a multirange type of the catalog or of PostgreSQL, or null. */
export function rangeSupport(
  schema: string | undefined,
  name: string,
  catalog: Catalog | undefined,
  seen: ReadonlySet<string> = new Set(),
): RangeSupport | null {
  const found = rangeSubtype(schema, name, catalog as CatalogSnapshot | undefined)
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
