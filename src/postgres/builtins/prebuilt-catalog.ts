import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { PGlite } from '@electric-sql/pglite'
import { freshDatabaseAssetUrl, installedVersion } from '../fresh-database.js'
import type { BuiltinCatalog } from './catalog.js'

// A built-in catalog read once from a prebuilt fresh database, with what it was read from.
export interface PrebuiltBuiltinCatalog {
  pglite: string
  postgres: string
  fingerprint: string
  catalog: BuiltinCatalog
}

// Everything the built-in catalog read consults, as one digest: the server build, the session's
// settings, the database's encoding and locale, the names of temporary relations and types (the
// only kinds a lookup finds in the temporary schema before pg_catalog, so they decide how a
// built-in type's name is printed), and every row of the pg_catalog objects the read selects and
// of the rows they reach. A row a migration adds, changes or removes among them changes it.
// Settings whose names hold a dot are left out: only a loaded module or a placeholder has one, and
// the read runs no module's code, while PL/pgSQL defines its settings whenever a migration first
// compiles a function in it.
const fingerprintQuery = `WITH catalog_types AS (
    SELECT oid FROM pg_type WHERE typnamespace = 'pg_catalog'::regnamespace
  ), catalog_families AS (
    SELECT oid FROM pg_opfamily WHERE opfnamespace = 'pg_catalog'::regnamespace
  ), parts(part, line) AS (
    SELECT 'version', version()
    UNION ALL SELECT 'setting', name || '=' || coalesce(setting, '') FROM pg_settings
      WHERE strpos(name, '.') = 0
    UNION ALL SELECT 'database', concat_ws(',', pg_encoding_to_char(encoding), datcollate, datctype,
      datlocprovider, datlocale, daticurules, datcollversion)
      FROM pg_database WHERE datname = current_database()
    UNION ALL SELECT 'temporary relation', relname FROM pg_class
      WHERE relnamespace = pg_my_temp_schema()
    UNION ALL SELECT 'temporary type', typname FROM pg_type WHERE typnamespace = pg_my_temp_schema()
    UNION ALL SELECT 'pg_namespace', x::text FROM pg_namespace x
      WHERE oid = 'pg_catalog'::regnamespace
    UNION ALL SELECT 'pg_language', x::text FROM pg_language x
    UNION ALL SELECT 'pg_am', x::text FROM pg_am x
    UNION ALL SELECT 'pg_proc', x::text FROM pg_proc x
      WHERE pronamespace = 'pg_catalog'::regnamespace
    UNION ALL SELECT 'pg_aggregate', x::text FROM pg_aggregate x JOIN pg_proc p ON p.oid = x.aggfnoid
      WHERE p.pronamespace = 'pg_catalog'::regnamespace
    UNION ALL SELECT 'pg_type', x::text FROM pg_type x WHERE oid IN (SELECT oid FROM catalog_types)
    UNION ALL SELECT 'pg_operator', x::text FROM pg_operator x
      WHERE oprnamespace = 'pg_catalog'::regnamespace
    UNION ALL SELECT 'pg_cast', x::text FROM pg_cast x
      WHERE castsource IN (SELECT oid FROM catalog_types) AND casttarget IN (SELECT oid FROM catalog_types)
    UNION ALL SELECT 'pg_opfamily', x::text FROM pg_opfamily x
      WHERE oid IN (SELECT oid FROM catalog_families)
    UNION ALL SELECT 'pg_opclass', x::text FROM pg_opclass x
      WHERE opcnamespace = 'pg_catalog'::regnamespace
    UNION ALL SELECT 'pg_amop', x::text FROM pg_amop x
      WHERE amopfamily IN (SELECT oid FROM catalog_families)
    UNION ALL SELECT 'pg_amproc', x::text FROM pg_amproc x
      WHERE amprocfamily IN (SELECT oid FROM catalog_families)
    UNION ALL SELECT 'pg_range', x::text FROM pg_range x
      WHERE rngtypid IN (SELECT oid FROM catalog_types)
    UNION ALL SELECT 'pg_collation', x::text FROM pg_collation x
      WHERE collnamespace = 'pg_catalog'::regnamespace
  )
  SELECT version() AS postgres, encode(sha256(convert_to(string_agg(part || ' ' || line, E'\\n'
    ORDER BY part COLLATE "C", line COLLATE "C"), 'UTF8')), 'hex') AS fingerprint
  FROM parts`

export async function builtinCatalogFingerprint(
  pg: Pick<PGlite, 'query'>,
): Promise<{ postgres: string; fingerprint: string }> {
  return (await pg.query<{ postgres: string; fingerprint: string }>(fingerprintQuery)).rows[0]!
}

export const prebuiltBuiltinCatalogName = (fingerprint: string): string =>
  `builtin-catalog-${fingerprint}.json.gz`

// The prebuilt read whose database matched this one in everything the read consults, or undefined
// where none did. Each call parses its own copy, as a read builds its own result.
export async function readPrebuiltBuiltinCatalog(
  pg: Pick<PGlite, 'query'>,
): Promise<BuiltinCatalog | undefined> {
  const { postgres, fingerprint } = await builtinCatalogFingerprint(pg)
  const url = freshDatabaseAssetUrl(prebuiltBuiltinCatalogName(fingerprint))
  if (!url) return undefined
  const prebuilt = JSON.parse(
    gunzipSync(readFileSync(url)).toString('utf8'),
  ) as PrebuiltBuiltinCatalog
  return prebuilt.fingerprint === fingerprint &&
    prebuilt.postgres === postgres &&
    prebuilt.pglite === installedVersion('@electric-sql/pglite')
    ? prebuilt.catalog
    : undefined
}
