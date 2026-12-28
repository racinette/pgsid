import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  diagnosticParams,
  hoverResult,
  startLanguageServer,
  type TestLanguageServer,
  writeProject,
} from './language-server-harness.js'

const roots: string[] = []
const servers: TestLanguageServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PgsidLanguageServer', () => {
  it('publishes project diagnostics over JSON-RPC and clears them after recovery', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': 'CREATE TABLE values_ (value integer);',
      'queries/broken.sql': '-- name: Broken :one\nSELECT +;',
    })
    const queryPath = join(root, 'queries/broken.sql')
    const queryUri = pathToFileURL(queryPath).href
    const languageServer = await start(root)

    expect(languageServer.initialize.result).toMatchObject({
      capabilities: { hoverProvider: true, positionEncoding: 'utf-16', textDocumentSync: 2 },
      serverInfo: { name: 'pgsid' },
    })

    const broken = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )
    expect(diagnosticParams(broken)).toMatchObject({
      uri: queryUri,
      diagnostics: [
        {
          range: { start: { line: 1 }, end: { line: 1 } },
          severity: 1,
          source: 'pgsid',
        },
      ],
    })
    expect(diagnosticParams(broken)).not.toHaveProperty('version')

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: queryUri,
        languageId: 'sql',
        version: 1,
        text: '-- name: Fixed :one\nSELECT value FROM values_;',
      },
    })
    const recovered = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics, version }) => diagnostics.length === 0 && version === 1,
    )
    expect(diagnosticParams(recovered)).toMatchObject({ diagnostics: [], version: 1 })

    const hovered = await languageServer.client.request('textDocument/hover', {
      textDocument: { uri: queryUri },
      position: { line: 1, character: 12 },
    })
    expect(hoverResult(hovered)?.contents.value).toContain('**Fixed** `one`')
    expect(hoverResult(hovered)?.contents.value).toContain(
      'value: integer — nullable — public.values_.value',
    )

    languageServer.client.notify('textDocument/didClose', {
      textDocument: { uri: queryUri },
    })
    const restored = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )
    expect(diagnosticParams(restored)).not.toHaveProperty('version')

    await writeFile(queryPath, '-- name: Fixed :one\nSELECT value FROM values_;')
    await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length === 0,
    )
  }, 20_000)

  it('writes no generated file while the build has an error, and all of them once it has none', async () => {
    const root = await project({
      'pgsid.yaml': `${config('queries/*.sql')}  codegen:
    typescript:
      queries:
        out:
          queries: generated
`,
      'migrations/001.sql': 'CREATE TABLE values_ (value integer);',
      'queries/a.sql': '-- name: GetA :many\nSELECT value FROM values_;',
      'queries/b.sql': '-- name: GetB :many\nSELECT value FROM values_;',
    })
    const aUri = pathToFileURL(join(root, 'queries/a.sql')).href
    const bUri = pathToFileURL(join(root, 'queries/b.sql')).href
    const generated = join(root, 'generated')
    const languageServer = await start(root)
    await languageServer.server.drain()
    const written = await snapshot(generated)
    expect(Object.keys(written)).toEqual(['a', 'a/GetA.ts', 'b', 'b/GetB.ts'])

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: aUri,
        languageId: 'sql',
        version: 1,
        text: '-- name: GetA :many\nSELECT +;',
      },
    })
    await languageServer.client.waitForDiagnostics(
      aUri,
      ({ diagnostics, version }) => diagnostics.length > 0 && version === 1,
    )
    await languageServer.server.drain()
    expect(await snapshot(generated)).toEqual(written)

    // An edit to another file while the error stays is not written either. Its new query has a
    // warning, which does not keep a build from writing and shows when the edit is built.
    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: bUri,
        languageId: 'sql',
        version: 1,
        text: "-- name: GetB :many\nSELECT value FROM values_;\n\n-- name: CountB :many\nSELECT CASE WHEN value > 0 THEN 'a' ELSE (SELECT 'b' || 1 / 0 WHERE false) END AS v FROM values_;",
      },
    })
    await languageServer.client.waitForDiagnostics(
      bUri,
      ({ diagnostics, version }) => diagnostics.length > 0 && version === 1,
    )
    await languageServer.server.drain()
    expect(await snapshot(generated)).toEqual(written)

    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: aUri, version: 2 },
      contentChanges: [{ text: '-- name: GetA :many\nSELECT value FROM values_;' }],
    })
    await languageServer.client.waitForDiagnostics(
      aUri,
      ({ diagnostics, version }) => diagnostics.length === 0 && version === 2,
    )
    await languageServer.server.drain()
    const fixed = await snapshot(generated)
    expect(Object.keys(fixed)).toEqual(['a', 'a/GetA.ts', 'b', 'b/CountB.ts', 'b/GetB.ts'])
    expect(fixed['a/GetA.ts']).toBe(written['a/GetA.ts'])
  }, 30_000)

  it('underlines the token PostgreSQL reports when it refuses to describe a query', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': 'CREATE TABLE account (id bigint);',
      'queries/account.sql': refusedQueries,
    })
    const queryUri = pathToFileURL(join(root, 'queries/account.sql')).href
    const languageServer = await start(root)

    const published = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )
    // The emoji before `nope` is two UTF-16 units, so the token's 48th code point is unit 48.
    expect(diagnosticParams(published).diagnostics).toMatchObject([
      {
        code: 'describe-error',
        message: 'column "nope" does not exist',
        range: { start: { line: 4, character: 48 }, end: { line: 4, character: 52 } },
      },
    ])
  }, 20_000)

  it('underlines the token PostgreSQL reports in a migration it refuses', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql':
        'CREATE TABLE account (id bigint);\n' +
        "CREATE TABLE note (body text DEFAULT 'naïve \u{1F642}', kind nope_type);\n",
      'queries/account.sql': '-- name: One :one\nSELECT 1 AS one;\n',
    })
    const migrationUri = pathToFileURL(join(root, 'migrations/001.sql')).href
    const languageServer = await start(root)

    const published = await languageServer.client.waitForDiagnostics(
      migrationUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )
    // `nope_type` is the 54th code point of its line; the emoji before it is two UTF-16 units.
    expect(diagnosticParams(published).diagnostics).toMatchObject([
      {
        code: '42704',
        message: 'type "nope_type" does not exist',
        range: { start: { line: 1, character: 54 }, end: { line: 1, character: 63 } },
      },
    ])
  }, 20_000)

  it('builds from the unsaved text of the open config', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': 'CREATE TABLE values_ (value integer);',
      'queries/broken.sql': '-- name: Broken :one\nSELECT +;',
      'other/fine.sql': '-- name: Fine :one\nSELECT value FROM values_;',
    })
    const configUri = pathToFileURL(join(root, 'pgsid.yaml')).href
    const queryUri = pathToFileURL(join(root, 'queries/broken.sql')).href
    const languageServer = await start(root)
    await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )

    // The file on disk still names `queries/*.sql`; only the editor's text names `other/*.sql`.
    languageServer.client.notify('textDocument/didOpen', {
      textDocument: { uri: configUri, languageId: 'yaml', version: 1, text: config('other/*.sql') },
    })
    await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length === 0,
    )

    languageServer.client.notify('textDocument/didClose', { textDocument: { uri: configUri } })
    await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )
  }, 20_000)

  it('builds from the unsaved text of an open JSON Schema the config names', async () => {
    const naming = `${config('queries/*.sql')}types:\n  jsonSchemas:\n    Payload: { file: schemas/payload.json }\n`
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': 'CREATE TABLE values_ (value integer);',
      'queries/fine.sql': '-- name: Fine :one\nSELECT value FROM values_;',
      'schemas/payload.json': '{ "type": "object" }',
    })
    const configUri = pathToFileURL(join(root, 'pgsid.yaml')).href
    const schemaUri = pathToFileURL(join(root, 'schemas/payload.json')).href
    const languageServer = await start(root)
    await languageServer.server.drain()
    const loadFailure = ({ diagnostics }: { diagnostics: readonly { message?: string }[] }) =>
      diagnostics.some(({ message }) => message?.includes('Could not load JSON Schema "Payload"'))

    // Open before the build reads it: once the config's unsaved text names it, the next build
    // reads the document's text, not the valid file on disk.
    languageServer.client.notify('textDocument/didOpen', {
      textDocument: { uri: schemaUri, languageId: 'json', version: 1, text: '{ "type": ' },
    })
    languageServer.client.notify('textDocument/didOpen', {
      textDocument: { uri: configUri, languageId: 'yaml', version: 1, text: naming },
    })
    await languageServer.client.waitForDiagnostics(configUri, loadFailure)

    languageServer.client.notify('textDocument/didClose', { textDocument: { uri: schemaUri } })
    await languageServer.client.waitForDiagnostics(
      configUri,
      ({ diagnostics }) => diagnostics.length === 0,
    )

    // Opened while the build reads it, an edit applies at once.
    languageServer.client.notify('textDocument/didOpen', {
      textDocument: { uri: schemaUri, languageId: 'json', version: 1, text: '{ "type": ' },
    })
    await languageServer.client.waitForDiagnostics(configUri, loadFailure)
  }, 20_000)

  it('builds from the unsaved text of an open extension stub, and tells of its faults there', async () => {
    const root = await project({
      'pgsid.yaml': `${config('queries/*.sql')}stubs: { extensions: { thing: stubs/thing.sql } }\n`,
      'migrations/001.sql': 'CREATE EXTENSION thing;',
      'queries/fine.sql': '-- name: Fine :one\nSELECT value FROM things;',
      'stubs/thing.sql': 'CREATE TABLE things (value integer);',
    })
    const stubUri = pathToFileURL(join(root, 'stubs/thing.sql')).href
    const languageServer = await start(root)
    await languageServer.server.drain()

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: stubUri,
        languageId: 'sql',
        version: 1,
        text: '-- é\nCREATE TABLE things (value odd);',
      },
    })
    const faulty = await languageServer.client.waitForDiagnostics(
      stubUri,
      (published) => published.diagnostics.length > 0,
    )
    expect(diagnosticParams(faulty).diagnostics).toMatchObject([
      { message: 'type "odd" does not exist', range: { start: { line: 1, character: 27 } } },
    ])

    languageServer.client.notify('textDocument/didClose', { textDocument: { uri: stubUri } })
    await languageServer.client.waitForDiagnostics(
      stubUri,
      (published) => published.diagnostics.length === 0,
    )
  }, 20_000)

  it('applies incremental UTF-16 edits and versions diagnostics from the analyzed buffer', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': '',
      'queries/value.sql': "-- name: Value :one\r\nSELECT 'é🙂' AS value;\r\n",
    })
    const queryPath = join(root, 'queries/value.sql')
    const queryUri = pathToFileURL(queryPath).href
    const languageServer = await start(root)
    await languageServer.server.drain()

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: queryUri,
        languageId: 'sql',
        version: 1,
        text: "-- name: Value :one\r\nSELECT 'é🙂' AS value;\r\n",
      },
    })
    await languageServer.server.drain()
    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 2 },
      contentChanges: [
        {
          range: {
            start: { line: 1, character: 7 },
            end: { line: 1, character: 12 },
          },
          text: '+',
        },
      ],
    })

    const broken = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics, version }) => diagnostics.length > 0 && version === 2,
    )
    expect(diagnosticParams(broken)).toMatchObject({
      version: 2,
      diagnostics: [{ code: 'parse-error', range: { start: { line: 1 } } }],
    })

    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 3 },
      contentChanges: [
        {
          range: {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 18 },
          },
          text: 'SELECT 42 AS value;',
        },
      ],
    })
    const fixed = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics, version }) => diagnostics.length === 0 && version === 3,
    )
    expect(diagnosticParams(fixed)).toMatchObject({ diagnostics: [], version: 3 })

    const hovered = await languageServer.client.request('textDocument/hover', {
      textDocument: { uri: queryUri },
      position: { line: 1, character: 10 },
    })
    expect(hoverResult(hovered)?.contents.value).toContain('value: integer — not null — 42')
  }, 20_000)

  it('serves the newest rapid edit and never labels an older result with its version', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': '',
      'queries/value.sql': '-- name: Initial :one\nSELECT 0 AS value;',
    })
    const queryPath = join(root, 'queries/value.sql')
    const queryUri = pathToFileURL(queryPath).href
    const languageServer = await start(root)
    await languageServer.server.drain()

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: queryUri,
        languageId: 'sql',
        version: 1,
        text: '-- name: Initial :one\nSELECT 0 AS value;',
      },
    })
    await protocolTurn()
    const initialHover = await languageServer.client.request('textDocument/hover', {
      textDocument: { uri: queryUri },
      position: { line: 1, character: 10 },
    })
    expect(hoverResult(initialHover)?.contents.value).toContain('**Initial** `one`')
    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 2 },
      contentChanges: [{ text: '-- name: Superseded :one\nSELECT +;' }],
    })
    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 3 },
      contentChanges: [{ text: '-- name: Final :one\nSELECT 3 AS value;' }],
    })
    await protocolTurn()

    const hovered = await languageServer.client.request('textDocument/hover', {
      textDocument: { uri: queryUri },
      position: { line: 1, character: 10 },
    })
    expect(hoverResult(hovered)?.contents.value).toContain('**Final** `one`')
    expect(hoverResult(hovered)?.contents.value).toContain('value: integer — not null — 3')

    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 4 },
      contentChanges: [{ text: '-- name: OldFailure :one\nSELECT * +;' }],
    })
    languageServer.client.notify('textDocument/didChange', {
      textDocument: { uri: queryUri, version: 5 },
      contentChanges: [{ text: '-- name: FinalFailure :one\nSELECT +;' }],
    })
    const failure = await languageServer.client.waitForDiagnostics(
      queryUri,
      ({ diagnostics, version }) => diagnostics.length > 0 && version === 5,
    )
    expect(diagnosticParams(failure)).toMatchObject({
      version: 5,
      diagnostics: [{ range: { start: { line: 1, character: 8 } } }],
    })

    const unavailable = await languageServer.client.request('textDocument/hover', {
      textDocument: { uri: queryUri },
      position: { line: 1, character: 4 },
    })
    expect(unavailable.result).toBeNull()
  }, 20_000)

  it('clears stale documents when overlays close, files disappear, and paths exclude them', async () => {
    const root = await project({
      'pgsid.yaml': config('queries/*.sql'),
      'migrations/001.sql': '',
      'queries/a.sql': '-- name: A :one\nSELECT +;',
      'queries/b.sql': '-- name: B :one\nSELECT +;',
    })
    const aPath = join(root, 'queries/a.sql')
    const bPath = join(root, 'queries/b.sql')
    const aUri = pathToFileURL(aPath).href
    const bUri = pathToFileURL(bPath).href
    const languageServer = await start(root)

    await Promise.all([
      languageServer.client.waitForDiagnostics(aUri, ({ diagnostics }) => diagnostics.length > 0),
      languageServer.client.waitForDiagnostics(bUri, ({ diagnostics }) => diagnostics.length > 0),
    ])

    languageServer.client.notify('textDocument/didOpen', {
      textDocument: {
        uri: aUri,
        languageId: 'sql',
        version: 1,
        text: '-- name: A :one\nSELECT 1 AS value;',
      },
    })
    await languageServer.client.waitForDiagnostics(
      aUri,
      ({ diagnostics, version }) => diagnostics.length === 0 && version === 1,
    )

    languageServer.client.notify('textDocument/didClose', { textDocument: { uri: aUri } })
    await languageServer.client.waitForDiagnostics(
      aUri,
      ({ diagnostics }) => diagnostics.length > 0,
    )

    await unlink(bPath)
    await languageServer.client.waitForDiagnostics(
      bUri,
      ({ diagnostics }) => diagnostics.length === 0,
    )

    await writeFile(join(root, 'pgsid.yaml'), config('queries/elsewhere/*.sql'))
    await languageServer.client.waitForDiagnostics(
      aUri,
      ({ diagnostics }) => diagnostics.length === 0,
    )
  }, 20_000)
})

