import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

export type PublicNumeric = { toString(): string }
export type PublicJson = { readonly text: string; value(): unknown }
export type PublicUuid = { toString(): string }

// The constructors of the public values that are not plain data: numerics, uuids and JSON containers,
// from the runtime package generated code imports, for suites that call the generated CHECK API
// without building a project.
export async function publicValueConstructors(): Promise<{
  numeric(value: string | bigint): PublicNumeric
  json(value: unknown): PublicJson
  jsonText(text: string): PublicJson
  uuid(text: string): PublicUuid
}> {
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric: { must(value: string | bigint): PublicNumeric }
  }
  const { json, jsonText } = (await import(typescriptRuntimeModule('queryable'))) as {
    json(value: unknown): PublicJson
    jsonText(text: string): PublicJson
  }
  const { uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as {
    uuid: { must(text: string): PublicUuid }
  }
  // Suites build numerics and uuids from texts PostgreSQL already accepted, so a rejected text is a
  // defect of the suite rather than an outcome it asserts.
  return {
    numeric: (value) => generated.numeric.must(value),
    json,
    jsonText,
    uuid: (text) => uuid.must(text),
  }
}
