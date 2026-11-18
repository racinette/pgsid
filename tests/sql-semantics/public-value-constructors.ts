import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { typescriptNumericArtifacts } from '../../src/codegen/typescript/numeric-module.js'
import { typescriptQueryableSource } from '../../src/codegen/typescript/sql/codecs.js'

export type PublicNumeric = { toString(): string }
export type PublicJson = { readonly text: string; value(): unknown }

// The generated constructors of the public values that are not plain data: numerics from the
// numeric module and JSON containers from the runtime's support module, written as a project's
// generation writes them, for suites that call the generated CHECK API without building one.
export async function publicValueConstructors(): Promise<{
  numeric(value: string | bigint): PublicNumeric
  json(value: unknown): PublicJson
  jsonText(text: string): PublicJson
}> {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-public-values-'))
  for (const artifact of [
    ...typescriptNumericArtifacts(),
    { path: 'queryable.ts', content: typescriptQueryableSource },
  ]) {
    const path = join(directory, 'pgsid', artifact.path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, artifact.content)
  }
  const generated = (await import(join(directory, 'pgsid', 'numeric.ts'))) as {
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
  const { json, jsonText } = (await import(join(directory, 'pgsid', 'queryable.ts'))) as {
    json(value: unknown): PublicJson
    jsonText(text: string): PublicJson
  }
  return { numeric, json, jsonText }
}
