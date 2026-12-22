import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, ColumnInfo } from '../../catalog/types.js'

// The collation a program gives the text values it makes of a column's strings: one the runtimes
// have a value of, or another, of which they are told the name and whether it is deterministic.
export type ColumnCollation = 'default' | 'C' | 'POSIX' | { name: string; deterministic: boolean }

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
  if (schema !== 'pg_catalog')
    return {
      name: `${quoted(schema)}.${quoted(name)}`,
      deterministic: column.collationDeterministic === true,
    }
  return name === 'default' || name === 'C' || name === 'POSIX'
    ? name
    : { name, deterministic: column.collationDeterministic === true }
}
