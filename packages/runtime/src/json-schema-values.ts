import {
  jsonbHeld,
  jsonHeld,
  type HeldJson,
  type Json,
  type Jsonb,
  type JsonSchemaChecks,
} from './json.js'
import {
  parsedJson,
  parsedJsonb,
  serialised,
  type JsonbResult,
  type JsonResult,
} from './json-text.js'
import { ValidationError, type Result, type SqlError } from './queryable.js'
import type { Settings } from './settings.js'

// The constructors of a json or jsonb value of a JSON Schema, apart from what checks one on its way,
// so that a query with a schema loads no parser.

// The value of a JavaScript value its schema admits, checked once, as it is sent: a property that is
// undefined is absent, and a Date is its text. The value made is marked as checked.
const validated = <Payload, Value>(
  schema: JsonSchemaChecks,
  value: unknown,
  make: (text: string) => Result<Value, SqlError>,
  held: (made: Value) => HeldJson<Payload>,
): Result<Value, SqlError | ValidationError> => {
  const written = serialised(value)
  if ('error' in written) return { ok: false, error: written.error }
  const document = JSON.parse(written.text) as unknown
  if (!schema.is(document))
    return { ok: false, error: new ValidationError(schema.validate(document).issues) }
  const made = make(written.text)
  if (made.ok) {
    const parts = held(made.value)
    parts.read = { ok: true, value: document }
    parts.checked = new Map([[schema.is, null]])
  }
  return made
}

// The json value of a value that a generated JSON Schema admits.
export function schemaJson<T>(
  settings: Settings,
  value: T,
  schema: JsonSchemaChecks,
): Result<Json<T>, SqlError | ValidationError> {
  return validated(schema, value, (text): JsonResult<T> => parsedJson(settings, text), jsonHeld)
}
// The jsonb value of a value that a generated JSON Schema admits.
export function schemaJsonb<T>(
  settings: Settings,
  value: T,
  schema: JsonSchemaChecks,
): Result<Jsonb<T>, SqlError | ValidationError> {
  return validated(
    schema,
    value,
    (text): JsonbResult<T> => parsedJsonb(settings, text, true),
    jsonbHeld,
  )
}
