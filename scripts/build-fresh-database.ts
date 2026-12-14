import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { readSnapshotBuiltinCatalog } from '../src/catalog/snapshot.js'
import {
  prebuiltBuiltinCatalogName,
  type PrebuiltBuiltinCatalog,
} from '../src/postgres/builtins/prebuilt-catalog.js'
import {
  freshDatabaseKey,
  freshDatabaseKinds,
  freshDatabaseOptions,
  freshDatabaseVersionQuery,
  installedVersion,
  prepareFreshDatabase,
  startPrebuiltDatabase,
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

// PostgreSQL's built-in catalog as a snapshot reads it from each of those databases once generation
// has prepared it, named by the digest of everything the read consults. Kinds whose databases give
// the same digest share the file, and must have read the same catalog.
for (const kind of freshDatabaseKinds) {
  const pg = await startPrebuiltDatabase(kind)
  if (!pg) throw new Error(`The prebuilt ${kind} database just written does not start`)
  try {
    await prepareFreshDatabase(pg, kind)
    const read = await readSnapshotBuiltinCatalog(pg)
    const prebuilt: PrebuiltBuiltinCatalog = {
      pglite: installedVersion('@electric-sql/pglite'),
      ...read,
    }
    const path = join(freshDatabaseDirectory, prebuiltBuiltinCatalogName(read.fingerprint))
    if (existsSync(path)) {
      const shared = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as unknown
      if (!isDeepStrictEqual(shared, JSON.parse(JSON.stringify(prebuilt))))
        throw new Error(`Two built-in catalogs read differently under one digest: ${path}`)
    } else writeFileSync(path, gzipSync(JSON.stringify(prebuilt), { level: 9 }))
  } finally {
    await pg.close()
  }
}
