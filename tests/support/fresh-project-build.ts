// Builds the project in the directory it is given, as a process of its own, and prints as JSON
// what the build reports and the catalog its migrations and declarations make, entity by entity, by the snapshot
// section each entity comes from.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { comparableStates, emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { findConfigPath, loadConfig } from '../../src/config/loader.js'
import { installExtensionStubs, readExtensionStub } from '../../src/extensions/stub-file.js'
import {
  discoverMigrationFiles,
  discoverSchemaStubs,
  migrationUpSection,
} from '../../src/migration-discovery.js'
import { buildProject } from '../../src/project-runtime.js'

const root = process.argv[2]!
const update = await buildProject({ baseDirectory: root })

const config = loadConfig({ configPath: findConfigPath(root) })
const pg = await PGlite.create()
await installExtensionStubs(
  pg,
  await Promise.all(
    Object.entries(config.stubs.extensions).map(async ([name, path]) =>
      readExtensionStub({ name, path, content: await readFile(join(root, path)) }),
    ),
  ),
  [],
)
for (const migration of await discoverMigrationFiles(config, { baseDirectory: root }))
  await pg.exec(
    migrationUpSection(
      migration.tool,
      await readFile(migration.absolutePath),
      migration.path,
    ).toString(),
  )
for (const { absolutePath } of await discoverSchemaStubs(config, root))
  await pg.exec(await readFile(absolutePath, 'utf8'))
// A session's tables are part of the catalog where a file declares them.
const relations = await pg.query<{ oid: number }>(
  'SELECT oid::int4 AS oid FROM pg_class WHERE relnamespace = pg_my_temp_schema()',
)
const snapshot = await snapshotCatalog(pg, {
  functions: new Set(),
  relations: new Set(relations.rows.map(({ oid }) => oid)),
})
await pg.close()
const sections = Object.fromEntries(
  Object.keys(snapshot).map((key) => [
    key,
    Object.fromEntries(
      comparableStates({
        ...emptyCatalogSnapshot(),
        [key]: snapshot[key as keyof CatalogSnapshot],
      } as CatalogSnapshot),
    ),
  ]),
)

process.stdout.write(
  JSON.stringify({ diagnostics: update.state.diagnostics, sections }, (_, value: unknown) =>
    typeof value === 'bigint' ? `${value}n` : value,
  ),
)
