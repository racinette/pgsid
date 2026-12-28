import type { CatalogSnapshot } from '../../catalog/types.js'
import {
  typeBeneath,
  type DatabaseColumn,
  type ValueLineage,
  type WriteValueLineage,
} from '../../query/value-lineage.js'
import type { ArrayDimensions, QueryDefinition } from '../../query-file.js'
import { columnKey, domainKey, type ColumnFactsByKey } from './column-facts.js'
import { InvalidTypeMappingError } from './invalid-type-mapping.js'

const dimensionsOf = (
  columns: ColumnFactsByKey,
  column: DatabaseColumn,
  type: string | null | undefined,
): ArrayDimensions | null => {
  const dimensions = columns[columnKey(column)]?.dimensions
  if (!dimensions) return null
  assertArrayDimensions(type ?? 'unknown', columnKey(column))
  return { dimensions: dimensions.length === 1 ? dimensions[0]! : dimensions }
}

export function assertArrayDimensions(type: string, column: string): void {
  if (!type.endsWith('[]'))
    throw new InvalidTypeMappingError(
      `Array dimensions declared for ${column} require a PostgreSQL array, received ${type}`,
    )
}

export function arrayColumnType(column: DatabaseColumn, catalog?: CatalogSnapshot): string | null {
  const relation = [
    ...(catalog?.tables ?? []),
    ...(catalog?.views ?? []),
    ...(catalog?.materializedViews ?? []),
  ].find((item) => item.schema === column.schema && item.name === column.relation)
  return relation?.columns.find((item) => item.name === column.column)?.typeName ?? null
}

// Where a value's array dimensions are declared, for messages naming the note to change.
export function arrayDimensionsSetting(value: ValueLineage | undefined): string {
  const column =
    value?.kind === 'column'
      ? value.column
      : value?.kind === 'row-absence' && value.origin.kind === 'column'
        ? value.origin.column
        : value?.kind === 'transform' && value.operation.kind === 'assignment'
          ? value.operation.target
          : undefined
  return column
    ? columnDimensionsSetting(columnKey(column))
    : 'the array dimensions declared for its source columns'
}

/** Where the dimensions of a domain over an array are declared. */
export const domainDimensionsSetting = (domain: string): string =>
  `the \`-- @check array_ndims(VALUE)\` note or the CHECK of domain ${domain}`

/** Where the dimensions of a table's column are declared. */
export const columnDimensionsSetting = (column: string): string =>
  `the \`-- @check array_ndims(…)\` note or the CHECK of ${column}`

// The dimensions of a value taken as an array, which is the one beneath where its type is a domain.
const asArray = (
  value: ValueLineage | undefined,
  columns: ColumnFactsByKey,
): ArrayDimensions | null => {
  const own = resolveArrayDimensions(value, columns)
  if (own || !value) return own
  const dimensions = columns[domainKey(value.resolvedType ?? '')]?.dimensions
  return dimensions ? { dimensions: dimensions.length === 1 ? dimensions[0]! : dimensions } : null
}

export function resolveArrayDimensions(
  value: ValueLineage | undefined,
  columns: ColumnFactsByKey,
): ArrayDimensions | null {
  if (!value) return null
  if (value.kind === 'row-absence') return resolveArrayDimensions(value.origin, columns)
  if (value.kind === 'column') return dimensionsOf(columns, value.column, value.resolvedType)
  if (value.kind !== 'transform') return null
  if (value.operation.kind === 'assignment')
    return (
      dimensionsOf(columns, value.operation.target, value.resolvedType) ??
      (value.resolvedType?.endsWith('[]')
        ? asArray(value.inputs[0], columns)
        : resolveArrayDimensions(value.inputs[0], columns))
    )
  if (
    (value.operation.kind === 'cast' && value.resolvedType?.endsWith('[]')) ||
    (value.operation.kind === 'array-access' && value.operation.slice)
  )
    return asArray(value.inputs[0], columns)
  if (value.operation.kind !== 'choice' || !value.resolvedType?.endsWith('[]')) return null
  const inputs = value.inputs.filter((input) => !(input.kind === 'literal' && input.value === null))
  const resolved = inputs.map((input) => asArray(input, columns))
  if (!resolved.some(Boolean)) return null
  if (inputs.some((input, index) => !resolved[index] && input.kind !== 'column')) return null
  const dimensions = [...new Set(resolved.flatMap((item) => item?.dimensions ?? 1))].sort(
    (a, b) => a - b,
  )
  return { dimensions: dimensions.length === 1 ? dimensions[0]! : dimensions }
}

