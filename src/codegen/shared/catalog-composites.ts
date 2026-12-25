import type { CatalogSnapshot } from '../../catalog/types.js'
import {
  columnCollation,
  compositeFieldCollation,
  type ColumnCollation,
} from './column-collations.js'
import { printedTypeName } from './range-support.js'

/** A composite type of the project, or the row type of a relation. */
export interface CatalogComposite {
  readonly schema: string
  readonly name: string
  // Whether it is the row type of a relation.
  readonly row: boolean
  // In attribute order.
  readonly fields: readonly CatalogCompositeField[]
}
export interface CatalogCompositeField {
  readonly name: string
  readonly type: string
  readonly typeOid: number
  // The type modifier the server applies reading the field, or -1.
  readonly typeMod: number
  readonly collation: ColumnCollation | null
}

// By the catalog they are of, since a query's types are looked up one by one.
const compositesOf = new WeakMap<CatalogSnapshot, ReadonlyMap<string, CatalogComposite>>()

/** The composite types of the project and its relations' row types, by their names as the snapshot prints them. */
export function catalogComposites(catalog: CatalogSnapshot): ReadonlyMap<string, CatalogComposite> {
  const found = compositesOf.get(catalog)
  if (found) return found
  const composites = [
    ...catalog.compositeTypes.map((item) => {
      const definition = catalog.compositeTypeGraph?.definitions.find(
        (type) => type.schema === item.schema && type.name === item.name,
      )
      return {
        schema: item.schema,
        name: item.name,
        row: false,
        fields: item.attributes.map((field) => ({
          name: field.name,
          type: field.typeName,
          typeOid: field.typeOid,
          typeMod: definition?.fields.find(({ name }) => name === field.name)?.typeMod ?? -1,
          collation: compositeFieldCollation(item, field, catalog),
        })),
      }
    }),
    ...[...catalog.tables, ...catalog.views, ...catalog.materializedViews].map((item) => ({
      schema: item.schema,
      name: item.name,
      row: true,
      fields: item.columns.map((column) => ({
        name: column.name,
        type: column.typeName,
        typeOid: column.typeOid,
        typeMod: column.typeMod ?? -1,
        collation: columnCollation(column, catalog),
      })),
    })),
  ]
  const named = new Map(composites.map((item) => [printedTypeName(item), item]))
  compositesOf.set(catalog, named)
  return named
}

/** The composite type or the relation's row type of a name, as the snapshot prints it. */
export const catalogComposite = (
  schema: string | undefined,
  name: string,
  catalog: CatalogSnapshot | undefined,
): CatalogComposite | undefined =>
  catalog && schema !== undefined
    ? catalogComposites(catalog).get(printedTypeName({ schema, name }))
    : undefined