// Each file and directory below the directory, a file by its bytes and when it was last modified.
const snapshot = async (directory: string): Promise<Record<string, string>> => {
  const entries: Record<string, string> = {}
  for (const path of (await readdir(directory, { recursive: true })).sort()) {
    const info = await stat(join(directory, path), { bigint: true })
    entries[path] = info.isDirectory()
      ? 'directory'
      : `${createHash('sha256')
          .update(await readFile(join(directory, path)))
          .digest('hex')} ${info.mtimeNs}`
  }
  return entries
}

const project = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pgsid-language-server-'))
  roots.push(root)
  await writeProject(root, files)
  return root
}

const start = async (root: string): Promise<TestLanguageServer> => {
  const server = await startLanguageServer(root)
  servers.push(server)
  return server
}

const config = (paths: string): string => `
migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  paths: [${paths}]
  typecheck: { plpgsql: false }
`

// A query PostgreSQL refuses, not at the start of its file, with a parameter rewritten to a
// shorter `$1` and characters of two and four UTF-8 bytes before the token it reports.
const refusedQueries = `-- name: First :one
SELECT 1 AS one;

-- name: Broken :many
SELECT 'naïve \u{1F642}' AS label, @limit::int AS lim, nope FROM account WHERE id = @id;
`

const protocolTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