export function planArrayDimensionInputs(
  writes: readonly WriteValueLineage[],
  columns: ColumnFactsByKey,
  catalog?: CatalogSnapshot,
): ReadonlyMap<number, readonly ValueLineage[]> {
  const parameters = new Map<number, ValueLineage[]>()
  for (const write of writes) {
    if (write.partial || !columns[columnKey(write.target)]?.dimensions) continue
    const type = arrayColumnType(write.target, catalog)
    assertArrayDimensions(type ?? 'unknown', columnKey(write.target))
    for (const number of directParameters(write.value)) {
      const destinations = parameters.get(number) ?? []
      if (
        !destinations.some(
          (value) => value.kind === 'column' && columnKey(value.column) === columnKey(write.target),
        )
      )
        destinations.push({ kind: 'column', column: write.target, resolvedType: type })
      parameters.set(number, destinations)
    }
  }
  return parameters
}

function directParameters(value: ValueLineage): number[] {
  if (value.kind === 'parameter') return [value.number]
  if (value.kind !== 'transform') return []
  if (
    value.operation.kind === 'assignment' ||
    (value.operation.kind === 'cast' &&
      typeBeneath(value)?.endsWith('[]') &&
      typeBeneath(value.inputs[0])?.endsWith('[]'))
  )
    return value.inputs[0] ? directParameters(value.inputs[0]) : []
  if (value.operation.kind === 'choice' && ['values', 'union'].includes(value.operation.form))
    return [...new Set(value.inputs.flatMap(directParameters))]
  return []
}

// Where an entry's parameter or result column takes its dimensions: from the entry's own
// declaration, which no lineage overrides, or else from the columns its lineage reaches.
export type DimensionTarget = { parameter: number } | { column: string }

export function declaredDimensions(
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  target: DimensionTarget,
  type: string | undefined,
): ArrayDimensions | null {
  const declared =
    'parameter' in target
      ? definition.dimensions.parameters.get(target.parameter)
      : definition.dimensions.columns.get(target.column)
  if (!declared) return null
  assertArrayDimensions(type ?? 'unknown', declaredTargetName(definition, target))
  return declared
}

export function entryDimensions(
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  target: DimensionTarget,
  type: string | undefined,
  value: ValueLineage | undefined,
  columns: ColumnFactsByKey,
): ArrayDimensions | null {
  return declaredDimensions(definition, target, type) ?? resolveArrayDimensions(value, columns)
}

/** The dimensions of an entry's parameter or result column as the server gives it, never as a domain. */
export const describedDimensions = (
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  target: DimensionTarget,
  type: string | undefined,
  value: ValueLineage | undefined,
  columns: ColumnFactsByKey,
): ArrayDimensions | null => declaredDimensions(definition, target, type) ?? asArray(value, columns)

// The setting a message about a value's dimensions names: the entry's declaration, the columns
// lineage took them from, or, where nothing declared them, the declaration that would.
export function entryDimensionsSetting(
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  target: DimensionTarget,
  value: ValueLineage | undefined,
  columns: ColumnFactsByKey = {},
): string {
  const declared =
    'parameter' in target
      ? definition.dimensions.parameters.has(target.parameter)
      : definition.dimensions.columns.has(target.column)
  if (declared) return `the dimensions declared for ${declaredTargetName(definition, target)}`
  if (resolveArrayDimensions(value, columns)) return arrayDimensionsSetting(value)
  return asArray(value, columns)
    ? domainDimensionsSetting(value!.resolvedType!)
    : `a dimensions declaration for ${declaredTargetName(definition, target)}`
}

// A declaration must name a parameter or a result column the statement has.
export function assertDeclaredDimensionTargets(
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  parameters: number,
  columns: readonly string[],
): void {
  for (const number of definition.dimensions.parameters.keys())
    if (number > parameters)
      throw new InvalidTypeMappingError(
        `${JSON.stringify(definition.name)} declares dimensions for $${number}, but it takes ${parameters} parameters`,
      )
  for (const name of definition.dimensions.columns.keys())
    if (!columns.includes(name))
      throw new InvalidTypeMappingError(
        `${JSON.stringify(definition.name)} declares dimensions for ${JSON.stringify(name)}, which is not one of its result columns`,
      )
}

const declaredTargetName = (
  definition: Pick<QueryDefinition, 'name'>,
  target: DimensionTarget,
): string =>
  'parameter' in target
    ? `parameter $${target.parameter} of ${JSON.stringify(definition.name)}`
    : `column ${JSON.stringify(target.column)} of ${JSON.stringify(definition.name)}`
