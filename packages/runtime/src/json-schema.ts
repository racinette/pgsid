import {
  issuesOf,
  Json,
  Jsonb,
  jsonbHeld,
  jsonHeld,
  readOf,
  type HeldJson,
  type JsonSchemaChecks,
} from './json.js'
import { ConversionError, QueryValidationError } from './queryable.js'

// A json or jsonb value and a JSON Schema the generated code holds the checks of. A value keeps what
// each schema found of it, so that one document is checked once against one schema, wherever that is:
// where it is made, which another module does, where it is sent, or where its value is asked for.

const isDocument = (value: unknown): value is Json<unknown> | Jsonb<unknown> =>
  value instanceof Json || value instanceof Jsonb
const heldOf = (value: Json<unknown> | Jsonb<unknown>): HeldJson<unknown> =>
  (value instanceof Json ? jsonHeld(value) : jsonbHeld(value)) as unknown as HeldJson<unknown>

// Gives a value just read from a column the column's schema, which `value()` then checks.
export function bindJsonSchema(
  query: string,
  column: string,
  value: unknown,
  schema: JsonSchemaChecks,
): void {
  if (isDocument(value))
    heldOf(value).column = {
      schema,
      refuse: (issues) => new QueryValidationError(query, column, issues),
    }
}

// Why a query does not send a document, null where its schema admits it or the value is NULL: what it
// breaks of the schema, or that a text the server once sent is no document. One checked against the
// schema before is not checked again.
export function jsonSchemaRefusal(
  query: string,
  parameter: string,
  value: unknown,
  schema: JsonSchemaChecks,
): QueryValidationError | ConversionError | null {
  if (!isDocument(value)) return null
  const held = heldOf(value)
  const read = readOf(held)
  if (!read.ok)
    return new ConversionError(`Parameter ${parameter} holds text that is no document`, read.error)
  const issues = issuesOf(held, schema)
  return issues === null ? null : new QueryValidationError(query, parameter, issues)
}
