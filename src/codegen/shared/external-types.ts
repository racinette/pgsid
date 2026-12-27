import { emptyCatalogSnapshot } from '../../catalog/diff.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, ExternalTypeInfo } from '../../catalog/types.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import { catalogComposites } from './catalog-composites.js'
import { printedTypeName, rangeSupport } from './range-support.js'

// The base types pgsid knows nothing of beside their names: an extension's, and the few of the server's own
// that hold what it keeps for itself. A target gives each a type of its own, whose values the server alone makes.

/** What a target is told of such a type. */
export interface ExternalType extends Omit<ExternalTypeInfo, 'oid'> {
  /** Whether it is the server's own, which every database has. */
  readonly builtin: boolean
}

/** The server's own base types of that kind, each of which its input refuses any text for. */
export const builtinExternalTypes: readonly ExternalType[] = [
  { name: 'gtsvector', binaryOutput: false },
  { name: 'pg_brin_bloom_summary', binaryOutput: true },
  { name: 'pg_brin_minmax_multi_summary', binaryOutput: true },
  { name: 'pg_dependencies', binaryOutput: true },
  { name: 'pg_mcv_list', binaryOutput: true },
  { name: 'pg_ndistinct', binaryOutput: true },
  { name: 'pg_node_tree', binaryOutput: true },
].map((type) => ({ ...type, schema: 'pg_catalog', delimiter: ',', builtin: true }))

type Catalog = Pick<CatalogSnapshot, 'externalTypes'>

/** The external types of a catalog, which a schema's module declares. */
export const declaredExternalTypes = (catalog: Catalog): readonly ExternalType[] =>
  (catalog.externalTypes ?? []).map(({ oid: _, ...type }) => ({ ...type, builtin: false }))

/** The external type a name names, or null: a name as the snapshot prints it, not of an array. */
export function externalType(type: string, catalog: Catalog | undefined): ExternalType | null {
  const { schema = 'pg_catalog', name } = splitQualifiedName(type.replace(/\([^)]*\)$/u, ''))
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  return (
    declaredExternalTypes(catalog ?? {}).find(named) ?? builtinExternalTypes.find(named) ?? null
  )
}

/** The external types a value of a type may hold, itself, or in an array, a domain, a composite or a range. */
export function externalTypesHeld(
  type: string,
  catalog: CatalogSnapshot,
  seen: Set<string> = new Set(),
): readonly ExternalType[] {
  const element = type.replace(/(?:\[\])+$/u, '').replace(/\([^)]*\)$/u, '')
  if (seen.has(element)) return []
  seen.add(element)
  const found = externalType(element, catalog)
  if (found) return [found]
  const { schema, name } = splitQualifiedName(element)
  const domain = catalog.domains.find((item) => item.schema === schema && item.name === name)
  if (domain) return externalTypesHeld(domain.baseTypeName, catalog, seen)
  const composite = catalogComposites(catalog).get(element)
  if (composite)
    return composite.fields.flatMap((field) => externalTypesHeld(field.type, catalog, seen))
  const range = rangeSupport(schema, name, catalog)
  return range ? externalTypesHeld(range.subtype, catalog, seen) : []
}

/** Whether the text of a value of a type is one a target reads, which that of an external type is not. */
export const parsesHere = (type: string, catalog: CatalogSnapshot): boolean =>
  externalTypesHeld(type, catalog).length === 0

/** The external types the values of types may hold, each once. */
const heldByAny = (types: readonly string[], catalog: CatalogSnapshot): readonly ExternalType[] => {
  const found = new Map<string, ExternalType>()
  for (const type of new Set(types))
    for (const held of externalTypesHeld(type, catalog)) found.set(printedTypeName(held), held)
  return [...found.values()].sort((left, right) =>
    printedTypeName(left) < printedTypeName(right) ? -1 : 1,
  )
}

/** The external types the columns and the types of a catalog's schemas have values of. */
export const usedExternalTypes = (catalog: CatalogSnapshot): readonly ExternalType[] =>
  heldByAny(
    [
      ...[...catalog.tables, ...catalog.views, ...catalog.materializedViews].flatMap((relation) =>
        relation.columns.map((column) => column.typeName),
      ),
      ...catalog.compositeTypes.flatMap((item) => item.attributes.map((field) => field.typeName)),
      ...catalog.domains.map((domain) => domain.baseTypeName),
      ...(catalog.rangeTypes ?? []).map((range) => printedTypeName(range)),
    ],
    catalog,
  )

/** The external types a query takes and gives values of. */
export const queryExternalTypes = (
  { description }: Pick<QueryAnalysisItem, 'description'>,
  catalog: CatalogSnapshot | undefined,
): readonly ExternalType[] =>
  heldByAny(
    [...(description?.parameterTypes ?? []), ...(description?.columnTypes ?? [])],
    catalog ?? emptyCatalogSnapshot(),
  )

export const externalTypeCode = 'external-type' as const
// What the report on a type is of: the project, which has it once.
const externalTypeSubject = '<types>'

// That a type's values come from the server alone, with the cast that makes one of a text.
const externalTypeMessage = (type: ExternalType): string => {
  const name = printedTypeName(type)
  const known = `Type ${name} is one pgsid knows nothing of: its values are read from the server and sent back as they are, and none is made in the program. `
  return (
    known +
    (type.builtin
      ? 'The server takes no text for one either'
      : `A query makes one of a text by a cast, such as $1::text::${name}`)
  )
}

/** The reports on the external types a schema or a query uses. */
export const externalTypeReports = (types: readonly ExternalType[]) =>
  types.map((type) => ({
    code: externalTypeCode,
    severity: 'info' as const,
    queryId: externalTypeSubject,
    message: externalTypeMessage(type),
  }))
