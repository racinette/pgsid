import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { columnFacts } from '../shared/column-facts.js'
import type { ValueLineage } from '../../query/value-lineage.js'
import {
  resolveJsonSchemaLineage,
  type JsonSchemaBindings,
  type JsonSchemaLineage,
} from '../shared/json-schema-lineage.js'
import { factory, parseType, unionType } from './ast.js'
import { typescriptTypeFromJsonSchemaLineage } from './json-schema.js'
import {
  resolveTypescriptPgType,
  type ResolvedTypescriptType,
  type TypescriptTypeContext,
} from './type-mapping.js'
import { typescriptTypeFromJsonSchema } from './json-schema.js'
import ts from 'typescript'
import { resolveArrayDimensions } from '../shared/array-dimensions.js'
import { typescriptCodec, typescriptJsonClass, typescriptJsonContainer } from './sql/codecs.js'

export interface ResolvedTypescriptValueType extends ResolvedTypescriptType {
  lineage?: JsonSchemaLineage
}

export function resolveTypescriptValueType(
  value: ValueLineage | undefined,
  config: Config,
  bindings: JsonSchemaBindings,
  catalog?: CatalogSnapshot,
  context?: TypescriptTypeContext,
): ResolvedTypescriptValueType | null {
  if (!value) return null
  const dimensions = resolveArrayDimensions(value, columnFacts(catalog))
  if (dimensions && value.resolvedType)
    return resolveTypescriptPgType(
      value.resolvedType,
      config,
      catalog,
      undefined,
      context,
      dimensions.dimensions,
    )
  const lineage = resolveJsonSchemaLineage(value, bindings)
  if (lineage.alternatives.length || lineage.complete) {
    const type =
      context?.jsonSchemaReference && context.jsonSchemaTypes
        ? unionType([
            ...lineage.alternatives.map((alternative) =>
              alternative.representation === 'text'
                ? factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
                : (context
                    .jsonSchemaTypes!.get(alternative.schemaName)
                    ?.resolve(alternative.schema, context.jsonSchemaReference!) ??
                  typescriptTypeFromJsonSchema(alternative.schema, {
                    document: alternative.document,
                  })),
            ),
            ...(!lineage.complete ? [parseType('unknown')] : []),
          ])
        : typescriptTypeFromJsonSchemaLineage(lineage)
    // A json or jsonb value holds a document of its schema's type, read when asked for.
    const container = typescriptJsonClass(
      value.resolvedType ? typescriptCodec(value.resolvedType, catalog) : null,
    )
    return {
      type: container ? typescriptJsonContainer(container, type) : type,
      lineage,
    }
  }
  return catalog && value.resolvedType
    ? resolveTypescriptPgType(value.resolvedType, config, catalog, undefined, context)
    : null
}
