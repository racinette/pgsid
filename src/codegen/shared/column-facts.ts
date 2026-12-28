import type { CatalogSnapshot } from '../../catalog/types.js'
import type { DatabaseColumn } from '../../query/value-lineage.js'

/** What the SQL says of a column's values beside its type. */
export interface ColumnFacts {
  /** The numbers of dimensions an array has, in order; one where nothing is said. */
  readonly dimensions?: readonly number[]
  /** The name of the JSON Schema a document has. */
  readonly jsonSchema?: string
}

/** The columns of which something is said, by `schema.relation.column`. */
export type ColumnFactsByKey = Readonly<Record<string, ColumnFacts>>

export const columnKey = (column: DatabaseColumn): string =>
  `${column.schema}.${column.relation}.${column.column}`

const read = new WeakMap<CatalogSnapshot, ColumnFactsByKey>()

export const columnFacts = (catalog: CatalogSnapshot | undefined): ColumnFactsByKey => {
  if (!catalog) return {}
  let facts = read.get(catalog)
  if (!facts) {
    facts = Object.fromEntries(
      [...catalog.tables, ...catalog.views, ...catalog.materializedViews].flatMap((relation) =>
        relation.columns.flatMap(({ name, arrayDimensions, jsonSchema }) =>
          arrayDimensions === undefined && jsonSchema === undefined
            ? []
            : [
                [
                  columnKey({ schema: relation.schema, relation: relation.name, column: name }),
                  {
                    ...(arrayDimensions ? { dimensions: arrayDimensions } : {}),
                    ...(jsonSchema === undefined ? {} : { jsonSchema }),
                  },
                ],
              ],
        ),
      ),
    )
    read.set(catalog, facts)
  }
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
