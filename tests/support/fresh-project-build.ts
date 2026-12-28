// Builds the project in the directory it is given, as a process of its own, and prints as JSON
// what the build reports and the catalog its migrations make, entity by entity, by the snapshot
// section each entity comes from.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { plpgsql_check } from '@electric-sql/pglite-plpgsql-check'
import { comparableStates, emptyCatalogSnapshot } from '../../src/catalog/diff.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { findConfigPath, loadConfig } from '../../src/config/loader.js'
import { installExtensionStubs, readExtensionStub } from '../../src/extensions/stub-file.js'
import { discoverMigrationFiles, migrationUpSection } from '../../src/migration-discovery.js'
import { buildProject } from '../../src/project-runtime.js'

const root = process.argv[2]!
const update = await buildProject({ baseDirectory: root })

const config = loadConfig({ configPath: findConfigPath(root) })
const plpgsql = config.sql.typecheck.plpgsql
const pg = plpgsql ? await PGlite.create({ extensions: { plpgsql_check } }) : await PGlite.create()
if (plpgsql) await pg.exec('CREATE EXTENSION plpgsql_check')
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
const snapshot = await snapshotCatalog(pg)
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
