import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

export type PublicNumeric = { toString(): string }
export type PublicJson = { readonly text: string; value(): unknown }

// The constructors of the public values that are not plain data: numerics and JSON containers,
// from the runtime package generated code imports, for suites that call the generated CHECK API
// without building a project.
export async function publicValueConstructors(): Promise<{
  numeric(value: string | bigint): PublicNumeric
  json(value: unknown): PublicJson
  jsonText(text: string): PublicJson
}> {
  const generated = (await import(typescriptRuntimeModule('numeric'))) as {
    numeric(
      value: string | bigint,
    ): PublicNumeric | { ok: true; value: PublicNumeric } | { ok: false; error: Error }
  }
  // Suites build numerics from texts PostgreSQL already accepted, so a rejected text is a defect
  // of the suite rather than an outcome it asserts.
  const numeric = (value: string | bigint): PublicNumeric => {
    const result = generated.numeric(value)
    if (typeof value === 'bigint') return result as PublicNumeric
    const parsed = result as { ok: true; value: PublicNumeric } | { ok: false; error: Error }
    if (!parsed.ok) throw parsed.error
    return parsed.value
  }
  const { json, jsonText } = (await import(typescriptRuntimeModule('queryable'))) as {
    json(value: unknown): PublicJson
    jsonText(text: string): PublicJson
  }
  return { numeric, json, jsonText }
}
