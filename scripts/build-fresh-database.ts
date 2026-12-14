import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import {
  freshDatabaseKey,
  freshDatabaseKinds,
  freshDatabaseOptions,
  freshDatabaseVersionQuery,
  type FreshDatabaseOrigin,
} from '../src/postgres/fresh-database.js'

// A fresh data directory for each set of options generation creates its database with, and what it
// was made from.
const freshDatabaseDirectory = fileURLToPath(
  new URL('../src/codegen/go/assets/fresh-database', import.meta.url),
)

rmSync(freshDatabaseDirectory, { recursive: true, force: true })
mkdirSync(freshDatabaseDirectory, { recursive: true })
for (const kind of freshDatabaseKinds) {
  const pg = await PGlite.create(freshDatabaseOptions(kind))
  const archive = Buffer.from(await (await pg.dumpDataDir('none')).arrayBuffer())
  const postgres = (await pg.query<{ version: string }>(freshDatabaseVersionQuery)).rows[0]!.version
  await pg.close()
  const origin: FreshDatabaseOrigin = { ...freshDatabaseKey(kind), postgres }
  writeFileSync(join(freshDatabaseDirectory, `${kind}.tar.gz`), gzipSync(archive, { level: 9 }))
  writeFileSync(
    join(freshDatabaseDirectory, `${kind}.json`),
    JSON.stringify(origin, null, 2) + '\n',
  )
}
