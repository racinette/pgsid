import { emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import type { CatalogSnapshot, ColumnInfo, TableInfo } from '../../src/catalog/types.js'

type Said = Pick<ColumnInfo, 'arrayDimensions' | 'jsonSchema'>

/**
 * The catalog with what its columns say of themselves, by `schema.table.column`; a table or a column
 * it lacks is added.
 */
export const withColumnFacts = (
  said: Readonly<Record<string, Said>>,
  catalog: CatalogSnapshot = emptyCatalogSnapshot(),
): CatalogSnapshot => {
  const tables = [...catalog.tables]
  for (const [key, facts] of Object.entries(said)) {
    const [schema, name, column] = key.split('.') as [string, string, string]
    let at = tables.findIndex((table) => table.schema === schema && table.name === name)
    if (at < 0)
      at =
        tables.push({
          schema,
          name,
          relkind: 'r',
          columns: [],
          constraints: [],
          writeRewritesTree: { beforeRow: [] },
        } as unknown as TableInfo) - 1
    const { columns } = tables[at]!
    tables[at] = {
      ...tables[at]!,
      columns: columns.some((item) => item.name === column)
        ? columns.map((item) => (item.name === column ? { ...item, ...facts } : item))
        : [
            ...columns,
            {
              name: column,
              typeName: facts.jsonSchema ? 'jsonb' : 'integer[]',
              notNull: false,
              ...facts,
            } as Partial<ColumnInfo> as ColumnInfo,
          ],
    }
  }
  return { ...catalog, tables }
}
