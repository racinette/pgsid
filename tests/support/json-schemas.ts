import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Writes JSON Schemas to `schemas/` of a project, each to a file of its name. */
export const writeJsonSchemas = async (
  root: string,
  schemas: Readonly<Record<string, unknown>>,
): Promise<void> => {
  await mkdir(join(root, 'schemas'), { recursive: true })
  for (const [name, schema] of Object.entries(schemas))
    await writeFile(join(root, 'schemas', `${name}.json`), JSON.stringify(schema))
}
