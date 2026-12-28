import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadJsonSchemaDocuments } from '../../src/codegen/shared/json-schema-loader.js'
import { parseConfigString } from '../../src/config/loader.js'

describe('JSON Schema document loading', () => {
  const directories: string[] = []

  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true })
  })

  const project = (files: Readonly<Record<string, string>>): string => {
    const path = mkdtempSync(join(tmpdir(), 'pgsid-json-schema-'))
    directories.push(path)
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(path, name)), { recursive: true })
      writeFileSync(join(path, name), content)
    }
    return path
  }
  const load = (baseDirectory: string, globs: string) =>
    loadJsonSchemaDocuments(
      parseConfigString(`
        migrations: [{ tool: sql, paths: [schema.sql] }]
        jsonSchemas: [${globs}]
      `),
      { baseDirectory },
    )

  it('names each schema by its file and never by its title', async () => {
    const event = { title: 'Something else', type: 'object', additionalProperties: false }
    const root = project({
      'schemas/EventPayload.json': JSON.stringify(event),
      'schemas/deep/Anything.json': 'true',
      'schemas/drafts/Draft.json': '{}',
    })
    expect(await load(root, "schemas/**/*.json, '!schemas/drafts/**'")).toEqual({
      EventPayload: event,
      Anything: true,
    })
    expect(await load(root, '')).toEqual({})
  })

  it('refuses two files of one name, and a glob without a file', async () => {
    const root = project({ 'a/Doc.json': '{}', 'b/Doc.json': '{}' })
    await expect(load(root, '"*/*.json"')).rejects.toThrow(
      'Two JSON Schemas are named "Doc": a/Doc.json and b/Doc.json. A schema is named by its file, whatever its directory',
    )
    await expect(load(root, 'a/*.json, c/*.json')).rejects.toThrow(
      'jsonSchemas entry "c/*.json" matched no files',
    )
  })

  it('refuses a file that holds no schema', async () => {
    const root = project({ 'Invalid.json': '["not", "a", "schema"]', 'Broken.json': '{' })
    await expect(load(root, 'Invalid.json')).rejects.toThrow(
      `Invalid JSON Schema "Invalid" in ${join(root, 'Invalid.json')}`,
    )
    await expect(load(root, 'Broken.json')).rejects.toThrow(
      `Could not load JSON Schema "Broken" from ${join(root, 'Broken.json')}`,
    )
  })
})
