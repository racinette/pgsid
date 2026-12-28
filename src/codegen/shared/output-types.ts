import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot } from '../../catalog/types.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import { interpretValueLineage, type ValueLineage } from '../../query/value-lineage.js'
import { entryDimensions } from './array-dimensions.js'
import type { ColumnFactsByKey } from './column-facts.js'
import { domainChain } from './type-operators.js'

const withoutModifier = (type: string): string => type.replace(/\(\d+(?:,-?\d+)?\)/u, '')

/**
 * The type of a result column: the domain that the server's own typing gives its expression, where
 * that is known, and otherwise the type the server describes, which is never a domain.
 */
export function outputType(
  value: ValueLineage | undefined,
  described: string,
  catalog: Pick<CatalogSnapshot, 'domains'> | undefined,
): string {
  const type = value?.resolvedType
  if (!type || !catalog) return described
  const { schema, name } = splitQualifiedName(type)
  const domain = catalog.domains.find((item) => item.schema === schema && item.name === name)
  if (!domain) return described
  const beneath = domainChain(domain, catalog).at(-1)!.baseTypeName
  return withoutModifier(beneath) === withoutModifier(described) ? type : described
}

/**
 * The values of a query's result columns, each with the type its column has. An array whose
 * dimensions are declared has the type described, since they are of the array beneath a domain.
 */
export function outputValues(
  analysis: QueryAnalysisItem,
  names: readonly string[],
  described: readonly string[],
  columns: ColumnFactsByKey,
  catalog: Pick<CatalogSnapshot, 'domains'> | undefined,
): readonly ValueLineage[] {
  return names.map((column, index) => {
    const traced = analysis.rawLineage?.[index]?.value
    const value: ValueLineage = traced
      ? interpretValueLineage(traced)
      : { kind: 'unknown', resolvedType: null }
    const type = described[index]
    if (type === undefined || type === 'unknown') return value
    const { definition } = analysis.query
    const resolvedType = entryDimensions(definition, { column }, type, value, columns)
      ? type
      : outputType(value, type, catalog)
    return { ...value, resolvedType }
  })
}
