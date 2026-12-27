import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, ColumnInfo, DomainInfo } from '../../catalog/types.js'
import type { DatabaseColumn, ValueLineage } from '../../query/value-lineage.js'

// The collation a program gives the text values it makes of a column's strings: one the runtimes
// have a value of, or another, of which they are told the name, whether it is deterministic, and the
// locale of its order where the catalog tells that, `C` where it is by code point.
export type ColumnCollation =
  'default' | 'C' | 'POSIX' | { name: string; deterministic: boolean; order?: string }

const textTypes = new Set(['text', 'varchar', 'character varying', 'bpchar', 'character', 'name'])

const isText = (type: string, domains: CatalogSnapshot['domains']): boolean => {
  const element = type.replace(/(\[\])+$/u, '').replace(/\([^)]*\)$/u, '')
  const { schema, name } = splitQualifiedName(element)
  const domain = domains.find((item) => item.schema === schema && item.name === name)
  return domain ? isText(domain.baseTypeName, domains) : textTypes.has(element)
}

const quoted = (name: string): string =>
  /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`

/**
 * The collation of a text column, of a domain over text, or of an array's elements of either, and
 * null for any other column. A collation outside pg_catalog has its schema in its name, since two
 * collations of one name are told apart by it.
 */
export function columnCollation(
  column: ColumnInfo,
  { domains }: Pick<CatalogSnapshot, 'domains'>,
): ColumnCollation | null {
  const { collation } = column
  if (!collation || !isText(column.typeName, domains)) return null
  const { schema, name } = collation
  if (schema === 'pg_catalog' && (name === 'default' || name === 'C' || name === 'POSIX'))
    return name
  const order = column.collationByCodePoint === true ? 'C' : collation.order
  return {
    name: schema === 'pg_catalog' ? name : `${quoted(schema)}.${quoted(name)}`,
    deterministic: column.collationDeterministic === true,
    ...(order === undefined ? {} : { order }),
  }
}

type Collated = Parameters<typeof columnCollation>[0]

/** The collation the elements of a domain over an array of text have, or the values of one over text. */
export const domainCollation = (
  domain: DomainInfo,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): ColumnCollation | null =>
  columnCollation(
    {
      typeName: domain.baseTypeName,
      collation: domain.collation,
      collationDeterministic: domain.collationDeterministic ?? null,
      collationByCodePoint: domain.collationByCodePoint ?? null,
    } as Collated,
    catalog,
  )

/** The collation of a field of a composite type, where the catalog has the type's definition. */
export function compositeFieldCollation(
  composite: { schema: string; name: string },
  field: { name: string; typeName: string },
  catalog: Pick<CatalogSnapshot, 'domains' | 'compositeTypeGraph'>,
): ColumnCollation | null {
  const found = catalog.compositeTypeGraph?.definitions
    .find((item) => item.schema === composite.schema && item.name === composite.name)
    ?.fields.find((item) => item.name === field.name)
  if (!found?.collation) return null
  const { schema, name } = splitQualifiedName(found.collation)
  return columnCollation(
    {
      typeName: field.typeName,
      collation: { schema, name, ...(found.collationOrder ? { order: found.collationOrder } : {}) },
      collationDeterministic: found.collationDeterministic,
      collationByCodePoint: found.collationByCodePoint,
    } as Collated,
    catalog,
  )
}

/** The column an output is a value of, where it is one's value and not computed. */
export const directColumn = (value: ValueLineage): DatabaseColumn | null =>
  value.kind === 'column'
    ? value.column
    : value.kind === 'row-absence'
      ? directColumn(value.origin)
      : null

/** The collation of an output that is a column, and nothing for any other. */
export function outputCollation(
  value: ValueLineage | undefined,
  catalog: CatalogSnapshot | undefined,
): ColumnCollation | null {
  const column = value && directColumn(value)
  if (!column || !catalog) return null
  const info = [...catalog.tables, ...catalog.views, ...catalog.materializedViews]
    .find((item) => item.schema === column.schema && item.name === column.relation)
    ?.columns.find((item) => item.name === column.column)
  return info ? columnCollation(info, catalog) : null
}
