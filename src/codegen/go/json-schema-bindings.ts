import type { Config, JsonSchemaDocument } from '../../config/schema.js'
import type { ColumnFactsByKey } from '../shared/column-facts.js'
import { jsonSchemaBindings, type JsonSchemaBindings } from '../shared/json-schema-lineage.js'

export const goJsonSchemaBindings = (
  config: Config,
  columns: ColumnFactsByKey,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
): JsonSchemaBindings =>
  jsonSchemaBindings(
    columns,
    schemas,
    config.sql.codegen?.go?.jsonSchemas.runtime?.validate ?? false,
  )
