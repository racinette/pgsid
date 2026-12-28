import type { Extensions } from '@electric-sql/pglite'

// The extensions PGlite is shipped with that CREATE EXTENSION makes, by the names of their modules.
const modules = [
  'amcheck',
  'bloom',
  'btree_gin',
  'btree_gist',
  'citext',
  'cube',
  'dict_int',
  'dict_xsyn',
  'earthdistance',
  'file_fdw',
  'fuzzystrmatch',
  'hstore',
  'intarray',
  'isn',
  'lo',
  'ltree',
  'moddatetime',
  'pageinspect',
  'pg_buffercache',
  'pg_freespacemap',
  'pg_stat_statements',
  'pg_surgery',
  'pg_trgm',
  'pg_visibility',
  'pg_walinspect',
  'pgcrypto',
  'seg',
  'tablefunc',
  'tcn',
  'tsm_system_rows',
  'tsm_system_time',
  'unaccent',
  'uuid_ossp',
] as const

const extensionName = (module: string): string => (module === 'uuid_ossp' ? 'uuid-ossp' : module)

/**
 * The shipped extensions a project's migrations name, loaded so that a database can create them.
 * A migration may create one from a procedure, or through another that requires it, so each one a
 * migration names anywhere is loaded, as is each one a stub names. One that has a stub is the stub's.
 */
export async function shippedExtensions(
  migrations: readonly Buffer[],
  stubs: readonly { readonly name: string; readonly content: Buffer }[] = [],
): Promise<Extensions> {
  const stubbed = new Set(stubs.map((stub) => stub.name))
  const texts = [...migrations, ...stubs.map((stub) => stub.content)].map((content) =>
    content.toString('utf8').toLowerCase(),
  )
  if (!texts.some((text) => text.includes('extension'))) return {}
  const named = modules.filter((module) =>
    texts.some((text) => text.includes(extensionName(module))),
  )
  const needed = new Set<string>(named)
  if (needed.has('earthdistance')) needed.add('cube')
  return Object.fromEntries(
    await Promise.all(
      [...needed]
        .filter((module) => !stubbed.has(extensionName(module)))
        .map(async (module) => {
          const loaded = (await import(`@electric-sql/pglite/contrib/${module}`)) as Extensions
          return [module, loaded[module]!] as const
        }),
    ),
  )
}
