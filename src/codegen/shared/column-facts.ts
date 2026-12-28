import type { CatalogSnapshot, ColumnInfo } from '../../catalog/types.js'
import { printedTypeName } from './range-support.js'
import type { DatabaseColumn } from '../../query/value-lineage.js'

/** What the SQL says of a column's or a domain's values beside its type. */
export interface ColumnFacts {
  /** The numbers of dimensions an array has, in order; one where nothing is said. */
  readonly dimensions?: readonly number[]
  /** The name of the JSON Schema a document has. */
  readonly jsonSchema?: string
}

/** The columns of which something is said, by `schema.relation.column`, and the domains, by `domainKey`. */
export type ColumnFactsByKey = Readonly<Record<string, ColumnFacts>>

export const columnKey = (column: DatabaseColumn): string =>
  `${column.schema}.${column.relation}.${column.column}`

/** The key of what is said of the arrays of a domain, given as a type is printed. */
export const domainKey = (type: string): string => `domain:${type}`

/** The numbers of dimensions of an array column, or of the array beneath the domain that is its type. */
export const columnDimensions = (
  facts: ColumnFactsByKey,
  relation: { readonly schema: string; readonly name: string },
  column: Pick<ColumnInfo, 'name' | 'typeName'>,
): readonly number[] =>
  facts[columnKey({ schema: relation.schema, relation: relation.name, column: column.name })]
    ?.dimensions ??
  facts[domainKey(column.typeName)]?.dimensions ?? [1]

const read = new WeakMap<CatalogSnapshot, ColumnFactsByKey>()

export const columnFacts = (catalog: CatalogSnapshot | undefined): ColumnFactsByKey => {
  if (!catalog) return {}
  const known = read.get(catalog)
  if (known) return known
  const facts: Record<string, ColumnFacts> = {}
  for (const domain of catalog.domains)
    if (domain.arrayDimensions)
      facts[domainKey(printedTypeName(domain))] = { dimensions: domain.arrayDimensions }
  for (const relation of [
    ...catalog.tables,
    ...catalog.views,
    ...catalog.materializedViews,
    ...(catalog.temporary?.tables ?? []),
    ...(catalog.temporary?.views ?? []),
  ])
    for (const { name, arrayDimensions, jsonSchema } of relation.columns)
      if (arrayDimensions !== undefined || jsonSchema !== undefined)
        facts[columnKey({ schema: relation.schema, relation: relation.name, column: name })] = {
          ...(arrayDimensions ? { dimensions: arrayDimensions } : {}),
          ...(jsonSchema === undefined ? {} : { jsonSchema }),
        }
  read.set(catalog, facts)
  return facts
}

/** The JSON Schemas columns name, in order. */
export const namedJsonSchemas = (columns: ColumnFactsByKey): string[] =>
  [
    ...new Set(
      Object.values(columns).flatMap(({ jsonSchema }) =>
        jsonSchema === undefined ? [] : [jsonSchema],
      ),
    ),
  ].sort()
