import fg from 'fast-glob'
import { readFile } from 'node:fs/promises'
import { basename, extname, relative, resolve } from 'node:path'
import { ConfigError } from '../../config/loader.js'
import {
  jsonSchemaDocumentSchema,
  type Config,
  type JsonSchemaDocument,
} from '../../config/schema.js'

export interface LoadJsonSchemaDocumentsOptions {
  /** The directory the globs start in. Defaults to the process cwd. */
  baseDirectory?: string
  readFile?: (path: string) => Promise<string | Buffer>
}

/** The files the config's globs name, in order. */
export const discoverJsonSchemas = async (
  config: Config,
  baseDirectory: string,
): Promise<readonly string[]> => {
  const exclusions = config.jsonSchemas.filter((entry) => entry.startsWith('!'))
  const files = new Set<string>()
  for (const entry of config.jsonSchemas) {
    if (entry.startsWith('!')) continue
    const found = await fg([entry, ...exclusions], {
      cwd: baseDirectory,
      absolute: true,
      onlyFiles: true,
      dot: true,
    })
    if (!found.length)
      throw new ConfigError(`jsonSchemas entry ${JSON.stringify(entry)} matched no files`)
    for (const path of found) files.add(resolve(path))
  }
  return [...files].sort()
}

/** The JSON Schemas of a project, each by the name of its file without the extension. */
export async function loadJsonSchemaDocuments(
  config: Config,
  options: LoadJsonSchemaDocumentsOptions = {},
): Promise<Record<string, JsonSchemaDocument>> {
  const baseDirectory = options.baseDirectory ?? process.cwd()
  const read = options.readFile ?? readFile
  const documents: Record<string, JsonSchemaDocument> = {}
  const paths = new Map<string, string>()
  const local = (path: string) => relative(baseDirectory, path)
  for (const path of await discoverJsonSchemas(config, baseDirectory)) {
    const name = basename(path, extname(path))
    const other = paths.get(name)
    if (other !== undefined)
      throw new ConfigError(
        `Two JSON Schemas are named ${JSON.stringify(name)}: ${local(other)} and ${local(path)}. A schema is named by its file, whatever its directory`,
      )
    paths.set(name, path)
    let parsed: unknown
    try {
      parsed = JSON.parse((await read(resolve(path))).toString('utf8'))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ConfigError(
        `Could not load JSON Schema ${JSON.stringify(name)} from ${path}: ${reason}`,
      )
    }
    const result = jsonSchemaDocumentSchema.safeParse(parsed)
    if (!result.success) {
      const issues = result.error.issues
        .map((issue) => `at ${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')
      throw new ConfigError(`Invalid JSON Schema ${JSON.stringify(name)} in ${path}: ${issues}`)
    }
    documents[name] = result.data
  }
  return documents
}
