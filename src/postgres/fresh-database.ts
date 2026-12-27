import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { PGlite, type Extensions, type PGliteOptions } from '@electric-sql/pglite'
import { plpgsql_check } from '@electric-sql/pglite-plpgsql-check'

// What a fresh database depends on besides the PostgreSQL build: whether the PL/pgSQL checker is
// loaded into it. Loading it writes nothing to the data directory, so both kinds start from one;
// the extension is created in a started database.
export type FreshDatabaseKind = 'plain' | 'plpgsql-check'

// What the prebuilt data directory was made from. It stands in for initdb only where all of it
// matches the running PGlite.
export interface FreshDatabaseOrigin {
  pglite: string
  postgres: string
}

export const freshDatabaseKinds: readonly FreshDatabaseKind[] = ['plain', 'plpgsql-check']

export function freshDatabaseOptions(
  kind: FreshDatabaseKind,
  extensions: Extensions = {},
): PGliteOptions {
  return {
    extensions: { ...extensions, ...(kind === 'plpgsql-check' ? { plpgsql_check } : {}) },
  }
}

// Every part of the origin known before the database starts; the PostgreSQL version string is
// read from the started database.
export function freshDatabaseKey(): Omit<FreshDatabaseOrigin, 'postgres'> {
  return { pglite: installedVersion('@electric-sql/pglite') }
}

// The prebuilt data directory and its origin, beside the sources or the bundle.
export const freshDatabaseArchive = 'datadir.tar.gz'
export const freshDatabaseOriginFile = 'datadir.json'

export const freshDatabaseVersionQuery = 'SELECT version() AS version'

// A fresh database, started from the prebuilt data directory where one matches and created by
// initdb otherwise, with the extension its kind loads created. The other extensions are loaded, for
// the project's migrations to create.
export async function createFreshDatabase(
  kind: FreshDatabaseKind,
  extensions: Extensions = {},
): Promise<PGlite> {
  const pg =
    (await startPrebuiltDatabase(kind, extensions)) ??
    (await PGlite.create(freshDatabaseOptions(kind, extensions)))
  try {
    await prepareFreshDatabase(pg, kind)
    return pg
  } catch (error) {
    await pg.close()
    throw error
  }
}

export async function prepareFreshDatabase(pg: PGlite, kind: FreshDatabaseKind): Promise<void> {
  if (kind === 'plpgsql-check') await pg.exec('CREATE EXTENSION plpgsql_check')
}

// The database the prebuilt data directory starts with the options of a kind, or undefined where
// there is none or it was made from anything else than what is running.
export async function startPrebuiltDatabase(
  kind: FreshDatabaseKind,
  extensions: Extensions = {},
): Promise<PGlite | undefined> {
  const origin = readPrebuiltOrigin()
  if (!origin) return undefined
  const { postgres, ...key } = origin
  if (!isDeepStrictEqual(key, freshDatabaseKey())) return undefined
  const archive = freshDatabaseAssetUrl(freshDatabaseArchive)
  if (!archive) return undefined
  const pg = await PGlite.create({
    ...freshDatabaseOptions(kind, extensions),
    loadDataDir: new Blob([gunzipSync(readFileSync(archive))]),
  })
  const running = (await pg.query<{ version: string }>(freshDatabaseVersionQuery)).rows[0]!.version
  if (running === postgres) return pg
  await pg.close()
  return undefined
}

export function readPrebuiltOrigin(): FreshDatabaseOrigin | undefined {
  const url = freshDatabaseAssetUrl(freshDatabaseOriginFile)
  return url ? (JSON.parse(readFileSync(url, 'utf8')) as FreshDatabaseOrigin) : undefined
}

// Beside the sources in a checkout, beside the bundle once built; a checkout whose assets were
// not built has neither.
export function freshDatabaseAssetUrl(name: string): URL | undefined {
  for (const url of [
    new URL(`../codegen/go/assets/fresh-database/${name}`, import.meta.url),
    new URL(`./fresh-database/${name}`, import.meta.url),
  ])
    if (existsSync(url)) return url
  return undefined
}

export function installedVersion(name: string): string {
  let directory = dirname(createRequire(import.meta.url).resolve(name))
  for (;;) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
        name?: string
        version?: string
      }
      if (parsed.name === name && parsed.version) return parsed.version
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`No package manifest found for ${name}`)
    directory = parent
  }
}
