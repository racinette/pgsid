import type { CatalogSnapshot } from '../../catalog/types.js'
import type { ArrayDimensionsMapping } from '../../config/schema.js'
import {
  typeBeneath,
  type DatabaseColumn,
  type ValueLineage,
  type WriteValueLineage,
} from '../../query/value-lineage.js'
import type { QueryDefinition } from '../../query-file.js'
import { InvalidTypeMappingError } from './invalid-type-mapping.js'

export const columnKey = (column: DatabaseColumn): string =>
  `${column.schema}.${column.relation}.${column.column}`

export function arrayDimensionsMapping(value: unknown): ArrayDimensionsMapping | null {
  return typeof value === 'object' && value !== null && 'dimensions' in value
    ? (value as ArrayDimensionsMapping)
    : null
}

export function assertArrayDimensions(type: string, column: string): void {
  if (!type.endsWith('[]'))
    throw new InvalidTypeMappingError(
      `Array dimensions mapping for ${column} requires a PostgreSQL array, received ${type}`,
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

// Where a value's array dimensions are declared, for messages naming the setting to change.
export function arrayDimensionsSetting(
  value: ValueLineage | undefined,
  target: 'typescript' | 'go',
): string {
  const column =
    value?.kind === 'column'
      ? value.column
      : value?.kind === 'row-absence' && value.origin.kind === 'column'
        ? value.origin.column
        : value?.kind === 'transform' && value.operation.kind === 'assignment'
          ? value.operation.target
          : undefined
  return column
    ? `sql.codegen.${target}.mappings.column[${JSON.stringify(columnKey(column))}].dimensions`
    : 'the array dimensions declared for its source columns'
}

export function resolveArrayDimensions(
  value: ValueLineage | undefined,
  mappings: Readonly<Record<string, unknown>>,
): ArrayDimensionsMapping | null {
  if (!value) return null
  if (value.kind === 'row-absence') return resolveArrayDimensions(value.origin, mappings)
  if (value.kind === 'column') {
    const mapping = arrayDimensionsMapping(mappings[columnKey(value.column)])
    if (mapping) assertArrayDimensions(value.resolvedType ?? 'unknown', columnKey(value.column))
    return mapping
  }
  if (value.kind !== 'transform') return null
  if (value.operation.kind === 'assignment') {
    const mapping = arrayDimensionsMapping(mappings[columnKey(value.operation.target)])
    if (mapping)
      assertArrayDimensions(value.resolvedType ?? 'unknown', columnKey(value.operation.target))
    return mapping ?? resolveArrayDimensions(value.inputs[0], mappings)
  }
  if (
    (value.operation.kind === 'cast' &&
      typeBeneath(value)?.endsWith('[]') &&
      typeBeneath(value.inputs[0])?.endsWith('[]')) ||
    (value.operation.kind === 'array-access' && value.operation.slice)
  )
    return resolveArrayDimensions(value.inputs[0], mappings)
  if (value.operation.kind !== 'choice' || !value.resolvedType?.endsWith('[]')) return null
  const inputs = value.inputs.filter((input) => !(input.kind === 'literal' && input.value === null))
  const resolved = inputs.map((input) => resolveArrayDimensions(input, mappings))
  if (!resolved.some(Boolean)) return null
  if (inputs.some((input, index) => !resolved[index] && input.kind !== 'column')) return null
  const dimensions = [...new Set(resolved.flatMap((mapping) => mapping?.dimensions ?? 1))].sort(
    (a, b) => a - b,
  )
  return { dimensions: dimensions.length === 1 ? dimensions[0]! : dimensions }
}

export function planArrayDimensionInputs(
  writes: readonly WriteValueLineage[],
  mappings: Readonly<Record<string, unknown>>,
  catalog?: CatalogSnapshot,
): ReadonlyMap<number, readonly ValueLineage[]> {
  const parameters = new Map<number, ValueLineage[]>()
  for (const write of writes) {
    if (write.partial || !arrayDimensionsMapping(mappings[columnKey(write.target)])) continue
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
): ArrayDimensionsMapping | null {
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
  mappings: Readonly<Record<string, unknown>>,
): ArrayDimensionsMapping | null {
  return declaredDimensions(definition, target, type) ?? resolveArrayDimensions(value, mappings)
}

// The setting a message about a value's dimensions names: the entry's declaration, the columns
// lineage took them from, or, where nothing declared them, the declaration that would.
export function entryDimensionsSetting(
  definition: Pick<QueryDefinition, 'name' | 'dimensions'>,
  target: DimensionTarget,
  value: ValueLineage | undefined,
  language: 'typescript' | 'go',
  mappings: Readonly<Record<string, unknown>> = {},
): string {
  const declared =
    'parameter' in target
      ? definition.dimensions.parameters.has(target.parameter)
      : definition.dimensions.columns.has(target.column)
  if (declared) return `the dimensions declared for ${declaredTargetName(definition, target)}`
  return resolveArrayDimensions(value, mappings)
    ? arrayDimensionsSetting(value, language)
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
